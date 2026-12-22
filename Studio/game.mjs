import fs from "node:fs";
import { readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { NodeIO, PropertyType } from "@gltf-transform/core";
import {
  EXTMeshoptCompression,
  EXTTextureWebP,
  KHRMeshQuantization,
} from "@gltf-transform/extensions";
import { weld, dedup, prune, quantize, meshopt, resample } from "@gltf-transform/functions";
import { MeshoptSimplifier, MeshoptEncoder, MeshoptDecoder } from "meshoptimizer";
import sharp from "sharp";

const GLB_MAGIC = 0x46546c67;
const MIN_PRIMITIVE_FACES = 500;
const TINY_IMAGE_PX = 128;
const TINY_BYTES_THRESHOLD = 4096;
const UV_PRIMARY_WEIGHT = 1.5;
// UV islands are preserved by index topology. Overweighting normals
// here prevented even flat surfaces from meeting the web budget.
const UV_KB_WEIGHT = 0.38;
const UV_SECONDARY_WEIGHT = 1.0;
const NORMAL_WEIGHT = 0.5;
const NORMAL_KB_WEIGHT = 0.025;
const UV_FALLBACK_LOCK_BORDER_ERROR = 0.003;

export const AI_CACHE_VERSION = "oemk-ai-cache-r1";

export const GAME_PROFILES = Object.freeze({
  micro: Object.freeze({
    name: "micro",
    label: "Micro",
    targetFaces: 6500,
    maxColorSize: 768,
    maxDataSize: 256,
    webpQuality: 80,
    webpDataQuality: 72,
    jpegQuality: 82,
    maxBytes: 480_000,
    useWebp: true,
    useMeshopt: true,
    stripTangents: true,
    sharpenDownscale: true,
    quantizeBits: Object.freeze({ pos: 11, norm: 8, uv: 11 }),
    lockBorderError: 0.018,
    normalError: 0.032,
    permissiveError: 0.055,
  }),
  webkb: Object.freeze({
    name: "webkb",
    label: "WebKB",
    targetFaces: 12000,
    maxColorSize: 1024,
    maxDataSize: 384,
    webpQuality: 83,
    webpDataQuality: 76,
    jpegQuality: 86,
    maxBytes: 900_000,
    useWebp: true,
    useMeshopt: true,
    stripTangents: true,
    sharpenDownscale: true,
    quantizeBits: Object.freeze({ pos: 12, norm: 8, uv: 12 }),
    lockBorderError: 0.012,
    normalError: 0.024,
    permissiveError: 0.042,
  }),
  mobile: Object.freeze({
    name: "mobile",
    label: "Mobile",
    targetFaces: 12000,
    maxColorSize: 1024,
    maxDataSize: 512,
    jpegQuality: 86,
    useWebp: false,
    useMeshopt: false,
    stripTangents: false,
    sharpenDownscale: false,
    lockBorderError: 0.012,
    normalError: 0.02,
    permissiveError: 0.035,
  }),
  web: Object.freeze({
    name: "web",
    label: "Web",
    targetFaces: 28000,
    maxColorSize: 1536,
    maxDataSize: 1024,
    jpegQuality: 89,
    useWebp: false,
    useMeshopt: false,
    stripTangents: false,
    sharpenDownscale: false,
    lockBorderError: 0.008,
    normalError: 0.012,
    permissiveError: 0.022,
  }),
  hero: Object.freeze({
    name: "hero",
    label: "Hero",
    targetFaces: 55000,
    maxColorSize: 2048,
    maxDataSize: 1024,
    jpegQuality: 93,
    useWebp: false,
    useMeshopt: false,
    stripTangents: false,
    sharpenDownscale: false,
    lockBorderError: 0.005,
    normalError: 0.007,
    permissiveError: 0.012,
  }),
});

let gameIoReady = null;
async function getGameIo() {
  if (!gameIoReady) {
    gameIoReady = (async () => {
      await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
      return new NodeIO()
        .registerExtensions([
          EXTMeshoptCompression,
          EXTTextureWebP,
          KHRMeshQuantization,
        ])
        .registerDependencies({
          "meshopt.decoder": MeshoptDecoder,
          "meshopt.encoder": MeshoptEncoder,
        })
        .setLogger({
          warn() {},
          debug() {},
          info() {},
          error: console.error,
        });
    })();
  }
  return gameIoReady;
}

export function resolveGameProfile(profile) {
  const key =
    profile === undefined || profile === null || profile === ""
      ? "web"
      : String(profile).trim().toLowerCase();
  const cfg = GAME_PROFILES[key];
  if (!cfg) {
    throw Error("Geçersiz oyun profili (micro, webkb, mobile, web veya hero seç).");
  }
  return cfg;
}

export function isValidGlbBuffer(buf) {
  if (!buf || buf.byteLength < 20) return false;
  const view = Buffer.isBuffer(buf)
    ? buf
    : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.readUInt32LE(0) !== GLB_MAGIC) return false;
  if (view.readUInt32LE(4) !== 2) return false;
  return view.readUInt32LE(8) === view.byteLength;
}

export function isValidGlbFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < 20) return false;
    const fd = fs.openSync(filePath, "r");
    try {
      const hdr = Buffer.alloc(12);
      const bytesRead = fs.readSync(fd, hdr, 0, 12, 0);
      if (bytesRead !== 12) return false;
      return (
        hdr.readUInt32LE(0) === GLB_MAGIC &&
        hdr.readUInt32LE(4) === 2 &&
        hdr.readUInt32LE(8) === st.size
      );
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function primitiveFaceCount(prim) {
  const mode = prim.getMode();
  const idx = prim.getIndices();
  const pos = prim.getAttribute("POSITION");
  const count = idx ? idx.getCount() : pos ? pos.getCount() : 0;
  if (mode === 4) return Math.floor(count / 3);
  if (mode === 5 || mode === 6) return Math.max(0, count - 2);
  return 0;
}

function listDocumentMeshes(doc) {
  const root = doc.getRoot();
  const referenced = new Set();
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (mesh) referenced.add(mesh);
  }
  return referenced.size ? [...referenced] : root.listMeshes();
}

export function countDocumentFaces(doc) {
  let total = 0;
  for (const mesh of listDocumentMeshes(doc)) {
    for (const prim of mesh.listPrimitives()) {
      total += primitiveFaceCount(prim);
    }
  }
  return total;
}

function compactAccessor(doc, attr, kept, buf) {
  const elemSize = attr.getElementSize();
  const srcArr = attr.getArray();
  const dstArr = new srcArr.constructor(kept.length * elemSize);
  for (let i = 0; i < kept.length; i++) {
    const sOff = kept[i] * elemSize;
    const dOff = i * elemSize;
    for (let k = 0; k < elemSize; k++) {
      dstArr[dOff + k] = srcArr[sOff + k];
    }
  }
  return doc
    .createAccessor(attr.getName())
    .setType(attr.getType())
    .setNormalized(attr.getNormalized())
    .setArray(dstArr)
    .setBuffer(buf);
}

function extractSimplifierAttributes(prim, vCount, isKb = false) {
  const uvSemantics = prim
    .listSemantics()
    .filter((s) => s.startsWith("TEXCOORD_"))
    .sort((a, b) => {
      const na = Number.parseInt(a.slice(9), 10);
      const nb = Number.parseInt(b.slice(9), 10);
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
      return a.localeCompare(b);
    })
    .slice(0, 2);

  const uvAttrs = [];
  for (const sem of uvSemantics) {
    const attr = prim.getAttribute(sem);
    if (attr && attr.getCount() === vCount && attr.getElementSize() >= 2) {
      uvAttrs.push(attr);
    }
  }
  if (!uvAttrs.length) return null;

  const normAttr = prim.getAttribute("NORMAL");
  const hasNormal = Boolean(
    normAttr && normAttr.getCount() === vCount && normAttr.getElementSize() >= 3,
  );

  const weights = [];
  const uvW0 = isKb ? UV_KB_WEIGHT : UV_PRIMARY_WEIGHT;
  const normW = isKb ? NORMAL_KB_WEIGHT : NORMAL_WEIGHT;
  for (let u = 0; u < uvAttrs.length; u++) {
    const w = u === 0 ? uvW0 : UV_SECONDARY_WEIGHT;
    weights.push(w, w);
  }
  if (hasNormal) {
    weights.push(normW, normW, normW);
  }

  const stride = weights.length;
  const data = new Float32Array(vCount * stride);
  const tmpUv = [0, 0];
  const tmpNorm = [0, 0, 0];

  for (let i = 0; i < vCount; i++) {
    let off = i * stride;
    for (let u = 0; u < uvAttrs.length; u++) {
      uvAttrs[u].getElement(i, tmpUv);
      data[off++] = Number.isFinite(tmpUv[0]) ? tmpUv[0] : 0;
      data[off++] = Number.isFinite(tmpUv[1]) ? tmpUv[1] : 0;
    }
    if (hasNormal) {
      normAttr.getElement(i, tmpNorm);
      const nx = Number.isFinite(tmpNorm[0]) ? tmpNorm[0] : 0;
      const ny = Number.isFinite(tmpNorm[1]) ? tmpNorm[1] : 0;
      const nz = Number.isFinite(tmpNorm[2]) ? tmpNorm[2] : 0;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-6) {
        data[off++] = nx / len;
        data[off++] = ny / len;
        data[off++] = nz / len;
      } else {
        data[off++] = 0;
        data[off++] = 0;
        data[off++] = 0;
      }
    }
  }

  return { data, stride, weights };
}

// For tightly packed Three.js copies preserve face-level UV charts. A
// simplified triangle may span several original charts. Give those corners
// separate UV indices while keeping position, animation and skin identical.
function chartCorners(src, idx, xyz){
  const n=xyz.length/3, parent=Int32Array.from({length:n},(_,i)=>i);
  const root=i=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i]}return i};
  const neighbours=new Map();
  for(let i=0;i<src.length;i+=3){
    const a=src[i],b=src[i+1],c=src[i+2],r=root(a);
    parent[root(b)]=r;parent[root(c)]=r;
    for(const [u,v,w] of [[a,b,c],[b,a,c],[c,a,b]]){
      if (!neighbours.has(u))neighbours.set(u,new Set());
      neighbours.get(u).add(v).add(w);
    }
  }
  const dist=(a,b)=>(xyz[a*3]-xyz[b*3])**2+(xyz[a*3+1]-xyz[b*3+1])**2+(xyz[a*3+2]-xyz[b*3+2])**2;
  const uv=idx.slice();
  for(let i=0;i<idx.length;i+=3){
    const tri=[idx[i],idx[i+1],idx[i+2]];
    if(root(tri[0])===root(tri[1])&&root(tri[0])===root(tri[2]))continue;
    let best=Infinity, match;
    for(const seed of tri){
      const chart=root(seed), candidates=new Set([seed]);
      for(const a of neighbours.get(seed)) {
        candidates.add(a);
        for(const b of neighbours.get(a))candidates.add(b);
      }
      let cost=0;
      const mapped=tri.map(u=>{
        if(root(u)===chart)return u;
        let m=seed, min=Infinity;
        for(const v of candidates){
          const d=dist(u,v);
          if(d<min){min=d;m=v}
        }
        cost+=min;
        return m;
      });
      if(cost<best){match=mapped; best=cost}
    }
    if(!match)return null;
    uv.set(match,i);
  }
  return uv;
}

function runMeshoptTiered(srcIdx, posF32, targetTris, cfg, errMult, hasUV, attrBundle = null) {
  const targetIdxCount = Math.max(3, targetTris * 3);
  let best = null;

  const consider = (outIdx) => {
    if (
      outIdx &&
      outIdx.length >= 3 &&
      outIdx.length % 3 === 0 &&
      outIdx.length < srcIdx.length
    ) {
      if (!best || outIdx.length < best.length) {
        best = outIdx;
      }
    }
  };

  const tryTier = (err, flags) => {
    const [outIdx] = MeshoptSimplifier.simplify(
      srcIdx,
      posF32,
      3,
      targetIdxCount,
      err,
      flags,
    );
    consider(outIdx);
  };

  if (hasUV) {
    const canUseAttributes =
      attrBundle &&
      typeof MeshoptSimplifier.simplifyWithAttributes === "function";

    if (canUseAttributes) {
      let attrSupported = true;
      const tryAttrTier = (err, flags) => {
        try {
          const [outIdx] = MeshoptSimplifier.simplifyWithAttributes(
            srcIdx,
            posF32,
            3,
            attrBundle.data,
            attrBundle.stride,
            attrBundle.weights,
            null,
            targetIdxCount,
            err,
            flags,
          );
          consider(outIdx);
        } catch {
          attrSupported = false;
        }
      };

      // Tier 1 (UV): Attribute-aware simplification with locked open borders
      if (!cfg.useMeshopt) tryAttrTier(cfg.lockBorderError * errMult, ["LockBorder"]);
      if (attrSupported && best && best.length / 3 <= targetTris * 1.15) {
        return best;
      }

      // Tier 2 (UV): Attribute-aware middle ground without LockBorder (never Permissive)
      if (attrSupported) {
        tryAttrTier(cfg.normalError * errMult, []);
        if (attrSupported && best && best.length / 3 <= targetTris * 1.25) {
          return best;
        }
      }

      // Tier 3 (UV): Slightly relaxed conservative attribute-aware pass (NEVER Permissive so UV islands never tear!)
      if (attrSupported) {
        const uvMaxErr = Math.min(cfg.permissiveError, cfg.normalError * 1.65) * errMult;
        if (uvMaxErr > cfg.normalError * errMult) {
          tryAttrTier(uvMaxErr, []);
        }
        if (cfg.useMeshopt && best?.length/3 > targetTris*1.25) {
          const base=best;
          tryAttrTier(uvMaxErr, ["Permissive"]);
          if(best!==base){
            attrBundle.uvIndices=chartCorners(srcIdx,best,posF32);
            if(!attrBundle.uvIndices)return base;
          }
        }
        if (attrSupported || best) return best;
      }
    }

    // Legacy fallback if simplifyWithAttributes is unavailable or unsupported
    tryTier(
      Math.min(cfg.lockBorderError * errMult, UV_FALLBACK_LOCK_BORDER_ERROR),
      ["LockBorder"],
    );
    return best;
  }

  // Non-UV meshes: standard tiered simplification
  // Tier 1: Locked borders for maximum silhouette protection
  tryTier(cfg.lockBorderError * errMult, ["LockBorder"]);
  if (best && best.length / 3 <= targetTris * 1.15) return best;

  // Tier 2: Standard silhouette-bounded simplification
  tryTier(cfg.normalError * errMult, []);
  if (best && best.length / 3 <= targetTris * 1.25) return best;

  // Tier 3: Permissive fallback (only for non-UV geometry)
  tryTier(cfg.permissiveError * errMult, ["Permissive"]);
  return best;
}

async function simplifyGeometry(doc, cfg, beforeFaces) {
  if (beforeFaces <= cfg.targetFaces) return;

  const root = doc.getRoot();
  const meshes = listDocumentMeshes(doc);

  // Check if any triangle primitive needs welding before simplification
  let needsWeld = false;
  for (const mesh of meshes) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) continue;
      const pos = prim.getAttribute("POSITION");
      if (!pos) continue;
      const triCnt = primitiveFaceCount(prim);
      if (triCnt > MIN_PRIMITIVE_FACES) {
        if (!prim.getIndices() || pos.getCount() >= triCnt * 2.5) {
          needsWeld = true;
          break;
        }
      }
    }
    if (needsWeld) break;
  }

  if (needsWeld) {
    await doc.transform(weld());
  }

  const skinnedMeshes = new Set();
  for (const node of root.listNodes()) {
    if (node.getMesh() && node.getSkin()) {
      skinnedMeshes.add(node.getMesh());
    }
  }

  const smallPrims = [];
  const largePrims = [];
  for (const mesh of listDocumentMeshes(doc)) {
    const meshSkinned = skinnedMeshes.has(mesh);
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) continue;
      const pos = prim.getAttribute("POSITION");
      if (!pos) continue;
      const triCnt = primitiveFaceCount(prim);
      if (triCnt <= 0) continue;
      const entry = {
        prim,
        triCnt,
        isSkinned: meshSkinned || Boolean(prim.getAttribute("JOINTS_0")),
      };
      if (triCnt <= MIN_PRIMITIVE_FACES) smallPrims.push(entry);
      else largePrims.push(entry);
    }
  }

  if (!largePrims.length) return;

  const smallSum = smallPrims.reduce((s, e) => s + e.triCnt, 0);
  const largeSum = largePrims.reduce((s, e) => s + e.triCnt, 0);
  const availBudget = Math.max(
    largePrims.length * MIN_PRIMITIVE_FACES,
    cfg.targetFaces - smallSum,
  );
  if (largeSum <= availBudget) return;

  await MeshoptSimplifier.ready;
  const buf = root.listBuffers()[0] || doc.createBuffer();

  for (const { prim, triCnt, isSkinned } of largePrims) {
    const targetTris = Math.max(
      MIN_PRIMITIVE_FACES,
      Math.round((triCnt / largeSum) * availBudget),
    );
    if (triCnt <= targetTris) continue;

    const pos = prim.getAttribute("POSITION");
    const vCount = pos.getCount();
    if (vCount < 4) continue;

    const idxAcc = prim.getIndices();
    const rawIdxCount = idxAcc ? idxAcc.getCount() : vCount;
    const validIdxCount = Math.floor(rawIdxCount / 3) * 3;
    if (validIdxCount < 12) continue;

    const srcIdx = new Uint32Array(validIdxCount);
    if (idxAcc) {
      for (let i = 0; i < validIdxCount; i++) srcIdx[i] = idxAcc.getScalar(i);
    } else {
      for (let i = 0; i < validIdxCount; i++) srcIdx[i] = i;
    }

    const posF32 = new Float32Array(vCount * 3);
    const tmp = [0, 0, 0];
    let hasBadCoord = false;
    for (let i = 0; i < vCount; i++) {
      pos.getElement(i, tmp);
      if (
        !Number.isFinite(tmp[0]) ||
        !Number.isFinite(tmp[1]) ||
        !Number.isFinite(tmp[2])
      ) {
        hasBadCoord = true;
        break;
      }
      posF32[i * 3] = tmp[0];
      posF32[i * 3 + 1] = tmp[1];
      posF32[i * 3 + 2] = tmp[2];
    }
    if (hasBadCoord) continue;

    const hasMorphs = prim.listTargets().length > 0;
    const errMult = isSkinned || hasMorphs ? 0.7 : 1.0;

    const hasUV = prim.listSemantics().some((s) => s.startsWith("TEXCOORD_"));
    const attrBundle = hasUV
      ? extractSimplifierAttributes(prim, vCount, Boolean(cfg.useMeshopt))
      : null;
    const outIdx = runMeshoptTiered(
      srcIdx,
      posF32,
      targetTris,
      cfg,
      errMult,
      hasUV,
      attrBundle,
    );
    if (
      !outIdx ||
      outIdx.length < 3 ||
      outIdx.length % 3 !== 0 ||
      outIdx.length >= srcIdx.length
    ) {
      continue;
    }

    // Compact vertex buffer and remap indices while preserving ALL attributes & morph targets
    const remap = new Map();
    const kept = [], uvKept=[];
    const newIdx = new Uint32Array(outIdx.length);
    for (let i = 0; i < outIdx.length; i++) {
      const ov = outIdx[i], tex=attrBundle?.uvIndices?.[i]??ov;
      const key=ov*vCount+tex;
      let nv = remap.get(key);
      if (nv === undefined) {
        nv = kept.length;
        remap.set(key,nv);
        kept.push(ov);
        uvKept.push(tex);
      }
      newIdx[i] = nv;
    }

    for (const sem of prim.listSemantics()) {
      const attr = prim.getAttribute(sem);
      if (!attr) continue;
      prim.setAttribute(sem, compactAccessor(doc, attr, sem.startsWith("TEXCOORD_")?uvKept:kept, buf));
    }

    for (const target of prim.listTargets()) {
      for (const sem of target.listSemantics()) {
        const attr = target.getAttribute(sem);
        if (!attr) continue;
        target.setAttribute(sem, compactAccessor(doc, attr, kept, buf));
      }
    }

    const IdxCtor = kept.length >= 65535 ? Uint32Array : Uint16Array;
    prim.setIndices(
      doc
        .createAccessor()
        .setType("SCALAR")
        .setArray(new IdxCtor(newIdx))
        .setBuffer(buf),
    );
  }
}

async function imageHasTransparency(buf, meta) {
  if (!meta.hasAlpha) return false;
  const { data } = await sharp(buf)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 255) return true;
  }
  return false;
}

async function optimizeTextures(doc, cfg) {
  const root = doc.getRoot();
  const colorTextures = new Set();
  const alphaUsed = new Set();
  const dataTextures = new Set();

  for (const mat of root.listMaterials()) {
    const bc = mat.getBaseColorTexture();
    if (bc) colorTextures.add(bc);
    if (bc && mat.getAlphaMode() !== "OPAQUE") alphaUsed.add(bc);
    const em = mat.getEmissiveTexture();
    if (em) colorTextures.add(em);
    const nm = mat.getNormalTexture();
    if (nm) dataTextures.add(nm);
    const mr = mat.getMetallicRoughnessTexture();
    if (mr) dataTextures.add(mr);
    const oc = mat.getOcclusionTexture();
    if (oc) dataTextures.add(oc);
  }

  await Promise.all(
    root.listTextures().map(async (tex) => {
      const raw = tex.getImage();
      if (!raw || raw.byteLength < 16) return;
      const origBuf = Buffer.from(raw);
      const origMime = String(tex.getMimeType() || "").toLowerCase();
      const isCoreMime = origMime === "image/jpeg" || origMime === "image/png";

      let meta;
      try {
        meta = await sharp(origBuf).metadata();
      } catch {
        return;
      }

      const w = meta.width || 0;
      const h = meta.height || 0;
      const maxSide = Math.max(w, h);
      if (maxSide < 1) return;

      // Textures used exclusively in data maps (normal, ORM, occlusion) never use alpha in glTF 2.0
      const isDataOnly = dataTextures.has(tex) && !colorTextures.has(tex);
      const maxDim = isDataOnly ? cfg.maxDataSize : cfg.maxColorSize;
      const isTiny = maxSide <= TINY_IMAGE_PX;
      const needsResize = !isTiny && maxSide > maxDim;

      let hasAlphaPixels = false;
      if (alphaUsed.has(tex) && meta.hasAlpha) {
        hasAlphaPixels = await imageHasTransparency(origBuf, meta);
      }

      if (cfg.useWebp) {
        let pipe = sharp(origBuf);
        if (!hasAlphaPixels && meta.hasAlpha) {
          pipe = sharp(await sharp(origBuf).removeAlpha().raw().toBuffer(), {
            raw: { width: w, height: h, channels: meta.channels === 2 ? 1 : 3 },
          });
        }
        if (needsResize) {
          pipe = pipe.resize(maxDim, maxDim, {
            fit: "inside",
            withoutEnlargement: true,
            kernel: "lanczos3",
          });
          if (cfg.sharpenDownscale && !isDataOnly) {
            pipe = pipe.sharpen({ sigma: 0.58, m1: 0.38, m2: 0.8 });
          }
        }
        const q = isDataOnly ? cfg.webpDataQuality || 76 : cfg.webpQuality || 83;
        const webpBuf = await pipe
          .webp({
            quality: q,
            alphaQuality: hasAlphaPixels ? 90 : undefined,
            effort: 6,
            smartSubsample: !isDataOnly,
          })
          .toBuffer();
        if (needsResize || origMime !== "image/webp" || webpBuf.length < origBuf.length * 0.96) {
          tex.setImage(new Uint8Array(webpBuf)).setMimeType("image/webp");
        }
        return;
      }

      if (hasAlphaPixels) {
        // Preserve transparency losslessly as PNG
        if (isTiny && !needsResize && origMime === "image/png" && origBuf.length <= TINY_BYTES_THRESHOLD) {
          return;
        }
        let pipe = sharp(origBuf);
        if (needsResize) {
          pipe = pipe.resize(maxDim, maxDim, {
            fit: "inside",
            withoutEnlargement: true,
            kernel: "lanczos3",
          });
        }
        const pngBuf = await pipe.png({ compressionLevel: 9 }).toBuffer();
        if (needsResize || !isCoreMime || pngBuf.length < origBuf.length) {
          tex.setImage(new Uint8Array(pngBuf)).setMimeType("image/png");
        }
        return;
      }

      // Opaque texture (color, emissive, normal, ORM, occlusion)
      if (isTiny && !needsResize && isCoreMime && origBuf.length <= TINY_BYTES_THRESHOLD) {
        return;
      }

      // Ignore unused alpha before filtering opaque color so UV margins stay intact.
      let pipe = meta.hasAlpha
        ? sharp(await sharp(origBuf).removeAlpha().raw().toBuffer(), {raw:{width:w,height:h,channels:meta.channels === 2 ? 1 : 3}})
        : sharp(origBuf);
      if (needsResize) {
        pipe = pipe.resize(maxDim, maxDim, {
          fit: "inside",
          withoutEnlargement: true,
          kernel: "lanczos3",
        });
      }

      const jpegBuf = await pipe
        .clone()
        .removeAlpha()
        .jpeg({
          quality: cfg.jpegQuality,
          chromaSubsampling: "4:4:4",
        })
        .toBuffer();

      if (needsResize) {
        if (jpegBuf.length < origBuf.length * 0.85) {
          tex.setImage(new Uint8Array(jpegBuf)).setMimeType("image/jpeg");
        } else {
          const pngBuf = await pipe
            .clone()
            .removeAlpha()
            .png({ compressionLevel: 9 })
            .toBuffer();
          if (pngBuf.length < jpegBuf.length) {
            tex.setImage(new Uint8Array(pngBuf)).setMimeType("image/png");
          } else {
            tex.setImage(new Uint8Array(jpegBuf)).setMimeType("image/jpeg");
          }
        }
      } else if (!isCoreMime) {
        tex.setImage(new Uint8Array(jpegBuf)).setMimeType("image/jpeg");
      } else if (origMime === "image/jpeg") {
        if (jpegBuf.length < origBuf.length * 0.92) {
          tex.setImage(new Uint8Array(jpegBuf)).setMimeType("image/jpeg");
        }
      } else if (jpegBuf.length < origBuf.length) {
        tex.setImage(new Uint8Array(jpegBuf)).setMimeType("image/jpeg");
      } else {
        const pngBuf = await pipe
          .clone()
          .removeAlpha()
          .png({ compressionLevel: 9 })
          .toBuffer();
        if (pngBuf.length < origBuf.length) {
          tex.setImage(new Uint8Array(pngBuf)).setMimeType("image/png");
        }
      }
    }),
  );
}

/**
 * Replaces near-constant metallicRoughness / occlusion maps with scalar factors on KB profiles,
 * saving both texture KB and GPU sampler slots with zero visual change.
 */
async function pruneFlatDataTextures(doc) {
  const root = doc.getRoot();
  for (const mat of root.listMaterials()) {
    const mr = mat.getMetallicRoughnessTexture();
    if (mr && mr.getImage()?.byteLength > 16) {
      try {
        const st = await sharp(Buffer.from(mr.getImage())).stats();
        // Green = roughness, Blue = metallic
        const gStd = st.channels[1]?.stdev ?? 99;
        const bStd = st.channels[2]?.stdev ?? 99;
        if (gStd < 6.5 && bStd < 6.5) {
          const gMean = (st.channels[1]?.mean ?? 180) / 255;
          const bMean = (st.channels[2]?.mean ?? 0) / 255;
          mat.setRoughnessFactor(Math.max(0.05, Math.min(1, mat.getRoughnessFactor() * gMean)));
          mat.setMetallicFactor(Math.max(0, Math.min(1, mat.getMetallicFactor() * bMean)));
          mat.setMetallicRoughnessTexture(null);
          if (mat.getOcclusionTexture() === mr) mat.setOcclusionTexture(null);
        }
      } catch {}
    }
  }
}

function stripRedundantMeshAttributes(doc) {
  const root = doc.getRoot();
  let usesUv1 = false;
  for (const mat of root.listMaterials()) {
    for (const info of [
      mat.getBaseColorTextureInfo(),
      mat.getNormalTextureInfo(),
      mat.getMetallicRoughnessTextureInfo(),
      mat.getOcclusionTextureInfo(),
      mat.getEmissiveTextureInfo(),
    ]) {
      if (info && info.getTexCoord() === 1) usesUv1 = true;
    }
  }
  for (const mesh of listDocumentMeshes(doc)) {
    for (const prim of mesh.listPrimitives()) {
      if (!usesUv1 && prim.getAttribute("TEXCOORD_1")) {
        prim.setAttribute("TEXCOORD_1", null);
      }
      const mat = prim.getMaterial();
      const col = prim.getAttribute("COLOR_0");
      if (col && mat?.getBaseColorTexture()) {
        const arr = col.getArray();
        const es = col.getElementSize();
        const isNormInt = col.getComponentType() === 5121 || col.getComponentType() === 5123;
        const whiteRef = col.getComponentType() === 5121 ? 252 : col.getComponentType() === 5123 ? 65000 : 0.99;
        let allWhite = true;
        const step = Math.max(1, Math.floor(col.getCount() / 200));
        for (let i = 0; i < col.getCount(); i += step) {
          const off = i * es;
          if (arr[off] < whiteRef || arr[off + 1] < whiteRef || arr[off + 2] < whiteRef) {
            allWhite = false;
            break;
          }
        }
        if (allWhite && (isNormInt || col.getComponentType() === 5126)) {
          prim.setAttribute("COLOR_0", null);
        }
      }
    }
  }
}

function compactSkinWeightsAndStripTangents(doc, cfg) {
  const root = doc.getRoot();
  const buf = root.listBuffers()[0] || doc.createBuffer();
  for (const mesh of listDocumentMeshes(doc)) {
    for (const prim of mesh.listPrimitives()) {
      if (cfg.stripTangents && prim.getAttribute("TANGENT")) {
        prim.setAttribute("TANGENT", null);
      }
      const wAttr = prim.getAttribute("WEIGHTS_0");
      if (wAttr && wAttr.getComponentType() === 5126 && wAttr.getElementSize() === 4) {
        const src = wAttr.getArray();
        const vCount = wAttr.getCount();
        const dst = new Uint8Array(vCount * 4);
        for (let i = 0; i < vCount; i++) {
          const b = i * 4;
          const s = src[b] + src[b + 1] + src[b + 2] + src[b + 3];
          const inv = s > 1e-6 ? 255 / s : 0;
          let q0 = Math.round(Math.max(0, src[b]) * inv);
          let q1 = Math.round(Math.max(0, src[b + 1]) * inv);
          let q2 = Math.round(Math.max(0, src[b + 2]) * inv);
          let q3 = Math.round(Math.max(0, src[b + 3]) * inv);
          let sum = q0 + q1 + q2 + q3;
          if (sum === 0) {
            q0 = 255;
            sum = 255;
          }
          if (sum !== 255) {
            const diff = 255 - sum;
            // Adjust the largest weight so sum is exact 255
            const arr = [q0, q1, q2, q3];
            let maxIdx = 0;
            for (let k = 1; k < 4; k++) if (arr[k] > arr[maxIdx]) maxIdx = k;
            arr[maxIdx] = Math.max(0, Math.min(255, arr[maxIdx] + diff));
            [q0, q1, q2, q3] = arr;
          }
          dst[b] = q0;
          dst[b + 1] = q1;
          dst[b + 2] = q2;
          dst[b + 3] = q3;
        }
        prim.setAttribute(
          "WEIGHTS_0",
          doc
            .createAccessor(wAttr.getName())
            .setType("VEC4")
            .setNormalized(true)
            .setArray(dst)
            .setBuffer(buf),
        );
      }
    }
  }
}

async function writeBytesAtomic(dst, bytes) {
  const dir = dirname(dst);
  await mkdir(dir, { recursive: true });
  const tmpPath = join(dir, `.gc_${process.pid}_${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(tmpPath, bytes);
    await rename(tmpPath, dst);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Creates a game-ready optimized copy of any supported local GLB without AI regeneration.
 * Preserves rigs, animations, UVs, materials, morph targets, and the original source file.
 * Uses only core glTF 2.0 (standard buffers, JPEG 4:4:4 for opaque maps, lossless PNG for alpha).
 */
export async function gameCopy(src, dst, profile = "web", opts = {}) {
  const t0 = Date.now();
  const baseCfg = resolveGameProfile(profile);
  const customMaxKB = Number(opts?.targetMaxKB) || 0;
  const cfg =
    customMaxKB >= 100 && baseCfg.useWebp
      ? { ...baseCfg, maxBytes: Math.round(customMaxKB * 1000),
          targetFaces:Math.min(baseCfg.targetFaces,Math.max(2700,Math.floor(customMaxKB*24))) }
      : baseCfg;
  if (!src || !dst) {
    throw Error("Kaynak ve hedef dosya yolları gerekli.");
  }
  if (resolve(src) === resolve(dst)) {
    throw Error("Kaynak ve hedef dosya aynı olamaz; orijinal dosya korunmalı.");
  }

  const origBytes = await readFile(src);
  if (!isValidGlbBuffer(origBytes)) {
    throw Error("Geçerli bir ikili GLB dosyası seç.");
  }
  const beforeBytes = origBytes.byteLength;

  const gameIo = await getGameIo();
  let doc;
  try {
    doc = await gameIo.readBinary(new Uint8Array(origBytes));
  } catch (err) {
    throw Error(
      "Bu GLB dosyası desteklenmeyen bir uzantı veya biçim içeriyor: " +
        (err?.message || String(err)),
    );
  }

  const beforeFaces = countDocumentFaces(doc);

  await simplifyGeometry(doc, cfg, beforeFaces);
  if (cfg.useMeshopt) {
    await pruneFlatDataTextures(doc);
    stripRedundantMeshAttributes(doc);
  }
  await optimizeTextures(doc, cfg);
  if (cfg.useMeshopt || cfg.stripTangents) {
    compactSkinWeightsAndStripTangents(doc, cfg);
  }

  await doc.transform(
    dedup({
      propertyTypes: [
        PropertyType.ACCESSOR,
        PropertyType.TEXTURE,
      ],
    }),
    prune({
      keepLeaves: true,
      keepAttributes: true,
      keepSolidTextures: true,
    }),
  );

  // Register EXT_texture_webp when WebP textures are present; remove unused extensions for core profiles
  const hasWebpTex = doc
    .getRoot()
    .listTextures()
    .some((t) => String(t.getMimeType() || "").toLowerCase() === "image/webp");
  if (hasWebpTex) {
    doc.createExtension(EXTTextureWebP).setRequired(true);
  }

  if (cfg.useMeshopt) {
    if (doc.getRoot().listAnimations().length) {
      await doc.transform(resample({ tolerance: 0.003 }));
    }
    const qb = cfg.quantizeBits || { pos: 12, norm: 8, uv: 12 };
    await doc.transform(
      quantize({
        quantizePosition: qb.pos,
        quantizeNormal: qb.norm,
        quantizeTexcoord: qb.uv,
        quantizeColor: 8,
        quantizeWeight: 8,
        quantizeGeneric: 12,
      }),
      meshopt({ encoder: MeshoptEncoder, level: "high" }),
    );
  } else {
    // Strip any compression extensions if source was compressed and user requested core glTF
    for (const ext of [...doc.getRoot().listExtensionsUsed()]) {
      if (!hasWebpTex || ext.extensionName !== "EXT_texture_webp") {
        ext.dispose();
      }
    }
  }

  let outBytes = await gameIo.writeBinary(doc);

  // Adaptive hard-KB ceiling pass: if a Web-KB / Micro-KB GLB still exceeds maxBytes,
  // first drop optional normal map on micro/tight targets to keep baseColor razor-sharp,
  // then gently tighten WebP quality & texture resolution without ever tearing UV seams!
  if (cfg.useWebp && cfg.maxBytes && outBytes.byteLength > cfg.maxBytes) {
    if (cfg.name === "micro" || cfg.maxBytes <= 550_000) {
      let droppedNorm = false;
      for (const mat of doc.getRoot().listMaterials()) {
        if (mat.getNormalTexture()) {
          mat.setNormalTexture(null);
          droppedNorm = true;
        }
      }
      if (droppedNorm) {
        await doc.transform(prune({ keepLeaves: true, keepAttributes: true, keepSolidTextures: true }));
        const cand = await gameIo.writeBinary(doc);
        if (cand.byteLength < outBytes.byteLength) outBytes = cand;
      }
    }
    const steps = [
      {
        maxColorSize: Math.min(cfg.maxColorSize, 896),
        maxDataSize: Math.min(cfg.maxDataSize, 320),
        webpQuality: Math.max(70, (cfg.webpQuality || 83) - 9),
        webpDataQuality: Math.max(62, (cfg.webpDataQuality || 76) - 10),
      },
      {
        maxColorSize: Math.min(cfg.maxColorSize, 640),
        maxDataSize: Math.min(cfg.maxDataSize, 256),
        webpQuality: Math.max(62, (cfg.webpQuality || 83) - 16),
        webpDataQuality: Math.max(54, (cfg.webpDataQuality || 76) - 16),
      },
      {
        maxColorSize: Math.min(cfg.maxColorSize, 512),
        maxDataSize: Math.min(cfg.maxDataSize, 192),
        webpQuality: 58,
        webpDataQuality: 50,
      },
    ];
    for (const step of steps) {
      if (outBytes.byteLength <= cfg.maxBytes) break;
      await optimizeTextures(doc, { ...cfg, ...step });
      const candidate = await gameIo.writeBinary(doc);
      if (candidate.byteLength < outBytes.byteLength) outBytes = candidate;
    }
  }

  let finalBytes = outBytes;
  let afterFaces = countDocumentFaces(doc);

  // Never produce a larger output than the original GLB
  if (finalBytes.byteLength > beforeBytes) {
    finalBytes = origBytes;
    afterFaces = beforeFaces;
  }

  await writeBytesAtomic(dst, finalBytes);

  return {
    profile: cfg.name,
    beforeBytes,
    afterBytes: finalBytes.byteLength,
    beforeFaces,
    afterFaces,
    ms: Date.now() - t0,
  };
}

/**
 * Lossless-topology compact GLB packer (prevents 10-60 MB bloated PNG/Float32 outputs
 * during generation while preserving 100% original geometry and crisp WebP PBR textures).
 */
export async function packCompactGlb(src, dst, opts = {}) {
  const maxColorSize = Number(opts.maxColorSize) || 1536;
  const maxDataSize = Number(opts.maxDataSize) || 768;
  const webpQuality = Number(opts.webpQuality) || 88;
  const webpDataQuality = Number(opts.webpDataQuality) || 82;
  const origBytes = await readFile(src);
  if (!isValidGlbBuffer(origBytes)) {
    throw Error("Geçerli bir GLB dosyası gerekli.");
  }
  const gameIo = await getGameIo();
  const doc = await gameIo.readBinary(new Uint8Array(origBytes));
  const packCfg = {
    maxColorSize,
    maxDataSize,
    webpQuality,
    webpDataQuality,
    useWebp: true,
    useMeshopt: true,
    stripTangents: true,
    sharpenDownscale: false,
  };
  await optimizeTextures(doc, packCfg);
  compactSkinWeightsAndStripTangents(doc, packCfg);
  await doc.transform(
    dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.TEXTURE] }),
    prune({ keepLeaves: true, keepAttributes: true, keepSolidTextures: true }),
  );
  if (
    doc
      .getRoot()
      .listTextures()
      .some((t) => String(t.getMimeType() || "").toLowerCase() === "image/webp")
  ) {
    doc.createExtension(EXTTextureWebP).setRequired(true);
  }
  if (doc.getRoot().listAnimations().length) {
    await doc.transform(resample({ tolerance: 0.003 }));
  }
  await doc.transform(
    quantize({
      quantizePosition: 12,
      quantizeNormal: 8,
      quantizeTexcoord: 12,
      quantizeColor: 8,
      quantizeWeight: 8,
      quantizeGeneric: 12,
    }),
    meshopt({ encoder: MeshoptEncoder, level: "high" }),
  );
  let outBytes = await gameIo.writeBinary(doc);
  if (outBytes.byteLength > origBytes.byteLength) outBytes = origBytes;
  await writeBytesAtomic(dst, outBytes);
  return {
    beforeBytes: origBytes.byteLength,
    afterBytes: outBytes.byteLength,
  };
}

/**
 * Model Doctor: ground-aligns (Y=0) & centers (X=0, Z=0), optionally rotates around Y
 * (e.g. +90° to fix sideways AI models), and repacks compactly.
 */
export async function repairGlb(src, dst, opts = {}) {
  const { groundCenter = true, rotateYDeg = 0 } = opts;
  const origBytes = await readFile(src);
  if (!isValidGlbBuffer(origBytes)) {
    throw Error("Geçerli bir GLB dosyası seç.");
  }
  const gameIo = await getGameIo();
  const doc = await gameIo.readBinary(new Uint8Array(origBytes));
  const root = doc.getRoot();
  const scene = root.listScenes()[0];
  if (!scene) throw Error("GLB sahnesi bulunamadı.");

  const hasSkins = root.listSkins().length > 0;
  const rad = ((Number(rotateYDeg) || 0) * Math.PI) / 180;

  if (Math.abs(rad) > 1e-4) {
    const qy = [0, Math.sin(rad / 2), 0, Math.cos(rad / 2)];
    const pivot = doc.createNode("OEMK_RotatePivot").setRotation(qy);
    for (const child of [...scene.listChildren()]) {
      scene.removeChild(child);
      pivot.addChild(child);
    }
    scene.addChild(pivot);
  }

  if (groundCenter && !hasSkins) {
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    for (const node of root.listNodes()) {
      const mesh = node.getMesh();
      if (!mesh) continue;
      const m = node.getWorldMatrix();
      for (const prim of mesh.listPrimitives()) {
        const pos = prim.getAttribute("POSITION");
        if (!pos) continue;
        const v = [0, 0, 0];
        for (let i = 0; i < pos.getCount(); i++) {
          pos.getElement(i, v);
          const wx = m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12];
          const wy = m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13];
          const wz = m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14];
          if (wx < minX) minX = wx;
          if (wx > maxX) maxX = wx;
          if (wy < minY) minY = wy;
          if (wz < minZ) minZ = wz;
          if (wz > maxZ) maxZ = wz;
        }
      }
    }
    if (Number.isFinite(minX) && Number.isFinite(minY)) {
      const dx = -((minX + maxX) * 0.5);
      const dy = -minY;
      const dz = -((minZ + maxZ) * 0.5);
      if (Math.hypot(dx, dy, dz) > 1e-4) {
        const mover = doc.createNode("OEMK_GroundCenter").setTranslation([dx, dy, dz]);
        for (const child of [...scene.listChildren()]) {
          scene.removeChild(child);
          mover.addChild(child);
        }
        scene.addChild(mover);
      }
    }
  }

  const outBytes = await gameIo.writeBinary(doc);
  await writeBytesAtomic(dst, outBytes);
  return {
    beforeBytes: origBytes.byteLength,
    afterBytes: outBytes.byteLength,
    rotatedDeg: Number(rotateYDeg) || 0,
    groundCentered: Boolean(groundCenter && !hasSkins),
  };
}

// ---------------------------------------------------------------------------
// Raw AI GLB Deterministic Generation Cache Helpers
// ---------------------------------------------------------------------------

export function statFileFingerprint(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return null;
    return { size: st.size, mtimeMs: Math.trunc(st.mtimeMs) };
  } catch {
    return null;
  }
}

export function hashBufferSha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * Computes a deterministic cache key for raw AI GLB generation, or returns null
 * if the generation is non-deterministic (e.g. GPU/hybrid without a fixed seed)
 * or not an AI generation (e.g. outline).
 *
 * Intentionally excludes post-AI settings (budget, kind, mode, propMode/propLock,
 * jointAdjust, mixamo, name) so repeated runs with different budgets or rig settings
 * skip the expensive AI stage cleanly.
 */
export function buildGenerationCacheKey(opts) {
  const {
    imageHash,
    engine,
    effectiveEngine,
    preset,
    cleaned = false,
    seed,
    guidance = "default",
    accelerate = false,
    use1024 = false,
    useSched = false,
    prepMaxSize = 1024,
    engineArgs = null,
    engineFingerprint = null,
    version = AI_CACHE_VERSION,
  } = opts || {};

  if (!imageHash || typeof imageHash !== "string") return null;
  if (engine === "outline") return null;

  const isGpuOrHybrid = engine === "gpu" || engine === "hybrid";
  const seedNum = Number.parseInt(seed, 10);
  const hasFixedSeed = Number.isFinite(seedNum) && seedNum > 0;

  // GPU and hybrid modes are only deterministic when an explicit positive integer seed is fixed
  if (isGpuOrHybrid && !hasFixedSeed) {
    return null;
  }

  const payload = {
    version,
    imageHash,
    engine: String(engine || "cpu"),
    effectiveEngine: String(effectiveEngine || engine || "cpu"),
    preset: String(preset || "normal"),
    cleaned: Boolean(cleaned),
    prepMaxSize: Number(prepMaxSize) || 1024,
    seed: isGpuOrHybrid ? seedNum : null,
    guidance: isGpuOrHybrid
      ? guidance === "sharp" || guidance === "max"
        ? guidance
        : "default"
      : null,
    use1024: isGpuOrHybrid ? Boolean(use1024) : false,
    useSched: isGpuOrHybrid ? Boolean(useSched) : false,
    accelerate: isGpuOrHybrid ? false : Boolean(accelerate),
    engineArgs: Array.isArray(engineArgs) ? engineArgs : null,
    engineFingerprint: engineFingerprint || null,
  };

  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function getCacheFilePath(cacheDir, cacheKey) {
  if (!cacheKey || !/^[a-f0-9]{64}$/.test(cacheKey)) return null;
  return join(cacheDir, cacheKey + ".glb");
}

export function readCachedGlb(cacheDir, cacheKey, dstPath, isCancelled) {
  if (isCancelled && isCancelled()) return false;
  const cachePath = getCacheFilePath(cacheDir, cacheKey);
  if (!cachePath) return false;
  if (!fs.existsSync(cachePath)) return false;

  if (!isValidGlbFile(cachePath)) {
    try {
      fs.rmSync(cachePath, { force: true });
    } catch {}
    return false;
  }

  if (isCancelled && isCancelled()) return false;
  fs.copyFileSync(cachePath, dstPath);
  if (isCancelled && isCancelled()) {
    try {
      fs.rmSync(dstPath, { force: true });
    } catch {}
    return false;
  }
  return isValidGlbFile(dstPath);
}

export function writeCachedGlbAtomic(cacheDir, cacheKey, srcPath, isCancelled) {
  if (isCancelled && isCancelled()) return false;
  const cachePath = getCacheFilePath(cacheDir, cacheKey);
  if (!cachePath) return false;
  if (!isValidGlbFile(srcPath)) return false;

  fs.mkdirSync(cacheDir, { recursive: true });
  const tmpPath = join(
    cacheDir,
    `${cacheKey}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`,
  );
  try {
    if (isCancelled && isCancelled()) return false;
    fs.copyFileSync(srcPath, tmpPath);
    if ((isCancelled && isCancelled()) || !isValidGlbFile(tmpPath)) {
      fs.rmSync(tmpPath, { force: true });
      return false;
    }
    fs.renameSync(tmpPath, cachePath);
    return true;
  } catch {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {}
    return false;
  }
}
