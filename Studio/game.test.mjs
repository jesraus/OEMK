import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readFile, writeFile, mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import net from "node:net";
import { Document, NodeIO } from "@gltf-transform/core";
import { MeshoptSimplifier } from "meshoptimizer";
import { Matrix4 } from "three";
import sharp from "sharp";
import {
  gameCopy,
  resolveGameProfile,
  isValidGlbBuffer,
  isValidGlbFile,
  buildGenerationCacheKey,
  readCachedGlb,
  writeCachedGlbAtomic,
  hashBufferSha256,
} from "./game.mjs";

const io = new NodeIO();

function buildSphereGeometry(segW, segH, radius = 1, offsetX = 0) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let y = 0; y <= segH; y++) {
    const v = y / segH;
    const phi = v * Math.PI;
    for (let x = 0; x <= segW; x++) {
      const u = x / segW;
      const theta = u * Math.PI * 2;
      const nx = -Math.cos(theta) * Math.sin(phi);
      const ny = Math.cos(phi);
      const nz = Math.sin(theta) * Math.sin(phi);
      positions.push(offsetX + nx * radius, ny * radius, nz * radius);
      normals.push(nx, ny, nz);
      uvs.push(u, v);
    }
  }

  const stride = segW + 1;
  for (let y = 0; y < segH; y++) {
    for (let x = 0; x < segW; x++) {
      const a = y * stride + x;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  return { positions, normals, uvs, indices };
}

function makeNoisyRgbBuffer(width, height, seed = 1) {
  const buf = Buffer.alloc(width * height * 3);
  let s = seed >>> 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const off = (y * width + x) * 3;
      buf[off] = ((x * 7 + (s & 63)) & 255);
      buf[off + 1] = ((y * 5 + ((s >>> 8) & 63)) & 255);
      buf[off + 2] = (((x ^ y) + ((s >>> 16) & 63)) & 255);
    }
  }
  return buf;
}

function makeNoisyNormalRgbBuffer(width, height, seed = 7) {
  const buf = Buffer.alloc(width * height * 3);
  let s = seed >>> 0;
  for (let i = 0; i < width * height; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const off = i * 3;
    buf[off] = 96 + (s & 63);
    buf[off + 1] = 96 + ((s >>> 8) & 63);
    buf[off + 2] = 200 + ((s >>> 16) & 55);
  }
  return buf;
}

async function createPbrHeavyGlb(dst) {
  const doc = new Document();
  const buf = doc.createBuffer("buf");
  const scene = doc.createScene("Scene");
  doc.getRoot().setDefaultScene(scene);

  const g = buildSphereGeometry(24, 16);
  const acc = (type, arr) =>
    doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);

  const colorPng = await sharp(makeNoisyRgbBuffer(2048, 2048, 11), {
    raw: { width: 2048, height: 2048, channels: 3 },
  })
    .ensureAlpha() // Opaque RGBA PNG (common generator bloat)
    .png({ compressionLevel: 1 })
    .toBuffer();

  const normalPng = await sharp(makeNoisyNormalRgbBuffer(2048, 2048, 23), {
    raw: { width: 2048, height: 2048, channels: 3 },
  })
    .png({ compressionLevel: 1 })
    .toBuffer();

  const ormPng = await sharp(makeNoisyRgbBuffer(2048, 2048, 37), {
    raw: { width: 2048, height: 2048, channels: 3 },
  })
    .png({ compressionLevel: 1 })
    .toBuffer();

  const colorTex = doc
    .createTexture("BaseColor")
    .setImage(new Uint8Array(colorPng))
    .setMimeType("image/png");
  const normalTex = doc
    .createTexture("Normal")
    .setImage(new Uint8Array(normalPng))
    .setMimeType("image/png");
  const ormTex = doc
    .createTexture("ORM")
    .setImage(new Uint8Array(ormPng))
    .setMimeType("image/png");

  const mat = doc
    .createMaterial("PBRMat")
    .setBaseColorTexture(colorTex)
    .setNormalTexture(normalTex)
    .setMetallicRoughnessTexture(ormTex)
    .setOcclusionTexture(ormTex);

  const prim = doc
    .createPrimitive()
    .setMode(4)
    .setMaterial(mat)
    .setAttribute("POSITION", acc("VEC3", new Float32Array(g.positions)))
    .setAttribute("NORMAL", acc("VEC3", new Float32Array(g.normals)))
    .setAttribute("TEXCOORD_0", acc("VEC2", new Float32Array(g.uvs)))
    .setIndices(acc("SCALAR", new Uint16Array(g.indices)));

  const mesh = doc.createMesh("PBRMesh").addPrimitive(prim);
  scene.addChild(doc.createNode("PBRNode").setMesh(mesh));
  await io.write(dst, doc);
}

async function createAlphaAndTinyGlb(dst) {
  const doc = new Document();
  const buf = doc.createBuffer("buf");
  const scene = doc.createScene("Scene");
  doc.getRoot().setDefaultScene(scene);

  const g = buildSphereGeometry(16, 12);
  const acc = (type, arr) =>
    doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);

  // 1600x1600 RGBA PNG with genuine transparency
  const w = 1600;
  const h = 1600;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      rgba[off] = (x * 3) & 255;
      rgba[off + 1] = (y * 5) & 255;
      rgba[off + 2] = ((x + y) * 2) & 255;
      rgba[off + 3] = x < w / 3 ? 0 : x < (w * 2) / 3 ? 128 : 255;
    }
  }
  const alphaPng = await sharp(rgba, {
    raw: { width: w, height: h, channels: 4 },
  })
    .png({ compressionLevel: 1 })
    .toBuffer();

  // Tiny 32x32 PNG
  const tinyPng = await sharp(makeNoisyRgbBuffer(32, 32, 99), {
    raw: { width: 32, height: 32, channels: 3 },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();

  const alphaTex = doc
    .createTexture("AlphaColor")
    .setImage(new Uint8Array(alphaPng))
    .setMimeType("image/png");
  const tinyTex = doc
    .createTexture("TinyEmissive")
    .setImage(new Uint8Array(tinyPng))
    .setMimeType("image/png");

  const mat = doc
    .createMaterial("GlassMat")
    .setAlphaMode("BLEND")
    .setBaseColorTexture(alphaTex)
    .setEmissiveTexture(tinyTex);

  const prim = doc
    .createPrimitive()
    .setMode(4)
    .setMaterial(mat)
    .setAttribute("POSITION", acc("VEC3", new Float32Array(g.positions)))
    .setAttribute("NORMAL", acc("VEC3", new Float32Array(g.normals)))
    .setAttribute("TEXCOORD_0", acc("VEC2", new Float32Array(g.uvs)))
    .setIndices(acc("SCALAR", new Uint16Array(g.indices)));

  scene.addChild(doc.createNode("AlphaNode").setMesh(doc.createMesh("M").addPrimitive(prim)));
  await io.write(dst, doc);
}

async function createHighPolyMultiPrimGlb(dst) {
  const doc = new Document();
  const buf = doc.createBuffer("buf");
  const scene = doc.createScene("Scene");
  doc.getRoot().setDefaultScene(scene);

  const acc = (type, arr) =>
    doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);

  // Large primitive: 150 * 120 * 2 = 36,000 triangles
  const big = buildSphereGeometry(150, 120, 1.0, 0);
  const bigPrim = doc
    .createPrimitive()
    .setMode(4)
    .setAttribute("POSITION", acc("VEC3", new Float32Array(big.positions)))
    .setAttribute("NORMAL", acc("VEC3", new Float32Array(big.normals)))
    .setAttribute("TEXCOORD_0", acc("VEC2", new Float32Array(big.uvs)))
    .setIndices(acc("SCALAR", new Uint32Array(big.indices)));

  // Small primitive: 10 * 6 * 2 = 120 triangles (must NOT be degraded!)
  const small = buildSphereGeometry(10, 6, 0.12, 1.6);
  const smallPrim = doc
    .createPrimitive()
    .setMode(4)
    .setAttribute("POSITION", acc("VEC3", new Float32Array(small.positions)))
    .setAttribute("NORMAL", acc("VEC3", new Float32Array(small.normals)))
    .setAttribute("TEXCOORD_0", acc("VEC2", new Float32Array(small.uvs)))
    .setIndices(acc("SCALAR", new Uint16Array(small.indices)));

  const mesh = doc.createMesh("MultiMesh").addPrimitive(bigPrim).addPrimitive(smallPrim);
  scene.addChild(doc.createNode("MultiNode").setMesh(mesh));
  await io.write(dst, doc);
}

async function createManyIslandUvGlb(dst) {
  const doc = new Document();
  const buf = doc.createBuffer("buf");
  const scene = doc.createScene("Scene");
  doc.getRoot().setDefaultScene(scene);

  const islandsX = 35;
  const islandsY = 32;
  const sub = 5; // 35 * 32 * 5 * 5 * 2 = 56,000 triangles across 1,120 UV islands
  const totalCols = islandsX * sub;
  const totalRows = islandsY * sub;
  const totalIslands = islandsX * islandsY;
  const padU = 0.004;
  const padV = 0.004;

  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  let baseVert = 0;
  for (let iy = 0; iy < islandsY; iy++) {
    for (let ix = 0; ix < islandsX; ix++) {
      // Bijective permutation (gcd(37, 1120) === 1) separates neighboring 3D charts in UV space
      const perm = ((iy * islandsX + ix) * 37 + 13) % totalIslands;
      const ax = perm % islandsX;
      const ay = Math.floor(perm / islandsX);
      const u0 = ax / islandsX + padU;
      const u1 = (ax + 1) / islandsX - padU;
      const v0 = ay / islandsY + padV;
      const v1 = (ay + 1) / islandsY - padV;

      for (let ly = 0; ly <= sub; ly++) {
        const row = iy * sub + ly;
        const gy = row / totalRows;
        const z = (gy - 0.5) * 2.0;
        const v = v0 + (v1 - v0) * (ly / sub);

        for (let lx = 0; lx <= sub; lx++) {
          const col = ix * sub + lx;
          const gx = col / totalCols;
          const x = (gx - 0.5) * 2.0;
          const u = u0 + (u1 - u0) * (lx / sub);

          const y = 0.35 * Math.cos(x) * Math.cos(z);
          const dfdx = -0.35 * Math.sin(x) * Math.cos(z);
          const dfdz = -0.35 * Math.cos(x) * Math.sin(z);
          const len = Math.hypot(-dfdx, 1, -dfdz);

          positions.push(x, y, z);
          normals.push(-dfdx / len, 1 / len, -dfdz / len);
          uvs.push(u, v);
        }
      }

      const stride = sub + 1;
      for (let ly = 0; ly < sub; ly++) {
        for (let lx = 0; lx < sub; lx++) {
          const a = baseVert + ly * stride + lx;
          const b = a + 1;
          const c = a + stride;
          const d = c + 1;
          indices.push(a, c, b, b, c, d);
        }
      }
      baseVert += stride * stride;
    }
  }

  const acc = (type, arr) =>
    doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);

  const prim = doc
    .createPrimitive()
    .setMode(4)
    .setAttribute("POSITION", acc("VEC3", new Float32Array(positions)))
    .setAttribute("NORMAL", acc("VEC3", new Float32Array(normals)))
    .setAttribute("TEXCOORD_0", acc("VEC2", new Float32Array(uvs)))
    .setIndices(acc("SCALAR", new Uint32Array(indices)));

  scene.addChild(
    doc.createNode("ManyIslandNode").setMesh(doc.createMesh("ManyIslandMesh").addPrimitive(prim)),
  );
  await io.write(dst, doc);
  return { islandsX, islandsY };
}

async function createRichRigMorphGlb(dst) {
  const doc = new Document();
  const buf = doc.createBuffer("buf");
  const scene = doc.createScene("Scene");
  doc.getRoot().setDefaultScene(scene);

  const acc = (type, arr, norm = false) =>
    doc
      .createAccessor()
      .setType(type)
      .setNormalized(norm)
      .setArray(arr)
      .setBuffer(buf);

  const rootBone = doc.createNode("RootBone").setTranslation([0, 0, 0]);
  const headBone = doc.createNode("HeadBone").setTranslation([0, 1, 0]);
  rootBone.addChild(headBone);
  scene.addChild(rootBone);

  // 100 * 90 * 2 = 18,000 triangles (simplifies under mobile 12k)
  const g = buildSphereGeometry(100, 90, 1.0, 0);
  const vCount = g.positions.length / 3;

  const joints = new Uint8Array(vCount * 4);
  const weights = new Uint8Array(vCount * 4); // normalized Uint8 weights!
  const uv1 = new Float32Array(vCount * 2);
  const morphPos = new Float32Array(vCount * 3);
  for (let i = 0; i < vCount; i++) {
    const y = g.positions[i * 3 + 1];
    joints[i * 4] = y > 0 ? 1 : 0;
    weights[i * 4] = 255;
    uv1[i * 2] = g.uvs[i * 2] * 0.5;
    uv1[i * 2 + 1] = g.uvs[i * 2 + 1] * 0.5;
    morphPos[i * 3 + 1] = 0.08 * Math.max(0, y);
  }

  const matA = doc.createMaterial("BodyMat").setBaseColorFactor([0.8, 0.4, 0.2, 1]);
  const matB = doc.createMaterial("AccentMat").setBaseColorFactor([0.2, 0.6, 0.9, 1]);

  const target = doc
    .createPrimitiveTarget()
    .setAttribute("POSITION", acc("VEC3", morphPos));

  const prim = doc
    .createPrimitive()
    .setMode(4)
    .setMaterial(matA)
    .setAttribute("POSITION", acc("VEC3", new Float32Array(g.positions)))
    .setAttribute("NORMAL", acc("VEC3", new Float32Array(g.normals)))
    .setAttribute("TEXCOORD_0", acc("VEC2", new Float32Array(g.uvs)))
    .setAttribute("TEXCOORD_1", acc("VEC2", uv1))
    .setAttribute("JOINTS_0", acc("VEC4", joints))
    .setAttribute("WEIGHTS_0", acc("VEC4", weights, true))
    .setIndices(acc("SCALAR", new Uint32Array(g.indices)))
    .addTarget(target);

  // Second small primitive using matB
  const tiny = buildSphereGeometry(8, 6, 0.1, 1.2);
  const tCount = tiny.positions.length / 3;
  const tJoints = new Uint8Array(tCount * 4);
  const tWeights = new Uint8Array(tCount * 4);
  for (let i = 0; i < tCount; i++) tWeights[i * 4] = 255;
  const primB = doc
    .createPrimitive()
    .setMode(4)
    .setMaterial(matB)
    .setAttribute("POSITION", acc("VEC3", new Float32Array(tiny.positions)))
    .setAttribute("NORMAL", acc("VEC3", new Float32Array(tiny.normals)))
    .setAttribute("TEXCOORD_0", acc("VEC2", new Float32Array(tiny.uvs)))
    .setAttribute("JOINTS_0", acc("VEC4", tJoints))
    .setAttribute("WEIGHTS_0", acc("VEC4", tWeights, true))
    .setIndices(acc("SCALAR", new Uint16Array(tiny.indices)));

  const ibms = [
    new Matrix4().identity(),
    new Matrix4().makeTranslation(0, -1, 0),
  ].flatMap((m) => m.toArray());

  const skin = doc
    .createSkin("TestSkin")
    .addJoint(rootBone)
    .addJoint(headBone)
    .setSkeleton(rootBone)
    .setInverseBindMatrices(acc("MAT4", new Float32Array(ibms)));

  const mesh = doc
    .createMesh("RigMorphMesh")
    .setWeights([0])
    .addPrimitive(prim)
    .addPrimitive(primB);
  const meshNode = doc.createNode("RigMorphNode").setMesh(mesh).setSkin(skin);
  scene.addChild(meshNode);

  const anim = doc.createAnimation("BounceAndSmile");
  const times = acc("SCALAR", new Float32Array([0, 0.5, 1.0]));
  const rots = acc(
    "VEC4",
    new Float32Array([0, 0, 0, 1, 0, 0.38268, 0, 0.92388, 0, 0, 0, 1]),
  );
  const morphW = acc("SCALAR", new Float32Array([0, 1, 0]));
  const rotSamp = doc.createAnimationSampler().setInput(times).setOutput(rots);
  const morphSamp = doc.createAnimationSampler().setInput(times).setOutput(morphW);
  anim
    .addSampler(rotSamp)
    .addSampler(morphSamp)
    .addChannel(
      doc
        .createAnimationChannel()
        .setTargetNode(headBone)
        .setTargetPath("rotation")
        .setSampler(rotSamp),
    )
    .addChannel(
      doc
        .createAnimationChannel()
        .setTargetNode(meshNode)
        .setTargetPath("weights")
        .setSampler(morphSamp),
    );

  await io.write(dst, doc);
}

async function getFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", rejectPort);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolvePort(addr.port));
    });
  });
}

test("gameCopy • profil doğrulama ve kaynak koruma", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-gc-val-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  assert.equal(resolveGameProfile("mobile").targetFaces, 12000);
  assert.equal(resolveGameProfile("web").targetFaces, 28000);
  assert.equal(resolveGameProfile("hero").targetFaces, 55000);
  assert.throws(() => resolveGameProfile("invalid"));

  const src = join(dir, "bad.glb");
  await writeFile(src, Buffer.from("not-a-glb"));
  await assert.rejects(() => gameCopy(src, join(dir, "out.glb"), "web"));
  await assert.rejects(() => gameCopy("assets/Ev.glb", "assets/Ev.glb", "web"));
});

test("gameCopy • dev PNG color/normal/ORM dokuları 4:4:4 JPEG ile küçültülür ve profil boyutlarına iner", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-gc-tex-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "pbr-heavy.glb");
  await createPbrHeavyGlb(src);
  const origBytes = await readFile(src);

  const checks = [
    { profile: "mobile", colorMax: 1024, dataMax: 512 },
    { profile: "web", colorMax: 1536, dataMax: 1024 },
    { profile: "hero", colorMax: 2048, dataMax: 1024 },
  ];

  const results = {};
  for (const c of checks) {
    const dst = join(dir, `out-${c.profile}.glb`);
    const info = await gameCopy(src, dst, c.profile);
    results[c.profile] = info;

    assert.equal(info.profile, c.profile);
    assert.equal(info.beforeBytes, origBytes.byteLength);
    assert.ok(info.afterBytes < info.beforeBytes * 0.35, `${c.profile} ciddi küçülmeli`);
    assert.ok(info.ms >= 0);

    const outDoc = await io.readBinary(new Uint8Array(await readFile(dst)));
    const root = outDoc.getRoot();
    assert.equal(root.listExtensionsRequired().length, 0);
    assert.equal(root.listExtensionsUsed().length, 0);

    const mat = root.listMaterials()[0];
    const bc = mat.getBaseColorTexture();
    const nm = mat.getNormalTexture();
    const orm = mat.getMetallicRoughnessTexture();
    assert.ok(bc && nm && orm);

    for (const [label, tex, limit] of [
      ["baseColor", bc, c.colorMax],
      ["normal", nm, c.dataMax],
      ["orm", orm, c.dataMax],
    ]) {
      assert.equal(tex.getMimeType(), "image/jpeg", `${c.profile} ${label} JPEG olmalı`);
      const meta = await sharp(Buffer.from(tex.getImage())).metadata();
      assert.ok(
        Math.max(meta.width, meta.height) <= limit,
        `${c.profile} ${label} <= ${limit}px olmalı (${meta.width}x${meta.height})`,
      );
      if (meta.chromaSubsampling) {
        assert.equal(meta.chromaSubsampling, "4:4:4");
      }
    }
  }

  // Mobile output should be lighter than hero output
  assert.ok(results.mobile.afterBytes < results.hero.afterBytes);
  // Original file must remain byte-for-byte identical
  assert.deepEqual(await readFile(src), origBytes);
});

test("gameCopy • şeffaf dokuları kayıpsız PNG korur, küçük görselleri büyütmez", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-gc-alpha-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "alpha-tiny.glb");
  const dst = join(dir, "alpha-tiny-mobile.glb");
  await createAlphaAndTinyGlb(src);

  const info = await gameCopy(src, dst, "mobile");
  assert.ok(info.afterBytes <= info.beforeBytes);

  const doc = await io.readBinary(new Uint8Array(await readFile(dst)));
  const mat = doc.getRoot().listMaterials()[0];
  assert.equal(mat.getAlphaMode(), "BLEND");

  const alphaTex = mat.getBaseColorTexture();
  assert.equal(alphaTex.getMimeType(), "image/png");
  const alphaBuf = Buffer.from(alphaTex.getImage());
  const alphaMeta = await sharp(alphaBuf).metadata();
  assert.equal(alphaMeta.hasAlpha, true);
  assert.ok(Math.max(alphaMeta.width, alphaMeta.height) <= 1024);

  // Confirm actual transparent pixels survived
  const { data } = await sharp(alphaBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let sawTransparent = false;
  let sawSemi = false;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] === 0) sawTransparent = true;
    if (data[i] > 20 && data[i] < 235) sawSemi = true;
  }
  assert.ok(sawTransparent && sawSemi, "Şeffaflık kanalı korunmalı");

  // Confirm tiny 32x32 texture was NOT rescaled
  const tinyTex = mat.getEmissiveTexture();
  const tinyMeta = await sharp(Buffer.from(tinyTex.getImage())).metadata();
  assert.equal(tinyMeta.width, 32);
  assert.equal(tinyMeta.height, 32);
});

test("gameCopy • üçgen bütçeleri (12k/28k/55k) ve küçük mesh koruması", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-gc-poly-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "highpoly.glb");
  await createHighPolyMultiPrimGlb(src);

  const mobDst = join(dir, "mob.glb");
  const webDst = join(dir, "web.glb");
  const heroDst = join(dir, "hero.glb");

  const mob = await gameCopy(src, mobDst, "mobile");
  const web = await gameCopy(src, webDst, "web");
  const hero = await gameCopy(src, heroDst, "hero");

  assert.equal(mob.beforeFaces, 36120);
  assert.ok(mob.afterFaces < mob.beforeFaces && mob.afterFaces <= 14000, "mobile ~12k: " + mob.afterFaces);
  assert.ok(web.afterFaces < web.beforeFaces && web.afterFaces <= 30000, "web ~28k: " + web.afterFaces);
  assert.ok(web.afterFaces > mob.afterFaces, "web mobile'dan daha detaylı olmalı");
  assert.equal(hero.afterFaces, hero.beforeFaces, "55k altındaki mesh hero profilinde bozulmamalı");

  // Verify the small 120-triangle primitive was NOT degraded under mobile
  const mobDoc = await io.readBinary(new Uint8Array(await readFile(mobDst)));
  const smallPrim = mobDoc.getRoot().listMeshes()[0].listPrimitives()[1];
  assert.equal(smallPrim.getIndices().getCount() / 3, 120);

  assert.ok(mob.afterBytes <= mob.beforeBytes);
  assert.ok(web.afterBytes <= web.beforeBytes);
  assert.ok(hero.afterBytes <= hero.beforeBytes);
});

test("gameCopy • çok adalı 56k UV modelde simplifyWithAttributes ile küçültür, Permissive kullanmaz ve UV adalarını bozmaz", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-gc-uv-islands-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "many-islands-56k.glb");
  const dst = join(dir, "many-islands-mobile.glb");
  const { islandsX, islandsY } = await createManyIslandUvGlb(src);

  const origAttr = MeshoptSimplifier.simplifyWithAttributes;
  const origSimplify = MeshoptSimplifier.simplify;
  const attrFlagsSeen = [];
  const plainFlagsSeen = [];

  MeshoptSimplifier.simplifyWithAttributes = function (...args) {
    attrFlagsSeen.push(Array.isArray(args[9]) ? [...args[9]] : []);
    return origAttr.apply(this, args);
  };
  MeshoptSimplifier.simplify = function (...args) {
    plainFlagsSeen.push(Array.isArray(args[5]) ? [...args[5]] : []);
    return origSimplify.apply(this, args);
  };

  let info;
  try {
    info = await gameCopy(src, dst, "mobile");
  } finally {
    MeshoptSimplifier.simplifyWithAttributes = origAttr;
    MeshoptSimplifier.simplify = origSimplify;
  }

  assert.equal(info.beforeFaces, 56000);
  assert.ok(
    info.afterFaces < 20000,
    `56k çok adalı UV model 55k'da takılmamalı (afterFaces=${info.afterFaces})`,
  );
  assert.ok(info.afterBytes <= info.beforeBytes);
  assert.ok(attrFlagsSeen.length > 0, "UV mesh için simplifyWithAttributes kullanılmalı");
  for (const flags of [...attrFlagsSeen, ...plainFlagsSeen]) {
    assert.ok(!flags.includes("Permissive"), "UV mesh için Permissive asla kullanılmamalı");
  }

  // Verify zero cross-island UV smearing across every surviving triangle
  const outDoc = await io.readBinary(new Uint8Array(await readFile(dst)));
  const prim = outDoc.getRoot().listMeshes()[0].listPrimitives()[0];
  const uvAcc = prim.getAttribute("TEXCOORD_0");
  const idxAcc = prim.getIndices();
  assert.ok(uvAcc && idxAcc);

  const uvA = [0, 0];
  const uvB = [0, 0];
  const uvC = [0, 0];
  const cellOf = (uv) => `${Math.floor(uv[0] * islandsX)},${Math.floor(uv[1] * islandsY)}`;
  const idxCount = idxAcc.getCount();
  for (let i = 0; i < idxCount; i += 3) {
    uvAcc.getElement(idxAcc.getScalar(i), uvA);
    uvAcc.getElement(idxAcc.getScalar(i + 1), uvB);
    uvAcc.getElement(idxAcc.getScalar(i + 2), uvC);
    const ca = cellOf(uvA);
    assert.equal(cellOf(uvB), ca, "Üçgen UV adaları arasında sıçrama yapmamalı");
    assert.equal(cellOf(uvC), ca, "Üçgen UV adaları arasında sıçrama yapmamalı");
  }
});

test("gameCopy • simplifyWithAttributes desteklenmiyorsa eski LockBorder UV yedeğine düşer", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-gc-uv-fallback-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "highpoly-fallback.glb");
  const dst = join(dir, "highpoly-fallback-mobile.glb");
  await createHighPolyMultiPrimGlb(src);

  const origAttr = MeshoptSimplifier.simplifyWithAttributes;
  const origSimplify = MeshoptSimplifier.simplify;
  const plainCalls = [];

  MeshoptSimplifier.simplifyWithAttributes = undefined;
  MeshoptSimplifier.simplify = function (...args) {
    plainCalls.push({ err: args[4], flags: Array.isArray(args[5]) ? [...args[5]] : [] });
    return origSimplify.apply(this, args);
  };

  let info;
  try {
    info = await gameCopy(src, dst, "mobile");
  } finally {
    MeshoptSimplifier.simplifyWithAttributes = origAttr;
    MeshoptSimplifier.simplify = origSimplify;
  }

  assert.ok(isValidGlbFile(dst));
  assert.ok(info.afterBytes <= info.beforeBytes);
  assert.ok(info.afterFaces <= info.beforeFaces);
  assert.equal(plainCalls.length, 1, "Eski LockBorder yedeği tek aşamada çalışmalı");
  assert.deepEqual(plainCalls[0].flags, ["LockBorder"]);
  assert.ok(plainCalls[0].err <= 0.003);
});

test("gameCopy • rig, animasyon, morph target, çoklu UV ve materyalleri korur", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-gc-rig-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "rig-morph.glb");
  const dst = join(dir, "rig-morph-mobile.glb");
  await createRichRigMorphGlb(src);

  const info = await gameCopy(src, dst, "mobile");
  assert.ok(info.afterBytes <= info.beforeBytes);
  assert.ok(info.afterFaces < info.beforeFaces);

  const outDoc = await io.readBinary(new Uint8Array(await readFile(dst)));
  const root = outDoc.getRoot();

  assert.equal(root.listSkins().length, 1);
  assert.deepEqual(
    root.listSkins()[0].listJoints().map((j) => j.getName()),
    ["RootBone", "HeadBone"],
  );
  assert.ok(root.listSkins()[0].getInverseBindMatrices());

  assert.equal(root.listAnimations().length, 1);
  assert.equal(root.listAnimations()[0].getName(), "BounceAndSmile");
  const paths = root
    .listAnimations()[0]
    .listChannels()
    .map((c) => c.getTargetPath())
    .sort();
  assert.deepEqual(paths, ["rotation", "weights"]);

  assert.deepEqual(
    root.listMaterials().map((m) => m.getName()).sort(),
    ["AccentMat", "BodyMat"],
  );

  const prim0 = root.listMeshes()[0].listPrimitives()[0];
  assert.ok(prim0.getAttribute("TEXCOORD_0"));
  assert.ok(prim0.getAttribute("TEXCOORD_1"));
  assert.ok(prim0.getAttribute("JOINTS_0"));
  const wAttr = prim0.getAttribute("WEIGHTS_0");
  assert.ok(wAttr && wAttr.getNormalized() === true, "Normalized WEIGHTS_0 korunmalı");

  assert.equal(prim0.listTargets().length, 1);
  const morphAttr = prim0.listTargets()[0].getAttribute("POSITION");
  assert.equal(morphAttr.getCount(), prim0.getAttribute("POSITION").getCount());
});

test("gameCopy • yerleşik Ev.glb ve Atlas.glb üzerinde güvenli çalışır", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-gc-real-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const evDst = join(dir, "Ev-Web.glb");
  const evInfo = await gameCopy("assets/Ev.glb", evDst, "web");
  assert.ok(evInfo.afterBytes <= evInfo.beforeBytes);
  assert.ok(isValidGlbFile(evDst));

  const atlasDst = join(dir, "Atlas-Mobile.glb");
  const atlasInfo = await gameCopy("assets/Atlas.glb", atlasDst, "mobile");
  assert.ok(atlasInfo.afterBytes <= atlasInfo.beforeBytes);
  assert.ok(isValidGlbFile(atlasDst));

  const atlasDoc = await io.readBinary(new Uint8Array(await readFile(atlasDst)));
  const root = atlasDoc.getRoot();
  assert.ok(root.listSkins()[0].listJoints().length > 1);
  assert.deepEqual(
    root.listAnimations().map((a) => a.getName()),
    ["Idle", "Walk", "Run", "Wave", "Attack"],
  );
});

test("AI önbellek • deterministik anahtar, sürüm/motor ayrımı, atomik yazım ve iptal koruması", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const imgHashA = hashBufferSha256(Buffer.from("image-A"));
  const imgHashB = hashBufferSha256(Buffer.from("image-B"));

  // Non-deterministic GPU/hybrid without fixed seed -> null
  assert.equal(
    buildGenerationCacheKey({ imageHash: imgHashA, engine: "gpu", preset: "normal" }),
    null,
  );
  assert.equal(
    buildGenerationCacheKey({ imageHash: imgHashA, engine: "gpu", preset: "normal", seed: 0 }),
    null,
  );
  assert.equal(
    buildGenerationCacheKey({ imageHash: imgHashA, engine: "hybrid", preset: "normal", seed: "" }),
    null,
  );
  assert.equal(
    buildGenerationCacheKey({ imageHash: imgHashA, engine: "outline", preset: "normal", seed: 42 }),
    null,
  );

  // Deterministic GPU with fixed seed
  const baseGpu = {
    imageHash: imgHashA,
    engine: "gpu",
    effectiveEngine: "trellis-gpu",
    preset: "normal",
    cleaned: false,
    seed: 42,
    guidance: "default",
    use1024: false,
    useSched: false,
    prepMaxSize: 1024,
    engineArgs: ["res=512", "steps=8"],
    engineFingerprint: { exe: { size: 100, mtimeMs: 1000 } },
  };
  const k1 = buildGenerationCacheKey(baseGpu);
  assert.match(k1, /^[a-f0-9]{64}$/);
  assert.equal(k1, buildGenerationCacheKey({ ...baseGpu }));

  // Any generation setting or version/engine change produces a different key
  assert.notEqual(k1, buildGenerationCacheKey({ ...baseGpu, imageHash: imgHashB }));
  assert.notEqual(k1, buildGenerationCacheKey({ ...baseGpu, seed: 43 }));
  assert.notEqual(k1, buildGenerationCacheKey({ ...baseGpu, preset: "high" }));
  assert.notEqual(k1, buildGenerationCacheKey({ ...baseGpu, guidance: "sharp" }));
  assert.notEqual(k1, buildGenerationCacheKey({ ...baseGpu, cleaned: true }));
  assert.notEqual(k1, buildGenerationCacheKey({ ...baseGpu, engine: "hybrid", effectiveEngine: "trellis-hybrid", useSched: true }));
  assert.notEqual(k1, buildGenerationCacheKey({ ...baseGpu, version: "oemk-ai-cache-v2.0" }));
  assert.notEqual(k1, buildGenerationCacheKey({ ...baseGpu, engineFingerprint: { exe: { size: 101, mtimeMs: 1000 } } }));

  // Deterministic CPU TripoSR (no seed needed)
  const kCpu1 = buildGenerationCacheKey({
    imageHash: imgHashA,
    engine: "cpu",
    effectiveEngine: "triposr-cpu",
    preset: "normal",
    accelerate: false,
  });
  const kCpu2 = buildGenerationCacheKey({
    imageHash: imgHashA,
    engine: "cpu",
    effectiveEngine: "triposr-cpu",
    preset: "normal",
    accelerate: true,
  });
  assert.match(kCpu1, /^[a-f0-9]{64}$/);
  assert.notEqual(kCpu1, kCpu2);

  // Atomic write, cancel protection, and corrupt-file rejection
  const cacheDir = join(dir, "_cache");
  const cancelledWrite = writeCachedGlbAtomic(cacheDir, k1, "assets/Ev.glb", () => true);
  assert.equal(cancelledWrite, false);
  assert.equal(fs.existsSync(join(cacheDir, k1 + ".glb")), false);

  const badSrc = join(dir, "partial.glb");
  const evRaw = await readFile("assets/Ev.glb");
  await writeFile(badSrc, evRaw.subarray(0, 64)); // truncated GLB!
  assert.equal(isValidGlbBuffer(evRaw.subarray(0, 64)), false);
  assert.equal(writeCachedGlbAtomic(cacheDir, k1, badSrc, () => false), false);

  assert.equal(writeCachedGlbAtomic(cacheDir, k1, "assets/Ev.glb", () => false), true);
  const filesInCache = await readdir(cacheDir);
  assert.deepEqual(filesInCache, [k1 + ".glb"]);

  const hitDst = join(dir, "hit.glb");
  assert.equal(readCachedGlb(cacheDir, k1, hitDst, () => true), false);
  assert.equal(readCachedGlb(cacheDir, k1, hitDst, () => false), true);
  assert.deepEqual(await readFile(hitDst), evRaw);

  // Corrupt cached entry is rejected & purged
  await writeFile(join(cacheDir, k1 + ".glb"), Buffer.from("corrupted"));
  assert.equal(readCachedGlb(cacheDir, k1, join(dir, "hit2.glb"), () => false), false);
  assert.equal(fs.existsSync(join(cacheDir, k1 + ".glb")), false);
});

test("HTTP API • POST /api/gamecopy güvenli, benzersiz çıktı üretir ve /api/make cacheHit raporlar", async (t) => {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const createdAssets = [];

  const child = spawn(process.execPath, ["server.mjs"], {
    env: { ...process.env, OEMK_PORT: String(port) },
    stdio: "ignore",
    windowsHide: true,
  });

  t.after(async () => {
    try {
      child.kill("SIGKILL");
    } catch {}
    for (const f of createdAssets) {
      await rm(join("assets", f), { force: true }).catch(() => {});
    }
  });

  // Wait for server readiness
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/health`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.ok(ready, "Sunucu başlatılamadı");

  const html = await (await fetch(`${baseUrl}/`)).text();
  const tokenMatch = html.match(/<meta name="token" content="([a-f0-9]+)"/);
  assert.ok(tokenMatch, "Token alınamadı");
  const token = tokenMatch[1];

  const post = (path, body, withToken = true) =>
    fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(withToken ? { "x-oemk": token } : {}),
      },
      body: JSON.stringify(body),
    });

  // Security & validation checks
  assert.equal((await post("/api/gamecopy", { file: "Ev.glb", profile: "web" }, false)).status, 403);
  assert.equal((await post("/api/gamecopy", { file: "../package.json", profile: "web" })).status, 400);
  assert.equal((await post("/api/gamecopy", { file: "Ev.glb", profile: "bad" })).status, 400);

  // Two successive calls produce unique assets & valid stats
  const r1 = await post("/api/gamecopy", { file: "Ev.glb", profile: "mobile" });
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  createdAssets.push(j1.file);
  assert.equal(j1.profile, "mobile");
  assert.ok(j1.afterBytes <= j1.beforeBytes);
  assert.ok(j1.beforeFaces > 0 && j1.afterFaces > 0);
  assert.equal(typeof j1.ms, "number");
  assert.ok(fs.existsSync(join("assets", j1.file)));

  const r2 = await post("/api/gamecopy", { file: "Ev.glb", profile: "mobile" });
  assert.equal(r2.status, 200);
  const j2 = await r2.json();
  createdAssets.push(j2.file);
  assert.notEqual(j1.file, j2.file, "Her gamecopy benzersiz dosya adı üretmeli");

  // /api/make reports boolean cacheHit on completed job
  const mk = await post("/api/make", {
    source: "Ev.glb",
    name: "CacheCheck",
    kind: "object",
    budget: 24000,
  });
  assert.equal(mk.status, 200);

  let finalJob = null;
  for (let i = 0; i < 80; i++) {
    const st = await (await post("/api/state", {})).json();
    if (!st.job.busy) {
      finalJob = st.job;
      break;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.ok(finalJob && finalJob.file, "Üretim tamamlanmalı");
  createdAssets.push(finalJob.file);
  assert.equal(finalJob.cacheHit, false);
});
