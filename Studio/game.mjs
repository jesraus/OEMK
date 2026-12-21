import fs from "node:fs";
import { readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { NodeIO, PropertyType } from "@gltf-transform/core";
import { weld, dedup, prune } from "@gltf-transform/functions";
import { MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";

const GLB_MAGIC = 0x46546c67;
const MIN_PRIMITIVE_FACES = 500;
const TINY_IMAGE_PX = 128;
const TINY_BYTES_THRESHOLD = 4096;
const UV_PRIMARY_WEIGHT = 1.5;
const UV_SECONDARY_WEIGHT = 1.0;
const NORMAL_WEIGHT = 0.5;
const UV_FALLBACK_LOCK_BORDER_ERROR = 0.003;

export const AI_CACHE_VERSION = "oemk-ai-cache-r1";

export const GAME_PROFILES = Object.freeze({
  mobile: Object.freeze({
    name: "mobile",
    label: "Mobile",
    targetFaces: 12000,
    maxColorSize: 1024,
    maxDataSize: 512,
    jpegQuality: 86,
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
    lockBorderError: 0.005,
    normalError: 0.007,
    permissiveError: 0.012,
  }),
});

const gameIo = new NodeIO().setLogger({
  warn() {},
  debug() {},
  info() {},
  error: console.error,
});

export function resolveGameProfile(profile) {
  const key =
    profile === undefined || profile === null || profile === ""
      ? "web"
      : String(profile).trim().toLowerCase();
  const cfg = GAME_PROFILES[key];
  if (!cfg) {
    throw Error("Geçersiz oyun profili (mobile, web veya hero seç).");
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

function extractSimplifierAttributes(prim, vCount) {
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
  for (let u = 0; u < uvAttrs.length; u++) {
    const w = u === 0 ? UV_PRIMARY_WEIGHT : UV_SECONDARY_WEIGHT;
    weights.push(w, w);
  }
  if (hasNormal) {
    weights.push(NORMAL_WEIGHT, NORMAL_WEIGHT, NORMAL_WEIGHT);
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
      tryAttrTier(cfg.lockBorderError * errMult, ["LockBorder"]);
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

      // Tier 3 (UV): Slightly relaxed conservative attribute-aware pass (never Permissive)
      if (attrSupported) {
        const uvMaxErr = Math.min(cfg.permissiveError, cfg.normalError * 1.5) * errMult;
        if (uvMaxErr > cfg.normalError * errMult) {
          tryAttrTier(uvMaxErr, []);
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
    const attrBundle = hasUV ? extractSimplifierAttributes(prim, vCount) : null;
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
    const remap = new Int32Array(vCount).fill(-1);
    const kept = [];
    const newIdx = new Uint32Array(outIdx.length);
    for (let i = 0; i < outIdx.length; i++) {
      const ov = outIdx[i];
      let nv = remap[ov];
      if (nv === -1) {
        nv = kept.length;
        remap[ov] = nv;
        kept.push(ov);
      }
      newIdx[i] = nv;
    }

    for (const sem of prim.listSemantics()) {
      const attr = prim.getAttribute(sem);
      if (!attr) continue;
      prim.setAttribute(sem, compactAccessor(doc, attr, kept, buf));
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

  for (const tex of root.listTextures()) {
    const raw = tex.getImage();
    if (!raw || raw.byteLength < 16) continue;
    const origBuf = Buffer.from(raw);
    const origMime = String(tex.getMimeType() || "").toLowerCase();
    const isCoreMime = origMime === "image/jpeg" || origMime === "image/png";

    let meta;
    try {
      meta = await sharp(origBuf).metadata();
    } catch {
      continue;
    }

    const w = meta.width || 0;
    const h = meta.height || 0;
    const maxSide = Math.max(w, h);
    if (maxSide < 1) continue;

    // Textures used exclusively in data maps (normal, ORM, occlusion) never use alpha in glTF 2.0
    const isDataOnly = dataTextures.has(tex) && !colorTextures.has(tex);
    const maxDim = isDataOnly ? cfg.maxDataSize : cfg.maxColorSize;
    const isTiny = maxSide <= TINY_IMAGE_PX;
    const needsResize = !isTiny && maxSide > maxDim;

    let hasAlphaPixels = false;
    if (alphaUsed.has(tex) && meta.hasAlpha) {
      hasAlphaPixels = await imageHasTransparency(origBuf, meta);
    }

    if (hasAlphaPixels) {
      // Preserve transparency losslessly as PNG
      if (isTiny && !needsResize && origMime === "image/png" && origBuf.length <= TINY_BYTES_THRESHOLD) {
        continue;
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
      continue;
    }

    // Opaque texture (color, emissive, normal, ORM, occlusion)
    if (isTiny && !needsResize && isCoreMime && origBuf.length <= TINY_BYTES_THRESHOLD) {
      continue;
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
export async function gameCopy(src, dst, profile = "web") {
  const t0 = Date.now();
  const cfg = resolveGameProfile(profile);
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
  await optimizeTextures(doc, cfg);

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

  const outBytes = await gameIo.writeBinary(doc);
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
