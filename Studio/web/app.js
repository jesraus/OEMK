import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
const $ = (s) => document.getElementById(s);
async function api(name, data = {}) {
  const r = await fetch("/api/" + name, {
    method: "POST",
    headers: {
      "X-OEMK": document.querySelector("meta[name=token]").content,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
  const result = await r.json();
  if (!r.ok)
    throw Error(result.error || "Bağlantı kesildi. OEMK’yi yeniden aç.");
  return result;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function dialog(title, body, code = "", wide = false) {
  $("dialog").classList.toggle("wide", wide);
  $("analysis").replaceChildren();
  $("dtitle").textContent = title;
  $("dbody").textContent = body;
  $("code").textContent = code;
  $("copy").hidden = $("code").hidden = !code;
  $("dialog").showModal();
}
window.addEventListener("unhandledrejection", (e) =>
  dialog("İşlem tamamlanamadı", e.reason.message),
);
$("close").onclick = () => $("dialog").close();
$("copy").onclick = async () => {
  await navigator.clipboard.writeText($("code").textContent);
  $("copy").textContent = "Kopyalandı";
  setTimeout(() => ($("copy").textContent = "Kodu kopyala"), 1700);
};
$("help").onclick = () =>
  dialog(
    "OEMK nasıl kullanılır?",
    "1. Arka planı sade, tek karakterli bir görsel seç. İnsansı karakter için baş, kollar ve ayaklar tam görünmeli.\\n\\n2. TripoSR hızlı taslak, TRELLIS.2 dokulu model üretir. Hazır hareketler için İnsansı seç. SkinTokens deneysel iskelet kurar, hazır yürüyüş içermez ve UV dokularını korumayabilir. Orijinal model runs içinde saklanır.\\n\\n3. Ürettikten sonra hareketleri ve tel kafesi incele. Fareyle döndür, tekerlekle yaklaş. İskeleti düzeltmek için Blender’da aç.\\n\\n4. Three.js projesinin ana klasörünü bir kez ekle. Aktar düğmesi GLB ve yükleyici modülünü kopyalar. Oyunun sahnesinde görünmesi için verilen kodu sahnene bağla. İlk deneme için Deneme sahnesini kullan.\\n\\nTüm üretimler bilgisayarında kalır.".replaceAll(
      "\\n",
      "\n",
    ),
  );
let toastId;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastId);
  toastId = setTimeout(() => ($("toast").hidden = true), 3300);
}
let machine = {},
  state = {},
  sharp = 0;
function fit(index) {
  const ram = machine.ram || 0,
    gpu = machine.vram || 0,
    c = machine.cores || 0;
  if (!c || !ram) return "—";
  const rate = (val, min) => Math.min(1, val / min);
  const score =
    index === 1
      ? 0.65 * rate(gpu, 8) + 0.35 * rate(ram, 16)
      : 0.55 * rate(c, index === 3 ? 8 : 4) +
        0.45 * rate(ram, index === 3 ? 16 : 8);
  return "%" + Math.round(100 * score);
}
function info() {
  const hw = machine;
  $("machine").textContent = hw.cpu
    ? [
        hw.cpu.split(" with")[0],
        hw.cores + " çekirdek",
        (hw.installed || Math.round(hw.ram)) + " GB RAM",
        (hw.gpu || "GPU yok")
          .replace("NVIDIA GeForce ", "")
          .replace(" Laptop GPU", "") +
          " · " +
          hw.vram +
          " GB",
      ].join("    /    ")
    : "Donanım bilgisi alınamadı · Tekrar tara";
  $("rating").textContent =
    "Kaynak netliği %" +
    sharp +
    "   ·   " +
    ($("engine").value === "base"
      ? "Yerel GLB"
      : "Uyum " + fit($("engine").value === "gpu" ? 1 : 0));
}
function measure() {
  const img = $("preview"),
    c = document.createElement("canvas");
  c.width = c.height = 420;
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0, 420, 420);
  const pix = ctx.getImageData(0, 0, 420, 420).data,
    gray = (i) => 0.299 * pix[i] + 0.587 * pix[i + 1] + 0.114 * pix[i + 2];
  let total = 0,
    count = 0;
  for (let y = 1; y < 419; y++)
    for (let x = 1; x < 419; x++) {
      const i = 4 * (y * 420 + x);
      if ([i, i - 4, i + 4, i - 1680, i + 1680].some((j) => pix[j + 3] < 180))
        continue;
      const v =
        4 * gray(i) -
        gray(i - 4) -
        gray(i + 4) -
        gray(i - 1680) -
        gray(i + 1680);
      total += v * v;
      count++;
    }
  sharp = Math.round(
    100 * (1 - Math.exp(-Math.sqrt(total / Math.max(1, count)) / 22)),
  );
  info();
}
$("preview").onload = measure;
if ($("preview").complete) measure();
async function hardware(refresh = false) {
  machine = await api("hardware", { refresh });
  info();
}
$("machine").onclick = async () => {
  await hardware(true);
  const h = machine;
  dialog(
    "Bilgisayarım",
    h.cpu
      ? [
          h.os,
          h.cpu,
          h.cores + " çekirdek · " + h.threads + " iş parçacığı",
          h.gpu || "NVIDIA bulunamadı",
          h.vram + " GB VRAM · " + h.vfree + " GB boş",
          h.ram + " GB kullanılabilir RAM · " + h.free + " GB boş",
          h.disk + " GB boş disk alanı",
          "Bu bilgiler yerel olarak okunur.",
        ].join("\n")
      : "Donanım okunamadı. Windows donanım sorgusunu kontrol et.",
  );
};
function compare() {
  dialog(
    "Motorları karşılaştır",
    "Kaynak görsel netlik puanı  %" +
      sharp +
      "  ·  Sonuç kalitesi ancak üretimden sonra görülebilir.",
    "",
    true,
  );
  const box = $("analysis"),
    row = (text, tag = "p") => {
      let p = document.createElement(tag);
      p.textContent = text;
      box.append(p);
      return p;
    };
  const samples = row("", "div");
  samples.className = "samples";
  for (const [id, label] of [
    ["cpu", "TripoSR · 27,8 sn\n24.000 üçgen"],
    ["gpu", "TRELLIS.2 · 102,2 sn\n35.996 üçgen"],
  ]) {
    const entry = document.createElement("div"),
      im = new Image(),
      caption = document.createElement("span");
    im.src = "/" + id + ".png";
    caption.textContent = label;
    entry.append(im, caption);
    samples.append(entry);
  }
  row(
    "Atlas örneği • Ryzen 9 8940HX ve RTX 5060 Laptop üzerinde ham üretim süreleri ve sadeleştirilmiş sonuçlar.",
  );
  const list = [
    [
      "TripoSR",
      "İşlemci ağırlıklı",
      "256 / 384",
      "Köşe renkleri",
      "cpu",
      state.cpu,
    ],
    ["TRELLIS.2", "GPU ve RAM", "512 · 1K", "PBR kaplama", "gpu", state.gpu],
    ["OEMK İnsansı", "İşlemci · hafif", "19 kemik", "5 hareket", "human", true],
    [
      "SkinTokens",
      "İşlemci ve RAM",
      "Otomatik",
      "İskelet · deneysel",
      "skin",
      state.skin,
    ],
  ];
  list.forEach(([name, load, level, desc, val, ok], i) => {
    if (i === 0 || i === 2)
      row(i === 0 ? "Görselden modele" : "İskelet ve animasyon", "h3");
    const div = row("", "div");
    div.className = "compare";
    [name, load + "\nUyum " + fit(i), level, desc].forEach((s, j) => {
      const a = document.createElement(j === 0 ? "b" : "span");
      a.textContent = s;
      div.append(a);
    });
    const b = document.createElement("button");
    b.disabled = !ok;
    b.textContent = ok ? "Seç" : "Eksik";
    b.onclick = () => {
      $(i < 2 ? "engine" : "mode").value = val;
      settings();
      $("dialog").close();
    };
    div.append(b);
  });
  row(
    "Her yol GLB ile Three.js ve Blender’a aktarılır. Blender 5.2 ve Rigger ile .blend dosyası oluşturabilirsin.",
  );
  row(
    "Uyum tahmini, başarı olasılığı değildir. OEMK hedefleri işlemci ve RAM için 4 çekirdek / 8 GB, SkinTokens için 8 çekirdek / 16 GB (%55 / %45). TRELLIS için 8 GB VRAM / 16 GB RAM (%65 / %35). Her bileşen en çok %100 sayılır. Boş bellek anlık değişir.",
  );
  row(
    "Netlik, görselin 420 px örneğindeki kenar kontrastından hesaplanan 0–100 arası göreli puandır. Detaylı desenler puanı artırabilir.",
  );
}
$("compare").onclick = compare;
function settings() {
  let gpu = $("engine").value === "gpu",
    skin = $("mode").value === "skin";
  $("qualityLabel").hidden = $("engine").value !== "cpu";
  $("hint").textContent = skin
    ? "Deneysel iskelet. Hazır klip yok. UV dokuları kaybolabilir."
    : $("mode").value === "human"
      ? "Önden, ayakta ve kolları açık karakterler için."
      : "Aksesuar, yapı ve diğer sabit nesneler için.";
  if (gpu)
    $("hint").textContent = "GPU · 512 / 1K doku. " + $("hint").textContent;
  $("make").textContent =
    $("engine").value === "base" ? "Açık modeli işle" : "✦  Model üret";
  info();
}
$("engine").onchange = $("mode").onchange = settings;
function read(blob) {
  return new Promise((yes, no) => {
    let r = new FileReader();
    r.onload = () => yes(r.result);
    r.onerror = no;
    r.readAsDataURL(blob);
  });
}
async function upload(f) {
  if (!f) return;
  if (!["image/jpeg", "image/png"].includes(f.type) || f.size > 16 * 1024 ** 2)
    return dialog(
      "Görsel seç",
      "En fazla 16 MB boyutunda bir PNG veya JPG seç.",
    );
  const src = await read(f),
    test = new Image();
  test.src = src;
  await test.decode();
  $("preview").src = src;
  $("label").textContent = "Görseli değiştir";
  $("example").textContent = f.name.slice(0, 22);
  $("name").value = f.name.replace(/\.[^.]+$/, "").slice(0, 36);
  if ($("engine").value === "base") $("engine").value = "cpu";
  settings();
}
$("upload").onchange = (e) => upload(e.target.files[0]);
$("drop").ondragover = (e) => e.preventDefault();
$("drop").ondrop = (e) => {
  e.preventDefault();
  upload(e.dataTransfer.files[0]);
};
const view = $("view"),
  renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.8));
view.prepend(renderer.domElement);
const world = new T.Scene(),
  cam = new T.PerspectiveCamera(32, 1, 0.01, 60),
  controls = new OrbitControls(cam, renderer.domElement);
controls.enableDamping = true;
controls.autoRotateSpeed = 2;
controls.maxDistance = 11;
controls.minDistance = 0.45;
controls.maxPolarAngle = Math.PI * 0.83;
renderer.toneMapping = T.NeutralToneMapping;
renderer.toneMappingExposure = 0.98;
const env = new RoomEnvironment(),
  pm = new T.PMREMGenerator(renderer);
world.environment = pm.fromScene(env, 0.04).texture;
world.environmentIntensity = 0.48;
env.dispose();
pm.dispose();
world.add(new T.HemisphereLight(0xffffff, 0xffebdd, 0.86));
const key = new T.DirectionalLight(0xfff5eb, 1.23);
key.position.set(3, 5, 4);
world.add(key);
const grid = new T.GridHelper(20, 100, 0x62b2be, 0x70adc1);
grid.material.transparent = true;
grid.material.opacity = 0.22;
world.add(grid);
const c = document.createElement("canvas");
c.width = c.height = 256;
const cc = c.getContext("2d"),
  g = cc.createRadialGradient(128, 128, 3, 128, 128, 128);
g.addColorStop(0, "#19354477");
g.addColorStop(1, "#19354400");
cc.fillStyle = g;
cc.fillRect(0, 0, 256, 256);
let shade = new T.Mesh(
  new T.PlaneGeometry(1.85, 1.05),
  new T.MeshBasicMaterial({
    map: new T.CanvasTexture(c),
    transparent: true,
    depthWrite: false,
  }),
);
shade.rotation.x = -Math.PI / 2;
shade.position.y = 0.003;
world.add(shade);
let current,
  mixer,
  action,
  helper,
  clips = [],
  playing = true,
  loadId = 0,
  selected = "";
const tr = {
  Idle: "Bekle",
  Walk: "Yürü",
  Run: "Koş",
  Wave: "Selamla",
  Attack: "Saldır",
};
function reset() {
  controls.target.set(0, 0.87, 0);
  cam.position.set(0.62, 1.28, 4.42);
  controls.update();
}
$("reset").onclick = reset;
reset();
new ResizeObserver(() => {
  const w = view.clientWidth,
    h = view.clientHeight;
  cam.aspect = w / h;
  cam.updateProjectionMatrix();
  renderer.setSize(w, h);
}).observe(view);
function toggle(b, v) {
  $(b).classList.toggle("on", v);
}
$("bone").onclick = () => {
  if (helper) toggle("bone", (helper.visible = !helper.visible));
};
$("spin").onclick = () =>
  toggle("spin", (controls.autoRotate = !controls.autoRotate));
$("wire").onclick = () => {
  const on = $("wire").classList.toggle("on");
  current?.traverse((n) => {
    if (n.isMesh) n.material.wireframe = on;
  });
};
function pause(v) {
  playing = !v;
  $("play").textContent = playing ? "Ⅱ" : "▶";
  $("play").title = playing ? "Duraklat" : "Oynat";
}
$("play").onclick = () => pause(playing);
$("seek").oninput = () => {
  if (action) {
    pause(true);
    action.time = (action.getClip().duration * +$("seek").value) / 1000;
    mixer.update(0);
  }
};
const timer = new T.Timer();
timer.connect(document);
renderer.setAnimationLoop((t) => {
  timer.update(t);
  if (action && playing) mixer.update(Math.min(timer.getDelta(), 0.07));
  if (action) {
    $("seek").value = (action.time / action.getClip().duration) * 1000;
    $("elapsed").textContent = action.time.toFixed(2);
  }
  controls.update();
  renderer.render(world, cam);
});
function play(i) {
  if (!clips.length) return;
  mixer.stopAllAction();
  action = mixer.clipAction(clips[i]).reset().play();
  pause(false);
  $("total").textContent = clips[i].duration.toFixed(2);
  [...$("clips").children].forEach((b, k) => b.classList.toggle("on", k === i));
}
const labels = {
  "Atlas-Pro.glb": "Atlas · TRELLIS.2",
  "Atlas.glb": "Atlas · TripoSR",
  "Atlas-SkinTokens.glb": "Atlas · SkinTokens",
  "Atlas-TRELLIS.glb": "Atlas · GPU ham",
  "Atlas-CPU.glb": "Atlas · CPU ham",
  "Atlas-Light.glb": "Atlas · Hafif",
  "Atlas-PBR.glb": "Atlas · Dokulu",
};
async function load(name) {
  const id = ++loadId,
    url = "/assets/" + name;
  $("export").disabled = true;
  $("library").value = name;
  const buf = await (await fetch(url)).arrayBuffer(),
    res = await new GLTFLoader().parseAsync(buf, "");
  if (id !== loadId) return;
  if (current) {
    world.remove(current);
    current.traverse((o) => {
      if (o.isMesh) {
        o.geometry.dispose();
        for (const m of Object.values(o.material))
          if (m?.isTexture) m.dispose();
        o.material.dispose();
      }
    });
  }
  if (helper) {
    world.remove(helper);
    helper.dispose();
    helper = null;
  }
  selected = name;
  current = new T.Group();
  current.add(res.scene);
  const bounds = new T.Box3().setFromObject(current, true),
    size = bounds.getSize(new T.Vector3()),
    mid = bounds.getCenter(new T.Vector3()),
    scale = 1.72 / Math.max(size.y, size.x * 0.96, size.z * 0.82);
  current.scale.setScalar(scale);
  current.position.set(-mid.x * scale, -bounds.min.y * scale, -mid.z * scale);
  world.add(current);
  current.updateMatrixWorld(true);
  let faces = 0,
    bones = new Set();
  current.traverse((o) => {
    if (o.isMesh) {
      faces +=
        (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
      if (o.isSkinnedMesh) o.skeleton.bones.forEach((b) => bones.add(b));
    }
  });
  if (bones.size) {
    helper = new T.SkeletonHelper(current);
    helper.material.depthTest = false;
    helper.material.transparent = true;
    helper.renderOrder = 100;
    helper.visible = false;
    world.add(helper);
  }
  toggle("wire", false);
  toggle("bone", false);
  $("bone").disabled = !bones.size;
  reset();
  mixer = new T.AnimationMixer(current);
  action = null;
  clips = res.animations.filter((a) => a.duration > 0.05);
  $("clips").replaceChildren();
  $("play").disabled = $("seek").disabled = !clips.length;
  $("elapsed").textContent = $("total").textContent = "0.00";
  $("seek").value = 0;
  clips.forEach((clip, i) => {
    let b = document.createElement("button");
    b.textContent = tr[clip.name] || clip.name;
    b.onclick = () => play(i);
    $("clips").append(b);
  });
  if (!clips.length)
    $("clips").textContent = bones.size
      ? "İskelet hazır · Hareket eklenmedi"
      : "Sabit model";
  else play(0);
  $("title").textContent = labels[name] || name.split("-")[0];
  $("faces").textContent = faces.toLocaleString("tr");
  $("bones").textContent = bones.size;
  $("anims").textContent = clips.length;
  $("size").textContent = (buf.byteLength / 1e6).toFixed(2) + " MB";
  $("download").href = url;
  $("download").download = name;
  $("export").disabled = false;
}
$("library").onchange = () => load($("library").value);
function target() {
  const p = state.projects.find((v) => v.root === $("projects").value);
  $("dir").textContent = p?.dir || "";
}
$("projects").onchange = () => {
  localStorage.setItem("project", $("projects").value);
  target();
};
function sync(s) {
  state = s;
  $("library").replaceChildren(
    ...s.files.map((n) => new Option(labels[n] || n, n)),
  );
  if (s.files.includes(selected)) $("library").value = selected;
  $("projects").replaceChildren(
    ...s.projects.map((p) => new Option(p.name, p.root)),
  );
  const saved = localStorage.getItem("project");
  if (s.projects.some((p) => p.root === saved)) $("projects").value = saved;
  target();
  $("status").textContent =
    s.cpu && s.gpu && s.skin ? "Yerel motorlar hazır" : "Kurulumu kontrol et";
}
$("add").onclick = async () => {
  const { dir } = await api("add");
  if (dir) {
    localStorage.setItem("project", dir);
    sync(await api("state"));
    toast("Proje eklendi");
  }
};
$("export").onclick = async () => {
  const r = await api("export", {
    project: $("projects").value,
    file: selected,
  });
  dialog(
    "Three.js projesine aktarıldı",
    "GLB klasörü\n" +
      r.path +
      "\n\nYükleyici\n" +
      r.module +
      "\n\nİçe aktarma yolunu oyun dosyana göre düzenle. update çağrısını çizim döngüne koy.",
    r.code,
  );
};
$("folder").onclick = () => api("open", { file: selected });
$("blender").onclick = () => api("open", { file: selected, blender: true });
$("blend").onclick = async () => {
  const b = $("blend");
  b.disabled = true;
  b.textContent = "Blender hazırlanıyor…";
  try {
    const r = await api("blend", { file: selected });
    const a = document.createElement("a");
    a.href = r.url;
    a.download = r.url.split("/").at(-1);
    a.click();
    toast("Blender dosyası oluşturuldu");
  } finally {
    b.disabled = false;
    b.textContent = "↓  Blender dosyası (.blend)";
  }
};
async function follow() {
  $("make").disabled = true;
  $("progress").hidden = false;
  try {
    for (;;) {
      const s = await api("state"),
        j = s.job;
      if (!j.busy) {
        if (j.error) throw Error(j.error);
        sync(s);
        if (j.file) {
          await load(j.file);
          toast("Model hazır");
        }
        return;
      }
      $("progress").textContent =
        j.stage + " · " + Math.floor((Date.now() - j.start) / 1000) + " sn";
      await wait(1200);
    }
  } finally {
    $("make").disabled = false;
    $("progress").hidden = true;
  }
}
$("make").onclick = async () => {
  const engine = $("engine").value;
  let image;
  if (engine !== "base") {
    image = $("preview").src;
    if (!image.startsWith("data:"))
      image = await read(await (await fetch(image)).blob());
  }
  await api("make", {
    engine,
    source: selected,
    image,
    mode: $("mode").value,
    budget: $("budget").value,
    name: $("name").value,
    high: $("quality").value === "high",
  });
  await follow();
};
$("quit").onclick = async () => {
  await api("quit");
  renderer.setAnimationLoop(null);
  clearInterval(heartbeat);
  document.body.textContent = "OEMK kapatıldı. Pencereyi kapatabilirsin.";
  window.close();
};
hardware(true);
sync(await api("state"));
await load(state.files.includes("Atlas.glb") ? "Atlas.glb" : state.files[0]);
if (state.job.busy) follow();
const heartbeat = setInterval(() => api("state").catch(() => {}), 45000);
