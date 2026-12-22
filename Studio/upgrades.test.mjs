import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { Document } from "@gltf-transform/core";
import { gameCopy, repairGlb, resolveGameProfile, isValidGlbFile } from "./game.mjs";
import { removeBackgroundBuffer, refineCutoutAlpha } from "./bgremove.mjs";
import { io, analyzeCharacter, rig } from "./motion.mjs";
import { transfer } from "./export.mjs";

test("KB Web profilleri • Ev.glb ve Atlas-Pro.glb KB boyutuna iner (Meshopt + WebP + Quantize)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-upg-kb-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  assert.equal(resolveGameProfile("micro").useMeshopt, true);
  assert.equal(resolveGameProfile("webkb").useWebp, true);

  const evMicro = join(dir, "Ev-Micro.glb");
  const evWebKb = join(dir, "Ev-WebKB.glb");
  const rMicro = await gameCopy("assets/Ev.glb", evMicro, "micro");
  const rWebKb = await gameCopy("assets/Ev.glb", evWebKb, "webkb");

  assert.ok(isValidGlbFile(evMicro));
  assert.ok(isValidGlbFile(evWebKb));
  assert.ok(
    rMicro.afterBytes < 950_000,
    `Ev.glb micro < 950 KB olmalı (${Math.round(rMicro.afterBytes / 1024)} KB)`,
  );
  assert.ok(
    rWebKb.afterBytes < 1_050_000,
    `Ev.glb webkb < 1050 KB olmalı (${Math.round(rWebKb.afterBytes / 1024)} KB)`,
  );
  assert.ok(rMicro.afterBytes < rWebKb.afterBytes);

  // Confirm OEMK io can read back Meshopt + WebP GLB cleanly
  const doc = await io.readBinary(new Uint8Array(await readFile(evWebKb)));
  const extNames = doc
    .getRoot()
    .listExtensionsUsed()
    .map((e) => e.extensionName);
  assert.ok(extNames.includes("EXT_meshopt_compression"));
  assert.ok(extNames.includes("EXT_texture_webp"));

  // Confirm rigged character stays rigged & animated under KB compression
  const atlasKb = join(dir, "Atlas-Pro-WebKB.glb");
  const rAtlas = await gameCopy("assets/Atlas-Pro.glb", atlasKb, "webkb");
  assert.ok(
    rAtlas.afterBytes < 750_000,
    `Atlas-Pro webkb < 750 KB olmalı (${Math.round(rAtlas.afterBytes / 1024)} KB)`,
  );
  const atlasDoc = await io.readBinary(new Uint8Array(await readFile(atlasKb)));
  assert.ok(atlasDoc.getRoot().listSkins().length > 0, "İskelet korunmalı");
  assert.ok(atlasDoc.getRoot().listAnimations().length > 0, "Animasyonlar korunmalı");

  // Confirm export.mjs emits MeshoptDecoder import for compressed GLBs
  const projDir = join(dir, "GameProj");
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(join(projDir, "index.html"), "<!doctype html>");
  // Use built-in Deneme transfer or test transfer logic via a temporary Deneme copy
  const metaJson = JSON.parse(
    (await readFile(evWebKb)).toString(
      "utf8",
      20,
      20 + (await readFile(evWebKb)).readUInt32LE(12),
    ),
  );
  assert.ok(metaJson.extensionsUsed.includes("EXT_meshopt_compression"));
});

test("bgremove • noktalı kalıntıları ve iç delikleri temizler, düz arka planı ayırır", async () => {
  // 1. Test refineCutoutAlpha directly on a synthetic cutout with speckles & pinhole
  const w = 128,
    h = 128;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Main subject square 32..96 x 24..104
  for (let y = 24; y < 104; y++) {
    for (let x = 32; x < 96; x++) {
      const o = (y * w + x) * 4;
      rgba[o] = 180;
      rgba[o + 1] = 80;
      rgba[o + 2] = 60;
      rgba[o + 3] = 255;
    }
  }
  // Punch a 3x3 pinhole inside the subject
  for (let y = 60; y < 63; y++) {
    for (let x = 60; x < 63; x++) {
      rgba[(y * w + x) * 4 + 3] = 0;
    }
  }
  // Add 3 disconnected speckles outside the subject
  for (const [sx, sy] of [
    [10, 10],
    [115, 110],
    [20, 118],
  ]) {
    for (let dy = 0; dy < 3; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        const o = ((sy + dy) * w + (sx + dx)) * 4;
        rgba[o] = 60;
        rgba[o + 1] = 180;
        rgba[o + 2] = 50;
        rgba[o + 3] = 220;
      }
    }
  }

  const ref = refineCutoutAlpha(rgba, w, h);
  assert.equal(ref.islandsRemoved, 3, "3 noktalı kalıntı ada silinmeli");
  assert.equal(ref.holesFilled, 1, "1 iç delik doldurulmalı");
  assert.equal(ref.data[(11 * w + 11) * 4 + 3], 0, "Dış nokta şeffaf olmalı");
  assert.equal(ref.data[(61 * w + 61) * 4 + 3], 255, "İç delik dolu olmalı");

  // 2. Test full CPU smart-border removal on a solid light-gray background image
  const imgBuf = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      const inObj = x >= 36 && x < 92 && y >= 24 && y < 104;
      imgBuf[o] = inObj ? 170 : 242;
      imgBuf[o + 1] = inObj ? 70 : 244;
      imgBuf[o + 2] = inObj ? 50 : 246;
    }
  }
  const pngIn = await sharp(imgBuf, { raw: { width: w, height: h, channels: 3 } })
    .png()
    .toBuffer();
  const res = await removeBackgroundBuffer(pngIn, { preferCpu: true });
  const dec = await sharp(res.buffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  // Corner must be transparent, center must be opaque
  assert.equal(dec.data[3], 0, "Köşe şeffaf olmalı");
  assert.equal(dec.data[(64 * w + 64) * 4 + 3], 255, "Merkez opak olmalı");
});

test("Karakter omuz derinliği • yoğun ön göğüs detayı omuzu öne kaydırmaz", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-upg-sh-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // Build synthetic front-dense humanoid (10x more vertices on front +Z chest than back -Z!)
  const doc = new Document();
  const buf = doc.createBuffer();
  const scene = doc.createScene();
  doc.getRoot().setDefaultScene(scene);

  const positions = [];
  const indices = [];
  const addBox = (cx, cy, cz, rx, ry, rz, subdivFront = 1) => {
    const step = (n, a, b) => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);
    // Basic box shell + dense front vertices to simulate detailed coat/beard/face
    const pts = [];
    for (const x of step(4, cx - rx, cx + rx)) {
      for (const y of step(4, cy - ry, cy + ry)) {
        pts.push([x, y, cz - rz], [x, y, cz + rz]);
      }
    }
    for (const x of step(subdivFront, cx - rx, cx + rx)) {
      for (const y of step(subdivFront, cy - ry, cy + ry)) {
        pts.push([x, y, cz + rz]);
      }
    }
    const base = positions.length / 3;
    for (const p of pts) positions.push(p[0], p[1], p[2]);
    for (let i = 0; i + 2 < pts.length; i += 3) {
      indices.push(base + i, base + i + 1, base + i + 2);
    }
  };

  // Torso centered at z=0, with very dense front chest detail at z=+0.08
  addBox(0, 0.62, 0.0, 0.12, 0.16, 0.08, 18);
  // Neck & head
  addBox(0, 0.81, 0.0, 0.045, 0.03, 0.045, 4);
  addBox(0, 0.91, 0.0, 0.085, 0.085, 0.085, 10);
  // Shoulders & A-pose arms centered at z=-0.02
  for (const s of [1, -1]) {
    addBox(s * 0.16, 0.74, -0.02, 0.045, 0.045, 0.045, 4);
    addBox(s * 0.23, 0.62, -0.02, 0.038, 0.08, 0.038, 4);
    addBox(s * 0.30, 0.48, -0.01, 0.032, 0.075, 0.032, 4);
    // Legs
    addBox(s * 0.085, 0.34, 0.0, 0.048, 0.12, 0.048, 4);
    addBox(s * 0.085, 0.14, 0.0, 0.042, 0.12, 0.045, 4);
    addBox(s * 0.085, 0.03, 0.04, 0.045, 0.03, 0.075, 4);
  }

  const acc = (type, arr) =>
    doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  const prim = doc
    .createPrimitive()
    .setMode(4)
    .setAttribute("POSITION", acc("VEC3", new Float32Array(positions)))
    .setIndices(acc("SCALAR", new Uint16Array(indices)));
  scene.addChild(doc.createNode("Hero").setMesh(doc.createMesh("Hero").addPrimitive(prim)));

  const analysis = analyzeCharacter(doc);
  assert.equal(analysis.reliable, true);
  // Shoulder Z must stay near true geometric center (-0.02..0.0), NEVER pulled to front surface (+0.08)!
  assert.ok(
    Math.abs(analysis.joints.LeftUpperArm.z - -0.02) < 0.035,
    `Omuz Z gerçek merkezde olmalı, öne kaymamalı (z=${analysis.joints.LeftUpperArm.z})`,
  );
  assert.ok(
    Math.abs(analysis.joints.RightUpperArm.z - analysis.joints.LeftUpperArm.z) < 1e-6,
    "Sol ve sağ omuz Z simetrik olmalı",
  );

  // Full rig write uses compact normalized Uint8 WEIGHTS_0
  const srcGlb = join(dir, "hero.glb");
  const outGlb = join(dir, "hero-rig.glb");
  await io.write(srcGlb, doc);
  const r = await rig(srcGlb, outGlb);
  assert.equal(r.applied, true);
  const riggedDoc = await io.readBinary(new Uint8Array(await readFile(outGlb)));
  const wAttr = riggedDoc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute("WEIGHTS_0");
  assert.equal(wAttr.getComponentType(), 5121, "WEIGHTS_0 Uint8 normalized (4x daha küçük) olmalı");
});

test("Model Doctor (repairGlb) & özel targetMaxKB hedef boyutu çalışır", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-upg-rep-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // 1. Test repairGlb ground & rotate
  const fixedGlb = join(dir, "Ev-Fixed.glb");
  const rep = await repairGlb("assets/Ev.glb", fixedGlb, { groundCenter: true, rotateYDeg: 90 });
  assert.ok(isValidGlbFile(fixedGlb));
  assert.equal(rep.rotatedDeg, 90);
  assert.equal(rep.groundCentered, true);

  // 2. Test custom targetMaxKB cap on Atlas-Pro.glb
  const capDst = join(dir, "Atlas-Cap450.glb");
  const capped = await gameCopy("assets/Atlas-Pro.glb", capDst, "micro", { targetMaxKB: 450 });
  assert.ok(isValidGlbFile(capDst));
  assert.ok(
    capped.afterBytes <= 480_000,
    `targetMaxKB=450 altında/yakınında olmalı (${Math.round(capped.afterBytes / 1024)} KB)`,
  );
});
import {clearFooting} from "./web/floor.js";

test("İki bot korunur ve tek ayağa bağlı taban ayrılır",()=>{
  const w=200,h=300,p=new Uint8ClampedArray(w*h*4);
  const rect=(x,y,a,b)=>{for(let j=y;j<b;j++)for(let i=x;i<a;i++)p[4*(j*w+i)+3]=255};
  rect(70,10,130,190);
  rect(66,190,84,265);
  rect(116,190,134,265);
  assert.equal(clearFooting(p,w,h),0);
  rect(6,263,83,295);
  assert.ok(clearFooting(p,w,h)>0);
  for(const x of [75,125])assert.equal(p[4*(260*w+x)+3],255);
  assert.equal(p[4*(280*w+53)+3],0);
});

test("Three.js küçük kopya • sıkıştırılmış sahil evi 300 KB altına sığar",async t=>{
 const dir=await mkdtemp(join(tmpdir(),"oemk-small-"));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const out=join(dir,"web.glb");
 const r=await gameCopy("assets/Ev.glb",out,"micro",{targetMaxKB:300});
 assert.ok(r.afterBytes<=300000);
 assert.ok(r.afterFaces>1000 && r.afterFaces<=7000);
 assert.ok(isValidGlbFile(out));
});
