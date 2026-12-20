import { NodeIO } from "@gltf-transform/core";
import {
  simplify,
  weld,
  dedup,
  prune,
  transformPrimitive,
} from "@gltf-transform/functions";
import { MeshoptSimplifier } from "meshoptimizer";
import { Vector3, Quaternion, Euler, Matrix4 } from "three";
import { readFile } from "node:fs/promises";
export const io = new NodeIO().setLogger({
  warn() {},
  debug() {},
  info() {},
  error: console.error,
});
export async function optimize(src, dst, budget) {
  const doc = await io.readBinary(new Uint8Array(await readFile(src)));
  const root = doc.getRoot();
  if (root.listSkins().length || root.listAnimations().length)
    throw Error("İskelet kurmak için hareketsiz, kemiksiz bir model seç.");
  const meshNodes = root.listNodes().filter((n) => n.getMesh());
  if (meshNodes.length !== 1)
    throw Error("Tek parça bir model gerekli. Blender’da objeleri birleştir.");
  const n = meshNodes[0],
    mesh = n.getMesh(),
    ps = mesh.listPrimitives();
  if (ps.some((p) => p.getMode() !== 4))
    throw Error("Model üçgen yüzeylerden oluşmalı.");
  const world = n.getWorldMatrix();
  for (const p of ps) transformPrimitive(p, world);
  const scene = root.listScenes()[0];
  n.getParentNode()?.removeChild(n);
  scene.addChild(n);
  n.setMatrix(new Matrix4().toArray());
  const count = ps.reduce(
    (v, p) =>
      v +
      (p.getIndices()?.getCount() ?? p.getAttribute("POSITION").getCount()) / 3,
    0,
  );
  if (budget && count > budget) {
    await MeshoptSimplifier.ready;
    await doc.transform(
      weld(),
      simplify({
        simplifier: MeshoptSimplifier,
        ratio: budget / count,
        error: 0.004,
        lockBorder: false,
      }),
      dedup(),
      prune(),
    );
  }
  await io.write(dst, doc);
}
const V = (...a) => new Vector3(...a);
export async function rig(src, dst) {
  const d = await io.read(src),
    r = d.getRoot(),
    buf = r.listBuffers()[0],
    scene = r.listScenes()[0],
    node = r.listNodes().find((n) => n.getMesh());
  const ps = node.getMesh().listPrimitives();
  const low = V(Infinity, Infinity, Infinity),
    hi = V(-Infinity, -Infinity, -Infinity);
  for (const p of ps) {
    const a = p.getAttribute("POSITION");
    low.min(V(...a.getMin([])));
    hi.max(V(...a.getMax([])));
  }
  const H = hi.y - low.y,
    cx = (low.x + hi.x) / 2,
    cz = (low.z + hi.z) / 2,
    w = (hi.x - low.x) / H / 2;
  if (!(H > 0 && w > 0.11 && w < 1.2))
    throw Error("Önden, ayakta, kolları gövdeden açık bir karakter kullan.");
  const points = [];
  for (const p of ps) {
    const a = p.getAttribute("POSITION");
    for (let i = 0; i < a.getCount(); i++) {
      let [x, y, z] = a.getElement(i, []);
      points.push(V((x - cx) / H, (y - low.y) / H, (z - cz) / H));
    }
  }
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const median = (a, def) =>
    a.length ? a.sort((a, b) => a - b)[Math.floor(a.length / 2)] : def;
  function slice(y, fn = () => true) {
    return points.filter(
      (v) => Math.abs(v.y - y) < 0.023 && fn(Math.abs(v.x), v.z),
    );
  }
  const ankle = clamp(
    median(
      slice(0.14).map((p) => Math.abs(p.x)),
      0.103,
    ),
    0.054,
    0.205,
  );
  const hip = ankle * 0.68;
  let ymax = median(
    points.filter((v) => Math.abs(v.x) > w * 0.9).map((v) => v.y),
    0.39,
  );
  const hand = clamp(ymax, 0.27, 0.74),
    sh = clamp(0.7 + (hand - 0.4) * 0.37, 0.65, 0.81);
  const sx = clamp(w * 0.39, 0.105, 0.196),
    ex = (sx + w * 0.9) * 0.5,
    ey = (hand + sh) * 0.5;
  const legZ = median(
      slice(0.2).map((p) => p.z),
      0,
    ),
    torso = median(
      slice(0.56, (x) => x < sx * 0.65).map((p) => p.z),
      0,
    );
  const skin = d.createSkin("OEMK").setInverseBindMatrices(null),
    bones = [],
    by = {};
  function add(name, parent, x, y, z) {
    const v = V(x, y, z),
      pos = V(x * H + cx, y * H + low.y, z * H + cz);
    const b = d.createNode(name),
      par = by[parent];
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
  add("Hips", null, 0, 0.46, torso);
  add("Spine", "Hips", 0, 0.525, torso);
  add("Chest", "Spine", 0, sh - 0.07, torso);
  add("Neck", "Chest", 0, sh + 0.042, torso);
  add("Head", "Neck", 0, sh + 0.08, torso);
  for (const s of [1, -1]) {
    const k = s > 0 ? "Left" : "Right";
    add(k + "UpperArm", "Chest", s * sx, sh, torso);
    add(k + "ForeArm", k + "UpperArm", s * ex, ey, torso);
    add(
      k + "Hand",
      k + "ForeArm",
      s * w * 0.827,
      hand + (sh - hand) * 0.14,
      torso,
    );
    add(k + "UpLeg", "Hips", s * hip, 0.45, legZ);
    add(k + "Leg", k + "UpLeg", s * (ankle * 0.83), 0.268, legZ + 0.009);
    add(k + "Foot", k + "Leg", s * ankle, 0.096, legZ);
    add(k + "ToeBase", k + "Foot", s * ankle, 0.047, legZ + 0.068);
  }
  function acc(type, arr) {
    return d.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  }
  const mats = bones.flatMap((o) =>
    new Matrix4().makeTranslation(-o.pos.x, -o.pos.y, -o.pos.z).toArray(),
  );
  skin
    .setSkeleton(by.Hips.b)
    .setInverseBindMatrices(acc("MAT4", new Float32Array(mats)));
  node.setSkin(skin);
  const segs = [];
  function segment(a, b, rad) {
    let u = by[a].v,
      v = typeof b === "string" ? by[b].v : b;
    segs.push({ a: u, ab: v.clone().sub(u), i: by[a].i, name: a, rad });
  }
  segment("Hips", "Spine", 0.079);
  segment("Spine", "Chest", 0.086);
  segment("Chest", "Neck", 0.11);
  segment("Neck", "Head", 0.042);
  segment("Head", V(0, 1, torso), 0.133);
  for (const s of [1, -1]) {
    const k = s > 0 ? "Left" : "Right";
    segment(k + "UpperArm", k + "ForeArm", 0.062);
    segment(k + "ForeArm", k + "Hand", 0.058);
    segment(k + "Hand", V(s * w, hand - 0.04, torso), 0.061);
    segment(k + "UpLeg", k + "Leg", 0.065);
    segment(k + "Leg", k + "Foot", 0.063);
    segment(k + "Foot", k + "ToeBase", 0.078);
    segment(k + "ToeBase", V(s * ankle, 0.035, legZ + 0.16), 0.05);
  }
  let idx = 0;
  for (const p of ps) {
    const len = p.getAttribute("POSITION").getCount(),
      joints = new Uint8Array(len * 4),
      weights = new Float32Array(len * 4);
    for (let i = 0; i < len; i++) {
      const pt = points[idx++],
        ax = Math.abs(pt.x),
        y = pt.y;
      const list = [];
      for (const { a, ab, i: j, name, rad } of segs) {
        if (
          (name.startsWith("Left") && pt.x < 0) ||
          (name.startsWith("Right") && pt.x >= 0)
        )
          continue;
        const arm = /Arm|Hand/.test(name),
          leg = /Leg|Foot|Toe/.test(name);
        if (arm && (ax < sx * 0.52 || y > sh + 0.12 || y < hand - 0.145))
          continue;
        if (leg && y > 0.526) continue;
        if (!arm && !leg && y < 0.31) continue;
        const diff = pt.clone().sub(a);
        const t = clamp(diff.dot(ab) / ab.lengthSq(), 0, 1);
        diff.addScaledVector(ab, -t);
        let cost = diff.lengthSq() / (0.76 + rad * 3);
        if (name === "Head" && y > sh + 0.065) cost *= 0.23;
        if (arm) {
          const border = sx * 0.81 + clamp((sh - y) * 0.38, 0, 0.066);
          cost = cost * 0.73 + clamp((border - ax) * 0.35, -0.007, 0.035);
        }
        if (leg && y < 0.425) cost *= 0.61;
        list.push([cost, j]);
      }
      list.sort((a, b) => a[0] - b[0]);
      let sum = 0;
      const smooth = y > 0.5 && ax > 0.075 ? 0.00185 : 0.0008;
      for (let j = 0; j < Math.min(4, list.length); j++) {
        joints[i * 4 + j] = list[j][1];
        sum += weights[i * 4 + j] = Math.exp(
          (list[0][0] - list[j][0]) / smooth,
        );
      }
      for (let j = 0; j < 4; j++) {
        weights[i * 4 + j] /= sum;
        if (!weights[i * 4 + j]) joints[i * 4 + j] = 0;
      }
    }
    p.setAttribute("JOINTS_0", acc("VEC4", joints)).setAttribute(
      "WEIGHTS_0",
      acc("VEC4", weights),
    );
  }
  for (const [name, duration] of [
    ["Idle", 3],
    ["Walk", 1.08],
    ["Run", 0.72],
    ["Wave", 2.4],
    ["Attack", 1.1],
  ]) {
    const anim = d.createAnimation(name),
      N = 48,
      times = acc(
        "SCALAR",
        Float32Array.from({ length: N + 1 }, (_, i) => (i * duration) / N),
      );
    const channel = (joint, path, out) => {
      const samp = d
        .createAnimationSampler()
        .setInput(times)
        .setOutput(
          acc(path === "rotation" ? "VEC4" : "VEC3", new Float32Array(out)),
        )
        .setInterpolation("LINEAR");
      anim
        .addSampler(samp)
        .addChannel(
          d
            .createAnimationChannel()
            .setTargetNode(by[joint].b)
            .setTargetPath(path)
            .setSampler(samp),
        );
    };
    const run = name === "Run",
      moving = run || name === "Walk",
      data = {},
      trans = [];
    function rot(b, x = 0, y = 0, z = 0) {
      (data[b] ??= []).push(
        ...new Quaternion().setFromEuler(new Euler(x, y, z, "YXZ")).toArray(),
      );
    }
    for (let i = 0; i <= N; i++) {
      const f = i / N,
        t = f * 2 * Math.PI,
        c = Math.cos(t),
        sn = Math.sin(t),
        attack = name === "Attack" ? Math.sin(Math.PI * f) ** 4 : 0,
        wave =
          name === "Wave" ? Math.min(1, Math.sin(Math.PI * f) * 2) ** 2 : 0;
      let pos = by.Hips.pos.clone();
      pos.y +=
        H * (moving ? (run ? 0.045 : 0.017) * sn * sn - 0.008 : 0.004 * sn);
      pos.x += H * (moving ? 0.013 * sn : 0);
      trans.push(...pos.toArray());
      rot(
        "Hips",
        run ? 0.11 : 0,
        moving ? 0.095 * c : 0,
        moving ? 0.035 * sn : 0,
      );
      rot("Spine", attack * 0.18, attack * -0.36, 0);
      rot("Chest", 0.018 * sn, moving ? -0.21 * c : 0.036 * sn, -wave * 0.075);
      rot(
        "Head",
        -0.022 * sn - (run ? 0.09 : 0),
        moving ? 0.085 * c : 0.09 * sn,
        wave * 0.08,
      );
      for (const s of [1, -1]) {
        const k = s > 0 ? "Left" : "Right",
          ph = c * s,
          lift = Math.max(0, -sn * s);
        const a = s < 0 ? attack : 0,
          v = s > 0 ? wave : 0;
        rot(
          k + "UpLeg",
          moving
            ? -(run ? 0.69 : 0.42) * ph - (run ? 0.46 : 0.23) * lift
            : -0.04 * attack,
          0,
          0,
        );
        rot(
          k + "Leg",
          moving ? (run ? 1.12 : 0.55) * lift + 0.045 : attack * 0.2,
        );
        rot(k + "Foot", moving ? -0.45 * lift + 0.19 * ph : 0);
        rot(
          k + "UpperArm",
          (moving ? (run ? 0.79 : 0.45) * ph : 0.028 * sn) - 1.45 * a,
          0,
          s * (-0.19 + v * 1.08 + a * 0.27),
        );
        rot(
          k + "ForeArm",
          -(run ? 0.96 : 0.16) - 0.08 * sn - 0.45 * a,
          0,
          s * v * (1.47 + 0.31 * Math.sin(t * 3)),
        );
        rot(k + "Hand", 0, 0.09 * sn, s * v * 0.27 * Math.sin(t * 3));
      }
    }
    channel("Hips", "translation", trans);
    for (const [k, arr] of Object.entries(data)) channel(k, "rotation", arr);
  }
  await io.write(dst, d);
}
