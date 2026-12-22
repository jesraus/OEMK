import { cpus } from "node:os";
import sharp from "sharp";
sharp.concurrency(Math.max(2, cpus().length));

/**
 * Prepares an input image for faster and higher-detail 3D reconstruction:
 * - Detects pre-matted transparent cutouts (e.g. transparent PNG or 2D prop-cleaned image)
 * - Tightly trims empty transparent borders and frames the subject centered in a square
 *   canvas with ~8% breathing margin so TripoSR / TRELLIS.2 devote maximum voxel resolution
 *   to the actual model.
 * - Upscales small (<768px) images cleanly with Lanczos3 + gentle micro-sharpen so DINOv3@1024
 *   receives crisp contours, and caps oversized photos to maxSize.
 */
export async function prepareInputImage(src, dst, opts = {}) {
  const maxSize = Math.max(256, Math.min(2048, Number(opts.maxSize) || 1024));
  const img = sharp(src).rotate();
  const meta = await img.metadata();
  const w = meta.width || 512;
  const h = meta.height || 512;

  let preMatted = Boolean(opts.forcePreMatted);
  if (!preMatted && meta.hasAlpha) {
    const sample = await sharp(src)
      .rotate()
      .resize(96, 96, { fit: "inside" })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { data, info } = sample;
    let borderTotal = 0;
    let borderTransparent = 0;
    let opaqueCount = 0;
    const total = info.width * info.height;
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        const a = data[(y * info.width + x) * 4 + 3];
        if (a > 200) opaqueCount++;
        if (x < 3 || y < 3 || x >= info.width - 3 || y >= info.height - 3) {
          borderTotal++;
          if (a < 24) borderTransparent++;
        }
      }
    }
    if (
      borderTotal > 0 &&
      borderTransparent / borderTotal >= 0.45 &&
      opaqueCount > total * 0.015
    ) {
      preMatted = true;
    }
  }

  if (preMatted) {
    let trimmed;
    try {
      trimmed = await sharp(src)
        .rotate()
        .ensureAlpha()
        .trim({ threshold: 10 })
        .toBuffer({ resolveWithObject: true });
    } catch {
      trimmed = await sharp(src)
        .rotate()
        .ensureAlpha()
        .toBuffer({ resolveWithObject: true });
    }
    const tw = trimmed.info.width || w;
    const th = trimmed.info.height || h;
    // 10% breathing margin (0.80 fill) ensures tall hats/boots/hands never clip 3D voxel bounds
    const innerMax = Math.round(maxSize * 0.80);
    const upscaledTarget = Math.max(tw, th) < 640 ? Math.min(innerMax, 820) : innerMax;
    const scale =
      Math.max(tw, th) > innerMax
        ? innerMax / Math.max(tw, th)
        : Math.max(tw, th) < 640
          ? upscaledTarget / Math.max(tw, th)
          : 1;
    const rw = Math.max(1, Math.round(tw * scale));
    const rh = Math.max(1, Math.round(th * scale));
    const side = Math.min(
      maxSize,
      Math.max(256, Math.round(Math.max(rw, rh) / 0.80)),
    );
    const padX = Math.max(0, side - rw);
    const padY = Math.max(0, side - rh);
    const left = Math.floor(padX / 2);
    const top = Math.floor(padY / 2);
    let pipe = sharp(trimmed.data).resize(rw, rh, {
      fit: "fill",
      kernel: "lanczos3",
    });
    // Gentle micro-clarity only when upscaling small inputs (avoids DINOv3 halo ringing)
    if (scale > 1.2) pipe = pipe.sharpen({ sigma: 0.55, m1: 0.3, m2: 0.7 });
    await pipe
      .extend({
        top,
        bottom: padY - top,
        left,
        right: padX - left,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png({ compressionLevel: 1 })
      .toFile(dst);
    return {
      path: dst,
      preMatted: true,
      width: side,
      height: side,
      originalWidth: w,
      originalHeight: h,
    };
  }

  // Opaque photo: upscale soft/small inputs cleanly or cap huge inputs
  let pipeline = sharp(src).rotate();
  const longSide = Math.max(w, h);
  if (longSide > maxSize) {
    pipeline = pipeline.resize(maxSize, maxSize, {
      fit: "inside",
      kernel: "lanczos3",
    });
  } else if (longSide < 720) {
    pipeline = pipeline
      .resize(1024, 1024, { fit: "inside", kernel: "lanczos3" })
      .sharpen({ sigma: 0.8, m1: 0.5, m2: 1.3 });
  }
  const info = await pipeline.png({ compressionLevel: 1 }).toFile(dst);
  return {
    path: dst,
    preMatted: false,
    width: info.width,
    height: info.height,
    originalWidth: w,
    originalHeight: h,
  };
}

/**
 * Enhances PBR textures embedded in a glTF-Transform Document (Meshy/Tripo-style crispness):
 * 1. Applies clean edge-preserving unsharp mask to voxel-baked baseColorTexture PNGs
 *    to remove bake softness without introducing halos.
 * 2. Generates a real tangent-space micro normal map (Sobel luminance gradient) for any
 *    PBR material that has a baseColorTexture but lacks a normalTexture, adding subtle
 *    surface relief on armor seams, cloth folds, eyes, and stone/wood grain.
 */
function ensureTangents(doc, mat) {
  const buf = doc.getRoot().listBuffers()[0] || doc.createBuffer();
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMaterial() !== mat) continue;
      if (prim.getAttribute("TANGENT")) continue;
      const pos = prim.getAttribute("POSITION");
      const norm = prim.getAttribute("NORMAL");
      const uv = prim.getAttribute("TEXCOORD_0");
      if (!pos || !norm || !uv) continue;
      const vCount = pos.getCount();
      const pArr = pos.getArray();
      const nArr = norm.getArray();
      const uArr = uv.getArray();
      const idxAcc = prim.getIndices();
      const getIdx = idxAcc ? (k) => idxAcc.getScalar(k) : (k) => k;
      const triCount = Math.floor((idxAcc ? idxAcc.getCount() : vCount) / 3);
      const tan1 = new Float32Array(vCount * 3);
      const tan2 = new Float32Array(vCount * 3);

      for (let t = 0; t < triCount; t++) {
        const i0 = getIdx(t * 3);
        const i1 = getIdx(t * 3 + 1);
        const i2 = getIdx(t * 3 + 2);
        const x1 = pArr[i1 * 3] - pArr[i0 * 3];
        const y1 = pArr[i1 * 3 + 1] - pArr[i0 * 3 + 1];
        const z1 = pArr[i1 * 3 + 2] - pArr[i0 * 3 + 2];
        const x2 = pArr[i2 * 3] - pArr[i0 * 3];
        const y2 = pArr[i2 * 3 + 1] - pArr[i0 * 3 + 1];
        const z2 = pArr[i2 * 3 + 2] - pArr[i0 * 3 + 2];
        const s1 = uArr[i1 * 2] - uArr[i0 * 2];
        const t1 = uArr[i1 * 2 + 1] - uArr[i0 * 2 + 1];
        const s2 = uArr[i2 * 2] - uArr[i0 * 2];
        const t2 = uArr[i2 * 2 + 1] - uArr[i0 * 2 + 1];
        const det = s1 * t2 - s2 * t1;
        if (Math.abs(det) < 1e-10) continue;
        const r = 1 / det;
        const sx = (t2 * x1 - t1 * x2) * r;
        const sy = (t2 * y1 - t1 * y2) * r;
        const sz = (t2 * z1 - t1 * z2) * r;
        const tx = (s1 * x2 - s2 * x1) * r;
        const ty = (s1 * y2 - s2 * y1) * r;
        const tz = (s1 * z2 - s2 * z1) * r;
        for (const vi of [i0, i1, i2]) {
          tan1[vi * 3] += sx;
          tan1[vi * 3 + 1] += sy;
          tan1[vi * 3 + 2] += sz;
          tan2[vi * 3] += tx;
          tan2[vi * 3 + 1] += ty;
          tan2[vi * 3 + 2] += tz;
        }
      }

      const out = new Float32Array(vCount * 4);
      for (let i = 0; i < vCount; i++) {
        const nx = nArr[i * 3],
          ny = nArr[i * 3 + 1],
          nz = nArr[i * 3 + 2];
        let tx = tan1[i * 3],
          ty = tan1[i * 3 + 1],
          tz = tan1[i * 3 + 2];
        // Gram-Schmidt orthogonalize
        const dot = nx * tx + ny * ty + nz * tz;
        tx -= nx * dot;
        ty -= ny * dot;
        tz -= nz * dot;
        let len = Math.hypot(tx, ty, tz);
        if (len < 1e-6) {
          // Fallback orthogonal tangent for degenerate UV vertices
          const ax = Math.abs(nx) < 0.9 ? 1 : 0;
          const ay = Math.abs(nx) < 0.9 ? 0 : 1;
          tx = ny * 0 - nz * ay;
          ty = nz * ax - nx * 0;
          tz = nx * ay - ny * ax;
          len = Math.hypot(tx, ty, tz) || 1;
        }
        tx /= len;
        ty /= len;
        tz /= len;
        // Handedness
        const cx = ny * tz - nz * ty;
        const cy = nz * tx - nx * tz;
        const cz = nx * ty - ny * tx;
        const w =
          cx * tan2[i * 3] + cy * tan2[i * 3 + 1] + cz * tan2[i * 3 + 2] < 0
            ? -1
            : 1;
        out[i * 4] = tx;
        out[i * 4 + 1] = ty;
        out[i * 4 + 2] = tz;
        out[i * 4 + 3] = w;
      }
      prim.setAttribute(
        "TANGENT",
        doc.createAccessor().setType("VEC4").setArray(out).setBuffer(buf),
      );
    }
  }
}

export async function enhanceGlbTextures(doc, opts = {}) {
  const root = doc.getRoot();
  const mats = root.listMaterials();
  const sharpenAmt = Math.max(0, Math.min(2.5, Number(opts.sharpen ?? 0.45)));
  const strength = Math.max(0, Math.min(4.0, Number(opts.normalStrength ?? 1.2)));
  const normalScale = Math.max(0, Math.min(2.0, Number(opts.normalScale ?? 0.38)));
  const saturation = Math.max(0.4, Math.min(2.0, Number(opts.saturation ?? 1.0)));
  const contrast = Math.max(0.6, Math.min(1.6, Number(opts.contrast ?? 1.0)));
  const roughness =
    opts.roughness !== undefined && opts.roughness !== null
      ? Math.max(0.04, Math.min(1.0, Number(opts.roughness)))
      : null;
  const metalness =
    opts.metalness !== undefined && opts.metalness !== null
      ? Math.max(0.0, Math.min(1.0, Number(opts.metalness)))
      : null;
  const forceRebuildNormal = Boolean(opts.forceRebuildNormal);
  let enhancedCount = 0;
  let normalsAdded = 0;

  for (const mat of mats) {
    if (roughness !== null) mat.setRoughnessFactor(roughness);
    if (metalness !== null) mat.setMetallicFactor(metalness);

    const baseTex = mat.getBaseColorTexture();
    if (!baseTex) continue;
    const rawImg = baseTex.getImage();
    if (!rawImg || rawImg.byteLength < 64) continue;

    // 1. Edge-preserving sharpen + saturation/contrast tuning on baseColorTexture
    const meta = await sharp(Buffer.from(rawImg)).metadata();
    let pipe = sharp(Buffer.from(rawImg));
    // Strip unused alpha channel on opaque materials to avoid 2x-4x bloated RGBA PNGs
    if (meta.hasAlpha && mat.getAlphaMode() === "OPAQUE") {
      pipe = pipe.removeAlpha();
    }
    if (Math.abs(saturation - 1.0) > 0.01) {
      pipe = pipe.modulate({ saturation });
    }
    if (Math.abs(contrast - 1.0) > 0.01) {
      pipe = pipe.linear(contrast, -(128 * contrast) + 128);
    }
    if (sharpenAmt > 0.02) {
      pipe = pipe.sharpen({
        sigma: 0.7 + sharpenAmt * 0.2,
        m1: 0.45,
        m2: 0.65 + sharpenAmt * 0.9,
      });
    }
    const isWebp = String(baseTex.getMimeType() || "").toLowerCase() === "image/webp";
    const sharpenedBuf = isWebp
      ? await pipe.webp({ quality: 88, effort: 5 }).toBuffer()
      : await pipe.png({ compressionLevel: 8, adaptiveFiltering: true }).toBuffer();
    baseTex
      .setImage(new Uint8Array(sharpenedBuf))
      .setMimeType(isWebp ? "image/webp" : "image/png");
    const sharpenedPng = sharpenedBuf;
    enhancedCount++;

    // 2. Synthesize or rebuild tangent-space micro normal map (capped at 1024px for 4x-16x faster generation)
    if (normalScale <= 0.01 && forceRebuildNormal) {
      const oldN = mat.getNormalTexture();
      mat.setNormalTexture(null);
      if (oldN && oldN.listParents().length <= 1) oldN.dispose();
      continue;
    }
    const shouldBuildNormal =
      opts.addNormal !== false &&
      strength > 0.05 &&
      normalScale > 0.01 &&
      (!mat.getNormalTexture() || forceRebuildNormal);
    if (shouldBuildNormal) {
      const { data, info } = await sharp(sharpenedPng)
        .resize(1024, 1024, { fit: "inside", withoutEnlargement: true })
        .greyscale()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const w = info.width;
      const h = info.height;
      if (w >= 32 && h >= 32) {
        const rgb = new Uint8Array(w * h * 3);
        const lum = (x, y) => {
          const cx = x < 0 ? 0 : x >= w ? w - 1 : x;
          const cy = y < 0 ? 0 : y >= h ? h - 1 : y;
          return data[cy * w + cx] / 255;
        };
        for (let y = 0; y < h; y++) {
          const row = y * w;
          for (let x = 0; x < w; x++) {
            const tl = lum(x - 1, y - 1);
            const tc = lum(x, y - 1);
            const tr = lum(x + 1, y - 1);
            const ml = lum(x - 1, y);
            const mr = lum(x + 1, y);
            const bl = lum(x - 1, y + 1);
            const bc = lum(x, y + 1);
            const br = lum(x + 1, y + 1);
            const gx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
            const gy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
            const invLen = 1 / Math.hypot(gx, gy, 1);
            const nx = -gx * invLen;
            const ny = -gy * invLen;
            const nz = invLen;
            const off = (row + x) * 3;
            rgb[off] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
            rgb[off + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
            rgb[off + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
          }
        }
        const normalPng = await sharp(rgb, {
          raw: { width: w, height: h, channels: 3 },
        })
          .png({ compressionLevel: 8, adaptiveFiltering: true })
          .toBuffer();
        const existingNormal = mat.getNormalTexture();
        if (existingNormal) {
          existingNormal
            .setImage(new Uint8Array(normalPng))
            .setMimeType("image/png");
          mat.setNormalScale(normalScale);
        } else {
          const nTex = doc
            .createTexture((mat.getName() || "PBR") + "_normal")
            .setImage(new Uint8Array(normalPng))
            .setMimeType("image/png");
          mat.setNormalTexture(nTex).setNormalScale(normalScale);
        }
        ensureTangents(doc, mat);
        normalsAdded++;
      }
    }
  }

  return { enhancedCount, normalsAdded };
}
