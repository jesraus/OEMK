import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Document, NodeIO } from "@gltf-transform/core";
import { Vector3, Quaternion, Matrix4 } from "three";
import sharp from "sharp";
import { outline } from "./outline.mjs";
import { rig, extractSkeleton, detachProps } from "./motion.mjs";
import { prepareInputImage, enhanceGlbTextures } from "./preprocess.mjs";
import { glbToObjBuffer, glbToStlBuffer, generateLodFiles } from "./formats.mjs";

const io = new NodeIO();

function addTube(positions, indices, aArr, bArr, radius, rings = 10, segs = 10) {
  const a = new Vector3(...aArr);
  const b = new Vector3(...bArr);
  const dir = b.clone().sub(a);
  const len = dir.length();
  const dn = len > 1e-6 ? dir.clone().divideScalar(len) : new Vector3(0, 1, 0);
  const ref = Math.abs(dn.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const u = ref.clone().cross(dn).normalize();
  const v = dn.clone().cross(u).normalize();
  const base = positions.length / 3;
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const c = a.clone().lerp(b, t);
    const rad = r === 0 || r === rings ? radius * 0.45 : radius;
    for (let s = 0; s < segs; s++) {
      const ang = (s / segs) * Math.PI * 2;
      const p = c
        .clone()
        .addScaledVector(u, Math.cos(ang) * rad)
        .addScaledVector(v, Math.sin(ang) * rad);
      positions.push(p.x, p.y, p.z);
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const s2 = (s + 1) % segs;
      const i0 = base + r * segs + s;
      const i1 = base + r * segs + s2;
      const i2 = base + (r + 1) * segs + s;
      const i3 = base + (r + 1) * segs + s2;
      indices.push(i0, i1, i2, i1, i3, i2);
    }
  }
}

async function createSyntheticHumanoidGlb(dst, opts = {}) {
  const {
    leftArmAngleDeg = 42, // angle from straight down (-Y) outward (+X)
    rightArmAngleDeg = 42,
    leftLegSplay = 0.04,
    rightLegSplay = 0.04,
    heldRightProp = false,
    backProp = false,
    lying = false,
  } = opts;

  const positions = [];
  const indices = [];

  if (lying) {
    // Lying horizontally — unreliable non-upright pose
    addTube(positions, indices, [-0.9, 0.16, 0], [0.9, 0.16, 0], 0.14, 16, 12);
    addTube(positions, indices, [-0.3, 0.18, 0.1], [0.3, 0.18, 0.1], 0.11, 10, 10);
  } else {
    // Pelvis, torso, narrow neck, head (H ≈ 1.80, centered at x=0, z=0)
    addTube(positions, indices, [0, 0.78, 0], [0, 0.94, 0], 0.155, 8, 12);
    addTube(positions, indices, [0, 0.92, 0], [0, 1.37, 0], 0.185, 14, 14);
    addTube(positions, indices, [0, 1.37, 0], [0, 1.49, 0], 0.068, 6, 10);
    addTube(positions, indices, [0, 1.5, 0], [0, 1.79, 0], 0.145, 10, 12);

    // Legs
    const legSpecs = [
      [1, leftLegSplay],
      [-1, rightLegSplay],
    ];
    for (const [s, splay] of legSpecs) {
      const hip = [s * 0.14, 0.8, 0];
      const knee = [s * (0.15 + splay * 0.5), 0.45, 0.015];
      const ankle = [s * (0.16 + splay), 0.12, 0];
      const foot = [s * (0.16 + splay), 0.05, 0.17];
      addTube(positions, indices, hip, knee, 0.064, 10, 10);
      addTube(positions, indices, knee, ankle, 0.056, 10, 10);
      addTube(positions, indices, [ankle[0], 0.05, 0], foot, 0.048, 6, 8);
    }

    // Arms (configurable per-side bind angles)
    const armSpecs = [
      [1, (leftArmAngleDeg * Math.PI) / 180],
      [-1, (rightArmAngleDeg * Math.PI) / 180],
    ];
    let rightHandTip = null;
    for (const [s, ang] of armSpecs) {
      const sh = new Vector3(s * 0.22, 1.35, 0);
      const dir = new Vector3(s * Math.sin(ang), -Math.cos(ang), 0).normalize();
      const elbow = sh.clone().addScaledVector(dir, 0.29);
      const hand = elbow.clone().addScaledVector(dir, 0.29);
      addTube(positions, indices, sh.toArray(), elbow.toArray(), 0.052, 12, 10);
      addTube(positions, indices, elbow.toArray(), hand.toArray(), 0.046, 12, 10);
      if (s === -1) rightHandTip = hand.clone();
    }

    // Long held sword/staff extending far out on the Right (-X) side
    if (heldRightProp && rightHandTip) {
      const propEnd = rightHandTip.clone().add(new Vector3(-0.92, 0.08, 0.03));
      addTube(
        positions,
        indices,
        rightHandTip.toArray(),
        propEnd.toArray(),
        0.03,
        16,
        8,
      );
    }

    // Back-mounted backpack / shield protruding behind torso (-Z)
    if (backProp) {
      addTube(
        positions,
        indices,
        [0, 0.96, -0.44],
        [0, 1.38, -0.44],
        0.13,
        10,
        10,
      );
    }
  }

  const doc = new Document();
  const buf = doc.createBuffer("mesh");
  const scene = doc.createScene("Scene");
  doc.getRoot().setDefaultScene(scene);
  const posAcc = doc
    .createAccessor()
    .setType("VEC3")
    .setArray(new Float32Array(positions))
    .setBuffer(buf);
  const idxAcc = doc
    .createAccessor()
    .setType("SCALAR")
    .setArray(new Uint16Array(indices))
    .setBuffer(buf);
  const prim = doc
    .createPrimitive()
    .setMode(4)
    .setAttribute("POSITION", posAcc)
    .setIndices(idxAcc);
  const mesh = doc.createMesh("Humanoid").addPrimitive(prim);
  scene.addChild(doc.createNode("Humanoid").setMesh(mesh));
  await io.write(dst, doc);
}

async function createSyntheticSkinnedGlb(dst) {
  const doc = new Document();
  const buf = doc.createBuffer("custom");
  const scene = doc.createScene("CustomScene");
  doc.getRoot().setDefaultScene(scene);

  const rootBone = doc.createNode("RootBone").setTranslation([0, 0.9, 0]);
  const spineBone = doc.createNode("SpineBone").setTranslation([0, 0.45, 0]);
  const armBone = doc.createNode("ArmBone").setTranslation([0.3, 0, 0]);
  rootBone.addChild(spineBone);
  spineBone.addChild(armBone);
  scene.addChild(rootBone);

  const positions = [];
  const indices = [];
  addTube(positions, indices, [0, 0.9, 0], [0, 1.35, 0], 0.1, 6, 8);
  const vCount = positions.length / 3;
  const joints = new Uint8Array(vCount * 4);
  const weights = new Float32Array(vCount * 4);
  for (let i = 0; i < vCount; i++) weights[i * 4] = 1;

  const acc = (type, arr) =>
    doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);

  const ibms = [
    new Matrix4().makeTranslation(0, -0.9, 0),
    new Matrix4().makeTranslation(0, -1.35, 0),
    new Matrix4().makeTranslation(-0.3, -1.35, 0),
  ].flatMap((m) => m.toArray());

  const skin = doc
    .createSkin("CustomRig")
    .addJoint(rootBone)
    .addJoint(spineBone)
    .addJoint(armBone)
    .setSkeleton(rootBone)
    .setInverseBindMatrices(acc("MAT4", new Float32Array(ibms)));

  const prim = doc
    .createPrimitive()
    .setMode(4)
    .setAttribute("POSITION", acc("VEC3", new Float32Array(positions)))
    .setAttribute("JOINTS_0", acc("VEC4", joints))
    .setAttribute("WEIGHTS_0", acc("VEC4", weights))
    .setIndices(acc("SCALAR", new Uint16Array(indices)));
  const mesh = doc.createMesh("CustomMesh").addPrimitive(prim);
  scene.addChild(doc.createNode("CustomMesh").setMesh(mesh).setSkin(skin));

  const anim = doc.createAnimation("CustomGlide");
  const times = acc("SCALAR", new Float32Array([0, 0.5, 1.0]));
  const rots = acc(
    "VEC4",
    new Float32Array([0, 0, 0, 1, 0, 0.38268, 0, 0.92388, 0, 0, 0, 1]),
  );
  const samp = doc
    .createAnimationSampler()
    .setInput(times)
    .setOutput(rots)
    .setInterpolation("LINEAR");
  anim
    .addSampler(samp)
    .addChannel(
      doc
        .createAnimationChannel()
        .setTargetNode(armBone)
        .setTargetPath("rotation")
        .setSampler(samp),
    );

  await io.write(dst, doc);
}

test("Logo • delikler, kalınlık ve doku", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "shape.png"),
    dst = join(dir, "shape.glb");
  const svg =
    '<svg width="320" height="180" xmlns="http://www.w3.org/2000/svg"><path fill="#fa8230" fill-rule="evenodd" d="M10 10h110v160H10Z M35 32h60v48H35Z M35 100h60v48H35Z M150 50h100v60H150Z"/></svg>';
  await sharp(Buffer.from(svg)).png().toFile(src);
  const info = await outline(src, dst, { depth: 12 });
  assert.deepEqual(info, { parts: 2, holes: 2, depth: 12 });
  const root = (await io.read(dst)).getRoot();
  assert.equal(root.listTextures().length, 1);
  const [cap, rim] = root.listMeshes()[0].listPrimitives();
  assert.ok(rim.getIndices().getCount() > 0);
  const p = cap.getAttribute("POSITION");
  assert.ok(Math.abs(p.getMax([])[2] - p.getMin([])[2] - 0.12) < 1e-5);
});

test("Örnek arşivi • statik nesneler ve karakterler", async () => {
  for (const name of [
    "Ev",
    "OEMK",
    "Yazi",
    "Atlas",
    "Atlas-Pro",
    "Atlas-Mobile",
    "Atlas-SkinTokens",
  ]) {
    const doc = await io.readBinary(
      new Uint8Array(await readFile("assets/" + name + ".glb")),
    );
    const root = doc.getRoot();
    assert.ok(root.listMeshes().length);
    if (name.startsWith("Atlas")) {
      assert.ok(root.listSkins()[0].listJoints().length > 1);
      if (name !== "Atlas-SkinTokens")
        assert.deepEqual(
          root.listAnimations().map((x) => x.getName()),
          ["Idle", "Walk", "Run", "Wave", "Attack"],
        );
    } else {
      assert.equal(root.listSkins().length, 0);
      assert.equal(root.listAnimations().length, 0);
      if (name === "Yazi")
        assert.equal(root.listNodes()[0].getExtras().holes, 1);
    }
  }
});

test("Karakter • elde eşya ile merkez koruması, asimetri sınırı, el kilidi ve ayrı iskelet", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-prop-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "hero.glb");
  const dst = join(dir, "hero-rig.glb");
  const skelDst = join(dir, "hero-skel.glb");

  await createSyntheticHumanoidGlb(src, {
    leftArmAngleDeg: 45,
    rightArmAngleDeg: 45,
    heldRightProp: true,
  });

  const res = await rig(src, dst, { propLock: "right", skeletonDst: skelDst });
  assert.equal(res.applied, true);
  assert.equal(res.skipped, false);
  assert.equal(res.skeletonWritten, true);
  assert.ok(res.propLockedVertices > 0, "Elde eşya köşeleri kilitlenmeli");

  // Body centerline must NOT be pulled toward held sword (-X)
  assert.ok(
    Math.abs(res.metrics.cx) < 0.1,
    "Gövde merkezi elde tutulan eşya yüzünden kaymamalı, cx=" + res.metrics.cx,
  );
  // Arm lengths must stay bounded (asymmetry cap)
  const armRatio =
    Math.max(res.metrics.armLenLeft, res.metrics.armLenRight) /
    Math.min(res.metrics.armLenLeft, res.metrics.armLenRight);
  assert.ok(
    armRatio <= 1.22,
    "Kol uzunluk asimetrisi sınırlı olmalı, oran=" + armRatio,
  );

  // Verify rigid hand prop lock weights on far right-side prop vertices
  const rigDoc = await io.readBinary(new Uint8Array(await readFile(dst)));
  const rigRoot = rigDoc.getRoot();
  const skin = rigRoot.listSkins()[0];
  const joints = skin.listJoints();
  assert.equal(joints.length, 19);
  const rightHandIdx = joints.findIndex((j) => j.getName() === "RightHand");
  assert.ok(rightHandIdx >= 0);

  const prim = rigRoot.listMeshes()[0].listPrimitives()[0];
  const posAttr = prim.getAttribute("POSITION");
  const jAttr = prim.getAttribute("JOINTS_0");
  const wAttr = prim.getAttribute("WEIGHTS_0");
  let checkedPropVerts = 0;
  for (let i = 0; i < posAttr.getCount(); i++) {
    const [x] = posAttr.getElement(i, []);
    if (x < -0.8) {
      const j = jAttr.getElement(i, []);
      const w = wAttr.getElement(i, []);
      assert.equal(j[0], rightHandIdx);
      assert.ok(Math.abs(w[0] - 1) < 1e-5);
      checkedPropVerts++;
    }
  }
  assert.ok(checkedPropVerts > 20, "Kılıç/asa köşeleri test edilmeli");

  // Verify separate skeleton-only GLB has real hierarchical joints, 5 clips, and visible proxy mesh
  const skelDoc = await io.readBinary(new Uint8Array(await readFile(skelDst)));
  const skelRoot = skelDoc.getRoot();
  assert.equal(skelRoot.listSkins().length, 1);
  assert.equal(skelRoot.listSkins()[0].listJoints().length, 19);
  assert.deepEqual(
    skelRoot.listAnimations().map((a) => a.getName()),
    ["Idle", "Walk", "Run", "Jump", "Fall", "Crouch", "Wave", "Attack", "Hit", "Death"],
  );
  assert.ok(skelRoot.listMeshes().length >= 1);
  const proxyPrim = skelRoot.listMeshes()[0].listPrimitives()[0];
  assert.ok(proxyPrim.getAttribute("POSITION").getCount() > 100);
  assert.equal(skelRoot.listScenes()[0].getExtras().skeletonOnly, true);
});

test("Karakter • T-pose / asimetrik pozda bind-açı telafisi ile düzgün koşu", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-pose-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "asym.glb");
  const dst = join(dir, "asym-rig.glb");

  // Left arm in horizontal T-pose (90°), Right arm in A-pose (40°), asymmetric leg splay
  await createSyntheticHumanoidGlb(src, {
    leftArmAngleDeg: 90,
    rightArmAngleDeg: 40,
    leftLegSplay: 0.14,
    rightLegSplay: 0.01,
  });

  const res = await rig(src, dst);
  assert.equal(res.applied, true);
  assert.equal(res.skipped, false);

  const doc = await io.readBinary(new Uint8Array(await readFile(dst)));
  const root = doc.getRoot();
  const runAnim = root.listAnimations().find((a) => a.getName() === "Run");
  assert.ok(runAnim);

  const byName = Object.fromEntries(
    root.listSkins()[0].listJoints().map((n) => [n.getName(), n]),
  );

  function animatedDirAtFrame(parentName, childName, frameIdx) {
    const child = byName[childName];
    const uBind = new Vector3(...child.getTranslation()).normalize();
    const ch = runAnim
      .listChannels()
      .find(
        (c) =>
          c.getTargetNode() === byName[parentName] &&
          c.getTargetPath() === "rotation",
      );
    assert.ok(ch, "Kanal bulunamadı: " + parentName);
    const out = ch.getSampler().getOutput().getArray();
    const q = new Quaternion(
      out[frameIdx * 4],
      out[frameIdx * 4 + 1],
      out[frameIdx * 4 + 2],
      out[frameIdx * 4 + 3],
    );
    return uBind.applyQuaternion(q);
  }

  // At frame 0 (peak stride), BOTH T-pose Left arm and A-pose Right arm must hang downward & swing opposite in Z
  const lArm0 = animatedDirAtFrame("LeftUpperArm", "LeftForeArm", 0);
  const rArm0 = animatedDirAtFrame("RightUpperArm", "RightForeArm", 0);
  assert.ok(
    lArm0.y < -0.5,
    "T-pose sol kol koşuda yana sabit kalmamalı, y=" + lArm0.y,
  );
  assert.ok(rArm0.y < -0.5, "Sağ kol koşuda aşağı inmeli, y=" + rArm0.y);
  assert.ok(
    lArm0.z < -0.35 && rArm0.z > 0.35,
    "Kollar zıt yönde (sagittal) sallanmalı",
  );

  // Legs must swing cleanly in sagittal YZ plane with minimal X skew despite asymmetric bind splay
  const lLeg0 = animatedDirAtFrame("LeftUpLeg", "LeftLeg", 0);
  const rLeg0 = animatedDirAtFrame("RightUpLeg", "RightLeg", 0);
  assert.ok(
    Math.abs(lLeg0.x) < 0.15 && Math.abs(rLeg0.x) < 0.15,
    "Bacak koşusu yana kayık olmamalı: Lx=" + lLeg0.x + " Rx=" + rLeg0.x,
  );
  assert.ok(
    lLeg0.z > 0.35 && rLeg0.z < -0.35,
    "Bacaklar öne/arkaya simetrik açılmalı",
  );
});

test("Karakter • güvenilir olmayan pozda otomatik koşu atlanır ve orijinal korunur", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-unsafe-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "lying.glb");
  const dst = join(dir, "lying-out.glb");

  await createSyntheticHumanoidGlb(src, { lying: true });
  const res = await rig(src, dst);
  assert.equal(res.skipped, true);
  assert.equal(res.applied, false);
  assert.ok(
    res.warning.includes("güvenilir") && res.warning.includes("orijinal"),
    "Türkçe uyarı dönmeli: " + res.warning,
  );

  const outDoc = await io.readBinary(new Uint8Array(await readFile(dst)));
  assert.equal(outDoc.getRoot().listSkins().length, 0);
  assert.equal(outDoc.getRoot().listAnimations().length, 0);
});

test("Karakter • mevcut iskeletli GLB’de orijinal rig ve animasyonları koruyarak iskelet çıkarma", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-existing-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // 1. Existing asset (Atlas.glb)
  const atlasSkel = join(dir, "atlas-skel.glb");
  const r1 = await extractSkeleton("assets/Atlas.glb", atlasSkel);
  assert.equal(r1.preservedExisting, true);
  assert.deepEqual(r1.clipNames, ["Idle", "Walk", "Run", "Wave", "Attack"]);
  const atlasDoc = await io.readBinary(new Uint8Array(await readFile(atlasSkel)));
  assert.equal(atlasDoc.getRoot().listSkins()[0].listJoints().length, r1.jointCount);
  assert.ok(atlasDoc.getRoot().listMeshes().length >= 1);

  // 2. Custom synthetic skinned GLB with custom joint names & animation clip
  const customSrc = join(dir, "custom.glb");
  const customSkel = join(dir, "custom-skel.glb");
  await createSyntheticSkinnedGlb(customSrc);
  const r2 = await extractSkeleton(customSrc, customSkel);
  assert.equal(r2.preservedExisting, true);
  assert.deepEqual(r2.clipNames, ["CustomGlide"]);
  const customDoc = await io.readBinary(
    new Uint8Array(await readFile(customSkel)),
  );
  assert.deepEqual(
    customDoc
      .getRoot()
      .listSkins()[0]
      .listJoints()
      .map((j) => j.getName()),
    ["RootBone", "SpineBone", "ArmBone"],
  );
  assert.deepEqual(
    customDoc
      .getRoot()
      .listAnimations()
      .map((a) => a.getName()),
    ["CustomGlide"],
  );
  assert.ok(
    customDoc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute("POSITION").getCount() >
      0,
  );
});

test("Karakter • eldeki kılıç ve sırttaki çanta ayrılır (temiz rig + ayrı -Props.glb)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-detach-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "armed.glb");
  const dst = join(dir, "armed-clean-rig.glb");
  const propsDst = join(dir, "armed-Props.glb");

  await createSyntheticHumanoidGlb(src, {
    leftArmAngleDeg: 45,
    rightArmAngleDeg: 45,
    heldRightProp: true,
    backProp: true,
  });

  const res = await rig(src, dst, { propMode: "detach", propsDst });
  assert.equal(res.applied, true);
  assert.equal(res.skipped, false);
  assert.equal(res.propsWritten, true);
  assert.ok(res.propTriangles > 50, "Eşya üçgenleri ayrılmalı: " + res.propTriangles);

  const bodyDoc = await io.readBinary(new Uint8Array(await readFile(dst)));
  const bodyPos = bodyDoc
    .getRoot()
    .listMeshes()[0]
    .listPrimitives()[0]
    .getAttribute("POSITION");
  let minX = Infinity,
    minZ = Infinity;
  for (let i = 0; i < bodyPos.getCount(); i++) {
    const [x, , z] = bodyPos.getElement(i, []);
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
  }
  assert.ok(minX > -0.9, "Kılıç gövdeden çıkarılmış olmalı, minX=" + minX);
  assert.ok(minZ > -0.42, "Sırt çantası gövdeden çıkarılmış olmalı, minZ=" + minZ);

  const propDoc = await io.readBinary(new Uint8Array(await readFile(propsDst)));
  const propNodes = propDoc.getRoot().listNodes().filter((n) => n.getMesh());
  assert.ok(propNodes.length >= 2, "Kılıç ve sırt çantası ayrı düğüm olarak ayrılmalı: " + propNodes.map((n) => n.getName()).join(","));
  const propNames = propNodes.map((n) => n.getName());
  assert.ok(propNames.some((n) => n.startsWith("BackProp")), "BackProp bulunmalı: " + propNames);
  assert.ok(propNames.some((n) => n.startsWith("HandProp")), "HandProp bulunmalı: " + propNames);
  assert.equal(propDoc.getRoot().listScenes()[0].getExtras().detachedProps, true);
});

test("Karakter • eklem ince ayarı (jointAdjust) omuz/kalça/diz konumlarını uygular", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-adj-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "base.glb");
  const d0 = join(dir, "r0.glb");
  const d1 = join(dir, "r1.glb");
  await createSyntheticHumanoidGlb(src);
  await rig(src, d0);
  await rig(src, d1, { jointAdjust: { shoulder: 10, hip: 8, knee: -8 } });
  const j0 = (await io.readBinary(new Uint8Array(await readFile(d0)))).getRoot().listSkins()[0].listJoints();
  const j1 = (await io.readBinary(new Uint8Array(await readFile(d1)))).getRoot().listSkins()[0].listJoints();
  const hips0 = j0.find((n) => n.getName() === "Hips").getTranslation()[1];
  const hips1 = j1.find((n) => n.getName() === "Hips").getTranslation()[1];
  assert.ok(hips1 > hips0 + 0.01, "Kalça yüksekliği artmalı");
});

test("Karakter • orijinal modelde sadece eşya ayırma (detachProps)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-detach-orig-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "pack.glb");
  const bodyDst = join(dir, "pack-body.glb");
  const propsDst = join(dir, "pack-props.glb");

  await createSyntheticHumanoidGlb(src, { backProp: true });
  const res = await detachProps(src, bodyDst, propsDst);
  assert.equal(res.propsWritten, true);
  assert.ok(res.propTriangles > 30);
});

test("Görsel ön-işleme • şeffaf boş kenarları kırpar ve kare ortalar", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-prep-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "sparse.png");
  const dst = join(dir, "prepped.png");
  const svg =
    '<svg width="600" height="600" xmlns="http://www.w3.org/2000/svg"><rect x="260" y="200" width="80" height="200" fill="#ff7a33"/></svg>';
  await sharp(Buffer.from(svg)).png().toFile(src);
  const info = await prepareInputImage(src, dst, { maxSize: 512 });
  assert.equal(info.preMatted, true);
  assert.equal(info.width, info.height);
  assert.ok(info.width >= 256 && info.width <= 512);
});

test("PBR doku keskinleştirme • baseColor keskinleşir ve otomatik normal haritası eklenir", async () => {
  const doc = await io.readBinary(new Uint8Array(await readFile("assets/Ev.glb")));
  assert.equal(doc.getRoot().listMaterials()[0].getNormalTexture(), null);
  const res = await enhanceGlbTextures(doc);
  assert.equal(res.enhancedCount, 1);
  assert.equal(res.normalsAdded, 1);
  const nTex = doc.getRoot().listMaterials()[0].getNormalTexture();
  assert.ok(nTex && nTex.getImage().byteLength > 1000);
});

test("Karakter • Mixamo / Unity Humanoid kemik adları (mixamorig:)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-mixamo-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "base.glb");
  const dst = join(dir, "mixamo.glb");
  await createSyntheticHumanoidGlb(src);
  const res = await rig(src, dst, { mixamo: true });
  assert.equal(res.applied, true);
  const doc = await io.readBinary(new Uint8Array(await readFile(dst)));
  const names = doc.getRoot().listSkins()[0].listJoints().map((j) => j.getName());
  assert.ok(names.includes("mixamorig:Hips"), "mixamorig:Hips bulunmalı");
  assert.ok(names.includes("mixamorig:RightHand"), "mixamorig:RightHand bulunmalı");
  assert.ok(names.includes("mixamorig:Spine2"), "mixamorig:Spine2 bulunmalı");
});

test("Çoklu dışa aktarım • GLB -> OBJ ve Binary STL dönüşümü", async () => {
  const objBuf = await glbToObjBuffer("assets/OEMK.glb", "OEMK");
  const objText = objBuf.toString("utf8");
  assert.ok(objText.includes("\nv "), "OBJ köşe noktaları içermeli");
  assert.ok(objText.includes("\nf "), "OBJ yüzeyleri içermeli");

  const stlBuf = await glbToStlBuffer("assets/OEMK.glb", "OEMK");
  const triCount = stlBuf.readUInt32LE(80);
  assert.ok(triCount > 100, "STL üçgen sayısı > 100 olmalı: " + triCount);
  assert.equal(stlBuf.length, 84 + triCount * 50);
});

test("Otomatik LOD paketi • LOD1 ve LOD2 üçgen bütçeleri üretilir", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oemk-lods-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const lods = await generateLodFiles("assets/Ev.glb", dir, "EvTest");
  assert.equal(lods.length, 2);
  assert.ok(lods[0].faces > lods[1].faces, "LOD1 üçgen sayısı LOD2'den büyük olmalı");
  assert.ok(lods[1].faces <= 12000, "LOD2 hafif olmalı: " + lods[1].faces);
});

test("PBR Stüdyosu • özel keskinlik, canlılık, roughness/metalness ve normal yeniden yazımı", async () => {
  const doc = await io.readBinary(new Uint8Array(await readFile("assets/Ev.glb")));
  const res = await enhanceGlbTextures(doc, {
    sharpen: 1.5,
    normalStrength: 2.2,
    normalScale: 0.85,
    saturation: 1.2,
    contrast: 1.1,
    roughness: 0.42,
    metalness: 0.25,
    forceRebuildNormal: true,
  });
  assert.equal(res.enhancedCount, 1);
  assert.equal(res.normalsAdded, 1);
  const mat = doc.getRoot().listMaterials()[0];
  assert.ok(Math.abs(mat.getRoughnessFactor() - 0.42) < 0.01);
  assert.ok(Math.abs(mat.getMetallicFactor() - 0.25) < 0.01);
  assert.ok(Math.abs(mat.getNormalScale() - 0.85) < 0.01);
});
