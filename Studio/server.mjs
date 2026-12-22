import fs from "node:fs";
import net from "node:net";
import { join, resolve, extname, dirname } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import {availability,installEngine} from "./engines.mjs";
import {setPriority,constants as priorities,cpus,freemem} from "node:os";
import { createHash } from "node:crypto";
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
import { removeBackgroundBuffer } from "./bgremove.mjs";
import { glbToObjBuffer, glbToStlBuffer, generateLodFiles } from "./formats.mjs";
import {
  gameCopy,
  packCompactGlb,
  repairGlb,
  resolveGameProfile,
  hashBufferSha256,
  statFileFingerprint,
  buildGenerationCacheKey,
  readCachedGlb,
  writeCachedGlbAtomic,
} from "./game.mjs";
process.chdir(dirname(fileURLToPath(import.meta.url)));
const desktop=process.argv.includes("--desktop");
let port=desktop ? 0 : Number(process.env.OEMK_PORT)||47639, origin="http://127.0.0.1:"+port;
const token=randomBytes(28).toString("hex");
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
  "Ev-Hizli.glb",
  "OEMK.glb",
  "Yazi.glb",
]);
const runDir = resolve("runs");
const cacheDir = join(runDir, "_cache");
fs.mkdirSync(assets, { recursive: true });
fs.mkdirSync(runDir, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });
fs.mkdirSync("Deneme", { recursive: true });

// Keep _cache bounded (max 6 entries or 350 MB LRU) so runs/ never balloons to gigabytes
function pruneCacheDir(dir, maxEntries = 6, maxTotalBytes = 350 * 1024 * 1024) {
  try {
    if (!fs.existsSync(dir)) return;
    const entries = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".glb"))
      .map((f) => {
        const p = join(dir, f);
        const st = fs.statSync(p);
        return { p, size: st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
    let total = 0;
    for (let i = 0; i < entries.length; i++) {
      total += entries[i].size;
      if (i >= maxEntries || total > maxTotalBytes) {
        fs.rmSync(entries[i].p, { force: true });
      }
    }
  } catch {}
}
const assetIndex = () => fs.readdirSync(assets)
  .filter(name => /^[A-Za-z0-9_-]+\.glb$/.test(name))
  .map(name => ({name, stat: fs.statSync(join(assets, name), {throwIfNoEntry:false})}))
  .filter(entry => entry.stat?.isFile())
  .sort((a,b) => b.stat.mtimeMs - a.stat.mtimeMs);
const active = () => assetIndex().map(e=>e.name);
const model = (name) => {
  if (!active().includes(name)) throw Error("Model bulunamadı.");
  return join(assets, name);
};
let job = { busy: false, percent: 0 },
  activeChildren = new Set(),
  cancelledJob = false,
  last = Date.now(),
  hw = {};
function killActiveChildren() {
  for (const c of [...activeChildren]) {
    activeChildren.delete(c);
    if (!c || c.killed || !c.pid) continue;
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
let scanned;
function run(exe, args, cwd = process.cwd(), stage = false, lane = null) {
  return new Promise((ok, no) => {
    if (stage && cancelledJob) return no(Error("Üretim iptal edildi."));
    const p = spawn(exe, args, { cwd, windowsHide: true });
    if (stage) activeChildren.add(p);
    if (stage && lane==="cpu" && job.hybrid && p.pid) {try{setPriority(p.pid,priorities.priority.PRIORITY_BELOW_NORMAL)}catch{}}
    let logs = "";
    let stageBase = 10;
    const setLane = (text, pct) => {
      if (lane === "gpu") {
        job.gpuStage = text;
        job.gpuPercent = Math.max(job.gpuPercent || 0, pct);
        job.stage = text;
        job.percent = Math.max(job.percent || 0, pct);
      } else if (lane === "cpu") {
        job.cpuStage = text;
        job.cpuPercent = Math.max(job.cpuPercent || 0, pct);
        if (!job.hybrid) {
          job.stage = text;
          job.percent = Math.max(job.percent || 0, pct);
        }
      } else {
        job.stage = text;
        job.percent = Math.max(job.percent || 0, pct);
      }
    };
    const log = (b) => {
      const l = b.toString();
      logs = (logs + l).slice(-4500);
      if (stage) {
        let m = l.match(/\[(\d+)\/([67])\]/);
        if (m) {
          const step = +m[1],
            total = +m[2];
          stageBase = Math.min(78, Math.round(10 + ((step - 1) / total) * 70));
          setLane(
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
              ][step],
            stageBase,
          );
        }
        let fm = l.match(/\[flow\][^\d]*(\d+)\/(\d+)/);
        if (fm) {
          const fs = +fm[1],
            ft = Math.max(1, +fm[2]);
          const nextPct = Math.min(82, Math.round(stageBase + (fs / ft) * 10));
          if (lane === "gpu") {
            job.gpuPercent = Math.max(job.gpuPercent || 0, nextPct);
            job.percent = Math.max(job.percent || 0, nextPct);
          } else {
            job.percent = Math.max(job.percent || 0, nextPct);
          }
        }
        if (/Encoding/.test(l)) {
          setLane("TripoSR · Görsel kodlanıyor", 24);
        } else if (/SamplingDensity/.test(l)) {
          setLane("TripoSR · 3B hacim örnekleniyor", 52);
        } else if (/ExtractingSurface/.test(l)) {
          setLane("TripoSR · Yüzey çıkarılıyor", 72);
        } else if (/Colouring|ProjectingPhoto/.test(l)) {
          setLane("TripoSR · Renk ve doku aktarılıyor", 86);
        }
      }
    };
    p.stdout.on("data", log);
    p.stderr.on("data", log);
    p.on("error", (err) => {
      activeChildren.delete(p);
      no(err);
    });
    p.on("exit", (code) => {
      activeChildren.delete(p);
      if (stage && cancelledJob) return no(Error("Üretim iptal edildi."));
      return code === 0
        ? ok(logs.trim())
        : no(Error(logs.slice(-420) || "İşlem tamamlanamadı. Kod " + code));
    });
  });
}
async function generate(data) {
  let { engine, source } = data;
  if (engine==="hybrid" && freemem()<5*1024**3 && availability().gpu){
    engine="gpu";job.fallback="Boş bellek az. Taslağı atlayıp doğrudan ekran kartıyla hazırlıyorum.";
  }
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
  try {
  const glb = join(dir, "base.glb"),
    light = join(dir, "game.glb"),
    out = join(dir, "ready.glb"),
    skelOut = join(dir, "skeleton.glb"),
    propsOut = join(dir, "props.glb");
  const fromImage = Boolean(data.image);
  const forceFresh = Boolean(data.forceFresh);
  let cacheHit = false;
  if (fromImage) {
    const match = data.image.match(/^data:image\/(png|jpeg);base64,/);
    if (!match) throw Error("PNG veya JPEG dosyası seç.");
    const rawImgBuf = Buffer.from(data.image.slice(match[0].length), "base64");
    const rawImg = join(dir, "input." + match[1]);
    fs.writeFileSync(rawImg, rawImgBuf);
    if (engine === "outline") {
      job.stage = "Dış hatlar ve iç boşluklar işleniyor";
      await outline(rawImg, out, data);
      const file = id + ".glb";
      try {
        await packCompactGlb(out, join(assets, file), {
          maxColorSize: 1024,
          webpQuality: 90,
        });
      } catch {
        fs.copyFileSync(out, join(assets, file), fs.constants.COPYFILE_EXCL);
      }
      return { file, cacheHit: false };
    }
    const totalThreads = Math.max(2, Math.floor(cpus().length * 0.75));
    const threadCount = String(totalThreads);
    const trellisExe = resolve("engines/trellis/trellis-cli.exe");
    const trellisModels = resolve("engines/trellis-models");
    const modeladoExe = resolve("engines/modelado/modelado-cli.exe");
    const tripoDir = resolve("engines/tripo");
    const hasGpuEng =
      fs.existsSync(trellisExe) &&
      fs.existsSync(join(trellisModels, "tex_dec.gguf"));
    const hasCpuEng =
      fs.existsSync(modeladoExe) &&
      fs.existsSync(join(tripoDir, "triposr-encoder/fp32.onnx"));
    const has1024 =
      fs.existsSync(join(trellisModels, "shape_flow_1024.gguf")) &&
      fs.existsSync(join(trellisModels, "tex_flow_1024.gguf"));
    // 512 + --fa-fast + --xatlas keeps Dengeli ~55s; 1024 reserved for Ayrıntılı & En ayrıntılı
    const use1024Now = has1024 && (preset === "high" || preset === "ultra");
    const prepMaxSize = preset === "fast" ? 768 : 1024;
    const isHybrid = engine === "hybrid";
    const isGpu = engine === "gpu";
    const usesTrellis = (isGpu || isHybrid) && hasGpuEng;
    const effectiveEngine = isHybrid
      ? hasGpuEng
        ? "trellis-hybrid"
        : hasCpuEng
          ? "triposr-hybrid-cpu"
          : "hybrid-missing"
      : isGpu
        ? "trellis-gpu"
        : "triposr-cpu";
    const engineFingerprint = usesTrellis
      ? {
          exe: statFileFingerprint(trellisExe),
          texDec: statFileFingerprint(join(trellisModels, "tex_dec.gguf")),
          shape512: statFileFingerprint(
            join(trellisModels, "shape_flow_512.gguf"),
          ),
          tex512: statFileFingerprint(join(trellisModels, "tex_flow_512.gguf")),
          shape1024: use1024Now
            ? statFileFingerprint(join(trellisModels, "shape_flow_1024.gguf"))
            : null,
          tex1024: use1024Now
            ? statFileFingerprint(join(trellisModels, "tex_flow_1024.gguf"))
            : null,
        }
      : {
          exe: statFileFingerprint(modeladoExe),
          enc: statFileFingerprint(join(tripoDir, "triposr-encoder/fp32.onnx")),
        };
    const engineArgsSig = usesTrellis
      ? [
          "v5-clean-webp",
          "res=" + (use1024Now ? "1024" : "512"),
          "steps=" +
            (preset === "fast" || preset === "high"
              ? "10"
              : "12"),
          "atlas=" +
            (preset === "fast"
              ? "1024"
              : preset === "normal"
                ? "1536"
                : "2048"),
          "texRes=" + (preset === "ultra" && use1024Now ? "1024" : "512"),
          "uv=" + (preset === "fast" ? "box" : "xatlas"),
          "faFast=" + (preset !== "ultra"),
          "maxTokens=" +
            (preset === "high" && use1024Now
              ? "32768"
              : "default"),
          "sched=" + (isHybrid ? "off" : "on"),
          "webp=on",
        ]
      : isHybrid
        ? [
            "provider=cpu",
            "resolution=256",
            "step=2",
            "smooth=2",
          ]
        : [
            "provider=" + (data.accelerate ? "auto" : "cpu"),
            "cutout=v5",
            "resolution=" +
              (preset === "fast"
                ? "192"
                : preset === "normal"
                  ? "256"
                  : preset === "high"
                    ? "320"
                    : "384"),
            "step=" + (preset === "fast" ? "2" : "1"),
            "smooth=2",
          ];
    const trimFloor = data.kind==="character" && data.trimFloor && propMode==="none" && !data.cleaned;
    if(trimFloor) engineArgsSig.push("trim-floor-v1");
    const cacheKey = buildGenerationCacheKey({
      imageHash: hashBufferSha256(rawImgBuf),
      engine: isHybrid ? "hybrid" : isGpu ? "gpu" : "cpu",
      effectiveEngine,
      preset,
      cleaned: Boolean(data.cleaned),
      seed: data.seed,
      guidance: data.guidance,
      accelerate: Boolean(data.accelerate),
      use1024: use1024Now,
      useSched: isHybrid,
      prepMaxSize,
      engineArgs: engineArgsSig,
      engineFingerprint,
    });

    if (cancelledJob) throw Error("Üretim iptal edildi.");

    if (
      !forceFresh &&
      cacheKey &&
      readCachedGlb(cacheDir, cacheKey, glb, () => cancelledJob)
    ) {
      if (cancelledJob) throw Error("Üretim iptal edildi.");
      cacheHit = true;
      job.stage = "Önbellekten ham 3B model alındı · Son işleme geçiliyor";
      job.percent = 76;
    } else {
      job.stage = "Görsel ve arka plan temizleniyor";
      job.percent = 8;
      const prepImg = join(dir, "prepared.png");
      let prep = await prepareInputImage(rawImg, prepImg, {
        forcePreMatted: Boolean(data.cleaned),
        maxSize: prepMaxSize,
      });
      // Auto anti-speckle background removal before 3D engines so stray dots never turn into 3D blobs
      if ((!prep.preMatted || trimFloor) && !cancelledJob) {
        try {
          const matted = await removeBackgroundBuffer(rawImgBuf, {
            trimFloor,
            fastCpu: preset==="fast",
            runFn: hasGpuEng ? run : null,
            trellisExe,
            modelsDir: trellisModels,
            runDir,
            threads: totalThreads,
            erodePx: 0,
          });
          if (!cancelledJob && matted?.buffer?.length > 128) {
            const cleanSrc = join(dir, "automatted.png");
            fs.writeFileSync(cleanSrc, matted.buffer);
            prep = await prepareInputImage(cleanSrc, prepImg, {
              forcePreMatted: true,
              maxSize: prepMaxSize,
            });
          }
        } catch {
          // Fall back to prepared opaque image if pre-matting fails
        }
      }
      if (cancelledJob) throw Error("Üretim iptal edildi.");
      const img = prep.path;

      const buildTrellisArgs = (useSched = false, threadsStr = threadCount) => {
        const use1024 = use1024Now;
        // 10+ steps prevents the 8-step voxel explosion & shattered UV shards measured on RTX 5060
        const stepCount = preset === "fast" || preset === "high" ? "10" : "12";
        const args = [
          img,
          glb,
          "--models",
          trellisModels,
          "--res",
          use1024 ? "1024" : "512",
          "--require-gpu",
          preset === "fast" ? "--box-uv" : "--xatlas",
          "--threads",
          threadsStr,
          "--steps",
          stepCount,
          "--atlas",
          preset === "fast" ? "1024" : preset === "normal" ? "1536" : "2048",
          "--webp",
          "on",
        ];
        // F16 Tensor Cores give 2.5x-3.5x speedup on fast/normal/high; ultra keeps full F32 attention
        if (preset !== "ultra") args.push("--fa-fast");
        if (useSched) args.push("--sched", "off");
        if (preset === "ultra" && use1024) {
          args.push("--tex-res", "1024");
        } else {
          args.push("--tex-res", "512");
        }
        if (preset === "high" && use1024)
          args.push("--max-tokens", "32768");
        const seedNum = Number.parseInt(data.seed, 10);
        if (Number.isFinite(seedNum) && seedNum > 0)
          args.push("--seed", String(seedNum));
        // Subtle guidance avoids bloated shoulders & over-cooked geometry
        if (data.guidance === "sharp") args.push("--gss", "7.8", "--gsh", "8.0");
        else if (data.guidance === "max")
          args.push("--gss", "8.4", "--gsh", "8.8");
        return { args, use1024 };
      };

      if (engine === "hybrid") {
        if (!hasGpuEng && !hasCpuEng) {
          throw Error(
            "Hibrit mod için en az bir 3D motoru (GPU veya CPU) kurulu olmalıdır.\n\nSol paneldeki '⬇ CPU Kur' veya '⬇ GPU Kur' düğmeleriyle kurulum yap.",
          );
        }
        if (hasGpuEng && hasCpuEng && freemem() < 5 * 1024 ** 3) {
          throw Error("Şu an iki model için yeterli boş bellek yok. Ekran kartını tek başına seç veya diğer uygulamaları kapatıp tekrar dene.");
        }
        if (hasGpuEng && hasCpuEng) {
          // TRUE SIMULTANEOUS GPU (TRELLIS.2 CUDA) + CPU (TripoSR Instant Preview)
          const gpuThreads = String(Math.max(2, Math.floor(totalThreads / 2)));
          const { args: trellisArgs, use1024 } = buildTrellisArgs(
            true,
            gpuThreads,
          );
          const draftRaw = join(dir, "draft-cpu.glb");
          const draftReady = join(dir, "draft-ready.glb");
          const draftArgs = [
            "object",
            img,
            "-o",
            draftRaw,
            "--provider",
            "cpu",
            "--models",
            tripoDir,
            "--resolution",
            preset === "fast" ? "128" : "192",
            "--step",
            "2",
            "--smooth",
            "1",
          ];
          if (prep.preMatted) draftArgs.push("--keep-background");

          job.hybrid = true;
          job.gpuStage = use1024
            ? "TRELLIS.2 GPU · 1024 PBR başlıyor"
            : "TRELLIS.2 GPU · 2K PBR başlıyor";
          job.gpuPercent = 10;
          job.cpuStage = "TripoSR CPU · Hızlı önizleme başlıyor";
          job.cpuPercent = 12;
          job.stage =
            "Hibrit · GPU PBR + CPU hızlı önizleme eşzamanlı çalışıyor";

          const cpuTask = run(modeladoExe, draftArgs, dir, true, "cpu")
            .then(async () => {
              if (cancelledJob) return;
              job.cpuStage = "CPU önizleme optimize ediliyor";
              job.cpuPercent = 94;
              await optimize(draftRaw, draftReady, 16000, {
                enhanceTextures: false,
              });
              if (cancelledJob) return;
              const draftFile = id + "-Taslak.glb";
              fs.copyFileSync(
                draftReady,
                join(assets, draftFile),
                fs.constants.COPYFILE_EXCL,
              );
              job.previewFile = draftFile;
              job.cpuStage = "CPU önizleme hazır! (GPU PBR devam ediyor)";
              job.cpuPercent = 100;
            })
            .catch(() => {
              if (!cancelledJob) {
                job.cpuStage = "CPU taslağı atlandı · GPU devam ediyor";
                job.cpuPercent = 100;
              }
            });

          const gpuTask = run(trellisExe, trellisArgs, dir, true, "gpu").then(
            () => {
              fs.rmSync(join(dir, "base.ply"), { force: true });
              job.gpuStage = "GPU PBR tamamlandı · Son işleme geçiliyor";
              job.gpuPercent = 86;
            },
          );

          try{ await gpuTask; } finally {
            // Stop only this job's optional draft if the final result arrived first.
            killActiveChildren(); await cpuTask;
          }
        } else if (hasGpuEng) {
          const { args: trellisArgs, use1024 } = buildTrellisArgs(
            true,
            threadCount,
          );
          job.hybrid = true;
          job.gpuStage = use1024
            ? "TRELLIS.2 Hibrit (GPU+CPU sched) · 1024 hazırlanıyor"
            : "TRELLIS.2 Hibrit (GPU+CPU sched) hazırlanıyor";
          job.cpuStage =
            "CPU yardımcı iş parçacıkları aktif (" + threadCount + ")";
          job.cpuPercent = 50;
          await run(trellisExe, trellisArgs, dir, true, "gpu");
          fs.rmSync(join(dir, "base.ply"), { force: true });
        } else {
          job.stage = "TripoSR CPU (tüm çekirdekler) hazırlanıyor";
          const modeladoArgs = [
            "object",
            img,
            "-o",
            glb,
            "--provider",
            "cpu",
            "--models",
            tripoDir,
            "--resolution",
            "256",
            "--step",
            "2",
            "--smooth",
            "2",
          ];
          if (prep.preMatted) modeladoArgs.push("--keep-background");
          await run(modeladoExe, modeladoArgs, dir, true, "cpu");
        }
      } else if (engine === "gpu") {
        if (!hasGpuEng) {
          throw Error(
            "TRELLIS.2 GPU motoru henüz kurulu değil.\n\nSol paneldeki '⬇ GPU Kur (~19 GB)' düğmesine tıklayıp kur (veya kuruluysa TripoSR CPU motorunu seç).",
          );
        }
        const { args: trellisArgs, use1024 } = buildTrellisArgs(
          false,
          threadCount,
        );
        job.stage = use1024
          ? "TRELLIS.2 · 1024 Hızlı Netlik GPU hazırlanıyor"
          : "TRELLIS.2 · Hızlı GPU hazırlanıyor";
        await run(trellisExe, trellisArgs, dir, true, "gpu");
        fs.rmSync(join(dir, "base.ply"), { force: true });
      } else {
        if (!hasCpuEng) {
          throw Error(
            "TripoSR CPU motoru henüz kurulu değil.\n\nGörselden 3D üretmek için '⬇ CPU Kur (~2 GB)' veya '⬇ GPU Kur (~19 GB)' düğmesine tıkla. (Logo/Yazı ve hazır GLB işlemleri kurulum gerekmeden çalışır.)",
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
          preset === "fast" ? "192" : preset === "normal" ? "256" : preset === "high" ? "320" : "384",
          "--step",
          preset === "fast" ? "2" : "1",
          "--smooth",
          "2",
        ];
        if (prep.preMatted) modeladoArgs.push("--keep-background");
        await run(modeladoExe, modeladoArgs, dir, true, "cpu");
      }

      if (cancelledJob) throw Error("Üretim iptal edildi.");
      if (cacheKey) {
        writeCachedGlbAtomic(cacheDir, cacheKey, glb, () => cancelledJob);
      }
    }
  } else fs.copyFileSync(model(source), glb);

  if (cancelledJob) throw Error("Üretim iptal edildi.");

  const autoWebKb = Boolean(data.autoWebKb) && mode !== "original" && mode !== "skeleton";
  const saveCompactAsset = async (srcPath, fileName, opts = {}) => {
    const dstPath = join(assets, fileName);
    try {
      await packCompactGlb(srcPath, dstPath, opts);
    } catch {
      fs.copyFileSync(srcPath, dstPath, fs.constants.COPYFILE_EXCL);
    }
  };

  const postProcess = async () => {

  const rawBudget = Number(data.budget);
  const budget = [8000, 12000, 24000, 48000, 64000, 120000, 0].includes(rawBudget)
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
      await saveCompactAsset(cleanOrig, origFile, { maxColorSize: 1536, webpQuality: 90 });
      let propsFile;
      if (sp.propsWritten && fs.existsSync(propsOut)) {
        propsFile = id + "-Props.glb";
        await saveCompactAsset(propsOut, propsFile, { maxColorSize: 1024, webpQuality: 86 });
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
    job.stage = "Orijinal model sıkıştırılmış net biçimde kaydediliyor";
    const origFile = id + "-Original.glb";
    await saveCompactAsset(glb, origFile, { maxColorSize: 1536, webpQuality: 90 });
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

  // 3. Both: Compact Original + Adapted rig + Separate Skeleton-only GLB (+ optional detached Props GLB)
  if (mode === "both") {
    const origFile = id + "-Original.glb";
    if (!fromImage) fs.copyFileSync(glb, join(assets, origFile), fs.constants.COPYFILE_EXCL);
    else await saveCompactAsset(glb, origFile, { maxColorSize: 1536, webpQuality: 90 });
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
    await optimize(glb, light, budget, { enhanceTextures: !autoWebKb });
    if (cancelledJob) throw Error("Üretim iptal edildi.");
    job.stage =
      propMode === "remove" || propMode === "detach"
        ? "El/sırt eşyaları ayrılıyor ve iskelet hazırlanıyor"
        : "Uyarlanmış iskelet, 10 hareket ve ayrı iskelet üretiliyor";
    job.percent = 92;
    const res = await rig(light, out, {
      trimFloor: Boolean(data.trimFloor),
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
    await saveCompactAsset(out, rigFile, { maxColorSize: 1024, webpQuality: 86 });
    fs.copyFileSync(
      skelOut,
      join(assets, skelFile),
      fs.constants.COPYFILE_EXCL,
    );
    let propsFile;
    if (res.propsWritten && fs.existsSync(propsOut)) {
      propsFile = id + "-Props.glb";
      await saveCompactAsset(propsOut, propsFile, { maxColorSize: 1024, webpQuality: 86 });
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
      info:res.floorTriangles ? "Ayaklardan kopuk zemin parçaları hareketli kopyadan çıkarıldı." : info,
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
    await optimize(glb, light, budget, { enhanceTextures: !autoWebKb });
    if (cancelledJob) throw Error("Üretim iptal edildi.");
    job.stage =
      propMode === "remove" || propMode === "detach"
        ? "El/sırt eşyaları ayrılıyor ve 10 hareket ekleniyor"
        : "İskelet ve 10 hareket ekleniyor";
    job.percent = 92;
    const res = await rig(light, out, {
      trimFloor: Boolean(data.trimFloor),
      propLock,
      propMode,
      jointAdjust,
      mixamo,
      propsDst: propMode === "detach" ? propsOut : null,
      keepOriginalOnUnreliable: false,
    });
    const origFile = id + "-Original.glb";
    await saveCompactAsset(glb, origFile, { maxColorSize: 1536, webpQuality: 90 });
    if (res.skipped) {
      return {
        file: origFile,
        variants: { original: origFile },
        warning: res.warning,
      };
    }
    const rigFile = id + ".glb";
    await saveCompactAsset(out, rigFile, { maxColorSize: 1024, webpQuality: 86 });
    let propsFile;
    if (res.propsWritten && fs.existsSync(propsOut)) {
      propsFile = id + "-Props.glb";
      await saveCompactAsset(propsOut, propsFile, { maxColorSize: 1024, webpQuality: 86 });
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
    if (cancelledJob) throw Error("Üretim iptal edildi.");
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
    await saveCompactAsset(out, file, { maxColorSize: 1024, webpQuality: 86 });
    await saveCompactAsset(glb, origFile, { maxColorSize: 1536, webpQuality: 90 });
    return { file, variants: { original: origFile, rigged: file } };
  }

  // 6. Static categories (object, building, gear, accessory) — compact KB-first output
  job.stage = "Oyun için sadeleştiriliyor ve sıkıştırılıyor";
  await optimize(glb, light, budget, { enhanceTextures: !autoWebKb });
  if (cancelledJob) throw Error("Üretim iptal edildi.");
  fs.copyFileSync(light, out);
  const file = id + ".glb";
  await saveCompactAsset(out, file, { maxColorSize: 1024, webpQuality: 86 });
  return { file };
  };

  const result = await postProcess();
  if (autoWebKb && result?.file && !result.warning && fs.existsSync(join(assets, result.file))) {
    try {
      job.stage = "Web oyunu için KB sürümü sıkıştırılıyor";
      job.percent = 96;
      const kbStem = result.file.replace(/\.glb$/i, "");
      const kbFile = kbStem + "-Game-WebKB.glb";
      const kbDst = join(assets, kbFile);
      // Use raw uncompressed `out` when available to avoid double-WebP generation loss & save ~3s!
      const kbSrc = fs.existsSync(out) ? out : join(assets, result.file);
      const limit=[200,300,500,850].includes(+data.targetMaxKB)?+data.targetMaxKB:300;
      const kbInfo = await gameCopy(kbSrc, kbDst, limit<=300?"micro":"webkb", {targetMaxKB:limit});
      const kbSizeText = kbInfo.afterBytes >= 1e6
        ? (kbInfo.afterBytes / 1e6).toFixed(2) + " MB"
        : Math.round(kbInfo.afterBytes / 1e3) + " KB";
      const prevInfo = result.info ? result.info + " · " : "";
      return {
        ...result,
        file: kbFile,
        fullFile: result.file,
        variants: { ...(result.variants || {}), webkb: kbFile, full: result.file },
        info: prevInfo + (kbInfo.afterBytes>limit*1000 ? "Hedef aşıldı. Kopya " : "Oyun kopyası hazır · ") + kbSizeText,
        kbInfo,
        cacheHit,
      };
    } catch {
      // If KB pass fails for any reason, still return the full model cleanly
    }
  }
  return { ...result, cacheHit };
  } finally {
    // Always clean up per-job intermediate directory & bound _cache LRU so runs/ stays lightweight
    fs.rmSync(dir, { recursive: true, force: true });
    pruneCacheDir(cacheDir);
  }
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
            version: "1.0.0",
            license: "MIT",
            repo: "https://github.com/jesraus/OEMK",
            installDoc: readDocText("KURULUM.md"),
            sourcesDoc: readDocText("KAYNAKLAR.md"),
          });
        }
        case "bgremove": {
          if (job.busy) throw Error("Üretim sürerken arka plan silinemez.");
          const match = String(data.image || "").match(
            /^data:image\/(png|jpeg|webp);base64,/,
          );
          if (!match) throw Error("PNG, JPEG veya WebP görseli gerekli.");
          const rawBuf = Buffer.from(data.image.slice(match[0].length), "base64");
          const t0 = Date.now();
          const res = await removeBackgroundBuffer(rawBuf, {
            trimFloor: Boolean(data.trimFloor),
            reselect: true,
            forceAi: Boolean(data.forceAi),
            fastCpu: Boolean(data.fastCpu),
            runFn: run,
            trellisExe: resolve("engines/trellis/trellis-cli.exe"),
            modelsDir: resolve("engines/trellis-models"),
            runDir,
            threads: Math.max(2, cpus().length),
            erodePx: Number(data.erodePx) || 0,
            tolerance: Number(data.tolerance) || 54,
            preferCpu: Boolean(data.preferCpu),
          });
          return send({
            image: "data:image/png;base64," + res.buffer.toString("base64"),
            elapsedMs: Date.now() - t0,
            method: res.method,
            floorPixels: res.floorPixels,
            islandsRemoved: res.islandsRemoved,
            holesFilled: res.holesFilled,
          });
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
          const tmpPbr = join(runDir, "_pbr_" + Date.now().toString(36) + ".glb");
          try {
            await io.write(tmpPbr, doc);
            await packCompactGlb(tmpPbr, join(assets, outFile), {
              maxColorSize: 1536,
              webpQuality: 88,
            });
          } finally {
            fs.rmSync(tmpPbr, { force: true });
          }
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
        case "gamecopy": {
          if (job.busy)
            throw Error("Üretim sürerken oyun kopyası oluşturulamaz.");
          const srcName = String(data.file || "");
          const srcPath = model(srcName);
          const cfg = resolveGameProfile(data.profile);
          const stem =
            srcName
              .replace(/-Game-(Micro|WebKB|Mobile|Web|Hero)(-\d+)?\.glb$/i, "")
              .replace(/\.glb$/i, "")
              .slice(0, 48) || "Model";
          const tmpOut = join(
            runDir,
            "_gc_" +
              Date.now().toString(36) +
              "_" +
              randomBytes(4).toString("hex") +
              ".glb",
          );
          try {
            const info = await gameCopy(srcPath, tmpOut, cfg.name, {
              targetMaxKB: Number(data.targetMaxKB) || 0,
            });
            let outFile = `${stem}-Game-${cfg.label}.glb`;
            let n = 1;
            while (true) {
              while (
                fs.existsSync(join(assets, outFile)) ||
                PROTECTED_ASSETS.has(outFile)
              ) {
                outFile = `${stem}-Game-${cfg.label}-${++n}.glb`;
              }
              try {
                fs.copyFileSync(
                  tmpOut,
                  join(assets, outFile),
                  fs.constants.COPYFILE_EXCL,
                );
                break;
              } catch (err) {
                if (err && err.code === "EEXIST") {
                  outFile = `${stem}-Game-${cfg.label}-${++n}.glb`;
                  continue;
                }
                throw err;
              }
            }
            return send({
              file: outFile,
              profile: info.profile,
              beforeBytes: info.beforeBytes,
              afterBytes: info.afterBytes,
              beforeFaces: info.beforeFaces,
              afterFaces: info.afterFaces,
              ms: info.ms,
            });
          } finally {
            fs.rmSync(tmpOut, { force: true });
          }
        }
        case "repair": {
          if (job.busy) throw Error("Üretim sürerken model onarılamaz.");
          const srcName = String(data.file || "");
          const srcPath = model(srcName);
          const stem =
            srcName
              .replace(/-Fixed(-\d+)?\.glb$/i, "")
              .replace(/\.glb$/i, "")
              .slice(0, 48) || "Model";
          const tmpOut = join(
            runDir,
            "_fix_" + Date.now().toString(36) + "_" + randomBytes(3).toString("hex") + ".glb",
          );
          try {
            const info = await repairGlb(srcPath, tmpOut, {
              groundCenter: data.groundCenter !== false,
              rotateYDeg: Number(data.rotateYDeg) || 0,
            });
            let outFile = `${stem}-Fixed.glb`;
            let n = 1;
            while (fs.existsSync(join(assets, outFile)) || PROTECTED_ASSETS.has(outFile)) {
              outFile = `${stem}-Fixed-${++n}.glb`;
            }
            fs.copyFileSync(tmpOut, join(assets, outFile), fs.constants.COPYFILE_EXCL);
            return send({
              file: outFile,
              files: active(),
              ...info,
            });
          } finally {
            fs.rmSync(tmpOut, { force: true });
          }
        }
        case "cache-clear": {
          if (job.busy) throw Error("Üretim sürerken önbellek temizlenemez.");
          let freed = 0;
          const measureAndClean = (dirPath) => {
            if (!fs.existsSync(dirPath)) return;
            for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
              const full = join(dirPath, entry.name);
              if (entry.isDirectory()) {
                measureAndClean(full);
                if (full !== cacheDir) {
                  try { fs.rmSync(full, { recursive: true, force: true }); } catch {}
                }
              } else {
                try {
                  freed += fs.statSync(full).size;
                  fs.rmSync(full, { force: true });
                } catch {}
              }
            }
          };
          measureAndClean(runDir);
          fs.mkdirSync(cacheDir, { recursive: true });
          return send({ ok: true, freedMB: +(freed / 1024 / 1024).toFixed(1) });
        }
        case "cancel":
          if (!job.busy) return send({ ok: true });
          cancelledJob = true;
          job.stage = "İptal ediliyor…";
          killActiveChildren();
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
        case "verify": {
          const exe = resolve("../OEMK.cmd");
          if (!fs.existsSync(exe)) throw Error("Bu klasörde OEMK.cmd bulunamadı.");
          const sha = createHash("sha256").update(fs.readFileSync(exe)).digest("hex");
          return send({sha,freeGB: (freemem()/1024**3).toFixed(1)});
        }
        case "hardware":
          if (data.refresh || !scanned) scanned = scan();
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
          const mode=data.mode;
          if(job.busy)throw Error("Önce devam eden işlemin bitmesini bekle.");
          if(!["cpu","gpu"].includes(mode))throw Error("Bir yöntem seç.");
          if(availability()[mode])return send({ready:true});
          const disk=fs.statfsSync(".");
          if(disk.bavail*disk.bsize < (mode==="cpu"?3:20)*1024**3)throw Error("İndirme için yeterli boş disk alanı yok.");
          cancelledJob=false;
          job={busy:true,install:mode,stage:"İndirme başlıyor",percent:2,start:Date.now()};
          installEngine(mode,run,(stage,percent)=>Object.assign(job,{stage,percent}),()=>cancelledJob)
           .then(()=>job={busy:false,installed:mode})
           .catch(e=>job={busy:false,cancelled:cancelledJob,error:cancelledJob?"":"İndirme tamamlanmadı. Bağlantını kontrol et ve tekrar dene. "+e.message.slice(-180)});
          return send({started:true});
        }
        case "state": {
          const {cpu:hasCpu,gpu:hasGpu}=availability();
          if (data.progressOnly && job.busy && !job.previewFile) return send({ job });
          const entries = assetIndex();
          const list = entries.map(e=>e.name);
          const fileSizes = Object.fromEntries(entries.map(e => [e.name, e.stat.size]));
          return send({
            job,
            projects: projects(),
            files: list,
            fileSizes,
            protected: [...PROTECTED_ASSETS],
            blender: fs.existsSync(blend) ? blenderInfo.version || "Hazır" : "",
            cpu: hasCpu,
            gpu: hasGpu,
            hybrid: hasCpu && hasGpu,
            birefnet:
              fs.existsSync("engines/trellis/trellis-cli.exe") &&
              fs.existsSync("engines/trellis-models/birefnet.gguf"),
            skin: fs.existsSync("engines/skin/runtime/bin/skintokens-cli"),
          });
        }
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
                  fullFile: result.fullFile || "",
                  kbInfo: result.kbInfo || null,
                  variants: result.variants || null,
                  warning: result.warning || "",
                  info: job.fallback || result.info || "",
                  cacheHit: Boolean(result.cacheHit),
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
                  cacheHit: false,
                  start: job.start,
                }),
            );
          return send(job);
        case "add": {
          let dir = await run("powershell.exe",["-NoProfile","-STA","-File",resolve("folder.ps1")]);
          if (dir) addProject(dir);
          return send({ dir });
        }
        case "export":
        case "small-glb": {
          if(job.busy)throw Error("Önce devam eden işlemin bitmesini bekle.");
          const src=model(data.file);
          const target=[200,300,500,850].includes(+data.targetMaxKB)? +data.targetMaxKB:300;
          const original=fs.statSync(src).size;
          let dest=src;
          if(data.compact!==false && original>target*1000) {
            const key=createHash("sha256").update(fs.readFileSync(src)).update("three-v2-"+target).digest("hex");
            dest=join(runDir,"_three",key,data.file);
            if(!fs.existsSync(dest)){
              await gameCopy(src,dest,target<=300?"micro":"webkb",{targetMaxKB:target});
              if(fs.statSync(dest).size>target*1000 && target>300){
                const other=dest+".tmp.glb";
                await gameCopy(src,other,"micro",{targetMaxKB:target});
                if(fs.statSync(other).size<fs.statSync(dest).size)fs.renameSync(other,dest);
                else fs.unlinkSync(other);
              }
            }
          }
          const bytes=fs.statSync(dest).size;
          if(data.compact!==false && bytes>target*1000)
            throw Error("Bu model "+Math.ceil(bytes/1000)+" KB’a indi. "+target+" KB sınırı aşılacağı için aktarılmadı. Daha yüksek bir sınır seç.");
          if(route==="/api/small-glb")return send(fs.readFileSync(dest),200,"model/gltf-binary");
          return send({...transfer(dest,data.project),bytes,original});
        }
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
function showStudio(){
   last = Date.now();
   console.log(origin);
   const edge=join(process.env["ProgramFiles(x86)"]||"C:/Program Files (x86)","Microsoft/Edge/Application/msedge.exe");
   const setup=fs.existsSync(edge)?[edge,["--app="+origin,"--window-size=1440,930"]]:["explorer.exe",[origin]];
   const browser=spawn(...setup,{detached:true,stdio:"ignore"});
   browser.on("error",()=>console.log(origin)); browser.unref();
}
function startStudio(){
 server.listen(port, "127.0.0.1",()=>{
   port=server.address().port;
   origin="http://127.0.0.1:"+port;
   if(desktop) showStudio();
 });
}
if (desktop) {
 // A second click asks the already running local process to open its own address.
 // No URL, token, command or model path is exchanged over the pipe.
 const pipe = "\\\\.\\pipe\\oemk-" + createHash("sha256").update(process.cwd().toLowerCase()).digest("hex").slice(0,24);
 const instance=net.createServer(socket=>{
   socket.on("error",()=>{});
   if (port && Date.now()-lastOpened>1800) {lastOpened=Date.now();showStudio()}
   socket.end();
 });
 let lastOpened=Date.now();
 instance.on("error",err=>{
   if(err.code!=="EADDRINUSE") throw err;
   const request=net.connect(pipe);
   request.once("error",()=>{console.error("OEMK zaten açık. Açık pencereyi kontrol et.");process.exitCode=1});
   request.setTimeout(2000,()=>request.destroy());
   request.resume();
 });
 instance.listen(pipe,startStudio);
} else startStudio();
setInterval(() => {
  if (!job.busy && Date.now() - last > 180000) process.exit(0);
}, 20000).unref();
