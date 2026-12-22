import fs from "node:fs";
import {clearFooting} from "./web/floor.js";
import { join, resolve } from "node:path";
import sharp from "sharp";
import {execFile} from "node:child_process";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";

async function fastMask(rgba,w,h){
  const model=resolve("engines/tripo/u2net/fp32.onnx");
  if(!fs.existsSync(model))return null;
  const rgb=await sharp(rgba,{raw:{width:w,height:h,channels:4}})
    .removeAlpha().resize(320,320,{fit:"fill"}).raw().toBuffer();
  const output=await new Promise(resolveMask=>{
    const py=execFile("python",["-I",fileURLToPath(new URL("./cutout.py",import.meta.url)),model],
      {encoding:"buffer",timeout:15000,windowsHide:true},
      (err,bytes)=>resolveMask(err||bytes.length!==102400?null:bytes));
    py.stdin?.on("error",()=>{});
    py.stdin?.end(rgb);
  });
  if(!output)return null;
  const mask=await sharp(output,{raw:{width:320,height:320,channels:1}})
    .resize(w,h,{fit:"fill"}).greyscale().raw().toBuffer();
  let solid=0,empty=0;
  for(const a of mask){ if(a>160)solid++; if(a<60)empty++; }
  if(solid<w*h*0.003||empty<w*h*0.006)return null;
  // Colour-guided upsampling at the uncertain edge only. Never resurrect
  // a pixel the user has already erased from the source.
  const result=new Uint8ClampedArray(rgba);
  const step=Math.max(1,Math.round(Math.max(w,h)/640));
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x, j=i*4;
    let a=mask[i];
    if(a>6 && a<249){
      let sum=a, weight=1;
      for(let v=-2;v<=2;v++)for(let u=-2;u<=2;u++){
        const X=x+u*step,Y=y+v*step;
        if(X<0||Y<0||X>=w||Y>=h)continue;
        const k=Y*w+X,p=k*4;
        const delta=Math.abs(rgba[j]-rgba[p])+Math.abs(rgba[j+1]-rgba[p+1])+Math.abs(rgba[j+2]-rgba[p+2]);
        const f=1/(1+delta*delta/1800+0.21*(v*v+u*u));
        sum+=f*mask[k];weight+=f;
      }
      a=sum/weight;
    }
    result[j+3]=Math.min(rgba[j+3],Math.max(0,Math.min(255,(a-28)*1.26)));
  }
  return result;
}
const recentMasks = new Map();

// Fast perceptual color distance (redmean weighted RGB — close to CIE-Lab, 10x faster in JS)
function colorDist(r1, g1, b1, r2, g2, b2) {
  const rMean = (r1 + r2) * 0.5;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const wR = 2 + rMean / 256;
  const wG = 4;
  const wB = 2 + (255 - rMean) / 256;
  return Math.sqrt(wR * dr * dr + wG * dg * dg + wB * db * db);
}

/**
 * Extracts up to K dominant background color clusters from the image's outer border.
 */
function sampleBorderPalette(data, w, h, maxClusters = 4) {
  const samples = [];
  const stepX = Math.max(1, Math.floor(w / 80));
  const stepY = Math.max(1, Math.floor(h / 80));
  const push = (x, y) => {
    const o = (y * w + x) * 4;
    if (data[o + 3] < 200) return;
    samples.push([data[o], data[o + 1], data[o + 2]]);
  };
  for (let x = 0; x < w; x += stepX) {
    push(x, 0);
    push(x, Math.min(h - 1, 2));
    push(x, h - 1);
    push(x, Math.max(0, h - 3));
  }
  for (let y = 0; y < h; y += stepY) {
    push(0, y);
    push(Math.min(w - 1, 2), y);
    push(w - 1, y);
    push(Math.max(0, w - 3), y);
  }
  if (!samples.length) return [[255, 255, 255]];

  // Greedy clustering with perceptual merge radius
  const clusters = [];
  for (const s of samples) {
    let best = null;
    let bestD = 38;
    for (const c of clusters) {
      const d = colorDist(s[0], s[1], s[2], c.r, c.g, c.b);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best) {
      const n = best.n + 1;
      best.r = (best.r * best.n + s[0]) / n;
      best.g = (best.g * best.n + s[1]) / n;
      best.b = (best.b * best.n + s[2]) / n;
      best.n = n;
    } else {
      clusters.push({ r: s[0], g: s[1], b: s[2], n: 1 });
    }
  }
  clusters.sort((a, b) => b.n - a.n);
  const total = samples.length;
  const kept = clusters
    .filter((c, i) => i === 0 || c.n >= total * 0.06)
    .slice(0, maxClusters)
    .map((c) => [c.r, c.g, c.b]);
  return kept.length ? kept : [[255, 255, 255]];
}

/**
 * Smart CPU fallback background segmentation:
 * Multi-cluster perceptual border flood-fill with Sobel edge barrier + trapped interior pockets.
 */
export function segmentBorderBackground(rgba, w, h, opts = {}) {
  const tol = Math.max(20, Math.min(130, Number(opts.tolerance) || 54));
  const out = new Uint8ClampedArray(rgba);
  const total = w * h;

  // Check if image already has substantial border transparency
  let borderCount = 0;
  let borderTrans = 0;
  for (let x = 0; x < w; x++) {
    borderCount += 2;
    if (out[x * 4 + 3] < 24) borderTrans++;
    if (out[((h - 1) * w + x) * 4 + 3] < 24) borderTrans++;
  }
  for (let y = 0; y < h; y++) {
    borderCount += 2;
    if (out[(y * w) * 4 + 3] < 24) borderTrans++;
    if (out[(y * w + (w - 1)) * 4 + 3] < 24) borderTrans++;
  }
  if (borderTrans / Math.max(1, borderCount) >= 0.65) {
    return out;
  }

  const palette = sampleBorderPalette(out, w, h, 4);

  // Precompute luminance & Sobel edge magnitude to prevent bleeding across sharp subject outlines
  const lum = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    lum[i] = 0.299 * out[o] + 0.587 * out[o + 1] + 0.114 * out[o + 2];
  }
  const edge = new Float32Array(total);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const gx =
        -lum[i - w - 1] -
        2 * lum[i - 1] -
        lum[i + w - 1] +
        lum[i - w + 1] +
        2 * lum[i + 1] +
        lum[i + w + 1];
      const gy =
        -lum[i - w - 1] -
        2 * lum[i - w] -
        lum[i - w + 1] +
        lum[i + w - 1] +
        2 * lum[i + w] +
        lum[i + w + 1];
      edge[i] = Math.hypot(gx, gy) * 0.25;
    }
  }

  const minPalDist = (idx) => {
    const o = idx * 4;
    const r = out[o];
    const g = out[o + 1];
    const b = out[o + 2];
    let best = Infinity;
    for (let k = 0; k < palette.length; k++) {
      const c = palette[k];
      const d = colorDist(r, g, b, c[0], c[1], c[2]);
      if (d < best) best = d;
    }
    return best;
  };

  // BFS flood-fill from all 4 borders with local gradient continuity
  const isBg = new Uint8Array(total);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (idx) => {
    if (visited[idx]) return;
    if (out[idx * 4 + 3] < 24 || minPalDist(idx) <= tol * 1.15) {
      visited[idx] = 1;
      isBg[idx] = 1;
      queue[tail++] = idx;
    }
  };
  for (let x = 0; x < w; x++) {
    trySeed(x);
    trySeed((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    trySeed(y * w);
    trySeed(y * w + (w - 1));
  }

  const dirs = [-1, 1, -w, w];
  while (head < tail) {
    const cur = queue[head++];
    const cx = cur % w;
    const cy = (cur - cx) / w;
    const co = cur * 4;
    const cr = out[co],
      cg = out[co + 1],
      cb = out[co + 2];

    for (let d = 0; d < 4; d++) {
      const nx = cx + (d === 0 ? -1 : d === 1 ? 1 : 0);
      const ny = cy + (d === 2 ? -1 : d === 3 ? 1 : 0);
      if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
      const ni = cur + dirs[d];
      if (visited[ni]) continue;

      const no = ni * 4;
      if (out[no + 3] < 24) {
        visited[ni] = 1;
        isBg[ni] = 1;
        queue[tail++] = ni;
        continue;
      }
      const pDist = minPalDist(ni);
      const stepDist = colorDist(cr, cg, cb, out[no], out[no + 1], out[no + 2]);
      const e = edge[ni];
      // Allow smooth background gradients (small stepDist), stop hard on strong edges unless exact palette match
      const pass =
        pDist <= tol * 0.78 ||
        (pDist <= tol * 1.25 && stepDist <= 28 && e < 36) ||
        (pDist <= tol * 1.55 && stepDist <= 14 && e < 22);
      if (pass) {
        visited[ni] = 1;
        isBg[ni] = 1;
        queue[tail++] = ni;
      }
    }
  }

  // Also catch trapped interior background pockets (e.g., between legs / arms) that strongly match primary border palette
  const tightTol = tol * 0.56;
  const pocketMask = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (!isBg[i] && out[i * 4 + 3] >= 24 && minPalDist(i) <= tightTol && edge[i] < 24) {
      pocketMask[i] = 1;
    }
  }
  // Keep only interior pockets larger than 0.08% of image area (avoids eating white eyes/teeth)
  const pVis = new Uint8Array(total);
  const pQ = new Int32Array(total);
  const minPocket = Math.max(40, Math.round(total * 0.0008));
  for (let i = 0; i < total; i++) {
    if (!pocketMask[i] || pVis[i]) continue;
    let ph = 0,
      pt = 0;
    pVis[i] = 1;
    pQ[pt++] = i;
    while (ph < pt) {
      const cur = pQ[ph++];
      const x = cur % w,
        y = (cur - x) / w;
      if (x > 0 && pocketMask[cur - 1] && !pVis[cur - 1]) {
        pVis[cur - 1] = 1;
        pQ[pt++] = cur - 1;
      }
      if (x + 1 < w && pocketMask[cur + 1] && !pVis[cur + 1]) {
        pVis[cur + 1] = 1;
        pQ[pt++] = cur + 1;
      }
      if (y > 0 && pocketMask[cur - w] && !pVis[cur - w]) {
        pVis[cur - w] = 1;
        pQ[pt++] = cur - w;
      }
      if (y + 1 < h && pocketMask[cur + w] && !pVis[cur + w]) {
        pVis[cur + w] = 1;
        pQ[pt++] = cur + w;
      }
    }
    if (pt >= minPocket) {
      for (let k = 0; k < pt; k++) isBg[pQ[k]] = 1;
    }
  }

  // Apply soft 1px alpha transition at background boundary
  for (let i = 0; i < total; i++) {
    if (isBg[i]) {
      out[i * 4 + 3] = 0;
    } else {
      const x = i % w,
        y = (i - x) / w;
      let bgNbrs = 0;
      if (x > 0 && isBg[i - 1]) bgNbrs++;
      if (x + 1 < w && isBg[i + 1]) bgNbrs++;
      if (y > 0 && isBg[i - w]) bgNbrs++;
      if (y + 1 < h && isBg[i + w]) bgNbrs++;
      if (bgNbrs >= 3 && minPalDist(i) < tol * 1.4) {
        out[i * 4 + 3] = 0;
      } else if (bgNbrs >= 1 && minPalDist(i) < tol * 1.3) {
        const ratio = Math.max(0, Math.min(1, (minPalDist(i) - tol * 0.45) / (tol * 0.95)));
        out[i * 4 + 3] = Math.round(out[i * 4 + 3] * ratio);
      }
    }
  }

  return out;
}

/**
 * Multi-stage alpha matte refiner that eliminates BiRefNet & cutout artifacts:
 * 1. Cleans faint ghost alpha veils and remaps edge ramp cleanly.
 * 2. Removes disconnected floating speckles / grass dots / background fragments via 8-connected components.
 * 3. Fills tiny interior pinholes inside the subject silhouette.
 * 4. Optional subtle edge tighten (erodePx) to eliminate bright/green halos.
 * 5. Foreground color decontamination (despill) on semi-transparent border pixels.
 */
export function refineCutoutAlpha(rgba, w, h, opts = {}) {
  const total = w * h;
  const out = new Uint8ClampedArray(rgba);
  const alpha = new Uint8Array(total);
  const lowCut = Math.max(8, Math.min(90, Number(opts.lowCut) || 28));
  const highCut = Math.max(180, Math.min(252, Number(opts.highCut) || 232));
  const erodePx = Math.max(0, Math.min(3, Math.round(Number(opts.erodePx) || 0)));

  // 1. Clean faint veil + smooth Hermite ramp on narrow boundary
  const span = Math.max(1, highCut - lowCut);
  for (let i = 0; i < total; i++) {
    const a = out[i * 4 + 3];
    if (a <= lowCut) alpha[i] = 0;
    else if (a >= highCut) alpha[i] = 255;
    else {
      const t = (a - lowCut) / span;
      alpha[i] = Math.round((t * t * (3 - 2 * t)) * 255);
    }
  }

  // 1b. Soft-fog protrusion cleanup: eliminate blurry low-confidence blobs (e.g. grass/shadow ghosts
  //     from AI matting) that never reach solid opacity (a >= 210) within a 4px radius.
  const solidSeed = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (alpha[i] >= 210) solidSeed[i] = 1;
  }
  let nearSolid = solidSeed;
  for (let pass = 0; pass < 4; pass++) {
    const next = new Uint8Array(nearSolid);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        if (nearSolid[i]) continue;
        if (
          nearSolid[i - 1] ||
          nearSolid[i + 1] ||
          nearSolid[i - w] ||
          nearSolid[i + w]
        ) {
          next[i] = 1;
        }
      }
    }
    nearSolid = next;
  }
  for (let i = 0; i < total; i++) {
    if (alpha[i] > 0 && !nearSolid[i]) alpha[i] = 0;
  }

  // 2. 8-connected foreground component analysis — delete speckles & floating islands
  const labels = new Int32Array(total).fill(-1);
  const compSizes = [];
  const compBounds = [];
  const queue = new Int32Array(total);
  let compId = 0;

  for (let i = 0; i < total; i++) {
    if (alpha[i] < 96 || labels[i] !== -1) continue;
    let head = 0,
      tail = 0;
    labels[i] = compId;
    queue[tail++] = i;
    let minX = w,
      maxX = 0,
      minY = h,
      maxY = 0;
    while (head < tail) {
      const cur = queue[head++];
      const x = cur % w;
      const y = (cur - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        const row = ny * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const ni = row + nx;
          if (alpha[ni] >= 96 && labels[ni] === -1) {
            labels[ni] = compId;
            queue[tail++] = ni;
          }
        }
      }
    }
    compSizes.push(tail);
    compBounds.push({ minX, maxX, minY, maxY });
    compId++;
  }

  let islandsRemoved = 0;
  let mainId = -1;
  let maxSize = 0;
  for (let c = 0; c < compSizes.length; c++) {
    if (compSizes[c] > maxSize) {
      maxSize = compSizes[c];
      mainId = c;
    }
  }

  if (mainId >= 0) {
    const mb = compBounds[mainId];
    const mainH = Math.max(1, mb.maxY - mb.minY);
    const keepComp = new Uint8Array(compSizes.length);
    const minKeepArea = Math.max(48, Math.round(maxSize * 0.014));
    for (let c = 0; c < compSizes.length; c++) {
      if (c === mainId) {
        keepComp[c] = 1;
        continue;
      }
      const sz = compSizes[c];
      const b = compBounds[c];
      // Reject small specks anywhere, and reject medium stray scraps near bottom feet/ground
      const nearBottomGround =
        b.minY > mb.minY + mainH * 0.84 && sz < maxSize * 0.05;
      if (sz >= minKeepArea && !nearBottomGround) {
        keepComp[c] = 1;
      } else {
        islandsRemoved++;
      }
    }
    // Clear pixels belonging to dropped islands AND stray faint halos not touching any kept component
    const nearKept = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      const l = labels[i];
      if (l >= 0 && keepComp[l]) {
        nearKept[i] = 1;
      } else if (l >= 0 && !keepComp[l]) {
        alpha[i] = 0;
      }
    }
    // Dilate kept mask by 3px so genuine anti-aliased border pixels around kept components survive, while orphan soft specks vanish
    let curMask = nearKept;
    for (let pass = 0; pass < 3; pass++) {
      const next = new Uint8Array(curMask);
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const i = row + x;
          if (curMask[i]) continue;
          if (
            curMask[i - 1] ||
            curMask[i + 1] ||
            curMask[i - w] ||
            curMask[i + w]
          ) {
            next[i] = 1;
          }
        }
      }
      curMask = next;
    }
    for (let i = 0; i < total; i++) {
      if (!curMask[i] && alpha[i] > 0) alpha[i] = 0;
    }
  }

  // 3. Fill tiny internal pinholes (4-connected background components not touching image border)
  const bgVis = new Uint8Array(total);
  let holesFilled = 0;
  const maxHoleArea = Math.max(36, Math.round(maxSize * 0.0028));
  for (let i = 0; i < total; i++) {
    if (alpha[i] >= 96 || bgVis[i]) continue;
    let head = 0,
      tail = 0;
    let touchesBorder = false;
    bgVis[i] = 1;
    queue[tail++] = i;
    while (head < tail) {
      const cur = queue[head++];
      const x = cur % w;
      const y = (cur - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touchesBorder = true;
      if (x > 0 && alpha[cur - 1] < 96 && !bgVis[cur - 1]) {
        bgVis[cur - 1] = 1;
        queue[tail++] = cur - 1;
      }
      if (x + 1 < w && alpha[cur + 1] < 96 && !bgVis[cur + 1]) {
        bgVis[cur + 1] = 1;
        queue[tail++] = cur + 1;
      }
      if (y > 0 && alpha[cur - w] < 96 && !bgVis[cur - w]) {
        bgVis[cur - w] = 1;
        queue[tail++] = cur - w;
      }
      if (y + 1 < h && alpha[cur + w] < 96 && !bgVis[cur + w]) {
        bgVis[cur + w] = 1;
        queue[tail++] = cur + w;
      }
    }
    if (!touchesBorder && tail <= maxHoleArea) {
      for (let k = 0; k < tail; k++) alpha[queue[k]] = 255;
      holesFilled++;
    }
  }

  // 4. Optional morphological erosion (shaves remaining background fringe tightly)
  if (erodePx > 0) {
    let srcA = alpha;
    for (let step = 0; step < erodePx; step++) {
      const dstA = new Uint8Array(srcA);
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const i = row + x;
          if (srcA[i] === 0) continue;
          const m = Math.min(
            srcA[i],
            srcA[i - 1],
            srcA[i + 1],
            srcA[i - w],
            srcA[i + w],
          );
          dstA[i] = m;
        }
      }
      srcA = dstA;
    }
    alpha.set(srcA);
  }

  // 5. Gentle 1px anti-alias feather on hard stepped edges + foreground color decontamination (despill)
  const finalAlpha = new Uint8Array(alpha);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      if (alpha[i] > 0 && alpha[i] < 255) {
        finalAlpha[i] = Math.round(
          (alpha[i] * 4 +
            alpha[i - 1] +
            alpha[i + 1] +
            alpha[i - w] +
            alpha[i + w]) /
            8,
        );
      }
    }
  }

  // Despill: pull clean interior foreground RGB into edge pixels so cream/green bg doesn't bleed onto 3D textures
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      const a = finalAlpha[i];
      const o = i * 4;
      out[o + 3] = a;
      if (a === 0) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        continue;
      }
      if (a < 245) {
        let sr = 0,
          sg = 0,
          sb = 0,
          cnt = 0;
        for (let rad = 1; rad <= 3 && cnt === 0; rad++) {
          const y0 = Math.max(0, y - rad);
          const y1 = Math.min(h - 1, y + rad);
          const x0 = Math.max(0, x - rad);
          const x1 = Math.min(w - 1, x + rad);
          for (let yy = y0; yy <= y1; yy++) {
            const rRow = yy * w;
            for (let xx = x0; xx <= x1; xx++) {
              const ni = rRow + xx;
              if (finalAlpha[ni] >= 248) {
                const no = ni * 4;
                sr += rgba[no];
                sg += rgba[no + 1];
                sb += rgba[no + 2];
                cnt++;
              }
            }
          }
        }
        if (cnt > 0) {
          out[o] = Math.round(sr / cnt);
          out[o + 1] = Math.round(sg / cnt);
          out[o + 2] = Math.round(sb / cnt);
        }
      }
    }
  }

  return { data: out, islandsRemoved, holesFilled };
}

/**
 * Fast heuristic: returns true when the image already has a clean uniform/studio
 * backdrop (solid color or gentle studio vignette), allowing 50 ms CPU segmentation
 * instead of a 16.5 s BiRefNet cold-start.
 */
export function isUniformBackdrop(rgba, w, h) {
  const samples = [];
  const stepX = Math.max(1, Math.floor(w / 60));
  const stepY = Math.max(1, Math.floor(h / 60));
  const push = (x, y) => {
    const o = (y * w + x) * 4;
    if (rgba[o + 3] < 200) return;
    samples.push([rgba[o], rgba[o + 1], rgba[o + 2]]);
  };
  for (let x = 0; x < w; x += stepX) {
    push(x, 1);
    push(x, h - 2);
  }
  for (let y = 0; y < h; y += stepY) {
    push(1, y);
    push(w - 2, y);
  }
  if (samples.length < 16) return false;
  let mr = 0,
    mg = 0,
    mb = 0;
  for (const s of samples) {
    mr += s[0];
    mg += s[1];
    mb += s[2];
  }
  mr /= samples.length;
  mg /= samples.length;
  mb /= samples.length;
  let close = 0;
  for (const s of samples) {
    if (colorDist(s[0], s[1], s[2], mr, mg, mb) <= 44) close++;
  }
  return close / samples.length >= 0.86;
}

/**
 * Full background removal pipeline:
 * - Fast-path (~50 ms): clean uniform/studio backdrops use multi-cluster perceptual border
 *   segmentation + anti-speckle refiner (avoids 16.5 s GPU cold-start!).
 * - Complex scenes: local BiRefNet GPU (when installed) + multi-stage anti-speckle matte
 *   refiner + pinhole fill + soft-fog bridge breaker + color despill.
 */
export async function removeBackgroundBuffer(rawBuf, opts = {}) {
  const key=createHash("sha256").update(rawBuf).update(JSON.stringify([
    !!opts.forceAi,!!opts.fastCpu,!!opts.preferCpu,!!opts.reselect,!!opts.trimFloor,opts.erodePx||0,opts.tolerance||54,
    !!opts.runFn,fs.existsSync("engines/tripo/u2net/fp32.onnx")
  ])).digest("hex");
  if(recentMasks.has(key))return recentMasks.get(key);
  const task=computeCutout(rawBuf,opts);
  if(recentMasks.size>=3)recentMasks.delete(recentMasks.keys().next().value);
  recentMasks.set(key,task);
  try {return await task} catch(err){recentMasks.delete(key);throw err}
}
async function computeCutout(rawBuf,opts){
  const {
    runFn = null,
    trellisExe = resolve("engines/trellis/trellis-cli.exe"),
    modelsDir = resolve("engines/trellis-models"),
    runDir = resolve("runs"),
    threads = 4,
    erodePx = 0,
    tolerance = 54,
    preferCpu = false,
    forceAi = false,
  } = opts;

  const decodedRaw = await sharp(rawBuf,{limitInputPixels:32000000})
    .rotate().resize(2048,2048,{fit:"inside",withoutEnlargement:true})
    .toColourspace("srgb").ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const rawW = decodedRaw.info.width;
  const rawH = decodedRaw.info.height;
  const rawRgba = new Uint8ClampedArray(
    decodedRaw.data.buffer,
    decodedRaw.data.byteOffset,
    decodedRaw.data.byteLength,
  );

  // Check if image is already transparent or has a clean uniform studio backdrop
  let borderCnt = 0,
    borderTrans = 0;
  for (let x = 0; x < rawW; x += 2) {
    borderCnt += 2;
    if (rawRgba[x * 4 + 3] < 24) borderTrans++;
    if (rawRgba[((rawH - 1) * rawW + x) * 4 + 3] < 24) borderTrans++;
  }
  for(let y=0;y<rawH;y+=2){
    borderCnt+=2;
    if(rawRgba[y*rawW*4+3]<24)borderTrans++;
    if(rawRgba[((y+1)*rawW-1)*4+3]<24)borderTrans++;
  }
  const alreadyCutout = borderTrans / Math.max(1, borderCnt) >= 0.65;
  const uniformBg = !forceAi && (alreadyCutout || isUniformBackdrop(rawRgba, rawW, rawH));

  const hasBirefnet =
    !preferCpu &&
    !uniformBg &&
    typeof runFn === "function" &&
    fs.existsSync(trellisExe) &&
    fs.existsSync(join(modelsDir, "birefnet.gguf"));

  // Only fall back to low-res 320x320 U2-Net when full-res uniform segmentation
  // doesn't apply AND 1024px GPU BiRefNet is unavailable (or explicitly requested fastCpu).
  const needLocalU2 =
    !forceAi &&
    (!uniformBg || (opts.fastCpu && opts.reselect && alreadyCutout)) &&
    (!hasBirefnet || Boolean(opts.fastCpu)) &&
    (opts.reselect || !alreadyCutout);
  const localMask = needLocalU2
    ? await fastMask(rawRgba, rawW, rawH).catch(() => null)
    : null;

  let cutoutBuf = null;
  let method = uniformBg ? (alreadyCutout ? "refined-alpha" : "uniform-fast") : "smart-border";

  if (hasBirefnet && !localMask && !opts.fastCpu) {
    const bgDir = join(runDir, "_bg_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6));
    fs.mkdirSync(bgDir, { recursive: true });
    try {
      const rawImg = join(bgDir, "in.png");
      const outPrefix = join(bgDir, "out.glb");
      await sharp(rawBuf).rotate().png({ compressionLevel: 1 }).toFile(rawImg);
      await runFn(
        trellisExe,
        [
          rawImg,
          outPrefix,
          "--models",
          modelsDir,
          "--bg-only",
          "--birefnet",
          "--dump-bg",
          "--require-gpu",
          "--threads",
          String(Math.max(2, threads)),
        ],
        bgDir,
      );
      const cutoutPath = join(bgDir, "out_cutout.png");
      if (fs.existsSync(cutoutPath)) {
        cutoutBuf = fs.readFileSync(cutoutPath);
        method = "birefnet-refined";
      }
    } catch {
      // Fall back to CPU smart segmentation if GPU is busy or unavailable
      cutoutBuf = null;
    } finally {
      fs.rmSync(bgDir, { recursive: true, force: true });
    }
  }

  let rgba;
  let w;
  let h;

  if(localMask){
    method="local-cutout";w=rawW;h=rawH;rgba=localMask;
  } else if (cutoutBuf) {
    const decoded = await sharp(cutoutBuf)
      .resize(rawW,rawH,{fit:"fill"}).toColourspace("srgb").ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    rgba = new Uint8ClampedArray(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);
    w = decoded.info.width;
    h = decoded.info.height;
  } else {
    w = rawW;
    h = rawH;
    rgba = alreadyCutout
      ? rawRgba
      : segmentBorderBackground(rawRgba, w, h, { tolerance });
  }

  if(method==="birefnet-refined"){
    for(let i=3;i<rgba.length;i+=4)rgba[i]=Math.min(rawRgba[i],rgba[i]);
  }
  const refined = refineCutoutAlpha(rgba, w, h, {
    erodePx,
    lowCut: method === "birefnet-refined" ? 56 : 28,
    highCut: method === "birefnet-refined" ? 226 : 236,
  });

  const floorPixels=opts.trimFloor?clearFooting(refined.data,w,h):0;
  const pngBuf = await sharp(Buffer.from(refined.data.buffer, refined.data.byteOffset, refined.data.byteLength), {
    raw: { width: w, height: h, channels: 4 },
  })
    .png({ compressionLevel: 2 })
    .toBuffer();

  return {
    buffer: pngBuf,
    width: w,
    height: h,
    method,
    floorPixels,
    islandsRemoved: refined.islandsRemoved,
    holesFilled: refined.holesFilled,
  };
}
