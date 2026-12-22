import { Document, NodeIO } from "@gltf-transform/core";
import { weld, prune } from "@gltf-transform/functions";
import {
  Shape,
  Path,
  Vector2,
  ShapeUtils,
  ExtrudeGeometry,
  Color,
} from "three";
import { contours } from "d3-contour";
import simplify from "simplify-js";
import sharp from "sharp";

// Trace the alpha channel or the distance from a plain background. A single
// polygon may own several counters (e.g. B, 8), and detached marks are islands.
export async function outline(
  file,
  output,
  { depth = 10, mask = "auto", edge = "#087465" } = {},
) {
  const input = sharp(file, { limitInputPixels: 32000000 });
  const meta = await input.metadata();
  if (!["png", "jpeg", "webp"].includes(meta.format))
    throw Error("Bir PNG, JPG veya WebP seç.");
  const {
    data,
    info: { width: w, height: h },
  } = await input
    .rotate()
    .resize(1536, 1536, { fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixels = w * h;
  const corners = [0, w - 1, (h - 1) * w, pixels - 1];
  const bg = [0, 1, 2].map(
    (c) => corners.map((i) => data[i * 4 + c]).sort((a, b) => a - b)[1],
  );
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 60) clear++;
  const alpha = mask === "alpha" || (mask === "auto" && clear > pixels * 0.003);
  const density = new Float32Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const j = i * 4;
    let coverage = alpha
      ? 1
      : Math.min(
          1,
          Math.hypot(
            data[j] - bg[0],
            data[j + 1] - bg[1],
            data[j + 2] - bg[2],
          ) / 120,
        );
    if (mask === "dark" || mask === "light") {
      const light =
        (data[j] * 0.299 + data[j + 1] * 0.587 + data[j + 2] * 0.114) / 255;
      coverage = mask === "light" ? light : 1 - light;
    }
    density[i] = coverage * (data[j + 3] / 255);
  }
  const groups = contours().size([w, h]).contour(density, 0.5).coordinates;
  if (groups.length > 3000)
    throw Error(
      "Çok fazla küçük parça var. Şeffaf PNG veya daha sade bir görsel seç.",
    );
  const shapes = [];
  let holes = 0,
    vertices = 0,
    minX = w,
    minY = h,
    maxX = 0,
    maxY = 0;
  for (const rings of groups) {
    let shape;
    for (let k = 0; k < rings.length; k++) {
      const line = simplify(
        rings[k].map(([x, y]) => new Vector2(x, h - y)),
        0.66,
        true,
      );
      line.pop();
      if (line.length < 3 || Math.abs(ShapeUtils.area(line)) < 5) {
        if (!k) break;
        continue;
      }
      if (!k) {
        shape = new Shape(line);
        shapes.push(shape);
        for (const p of line) {
          minX = Math.min(minX, p.x);
          maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y);
          maxY = Math.max(maxY, p.y);
        }
      } else {
        shape.holes.push(new Path(line));
        holes++;
      }
      vertices += line.length;
    }
  }
  if (vertices > 22000 || shapes.length > 500)
    throw Error(
      "Kontur çok karmaşık. Daha sade bir şekil veya şeffaf fon seç.",
    );
  if (!shapes.length)
    throw Error(
      "Dış hat bulunamadı. Fon ayarını değiştir veya şeffaf PNG seç.",
    );
  const size = Math.max(maxX - minX, maxY - minY),
    amount = Math.min(40, Math.max(1, Number(depth) || 10)) * 0.01 * size;
  const geom = new ExtrudeGeometry(shapes, {
    bevelEnabled: false,
    steps: 1,
    depth: amount,
  });
  const pos = geom.getAttribute("position"),
    normal = geom.getAttribute("normal");
  const doc = new Document(),
    buffer = doc.createBuffer(),
    mesh = doc.createMesh("OEMK");
  const tex = doc
    .createTexture("Ön yüz")
    .setImage(
      await sharp(data, { raw: { width: w, height: h, channels: 4 } })
        .removeAlpha()
        .png()
        .toBuffer(),
    )
    .setMimeType("image/png");
  const mats = [
    doc
      .createMaterial("Baskı")
      .setBaseColorTexture(tex)
      .setRoughnessFactor(0.65),
    doc
      .createMaterial("Kenar")
      .setBaseColorFactor([
        ...new Color(/^#[0-9a-f]{6}$/i.test(edge) ? edge : "#087465").toArray(),
        1,
      ])
      .setRoughnessFactor(0.52),
  ];
  for (let mat = 0; mat < 2; mat++) {
    const xyz = [],
      n = [],
      uv = [];
    for (const group of geom.groups)
      if (group.materialIndex === mat) {
        for (let i = group.start; i < group.start + group.count; i++) {
          const x = pos.getX(i),
            y = pos.getY(i);
          xyz.push(
            (x - (minX + maxX) / 2) / size,
            (y - minY) / size,
            (pos.getZ(i) - amount / 2) / size,
          );
          n.push(normal.getX(i), normal.getY(i), normal.getZ(i));
          if (!mat) uv.push(x / w, 1 - y / h);
        }
      }
    const attr = (type, v) =>
      doc
        .createAccessor()
        .setType(type)
        .setArray(Float32Array.from(v))
        .setBuffer(buffer);
    const p = doc
      .createPrimitive()
      .setMaterial(mats[mat])
      .setAttribute("POSITION", attr("VEC3", xyz))
      .setAttribute("NORMAL", attr("VEC3", n));
    if (!mat) p.setAttribute("TEXCOORD_0", attr("VEC2", uv));
    mesh.addPrimitive(p);
  }
  const info = {
    parts: shapes.length,
    holes,
    depth: Math.round((amount / size) * 100),
  };
  doc
    .createScene()
    .addChild(doc.createNode("OEMK").setMesh(mesh).setExtras(info));
  await doc.transform(weld(), prune());
  await new NodeIO().write(output, doc);
  return info;
}
