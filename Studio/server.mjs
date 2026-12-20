import fs from "node:fs";
import { join, resolve, extname, dirname } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { projects, addProject, transfer } from "./export.mjs";
import { rig, optimize } from "./motion.mjs";
process.chdir(dirname(fileURLToPath(import.meta.url)));
const origin = "http://127.0.0.1:47638",
  token = randomBytes(28).toString("hex");
const assets = resolve("assets"),
  blend = "C:/Program Files/Blender Foundation/Blender 5.2/blender.exe";
const runDir = resolve("runs");
fs.mkdirSync(runDir, { recursive: true });
fs.mkdirSync("Deneme", { recursive: true });
const active = () =>
  fs
    .readdirSync(assets)
    .filter((s) => /^[A-Za-z0-9_-]+\.glb$/.test(s))
    .sort(
      (a, b) =>
        fs.statSync(join(assets, b)).mtimeMs -
        fs.statSync(join(assets, a)).mtimeMs,
    );
const model = (name) => {
  if (!active().includes(name)) throw Error("Model bulunamadı.");
  return join(assets, name);
};
let job = { busy: false },
  last = Date.now(),
  hw = {};
function scan() {
  return run("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-File",
    resolve("hardware.ps1"),
  ])
    .then((v) => {
      hw = JSON.parse(v);
      return hw;
    })
    .catch(() => hw);
}
let scanned = scan();
function run(exe, args, cwd = process.cwd(), stage = false) {
  return new Promise((ok, no) => {
    const p = spawn(exe, args, { cwd, windowsHide: true });
    let logs = "";
    const log = (b) => {
      const l = b.toString();
      logs = (logs + l).slice(-4500);
      if (stage) {
        let m = l.match(/\[(\d+)\/[67]\]/);
        if (m)
          job.stage =
            "TRELLIS.2 · " +
            [
              "",
              "Görsel hazırlanıyor",
              "Görsel analiz ediliyor",
              "Hacim oluşturuluyor",
              "Şekil işleniyor",
              "Yüzey çıkarılıyor",
              "Doku üretiliyor",
              "GLB kaydediliyor",
            ][+m[1]];
        if (
          /Encoding|SamplingDensity|ExtractingSurface|Colouring|ProjectingPhoto/.test(
            l,
          )
        )
          job.stage = "TripoSR · Model işleniyor";
      }
    };
    p.stdout.on("data", log);
    p.stderr.on("data", log);
    p.on("error", no);
    p.on("exit", (code) =>
      code === 0
        ? ok(logs.trim())
        : no(Error(logs.slice(-420) || "İşlem tamamlanamadı. Kod " + code)),
    );
  });
}
async function generate(data) {
  const { engine, mode, source } = data;
  const name =
    String(data.name || "Model")
      .normalize("NFKD")
      .replace(/[^a-zA-Z0-9_-]/g, "")
      .slice(0, 36) || "Model";
  const id = name + "-" + Date.now().toString(36);
  const dir = join(runDir, id);
  fs.mkdirSync(dir);
  const glb = join(dir, "base.glb"),
    light = join(dir, "game.glb"),
    out = join(dir, "ready.glb");
  if (data.image) {
    const match = data.image.match(/^data:image\/(png|jpeg);base64,/);
    if (!match) throw Error("PNG veya JPEG dosyası seç.");
    const img = join(dir, "input." + match[1]);
    fs.writeFileSync(
      img,
      Buffer.from(data.image.slice(match[0].length), "base64"),
    );
    if (engine === "gpu") {
      job.stage = "TRELLIS.2 · GPU hazırlanıyor";
      await run(
        resolve("engines/trellis/trellis-cli.exe"),
        [
          img,
          glb,
          "--models",
          resolve("engines/trellis-models"),
          "--res",
          "512",
          "--require-gpu",
          "--steps",
          "12",
          "--atlas",
          "1024",
          "--tex-res",
          "512",
          "--webp",
          "off",
        ],
        dir,
        true,
      );
    } else {
      job.stage = "TripoSR · İşlemci hazırlanıyor";
      await run(
        resolve("engines/modelado/modelado-cli.exe"),
        [
          "object",
          img,
          "-o",
          glb,
          "--provider",
          "cpu",
          "--models",
          resolve("engines/tripo"),
          "--resolution",
          data.high ? "384" : "256",
        ],
        dir,
        true,
      );
    }
  } else fs.copyFileSync(model(source), glb);
  job.stage = "Oyun için sadeleştiriliyor";
  const budget = Number(data.budget);
  await optimize(
    glb,
    light,
    [12000, 24000, 48000, 0].includes(budget) ? budget : 24000,
  );
  if (mode === "human") {
    job.stage = "İskelet ve beş hareket ekleniyor";
    await rig(light, out);
  } else if (mode === "skin") {
    job.stage = "SkinTokens · Kemikler tahmin ediliyor";
    const cli = "./engines/skin/runtime/bin/skintokens-cli";
    await run("wsl.exe", [
      "-d",
      "Ubuntu",
      "--exec",
      cli,
      "rig",
      "engines/skin",
      "runs/" + id + "/game.glb",
      "runs/" + id + "/ready.glb",
      "--device",
      "cpu",
      "--beams",
      "1",
      "--max-tokens",
      "768",
    ]);
  } else fs.copyFileSync(light, out);
  const file = id + ".glb";
  fs.copyFileSync(out, join(assets, file), fs.constants.COPYFILE_EXCL);
  if (mode !== "static") fs.copyFileSync(light, join(assets, id + "-Base.glb"));
  return file;
}
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".png": "image/png",
  ".glb": "model/gltf-binary",
  ".ico": "image/x-icon",
};
const server = createServer(async (req, res) => {
  const send = (data, status = 200, type = "application/json") => {
    res.writeHead(status, {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    res.end(type === "application/json" ? JSON.stringify(data) : data);
  };
  try {
    if (
      req.headers.host !== "127.0.0.1:47638" ||
      (req.headers.origin && req.headers.origin !== origin) ||
      req.headers["sec-fetch-site"] === "cross-site"
    )
      return send({}, 403);
    const route = new URL(req.url, origin).pathname;
    last = Date.now();
    if (route === "/health") return send("OEMK-v1", 200, "text/plain");
    if (route === "/")
      return send(
        fs.readFileSync("web/index.html", "utf8").replace("@@token@@", token),
        200,
        types[".html"],
      );
    if (route.startsWith("/api/")) {
      if (req.headers["x-oemk"] !== token || req.method !== "POST")
        return send({}, 403);
      const chunks = [];
      let size = 0;
      for await (const b of req) {
        if ((size += b.length) > 25000000)
          throw Error("En fazla 16 MB görsel yükle.");
        chunks.push(b);
      }
      const data = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      switch (route.slice(5)) {
        case "hardware":
          if (data.refresh) scanned = scan();
          return send(await scanned);
        case "blend": {
          const f = model(data.file);
          if (job.busy) throw Error("Üretimin bitmesini bekle.");
          const dest = join(
            assets,
            data.file.slice(0, -4) + "-" + Date.now().toString(36) + ".blend",
          );
          await run(blend, [
            "-b",
            "--factory-startup",
            "--python-expr",
            "import bpy; bpy.ops.wm.read_factory_settings(use_empty=True)",
            "--python-exit-code",
            "1",
            "--python",
            resolve("blender.py"),
            "--",
            f,
            dest,
          ]);
          if (!fs.existsSync(dest)) throw Error("Blender dosyası üretilemedi.");
          return send({
            url: "/assets/" + dest.split("\\").at(-1),
            path: dest,
          });
        }
        case "state":
          return send({
            job,
            projects: projects(),
            files: active(),
            cpu: fs.existsSync("engines/tripo/triposr-encoder/fp32.onnx"),
            gpu: fs.existsSync("engines/trellis-models/tex_dec.gguf"),
            skin: fs.existsSync("engines/skin/runtime/bin/skintokens-cli"),
          });
        case "make":
          if (job.busy) throw Error("Mevcut üretim tamamlanana kadar bekle.");
          job = { busy: true, stage: "Hazırlanıyor", start: Date.now() };
          generate(data)
            .then((file) => (job = { busy: false, file, start: job.start }))
            .catch(
              (e) =>
                (job = { busy: false, error: e.message, start: job.start }),
            );
          return send(job);
        case "add": {
          let dir = await run(resolve("../OEMK.exe"), ["--folder"]);
          if (dir) addProject(dir);
          return send({ dir });
        }
        case "export":
          return send(transfer(model(data.file), data.project));
        case "open": {
          const f = model(data.file);
          if (data.blender) {
            if (!fs.existsSync(blend)) throw Error("Blender 5.2 bulunamadı.");
            spawn(
              blend,
              [
                "--factory-startup",
                "--python-expr",
                "import bpy; bpy.ops.wm.read_factory_settings(use_empty=True)",
                "--python",
                resolve("blender.py"),
                "--",
                f,
              ],
              { detached: true, stdio: "ignore", windowsHide: true },
            ).unref();
          } else
            spawn("explorer.exe", ["/select,", f], {
              stdio: "ignore",
              windowsHide: true,
            }).unref();
          return send({ ok: true });
        }
        case "quit":
          if (!job.busy) {
            setTimeout(() => process.exit(0), 500);
            return send({ ok: true });
          }
          throw Error("Üretim sürüyor.");
      }
    }
    let f;
    if (/^\/assets\/[\w-]+\.(png|glb|blend)$/.test(route)) f = route.slice(1);
    if (/^\/[\w-]+\.(css|js|png)$/.test(route)) f = "web" + route;
    if (
      /^\/three\/(build|examples\/jsm)\/[\w./-]+\.js$/.test(route) &&
      !route.includes("..")
    )
      f = "node_modules" + route;
    if (route === "/favicon.ico") f = "OEMK.ico";
    if (!f || !fs.existsSync(f)) return send({}, 404);
    send(
      fs.readFileSync(f),
      200,
      types[extname(f)] || "application/octet-stream",
    );
  } catch (e) {
    send({ error: e.message }, 400);
  }
});
server.listen(47638, "127.0.0.1");
setInterval(() => {
  if (!job.busy && Date.now() - last > 180000) process.exit(0);
}, 20000).unref();
