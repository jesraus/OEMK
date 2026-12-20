import fs from "node:fs";
import { join, resolve, extname, dirname } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { cpus } from "node:os";
import { projects, addProject, transfer } from "./export.mjs";
import {
  io,
  rig,
  optimize,
  extractSkeleton,
  inspectGlb,
  detachProps,
} from "./motion.mjs";
import { outline } from "./outline.mjs";
import { prepareInputImage, enhanceGlbTextures } from "./preprocess.mjs";
import { glbToObjBuffer, glbToStlBuffer, generateLodFiles } from "./formats.mjs";
process.chdir(dirname(fileURLToPath(import.meta.url)));
const port = Number(process.env.OEMK_PORT) || 47639,
  origin = `http://127.0.0.1:${port}`,
  token = randomBytes(28).toString("hex");
const assets = resolve("assets");
function findBlender() {
  const roots = [
    "C:/Program Files/Blender Foundation",
    "C:/Program Files (x86)/Blender Foundation",
  ];
  const found = [];
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    for (const d of fs.readdirSync(r, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const exe = join(r, d.name, "blender.exe");
      if (fs.existsSync(exe)) {
        const m = d.name.match(/(\d+(?:\.\d+)*)/);
        found.push({ path: exe, version: m ? m[1] : d.name });
      }
    }
  }
  found.sort((a, b) =>
    b.version.localeCompare(a.version, undefined, { numeric: true }),
  );
  if (found.length) return found[0];
  return {
    path: "C:/Program Files/Blender Foundation/Blender 5.2/blender.exe",
    version: "",
  };
}
const blenderInfo = findBlender();
const blend = blenderInfo.path;
const PROTECTED_ASSETS = new Set([
  "Atlas.glb",
  "Atlas-Pro.glb",
  "Atlas-Mobile.glb",
  "Atlas-Light.glb",
  "Atlas-PBR.glb",
  "Atlas-TRELLIS.glb",
  "Atlas-CPU.glb",
  "Atlas-SkinTokens.glb",
  "Ev.glb",
  "OEMK.glb",
  "Yazi.glb",
]);
const runDir = resolve("runs");
fs.mkdirSync(assets, { recursive: true });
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
let job = { busy: false, percent: 0 },
  activeChild = null,
  cancelledJob = false,
  last = Date.now(),
  hw = {};
function killActiveChild() {
  const c = activeChild;
  activeChild = null;
  if (!c || c.killed || !c.pid) return;
  try {
    spawn("taskkill.exe", ["/PID", String(c.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
  } catch {}
  try {
    c.kill("SIGKILL");
  } catch {}
}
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
    if (stage && cancelledJob) return no(Error("Üretim iptal edildi."));
    const p = spawn(exe, args, { cwd, windowsHide: true });
    if (stage) activeChild = p;
    let logs = "";
    let stageBase = 10;
    const log = (b) => {
      const l = b.toString();
      logs = (logs + l).slice(-4500);
      if (stage) {
        let m = l.match(/\[(\d+)\/([67])\]/);
        if (m) {
          const step = +m[1],
            total = +m[2];
          stageBase = Math.min(78, Math.round(10 + ((step - 1) / total) * 70));
          job.percent = Math.max(job.percent || 0, stageBase);
          job.stage =
            "TRELLIS.2 · " +
            [
              "",
              "Görsel hazırlanıyor",
              "Görsel analiz ediliyor (DINOv3)",
              "3B yapı oluşturuluyor",
              "Yüksek çözünürlüklü şekil işleniyor",
              "Yüzey çıkarılıyor",
              "PBR doku üretiliyor",
              "UV haritası ve GLB kaydediliyor",
            ][step];
        }
        let fm = l.match(/\[flow\][^\d]*(\d+)\/(\d+)/);
        if (fm) {
          const fs = +fm[1],
            ft = Math.max(1, +fm[2]);
          const nextPct = Math.min(82, Math.round(stageBase + (fs / ft) * 10));
          job.percent = Math.max(job.percent || 0, nextPct);
        }
        if (/Encoding/.test(l)) {
          job.stage = "TripoSR · Görsel kodlanıyor";
          job.percent = 24;
        } else if (/SamplingDensity/.test(l)) {
          job.stage = "TripoSR · 3B hacim örnekleniyor";
          job.percent = 48;
        } else if (/ExtractingSurface/.test(l)) {
          job.stage = "TripoSR · Yüzey çıkarılıyor";
          job.percent = 66;
        } else if (/Colouring|ProjectingPhoto/.test(l)) {
          job.stage = "TripoSR · Renk ve doku aktarılıyor";
          job.percent = 78;
        }
      }
    };
    p.stdout.on("data", log);
    p.stderr.on("data", log);
    p.on("error", (err) => {
      if (activeChild === p) activeChild = null;
      no(err);
    });
    p.on("exit", (code) => {
      if (activeChild === p) activeChild = null;
      if (stage && cancelledJob) return no(Error("Üretim iptal edildi."));
      return code === 0
        ? ok(logs.trim())
        : no(Error(logs.slice(-420) || "İşlem tamamlanamadı. Kod " + code));
    });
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
  const jointAdjust =
    data.jointAdjust && typeof data.jointAdjust === "object"
      ? {
          shoulder: Number(data.jointAdjust.shoulder) || 0,
          hip: Number(data.jointAdjust.hip) || 0,
          knee: Number(data.jointAdjust.knee) || 0,
        }
      : {};
  const mixamo = Boolean(data.mixamo);
  const preset = ["fast", "normal", "high", "ultra"].includes(data.preset)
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
    job.percent = 8;
    const prepImg = join(dir, "prepared.png");
    const prep = await prepareInputImage(rawImg, prepImg, {
      forcePreMatted: Boolean(data.cleaned),
      maxSize: preset === "fast" ? 768 : 1024,
    });
    const img = prep.path;
    const threadCount = String(Math.max(2, cpus().length));
    if (engine === "gpu") {
      const trellisExe = resolve("engines/trellis/trellis-cli.exe");
      const trellisModels = resolve("engines/trellis-models");
      if (
        !fs.existsSync(trellisExe) ||
        !fs.existsSync(join(trellisModels, "tex_dec.gguf"))
      ) {
        throw Error(
          "TRELLIS.2 GPU motoru henüz kurulu değil.\n\nSol paneldeki '⬇ Motorları Kur (Kurulum.bat)' düğmesine tıklayıp [3] CPU + NVIDIA GPU seçeneğini kur (veya kuruluysa TripoSR CPU motorunu seç).",
        );
      }
      const has1024 =
        fs.existsSync(join(trellisModels, "shape_flow_1024.gguf")) &&
        fs.existsSync(join(trellisModels, "tex_flow_1024.gguf"));
      const use1024 = has1024 && (preset === "high" || preset === "ultra");
      job.stage = use1024
        ? "TRELLIS.2 · 1024 Hızlı Netlik GPU hazırlanıyor"
        : "TRELLIS.2 · Hızlı GPU hazırlanıyor";
      const trellisArgs = [
        img,
        glb,
        "--models",
        trellisModels,
        "--res",
        use1024 ? "1024" : "512",
        "--require-gpu",
        "--fa-fast",
        "--threads",
        threadCount,
        "--steps",
        preset === "fast"
          ? "6"
          : preset === "normal"
            ? "8"
            : preset === "high"
              ? "9"
              : "12",
        "--atlas",
        preset === "ultra"
          ? "4096"
          : preset === "fast"
            ? "1024"
            : "2048",
        "--webp",
        "off",
      ];
      if (preset === "ultra" && use1024) {
        trellisArgs.push("--tex-res", "1024");
      } else {
        trellisArgs.push("--tex-res", "512");
      }
      // --box-uv cuts 40-120s single-threaded xatlas CPU bottleneck down to <1s on fast/normal/high
      if (preset !== "ultra") {
        trellisArgs.push("--box-uv");
      }
      if (preset === "fast") {
        trellisArgs.push("--max-tokens", "16384");
      } else if (preset === "high" && use1024) {
        // Caps 1024 sparse-conv tokens so 8 GB GPUs finish in ~2 min instead of 6-8 min
        trellisArgs.push("--max-tokens", "28672");
      }
      const seedNum = Number.parseInt(data.seed, 10);
      if (Number.isFinite(seedNum) && seedNum > 0) {
        trellisArgs.push("--seed", String(seedNum));
      }
      if (data.guidance === "sharp") {
        trellisArgs.push("--gss", "8.5", "--gsh", "9.0");
      } else if (data.guidance === "max") {
        trellisArgs.push("--gss", "9.5", "--gsh", "10.5");
      }
      await run(trellisExe, trellisArgs, dir, true);
      // Clean up huge temporary .ply point cloud generated alongside base.glb to save disk space
      fs.rmSync(join(dir, "base.ply"), { force: true });
    } else {
      const modeladoExe = resolve("engines/modelado/modelado-cli.exe");
      const tripoDir = resolve("engines/tripo");
      if (
        !fs.existsSync(modeladoExe) ||
        !fs.existsSync(join(tripoDir, "triposr-encoder/fp32.onnx"))
      ) {
        throw Error(
          "TripoSR CPU motoru henüz kurulu değil.\n\nGörselden 3D üretmek için '⬇ Motorları Kur (Kurulum.bat)' düğmesine tıklayıp [2] CPU veya [3] GPU kurulumunu tamamla. (Logo/Yazı ve hazır GLB işlemleri kurulum gerekmeden çalışır.)",
        );
      }
      job.stage = "TripoSR · Hızlı üretim hazırlanıyor";
      const modeladoArgs = [
        "object",
        img,
        "-o",
        glb,
        "--provider",
        data.accelerate ? "auto" : "cpu",
        "--models",
        tripoDir,
        "--resolution",
        preset === "fast"
          ? "192"
          : preset === "normal"
            ? "256"
            : preset === "high"
              ? "320"
              : "384",
        "--step",
        preset === "high" || preset === "ultra" ? "1" : "2",
        "--smooth",
        "1",
      ];
      if (prep.preMatted) modeladoArgs.push("--keep-background");
      await run(modeladoExe, modeladoArgs, dir, true);
    }
  } else fs.copyFileSync(model(source), glb);

  const rawBudget = Number(data.budget);
  const budget = [12000, 24000, 48000, 64000, 120000, 0].includes(rawBudget)
    ? rawBudget
    : 64000;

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
    job.stage = "İskelet ve hareketler hesaplanıyor";
    job.percent = 70;
    const res = await extractSkeleton(glb, skelOut, {
      propLock,
      jointAdjust,
      mixamo,
    });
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
    job.percent = 84;
    await optimize(glb, light, budget);
    if (cancelledJob) throw Error("Üretim iptal edildi.");
    job.stage =
      propMode === "remove" || propMode === "detach"
        ? "El/sırt eşyaları ayrılıyor ve iskelet hazırlanıyor"
        : "Uyarlanmış iskelet, 10 hareket ve ayrı iskelet üretiliyor";
    job.percent = 92;
    const res = await rig(light, out, {
      propLock,
      propMode,
      jointAdjust,
      mixamo,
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
    job.percent = 84;
    await optimize(glb, light, budget);
    if (cancelledJob) throw Error("Üretim iptal edildi.");
    job.stage =
      propMode === "remove" || propMode === "detach"
        ? "El/sırt eşyaları ayrılıyor ve 10 hareket ekleniyor"
        : "İskelet ve 10 hareket ekleniyor";
    job.percent = 92;
    const res = await rig(light, out, {
      propLock,
      propMode,
      jointAdjust,
      mixamo,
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
      req.headers.host !== `127.0.0.1:${port}` ||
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
      if (route === "/api/import") {
        const chunks = [];
        let size = 0;
        for await (const b of req) {
          if ((size += b.length) > 65000000)
            throw Error("En fazla 60 MB boyutunda GLB yüklenebilir.");
          chunks.push(b);
        }
        const raw = Buffer.concat(chunks);
        if (raw.length < 20 || raw.readUInt32LE(0) !== 0x46546c67)
          throw Error("Geçerli bir ikili GLB dosyası seç.");
        const rawName = decodeURIComponent(
          String(req.headers["x-oemk-name"] || "Model"),
        );
        const clean =
          rawName
            .replace(/\.glb$/i, "")
            .normalize("NFKD")
            .replace(/[^a-zA-Z0-9_-]/g, "")
            .slice(0, 32) || "Model";
        let file = clean + ".glb";
        let n = 1;
        while (fs.existsSync(join(assets, file)))
          file = clean + "-" + ++n + ".glb";
        fs.writeFileSync(join(assets, file), raw, { flag: "wx" });
        return send({ file });
      }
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
            version: "1.7.0",
            license: "MIT",
            repo: "https://github.com/jesraus/OEMK",
            installDoc: readDocText("KURULUM.md"),
            sourcesDoc: readDocText("KAYNAKLAR.md"),
          });
        }
        case "bgremove": {
          if (job.busy) throw Error("Üretim sürerken arka plan silinemez.");
          const trellisExe = resolve("engines/trellis/trellis-cli.exe");
          const modelsDir = resolve("engines/trellis-models");
          if (
            !fs.existsSync(trellisExe) ||
            !fs.existsSync(join(modelsDir, "birefnet.gguf"))
          )
            throw Error("Yerel BiRefNet GPU modeli kurulu değil.");
          const match = String(data.image || "").match(
            /^data:image\/(png|jpeg);base64,/,
          );
          if (!match) throw Error("PNG veya JPEG görseli gerekli.");
          const bgDir = join(runDir, "_bg_" + Date.now().toString(36));
          fs.mkdirSync(bgDir, { recursive: true });
          try {
            const rawImg = join(bgDir, "in." + match[1]);
            const outPrefix = join(bgDir, "out.glb");
            fs.writeFileSync(
              rawImg,
              Buffer.from(data.image.slice(match[0].length), "base64"),
            );
            const t0 = Date.now();
            await run(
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
                String(Math.max(2, cpus().length)),
              ],
              bgDir,
            );
            const cutoutPath = join(bgDir, "out_cutout.png");
            if (!fs.existsSync(cutoutPath))
              throw Error("BiRefNet kesim çıktısı oluşturulamadı.");
            const b64 = fs.readFileSync(cutoutPath).toString("base64");
            return send({
              image: "data:image/png;base64," + b64,
              elapsedMs: Date.now() - t0,
            });
          } finally {
            fs.rmSync(bgDir, { recursive: true, force: true });
          }
        }
        case "retexture": {
          if (job.busy) throw Error("Üretim sürerken malzeme kaydedilemez.");
          const srcName = String(data.file || "");
          const srcPath = model(srcName);
          const doc = await io.readBinary(
            new Uint8Array(fs.readFileSync(srcPath)),
          );
          const res = await enhanceGlbTextures(doc, {
            sharpen: data.sharpen,
            normalStrength: data.normalStrength,
            normalScale: data.normalScale,
            saturation: data.saturation,
            contrast: data.contrast,
            roughness: data.roughness,
            metalness: data.metalness,
            forceRebuildNormal: true,
          });
          const stem = srcName
            .replace(/-PBR(-\d+)?\.glb$/i, "")
            .replace(/\.glb$/i, "");
          let outFile = stem + "-PBR.glb";
          let n = 1;
          while (
            fs.existsSync(join(assets, outFile)) &&
            (PROTECTED_ASSETS.has(outFile) || data.saveAsNew !== false)
          ) {
            outFile = stem + "-PBR-" + ++n + ".glb";
          }
          await io.write(join(assets, outFile), doc);
          return send({
            file: outFile,
            files: active(),
            enhancedCount: res.enhancedCount,
            normalsAdded: res.normalsAdded,
          });
        }
        case "format": {
          const srcName = String(data.file || "");
          const srcPath = model(srcName);
          const fmt = String(data.format || "").toLowerCase();
          const stem = srcName.replace(/\.glb$/i, "");
          if (fmt === "stl") {
            const buf = await glbToStlBuffer(srcPath, stem);
            return send(buf, 200, "application/octet-stream");
          }
          if (fmt === "obj") {
            const buf = await glbToObjBuffer(srcPath, stem);
            return send(buf, 200, "application/octet-stream");
          }
          throw Error("Desteklenmeyen biçim (obj veya stl seç).");
        }
        case "lods": {
          if (job.busy) throw Error("Üretim sürerken LOD üretilemez.");
          const srcName = String(data.file || "");
          const srcPath = model(srcName);
          const meta = await inspectGlb(srcPath);
          if (meta.hasSkin || meta.hasAnimations)
            throw Error(
              "LOD paketi statik modeller veya -Original.glb sürümü için üretilir.",
            );
          const stem = srcName.replace(/\.glb$/i, "");
          const lods = await generateLodFiles(srcPath, assets, stem);
          return send({ lods, files: active() });
        }
        case "cancel":
          if (!job.busy) return send({ ok: true });
          cancelledJob = true;
          job.stage = "İptal ediliyor…";
          killActiveChild();
          return send({ ok: true });
        case "delete": {
          if (job.busy) throw Error("Üretim sürerken silinemez.");
          const name = String(data.file || "");
          if (PROTECTED_ASSETS.has(name))
            throw Error("Yerleşik örnek modeller silinemez.");
          const target = model(name);
          fs.unlinkSync(target);
          return send({ ok: true, files: active() });
        }
        case "rename": {
          if (job.busy) throw Error("Üretim sürerken ad değiştirilemez.");
          const oldName = String(data.file || "");
          if (PROTECTED_ASSETS.has(oldName))
            throw Error("Yerleşik örnek modellerin adı değiştirilemez.");
          const srcPath = model(oldName);
          const clean = String(data.newName || "")
            .replace(/\.glb$/i, "")
            .normalize("NFKD")
            .replace(/[^a-zA-Z0-9_-]/g, "")
            .slice(0, 36);
          if (!clean) throw Error("Geçerli bir model adı gir.");
          const newFile = clean + ".glb";
          const dstPath = join(assets, newFile);
          if (fs.existsSync(dstPath)) throw Error("Bu adda bir model zaten var.");
          fs.renameSync(srcPath, dstPath);
          return send({ ok: true, file: newFile, files: active() });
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
          if (!fs.existsSync(blend))
            throw Error("Kurulu Blender bulunamadı. Blender kurup tekrar dene.");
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
        case "setup": {
          const mode = String(data.mode || "menu");
          const kurPs1 = resolve("..", "Kur.ps1");
          const bat = resolve("..", "Kurulum.bat");
          if (mode === "cpu" || mode === "gpu") {
            if (!fs.existsSync(kurPs1))
              throw Error("Kur.ps1 klasörde bulunamadı.");
            const flags =
              mode === "cpu" ? "-SkipGPU -SkipSkin" : "-SkipSkin";
            spawn(
              "cmd.exe",
              [
                "/c",
                "start",
                "OEMK Kurulum",
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-NoExit",
                "-File",
                kurPs1,
                ...flags.split(" "),
              ],
              { cwd: resolve(".."), detached: true, stdio: "ignore" },
            ).unref();
            return send({ ok: true });
          }
          if (fs.existsSync(bat)) {
            spawn("cmd.exe", ["/c", "start", "", bat], {
              cwd: resolve(".."),
              detached: true,
              stdio: "ignore",
            }).unref();
            return send({ ok: true });
          }
          if (fs.existsSync(kurPs1)) {
            spawn(
              "cmd.exe",
              [
                "/c",
                "start",
                "OEMK Kurulum",
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-NoExit",
                "-File",
                kurPs1,
                "-SkipGPU",
                "-SkipSkin",
              ],
              { cwd: resolve(".."), detached: true, stdio: "ignore" },
            ).unref();
            return send({ ok: true });
          }
          throw Error("Kur.ps1 veya Kurulum.bat klasörde bulunamadı.");
        }
        case "state":
          return send({
            job,
            projects: projects(),
            files: active(),
            protected: [...PROTECTED_ASSETS],
            blender: fs.existsSync(blend) ? blenderInfo.version || "Hazır" : "",
            cpu:
              fs.existsSync("engines/modelado/modelado-cli.exe") &&
              fs.existsSync("engines/tripo/triposr-encoder/fp32.onnx"),
            gpu:
              fs.existsSync("engines/trellis/trellis-cli.exe") &&
              fs.existsSync("engines/trellis-models/tex_dec.gguf"),
            birefnet:
              fs.existsSync("engines/trellis/trellis-cli.exe") &&
              fs.existsSync("engines/trellis-models/birefnet.gguf"),
            skin: fs.existsSync("engines/skin/runtime/bin/skintokens-cli"),
          });
        case "make":
          if (job.busy) throw Error("Mevcut üretim tamamlanana kadar bekle.");
          cancelledJob = false;
          job = { busy: true, stage: "Hazırlanıyor", percent: 4, start: Date.now() };
          generate(data)
            .then(
              (result) =>
                (job = {
                  busy: false,
                  percent: 100,
                  file: result.file,
                  variants: result.variants || null,
                  warning: result.warning || "",
                  info: result.info || "",
                  start: job.start,
                }),
            )
            .catch(
              (e) =>
                (job = {
                  busy: false,
                  percent: 0,
                  cancelled: cancelledJob,
                  error: cancelledJob ? "" : e.message,
                  info: cancelledJob ? "Üretim iptal edildi." : "",
                  start: job.start,
                }),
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
            if (!fs.existsSync(blend))
              throw Error("Kurulu Blender bulunamadı.");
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
server.on("error", (err) => {
  console.error(
    err.code === "EADDRINUSE"
      ? `Port ${port} başka bir program tarafından kullanılıyor.`
      : err.message,
  );
  process.exit(1);
});
server.listen(port, "127.0.0.1");
setInterval(() => {
  if (!job.busy && Date.now() - last > 180000) process.exit(0);
}, 20000).unref();
