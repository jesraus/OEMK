import fs from "node:fs";
import { join } from "node:path";
import { Matrix4, Vector3 } from "three";
import { prune } from "@gltf-transform/functions";
import { MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";
import { io } from "./motion.mjs";

async function collectTriangles(glbPath) {
  const doc = await io.readBinary(new Uint8Array(fs.readFileSync(glbPath)));
  const root = doc.getRoot();
  const meshNodes = root.listNodes().filter((n) => n.getMesh());
  const tris = [];
  const mat = new Matrix4();
  const nMat = new Matrix4();
  const v0 = new Vector3();
  const v1 = new Vector3();
  const v2 = new Vector3();
  const n0 = new Vector3();
  const e1 = new Vector3();
  const e2 = new Vector3();

  for (const node of meshNodes) {
    mat.fromArray(node.getWorldMatrix());
    nMat.copy(mat).invert().transpose();
    for (const prim of node.getMesh().listPrimitives()) {
      if (prim.getMode() !== 4) continue;
      const pos = prim.getAttribute("POSITION");
      if (!pos) continue;
      const norm = prim.getAttribute("NORMAL");
      const uv = prim.getAttribute("TEXCOORD_0");
      const idx = prim.getIndices();
      const getIdx = idx ? (k) => idx.getScalar(k) : (k) => k;
      const triCount = Math.floor((idx ? idx.getCount() : pos.getCount()) / 3);
      for (let t = 0; t < triCount; t++) {
        const i0 = getIdx(t * 3);
        const i1 = getIdx(t * 3 + 1);
        const i2 = getIdx(t * 3 + 2);
        const p0 = pos.getElement(i0, []);
        const p1 = pos.getElement(i1, []);
        const p2 = pos.getElement(i2, []);
        v0.set(p0[0], p0[1], p0[2]).applyMatrix4(mat);
        v1.set(p1[0], p1[1], p1[2]).applyMatrix4(mat);
        v2.set(p2[0], p2[1], p2[2]).applyMatrix4(mat);
        e1.subVectors(v1, v0);
        e2.subVectors(v2, v0);
        n0.crossVectors(e1, e2);
        const areaLen = n0.length();
        if (areaLen < 1e-12) continue;
        n0.divideScalar(areaLen);
        const tri = {
          v: [
            [v0.x, v0.y, v0.z],
            [v1.x, v1.y, v1.z],
            [v2.x, v2.y, v2.z],
          ],
          fn: [n0.x, n0.y, n0.z],
        };
        if (uv) {
          const u0 = uv.getElement(i0, []);
          const u1 = uv.getElement(i1, []);
          const u2 = uv.getElement(i2, []);
          tri.uv = [
            [u0[0], 1 - u0[1]],
            [u1[0], 1 - u1[1]],
            [u2[0], 1 - u2[1]],
          ];
        }
        if (norm) {
          tri.vn = [i0, i1, i2].map((ii) => {
            const na = norm.getElement(ii, []);
            const nv = new Vector3(na[0], na[1], na[2])
              .transformDirection(nMat)
              .normalize();
            return [nv.x, nv.y, nv.z];
          });
        }
        tris.push(tri);
      }
    }
  }
  return tris;
}

/**
 * Converts a GLB file to a standard Binary STL Buffer (3D printing & CAD compatible).
 */
export async function glbToStlBuffer(glbPath, label = "OEMK") {
  const tris = await collectTriangles(glbPath);
  if (!tris.length) throw Error("STL oluşturmak için üçgen yüzey bulunamadı.");
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write(`OEMK Binary STL · ${label}`.slice(0, 79), 0, "ascii");
  buf.writeUInt32LE(tris.length, 80);
  let off = 84;
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i];
    buf.writeFloatLE(t.fn[0], off);
    buf.writeFloatLE(t.fn[1], off + 4);
    buf.writeFloatLE(t.fn[2], off + 8);
    off += 12;
    for (let k = 0; k < 3; k++) {
      buf.writeFloatLE(t.v[k][0], off);
      buf.writeFloatLE(t.v[k][1], off + 4);
      buf.writeFloatLE(t.v[k][2], off + 8);
      off += 12;
    }
    buf.writeUInt16LE(0, off);
    off += 2;
  }
  return buf;
}

/**
 * Converts a GLB file to a clean Wavefront OBJ UTF-8 Buffer with positions, normals, and UVs.
 */
export async function glbToObjBuffer(glbPath, label = "OEMK") {
  const doc = await io.readBinary(new Uint8Array(fs.readFileSync(glbPath)));
  const root = doc.getRoot();
  const meshNodes = root.listNodes().filter((n) => n.getMesh());
  if (!meshNodes.length) throw Error("OBJ oluşturmak için yüzey bulunamadı.");

  const lines = [
    `# OEMK Wavefront OBJ Export · ${label}`,
    `o ${label.replace(/[^a-zA-Z0-9_-]/g, "_") || "OEMK"}`,
  ];
  const mat = new Matrix4();
  const nMat = new Matrix4();
  const tv = new Vector3();
  let vBase = 1;
  let vtBase = 1;
  let vnBase = 1;

  for (const node of meshNodes) {
    mat.fromArray(node.getWorldMatrix());
    nMat.copy(mat).invert().transpose();
    for (const prim of node.getMesh().listPrimitives()) {
      if (prim.getMode() !== 4) continue;
      const pos = prim.getAttribute("POSITION");
      if (!pos) continue;
      const uv = prim.getAttribute("TEXCOORD_0");
      const norm = prim.getAttribute("NORMAL");
      const idx = prim.getIndices();
      const vCount = pos.getCount();

      for (let i = 0; i < vCount; i++) {
        const p = pos.getElement(i, []);
        tv.set(p[0], p[1], p[2]).applyMatrix4(mat);
        lines.push(`v ${tv.x.toFixed(6)} ${tv.y.toFixed(6)} ${tv.z.toFixed(6)}`);
      }
      if (uv) {
        for (let i = 0; i < uv.getCount(); i++) {
          const u = uv.getElement(i, []);
          lines.push(`vt ${u[0].toFixed(6)} ${(1 - u[1]).toFixed(6)}`);
        }
      }
      if (norm) {
        for (let i = 0; i < norm.getCount(); i++) {
          const n = norm.getElement(i, []);
          tv.set(n[0], n[1], n[2]).transformDirection(nMat).normalize();
          lines.push(`vn ${tv.x.toFixed(5)} ${tv.y.toFixed(5)} ${tv.z.toFixed(5)}`);
        }
      }

      const getIdx = idx ? (k) => idx.getScalar(k) : (k) => k;
      const triCount = Math.floor((idx ? idx.getCount() : vCount) / 3);
      const hasUV = Boolean(uv);
      const hasN = Boolean(norm);
      for (let t = 0; t < triCount; t++) {
        const a = getIdx(t * 3);
        const b = getIdx(t * 3 + 1);
        const c = getIdx(t * 3 + 2);
        const fmt = (k) => {
          const vi = vBase + k;
          if (hasUV && hasN) return `${vi}/${vtBase + k}/${vnBase + k}`;
          if (hasUV) return `${vi}/${vtBase + k}`;
          if (hasN) return `${vi}//${vnBase + k}`;
          return `${vi}`;
        };
        lines.push(`f ${fmt(a)} ${fmt(b)} ${fmt(c)}`);
      }
      vBase += vCount;
      if (uv) vtBase += uv.getCount();
      if (norm) vnBase += norm.getCount();
    }
  }
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}

/**
 * Generates game-ready LOD1 (medium, ~16K tris, max 1024px texture) and
 * LOD2 (far/mobile, ~5K tris, max 512px texture) GLBs using Meshopt Permissive
 * simplification so multi-chart UV atlases (TRELLIS.2 xatlas) simplify cleanly.
 */
export async function generateLodFiles(srcPath, assetsDir, stem) {
  await MeshoptSimplifier.ready;
  const cleanStem = stem.replace(/-LOD[0-2]$/i, "");
  const targets = [
    {
      suffix: "-LOD1.glb",
      budget: 16000,
      error: 0.04,
      texMax: 1024,
      label: "LOD1 · Orta (16K)",
    },
    {
      suffix: "-LOD2.glb",
      budget: 5000,
      error: 0.12,
      texMax: 512,
      label: "LOD2 · Uzak/Mobil (5K)",
    },
  ];
  const rawBytes = new Uint8Array(fs.readFileSync(srcPath));
  const created = [];

  for (const t of targets) {
    const doc = await io.readBinary(rawBytes);
    const root = doc.getRoot();
    const buf = root.listBuffers()[0] || doc.createBuffer();
    let totalOrigTris = 0;
    const prims = [];
    for (const m of root.listMeshes()) {
      for (const p of m.listPrimitives()) {
        if (p.getMode() !== 4) continue;
        const idx = p.getIndices();
        const pos = p.getAttribute("POSITION");
        if (!pos) continue;
        const triCnt = Math.floor((idx ? idx.getCount() : pos.getCount()) / 3);
        totalOrigTris += triCnt;
        prims.push({ p, triCnt });
      }
    }

    let finalFaces = 0;
    for (const { p, triCnt } of prims) {
      const pos = p.getAttribute("POSITION");
      const vCount = pos.getCount();
      const idxAcc = p.getIndices();
      const srcIdx = idxAcc
        ? new Uint32Array(idxAcc.getArray())
        : Uint32Array.from({ length: vCount }, (_, i) => i);
      const targetTris = Math.max(
        100,
        Math.round((triCnt / Math.max(1, totalOrigTris)) * t.budget),
      );
      if (triCnt > targetTris) {
        const posF32 = new Float32Array(pos.getArray());
        const [outIdx] = MeshoptSimplifier.simplify(
          srcIdx,
          posF32,
          3,
          targetTris * 3,
          t.error,
          ["Permissive"],
        );
        if (outIdx.length >= 3) {
          // Compact vertices so unused vertices are stripped cleanly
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
            const elemSize = attr.getElementSize();
            const srcArr = attr.getArray();
            const dstArr = new srcArr.constructor(kept.length * elemSize);
            for (let i = 0; i < kept.length; i++) {
              const sOff = kept[i] * elemSize;
              const dOff = i * elemSize;
              for (let k = 0; k < elemSize; k++) dstArr[dOff + k] = srcArr[sOff + k];
            }
            p.setAttribute(
              sem,
              doc
                .createAccessor()
                .setType(attr.getType())
                .setArray(dstArr)
                .setBuffer(buf),
            );
          }
          const IdxCtor = kept.length > 65535 ? Uint32Array : Uint16Array;
          p.setIndices(
            doc
              .createAccessor()
              .setType("SCALAR")
              .setArray(new IdxCtor(newIdx))
              .setBuffer(buf),
          );
          finalFaces += Math.round(newIdx.length / 3);
        } else {
          finalFaces += triCnt;
        }
      } else {
        finalFaces += triCnt;
      }
    }

    // Downscale embedded textures proportionally and pack as crisp WebP for KB-sized LODs
    for (const tex of root.listTextures()) {
      const img = tex.getImage();
      if (!img || img.byteLength < 64) continue;
      const meta = await sharp(Buffer.from(img)).metadata();
      let pipe = sharp(Buffer.from(img));
      if (Math.max(meta.width || 0, meta.height || 0) > t.texMax) {
        pipe = pipe.resize(t.texMax, t.texMax, { fit: "inside", kernel: "lanczos3" });
      }
      const webpBuf = await pipe.webp({ quality: 82, effort: 5 }).toBuffer();
      tex.setImage(new Uint8Array(webpBuf)).setMimeType("image/webp");
    }

    await doc.transform(prune());
    const file = cleanStem + t.suffix;
    const dst = join(assetsDir, file);
    const tmpLod = dst + ".tmp";
    await io.write(tmpLod, doc);
    try {
      const { packCompactGlb } = await import("./game.mjs");
      await packCompactGlb(tmpLod, dst, { maxColorSize: t.texMax, webpQuality: 82 });
    } catch {
      fs.copyFileSync(tmpLod, dst);
    } finally {
      fs.rmSync(tmpLod, { force: true });
    }
    created.push({
      file,
      label: t.label,
      faces: finalFaces,
      sizeMB: Number((fs.statSync(dst).size / 1e6).toFixed(2)),
    });
  }
  return created;
}
