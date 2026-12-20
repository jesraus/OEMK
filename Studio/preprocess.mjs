import sharp from "sharp";

/**
 * Prepares an input image for faster and higher-detail 3D reconstruction:
 * - Detects pre-matted transparent cutouts (e.g. transparent PNG or 2D prop-cleaned image)
 * - Tightly trims empty transparent borders and frames the subject centered in a square
 *   canvas with ~8% breathing margin so TripoSR / TRELLIS.2 devote maximum voxel resolution
 *   to the actual model.
 * - Caps oversized photos to maxSize (default 1024px) to speed up segmentation & encoding.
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
    // Trim transparent margin and center inside a clean padded square PNG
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
    const innerMax = Math.round(maxSize * 0.84);
    const scale = Math.min(1, innerMax / Math.max(tw, th));
    const rw = Math.max(1, Math.round(tw * scale));
    const rh = Math.max(1, Math.round(th * scale));
    const side = Math.min(maxSize, Math.max(256, Math.round(Math.max(rw, rh) / 0.84)));
    const padX = Math.max(0, side - rw);
    const padY = Math.max(0, side - rh);
    const left = Math.floor(padX / 2);
    const top = Math.floor(padY / 2);
    await sharp(trimmed.data)
      .resize(rw, rh, { fit: "fill", kernel: "lanczos3" })
      .extend({
        top,
        bottom: padY - top,
        left,
        right: padX - left,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png({ compressionLevel: 4 })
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

  // Opaque image: resize down if oversized for faster cutout/encoding
  const pipeline = sharp(src).rotate();
  if (Math.max(w, h) > maxSize) {
    pipeline.resize(maxSize, maxSize, { fit: "inside", kernel: "lanczos3" });
  }
  const info = await pipeline.png({ compressionLevel: 4 }).toFile(dst);
  return {
    path: dst,
    preMatted: false,
    width: info.width,
    height: info.height,
    originalWidth: w,
    originalHeight: h,
  };
}
