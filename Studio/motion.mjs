import { Document, NodeIO } from "@gltf-transform/core";
import {
  EXTMeshoptCompression,
  EXTTextureWebP,
  KHRMeshQuantization,
} from "@gltf-transform/extensions";
import {
  simplify,
  weld,
  dedup,
  prune,
  transformPrimitive,
  cloneDocument,
} from "@gltf-transform/functions";
import { MeshoptSimplifier, MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import { Vector3, Quaternion, Euler, Matrix4 } from "three";
import { readFile, copyFile } from "node:fs/promises";
import { enhanceGlbTextures } from "./preprocess.mjs";

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
export const io = new NodeIO()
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

const V = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

async function readDoc(src) {
  await MeshoptDecoder.ready;
  return io.readBinary(new Uint8Array(await readFile(src)));
}

function quantile(arr, q, def = 0) {
  if (!arr.length) return def;
  const s = Float64Array.from(arr).sort();
  const pos = clamp(q, 0, 1) * (s.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(s.length - 1, lo + 1);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

function median(arr, def = 0) {
  return quantile(arr, 0.5, def);
}

function robustMedian(arr, def = 0) {
  if (!arr.length) return def;
  const m = median(arr, def);
  const devs = arr.map((v) => Math.abs(v - m));
  const mad = median(devs, 0);
  const lim = Math.max(mad * 2.5, 1e-4);
  const inliers = arr.filter((v) => Math.abs(v - m) <= lim);
  return median(inliers, m);
}

// Geometric mid-depth with outlier guard: rejects far-protruding backpacks/shields while avoiding front-surface density bias
function midDepth1D(vals, def = 0, maxHalfSpan = Infinity) {
  if (!vals.length) return def;
  if (vals.length < 6) return robustMedian(vals, def);
  let pool = vals;
  if (Number.isFinite(maxHalfSpan) && maxHalfSpan > 0) {
    const mode = findDenseMode1D(vals, maxHalfSpan * 0.55, robustMedian(vals, def));
    const inliers = vals.filter((v) => Math.abs(v - mode) <= maxHalfSpan);
    if (inliers.length >= 6) pool = inliers;
  }
  return (quantile(pool, 0.14, def) + quantile(pool, 0.86, def)) * 0.5;
}

function robustCenter3(pts, defVec = V()) {
  if (!pts.length) return defVec.clone();
  return V(
    robustMedian(
      pts.map((p) => p.x),
      defVec.x,
    ),
    robustMedian(
      pts.map((p) => p.y),
      defVec.y,
    ),
    robustMedian(
      pts.map((p) => p.z),
      defVec.z,
    ),
  );
}

function findDenseMode1D(vals, winRadius, def = 0) {
  if (!vals.length) return def;
  const s = Float64Array.from(vals).sort();
  const span = Math.max(winRadius * 2, 1e-4);
  let bestCount = -1;
  let bestI = 0;
  let bestJ = 0;
  let i = 0;
  for (let j = 0; j < s.length; j++) {
    while (s[j] - s[i] > span) i++;
    const cnt = j - i + 1;
    if (cnt > bestCount) {
      bestCount = cnt;
      bestI = i;
      bestJ = j;
    }
  }
  const mid = Math.floor((bestI + bestJ) / 2);
  return s[mid];
}

function distToSeg(pt, a, b) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const lenSq = abx * abx + aby * aby + abz * abz;
  const apx = pt.x - a.x;
  const apy = pt.y - a.y;
  const apz = pt.z - a.z;
  if (lenSq < 1e-10) return Math.hypot(apx, apy, apz);
  const t = clamp((apx * abx + apy * aby + apz * abz) / lenSq, 0, 1);
  return Math.hypot(apx - abx * t, apy - aby * t, apz - abz * t);
}

function safeUnitQuat(from, to, fallbackAxis) {
  const f = from.clone().normalize();
  const t = to.clone().normalize();
  if (f.lengthSq() < 1e-8 || t.lengthSq() < 1e-8) return new Quaternion();
  const d = f.dot(t);
  if (d > 0.99999) return new Quaternion();
  if (d < -0.99999) {
    const axis = fallbackAxis.clone().normalize();
    return new Quaternion().setFromAxisAngle(
      axis.lengthSq() > 1e-8 ? axis : V(0, 0, 1),
      Math.PI,
    );
  }
  return new Quaternion().setFromUnitVectors(f, t);
}

export async function inspectGlb(src) {
  const doc = await readDoc(src);
  const root = doc.getRoot();
  const skins = root.listSkins();
  const anims = root.listAnimations();
  const meshes = root.listMeshes();
  const jointCount = skins.reduce((n, s) => n + s.listJoints().length, 0);
  const clipNames = anims.map((a) => a.getName() || "Animasyon");
  const isSkeletonOnly =
    root.listScenes().some((s) => s.getExtras()?.skeletonOnly) ||
    root.listNodes().some((n) => n.getExtras()?.skeletonOnly);
  return {
    hasSkin: skins.length > 0,
    hasAnimations: anims.length > 0,
    jointCount,
    clipNames,
    meshCount: meshes.length,
    isSkeletonOnly,
  };
}

export async function optimize(src, dst, budget, opts = {}) {
  const doc = await readDoc(src);
  const root = doc.getRoot();
  if (root.listSkins().length || root.listAnimations().length)
    throw Error("İskelet kurmak için hareketsiz, kemiksiz bir model seç.");
  const meshNodes = root.listNodes().filter((n) => n.getMesh());
  if (!meshNodes.length)
    throw Error("Modelde işlenebilir üçgen yüzey bulunamadı.");
  for (const mn of meshNodes) {
    if (mn.getMesh().listPrimitives().some((p) => p.getMode() !== 4))
      throw Error("Model üçgen yüzeylerden oluşmalı.");
  }
  const worlds = meshNodes.map((mn) => mn.getWorldMatrix());
  const n = meshNodes[0];
  const mesh = n.getMesh();
  const scene = root.listScenes()[0];
  for (let idx = 0; idx < meshNodes.length; idx++) {
    const mn = meshNodes[idx];
    const world = worlds[idx];
    const m = mn.getMesh();
    for (const p of [...m.listPrimitives()]) {
      transformPrimitive(p, world);
      if (mn !== n) {
        m.removePrimitive(p);
        mesh.addPrimitive(p);
      }
    }
  }
  n.getParentNode()?.removeChild(n);
  scene.addChild(n);
  n.setMatrix(new Matrix4().toArray());
  for (let idx = 1; idx < meshNodes.length; idx++) {
    const mn = meshNodes[idx];
    const m = mn.getMesh();
    mn.setMesh(null);
    if (!mn.listChildren().length) mn.dispose();
    if (m && m !== mesh) m.dispose();
  }
  const ps = mesh.listPrimitives();
  // Remove tiny disconnected floating 3D shards (< 1.5% of largest connected mesh component)
  if (opts.removeFloatingIslands !== false) {
    for (const p of ps) {
      if (p.getMode() !== 4) continue;
      const pos = p.getAttribute("POSITION");
      if (!pos) continue;
      const idxAcc = p.getIndices();
      const triCount = Math.floor((idxAcc ? idxAcc.getCount() : pos.getCount()) / 3);
      if (triCount < 120) continue;
      const allTris = Array.from({ length: triCount }, (_, i) => i);
      const comps = splitTriConnectedComponents(p, allTris);
      if (comps.length <= 1) continue;
      let maxCompLen = 0;
      for (const c of comps) if (c.length > maxCompLen) maxCompLen = c.length;
      const minKeep = Math.max(24, Math.floor(maxCompLen * 0.015));
      const keptTris = [];
      let dropped = 0;
      for (const c of comps) {
        if (c.length >= minKeep) {
          for (let k = 0; k < c.length; k++) keptTris.push(c[k]);
        } else {
          dropped += c.length;
        }
      }
      if (dropped > 0 && keptTris.length >= 24 && dropped < triCount * 0.35) {
        compactPrimitiveByTris(doc, p, keptTris);
      }
    }
  }
  const count = ps.reduce(
    (v, p) =>
      v +
      (p.getIndices()?.getCount() ?? p.getAttribute("POSITION").getCount()) / 3,
    0,
  );
  const hasUV = ps.some((p) => Boolean(p.getAttribute("TEXCOORD_0")));
  if (budget && count > budget) {
    await MeshoptSimplifier.ready;
    const simpError =
      opts.error !== undefined ? Number(opts.error) : hasUV ? 0.008 : 0.012;
    const simpLockBorder =
      opts.lockBorder !== undefined ? Boolean(opts.lockBorder) : hasUV;
    if (!hasUV) {
      await doc.transform(weld());
    }
    const buf = root.listBuffers()[0] || doc.createBuffer();
    let usedAttrSimp = false;
    if (typeof MeshoptSimplifier.simplifyWithAttributes === "function") {
      for (const p of mesh.listPrimitives()) {
        if (p.getMode() !== 4) continue;
        const pos = p.getAttribute("POSITION");
        if (!pos) continue;
        const vCount = pos.getCount();
        const idxAcc = p.getIndices();
        const rawIdxCount = idxAcc ? idxAcc.getCount() : vCount;
        const triCnt = Math.floor(rawIdxCount / 3);
        const targetTris = Math.max(500, Math.round((triCnt / count) * budget));
        if (triCnt <= targetTris || vCount < 4) continue;

        const srcIdx = new Uint32Array(triCnt * 3);
        if (idxAcc) {
          for (let i = 0; i < triCnt * 3; i++) srcIdx[i] = idxAcc.getScalar(i);
        } else {
          for (let i = 0; i < triCnt * 3; i++) srcIdx[i] = i;
        }
        const posF32 = new Float32Array(vCount * 3);
        const tmp = [0, 0, 0];
        for (let i = 0; i < vCount; i++) {
          pos.getElement(i, tmp);
          posF32[i * 3] = tmp[0];
          posF32[i * 3 + 1] = tmp[1];
          posF32[i * 3 + 2] = tmp[2];
        }

        const uvAttr = p.getAttribute("TEXCOORD_0");
        const colAttr = p.getAttribute("COLOR_0");
        const normAttr = p.getAttribute("NORMAL");
        const weights = [];
        if (uvAttr && uvAttr.getCount() === vCount) weights.push(1.5, 1.5);
        if (colAttr && colAttr.getCount() === vCount) weights.push(0.9, 0.9, 0.9);
        if (normAttr && normAttr.getCount() === vCount) weights.push(0.55, 0.55, 0.55);

        if (!weights.length) continue;
        const stride = weights.length;
        const aData = new Float32Array(vCount * stride);
        const t2 = [0, 0];
        const t3 = [0, 0, 0];
        for (let i = 0; i < vCount; i++) {
          let off = i * stride;
          if (uvAttr && uvAttr.getCount() === vCount) {
            uvAttr.getElement(i, t2);
            aData[off++] = Number.isFinite(t2[0]) ? t2[0] : 0;
            aData[off++] = Number.isFinite(t2[1]) ? t2[1] : 0;
          }
          if (colAttr && colAttr.getCount() === vCount) {
            colAttr.getElement(i, t3);
            aData[off++] = Number.isFinite(t3[0]) ? t3[0] : 0;
            aData[off++] = Number.isFinite(t3[1]) ? t3[1] : 0;
            aData[off++] = Number.isFinite(t3[2]) ? t3[2] : 0;
          }
          if (normAttr && normAttr.getCount() === vCount) {
            normAttr.getElement(i, t3);
            const l = Math.hypot(t3[0], t3[1], t3[2]) || 1;
            aData[off++] = t3[0] / l;
            aData[off++] = t3[1] / l;
            aData[off++] = t3[2] / l;
          }
        }

        let outIdx = null;
        const tryPass = (err, flags) => {
          try {
            const [res] = MeshoptSimplifier.simplifyWithAttributes(
              srcIdx,
              posF32,
              3,
              aData,
              stride,
              weights,
              null,
              targetTris * 3,
              err,
              flags,
            );
            if (res && res.length >= 3 && res.length % 3 === 0 && res.length < srcIdx.length) {
              if (!outIdx || res.length < outIdx.length) outIdx = res;
            }
          } catch {}
        };
        if (simpLockBorder) tryPass(simpError, ["LockBorder"]);
        if (!outIdx || outIdx.length / 3 > targetTris * 1.2) {
          tryPass(Math.max(simpError * 1.6, 0.015), []);
        }
        if (outIdx && outIdx.length / 3 < triCnt) {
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
          for (const sem of p.listSemantics()) {
            const attr = p.getAttribute(sem);
            if (!attr) continue;
            const es = attr.getElementSize();
            const sArr = attr.getArray();
            const dArr = new sArr.constructor(kept.length * es);
            for (let i = 0; i < kept.length; i++) {
              const sOff = kept[i] * es;
              const dOff = i * es;
              for (let k = 0; k < es; k++) dArr[dOff + k] = sArr[sOff + k];
            }
            p.setAttribute(
              sem,
              doc
                .createAccessor(attr.getName())
                .setType(attr.getType())
                .setNormalized(attr.getNormalized())
                .setArray(dArr)
                .setBuffer(buf),
            );
          }
          const IdxCtor = kept.length >= 65535 ? Uint32Array : Uint16Array;
          p.setIndices(
            doc
              .createAccessor()
              .setType("SCALAR")
              .setArray(new IdxCtor(newIdx))
              .setBuffer(buf),
          );
          usedAttrSimp = true;
        }
      }
    }
    if (!usedAttrSimp) {
      await doc.transform(
        simplify({
          simplifier: MeshoptSimplifier,
          ratio: budget / count,
          error: simpError,
          lockBorder: simpLockBorder,
        }),
      );
    }
    await doc.transform(dedup(), prune());
  }
  if (hasUV && opts.enhanceTextures !== false && root.listTextures().length) {
    // Clean subtle clarity without stamping fake Sobel craters onto faces/painted patterns
    await enhanceGlbTextures(doc, {
      sharpen: 0.45,
      addNormal: Boolean(opts.addNormal),
    });
  }
  await io.write(dst, doc);
}

function collectWorldPoints(doc) {
  const root = doc.getRoot();
  const meshNodes = root.listNodes().filter((n) => n.getMesh());
  const rawPts = [];
  const mat = new Matrix4();
  for (const mn of meshNodes) {
    mat.fromArray(mn.getWorldMatrix());
    for (const p of mn.getMesh().listPrimitives()) {
      const a = p.getAttribute("POSITION");
      if (!a) continue;
      for (let i = 0; i < a.getCount(); i++) {
        const [x, y, z] = a.getElement(i, []);
        rawPts.push(V(x, y, z).applyMatrix4(mat));
      }
    }
  }
  return { meshNodes, rawPts };
}

export function analyzeCharacter(doc, opts = {}) {
  const { rawPts } = collectWorldPoints(doc);
  if (rawPts.length < 24) {
    return {
      reliable: false,
      reasons: ["Modelde yeterli köşe noktası bulunamadı."],
      warning:
        "Poz otomatik koşu/iskelet için güvenilir bulunmadı: Modelde yeterli köşe noktası bulunamadı. Orijinal model korundu.",
    };
  }

  // 1. Robust height & body core centerline (NEVER centered by raw bbox with held item!)
  const allYs = rawPts.map((p) => p.y);
  const rawYMin = quantile(allYs, 0.004);
  const rawYMax = quantile(allYs, 0.996);
  const H0 = rawYMax - rawYMin;
  if (!(H0 > 1e-5)) {
    return {
      reliable: false,
      reasons: ["Model yüksekliği geçersiz."],
      warning:
        "Poz otomatik koşu/iskelet için güvenilir bulunmadı: Model yüksekliği geçersiz. Orijinal model korundu.",
    };
  }

  // Initial dense body column in X across mid-body height
  const midXs = rawPts
    .filter(
      (p) => p.y >= rawYMin + 0.12 * H0 && p.y <= rawYMin + 0.9 * H0,
    )
    .map((p) => p.x);
  let cx = findDenseMode1D(midXs, 0.16 * H0, median(midXs, 0));

  // Initial core Y bounds inside body column (rejecting tall held spears/staffs outside body)
  const topCoreYs = rawPts
    .filter((p) => Math.abs(p.x - cx) < 0.22 * H0 && p.y > rawYMin + 0.55 * H0)
    .map((p) => p.y);
  const botCoreYs = rawPts
    .filter((p) => Math.abs(p.x - cx) < 0.34 * H0 && p.y < rawYMin + 0.42 * H0)
    .map((p) => p.y);
  let yMax = topCoreYs.length >= 6 ? quantile(topCoreYs, 0.995, rawYMax) : rawYMax;
  let yMin = botCoreYs.length >= 6 ? quantile(botCoreYs, 0.005, rawYMin) : rawYMin;
  let H = yMax - yMin;
  if (!(H > H0 * 0.25)) {
    yMin = rawYMin;
    yMax = rawYMax;
    H = H0;
  }

  // Refine cx using independent torso, head, and leg-pair slices
  const sliceCenterX = [];
  for (const ny of [0.48, 0.56, 0.64, 0.72, 0.87, 0.92]) {
    const band = rawPts.filter(
      (p) =>
        Math.abs((p.y - yMin) / H - ny) < 0.032 &&
        Math.abs(p.x - cx) < 0.2 * H,
    );
    if (band.length >= 6) {
      sliceCenterX.push(
        findDenseMode1D(
          band.map((p) => p.x),
          0.095 * H,
          cx,
        ),
      );
    }
  }
  for (const ny of [0.16, 0.24, 0.32]) {
    const band = rawPts.filter(
      (p) => Math.abs((p.y - yMin) / H - ny) < 0.032,
    );
    const lPts = band
      .filter((p) => p.x > cx + 0.01 * H && p.x < cx + 0.3 * H)
      .map((p) => p.x);
    const rPts = band
      .filter((p) => p.x < cx - 0.01 * H && p.x > cx - 0.3 * H)
      .map((p) => p.x);
    if (lPts.length >= 4 && rPts.length >= 4) {
      sliceCenterX.push((robustMedian(lPts, cx) + robustMedian(rPts, cx)) * 0.5);
    }
  }
  if (sliceCenterX.length >= 2) {
    cx = robustMedian(sliceCenterX, cx);
  }

  // Robust geometric mid-depth cz from torso core (avoids front-surface density bias from face/coat/beard!)
  const torsoZs = rawPts
    .filter(
      (p) =>
        Math.abs(p.x - cx) < 0.14 * H &&
        (p.y - yMin) / H >= 0.42 &&
        (p.y - yMin) / H <= 0.74,
    )
    .map((p) => p.z);
  let cz = midDepth1D(
    torsoZs.length >= 6 ? torsoZs : rawPts.map((p) => p.z),
    0,
    0.16 * H,
  );

  // Second pass on core Y bounds using both cx and cz
  const topCore2 = rawPts
    .filter(
      (p) =>
        Math.abs(p.x - cx) < 0.2 * H &&
        Math.abs(p.z - cz) < 0.28 * H &&
        p.y > yMin + 0.55 * H,
    )
    .map((p) => p.y);
  const botCore2 = rawPts
    .filter(
      (p) =>
        Math.abs(p.x - cx) < 0.34 * H &&
        Math.abs(p.z - cz) < 0.28 * H &&
        p.y < yMin + 0.42 * H,
    )
    .map((p) => p.y);
  if (topCore2.length >= 6 && botCore2.length >= 6) {
    const yMax2 = quantile(topCore2, 0.995, yMax);
    const yMin2 = quantile(botCore2, 0.005, yMin);
    if (yMax2 - yMin2 > H0 * 0.25) {
      yMax = yMax2;
      yMin = yMin2;
      H = yMax - yMin;
    }
  }

  const pts = rawPts.map((p) =>
    V((p.x - cx) / H, (p.y - yMin) / H, (p.z - cz) / H),
  );

  const slice = (y, half = 0.025, fn = null) =>
    pts.filter(
      (p) => Math.abs(p.y - y) <= half && (!fn || fn(p)),
    );

  // Core body width (5%..95% trimmed X rejects thin held props while catching lying/wide shapes)
  const coreXs = pts
    .filter((p) => p.y >= 0.04 && p.y <= 0.96)
    .map((p) => p.x);
  const coreXMin = quantile(coreXs, 0.05, -0.2);
  const coreXMax = quantile(coreXs, 0.95, 0.2);
  const coreWidthRatio = (coreXMax - coreXMin) * 0.5;

  // 2. Vertical torso landmarks via slice geometry
  let highestGapY = null;
  for (let y = 0.24; y <= 0.54; y += 0.02) {
    const band = slice(y, 0.018, (p) => Math.abs(p.x) < 0.24 && Math.abs(p.z) < 0.22);
    const leftC = band.filter((p) => p.x > 0.022).length;
    const rightC = band.filter((p) => p.x < -0.022).length;
    const midC = band.filter((p) => Math.abs(p.x) <= 0.02).length;
    if (leftC >= 3 && rightC >= 3 && midC <= Math.max(2, (leftC + rightC) * 0.09)) {
      highestGapY = y;
    }
  }
  const crotchY = clamp(highestGapY != null ? highestGapY + 0.025 : 0.44, 0.36, 0.51);

  // Search neck indentation down to 0.64 to accurately support stylized/hatted game characters too
  let neckY = 0.805;
  let bestNeckScore = Infinity;
  const widthAt = (y, maxX = 0.28) => {
    const b = slice(y, 0.018, (p) => Math.abs(p.x) < maxX && Math.abs(p.z) < 0.22);
    if (b.length < 5) return null;
    const xs = b.map((p) => p.x);
    return quantile(xs, 0.92, 0.1) - quantile(xs, 0.08, -0.1);
  };
  for (let y = 0.65; y <= 0.87; y += 0.014) {
    const wNeck = widthAt(y, 0.19);
    if (wNeck === null || wNeck < 0.025) continue;
    const wBelow = widthAt(y - 0.06, 0.34);
    const wAbove = widthAt(y + 0.06, 0.24);
    // Genuine neck sits below head bulge and above wider shoulders; gently prefer 0.76..0.83 on neutral cylinders
    const shoulderBonus = wBelow !== null && wBelow > wNeck * 1.15 ? -0.045 : 0.03;
    const headBonus = wAbove !== null && wAbove > wNeck * 1.03 ? -0.02 : 0.02;
    const prior = Math.abs(y - 0.79) * 0.12;
    const score = wNeck + shoulderBonus + headBonus + prior;
    if (score < bestNeckScore) {
      bestNeckScore = score;
      neckY = y;
    }
  }
  neckY = clamp(neckY, 0.65, 0.86);

  // Hats and wide collars can look like a neck. Require support on both
  // sides of the body before placing a shoulder pivot at that height.
  let shY = clamp(neckY - 0.05, 0.6, 0.805);
  const supported = y => {
    const band = slice(y, 0.017, p=>Math.abs(p.z)<0.2 && Math.abs(p.x)<0.31);
    return [1,-1].every(side => {
      const xs=band.map(p=>side*p.x).filter(x=>x>0);
      return xs.length>=6 && quantile(xs,0.91,0)>0.142;
    });
  };
  if (!supported(shY)) {
    for(let step=1;step<=10;step++){
      const y=shY-step*0.01;
      if(y<0.6) break;
      if(supported(y) && supported(y-0.018)) {
        shY=Math.max(0.6,y-0.041);
        neckY=Math.min(neckY,shY+0.065);
        break;
      }
    }
  }
  const hipsY = clamp(crotchY + 0.04, 0.42, 0.53);
  const hipJointY = clamp(crotchY + 0.014, 0.4, 0.51);
  const spineY = hipsY + (shY - hipsY) * 0.28;
  const chestY = hipsY + (shY - hipsY) * 0.66;
  const headY = clamp(neckY + 0.06, shY + 0.08, 0.91);

  // Torso core half-width (mid-chest/waist)
  const torsoPts = pts.filter(
    (p) =>
      p.y >= hipsY + 0.03 &&
      p.y <= shY - 0.04 &&
      Math.abs(p.x) < 0.21 &&
      Math.abs(p.z) < 0.22,
  );
  const torsoHalfW = clamp(
    quantile(
      torsoPts.map((p) => Math.abs(p.x)),
      0.85,
      0.115,
    ),
    0.072,
    0.17,
  );
  const torsoZVals = torsoPts
    .filter((p) => Math.abs(p.x) < torsoHalfW * 0.92)
    .map((p) => p.z);
  const torsoHalfD = clamp(
    (quantile(torsoZVals, 0.86, 0.085) - quantile(torsoZVals, 0.14, -0.085)) *
      0.5,
    0.055,
    0.135,
  );

  // Use outlier-guarded geometric mid-depth so dense front details never pull spine/shoulders forward AND backpacks stay excluded!
  const levelZ = (y, def = 0) => {
    const zs = slice(y, 0.034, (p) => Math.abs(p.x) < 0.14 && Math.abs(p.z) < 0.24).map(
      (p) => p.z,
    );
    return clamp(midDepth1D(zs, def, 0.15), -0.085, 0.085);
  };
  const hipsZ = levelZ(hipsY, 0);
  const spineZ = levelZ(spineY, hipsZ);
  const chestZ = levelZ(chestY, hipsZ);
  const neckZ = levelZ(neckY, chestZ);
  const headZ = levelZ(headY, neckZ);
  const torsoBackZ = chestZ - torsoHalfD;
  const torsoFrontZ = chestZ + torsoHalfD;

  const headSlice = slice(headY, 0.045, (p) => Math.abs(p.x) < 0.24 && Math.abs(p.z) < 0.28);
  const hipsSlice = slice(hipsY, 0.04, (p) => Math.abs(p.x) < 0.24 && Math.abs(p.z) < 0.26);
  const headX = robustMedian(
    headSlice.map((p) => p.x),
    0,
  );
  const hipsX = robustMedian(
    hipsSlice.map((p) => p.x),
    0,
  );
  const headRawZ = robustMedian(
    headSlice.map((p) => p.z),
    chestZ,
  );

  // 3. Per-side Leg inference (Left s=+1, Right s=-1)
  const legs = {};
  for (const s of [1, -1]) {
    const legPool = pts.filter(
      (p) =>
        s * p.x > 0.008 &&
        s * p.x < 0.34 &&
        p.y >= 0.01 &&
        p.y <= hipJointY + 0.025 &&
        Math.abs(p.z - hipsZ) < 0.26,
    );
    let anklePts = legPool.filter((p) => p.y >= 0.06 && p.y <= 0.145);
    if (anklePts.length < 3) {
      anklePts = legPool.filter((p) => p.y >= 0.02 && p.y <= 0.19);
    }
    const footX =
      s *
      clamp(
        s *
          robustMedian(
            anklePts.map((p) => p.x),
            s * 0.1,
          ),
        0.042,
        0.23,
      );
    const footZ = clamp(
      robustMedian(
        anklePts.map((p) => p.z),
        hipsZ,
      ),
      hipsZ - 0.16,
      hipsZ + 0.16,
    );

    const kneeY = clamp(hipJointY * 0.56, 0.2, 0.31);
    const kneePts = legPool.filter(
      (p) => Math.abs(p.y - kneeY) <= 0.042 && Math.abs(p.x - footX) < 0.15,
    );
    const kneeX =
      s *
      clamp(
        s *
          robustMedian(
            kneePts.map((p) => p.x),
            footX * 0.86,
          ),
        0.04,
        0.22,
      );
    const kneeZ = clamp(
      robustMedian(
        kneePts.map((p) => p.z),
        (hipsZ + footZ) * 0.5 + 0.01,
      ),
      hipsZ - 0.14,
      hipsZ + 0.16,
    );

    const thighTopPts = legPool.filter(
      (p) =>
        p.y >= hipJointY - 0.095 &&
        p.y <= hipJointY - 0.01 &&
        s * p.x < Math.max(torsoHalfW * 1.15, Math.abs(kneeX) + 0.06),
    );
    const hipX =
      s *
      clamp(
        s *
          robustMedian(
            thighTopPts.map((p) => p.x),
            s * Math.min(torsoHalfW * 0.65, Math.abs(footX) * 0.72),
          ),
        0.048,
        0.138,
      );
    const hipZ = clamp(midDepth1D(thighTopPts.map(p=>p.z), hipsZ, 0.15),
      hipsZ - 0.032, hipsZ + 0.032);

    const toePts = legPool.filter(
      (p) => p.y <= 0.075 && Math.abs(p.x - footX) < 0.085,
    );
    const toeFrontZ = quantile(
      toePts.map((p) => p.z),
      0.9,
      footZ + 0.072,
    );
    const toeZ = clamp(
      Math.max(footZ + 0.052, toeFrontZ - 0.012),
      footZ + 0.045,
      footZ + 0.125,
    );

    const upLeg = V(hipX, hipJointY, hipZ);
    // Keep broad boot cuffs and skirt edges from forcing bowed knees.
    const axisX = hipX + (footX-hipX) * clamp((hipJointY-kneeY)/(hipJointY-0.092),0,1);
    const leg = V(clamp(kneeX, axisX-0.022, axisX+0.022), kneeY, kneeZ);
    const foot = V(footX, 0.092, footZ);
    const toe = V(footX, 0.042, toeZ);
    const rawLen = upLeg.distanceTo(leg) + leg.distanceTo(foot);

    legs[s] = {
      upLeg,
      leg,
      foot,
      toe,
      rawLen,
      pointCount: legPool.length,
      ankleCount: anklePts.length,
    };
  }

  // Limit asymmetric hip X and leg segment lengths
  const avgHipAbs = (Math.abs(legs[1].upLeg.x) + Math.abs(legs[-1].upLeg.x)) * 0.5;
  for (const s of [1, -1]) {
    legs[s].upLeg.x =
      s * clamp(Math.abs(legs[s].upLeg.x), avgHipAbs - 0.015, avgHipAbs + 0.015);
  }
  const thighL = legs[1].upLeg.distanceTo(legs[1].leg);
  const thighR = legs[-1].upLeg.distanceTo(legs[-1].leg);
  const maxThigh = Math.min(thighL, thighR) * 1.14;
  const shinL = legs[1].leg.distanceTo(legs[1].foot);
  const shinR = legs[-1].leg.distanceTo(legs[-1].foot);
  const maxShin = Math.min(shinL, shinR) * 1.14;
  for (const s of [1, -1]) {
    const L = legs[s];
    const dThigh = L.leg.clone().sub(L.upLeg);
    const tLen = dThigh.length();
    if (tLen > maxThigh && tLen > 1e-5) {
      L.leg.copy(L.upLeg).addScaledVector(dThigh.normalize(), maxThigh);
    }
    const dShin = L.foot.clone().sub(L.leg);
    const sLen = dShin.length();
    if (sLen > maxShin && sLen > 1e-5) {
      const prevFoot = L.foot.clone();
      L.foot.copy(L.leg).addScaledVector(dShin.normalize(), maxShin);
      L.toe.add(L.foot.clone().sub(prevFoot));
    }
  }

  // 4. Per-side Arm inference with measured shoulder Z, radial tracing & outlier rejection
  const arms = {};
  const measuredShZs = [];
  for (const s of [1, -1]) {
    const shBand = slice(
      shY,
      0.048,
      (p) =>
        s * p.x >= torsoHalfW * 0.68 &&
        s * p.x <= torsoHalfW * 1.48 &&
        Math.abs(p.z - chestZ) < 0.24,
    );
    if (shBand.length >= 6) {
      measuredShZs.push(midDepth1D(shBand.map((p) => p.z), chestZ));
    }
  }
  const symShZ = measuredShZs.length
    ? clamp(
        measuredShZs.reduce((a, b) => a + b, 0) / measuredShZs.length,
        chestZ - 0.055,
        chestZ + 0.045,
      )
    : chestZ;

  for (const s of [1, -1]) {
    const sideChest = slice(
      shY - 0.035,
      0.048,
      (p) => s * p.x > 0 && s * p.x < 0.24 && Math.abs(p.z - symShZ) < 0.22,
    );
    const chestSideW = clamp(
      quantile(
        sideChest.map((p) => s * p.x),
        0.85,
        torsoHalfW,
      ),
      0.085,
      0.195,
    );
    const shX = s * clamp(chestSideW * 0.84, 0.086, 0.18);
    const shPos = V(shX, shY, symShZ);

    const legGuardX = Math.max(
      Math.abs(legs[s].leg.x),
      Math.abs(legs[s].foot.x),
      torsoHalfW,
    );
    const armCandidates = pts.filter((p) => {
      if (s * p.x <= Math.abs(shX) * 0.78) return false;
      if (p.y < 0.18 || p.y > Math.min(1.05, shY + 0.3)) return false;
      if (Math.abs(p.z - chestZ) > 0.32) return false;
      if (p.y < hipJointY + 0.035 && s * p.x < legGuardX + 0.068) return false;
      const d = p.distanceTo(shPos);
      return d >= 0.03 && d <= 0.48;
    });

    const rings = [];
    let prevPt = shPos.clone();
    let prevDir = V(s * 0.75, -0.66, 0).normalize();
    let gapCount = 0;
    let propCut = false;

    for (let r = 0.05; r <= 0.445; r += 0.035) {
      let ringPts = armCandidates.filter(
        (p) => Math.abs(p.distanceTo(shPos) - r) <= 0.026,
      );
      if (rings.length >= 1 && ringPts.length) {
        const expPt = prevPt.clone().addScaledVector(prevDir, 0.035);
        const near = ringPts.filter(
          (p) => p.distanceTo(expPt) <= 0.125 || p.distanceTo(prevPt) <= 0.135,
        );
        if (near.length >= 2) ringPts = near;
      }
      if (ringPts.length < 3) {
        gapCount++;
        if (gapCount >= 2 && rings.length >= 2) break;
        continue;
      }
      const c = robustCenter3(ringPts, prevPt);
      const spread = median(
        ringPts.map((p) => p.distanceTo(c)),
        0,
      );
      if (rings.length >= 3 && spread > 0.105) {
        propCut = true;
        break;
      }
      rings.push({ r, center: c, count: ringPts.length, spread });
      const stepVec = c
        .clone()
        .sub(rings.length > 1 ? rings[rings.length - 2].center : shPos);
      if (stepVec.lengthSq() > 1e-6) prevDir = stepVec.normalize();
      prevPt = c;
      gapCount = 0;
    }

    const traced = rings.length >= 2;
    let elbow;
    let hand;
    let handTip;
    let reach = 0;

    if (traced) {
      reach = clamp(rings[rings.length - 1].r, 0.2, 0.42);
      const sampleAt = (targetR) => {
        const nodes = [{ r: 0, center: shPos }, ...rings];
        for (let i = 1; i < nodes.length; i++) {
          if (targetR <= nodes[i].r) {
            const a = nodes[i - 1];
            const b = nodes[i];
            const t = clamp((targetR - a.r) / Math.max(1e-5, b.r - a.r), 0, 1);
            return a.center.clone().lerp(b.center, t);
          }
        }
        const last = nodes[nodes.length - 1];
        const prev = nodes[nodes.length - 2];
        const dir = last.center.clone().sub(prev.center).normalize();
        return last.center.clone().addScaledVector(dir, targetR - last.r);
      };
      elbow = sampleAt(reach * 0.47);
      hand = sampleAt(reach * 0.85);
      handTip = sampleAt(reach * 1.0);
    } else {
      reach = 0;
      elbow = V(shX + s * 0.11, shY - 0.13, chestZ);
      hand = V(shX + s * 0.21, shY - 0.25, chestZ);
      handTip = V(shX + s * 0.25, shY - 0.3, chestZ);
    }

    arms[s] = {
      sh: shPos,
      elbow,
      hand,
      handTip,
      ringsCount: rings.length,
      reach,
      traced,
      propCut,
    };
  }

  // Limit asymmetric shoulder X and arm lengths (prevents prop inflation on one side!)
  const avgShAbs = (Math.abs(arms[1].sh.x) + Math.abs(arms[-1].sh.x)) * 0.5;
  for (const s of [1, -1]) {
    const newShX = s * clamp(Math.abs(arms[s].sh.x), avgShAbs - 0.02, avgShAbs + 0.02);
    arms[s].sh.x = newShX;
  }

  // Mirror fallback if exactly one arm was completely obscured by a shield/prop
  if (arms[1].traced !== arms[-1].traced) {
    const goodS = arms[1].traced ? 1 : -1;
    const badS = -goodS;
    const g = arms[goodS];
    const b = arms[badS];
    const relE = g.elbow.clone().sub(g.sh);
    const relH = g.hand.clone().sub(g.sh);
    const relT = g.handTip.clone().sub(g.sh);
    b.elbow = b.sh.clone().add(V(-relE.x, relE.y, relE.z));
    b.hand = b.sh.clone().add(V(-relH.x, relH.y, relH.z));
    b.handTip = b.sh.clone().add(V(-relT.x, relT.y, relT.z));
    b.reach = g.reach;
  }

  for (const arm of [arms[1],arms[-1]]) {
    // On a relaxed arm the front and back of a sleeve can outvote its
    // centre. Use the midpoint of the cross-section instead.
    if (arm.hand.y >= arm.sh.y-0.15 || Math.abs(arm.hand.z-arm.sh.z)>0.09) continue;
    const band = slice(arm.elbow.y,0.039,p=>Math.abs(p.x-arm.elbow.x)<0.038 &&
      Math.abs(p.z-arm.sh.z)<0.17);
    if(band.length>=12){
      const zs=band.map(p=>p.z);
      const middle=(quantile(zs,0.08)+quantile(zs,0.92))/2;
      arm.elbow.z=clamp(middle,arm.sh.z-0.065,arm.sh.z+0.045);
    }
  }
  const segLen = (a) => a.sh.distanceTo(a.elbow) + a.elbow.distanceTo(a.hand);
  const armLenL = segLen(arms[1]);
  const armLenR = segLen(arms[-1]);
  const minArmLen = clamp(Math.min(armLenL, armLenR), 0.19, 0.36);
  const maxAllowedArm = minArmLen * 1.18;

  for (const s of [1, -1]) {
    const a = arms[s];
    let dUpper = a.elbow.clone().sub(a.sh);
    let dFore = a.hand.clone().sub(a.elbow);
    let dTip = a.handTip.clone().sub(a.hand);
    let uLen = clamp(dUpper.length(), 0.095, 0.21);
    let fLen = clamp(dFore.length(), 0.09, 0.2);
    const total = uLen + fLen;
    if (total > maxAllowedArm) {
      const k = maxAllowedArm / total;
      uLen *= k;
      fLen *= k;
    }
    if (dUpper.lengthSq() < 1e-6) dUpper = V(s * 0.65, -0.76, 0);
    if (dFore.lengthSq() < 1e-6) dFore = dUpper.clone();
    if (dTip.lengthSq() < 1e-6) dTip = dFore.clone();
    a.elbow.copy(a.sh).addScaledVector(dUpper.normalize(), uLen);
    a.hand.copy(a.elbow).addScaledVector(dFore.normalize(), fLen);
    a.handTip.copy(a.hand).addScaledVector(dTip.normalize(), clamp(dTip.length(), 0.04, 0.075));
    a.finalLen = uLen + fLen;
  }

  // 5. Pose Reliability Assessment
  const reasons = [];
  if (!(coreWidthRatio >= 0.09 && coreWidthRatio <= 1.35)) {
    reasons.push("Karakter oranları dik duran insansı yapıya uymuyor.");
  }
  if (Math.abs(headX - hipsX) > 0.16 || Math.abs(headRawZ - hipsZ) > 0.24) {
    reasons.push("Karakter gövdesi aşırı eğik veya yan yatmış görünüyor.");
  }
  if (legs[1].pointCount < 6 || legs[-1].pointCount < 6) {
    reasons.push("Her iki bacak ayrı ayrı tespit edilemedi.");
  }
  if (legs[1].foot.x - legs[-1].foot.x < 0.035) {
    reasons.push("Bacaklar birbirinden yeterince ayrık değil.");
  }
  if (Math.abs((legs[1].foot.x + legs[-1].foot.x) * 0.5) > 0.18) {
    reasons.push("Bacaklar gövde eksenine göre aşırı kayık duruyor.");
  }
  if (
    legs[1].leg.y >= legs[1].upLeg.y - 0.04 ||
    legs[-1].leg.y >= legs[-1].upLeg.y - 0.04
  ) {
    reasons.push("Diz eklemleri normal ayakta duruş aralığında değil.");
  }
  if (!arms[1].traced && !arms[-1].traced) {
    reasons.push("Kollar gövdeden yeterince ayrık değil; açık kollu dik bir poz kullan.");
  }
  if (
    legs[1].pointCount >= 6 &&
    legs[-1].pointCount >= 6 &&
    Math.abs(legs[1].rawLen - legs[-1].rawLen) > 0.18
  ) {
    reasons.push("Bacak boyları aşırı asimetrik (çömelme veya tek ayak pozu olabilir).");
  }

  const reliable = reasons.length === 0;
  const warning = reliable
    ? ""
    : "Poz otomatik koşu ve iskelet için güvenilir bulunmadı: " +
      reasons.join(" ") +
      " Bozuk koşu animasyonu oluşmaması için orijinal model korundu.";

  const joints = {
    Hips: V(0, hipsY, hipsZ),
    Spine: V(0, spineY, spineZ),
    Chest: V(0, chestY, chestZ),
    Neck: V(0, neckY, neckZ),
    Head: V(0, headY, headZ),
    LeftUpperArm: arms[1].sh.clone(),
    LeftForeArm: arms[1].elbow.clone(),
    LeftHand: arms[1].hand.clone(),
    LeftUpLeg: legs[1].upLeg.clone(),
    LeftLeg: legs[1].leg.clone(),
    LeftFoot: legs[1].foot.clone(),
    LeftToeBase: legs[1].toe.clone(),
    RightUpperArm: arms[-1].sh.clone(),
    RightForeArm: arms[-1].elbow.clone(),
    RightHand: arms[-1].hand.clone(),
    RightUpLeg: legs[-1].upLeg.clone(),
    RightLeg: legs[-1].leg.clone(),
    RightFoot: legs[-1].foot.clone(),
    RightToeBase: legs[-1].toe.clone(),
  };

  // Optional user fine-tuning offsets (-15..+15 %)
  const adj = opts.jointAdjust || {};
  const shAdj = clamp(Number(adj.shoulder) || 0, -15, 15) * 0.0022;
  const hipAdj = clamp(Number(adj.hip) || 0, -15, 15) * 0.003;
  const kneeAdj = clamp(Number(adj.knee) || 0, -15, 15) * 0.003;
  if (shAdj) {
    for (const s of [1, -1]) {
      const k = s > 0 ? "Left" : "Right";
      const dx = s * shAdj;
      joints[k + "UpperArm"].x = s * clamp(Math.abs(joints[k + "UpperArm"].x) + shAdj, 0.06, 0.26);
      joints[k + "ForeArm"].x += dx;
      joints[k + "Hand"].x += dx;
      arms[s].sh.copy(joints[k + "UpperArm"]);
      arms[s].elbow.copy(joints[k + "ForeArm"]);
      arms[s].hand.copy(joints[k + "Hand"]);
      arms[s].handTip.x += dx;
    }
  }
  if (hipAdj) {
    joints.Hips.y = clamp(joints.Hips.y + hipAdj, 0.36, 0.58);
    joints.LeftUpLeg.y = clamp(joints.LeftUpLeg.y + hipAdj, 0.34, 0.56);
    joints.RightUpLeg.y = clamp(joints.RightUpLeg.y + hipAdj, 0.34, 0.56);
    legs[1].upLeg.y = joints.LeftUpLeg.y;
    legs[-1].upLeg.y = joints.RightUpLeg.y;
  }
  if (kneeAdj) {
    joints.LeftLeg.y = clamp(joints.LeftLeg.y + kneeAdj, 0.14, joints.LeftUpLeg.y - 0.06);
    joints.RightLeg.y = clamp(joints.RightLeg.y + kneeAdj, 0.14, joints.RightUpLeg.y - 0.06);
    legs[1].leg.y = joints.LeftLeg.y;
    legs[-1].leg.y = joints.RightLeg.y;
  }

  return {
    reliable,
    reasons,
    warning,
    H,
    cx,
    cz,
    yMin,
    yMax,
    pts,
    torsoHalfW,
    torsoHalfD,
    torsoBackZ,
    torsoFrontZ,
    crotchY,
    hipJointY,
    shY,
    chestZ,
    legs,
    arms,
    joints,
    propLock: ["left", "right"].includes(opts.propLock) ? opts.propLock : "none",
    mixamo: Boolean(opts.mixamo),
  };
}

const MIXAMO_BONE_MAP = {
  Hips: "mixamorig:Hips",
  Spine: "mixamorig:Spine",
  Chest: "mixamorig:Spine2",
  Neck: "mixamorig:Neck",
  Head: "mixamorig:Head",
  LeftUpperArm: "mixamorig:LeftArm",
  LeftForeArm: "mixamorig:LeftForeArm",
  LeftHand: "mixamorig:LeftHand",
  LeftUpLeg: "mixamorig:LeftUpLeg",
  LeftLeg: "mixamorig:LeftLeg",
  LeftFoot: "mixamorig:LeftFoot",
  LeftToeBase: "mixamorig:LeftToeBase",
  RightUpperArm: "mixamorig:RightArm",
  RightForeArm: "mixamorig:RightForeArm",
  RightHand: "mixamorig:RightHand",
  RightUpLeg: "mixamorig:RightUpLeg",
  RightLeg: "mixamorig:RightLeg",
  RightFoot: "mixamorig:RightFoot",
  RightToeBase: "mixamorig:RightToeBase",
};

const JOINT_HIERARCHY = [
  ["Hips", null],
  ["Spine", "Hips"],
  ["Chest", "Spine"],
  ["Neck", "Chest"],
  ["Head", "Neck"],
  ["LeftUpperArm", "Chest"],
  ["LeftForeArm", "LeftUpperArm"],
  ["LeftHand", "LeftForeArm"],
  ["LeftUpLeg", "Hips"],
  ["LeftLeg", "LeftUpLeg"],
  ["LeftFoot", "LeftLeg"],
  ["LeftToeBase", "LeftFoot"],
  ["RightUpperArm", "Chest"],
  ["RightForeArm", "RightUpperArm"],
  ["RightHand", "RightForeArm"],
  ["RightUpLeg", "Hips"],
  ["RightLeg", "RightUpLeg"],
  ["RightFoot", "RightLeg"],
  ["RightToeBase", "RightFoot"],
];

function buildRigAndAnimations(doc, buf, scene, analysis) {
  const { H, cx, cz, yMin, joints, propLock, mixamo } = analysis;
  const skin = doc.createSkin("OEMK");
  const bones = [];
  const by = {};

  function acc(type, arr) {
    return doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  }

  for (const [name, parent] of JOINT_HIERARCHY) {
    const v = joints[name].clone();
    const pos = V(v.x * H + cx, v.y * H + yMin, v.z * H + cz);
    const b = doc.createNode(mixamo ? MIXAMO_BONE_MAP[name] || name : name);
    const par = parent ? by[parent] : null;
    b.setTranslation(
      pos
        .clone()
        .sub(par?.pos || V())
        .toArray(),
    );
    (par?.b || scene).addChild(b);
    const entry = { name, parent, v, pos, b, i: bones.length };
    bones.push(entry);
    by[name] = entry;
    skin.addJoint(b);
  }

  const mats = bones.flatMap((o) =>
    new Matrix4().makeTranslation(-o.pos.x, -o.pos.y, -o.pos.z).toArray(),
  );
  skin
    .setSkeleton(by.Hips.b)
    .setInverseBindMatrices(acc("MAT4", new Float32Array(mats)));

  // Compute bind-angle compensation quaternions (reference pose -> normalized moving pose)
  const DOWN = V(0, -1, 0);
  const comp = {};
  for (const s of [1, -1]) {
    const k = s > 0 ? "Left" : "Right";
    const uUpLeg = by[k + "Leg"].v.clone().sub(by[k + "UpLeg"].v).normalize();
    const uLeg = by[k + "Foot"].v.clone().sub(by[k + "Leg"].v).normalize();
    const uFoot = by[k + "ToeBase"].v.clone().sub(by[k + "Foot"].v).normalize();
    const uUpArm = by[k + "ForeArm"].v
      .clone()
      .sub(by[k + "UpperArm"].v)
      .normalize();
    const uForeArm = by[k + "Hand"].v
      .clone()
      .sub(by[k + "ForeArm"].v)
      .normalize();

    const footHoriz = Math.hypot(uFoot.x, uFoot.z);
    const uFootRef =
      footHoriz > 1e-4
        ? V(0, uFoot.y, footHoriz).normalize()
        : V(0, -0.35, 0.937).normalize();

    const qUpLeg = safeUnitQuat(uUpLeg, DOWN, V(0, 0, s));
    const qLeg = safeUnitQuat(uLeg, DOWN, V(0, 0, s));
    const qFoot = safeUnitQuat(uFoot, uFootRef, V(0, 1, 0));

    // Damp sagittal Z noise in arm bind vectors so shoulders never hunch/shove forward in Idle/Walk/Run!
    const dampArmDir = (u) => {
      const deadZ = 0.26;
      const az = Math.abs(u.z);
      const effZ =
        az > deadZ ? Math.sign(u.z) * clamp((az - deadZ) * 0.55, 0, 0.42) : 0;
      const v = V(u.x, u.y, effZ);
      return v.lengthSq() > 1e-6 ? v.normalize() : DOWN.clone();
    };
    const qUpArm = safeUnitQuat(dampArmDir(uUpArm), DOWN, V(0, 0, -s));
    const qForeArm = safeUnitQuat(dampArmDir(uForeArm), DOWN, V(0, 0, -s));

    comp[k] = {
      qUpLeg,
      qUpLegInv: qUpLeg.clone().invert(),
      qLeg,
      qLegInv: qLeg.clone().invert(),
      qFoot,
      qUpArm,
      qUpArmInv: qUpArm.clone().invert(),
      qForeArm,
      qForeArmInv: qForeArm.clone().invert(),
      qHand: qForeArm.clone(),
    };
  }

  // Ground-contact lift when splayed legs straighten to vertical
  let groundLift = 0;
  for (const s of [1, -1]) {
    const k = s > 0 ? "Left" : "Right";
    const straightLen =
      by[k + "UpLeg"].v.distanceTo(by[k + "Leg"].v) +
      by[k + "Leg"].v.distanceTo(by[k + "Foot"].v);
    const bindDrop = by[k + "UpLeg"].v.y - by[k + "Foot"].v.y;
    groundLift = Math.max(groundLift, clamp(straightLen - bindDrop, 0, 0.055));
  }

  const eQ = (x = 0, y = 0, z = 0) =>
    new Quaternion().setFromEuler(new Euler(x, y, z, "YXZ"));

  const lockSide = propLock === "left" ? 1 : propLock === "right" ? -1 : 0;
  const waveSide = lockSide === 1 ? -1 : 1;
  const attackSide = lockSide === 1 ? 1 : -1;

  const clipNames = [];
  for (const [name, duration] of [
    ["Idle", 3],
    ["Walk", 1.08],
    ["Run", 0.72],
    ["Jump", 0.85],
    ["Fall", 0.9],
    ["Crouch", 2.0],
    ["Wave", 2.4],
    ["Attack", 1.1],
    ["Hit", 0.55],
    ["Death", 1.2],
  ]) {
    clipNames.push(name);
    const anim = doc.createAnimation(name);
    const N = 32;
    const times = acc(
      "SCALAR",
      Float32Array.from({ length: N + 1 }, (_, i) => (i * duration) / N),
    );
    const channel = (joint, path, out) => {
      const samp = doc
        .createAnimationSampler()
        .setInput(times)
        .setOutput(
          acc(path === "rotation" ? "VEC4" : "VEC3", new Float32Array(out)),
        )
        .setInterpolation("LINEAR");
      anim
        .addSampler(samp)
        .addChannel(
          doc
            .createAnimationChannel()
            .setTargetNode(by[joint].b)
            .setTargetPath(path)
            .setSampler(samp),
        );
    };

    const run = name === "Run";
    const moving = run || name === "Walk";
    const isJump = name === "Jump";
    const isFall = name === "Fall";
    const isCrouch = name === "Crouch";
    const isHit = name === "Hit";
    const isDeath = name === "Death";
    const data = {};
    const prevQ = {};
    const trans = [];

    const pushQ = (joint, q) => {
      const out = q.clone().normalize();
      const prev = prevQ[joint];
      if (prev && prev.dot(out) < 0) {
        out.set(-out.x, -out.y, -out.z, -out.w);
      }
      prevQ[joint] = out;
      (data[joint] ??= []).push(out.x, out.y, out.z, out.w);
    };

    for (let i = 0; i <= N; i++) {
      const f = i / N;
      const t = f * 2 * Math.PI;
      const c = Math.cos(t);
      const sn = Math.sin(t);
      const attack = name === "Attack" ? Math.sin(Math.PI * f) ** 4 : 0;
      const wave =
        name === "Wave" ? Math.min(1, Math.sin(Math.PI * f) * 2) ** 2 : 0;
      // Jump phase: anticipation dip -> airborne arc -> landing dip
      const jumpArc = isJump ? Math.sin(Math.PI * clamp((f - 0.14) / 0.72, 0, 1)) : 0;
      const jumpDip = isJump
        ? (f < 0.16 ? Math.sin((f / 0.16) * Math.PI) : 0) +
          (f > 0.84 ? Math.sin(((f - 0.84) / 0.16) * Math.PI) : 0)
        : 0;
      const hitAmt = isHit ? Math.sin(Math.PI * f) ** 1.4 : 0;
      const deathAmt = isDeath ? Math.min(1, f * 1.35) ** 1.8 : 0;

      const pos = by.Hips.pos.clone();
      let dy = groundLift;
      if (moving) dy += (run ? 0.042 : 0.016) * sn * sn - 0.008;
      else if (isJump) dy += jumpArc * 0.24 - jumpDip * 0.075;
      else if (isFall) dy += 0.06 + 0.018 * sn;
      else if (isCrouch) dy += -0.145 + 0.008 * sn;
      else if (isHit) dy += -0.025 * hitAmt;
      else if (isDeath) dy += -by.Hips.v.y * 0.78 * deathAmt;
      else dy += 0.004 * sn;
      pos.y += H * dy;
      pos.x += H * (moving ? 0.011 * sn : 0);
      if (isHit) pos.z -= H * 0.045 * hitAmt;
      if (isDeath) pos.z -= H * 0.28 * deathAmt;
      trans.push(pos.x, pos.y, pos.z);

      pushQ(
        "Hips",
        eQ(
          (run ? 0.1 : 0) +
            (isCrouch ? 0.22 : 0) +
            (isJump ? 0.14 * jumpDip - 0.08 * jumpArc : 0) -
            0.28 * hitAmt -
            1.46 * deathAmt,
          moving ? 0.085 * c : isHit ? 0.18 * hitAmt : 0,
          moving ? 0.03 * sn : isDeath ? 0.12 * deathAmt : 0,
        ),
      );
      pushQ(
        "Spine",
        eQ(
          attack * 0.16 + (isCrouch ? 0.26 : 0) - 0.25 * hitAmt,
          attack * -0.34 * (-attackSide),
          0,
        ),
      );
      pushQ(
        "Chest",
        eQ(
          0.016 * sn + (isCrouch ? 0.14 : 0) - 0.18 * hitAmt,
          moving ? -0.19 * c : 0.032 * sn,
          -wave * 0.07 * waveSide,
        ),
      );
      pushQ("Neck", eQ(isCrouch ? -0.22 : 0, 0, 0));
      pushQ(
        "Head",
        eQ(
          -0.02 * sn - (run ? 0.08 : 0) - (isCrouch ? 0.18 : 0) - 0.28 * hitAmt + 0.22 * deathAmt,
          moving ? 0.075 * c : 0.08 * sn,
          wave * 0.075 * waveSide,
        ),
      );

      for (const s of [1, -1]) {
        const k = s > 0 ? "Left" : "Right";
        const cm = comp[k];
        const ph = c * s;
        const lift = Math.max(0, -sn * s);
        const a = s === attackSide ? attack : 0;
        const v = s === waveSide ? wave : 0;
        const isLocked = s === lockSide;

        // Legs: canonical sagittal pose composed over bind-angle compensation
        let upLegX = moving
          ? -(run ? 0.68 : 0.41) * ph - (run ? 0.44 : 0.22) * lift
          : -0.04 * attack;
        let legX = moving ? (run ? 1.08 : 0.54) * lift + 0.045 : attack * 0.18;
        let footX = moving ? -0.42 * lift + 0.18 * ph : 0;

        if (isJump) {
          upLegX = -0.58 * jumpArc - 0.42 * jumpDip + (s > 0 ? -0.1 : 0.06) * jumpArc;
          legX = 0.96 * jumpArc + 0.78 * jumpDip;
          footX = 0.35 * jumpArc - 0.3 * jumpDip;
        } else if (isFall) {
          upLegX = -0.34 + 0.14 * sn * s;
          legX = 0.62 - 0.12 * sn * s;
          footX = 0.28;
        } else if (isCrouch) {
          upLegX = -0.82;
          legX = 1.48;
          footX = -0.58;
        } else if (isHit) {
          upLegX = -0.14 * hitAmt;
          legX = 0.22 * hitAmt;
        } else if (isDeath) {
          upLegX = -0.12 * deathAmt;
          legX = 0.18 * deathAmt;
        }

        const qUpLegAnim = eQ(upLegX, 0, isDeath ? s * 0.14 * deathAmt : 0);
        const qLegAnim = eQ(legX, 0, 0);
        if (moving || isCrouch || isHit || name==="Attack") {
          // Ankle rotation is local to the shin. Counter the bend of the
          // parent chain before adding toe-off and heel strike.
          const hipPitch = (run ? 0.1 : 0) + (isCrouch ? 0.22 : 0) - 0.28 * hitAmt;
          const pitch = moving ? -(run ? 0.25 : 0.12)*ph + (run ? 0.44 : 0.18)*lift : 0;
          footX=pitch-upLegX-legX-hipPitch;
        }
        const qFootAnim = eQ(footX, 0, 0);

        pushQ(k + "UpLeg", qUpLegAnim.clone().multiply(cm.qUpLeg));
        pushQ(
          k + "Leg",
          cm.qUpLegInv.clone().multiply(qLegAnim).multiply(cm.qLeg),
        );
        pushQ(
          k + "Foot",
          cm.qLegInv.clone().multiply(qFootAnim).multiply(cm.qFoot),
        );

        // Arms: canonical relaxed/swinging pose composed over damped bind-angle compensation
        const swingScale = isLocked ? 0.52 : 1.0;
        const torsoClear = clamp(
          0.17 + Math.max(0, (analysis.torsoHalfW || 0.115) - 0.115) * 1.35,
          0.17,
          0.32,
        );
        const armOut = moving ? torsoClear * 0.92 : torsoClear + 0.03;
        let upArmX =
          (moving ? (run ? 0.76 : 0.43) * ph * swingScale : 0.025 * sn) -
          1.42 * a -
          0.22 * v;
        let upArmZ = s * (armOut + v * 2.15 + a * 0.14 + (isLocked ? 0.07 : 0));
        let foreArmX =
          (isLocked
            ? -(run ? 0.85 : 0.42)
            : -(run ? 0.94 : moving ? 0.28 : 0.14)) -
          (isLocked ? 0.02 : 0.07) * sn -
          0.42 * a;
        let foreArmZ = s * v * (0.45 + 0.32 * Math.sin(t * 3));

        if (isJump) {
          upArmX = -0.95 * jumpArc + 0.32 * jumpDip;
          upArmZ = s * (armOut + 0.65 * jumpArc);
          foreArmX = -0.68 * jumpArc - 0.25 * jumpDip;
        } else if (isFall) {
          upArmX = -0.55 + 0.18 * sn * s;
          upArmZ = s * (1.15 + 0.15 * c);
          foreArmX = -0.45;
        } else if (isCrouch) {
          upArmX = -0.32;
          upArmZ = s * 0.26;
          foreArmX = -0.78;
        } else if (isHit) {
          upArmX = -0.38 * hitAmt;
          upArmZ = s * (armOut + 0.58 * hitAmt);
          foreArmX = -0.42 * hitAmt;
        } else if (isDeath) {
          upArmX = -0.15 * deathAmt;
          upArmZ = s * (armOut + 0.72 * deathAmt);
          foreArmX = -0.18 * deathAmt;
        }

        const qUpArmAnim = eQ(upArmX, 0, upArmZ);
        const qForeArmAnim = eQ(foreArmX, 0, foreArmZ);
        const qHandAnim = isLocked
          ? new Quaternion()
          : eQ(0, 0.08 * sn, s * v * 0.24 * Math.sin(t * 3));

        pushQ(k + "UpperArm", qUpArmAnim.clone().multiply(cm.qUpArm));
        pushQ(
          k + "ForeArm",
          cm.qUpArmInv.clone().multiply(qForeArmAnim).multiply(cm.qForeArm),
        );
        pushQ(
          k + "Hand",
          cm.qForeArmInv.clone().multiply(qHandAnim).multiply(cm.qHand),
        );
      }
      // Measure the soles in the actual animated hierarchy. Compensate the
      // pelvis once per frame, keeping jump/fall/death root motion intact.
      if (!isJump && !isFall && !isDeath) {
        const rot = n => new Quaternion().fromArray(data[n], i*4);
        const root = rot("Hips");
        let low = Infinity;
        for(const k of ["Left","Right"]){
          const hip = by[k+"UpLeg"].v, knee=by[k+"Leg"].v;
          const ankle = by[k+"Foot"].v, toe=by[k+"ToeBase"].v;
          const thighQ=root.clone().multiply(rot(k+"UpLeg"));
          const shinQ=thighQ.clone().multiply(rot(k+"Leg"));
          const footQ=shinQ.clone().multiply(rot(k+"Foot"));
          const ankleY=by.Hips.v.y + hip.clone().sub(by.Hips.v).applyQuaternion(root).y
            + knee.clone().sub(hip).applyQuaternion(thighQ).y
            + ankle.clone().sub(knee).applyQuaternion(shinQ).y;
          for(const z of [-0.035, Math.max(0.05,toe.z-ankle.z)]){
            low=Math.min(low,ankleY + V(0,-ankle.y,z).applyQuaternion(footQ).y);
          }
        }
        const flight=run ? 0.019*Math.pow(c,6) : 0;
        trans[trans.length-2]=by.Hips.pos.y + H * (clamp(-low,-0.23,0.09)+flight);
      }
    }

    channel("Hips", "translation", trans);
    for (const [k, arr] of Object.entries(data)) channel(k, "rotation", arr);
  }

  return { skin, bones, by, comp, clipNames, acc };
}

function buildBoneProxyGeometry(bindPositions, pairs) {
  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of bindPositions) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  const skelScale = Math.max(maxY - minY, maxX - minX, maxZ - minZ, 0.1);
  const jr = clamp(skelScale * 0.016, 0.004, 0.05);

  const positions = [];
  const normals = [];
  const joints = [];
  const weights = [];
  const indices = [];

  const pushTri = (a, b, c, jointIdx) => {
    const ab = b.clone().sub(a);
    const ac = c.clone().sub(a);
    const n = ab.cross(ac);
    if (n.lengthSq() > 1e-12) n.normalize();
    else n.set(0, 1, 0);
    const base = positions.length / 3;
    for (const v of [a, b, c]) {
      positions.push(v.x, v.y, v.z);
      normals.push(n.x, n.y, n.z);
      joints.push(jointIdx, 0, 0, 0);
      weights.push(1, 0, 0, 0);
    }
    indices.push(base, base + 1, base + 2);
  };

  // Octahedral bone prisms along each parent->child segment
  for (const [pi, ci] of pairs) {
    const a = bindPositions[pi];
    const b = bindPositions[ci];
    if (!a || !b) continue;
    const dir = b.clone().sub(a);
    const len = dir.length();
    if (len < 1e-5) continue;
    const dn = dir.clone().divideScalar(len);
    const ref = Math.abs(dn.y) < 0.9 ? V(0, 1, 0) : V(1, 0, 0);
    const u = ref.clone().cross(dn).normalize();
    const v = dn.clone().cross(u).normalize();
    const m = a.clone().addScaledVector(dn, len * 0.22);
    const r = clamp(len * 0.135, jr * 0.72, skelScale * 0.032);
    const p0 = m.clone().addScaledVector(u, r);
    const p1 = m.clone().addScaledVector(v, r);
    const p2 = m.clone().addScaledVector(u, -r);
    const p3 = m.clone().addScaledVector(v, -r);
    pushTri(a, p1, p0, pi);
    pushTri(a, p2, p1, pi);
    pushTri(a, p3, p2, pi);
    pushTri(a, p0, p3, pi);
    pushTri(b, p0, p1, pi);
    pushTri(b, p1, p2, pi);
    pushTri(b, p2, p3, pi);
    pushTri(b, p3, p0, pi);
  }

  // Joint markers (octahedra) so every joint and leaf tip is clearly visible
  for (let ji = 0; ji < bindPositions.length; ji++) {
    const c = bindPositions[ji];
    if (!c) continue;
    const px = c.clone().add(V(jr, 0, 0));
    const nx = c.clone().add(V(-jr, 0, 0));
    const py = c.clone().add(V(0, jr, 0));
    const ny = c.clone().add(V(0, -jr, 0));
    const pz = c.clone().add(V(0, 0, jr));
    const nz = c.clone().add(V(0, 0, -jr));
    pushTri(py, px, pz, ji);
    pushTri(py, pz, nx, ji);
    pushTri(py, nx, nz, ji);
    pushTri(py, nz, px, ji);
    pushTri(ny, pz, px, ji);
    pushTri(ny, nx, pz, ji);
    pushTri(ny, nz, nx, ji);
    pushTri(ny, px, nz, ji);
  }

  const vCount = positions.length / 3;
  const jointArr =
    bindPositions.length > 255
      ? new Uint16Array(joints)
      : new Uint8Array(joints);
  const indexArr =
    vCount > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    joints: jointArr,
    weights: new Float32Array(weights),
    indices: indexArr,
  };
}

function attachBoneProxyMesh(doc, buf, scene, skin, bindPositions, pairs, name = "SkeletonProxy") {
  const geo = buildBoneProxyGeometry(bindPositions, pairs);
  const acc = (type, arr) =>
    doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  const mat = doc
    .createMaterial("BoneProxy")
    .setBaseColorFactor([0.16, 0.82, 0.72, 1])
    .setMetallicFactor(0.15)
    .setRoughnessFactor(0.35)
    .setDoubleSided(true);
  const prim = doc
    .createPrimitive()
    .setMode(4)
    .setMaterial(mat)
    .setAttribute("POSITION", acc("VEC3", geo.positions))
    .setAttribute("NORMAL", acc("VEC3", geo.normals))
    .setAttribute("JOINTS_0", acc("VEC4", geo.joints))
    .setAttribute("WEIGHTS_0", acc("VEC4", geo.weights))
    .setIndices(acc("SCALAR", geo.indices));
  const mesh = doc.createMesh(name).addPrimitive(prim);
  const node = doc
    .createNode(name)
    .setMesh(mesh)
    .setSkin(skin)
    .setExtras({ skeletonOnly: true });
  scene.addChild(node);
  return node;
}

async function writeGeneratedSkeletonGlb(dst, analysis) {
  const doc = new Document();
  const root = doc.getRoot();
  const buf = doc.createBuffer("skeleton");
  const scene = doc.createScene("SkeletonScene");
  root.setDefaultScene(scene);
  scene.setExtras({ skeletonOnly: true, preservedExisting: false });

  const { skin, bones, by, clipNames } = buildRigAndAnimations(
    doc,
    buf,
    scene,
    analysis,
  );
  const bindPositions = bones.map((b) => b.pos.clone());
  const pairs = [];
  for (const b of bones) {
    if (b.parent && by[b.parent]) pairs.push([by[b.parent].i, b.i]);
  }
  attachBoneProxyMesh(doc, buf, scene, skin, bindPositions, pairs);
  await io.write(dst, doc);
  return {
    applied: true,
    skipped: false,
    preservedExisting: false,
    jointCount: bones.length,
    clipNames,
    warning: "",
  };
}

async function extractExistingSkeletonDoc(origDoc, dst) {
  const origRoot = origDoc.getRoot();
  const origSkins = origRoot.listSkins();
  const origAnims = origRoot.listAnimations();

  const keepSet = new Set();
  const addAncestors = (node) => {
    let cur = node;
    while (cur) {
      if (keepSet.has(cur)) break;
      keepSet.add(cur);
      cur = cur.getParentNode();
    }
  };

  for (const skin of origSkins) {
    for (const j of skin.listJoints()) addAncestors(j);
    if (skin.getSkeleton()) addAncestors(skin.getSkeleton());
  }
  for (const anim of origAnims) {
    for (const ch of anim.listChannels()) {
      const target = ch.getTargetNode();
      const path = ch.getTargetPath();
      if (target && path !== "weights") addAncestors(target);
    }
  }

  const doc = new Document();
  const root = doc.getRoot();
  const buf = doc.createBuffer("skeleton");
  const scene = doc.createScene("SkeletonScene");
  root.setDefaultScene(scene);
  scene.setExtras({ skeletonOnly: true, preservedExisting: true });

  const acc = (type, arr, normalized = false) => {
    const a = doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
    if (normalized) a.setNormalized(true);
    return a;
  };

  const nodeMap = new Map();
  for (const origNode of keepSet) {
    const nn = doc.createNode(origNode.getName());
    nn.setTranslation([...origNode.getTranslation()]);
    nn.setRotation([...origNode.getRotation()]);
    nn.setScale([...origNode.getScale()]);
    const ex = origNode.getExtras();
    if (ex && Object.keys(ex).length) nn.setExtras({ ...ex });
    nodeMap.set(origNode, nn);
  }
  for (const [origNode, nn] of nodeMap) {
    const par = origNode.getParentNode();
    if (par && nodeMap.has(par)) nodeMap.get(par).addChild(nn);
    else scene.addChild(nn);
  }

  let totalJoints = 0;
  for (let sIdx = 0; sIdx < origSkins.length; sIdx++) {
    const origSkin = origSkins[sIdx];
    const newSkin = doc.createSkin(origSkin.getName() || "Skeleton" + sIdx);
    const origJoints = origSkin.listJoints();
    totalJoints += origJoints.length;

    const jointIdxMap = new Map();
    for (let i = 0; i < origJoints.length; i++) {
      const j = origJoints[i];
      jointIdxMap.set(j, i);
      newSkin.addJoint(nodeMap.get(j));
    }
    if (origSkin.getSkeleton() && nodeMap.has(origSkin.getSkeleton())) {
      newSkin.setSkeleton(nodeMap.get(origSkin.getSkeleton()));
    } else if (origJoints.length) {
      newSkin.setSkeleton(nodeMap.get(origJoints[0]));
    }

    const origIbm = origSkin.getInverseBindMatrices();
    let ibmArr;
    if (origIbm?.getArray()?.length === origJoints.length * 16) {
      ibmArr = new Float32Array(origIbm.getArray());
    } else {
      ibmArr = new Float32Array(origJoints.length * 16);
      const m = new Matrix4();
      for (let i = 0; i < origJoints.length; i++) {
        m.fromArray(origJoints[i].getWorldMatrix()).invert();
        ibmArr.set(m.toArray(), i * 16);
      }
    }
    newSkin.setInverseBindMatrices(acc("MAT4", ibmArr));

    const bindPositions = [];
    const m = new Matrix4();
    for (let i = 0; i < origJoints.length; i++) {
      m.fromArray(ibmArr, i * 16);
      if (Math.abs(m.determinant()) > 1e-10) {
        m.invert();
        bindPositions.push(new Vector3().setFromMatrixPosition(m));
      } else {
        const wm = new Matrix4().fromArray(origJoints[i].getWorldMatrix());
        bindPositions.push(new Vector3().setFromMatrixPosition(wm));
      }
    }
    const pairs = [];
    for (let i = 0; i < origJoints.length; i++) {
      const par = origJoints[i].getParentNode();
      if (par && jointIdxMap.has(par)) {
        pairs.push([jointIdxMap.get(par), i]);
      }
    }
    attachBoneProxyMesh(
      doc,
      buf,
      scene,
      newSkin,
      bindPositions,
      pairs,
      origSkins.length > 1 ? "SkeletonProxy_" + sIdx : "SkeletonProxy",
    );
  }

  // Fallback if an animated GLB has hierarchy animations without a Skin
  if (!origSkins.length && nodeMap.size) {
    const nodesArr = [...keepSet];
    const idxMap = new Map(nodesArr.map((n, i) => [n, i]));
    const fallbackSkin = doc.createSkin("AnimatedHierarchy");
    const ibmArr = new Float32Array(nodesArr.length * 16);
    const bindPositions = [];
    const m = new Matrix4();
    for (let i = 0; i < nodesArr.length; i++) {
      fallbackSkin.addJoint(nodeMap.get(nodesArr[i]));
      m.fromArray(nodesArr[i].getWorldMatrix());
      bindPositions.push(new Vector3().setFromMatrixPosition(m));
      m.invert();
      ibmArr.set(m.toArray(), i * 16);
    }
    fallbackSkin
      .setSkeleton(nodeMap.get(nodesArr[0]))
      .setInverseBindMatrices(acc("MAT4", ibmArr));
    const pairs = [];
    for (let i = 0; i < nodesArr.length; i++) {
      const par = nodesArr[i].getParentNode();
      if (par && idxMap.has(par)) pairs.push([idxMap.get(par), i]);
    }
    attachBoneProxyMesh(doc, buf, scene, fallbackSkin, bindPositions, pairs);
    totalJoints = nodesArr.length;
  }

  const clipNames = [];
  for (const origAnim of origAnims) {
    const newAnim = doc.createAnimation(origAnim.getName());
    const samplerMap = new Map();
    let chCount = 0;
    for (const ch of origAnim.listChannels()) {
      const target = ch.getTargetNode();
      const path = ch.getTargetPath();
      if (!target || !nodeMap.has(target) || path === "weights") continue;
      const origSamp = ch.getSampler();
      const inA = origSamp?.getInput();
      const outA = origSamp?.getOutput();
      if (!inA?.getArray() || !outA?.getArray()) continue;
      if (!samplerMap.has(origSamp)) {
        const inArr = inA.getArray().slice();
        const outArr = outA.getArray().slice();
        const newSamp = doc
          .createAnimationSampler()
          .setInput(acc(inA.getType(), inArr, inA.getNormalized()))
          .setOutput(acc(outA.getType(), outArr, outA.getNormalized()))
          .setInterpolation(origSamp.getInterpolation());
        newAnim.addSampler(newSamp);
        samplerMap.set(origSamp, newSamp);
      }
      newAnim.addChannel(
        doc
          .createAnimationChannel()
          .setTargetNode(nodeMap.get(target))
          .setTargetPath(path)
          .setSampler(samplerMap.get(origSamp)),
      );
      chCount++;
    }
    if (chCount > 0) clipNames.push(origAnim.getName());
    else newAnim.dispose();
  }

  await io.write(dst, doc);
  return {
    applied: true,
    skipped: false,
    preservedExisting: true,
    jointCount: totalJoints,
    clipNames,
    warning: "",
  };
}

export async function extractSkeleton(src, dst, opts = {}) {
  const doc = await readDoc(src);
  const root = doc.getRoot();
  if (root.listSkins().length || root.listAnimations().length) {
    return extractExistingSkeletonDoc(doc, dst);
  }
  const analysis = analyzeCharacter(doc, opts);
  if (!analysis.reliable) {
    return {
      applied: false,
      skipped: true,
      preservedExisting: false,
      warning: analysis.warning,
      reasons: analysis.reasons,
      jointCount: 0,
      clipNames: [],
    };
  }
  return writeGeneratedSkeletonGlb(dst, analysis);
}

function isCarriedPropPoint(pt, analysis) {
  const {
    torsoHalfW,
    torsoBackZ,
    crotchY,
    hipJointY,
    shY,
    chestZ,
    arms,
    legs,
    joints,
  } = analysis;

  // 1. Protect core head, neck, and central torso cylinder
  const inHead =
    pt.y > shY + 0.035 &&
    Math.hypot(pt.x - joints.Head.x, pt.z - joints.Head.z) < 0.135;
  if (inHead) return false;

  // 2. Protect both legs and chunky boots
  for (const s of [1, -1]) {
    const leg = legs[s];
    const legOuterX = Math.max(
      Math.abs(leg.leg.x),
      Math.abs(leg.foot.x),
      torsoHalfW,
    );
    if (
      pt.y < hipJointY + 0.04 &&
      (distToSeg(pt, leg.upLeg, leg.leg) < 0.125 ||
        distToSeg(pt, leg.leg, leg.foot) < 0.125 ||
        (pt.y < 0.22 &&
          (distToSeg(pt, leg.foot, leg.toe) < 0.145 ||
            (s * pt.x >= -0.02 && s * pt.x < legOuterX + 0.12))))
    ) {
      return false;
    }
  }

  // 3. Back-mounted items (backpack, cape, quiver, back-sheathed weapon/shield)
  const backCutZ = torsoBackZ - 0.055;
  if (
    pt.z < backCutZ &&
    pt.y >= crotchY - 0.06 &&
    pt.y <= shY + 0.24 &&
    Math.abs(pt.x) < torsoHalfW * 2.35
  ) {
    // Ensure not part of upper arm or forearm
    let nearArm = false;
    for (const s of [1, -1]) {
      const a = arms[s];
      if (
        distToSeg(pt, a.sh, a.elbow) < 0.068 ||
        distToSeg(pt, a.elbow, a.hand) < 0.06
      ) {
        nearArm = true;
        break;
      }
    }
    if (!nearArm) return true;
  }

  // 4. Handheld items protruding beyond symmetric hand / arm reach on either side
  const symArmLen = Math.min(arms[1].finalLen, arms[-1].finalLen);
  const symHandTipX = Math.min(
    Math.abs(arms[1].handTip.x),
    Math.abs(arms[-1].handTip.x),
  );
  for (const s of [1, -1]) {
    const sideX = s * pt.x;
    if (sideX <= 0.01) continue;
    const a = arms[s];
    const leg = legs[s];
    const legOuterX = Math.max(
      Math.abs(leg.leg.x),
      Math.abs(leg.foot.x),
      torsoHalfW,
    );
    // Protect torso core
    if (
      Math.abs(pt.x) < torsoHalfW * 1.1 &&
      Math.abs(pt.z - chestZ) < 0.155 &&
      pt.y > crotchY - 0.03
    ) {
      continue;
    }
    // Protect upper arm and proximal forearm (leave wrist/prop beyond symmetric arm length eligible)
    const dUpper = distToSeg(pt, a.sh, a.elbow);
    const dFore = distToSeg(pt, a.elbow, a.hand);
    const dToSh = Math.hypot(pt.x - a.sh.x, pt.y - a.sh.y, pt.z - a.sh.z);
    if (dUpper < 0.072 && dToSh < symArmLen * 0.92) continue;
    if (dFore < 0.058 && dToSh < symArmLen * 0.98) continue;

    const clearOfLegs =
      pt.y >= Math.min(a.hand.y, hipJointY) - 0.11 ||
      sideX > legOuterX + 0.14;
    const beyondReach = clearOfLegs && dToSh > symArmLen * 1.0 + 0.018;
    const farLateral =
      sideX > Math.max(legOuterX + 0.06, symHandTipX + 0.025) &&
      pt.y < a.sh.y + 0.34 &&
      (pt.y >= 0.22 || sideX > legOuterX + 0.16);
    const protrudingHandZ =
      Math.abs(pt.z - chestZ) > 0.19 &&
      sideX > torsoHalfW * 0.72 &&
      pt.y >= hipJointY - 0.04 &&
      Math.hypot(pt.x - a.hand.x, pt.y - a.hand.y, pt.z - a.hand.z) < 0.65;
    if (beyondReach || farLateral || protrudingHandZ) return true;
  }

  return false;
}

function compactPrimitiveByTris(doc, prim, keepTriIndices) {
  const oldIndicesAcc = prim.getIndices();
  const posAttr = prim.getAttribute("POSITION");
  if (!posAttr) return 0;
  const vCount = posAttr.getCount();
  const getIdx = oldIndicesAcc
    ? (k) => oldIndicesAcc.getScalar(k)
    : (k) => k;
  const remap = new Int32Array(vCount).fill(-1);
  const usedVerts = [];
  const newIndices = [];

  for (const tri of keepTriIndices) {
    const base = tri * 3;
    const i0 = getIdx(base);
    const i1 = getIdx(base + 1);
    const i2 = getIdx(base + 2);
    for (const vi of [i0, i1, i2]) {
      let ni = remap[vi];
      if (ni === -1) {
        ni = usedVerts.length;
        remap[vi] = ni;
        usedVerts.push(vi);
      }
      newIndices.push(ni);
    }
  }

  if (!newIndices.length) return 0;
  const buf = doc.getRoot().listBuffers()[0] || doc.createBuffer();
  const newVCount = usedVerts.length;

  for (const sem of prim.listSemantics()) {
    const attr = prim.getAttribute(sem);
    const arr = attr.getArray();
    const es = attr.getElementSize();
    const Ctor = arr.constructor;
    const outArr = new Ctor(newVCount * es);
    for (let ni = 0; ni < newVCount; ni++) {
      const oi = usedVerts[ni];
      const srcOff = oi * es;
      const dstOff = ni * es;
      for (let k = 0; k < es; k++) outArr[dstOff + k] = arr[srcOff + k];
    }
    const newAttr = doc
      .createAccessor()
      .setType(attr.getType())
      .setNormalized(attr.getNormalized())
      .setArray(outArr)
      .setBuffer(buf);
    prim.setAttribute(sem, newAttr);
  }

  const IdxCtor = newVCount > 65535 ? Uint32Array : Uint16Array;
  const newIdxAcc = doc
    .createAccessor()
    .setType("SCALAR")
    .setArray(new IdxCtor(newIndices))
    .setBuffer(buf);
  prim.setIndices(newIdxAcc);
  return keepTriIndices.length;
}

function bakeSingleMeshNode(doc) {
  const r = doc.getRoot();
  const scene = r.listScenes()[0];
  const meshNodes = r.listNodes().filter((n) => n.getMesh());
  if (!meshNodes.length) {
    throw Error("Modelde işlenebilir üçgen yüzey bulunamadı.");
  }
  const node = meshNodes[0];
  const primaryMesh = node.getMesh();
  const worlds = meshNodes.map((mn) => mn.getWorldMatrix());
  for (let idx = 0; idx < meshNodes.length; idx++) {
    const mn = meshNodes[idx];
    const m = mn.getMesh();
    const wArr = worlds[idx];
    const isIdentity =
      Math.abs(wArr[0] - 1) < 1e-6 &&
      Math.abs(wArr[5] - 1) < 1e-6 &&
      Math.abs(wArr[10] - 1) < 1e-6 &&
      Math.abs(wArr[15] - 1) < 1e-6 &&
      Math.abs(wArr[12]) < 1e-6 &&
      Math.abs(wArr[13]) < 1e-6 &&
      Math.abs(wArr[14]) < 1e-6;
    for (const p of [...m.listPrimitives()]) {
      if (!isIdentity) transformPrimitive(p, wArr);
      if (mn !== node) {
        m.removePrimitive(p);
        primaryMesh.addPrimitive(p);
      }
    }
  }
  node.getParentNode()?.removeChild(node);
  scene.addChild(node);
  node.setMatrix(new Matrix4().toArray());
  for (let idx = 1; idx < meshNodes.length; idx++) {
    const mn = meshNodes[idx];
    const m = mn.getMesh();
    mn.setMesh(null);
    if (!mn.listChildren().length) mn.dispose();
    if (m && m !== primaryMesh) m.dispose();
  }
  return { node, primaryMesh };
}

function splitTriConnectedComponents(prim, triList) {
  if (!triList.length) return [];
  const idxAcc = prim.getIndices();
  const getIdx = idxAcc ? (k) => idxAcc.getScalar(k) : (k) => k;
  const vToTris = new Map();
  for (let i = 0; i < triList.length; i++) {
    const t = triList[i];
    for (let k = 0; k < 3; k++) {
      const v = getIdx(t * 3 + k);
      let arr = vToTris.get(v);
      if (!arr) vToTris.set(v, (arr = []));
      arr.push(i);
    }
  }
  const visited = new Uint8Array(triList.length);
  const comps = [];
  for (let i = 0; i < triList.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const queue = [i];
    const comp = [];
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      const t = triList[cur];
      comp.push(t);
      for (let k = 0; k < 3; k++) {
        const v = getIdx(t * 3 + k);
        const nbrs = vToTris.get(v);
        if (!nbrs) continue;
        for (const ni of nbrs) {
          if (!visited[ni]) {
            visited[ni] = 1;
            queue.push(ni);
          }
        }
      }
    }
    if (comp.length >= 3) comps.push(comp);
  }
  return comps;
}

function capCutBoundaries(doc, prim, keepTris, removedTris) {
  if (!keepTris.length || !removedTris.length) return 0;
  const idxAcc = prim.getIndices();
  const posAttr = prim.getAttribute("POSITION");
  if (!posAttr) return 0;
  const getIdx = idxAcc ? (k) => idxAcc.getScalar(k) : (k) => k;
  const edgeKey = (a, b) => a + "_" + b;

  // Collect directed edges on removed prop triangles
  const removedEdges = new Set();
  for (const t of removedTris) {
    const i0 = getIdx(t * 3);
    const i1 = getIdx(t * 3 + 1);
    const i2 = getIdx(t * 3 + 2);
    removedEdges.add(edgeKey(i0, i1));
    removedEdges.add(edgeKey(i1, i2));
    removedEdges.add(edgeKey(i2, i0));
  }

  // Find kept edges whose opposite belonged to a removed prop triangle (true cut edges)
  const nextMap = new Map();
  const cutEdges = [];
  for (const t of keepTris) {
    const verts = [getIdx(t * 3), getIdx(t * 3 + 1), getIdx(t * 3 + 2)];
    for (let k = 0; k < 3; k++) {
      const u = verts[k];
      const v = verts[(k + 1) % 3];
      if (removedEdges.has(edgeKey(v, u))) {
        // Reversed (v -> u) bounds the hole with outward winding matching the body
        cutEdges.push([v, u]);
        if (!nextMap.has(v)) nextMap.set(v, u);
      }
    }
  }
  if (cutEdges.length < 3) return 0;

  // Walk boundary loops
  const used = new Set();
  const loops = [];
  for (const [start] of cutEdges) {
    if (used.has(start)) continue;
    const loop = [];
    let cur = start;
    while (cur !== undefined && !used.has(cur) && loop.length < 256) {
      used.add(cur);
      loop.push(cur);
      cur = nextMap.get(cur);
    }
    if (loop.length >= 3 && cur === start) loops.push(loop);
  }
  if (!loops.length) return 0;

  // Append one centroid vertex per cut loop and fan-cap triangles
  const buf = doc.getRoot().listBuffers()[0] || doc.createBuffer();
  const oldVCount = posAttr.getCount();
  const newVCount = oldVCount + loops.length;
  for (const sem of prim.listSemantics()) {
    const attr = prim.getAttribute(sem);
    const arr = attr.getArray();
    const es = attr.getElementSize();
    const Ctor = arr.constructor;
    const outArr = new Ctor(newVCount * es);
    outArr.set(arr);
    for (let li = 0; li < loops.length; li++) {
      const loop = loops[li];
      const dstOff = (oldVCount + li) * es;
      for (let k = 0; k < es; k++) {
        let sum = 0;
        for (const vi of loop) sum += arr[vi * es + k];
        outArr[dstOff + k] = sum / loop.length;
      }
      if (sem === "NORMAL" && es === 3) {
        const nx = outArr[dstOff],
          ny = outArr[dstOff + 1],
          nz = outArr[dstOff + 2];
        const l = Math.hypot(nx, ny, nz) || 1;
        outArr[dstOff] = nx / l;
        outArr[dstOff + 1] = ny / l;
        outArr[dstOff + 2] = nz / l;
      }
    }
    prim.setAttribute(
      sem,
      doc
        .createAccessor()
        .setType(attr.getType())
        .setNormalized(attr.getNormalized())
        .setArray(outArr)
        .setBuffer(buf),
    );
  }

  const oldIdxCount = idxAcc ? idxAcc.getCount() : oldVCount;
  const extraTris = loops.reduce((n, l) => n + l.length, 0);
  const IdxCtor = newVCount > 65535 ? Uint32Array : Uint16Array;
  const newIdx = new IdxCtor(oldIdxCount + extraTris * 3);
  for (let i = 0; i < oldIdxCount; i++) newIdx[i] = getIdx(i);
  let ptr = oldIdxCount;
  for (let li = 0; li < loops.length; li++) {
    const loop = loops[li];
    const centerIdx = oldVCount + li;
    for (let k = 0; k < loop.length; k++) {
      newIdx[ptr++] = loop[k];
      newIdx[ptr++] = loop[(k + 1) % loop.length];
      newIdx[ptr++] = centerIdx;
    }
  }
  prim.setIndices(
    doc.createAccessor().setType("SCALAR").setArray(newIdx).setBuffer(buf),
  );
  return extraTris;
}

async function splitCarriedProps(doc, analysis, opts = {}) {
  const { H, cx, cz, yMin, torsoBackZ } = analysis;
  const { primaryMesh } = bakeSingleMeshNode(doc);
  const ps = primaryMesh.listPrimitives();

  let totalTris = 0;
  let totalPropTris = 0;
  const perPrim = [];
  const pt = V();

  for (const p of ps) {
    const posAttr = p.getAttribute("POSITION");
    if (!posAttr) continue;
    const vCount = posAttr.getCount();
    const flags = new Uint8Array(vCount);
    const posArr = posAttr.getArray();
    for (let i = 0; i < vCount; i++) {
      pt.set(
        (posArr[i * 3] - cx) / H,
        (posArr[i * 3 + 1] - yMin) / H,
        (posArr[i * 3 + 2] - cz) / H,
      );
      if (isCarriedPropPoint(pt, analysis)) flags[i] = 1;
    }

    const idxAcc = p.getIndices();
    const triCount = Math.floor((idxAcc ? idxAcc.getCount() : vCount) / 3);
    const bodyTris = [];
    const propTris = [];
    for (let t = 0; t < triCount; t++) {
      const i0 = idxAcc ? idxAcc.getScalar(t * 3) : t * 3;
      const i1 = idxAcc ? idxAcc.getScalar(t * 3 + 1) : t * 3 + 1;
      const i2 = idxAcc ? idxAcc.getScalar(t * 3 + 2) : t * 3 + 2;
      const hits = flags[i0] + flags[i1] + flags[i2];
      if (hits >= 2) propTris.push(t);
      else bodyTris.push(t);
    }
    totalTris += triCount;
    totalPropTris += propTris.length;
    perPrim.push({ prim: p, bodyTris, propTris });
  }

  // Safety guard: never strip if no props detected or if >55% of mesh would be deleted
  if (totalPropTris < 4 || totalPropTris > totalTris * 0.55) {
    return {
      propTriangles: 0,
      propParts: 0,
      bodyTriangles: totalTris,
      propsWritten: false,
    };
  }

  let propsWritten = false;
  let propParts = 0;
  if (opts.propsDst) {
    const propDoc = cloneDocument(doc);
    const propScene = propDoc.getRoot().listScenes()[0];
    const origNode = propDoc
      .getRoot()
      .listNodes()
      .find((n) => n.getMesh());
    const origMesh = origNode.getMesh();
    const origPrims = [...origMesh.listPrimitives()];

    // Split detached prop triangles into named connected-component nodes (BackProp / HandProp_Left / HandProp_Right)
    const nameCounts = {};
    const makePartName = (prim, triSubset) => {
      const pa = prim.getAttribute("POSITION");
      const ia = prim.getIndices();
      let sx = 0,
        sz = 0,
        n = 0;
      for (const t of triSubset) {
        const vi = ia ? ia.getScalar(t * 3) : t * 3;
        const [x, , z] = pa.getElement(vi, []);
        sx += (x - cx) / H;
        sz += (z - cz) / H;
        n++;
      }
      const mx = sx / (n || 1);
      const mz = sz / (n || 1);
      const base =
        mz < torsoBackZ - 0.04
          ? "BackProp"
          : mx >= 0
            ? "HandProp_Left"
            : "HandProp_Right";
      nameCounts[base] = (nameCounts[base] || 0) + 1;
      return nameCounts[base] > 1 ? base + "_" + nameCounts[base] : base;
    };

    for (let k = 0; k < perPrim.length; k++) {
      const pp = origPrims[k];
      const propTris = perPrim[k].propTris;
      if (!propTris.length) continue;
      const comps = splitTriConnectedComponents(pp, propTris);
      for (const comp of comps) {
        const partName = makePartName(pp, comp);
        const clonedPrim = pp.clone();
        compactPrimitiveByTris(propDoc, clonedPrim, comp);
        const partMesh = propDoc.createMesh(partName).addPrimitive(clonedPrim);
        const partNode = propDoc.createNode(partName).setMesh(partMesh);
        propScene.addChild(partNode);
        propParts++;
      }
    }
    if (propParts > 0) {
      origNode.setMesh(null);
      propScene.removeChild(origNode);
      origNode.dispose();
      origMesh.dispose();
    } else {
      for (let k = 0; k < perPrim.length; k++) {
        const pp = origPrims[k];
        if (!perPrim[k].propTris.length) {
          origMesh.removePrimitive(pp);
          pp.dispose();
        } else {
          compactPrimitiveByTris(propDoc, pp, perPrim[k].propTris);
          propParts = 1;
        }
      }
    }
    await propDoc.transform(prune());
    propScene?.setExtras({ detachedProps: true, propParts });
    await io.write(opts.propsDst, propDoc);
    propsWritten = true;
  }

  for (const { prim, bodyTris, propTris } of perPrim) {
    if (!bodyTris.length) {
      primaryMesh.removePrimitive(prim);
      prim.dispose();
    } else {
      const capped = capCutBoundaries(doc, prim, bodyTris, propTris);
      const keepAll = capped
        ? [
            ...bodyTris,
            ...Array.from(
              { length: capped },
              (_, i) => Math.floor(prim.getIndices().getCount() / 3) - capped + i,
            ),
          ]
        : bodyTris;
      compactPrimitiveByTris(doc, prim, keepAll);
    }
  }
  await doc.transform(prune());

  return {
    propTriangles: totalPropTris,
    propParts,
    bodyTriangles: totalTris - totalPropTris,
    propsWritten,
  };
}

export async function detachProps(src, bodyDst, propsDst, opts = {}) {
  const d = await readDoc(src);
  const analysis = analyzeCharacter(d, opts);
  if (!analysis.reliable) {
    if (src !== bodyDst) await copyFile(src, bodyDst);
    return {
      propTriangles: 0,
      bodyTriangles: 0,
      propsWritten: false,
      warning: analysis.warning,
    };
  }
  const split = await splitCarriedProps(d, analysis, { propsDst });
  await io.write(bodyDst, d);
  return { ...split, warning: "" };
}

// Remove detached floor fragments and, only on explicit refit, a flat
// one-sided extension far beyond the opposite boot. Keep the source intact.
function trimFloorDebris(doc, prim, analysis) {
  if (prim.getMode()!==4 || prim.listTargets().length) return 0;
  const {cx, yMin, H, legs}=analysis, attr=prim.getAttribute("POSITION");
  const n=attr.getCount(), index=prim.getIndices();
  const count=index?.getCount() ?? n;
  const vi=i=>index?index.getScalar(i):i;
  const limit=Math.max(Math.abs(legs[1].foot.x),Math.abs(legs[-1].foot.x))+0.125;
  const v=[];
  let hasDebris=false;
  for(let i=0;i<n;i++){
    attr.getElement(i,v);
    if(v[1]<yMin+0.08*H && Math.abs(v[0]-cx)>limit*H){hasDebris=true;break}
  }
  if(!hasDebris)return 0;
  const parents=Int32Array.from({length:n},(_,i)=>i);
  const root=i=>{while(parents[i]!==i){parents[i]=parents[parents[i]]; i=parents[i]}return i};
  const merge=(i,j)=>{parents[root(i)]=root(j)};
  const map=new Map(), safe=new Set();
  for(let i=0;i<n;i++){
    attr.getElement(i,v);
    const key=v.map(x=>Math.round(x*100000/H)).join(",");
    if(map.has(key))merge(i,map.get(key)); else map.set(key,i);
  }
  for(let i=0;i<count;i+=3){merge(vi(i),vi(i+1));merge(vi(i),vi(i+2))}
  for(let i=0;i<n;i++){
    attr.getElement(i,v);
    if(v[1]>yMin+0.08*H || Math.abs(v[0]-cx)<limit*H)safe.add(root(i));
  }
  const feet={1:{x:[],z:[],y:[]},[-1]:{x:[],z:[],y:[]}};
  for(let i=0;i<n;i++){
    attr.getElement(i,v);
    const x=(v[0]-cx)/H, y=(v[1]-yMin)/H, z=(v[2]-analysis.cz)/H;
    const side=x<0?-1:1, f=feet[side];
    if(y>0.09 || y< -0.06) continue;
    f.x.push(Math.abs(x));f.z.push(z-legs[side].foot.z); f.y.push(y);
  }
  const cut=new Uint8Array(n);
  for(const side of [1,-1]){
    const f=feet[side], other=feet[-side];
    if(Math.min(f.x.length,other.x.length)<25) continue;
    const end=quantile(other.x,0.99);
    if(quantile(f.x,0.96)<end+0.12 || quantile(f.y,0.1)>quantile(other.y,0.1)-0.012)continue;
    const width=Math.max(end+0.018,Math.abs(legs[side].foot.x)+0.087);
    const front=Math.max(0.135,quantile(other.z,0.99)+0.021);
    const back=Math.min(-0.088,quantile(other.z,0.01)-0.02);
    for(let i=0;i<n;i++){
      attr.getElement(i,v);
      const x=side*(v[0]-cx)/H, z=(v[2]-analysis.cz)/H-legs[side].foot.z;
      if(x>0 && v[1]<yMin+H*0.075 && (x>width || z>front || z<back))cut[i]=1;
    }
  }
  const keep=[],removed=[];
  for(let i=0;i<count;i+=3){
    const a=vi(i),b=vi(i+1),c=vi(i+2);
    (safe.has(root(a)) && !cut[a] && !cut[b] && !cut[c] ? keep : removed).push(i/3);
  }
  if(!removed.length || keep.length<count*0.18) return 0;
  const capped=capCutBoundaries(doc,prim,keep,removed);
  for(let i=0;i<capped;i++)keep.push(count/3+i);
  compactPrimitiveByTris(doc,prim,keep);
  return removed.length;
}
export async function rig(src, dst, opts = {}) {
  const d = await readDoc(src);
  const r = d.getRoot();

  // Preserve existing rig & animations if already skinned
  if (r.listSkins().length || r.listAnimations().length) {
    if (src !== dst) await copyFile(src, dst);
    let skeletonWritten = false;
    if (opts.skeletonDst) {
      await extractExistingSkeletonDoc(d, opts.skeletonDst);
      skeletonWritten = true;
    }
    const jointCount = r
      .listSkins()
      .reduce((n, s) => n + s.listJoints().length, 0);
    const clipNames = r.listAnimations().map((a) => a.getName());
    return {
      applied: true,
      skipped: false,
      preservedExisting: true,
      warning:
        "Model zaten iskelet/animasyon içeriyor; mevcut rig ve animasyonlar korundu.",
      reasons: [],
      jointCount,
      clipNames,
      propLockedVertices: 0,
      propTriangles: 0,
      propsWritten: false,
      skeletonWritten,
    };
  }

  const propMode =
    opts.propMode ||
    (["left", "right"].includes(opts.propLock) ? opts.propLock : "none");
  const lockOpts = {
    ...opts,
    propLock: ["left", "right"].includes(propMode) ? propMode : "none",
  };

  let analysis = analyzeCharacter(d, lockOpts);
  if (!analysis.reliable) {
    if (opts.keepOriginalOnUnreliable !== false && src !== dst) {
      await copyFile(src, dst);
    }
    return {
      applied: false,
      skipped: true,
      preservedExisting: false,
      warning: analysis.warning,
      reasons: analysis.reasons,
      jointCount: 0,
      clipNames: [],
      propLockedVertices: 0,
      propTriangles: 0,
      propsWritten: false,
      skeletonWritten: false,
    };
  }

  let propTriangles = 0;
  let propsWritten = false;
  if (propMode === "remove" || propMode === "detach") {
    const split = await splitCarriedProps(d, analysis, {
      propsDst: propMode === "detach" ? opts.propsDst : null,
    });
    propTriangles = split.propTriangles;
    propsWritten = split.propsWritten;
    if (propTriangles > 0) {
      const refined = analyzeCharacter(d, lockOpts);
      if (refined.reliable) analysis = refined;
    }
  }

  const buf = r.listBuffers()[0] || d.createBuffer();
  const scene = r.listScenes()[0];
  const { node, primaryMesh } = bakeSingleMeshNode(d);

  const ps = primaryMesh.listPrimitives();
  let floorTriangles=0;
  if (opts.trimFloor && propMode==="none")
    for (const prim of ps) floorTriangles+=trimFloorDebris(d,prim,analysis);
  if(floorTriangles){
    const fitted=analyzeCharacter(d,lockOpts);
    if(fitted.reliable)analysis=fitted;
  }
  const { skin, bones, by, clipNames, acc } = buildRigAndAnimations(
    d,
    buf,
    scene,
    analysis,
  );
  node.setSkin(skin);

  // Build capsule segments using per-side inferred joints
  const {
    H,
    cx,
    cz,
    yMin,
    torsoHalfW,
    crotchY,
    hipJointY,
    shY,
    chestZ,
    arms,
    legs,
    propLock,
  } = analysis;

  const segs = [];
  function segment(a, b, rad) {
    const u = by[a].v;
    const v = typeof b === "string" ? by[b].v : b;
    segs.push({ a: u, ab: v.clone().sub(u), i: by[a].i, name: a, rad });
  }
  segment("Hips", "Spine", 0.079);
  segment("Spine", "Chest", 0.086);
  segment("Chest", "Neck", 0.11);
  segment("Neck", "Head", 0.042);
  segment("Head", V(0, 1.0, by.Head.v.z), 0.13);

  const armBounds = {};
  for (const s of [1, -1]) {
    const k = s > 0 ? "Left" : "Right";
    const a = arms[s];
    const L = legs[s];
    segment(k + "UpperArm", k + "ForeArm", 0.06);
    segment(k + "ForeArm", k + "Hand", 0.055);
    segment(k + "Hand", a.handTip, 0.058);
    segment(k + "UpLeg", k + "Leg", 0.065);
    segment(k + "Leg", k + "Foot", 0.062);
    segment(k + "Foot", k + "ToeBase", 0.075);
    segment(
      k + "ToeBase",
      V(L.toe.x, 0.032, L.toe.z + 0.085),
      0.048,
    );
    const ys = [a.sh.y, a.elbow.y, a.hand.y, a.handTip.y];
    armBounds[s] = {
      shXAbs: Math.abs(a.sh.x),
      minY: Math.min(...ys) - 0.135,
      maxY: Math.max(...ys) + 0.135,
      legOuterX: Math.max(Math.abs(L.leg.x), Math.abs(L.foot.x), torsoHalfW),
    };
  }

  // Hand Prop Lock setup
  const lockS = propLock === "left" ? 1 : propLock === "right" ? -1 : 0;
  const lockK = lockS > 0 ? "Left" : lockS < 0 ? "Right" : "";
  const lockHandIdx = lockS ? by[lockK + "Hand"].i : -1;
  const lockArm = lockS ? arms[lockS] : null;
  const lockLeg = lockS ? legs[lockS] : null;
  let propLockedVertices = 0;

  function isLockedPropPoint(pt) {
    if (!lockS) return false;
    const sideX = lockS * pt.x;
    if (sideX <= Math.abs(lockArm.sh.x) * 0.62) {
      // Allow forward/back protruding prop only if still on locked side
      if (!(sideX > 0.01 && Math.abs(pt.z - chestZ) > 0.2)) return false;
    }
    // Protect torso + head core
    if (
      Math.abs(pt.x) < torsoHalfW * 1.08 &&
      Math.abs(pt.z - chestZ) < 0.15 &&
      pt.y > crotchY - 0.03
    ) {
      return false;
    }
    // Protect locked-side leg and chunky boots from ever binding to the hand prop lock
    const lockLegOuterX = Math.max(
      Math.abs(lockLeg.leg.x),
      Math.abs(lockLeg.foot.x),
      torsoHalfW,
    );
    if (
      pt.y < hipJointY + 0.04 &&
      (distToSeg(pt, lockLeg.upLeg, lockLeg.leg) < 0.125 ||
        distToSeg(pt, lockLeg.leg, lockLeg.foot) < 0.125 ||
        (pt.y < 0.22 &&
          (distToSeg(pt, lockLeg.foot, lockLeg.toe) < 0.145 ||
            sideX < lockLegOuterX + 0.13)))
    ) {
      return false;
    }
    // Protect upper arm and proximal forearm (leave wrist/hand & beyond eligible)
    const dUpper = distToSeg(pt, lockArm.sh, lockArm.elbow);
    const dFore = distToSeg(pt, lockArm.elbow, lockArm.hand);
    const foreVec = lockArm.hand.clone().sub(lockArm.elbow);
    const foreLenSq = foreVec.lengthSq();
    const tFore =
      foreLenSq > 1e-10
        ? pt.clone().sub(lockArm.elbow).dot(foreVec) / foreLenSq
        : 0;
    const dToHand = pt.distanceTo(lockArm.hand);
    if (dUpper < 0.068 && dToHand > 0.055) return false;
    if (tFore < 0.88 && dFore < 0.056 && dToHand > 0.045) return false;

    // Trigger rigid hand lock if outside arm reach (above lower legs or laterally clear), outside body lateral envelope, protruding in Z, or right at hand
    const clearOfLegs =
      pt.y >= Math.min(lockArm.hand.y, hipJointY) - 0.12 ||
      sideX > lockLegOuterX + 0.13;
    const beyondReach =
      clearOfLegs && pt.distanceTo(lockArm.sh) > lockArm.finalLen * 0.88;
    const outsideLateral =
      sideX > lockLegOuterX + 0.095 &&
      pt.y < lockArm.sh.y + 0.28 &&
      (pt.y >= 0.22 || sideX > lockLegOuterX + 0.15);
    const protrudingZ =
      Math.abs(pt.z - chestZ) > 0.175 &&
      sideX > torsoHalfW * 0.65 &&
      pt.y >= hipJointY - 0.05;
    const nearHand = dToHand < 0.095;
    return beyondReach || outsideLateral || protrudingZ || nearHand;
  }

  // Precompute scalar segment descriptors for fast zero-allocation skinning loop
  const fastSegs = segs.map(({ a, ab, i: j, name, rad }) => ({
    ax: a.x,
    ay: a.y,
    az: a.z,
    abx: ab.x,
    aby: ab.y,
    abz: ab.z,
    abLenSq: ab.x * ab.x + ab.y * ab.y + ab.z * ab.z,
    invDenom: 1 / (0.76 + rad * 3),
    j,
    isLeft: name.startsWith("Left"),
    isRight: name.startsWith("Right"),
    arm: /Arm|Hand/.test(name),
    leg: /Leg|Foot|Toe/.test(name),
    isHead: name === "Head",
  }));

  const pt = V();
  for (const p of ps) {
    const posAttr = p.getAttribute("POSITION");
    const posArr = posAttr.getArray();
    const len = posAttr.getCount();
    const jointsArr = new Uint8Array(len * 4);
    const weightsArr = new Uint8Array(len * 4);
    const invH = 1 / H;

    for (let i = 0; i < len; i++) {
      const px = (posArr[i * 3] - cx) * invH;
      const py = (posArr[i * 3 + 1] - yMin) * invH;
      const pz = (posArr[i * 3 + 2] - cz) * invH;
      const ax = Math.abs(px);
      const y = py;

      if (lockS) {
        pt.set(px, py, pz);
        if (isLockedPropPoint(pt)) {
          jointsArr[i * 4] = lockHandIdx;
          weightsArr[i * 4] = 255;
          propLockedVertices++;
          continue;
        }
      }

      const ptSide = px >= 0 ? 1 : -1;
      const abSide = armBounds[ptSide];
      let c0 = Infinity,
        c1 = Infinity,
        c2 = Infinity,
        c3 = Infinity;
      let j0 = -1,
        j1 = -1,
        j2 = -1,
        j3 = -1;

      for (let sIdx = 0; sIdx < fastSegs.length; sIdx++) {
        const sg = fastSegs[sIdx];
        if ((sg.isLeft && px < 0) || (sg.isRight && px >= 0)) continue;
        if (
          sg.arm &&
          (ax < abSide.shXAbs * 0.52 || y > abSide.maxY || y < abSide.minY)
        ) {
          continue;
        }
        if (sg.leg && (y > hipJointY + 0.075 || ax > abSide.legOuterX + 0.14)) {
          continue;
        }
        if (!sg.arm && !sg.leg && y < crotchY - 0.12) continue;

        const dx = px - sg.ax;
        const dy = py - sg.ay;
        const dz = pz - sg.az;
        const t =
          sg.abLenSq > 1e-10
            ? clamp(
                (dx * sg.abx + dy * sg.aby + dz * sg.abz) / sg.abLenSq,
                0,
                1,
              )
            : 0;
        const rx = dx - sg.abx * t;
        const ry = dy - sg.aby * t;
        const rz = dz - sg.abz * t;
        let cost = (rx * rx + ry * ry + rz * rz) * sg.invDenom;
        if (sg.isHead) {
          if (y > shY + 0.065 && ax < 0.19) cost *= 0.23;
          if (ax > 0.2) cost *= 4.0;
        }
        if (sg.arm) {
          const border =
            abSide.shXAbs * 0.81 + clamp((shY - y) * 0.38, 0, 0.066);
          cost = cost * 0.73 + clamp((border - ax) * 0.35, -0.007, 0.035);
        }
        if (sg.leg && y < crotchY) cost *= 0.61;

        if (cost < c3) {
          if (cost < c2) {
            c3 = c2;
            j3 = j2;
            if (cost < c1) {
              c2 = c1;
              j2 = j1;
              if (cost < c0) {
                c1 = c0;
                j1 = j0;
                c0 = cost;
                j0 = sg.j;
              } else {
                c1 = cost;
                j1 = sg.j;
              }
            } else {
              c2 = cost;
              j2 = sg.j;
            }
          } else {
            c3 = cost;
            j3 = sg.j;
          }
        }
      }

      if (j0 === -1) {
        // Low outliers (loose floor details, long boots) must never follow a hand.
        const nearest = y < crotchY ? "Foot" : "Hand";
        jointsArr[i * 4] = by[(px >= 0 ? "Left" : "Right") + nearest].i;
        weightsArr[i * 4] = 255;
        continue;
      }

      const smooth = y > 0.5 && ax > 0.075 ? 0.0022 : 0.00085;
      const invSmooth = 1 / smooth;
      const base = i * 4;
      let w0 = 1;
      let w1 = j1 >= 0 ? Math.exp((c0 - c1) * invSmooth) : 0;
      let w2 = j2 >= 0 ? Math.exp((c0 - c2) * invSmooth) : 0;
      let w3 = j3 >= 0 ? Math.exp((c0 - c3) * invSmooth) : 0;
      if (w1 < 1e-6) w1 = 0;
      if (w2 < 1e-6) w2 = 0;
      if (w3 < 1e-6) w3 = 0;
      const invSum = 255 / (w0 + w1 + w2 + w3 || 1);
      let q0 = Math.round(w0 * invSum);
      let q1 = Math.round(w1 * invSum);
      let q2 = Math.round(w2 * invSum);
      let q3 = Math.round(w3 * invSum);
      const sumQ = q0 + q1 + q2 + q3;
      if (sumQ !== 255) q0 = Math.max(0, Math.min(255, q0 + (255 - sumQ)));
      weightsArr[base] = q0;
      weightsArr[base + 1] = q1;
      weightsArr[base + 2] = q2;
      weightsArr[base + 3] = q3;
      jointsArr[base] = q0 ? j0 : 0;
      jointsArr[base + 1] = q1 ? j1 : 0;
      jointsArr[base + 2] = q2 ? j2 : 0;
      jointsArr[base + 3] = q3 ? j3 : 0;
    }

    p.setAttribute("JOINTS_0", acc("VEC4", jointsArr)).setAttribute(
      "WEIGHTS_0",
      d
        .createAccessor()
        .setType("VEC4")
        .setNormalized(true)
        .setArray(weightsArr)
        .setBuffer(buf),
    );
  }

  await io.write(dst, d);

  let skeletonWritten = false;
  if (opts.skeletonDst) {
    await writeGeneratedSkeletonGlb(opts.skeletonDst, analysis);
    skeletonWritten = true;
  }

  return {
    applied: true,
    skipped: false,
    preservedExisting: false,
    warning: "",
    reasons: [],
    jointCount: bones.length,
    clipNames,
    propLockedVertices,
    floorTriangles,
    propTriangles,
    propsWritten,
    skeletonWritten,
    metrics: {
      H,
      cx,
      cz,
      armLenLeft: arms[1].finalLen,
      armLenRight: arms[-1].finalLen,
      legLenLeft:
        by.LeftUpLeg.v.distanceTo(by.LeftLeg.v) +
        by.LeftLeg.v.distanceTo(by.LeftFoot.v),
      legLenRight:
        by.RightUpLeg.v.distanceTo(by.RightLeg.v) +
        by.RightLeg.v.distanceTo(by.RightFoot.v),
    },
  };
}
