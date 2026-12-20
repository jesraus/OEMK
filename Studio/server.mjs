import fs from "node:fs";
import { join, resolve, extname, dirname } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { cpus } from "node:os";
import { projects, addProject, transfer } from "./export.mjs";
import {
  rig,
  optimize,
  extractSkeleton,
  inspectGlb,
  detachProps,
} from "./motion.mjs";
import { outline } from "./outline.mjs";
import { prepareInputImage } from "./preprocess.mjs";
process.chdir(dirname(fileURLToPath(import.meta.url)));
const origin = "http://127.0.0.1:47639",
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
  const { engine, source } = data;
  const charModes = ["original", "human", "skeleton", "both", "skin"];
  const mode =
    data.kind === "character" && charModes.includes(data.mode)
      ? data.mode
      : "static";
  const rawPropMode = data.propMode || data.propLock || "none";
  const propMode = ["left", "right", "remove", "detach"].includes(rawPropMode)
    ? rawPropMode
    : "none";
  const propLock = ["left", "right"].includes(propMode) ? propMode : "none";
  const preset = ["fast", "normal", "high"].includes(data.preset)
    ? data.preset
    : data.high
      ? "high"
      : "normal";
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
    out = join(dir, "ready.glb"),
    skelOut = join(dir, "skeleton.glb"),
    propsOut = join(dir, "props.glb");
  const fromImage = Boolean(data.image);
  if (fromImage) {
    const match = data.image.match(/^data:image\/(png|jpeg);base64,/);
    if (!match) throw Error("PNG veya JPEG dosyası seç.");
    const rawImg = join(dir, "input." + match[1]);
    fs.writeFileSync(
      rawImg,
      Buffer.from(data.image.slice(match[0].length), "base64"),
    );
    if (engine === "outline") {
      job.stage = "Dış hatlar ve iç boşluklar işleniyor";
      await outline(rawImg, out, data);
      const file = id + ".glb";
      fs.copyFileSync(out, join(assets, file), fs.constants.COPYFILE_EXCL);
      return { file };
    }
    job.stage = "Görsel optimize ediliyor";
    const prepImg = join(dir, "prepared.png");
    const prep = await prepareInputImage(rawImg, prepImg, {
      forcePreMatted: Boolean(data.cleaned),
      maxSize: preset === "high" ? 1280 : preset === "fast" ? 768 : 1024,
    });
    const img = prep.path;
    const threadCount = String(Math.max(2, cpus().length));
    if (engine === "gpu") {
      job.stage = "TRELLIS.2 · GPU hazırlanıyor";
      const trellisArgs = [
        img,
        glb,
        "--models",
        resolve("engines/trellis-models"),
        "--res",
        "512",
        "--require-gpu",
        "--fa-fast",
        "--threads",
        threadCount,
        "--steps",
        preset === "fast" ? "8" : preset === "high" ? "16" : "12",
        "--atlas",
        preset === "high" ? "2048" : "1024",
        "--tex-res",
        "512",
        "--webp",
        "off",
      ];
      if (preset === "fast") trellisArgs.push("--box-uv");
      await run(
        resolve("engines/trellis/trellis-cli.exe"),
        trellisArgs,
        dir,
        true,
      );
    } else {
      job.stage = "TripoSR · Hızlandırılmış üretim hazırlanıyor";
      const modeladoArgs = [
        "object",
        img,
        "-o",
        glb,
        "--provider",
        data.accelerate ? "auto" : "cpu",
        "--models",
        resolve("engines/tripo"),
        "--resolution",
        preset === "fast" ? "192" : preset === "high" ? "384" : "256",
        "--step",
        preset === "high" ? "1" : "2",
        "--smooth",
        preset === "fast" ? "1" : "2",
      ];
      if (prep.preMatted) modeladoArgs.push("--keep-background");
      await run(
        resolve("engines/modelado/modelado-cli.exe"),
        modeladoArgs,
        dir,
        true,
      );
    }
  } else fs.copyFileSync(model(source), glb);

  const rawBudget = Number(data.budget);
  const budget = [12000, 24000, 48000, 0].includes(rawBudget)
    ? rawBudget
    : 24000;

  // 1. Original unmodified GLB (skip optimize; optional prop remove/detach if requested)
  if (mode === "original") {
    if (propMode === "remove" || propMode === "detach") {
      job.stage = "Orijinal modelden el/sırt eşyaları ayrılıyor";
      const cleanOrig = join(dir, "clean-orig.glb");
      const sp = await detachProps(
        glb,
        cleanOrig,
        propMode === "detach" ? propsOut : null,
      );
      const origFile = id + "-Original.glb";
      fs.copyFileSync(
        cleanOrig,
        join(assets, origFile),
        fs.constants.COPYFILE_EXCL,
      );
      let propsFile;
      if (sp.propsWritten && fs.existsSync(propsOut)) {
        propsFile = id + "-Props.glb";
        fs.copyFileSync(
          propsOut,
          join(assets, propsFile),
          fs.constants.COPYFILE_EXCL,
        );
      }
      return {
        file: origFile,
        variants: { original: origFile, props: propsFile },
        info:
          sp.propTriangles > 0
            ? "El/sırt eşyası (" +
              sp.propTriangles +
              " üçgen) " +
              (propsFile ? "ayrı -Props.glb olarak ayrıldı." : "çıkarıldı.")
            : "Ayrılacak belirgin el/sırt eşyası bulunmadı; orijinal korundu.",
      };
    }
    job.stage = "Orijinal GLB değiştirilmeden kaydediliyor";
    const origFile = id + "-Original.glb";
    fs.copyFileSync(glb, join(assets, origFile), fs.constants.COPYFILE_EXCL);
    return {
      file: origFile,
      variants: { original: origFile },
    };
  }

  const meta =
    data.kind === "character"
      ? await inspectGlb(glb)
      : { hasSkin: false, hasAnimations: false };
  const alreadySkinned = meta.hasSkin || meta.hasAnimations;

  // 2. Skeleton-only extraction (preserves existing rig/animations, or builds 5-clip skeleton with visible bone proxy)
  if (mode === "skeleton") {
    if (alreadySkinned) {
      job.stage = "Mevcut iskelet ve animasyonlar çıkarılıyor";
      const res = await extractSkeleton(glb, skelOut);
      const skelFile = id + "-Skeleton.glb";
      fs.copyFileSync(
        skelOut,
        join(assets, skelFile),
        fs.constants.COPYFILE_EXCL,
      );
      return {
        file: skelFile,
        variants: {
          original: fromImage ? undefined : source,
          rigged: fromImage ? undefined : source,
          skeleton: skelFile,
        },
        info:
          "Mevcut iskelet (" +
          res.jointCount +
          " kemik) ve " +
          res.clipNames.length +
          " animasyon korundu.",
      };
    }
    job.stage = "İskelet ve beş hareket hesaplanıyor";
    const res = await extractSkeleton(glb, skelOut, { propLock });
    if (res.skipped) {
      const origFile = id + "-Original.glb";
      fs.copyFileSync(glb, join(assets, origFile), fs.constants.COPYFILE_EXCL);
      return {
        file: origFile,
        variants: { original: origFile },
        warning: res.warning,
      };
    }
    const skelFile = id + "-Skeleton.glb";
    fs.copyFileSync(
      skelOut,
      join(assets, skelFile),
      fs.constants.COPYFILE_EXCL,
    );
    let origFile = fromImage ? undefined : source;
    if (fromImage) {
      origFile = id + "-Original.glb";
      fs.copyFileSync(glb, join(assets, origFile), fs.constants.COPYFILE_EXCL);
    }
    return {
      file: skelFile,
      variants: { original: origFile, skeleton: skelFile },
    };
  }

  // 3. Both: Original unmodified + Adapted rig + Separate Skeleton-only GLB (+ optional detached Props GLB)
  if (mode === "both") {
    const origFile = id + "-Original.glb";
    fs.copyFileSync(glb, join(assets, origFile), fs.constants.COPYFILE_EXCL);
    if (alreadySkinned) {
      job.stage = "Mevcut iskelet ve animasyonlar ayrı dosyalara çıkarılıyor";
      const rigFile = id + ".glb";
      const skelFile = id + "-Skeleton.glb";
      const res = await rig(glb, out, { skeletonDst: skelOut });
      fs.copyFileSync(out, join(assets, rigFile), fs.constants.COPYFILE_EXCL);
      fs.copyFileSync(
        skelOut,
        join(assets, skelFile),
        fs.constants.COPYFILE_EXCL,
      );
      return {
        file: rigFile,
        variants: { original: origFile, rigged: rigFile, skeleton: skelFile },
        warning: res.warning,
      };
    }
    job.stage = "Oyun için sadeleştiriliyor";
    await optimize(glb, light, budget);
    job.stage =
      propMode === "remove" || propMode === "detach"
        ? "El/sırt eşyaları ayrılıyor ve iskelet hazırlanıyor"
        : "Uyarlanmış iskelet, beş hareket ve ayrı iskelet üretiliyor";
    const res = await rig(light, out, {
      propLock,
      propMode,
      skeletonDst: skelOut,
      propsDst: propMode === "detach" ? propsOut : null,
      keepOriginalOnUnreliable: false,
    });
    if (res.skipped) {
      return {
        file: origFile,
        variants: { original: origFile },
        warning: res.warning,
      };
    }
    const rigFile = id + ".glb";
    const skelFile = id + "-Skeleton.glb";
    fs.copyFileSync(out, join(assets, rigFile), fs.constants.COPYFILE_EXCL);
    fs.copyFileSync(
      skelOut,
      join(assets, skelFile),
      fs.constants.COPYFILE_EXCL,
    );
    let propsFile;
    if (res.propsWritten && fs.existsSync(propsOut)) {
      propsFile = id + "-Props.glb";
      fs.copyFileSync(
        propsOut,
        join(assets, propsFile),
        fs.constants.COPYFILE_EXCL,
      );
    }
    const info =
      res.propTriangles > 0
        ? "El/sırt eşyası (" +
          res.propTriangles +
          " üçgen) " +
          (propsFile ? "ayrı -Props.glb olarak ayrıldı." : "çıkarıldı.")
        : "";
    return {
      file: rigFile,
      variants: {
        original: origFile,
        rigged: rigFile,
        skeleton: skelFile,
        props: propsFile,
      },
      info,
    };
  }

  // 4. Adapted rig + 5 clips (+ optional prop remove/detach)
  if (mode === "human") {
    if (alreadySkinned) {
      job.stage = "Mevcut iskeletli model korunuyor";
      const rigFile = id + ".glb";
      fs.copyFileSync(glb, join(assets, rigFile), fs.constants.COPYFILE_EXCL);
      return {
        file: rigFile,
        variants: { rigged: rigFile },
        warning:
          "Model zaten iskelet ve/veya animasyon içeriyor; mevcut rig bozulmadan korundu.",
      };
    }
    job.stage = "Oyun için sadeleştiriliyor";
    await optimize(glb, light, budget);
    job.stage =
      propMode === "remove" || propMode === "detach"
        ? "El/sırt eşyaları ayrılıyor ve 5 hareket ekleniyor"
        : "İskelet ve beş hareket ekleniyor";
    const res = await rig(light, out, {
      propLock,
      propMode,
      propsDst: propMode === "detach" ? propsOut : null,
      keepOriginalOnUnreliable: false,
    });
    const origFile = id + "-Original.glb";
    fs.copyFileSync(glb, join(assets, origFile), fs.constants.COPYFILE_EXCL);
    if (res.skipped) {
      return {
        file: origFile,
        variants: { original: origFile },
        warning: res.warning,
      };
    }
    const rigFile = id + ".glb";
    fs.copyFileSync(out, join(assets, rigFile), fs.constants.COPYFILE_EXCL);
    let propsFile;
    if (res.propsWritten && fs.existsSync(propsOut)) {
      propsFile = id + "-Props.glb";
      fs.copyFileSync(
        propsOut,
        join(assets, propsFile),
        fs.constants.COPYFILE_EXCL,
      );
    }
    const info =
      res.propTriangles > 0
        ? "El/sırt eşyası (" +
          res.propTriangles +
          " üçgen) " +
          (propsFile ? "ayrı -Props.glb olarak ayrıldı." : "çıkarıldı.")
        : "";
    return {
      file: rigFile,
      variants: { original: origFile, rigged: rigFile, props: propsFile },
      info,
    };
  }

  // 5. SkinTokens (preserved intact + --postprocess for cleaner weights)
  if (mode === "skin") {
    job.stage = "Oyun için sadeleştiriliyor";
    await optimize(glb, light, budget);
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
      "--postprocess",
      "--beams",
      "1",
      "--max-tokens",
      "768",
    ]);
    const file = id + ".glb";
    const origFile = id + "-Original.glb";
    fs.copyFileSync(out, join(assets, file), fs.constants.COPYFILE_EXCL);
    fs.copyFileSync(glb, join(assets, origFile), fs.constants.COPYFILE_EXCL);
    return { file, variants: { original: origFile, rigged: file } };
  }

  // 6. Static categories (object, building, gear, accessory) — unchanged flow
  job.stage = "Oyun için sadeleştiriliyor";
  await optimize(glb, light, budget);
  fs.copyFileSync(light, out);
  const file = id + ".glb";
  fs.copyFileSync(out, join(assets, file), fs.constants.COPYFILE_EXCL);
  return { file };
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
      req.headers.host !== "127.0.0.1:47639" ||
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
        case "about": {
          const readDocText = (f) => {
            const p = resolve("..", f);
            return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
          };
          return send({
            name: "OEMK",
            version: "1.2.0",
            license: "MIT",
            repo: "https://github.com/jesraus/OEMK",
            installDoc: readDocText("KURULUM.md"),
            sourcesDoc: readDocText("KAYNAKLAR.md"),
          });
        }
        case "theme":
          fs.writeFileSync("theme.txt", data.dark ? "dark" : "light");
          return send({ ok: true });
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
            .then(
              (result) =>
                (job = {
                  busy: false,
                  file: result.file,
                  variants: result.variants || null,
                  warning: result.warning || "",
                  info: result.info || "",
                  start: job.start,
                }),
            )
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
server.listen(47639, "127.0.0.1");
setInterval(() => {
  if (!job.busy && Date.now() - last > 180000) process.exit(0);
}, 20000).unref();
