import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createArena } from "/arena.js";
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
    throw Error(plainStage(result.error) || "Bağlantı kesildi. OEMK’yi yeniden aç.");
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
    "1. Görsel seç\nSol üstten türünü belirle, sade arka planlı bir resim veya hazır model (.glb) seç.\n\n2. Modeli üret\nİşlemci basit bir model, ekran kartı renkli ve ayrıntılı bir model hazırlar. Karma önce taslağı gösterir, ardından son modeli getirir.\n\n3. Küçük kopya hazırla\nSağdaki Oyun kopyası kartından Telefon, Web veya Yakın plan seçip oyuna uygun hafif bir kopya oluştur.\n\n4. İndir veya projeye aktar\nModeli bilgisayarına indir ya da oyun klasörünü seçip tek tıkla projene aktar.",
  );
function item(parent,tag,text,cls=""){
 const el=document.createElement(tag);el.className=cls;el.textContent=text;parent.append(el);return el;
}
$("about").onclick=async()=>{
 dialog("Destek ve güvenlik","OEMK 1.0  ·  Hesap gerekmez. Modeller bu bilgisayarda hazırlanır.","",true);
 const box=$("analysis");
 function link(label,url){
   const a=item(box,"a",label,"external");a.href=url;a.target="_blank";a.rel="noopener noreferrer";
 }
 link("İletişim ve destek  ·  @nuveworks ↗","https://www.instagram.com/nuveworks/");
 item(box,"h3","Nasıl kontrol edebilirim?");
 item(box,"p","Bu paket OEMK.cmd ve imzalı Node.js ile açılır. Özel EXE denemesi VirusTotal uyarıları nedeniyle pakete alınmadı. Raporların hangi dosyaya ait olduğunu GitHub sayfasından kontrol edebilirsin.");
 link("Güvenlik kontrolleri ve VirusTotal ↗","https://github.com/jesraus/OEMK/blob/main/GUVENLIK.md");
 try{
 const v=await api("verify");
 item(box,"p","OEMK.cmd · SHA-256  "+v.sha,"digest");
 item(box,"p","Şu anda "+v.freeGB+" GB boş bellek var. Karma daha çok bellek kullanır. Bilgisayar yavaşlarsa tek seçenekle devam et.");
 }catch{}
 link("Kaynak kodu ve lisanslar ↗","https://github.com/jesraus/OEMK");
};
const engineNames={cpu:"İşlemci tabanlı",gpu:"Ekran kartı tabanlı",hybrid:"Karma",base:"Hazır modeli kullan"};
function recommendation(){
 const h=machine,ram=h.installed||h.ram||0;
 if (!state.cpu&&!state.gpu)return ["cpu","İşlemci için yaklaşık 2 GB gerekir. Hazır modeller, logo ve yazı hemen çalışır."];
 const fits=state.gpu && h.gpu && h.vram>=7.5 && h.vfree>=5;
 if(fits && state.cpu && h.cores>=8 && ram>=24 && h.free>=10)
   return ["hybrid","İki işi birlikte yapmak için yeterli boş bellek var."];
 if(fits && ram>=14 && h.free>=3)return ["gpu","Ekran kartın ayrıntılı yüzeylere uygun."];
 if(state.cpu)return ["cpu",h.free<3?"Boş bellek az. Önce açık uygulamaları azalt.":"İşlemciyle basit bir taslak hazırlayabilirsin."];
 return ["gpu","Yalnızca ekran kartı seçeneği kurulu. Önce hızlı önizlemeyi dene."];
}
let userChoice=false;
function chooseEngine(key){
 if(flat())chooseKind("object");
 userChoice=true;$("engine").value=key;settings();
}
$("engine").addEventListener("change",()=>userChoice=true);
$("recommend").onclick=()=>chooseEngine(recommendation()[0]);
function showRecommendation(){
 const [key,why]=recommendation();
 const btn=$("recommend");
 btn.hidden=flat();btn.textContent=scanning?"Bilgisayar inceleniyor…":"Öneri  ·  "+engineNames[key];btn.title=why;
 if(!scanning&&!flat()&&!userChoice&&!custom&&$("engine").value!=="base"&&!state.job?.busy&&$("engine").value!==key){
   $("engine").value=key;settings();
 }
}

let toastId;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastId);
  toastId = setTimeout(() => ($("toast").hidden = true), 3300);
}
let custom = null,
  typed = false,
  cleanedImage = false;
let scanning=true;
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
function plainStage(text) {
  if (!text) return "";
  return String(text).replace(/TripoSR|TRELLIS\.2|SkinTokens|BiRefNet|DINOv3/gi,"").replace(/^\s*·\s*/,"")
    .replace(/\bGPU\s+PBR\b/gi, "Ekran kartı ayrıntılı")
    .replace(/\bCPU\s+önizleme(si)?\b/gi, "İşlemci taslağı")
    .replace(/\bPBR\b/g, "yüzey dokusu")
    .replace(/\bGPU\b/g, "Ekran kartı")
    .replace(/\bCPU\b/g, "İşlemci")
    .replace(/\b3D\s+model/gi, "model")
    .replace(/\b3D\s+üretim/gi, "model üretimi")
    .replace(/\bGLB\b/g, "model dosyası");
}
function info() {
  showRecommendation();
  const hw = machine;
  $("machine").textContent = hw.cpu
    ? [
        hw.cpu.split(" with")[0],
        hw.cores + " çekirdek",
        (hw.installed || Math.round(hw.ram)) + " GB bellek",
        (hw.gpu || "Ekran kartı yok")
          .replace("NVIDIA GeForce ", "")
          .replace(" Laptop GPU", "") +
          (hw.gpu ? " · " + hw.vram + " GB" : ""),
      ].join("    /    ")
    : scanning
      ? "Bilgisayar inceleniyor…"
      : "Bilgisayar bilgisi alınamadı · Tekrar dene";
  $("rating").textContent = flat()
    ? "Dış çizgi · İşlemci · " + (typed ? "Yazıdan" : "Görselden")
    : "Görsel netliği %" +
      sharp +
      "   ·   " +
      ($("engine").value === "base"
        ? "Hazır model"
        : "Uyum " +
          fit(
            $("engine").value === "gpu" || $("engine").value === "hybrid"
              ? 1
              : 0,
          ));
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
  scanning=false;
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
          "İşlemci: " + h.cpu,
          h.cores + " çekirdek · " + h.threads + " iş parçacığı",
          "Ekran kartı: " + (h.gpu || "Uygun ekran kartı bulunamadı"),
          h.vram + " GB ekran kartı belleği (VRAM) · " + h.vfree + " GB boş",
          h.ram + " GB sistem belleği (RAM) · " + h.free + " GB boş",
          h.disk + " GB boş depolama alanı",
          "Bu bilgiler yalnızca bilgisayarında okunur.",
        ].join("\n")
      : "Bilgisayar bilgisi okunamadı. Tekrar deneyebilirsin.",
  );
};
function compare(){
 const [best,why]=recommendation();
 dialog("Modelleri karşılaştır","Öneri  ·  "+engineNames[best]+"   —   "+why,"",true);
 const box=$("analysis");
 item(box,"p","Aynı robot görselinden üretilen iki örnek. Üç boyutlu hâlini görmek için resme dokun.");
 const list=item(box,"div","","proofGrid");
 for(const [key,file,description] of [
  ["cpu","Atlas.glb","Hızlı bir taslak için. Renkler ve şekiller daha sade."],
  ["gpu","Atlas-Pro.glb","Küçük ayrıntılar, ışık ve yüzey desenleri için."]]){
   const card=item(list,"div","","proof");
   const pic=item(card,"button","","modelSample");
   const im=new Image(); im.src="/"+key+".png";im.alt=engineNames[key]+" ile robotu aç";pic.append(im);
   pic.onclick=()=>{ $("dialog").close();load(file); };
   item(card,"strong",engineNames[key]);
   item(card,"p",description);
   item(card,"small","Uyum "+fit(key==="cpu"?0:1)+"   ·   "+(key==="cpu"?"24.000 üçgen":"35.996 üçgen"));
   const b=item(card,"button",state[key]?"Bu yöntemi seç":"Kurulu değil","pickPlan");b.disabled=!state[key];
   b.onclick=()=>{chooseEngine(key);$("dialog").close()};
 }
 const karma=item(box,"div","","karma");
 item(karma,"strong","Karma");
 item(karma,"p","İşlemci ilk taslağı gösterir. Ekran kartı aynı anda ayrıntılı sonucu hazırlar. Daha çok bellek kullanır.");
 const k=item(karma,"button",state.hybrid?"Karma seç":"İki seçenek de kurulu olmalı","pickPlan");
 k.disabled=!state.hybrid;k.onclick=()=>{chooseEngine("hybrid");$("dialog").close()};
 item(box,"p","Uyum, bilgisayarın gücüne göre bir tahmindir. Netlik, seçtiğin resimdeki kenarları ölçer. İkisi de sonuç kalitesini garanti etmez.");
 const more=item(box,"details","");item(more,"summary","İskelet, logo ve yazı nasıl çalışır?");
 item(more,"p","Karakterde hareketli seçeneği kemik ve hareket ekler. Otomatik iskelet seçeneği yalnız kemikleri tahmin eder. Logo ve yazı için işlemci düz şekle kalınlık verir.");
}

$("compare").onclick = compare;

function flat() {
  return ["logo", "text"].includes($("kind").value);
}
function drawText() {
  const word = $("words").value.trim() || "OEMK",
    canvas = document.createElement("canvas"),
    ctx = canvas.getContext("2d");
  const face = '900 420px "' + $("font").value + '"';
  ctx.font = face;
  const m = ctx.measureText(word);
  const width = Math.ceil(
    Math.max(m.width, m.actualBoundingBoxRight) +
      Math.max(0, m.actualBoundingBoxLeft) +
      70,
  );
  const scale = Math.min(1, 1536 / width);
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(
    (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent + 70) * scale,
  );
  ctx.scale(scale, scale);
  ctx.fillStyle = $("ink").value;
  ctx.font = face;
  ctx.fillText(
    word,
    35 + Math.max(0, m.actualBoundingBoxLeft),
    35 + m.actualBoundingBoxAscent,
  );
  $("preview").src = canvas.toDataURL();
  $("name").value = word;
  $("example").textContent = "Yazı önizlemesi";
  typed = true;
  $("maskLabel").hidden = true;
}
for (const key of ["words", "font", "ink"]) $(key).oninput = drawText;
$("drawText").onclick = drawText;
$("depth").oninput = () => ($("amount").textContent = "%" + $("depth").value);
function chooseKind(k) {
  $("kind").value = k;
  typed = false;
  if (k === "text") {
    drawText();
    if (state.files?.includes("Yazi.glb")) load("Yazi.glb");
  } else if (custom) {
    $("preview").src = custom.src;
    $("name").value = custom.name;
    $("example").textContent = custom.name.slice(0, 24);
  } else {
    const [src, title, file] =
      k === "character"
        ? ["/assets/Atlas.png", "Atlas", "Atlas.glb"]
        : k === "logo"
          ? ["/OEMK.png", "OEMK", "OEMK.glb"]
          : ["/assets/Ev.png", "Ev", "Ev.glb"];
    $("preview").src = src;
    $("name").value = title;
    $("example").textContent = "Örnek · " + title;
    if (state.files?.includes(file) && selected !== file) load(file);
  }
  if (
    k === "character" &&
    !["both", "human", "skeleton", "original", "skin"].includes($("mode").value)
  )
    $("mode").value = "both";
  $("budget").value =
    { gear: 64000, accessory: 24000, building: 120000, character: 64000 }[k] ||
    64000;
  settings();
  if (k === "character" && currentHasBones && !currentIsSkeletonOnly) {
    $("arenaBtn").hidden = false;
    setArenaMode(true);
  } else if (k !== "character") {
    $("arenaBtn").hidden = true;
    setArenaMode(false);
  }
}
$("kind").onchange = () => chooseKind($("kind").value);
function settings() {
  const k = $("kind").value;
  const m = $("mode").value;
  const isChar = k === "character";
  $("textControls").hidden = k !== "text";
  $("flatSettings").hidden = !flat();
  $("maskLabel").hidden = typed;
  $("engineLabel").hidden = flat();
  $("budgetLabel").hidden =
    flat() || (isChar && ["original", "skeleton"].includes(m));
  $("qualityLabel").hidden = flat() || $("engine").value === "base";
  const qOpts = $("quality").options;
  const qLabels = {
    fast: "Taslak",
    normal: "Dengeli",
    high: "Ayrıntılı",
    ultra: "En ayrıntılı",
  };
  for (const opt of qOpts) {
    if (qLabels[opt.value]) opt.textContent = qLabels[opt.value];
  }
  const eng = $("engine").value;
  const engMissing =
    !flat() &&
    ((eng === "gpu" && !state.gpu) ||
      (eng === "cpu" && !state.cpu) ||
      (eng === "hybrid" && !(state.gpu && state.cpu)));
  $("setupNotice").hidden = !engMissing;
  $("runSetupCpu").hidden=!!state.cpu||eng!=="cpu"; $("runSetupGpu").hidden=!!state.gpu||eng!=="gpu";
  const engineNotes = {
    cpu: "İşlemci basit bir model hazırlar. Güçlü ekran kartı gerekmez.",
    gpu: "Ekran kartı renkleri ve küçük ayrıntıları işler.",
    hybrid:
      "İşlemci taslağı gösterir. Ekran kartı aynı anda ayrıntılı modeli hazırlar.",
    base: "Yeni model üretmez. Seçili hazır modeli düzenler veya dönüştürür.",
  };
  $("hybridBadge").hidden = flat();
  $("hybridBadge").textContent = engineNotes[eng] || "";
  if (engMissing) {
    $("setupText").textContent =
      !state.gpu && !state.cpu
        ? "Resimden model yapmak için seçtiğin dosyaları bir defa indir. Logo, yazı ve hazır modeller indirmeden çalışır."
        : eng === "gpu"
          ? "Ekran kartı motoru kurulu değil. Aşağıdan kurabilir veya İşlemci tabanlı seçebilirsin."
          : eng === "cpu"
            ? "İşlemci motoru kurulu değil. Aşağıdan kurabilir veya Ekran kartı tabanlı seçebilirsin."
            : "Karma için hem işlemci hem ekran kartı motoru kurulu olmalı.";
  }
  $("accelerateWrap").hidden = flat() || eng !== "cpu";
  $("trellisTune").hidden = flat() || !["gpu", "hybrid"].includes(eng);
  $("bgRemoveBtn").hidden =
    flat() || $("engine").value === "base" || !state.birefnet;
  $("cleanPropsBtn").hidden = !isChar || $("engine").value === "base";
  $("charSettings").hidden = !isChar;
  if ($("charAdvanced")) $("charAdvanced").hidden = !isChar;
  $("propLockLabel").hidden =
    !isChar || !["both", "human", "skeleton", "original"].includes(m);
  const charDescriptions = {
    both: "Ham model, 10 hareketli karakter ve ayrı iskelet birlikte hazırlanır. Eşya ayırma açıksa eşyalar da ayrı dosya olarak kaydedilir.",
    human:
      "Karaktere 10 hazır hareket eklenir. El veya sırt eşyalarını sabitleyebilir, çıkarabilir veya ayrı dosya yapabilirsin.",
    skeleton:
      "Yalnızca hareketli iskelet ayrı dosya olarak hazırlanır. Hazır iskeletli modellerde mevcut hareketler korunur.",
    original:
      "Model değiştirilmeden ham haliyle kaydedilir; istersen el veya sırt eşyaları ayrılabilir.",
    skin: "Deneysel otomatik iskelet çıkarır. Hazır hareket eklenmez, yüzey renkleri değişebilir.",
  };
  const descriptions = {
    object: "Tek bir nesne seç. Arka plan sade olmalı.",
    building:
      "Çatı ve iki duvarı görünen hafif üst açı kullan. İç mekân üretilmez.",
    gear: "Ekipmanın tamamı kadrajda olsun. Sap ve uç kısımlar görünür kalsın.",
    accessory: "Küçük parçalar için yakın çekim ve zıt renkli arka plan kullan.",
    logo: "İşlemci dış çizgiye kalınlık verir. Şeffaf resim (PNG) veya düz zemin önerilir.",
    text: "Yazını yaz ya da harf resmi yükle. Kalınlık uzun kenara göre ayarlanır.",
    character: charDescriptions[m] || charDescriptions.both,
  };
  $("hint").textContent = descriptions[k];
  $("make").textContent = engMissing ? "Gerekli dosyaları indir" : flat()
    ? "Kalınlık ver ve üret"
    : $("engine").value === "base"
      ? "Hazır modeli işle"
      : "Model üret";
  info();
}
$("engine").onchange = $("mode").onchange = $("propLock").onchange = settings;
async function getEngine(mode){
 const gpu=mode==="gpu";
 if(isAppBusy())return;
 if(gpu && !machine.gpu && !scanning)throw Error("Uyumlu NVIDIA ekran kartı bulunamadı. İşlemci tabanlı seçeneği kullan.");
 const size=gpu?"yaklaşık 17 GB":"yaklaşık 2 GB";
 if(!confirm((gpu?"Ekran kartı":"İşlemci")+" için "+size+" indirilecek. "+(gpu?"Uyumlu NVIDIA ekran kartı gerekir.":"İşlemci aracı kullanıcı hesabında hazırlanır.")+" Devam edilsin mi?"))return;
 userChoice=true;
 const r=await api("setup",{mode});
 if(!r.ready&&await follow())return;
 sync(await api("state"));
 $("engine").value=mode; settings();toast("Hazır. Model üretebilirsin.");
}
$("runSetupCpu").onclick=()=>getEngine("cpu");
$("runSetupGpu").onclick=()=>getEngine("gpu");
$("randSeed").onclick = () => {
  $("seed").value = String(Math.floor(100000 + Math.random() * 899999));
};
$("bgRemoveBtn").onclick = async () => {
  const btn = $("bgRemoveBtn");
  btn.disabled = true;
  const oldTxt = btn.textContent;
  btn.textContent = "Arka plan siliniyor…";
  try {
    let image = $("preview").src;
    if (!image.startsWith("data:")) {
      image = await read(await (await fetch(image)).blob());
    }
    const r = await api("bgremove", { image });
    cleanedImage = true;
    typed = false;
    const curName = $("name").value.trim() || "Model";
    custom = { src: r.image, name: curName };
    $("preview").src = r.image;
    $("example").textContent = "Arka plan temizlendi";
    toast("Arka plan temizlendi");
    settings();
  } finally {
    btn.disabled = false;
    btn.textContent = oldTxt;
  }
};
for (const [id, outId] of [
  ["adjSh", "adjShOut"],
  ["adjHip", "adjHipOut"],
  ["adjKnee", "adjKneeOut"],
]) {
  $(id).oninput = () => ($(outId).textContent = $(id).value + "%");
}

function read(blob) {
  return new Promise((yes, no) => {
    let r = new FileReader();
    r.onload = () => yes(r.result);
    r.onerror = no;
    r.readAsDataURL(blob);
  });
}
const batchQueue = [];
function renderQueue() {
  $("queueBox").hidden = !batchQueue.length;
  $("queueTitle").textContent = "Kuyruk (" + batchQueue.length + ")";
  $("queueList").replaceChildren(
    ...batchQueue.map((item) => {
      const li = document.createElement("li");
      li.textContent = item.name;
      return li;
    }),
  );
}
$("clearQueue").onclick = () => {
  batchQueue.length = 0;
  renderQueue();
};

async function importGlbFile(f) {
  if (f.size > 60 * 1024 ** 2)
    return dialog(
      "Hazır model yükle",
      "En fazla 60 MB boyutunda hazır model (.glb) yüklenebilir.",
    );
  const r = await fetch("/api/import", {
    method: "POST",
    headers: {
      "X-OEMK": document.querySelector("meta[name=token]").content,
      "X-OEMK-Name": encodeURIComponent(f.name),
      "Content-Type": "application/octet-stream",
    },
    body: await f.arrayBuffer(),
  });
  const res = await r.json();
  if (!r.ok) throw Error(res.error || "Hazır model yüklenemedi.");
  sync(await api("state"));
  await load(res.file);
  $("engine").value = "base";
  $("name").value = res.file.replace(/\.glb$/i, "");
  $("example").textContent = "Hazır model · " + res.file.slice(0, 20);
  settings();
  toast("Hazır model arşive eklendi · Şimdi düzenleyebilirsin");
}

async function prepareImageFile(f) {
  if (
    !["image/jpeg", "image/png", "image/svg+xml", "image/webp"].includes(
      f.type,
    ) ||
    f.size > 16 * 1024 ** 2
  )
    throw Error(
      "En fazla 16 MB boyutunda resim (PNG, JPG, WebP, SVG) veya hazır model (.glb) seç.",
    );
  let src = await read(f);
  const test = new Image();
  test.src = src;
  await test.decode();
  if (!test.naturalWidth || test.naturalWidth * test.naturalHeight > 32000000)
    throw Error("32 megapikselden küçük bir görsel kullan.");
  if (f.type === "image/svg+xml" || f.type === "image/webp") {
    const c = document.createElement("canvas"),
      ratio = Math.min(
        f.type === "image/svg+xml" ? 20 : 1,
        1536 / Math.max(test.naturalWidth, test.naturalHeight),
      );
    c.width = Math.max(1, Math.round(test.naturalWidth * ratio));
    c.height = Math.max(1, Math.round(test.naturalHeight * ratio));
    c.getContext("2d").drawImage(test, 0, 0, c.width, c.height);
    src = c.toDataURL();
    if (f.type === "image/svg+xml" && !flat()) $("kind").value = "logo";
  }
  return { src, name: f.name.replace(/\.[^.]+$/, "").slice(0, 36), orig: f.name };
}

async function upload(fileOrList) {
  const list = fileOrList?.length ? [...fileOrList] : fileOrList ? [fileOrList] : [];
  if (!list.length) return;
  const first = list[0];
  if (/\.glb$/i.test(first.name) || first.type === "model/gltf-binary") {
    return importGlbFile(first);
  }
  const prep = await prepareImageFile(first);
  typed = false;
  cleanedImage = false;
  custom = { src: prep.src, name: prep.name };
  $("preview").src = prep.src;
  $("label").textContent = "Görsel veya model değiştir";
  $("example").textContent = prep.orig.slice(0, 22);
  $("name").value = prep.name;
  if ($("engine").value === "base")
    $("engine").value = state.gpu ? "gpu" : "cpu";
  settings();

  // Queue any additional selected images for batch generation
  if (list.length > 1) {
    for (let i = 1; i < list.length; i++) {
      const f = list[i];
      if (/\.glb$/i.test(f.name)) {
        await importGlbFile(f);
        continue;
      }
      const p = await prepareImageFile(f);
      batchQueue.push({ src: p.src, name: p.name });
    }
    renderQueue();
    if (batchQueue.length)
      toast(batchQueue.length + " ek görsel toplu kuyruğa eklendi");
  }
}
$("upload").onchange = (e) => upload(e.target.files);
$("drop").ondragover = (e) => e.preventDefault();
$("drop").ondrop = (e) => {
  e.preventDefault();
  upload(e.dataTransfer.files);
};

// 2D Interactive Prop / Accessory Cleaner (hand & back items before 3D generation)
const propCanvas = $("propCanvas");
const propCtx = propCanvas.getContext("2d", { willReadFrequently: true });
let propOrigCanvas = null;
let propUndoStack = [];
let propTool = "erase";
let propDrawing = false;
let propLast = null;

function pushPropUndo() {
  propUndoStack.push(
    propCtx.getImageData(0, 0, propCanvas.width, propCanvas.height),
  );
  if (propUndoStack.length > 15) propUndoStack.shift();
}

function paintPropStroke(x0, y0, x1, y1) {
  const r = Math.max(3, Number($("brushSize").value) || 28);
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(dist / (r * 0.35)));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t;
    propCtx.save();
    propCtx.beginPath();
    propCtx.arc(x, y, r, 0, Math.PI * 2);
    if (propTool === "erase") {
      propCtx.globalCompositeOperation = "destination-out";
      propCtx.fillStyle = "#000";
      propCtx.fill();
    } else if (propOrigCanvas) {
      propCtx.clip();
      propCtx.drawImage(propOrigCanvas, 0, 0);
    }
    propCtx.restore();
  }
}

function propCanvasCoords(e) {
  const rect = propCanvas.getBoundingClientRect();
  return [
    ((e.clientX - rect.left) / Math.max(1, rect.width)) * propCanvas.width,
    ((e.clientY - rect.top) / Math.max(1, rect.height)) * propCanvas.height,
  ];
}

function magicWandErase(cx, cy) {
  const w = propCanvas.width,
    h = propCanvas.height;
  const sx = Math.max(0, Math.min(w - 1, Math.round(cx)));
  const sy = Math.max(0, Math.min(h - 1, Math.round(cy)));
  const imgData = propCtx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const sOff = (sy * w + sx) * 4;
  if (d[sOff + 3] < 20) return;
  const tr = d[sOff],
    tg = d[sOff + 1],
    tb = d[sOff + 2];
  const tol = Math.max(18, Math.round((Number($("brushSize").value) || 28) * 2.4));
  const vis = new Uint8Array(w * h);
  const q = [sy * w + sx];
  vis[sy * w + sx] = 1;
  let head = 0,
    erased = 0;
  while (head < q.length) {
    const idx = q[head++];
    const p = idx * 4;
    if (d[p + 3] < 20) continue;
    const dist =
      Math.abs(d[p] - tr) + Math.abs(d[p + 1] - tg) + Math.abs(d[p + 2] - tb);
    if (dist > tol) continue;
    d[p + 3] = 0;
    erased++;
    const x = idx % w,
      y = (idx - x) / w;
    if (x > 0 && !vis[idx - 1]) {
      vis[idx - 1] = 1;
      q.push(idx - 1);
    }
    if (x + 1 < w && !vis[idx + 1]) {
      vis[idx + 1] = 1;
      q.push(idx + 1);
    }
    if (y > 0 && !vis[idx - w]) {
      vis[idx - w] = 1;
      q.push(idx - w);
    }
    if (y + 1 < h && !vis[idx + w]) {
      vis[idx + w] = 1;
      q.push(idx + w);
    }
  }
  propCtx.putImageData(imgData, 0, 0);
  if (erased) toast("Renk bölgesi silindi (" + erased + " px)");
}

propCanvas.addEventListener("pointerdown", (e) => {
  propCanvas.setPointerCapture(e.pointerId);
  pushPropUndo();
  const pt = propCanvasCoords(e);
  if (propTool === "wand") {
    magicWandErase(pt[0], pt[1]);
    return;
  }
  propDrawing = true;
  propLast = pt;
  paintPropStroke(propLast[0], propLast[1], propLast[0], propLast[1]);
});
propCanvas.addEventListener("pointermove", (e) => {
  if (!propDrawing || !propLast) return;
  const cur = propCanvasCoords(e);
  paintPropStroke(propLast[0], propLast[1], cur[0], cur[1]);
  propLast = cur;
});
propCanvas.addEventListener("pointerup", () => {
  propDrawing = false;
  propLast = null;
});

function setPropTool(t) {
  propTool = t;
  $("toolErase").classList.toggle("on", t === "erase");
  $("toolWand").classList.toggle("on", t === "wand");
  $("toolRestore").classList.toggle("on", t === "restore");
  $("brushLbl").textContent = t === "wand" ? "Tolerans" : "Fırça";
}
$("brushSize").oninput = () =>
  ($("brushOut").textContent = $("brushSize").value);
$("toolErase").onclick = () => setPropTool("erase");
$("toolWand").onclick = () => setPropTool("wand");
$("toolRestore").onclick = () => setPropTool("restore");
$("propUndo").onclick = () => {
  const prev = propUndoStack.pop();
  if (prev) propCtx.putImageData(prev, 0, 0);
};
$("propReset").onclick = () => {
  if (!propOrigCanvas) return;
  pushPropUndo();
  propCtx.clearRect(0, 0, propCanvas.width, propCanvas.height);
  propCtx.drawImage(propOrigCanvas, 0, 0);
};
$("propAuto").onclick = () => {
  pushPropUndo();
  const w = propCanvas.width,
    h = propCanvas.height;
  const imgData = propCtx.getImageData(0, 0, w, h);
  const d = imgData.data;

  // Detect if corners are already transparent or solid background
  const corners = [
    0,
    (w - 1) * 4,
    (h - 1) * w * 4,
    ((h - 1) * w + (w - 1)) * 4,
  ];
  const transparentCorners = corners.filter((i) => d[i + 3] < 30).length;
  const hasAlpha = transparentCorners >= 3;

  // If opaque solid background, flood-fill remove border background first
  if (!hasAlpha) {
    let br = 0,
      bg = 0,
      bb = 0;
    for (const i of corners) {
      br += d[i];
      bg += d[i + 1];
      bb += d[i + 2];
    }
    br /= 4;
    bg /= 4;
    bb /= 4;
    const vis = new Uint8Array(w * h);
    const q = [];
    for (let x = 0; x < w; x++) {
      q.push(x, (h - 1) * w + x);
    }
    for (let y = 0; y < h; y++) {
      q.push(y * w, y * w + (w - 1));
    }
    let head = 0;
    while (head < q.length) {
      const idx = q[head++];
      if (vis[idx]) continue;
      vis[idx] = 1;
      const p = idx * 4;
      const dist =
        Math.abs(d[p] - br) + Math.abs(d[p + 1] - bg) + Math.abs(d[p + 2] - bb);
      if (dist > 82) continue;
      d[p + 3] = 0;
      const x = idx % w,
        y = (idx - x) / w;
      if (x > 0 && !vis[idx - 1]) q.push(idx - 1);
      if (x + 1 < w && !vis[idx + 1]) q.push(idx + 1);
      if (y > 0 && !vis[idx - w]) q.push(idx - w);
      if (y + 1 < h && !vis[idx + w]) q.push(idx + w);
    }
  }

  // Find foreground vertical span & central character X via dense median
  let minY = h,
    maxY = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 40) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const chH = Math.max(1, maxY - minY);
  const midXs = [];
  for (let y = Math.round(minY + chH * 0.25); y <= Math.round(minY + chH * 0.72); y += 2) {
    for (let x = 0; x < w; x += 2) {
      if (d[(y * w + x) * 4 + 3] > 40) midXs.push(x);
    }
  }
  midXs.sort((a, b) => a - b);
  const cx = midXs.length ? midXs[Math.floor(midXs.length / 2)] : w / 2;
  const maxHalfReach = chH * 0.34;
  let removed = 0;
  for (let y = minY; y <= maxY; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (d[idx + 3] > 40 && Math.abs(x - cx) > maxHalfReach) {
        d[idx + 3] = 0;
        removed++;
      }
    }
  }
  propCtx.putImageData(imgData, 0, 0);
  toast(
    removed > 0
      ? "Uzak yan çıkıntılar temizlendi; gerekirse fırçayla düzelt."
      : "Belirgin uzak çıkıntı bulunmadı; el/sırt eşyasını fırçayla silebilirsin.",
  );
};
$("cleanPropsBtn").onclick = async () => {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = $("preview").src;
  await img.decode();
  const scale = Math.min(1, 768 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(64, Math.round(img.naturalWidth * scale));
  const h = Math.max(64, Math.round(img.naturalHeight * scale));
  propCanvas.width = w;
  propCanvas.height = h;
  propCtx.clearRect(0, 0, w, h);
  propCtx.drawImage(img, 0, 0, w, h);
  propOrigCanvas = document.createElement("canvas");
  propOrigCanvas.width = w;
  propOrigCanvas.height = h;
  propOrigCanvas.getContext("2d").drawImage(img, 0, 0, w, h);
  propUndoStack = [];
  setPropTool("erase");
  $("propDialog").showModal();
};
window.addEventListener("keydown", (e) => {
  if (
    $("propDialog").open &&
    (e.ctrlKey || e.metaKey) &&
    e.key.toLowerCase() === "z"
  ) {
    e.preventDefault();
    const prev = propUndoStack.pop();
    if (prev) propCtx.putImageData(prev, 0, 0);
  }
});
$("propClose").onclick = $("propCancel").onclick = () =>
  $("propDialog").close();
$("propApply").onclick = () => {
  const dataUrl = propCanvas.toDataURL("image/png");
  cleanedImage = true;
  typed = false;
  const curName = $("name").value.trim() || "Karakter";
  custom = { src: dataUrl, name: curName };
  $("preview").src = dataUrl;
  $("example").textContent = "Eşyası temizlendi";
  $("propDialog").close();
  toast("Temizlenmiş görsel uygulandı");
  settings();
};
const view = $("view"),
  renderer = new T.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
  });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2.5));
view.prepend(renderer.domElement);
const maxAniso = renderer.capabilities.getMaxAnisotropy();
const world = new T.Scene(),
  cam = new T.PerspectiveCamera(32, 1, 0.01, 60),
  controls = new OrbitControls(cam, renderer.domElement);
controls.enableDamping = true;
controls.autoRotateSpeed = 2;
controls.maxDistance = 11;
controls.minDistance = 0.45;
controls.maxPolarAngle = Math.PI * 0.83;
renderer.toneMapping = T.NeutralToneMapping;
renderer.toneMappingExposure = 1.04;
const env = new RoomEnvironment(),
  pm = new T.PMREMGenerator(renderer);
world.environment = pm.fromScene(env, 0.04).texture;
world.environmentIntensity = 0.68;
env.dispose();
pm.dispose();
world.add(new T.HemisphereLight(0xffffff, 0xe8eef5, 0.62));
const hemi = world.children[world.children.length - 1];
const key = new T.DirectionalLight(0xfff7ee, 1.38);
key.position.set(3.2, 5.4, 4.2);
world.add(key);
const rim = new T.DirectionalLight(0xcfe8ff, 0.78);
rim.position.set(-3.6, 3.8, -4.2);
world.add(rim);
const fill = new T.DirectionalLight(0xf3f7ff, 0.42);
fill.position.set(-3.2, 1.9, 2.8);
world.add(fill);
function applyEnvPreset(preset) {
  const cfg = {
    studio: {
      exp: 1.04,
      envI: 0.68,
      hemi: [0xffffff, 0xe8eef5, 0.62],
      key: [0xfff7ee, 1.38],
      rim: [0xcfe8ff, 0.78],
      fill: [0xf3f7ff, 0.42],
    },
    daylight: {
      exp: 1.18,
      envI: 0.92,
      hemi: [0xeaf6ff, 0xd8d3c8, 0.88],
      key: [0xfff4d6, 1.85],
      rim: [0xb9e3ff, 0.55],
      fill: [0xffffff, 0.65],
    },
    rim: {
      exp: 1.02,
      envI: 0.42,
      hemi: [0x9bb8d4, 0x1e2a36, 0.35],
      key: [0xffe7c8, 1.65],
      rim: [0x6ae8ff, 1.65],
      fill: [0x8299b8, 0.28],
    },
    neon: {
      exp: 1.06,
      envI: 0.35,
      hemi: [0x6b4eff, 0x0c2432, 0.52],
      key: [0xff68c8, 1.45],
      rim: [0x26ffe6, 1.75],
      fill: [0x5882ff, 0.65],
    },
  }[preset] || null;
  if (!cfg) return;
  renderer.toneMappingExposure = cfg.exp;
  world.environmentIntensity = cfg.envI;
  hemi.color.setHex(cfg.hemi[0]);
  hemi.groundColor.setHex(cfg.hemi[1]);
  hemi.intensity = cfg.hemi[2];
  key.color.setHex(cfg.key[0]);
  key.intensity = cfg.key[1];
  rim.color.setHex(cfg.rim[0]);
  rim.intensity = cfg.rim[1];
  fill.color.setHex(cfg.fill[0]);
  fill.intensity = cfg.fill[1];
}
$("envPreset").onchange = () => applyEnvPreset($("envPreset").value);
function applyLivePbrPreview() {
  const sh = (+$("pbrSharp").value || 0) / 100;
  const nm = (+$("pbrNorm").value || 0) / 100;
  const st = (+$("pbrSat").value || 100) / 100;
  const rg = (+$("pbrRough").value || 55) / 100;
  const mt = (+$("pbrMetal").value || 0) / 100;
  $("pbrSharpOut").textContent = sh.toFixed(1);
  $("pbrNormOut").textContent = nm.toFixed(2);
  $("pbrSatOut").textContent = st.toFixed(2);
  $("pbrRoughOut").textContent = rg.toFixed(2);
  $("pbrMetalOut").textContent = mt.toFixed(2);
  if (!current) return;
  current.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if ("roughness" in m) m.roughness = rg;
      if ("metalness" in m) m.metalness = mt;
      if (m.normalMap && m.normalScale) m.normalScale.set(nm, nm);
    }
  });
}
for (const id of ["pbrSharp", "pbrNorm", "pbrSat", "pbrRough", "pbrMetal"]) {
  $(id).oninput = applyLivePbrPreview;
}
$("savePbr").onclick = async () => {
  if (!selected) return;
  const btn = $("savePbr");
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = "Kaydediliyor…";
  try {
    const r = await api("retexture", {
      file: selected,
      sharpen: (+$("pbrSharp").value || 0) / 100,
      normalStrength: Math.max(0.4, ((+$("pbrNorm").value || 0) / 100) * 2.6),
      normalScale: (+$("pbrNorm").value || 0) / 100,
      saturation: (+$("pbrSat").value || 100) / 100,
      contrast: 1 + (((+$("pbrSat").value || 100) - 100) / 400),
      roughness: (+$("pbrRough").value || 55) / 100,
      metalness: (+$("pbrMetal").value || 0) / 100,
      saveAsNew: true,
    });
    sync(await api("state"));
    await load(r.file);
    toast("Yeni yüzey ayarlarıyla kaydedildi: " + r.file);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
};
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
const arena = createArena(world, cam, controls);
let current,
  mixer,
  action,
  helper,
  clips = [],
  playing = true,
  loadId = 0,
  selected = "",
  currentHasBones = false,
  currentIsSkeletonOnly = false,
  currentBasePos = new T.Vector3(),
  bonesOnlyPreview = false;
const variantGroups = {};
const tr = {
  Idle: "Bekle",
  Walk: "Yürü",
  Run: "Koş",
  Jump: "Zıpla",
  Fall: "Düş",
  Crouch: "Çömel",
  Wave: "Selamla",
  Attack: "Saldır",
  Hit: "Hasar",
  Death: "Ölüm",
};
function playByName(name) {
  const idx = clips.findIndex((c) => c.name === name);
  if (idx < 0) return false;
  play(idx);
  return true;
}
function setArenaMode(on) {
  const canUse =
    Boolean(current) &&
    currentHasBones &&
    !currentIsSkeletonOnly &&
    !selected.endsWith("-Props.glb");
  const next = Boolean(on && canUse);
  arena.setEnabled(next, current, currentBasePos, playByName);
  shade.visible = !next;
  grid.visible = !next;
  $("arenaBtn").classList.toggle("on", next);
  $("arenaHud").hidden = !next;
  if (next) {
    refreshArenaProps();
    $("arenaAttach").textContent = arena.hasProp() ? "Çıkar" : "Tak";
  }
  if (!next) reset();
}
function refreshArenaProps() {
  const files = state.files || [];
  const group = resolveVariants(selected);
  const candidates = files.filter(
    (f) => f !== selected && !f.endsWith("-Skeleton.glb"),
  );
  candidates.sort((a, b) => {
    const aP = a === group.props ? -2 : a.endsWith("-Props.glb") ? -1 : 0;
    const bP = b === group.props ? -2 : b.endsWith("-Props.glb") ? -1 : 0;
    return aP - bP;
  });
  const sel = $("arenaPropSel");
  const prev = sel.value;
  sel.replaceChildren(
    ...candidates.map((f) => new Option(labels[f] || f.replace(/\.glb$/i, ""), f)),
  );
  if (group.props && candidates.includes(group.props)) sel.value = group.props;
  else if (candidates.includes(prev)) sel.value = prev;
}
$("arenaBtn").onclick = () => setArenaMode(!arena.isEnabled());
$("arenaHit").onclick = () => arena.triggerAttack();
$("arenaJump").onclick = () => arena.triggerJump();
$("arenaDmg").onclick = () => arena.triggerTakeHit();
$("arenaReset").onclick = () => arena.resetActor();
$("arenaPropScale").oninput = () =>
  arena.setPropScale((+$("arenaPropScale").value || 100) / 100);
$("arenaAttach").onclick = async () => {
  if (arena.hasProp()) {
    arena.detachProp();
    $("arenaAttach").textContent = "Tak";
    toast("Eşya çıkarıldı");
    return;
  }
  const propFile = $("arenaPropSel").value;
  if (!propFile) return toast("Takılacak bir model seç");
  const buf = await (await fetch("/assets/" + propFile)).arrayBuffer();
  const gltf = await new GLTFLoader().parseAsync(buf, "");
  const ok = arena.attachPropScene(
    gltf.scene,
    $("arenaSocketSel").value,
    (+$("arenaPropScale").value || 100) / 100,
  );
  if (ok) {
    $("arenaAttach").textContent = "Çıkar";
    toast(propFile.replace(/\.glb$/i, "") + " karaktere takıldı");
  }
};

function applyTheme(dark) {
  document.documentElement.classList.toggle("dark", dark);
  $("theme").textContent = dark ? "Açık mod" : "Karanlık mod";
  $("theme").setAttribute("aria-pressed", String(dark));
  grid.material.opacity = dark ? 0.14 : 0.22;
}
applyTheme(localStorage.getItem("theme") === "dark");
$("theme").onclick = async () => {
  const dark = !document.documentElement.classList.contains("dark");
  applyTheme(dark);
  localStorage.setItem("theme", dark ? "dark" : "light");
  await api("theme", { dark });
};
let centre = 0.87,
  deepObject = false;
$("views").onclick = (e) => {
  const side = e.target.dataset.side;
  if (!side) return;
  if (controls.autoRotate) $("spin").click();
  if (side === "angle") return reset();
  controls.target.set(0, centre, 0);
  const [x, y, z] = {
    front: [0, 0, 4.45],
    side: [4.45, 0, 0],
    back: [0, 0, -4.45],
    top: [0, 4.45, 0.0001],
  }[side];
  cam.position.set(x, y + centre, z);
  controls.update();
};
function reset() {
  controls.target.set(0, centre, 0);
  if (deepObject) cam.position.set(2.1, centre + 1.15, 4.85);
  else cam.position.set(0.62, centre + 0.41, 4.42);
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
    if (n.isMesh && n.material) {
      const mats = Array.isArray(n.material) ? n.material : [n.material];
      for (const m of mats) m.wireframe = on;
    }
  });
};
$("snap").onclick = () => {
  renderer.render(world, cam);
  const srcCanvas = renderer.domElement;
  const out = document.createElement("canvas");
  out.width = srcCanvas.width;
  out.height = srcCanvas.height;
  const ctx = out.getContext("2d");
  const dark = document.documentElement.classList.contains("dark");
  const grad = ctx.createRadialGradient(
    out.width * 0.55,
    out.height * 0.46,
    0,
    out.width * 0.55,
    out.height * 0.46,
    Math.max(out.width, out.height) * 0.72,
  );
  if (dark) {
    grad.addColorStop(0, "#25353f");
    grad.addColorStop(0.48, "#141c24");
    grad.addColorStop(1, "#06090d");
  } else {
    grad.addColorStop(0, "#ffffff");
    grad.addColorStop(0.48, "#effcf9");
    grad.addColorStop(1, "#e4e9ff");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(srcCanvas, 0, 0);
  const a = document.createElement("a");
  a.href = out.toDataURL("image/png");
  a.download =
    (selected ? selected.replace(/\.glb$/i, "") : "OEMK") + "-onizleme.png";
  a.click();
  toast("Görünüm resim (PNG) olarak kaydedildi");
};
let recording360 = false;
$("record360").onclick = async () => {
  if (recording360 || !current) return;
  if (typeof MediaRecorder === "undefined" || !renderer.domElement.captureStream) {
    return dialog("360° Video", "Bu tarayıcı WebM video kaydını desteklemiyor.");
  }
  recording360 = true;
  const btn = $("record360");
  btn.classList.add("on");
  btn.textContent = "Kaydediliyor…";
  const wasAuto = controls.autoRotate;
  const prevSpeed = controls.autoRotateSpeed;
  const startPos = cam.position.clone();
  const startTgt = controls.target.clone();
  try {
    const stream = renderer.domElement.captureStream(30);
    const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
      ? "video/webm;codecs=vp9"
      : "video/webm";
    const rec = new MediaRecorder(stream, {
      mimeType: mime,
      videoBitsPerSecond: 4500000,
    });
    const chunks = [];
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    const done = new Promise((res) => (rec.onstop = res));
    rec.start();
    controls.autoRotate = false;
    const radius = Math.hypot(
      startPos.x - startTgt.x,
      startPos.z - startTgt.z,
    );
    const startAng = Math.atan2(
      startPos.x - startTgt.x,
      startPos.z - startTgt.z,
    );
    const t0 = performance.now();
    const dur = 4000;
    while (performance.now() - t0 < dur) {
      const p = Math.min(1, (performance.now() - t0) / dur);
      const ang = startAng + p * Math.PI * 2;
      cam.position.set(
        startTgt.x + Math.sin(ang) * radius,
        startPos.y,
        startTgt.z + Math.cos(ang) * radius,
      );
      cam.lookAt(startTgt);
      await wait(16);
    }
    rec.stop();
    await done;
    const blob = new Blob(chunks, { type: "video/webm" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = (selected ? selected.replace(/\.glb$/i, "") : "OEMK") + "-360.webm";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast("360° dönen video (WebM) kaydedildi");
  } finally {
    cam.position.copy(startPos);
    controls.target.copy(startTgt);
    controls.autoRotate = wasAuto;
    controls.autoRotateSpeed = prevSpeed;
    controls.update();
    recording360 = false;
    btn.classList.remove("on");
    btn.textContent = "360° video";
  }
};
function resolveVariants(name) {
  const files = state.files || [];
  const stem = name
    .replace(/-(Original|Base|Skeleton|Props)\.glb$/i, "")
    .replace(/\.glb$/i, "");
  const inferred = {};
  if (files.includes(stem + "-Original.glb"))
    inferred.original = stem + "-Original.glb";
  else if (files.includes(stem + "-Base.glb"))
    inferred.original = stem + "-Base.glb";
  if (files.includes(stem + ".glb")) inferred.rigged = stem + ".glb";
  if (files.includes(stem + "-Skeleton.glb"))
    inferred.skeleton = stem + "-Skeleton.glb";
  if (files.includes(stem + "-Props.glb")) inferred.props = stem + "-Props.glb";
  const saved = variantGroups[name] || {};
  const merged = {
    original:
      saved.original && files.includes(saved.original)
        ? saved.original
        : inferred.original,
    rigged:
      saved.rigged && files.includes(saved.rigged)
        ? saved.rigged
        : inferred.rigged,
    skeleton:
      saved.skeleton && files.includes(saved.skeleton)
        ? saved.skeleton
        : inferred.skeleton,
    props:
      saved.props && files.includes(saved.props)
        ? saved.props
        : inferred.props,
  };
  return merged;
}
function applyBonesOnlyPreview(on) {
  bonesOnlyPreview = on && currentHasBones && !currentIsSkeletonOnly;
  if (current && !currentIsSkeletonOnly) {
    current.traverse((o) => {
      if (o.isMesh && !o.userData?.skeletonOnly) o.visible = !bonesOnlyPreview;
    });
  }
  if (helper) {
    helper.visible = bonesOnlyPreview || currentIsSkeletonOnly;
    toggle("bone", helper.visible);
  }
  updateVariantUI(selected);
}
function updateVariantUI(name) {
  const group = resolveVariants(name);
  const hasSeparate =
    Boolean(group.original) +
      Boolean(group.rigged) +
      Boolean(group.skeleton) +
      Boolean(group.props) >=
    2;
  const showBar = hasSeparate || currentHasBones || currentIsSkeletonOnly;
  $("variants").hidden = !showBar;
  if (showBar) {
    const btns = [...$("variants").querySelectorAll("button")];
    for (const b of btns) {
      const v = b.dataset.variant;
      if (v === "props") b.hidden = !group.props;
      let enabled = Boolean(group[v]);
      if (v === "skeleton" && !enabled && currentHasBones) enabled = true;
      if (v === "rigged" && !enabled && currentHasBones && !currentIsSkeletonOnly)
        enabled = true;
      b.disabled = !enabled;
      const active =
        (v === "original" && !bonesOnlyPreview && name === group.original) ||
        (v === "props" && !bonesOnlyPreview && name === group.props) ||
        (v === "rigged" &&
          !bonesOnlyPreview &&
          !currentIsSkeletonOnly &&
          (name === group.rigged || (!group.rigged && currentHasBones))) ||
        (v === "skeleton" &&
          (bonesOnlyPreview ||
            currentIsSkeletonOnly ||
            name === group.skeleton));
      b.classList.toggle("on", active);
    }
  }
  const tag = $("variantTag");
  if (name.endsWith("-Props.glb")) {
    tag.textContent = "Seçili sürüm · Ayrılmış el/sırt eşyaları";
    tag.hidden = false;
  } else if (currentIsSkeletonOnly || name.endsWith("-Skeleton.glb")) {
    tag.textContent = "Seçili sürüm · Yalnızca iskelet";
    tag.hidden = false;
  } else if (name.endsWith("-Original.glb") || name.endsWith("-Base.glb")) {
    tag.textContent = "Seçili sürüm · Ham model (değiştirilmemiş)";
    tag.hidden = false;
  } else if (bonesOnlyPreview) {
    tag.textContent = "Önizleme · Kemik görünümü";
    tag.hidden = false;
  } else if (currentHasBones) {
    tag.textContent = "Seçili sürüm · Hareketli karakter";
    tag.hidden = false;
  } else {
    tag.hidden = true;
  }
}
$("variants").onclick = async (e) => {
  const v = e.target.dataset?.variant;
  if (!v) return;
  const group = resolveVariants(selected);
  if (v === "props" && group.props && group.props !== selected) {
    await load(group.props);
    return;
  }
  if (v === "skeleton") {
    if (group.skeleton && group.skeleton !== selected) {
      await load(group.skeleton);
    } else if (group.skeleton === selected) {
      if (helper) {
        helper.visible = true;
        toggle("bone", true);
      }
      updateVariantUI(selected);
    } else if (currentHasBones) {
      applyBonesOnlyPreview(true);
    }
    return;
  }
  if (v === "rigged") {
    if (group.rigged && group.rigged !== selected) {
      await load(group.rigged);
    } else if (bonesOnlyPreview) {
      applyBonesOnlyPreview(false);
    }
    return;
  }
  if (v === "original" && group.original && group.original !== selected) {
    await load(group.original);
  }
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
$("speed").oninput = () => {
  const spd = (+$("speed").value || 100) / 100;
  $("speedOut").textContent = spd.toFixed(2).replace(/0$/, "") + "x";
  if (mixer) mixer.timeScale = spd;
};
renderer.setAnimationLoop((t) => {
  timer.update(t);
  const dt = Math.min(timer.getDelta(), 0.07);
  if (arena.isEnabled()) arena.update(dt);
  if (action && playing) mixer.update(dt);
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
  "Ev.glb": "Sahil evi · Ekran kartı",
  "OEMK.glb": "OEMK · Logo",
  "Yazi.glb": "OEMK · Harfler",
  "Atlas-Mobile.glb": "Atlas · Telefon",
  "Atlas-Pro.glb": "Atlas · Ekran kartı",
  "Atlas.glb": "Atlas · İşlemci",
  "Atlas-SkinTokens.glb": "Atlas · Otomatik iskelet",
  "Atlas-TRELLIS.glb": "Atlas · Ekran kartı ham",
  "Atlas-CPU.glb": "Atlas · İşlemci ham",
  "Atlas-Light.glb": "Atlas · Hafif",
  "Atlas-PBR.glb": "Atlas · Dokulu",
};
const neutral=new T.MeshStandardMaterial({color:0xe1e9ed,roughness:0.77,metalness:0.03});
const surfaces=new WeakMap();
function displaySurface(clay){
 current?.traverse(o=>{
  if(!o.isMesh)return;
  if(!surfaces.has(o))surfaces.set(o,o.material);
  o.material=clay?neutral:surfaces.get(o);
 });
 toggle("clay",clay);toggle("surface",!clay);
}
$("surface").onclick=()=>displaySurface(false);
$("clay").onclick=()=>displaySurface(true);
$("expandView").onclick=()=>{if(document.fullscreenElement)document.exitFullscreen();else view.requestFullscreen()};
const thumbs=new Map();
function rememberView(name){
 requestAnimationFrame(()=>{
   if(selected!==name || !current)return;
   try{
    renderer.render(world,cam);
    const src=renderer.domElement,side=Math.min(src.width,src.height);
    if(side<1)return;
    const card=document.createElement("canvas");card.width=card.height=176;
    card.getContext("2d").drawImage(src,(src.width-side)/2,(src.height-side)/2,side,side,0,0,176,176);
    if(thumbs.size>=48)thumbs.delete(thumbs.keys().next().value);
    thumbs.set(name,card.toDataURL("image/webp",0.84));
   }catch{}
 });
}
$("gallery").onclick=()=>{
 dialog("Modellerim","Önizlemek için bir model seç.","",true);
 const box=$("analysis"),q=item(box,"input","","findModel"),list=item(box,"div","","assetGrid");
 q.placeholder="Model ara";q.type="search";
 const pics={"Ev.glb":"/assets/Ev.png","Atlas-Pro.glb":"/gpu.png","Atlas.glb":"/cpu.png","OEMK.glb":"/OEMK.png"};
 const files=[...new Set([selected,"Ev.glb","Atlas.glb","Atlas-Pro.glb","OEMK.glb",...state.files])].filter(f=>state.files.includes(f));
 function populate(){
  list.replaceChildren();
  for(const name of files){
   const label=labels[name]||name.slice(0,-4);
   if(!label.toLocaleLowerCase("tr").includes(q.value.toLocaleLowerCase("tr")))continue;
   const btn=item(list,"button","","assetTile");btn.title=label;
   const src=thumbs.get(name)||pics[name];
   if(src){const im=new Image();im.src=src;im.alt="";btn.append(im)}
   else item(btn,"span",name==="Yazi.glb"?"OEMK":"◇","tileBlank");
   item(btn,"span",label);
   btn.onclick=()=>{$("dialog").close();load(name)};
  }
  if(!list.children.length)item(list,"p","Eşleşen model yok.");
 }
 q.oninput=populate;populate();q.focus();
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
    displaySurface(false);
    world.remove(current);
    current.traverse((o) => {
      if (o.isMesh) {
        o.geometry.dispose();
        const mats = Array.isArray(o.material)
          ? o.material
          : o.material
            ? [o.material]
            : [];
        for (const mat of mats) {
          for (const m of Object.values(mat))
            if (m?.isTexture) m.dispose();
          mat.dispose();
        }
      }
    });
  }
  if (helper) {
    world.remove(helper);
    helper.dispose();
    helper = null;
  }
  selected = name;
  if (
    gameCopyState &&
    name !== gameCopyState.origFile &&
    name !== gameCopyState.copyFile
  ) {
    gameCopyState = null;
  }
  bonesOnlyPreview = false;
  if (arena.isEnabled()) setArenaMode(false);
  current = new T.Group();
  current.add(res.scene);
  current.updateMatrixWorld(true);
  const bounds = new T.Box3().setFromObject(current, true);
  if (bounds.isEmpty()) {
    const tmp = new T.Vector3();
    current.traverse((o) => {
      if (o !== current && o !== res.scene) {
        o.getWorldPosition(tmp);
        bounds.expandByPoint(tmp);
      }
    });
  }
  const size = bounds.isEmpty()
      ? new T.Vector3(1, 1.72, 1)
      : bounds.getSize(new T.Vector3()),
    mid = bounds.isEmpty()
      ? new T.Vector3(0, 0.86, 0)
      : bounds.getCenter(new T.Vector3()),
    denom = Math.max(size.y, size.x * 0.96, size.z * 0.82),
    scale = denom > 1e-4 ? 1.72 / denom : 1;
  current.scale.setScalar(scale);
  current.position.set(
    -mid.x * scale,
    -(bounds.isEmpty() ? 0 : bounds.min.y) * scale,
    -mid.z * scale,
  );
  currentBasePos.copy(current.position);
  world.add(current);
  current.updateMatrixWorld(true);
  let faces = 0,
    bones = new Set(),
    hasProxyMeta = Boolean(res.scene.userData?.skeletonOnly);
  current.traverse((o) => {
    if (o.userData?.skeletonOnly) hasProxyMeta = true;
    if (o.isMesh) {
      faces +=
        (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
      if (o.isSkinnedMesh) o.skeleton.bones.forEach((b) => bones.add(b));
      const mats = Array.isArray(o.material)
        ? o.material
        : o.material
          ? [o.material]
          : [];
      for (const mat of mats) {
        for (const k of [
          "map",
          "normalMap",
          "roughnessMap",
          "metalnessMap",
          "emissiveMap",
          "aoMap",
        ]) {
          if (mat[k]?.isTexture) {
            mat[k].anisotropy = maxAniso;
            mat[k].needsUpdate = true;
          }
        }
      }
    }
    if (o.isBone) bones.add(o);
  });
  currentHasBones = bones.size > 0;
  currentIsSkeletonOnly = hasProxyMeta || name.endsWith("-Skeleton.glb");
  if (bones.size) {
    helper = new T.SkeletonHelper(current);
    helper.material.depthTest = false;
    helper.material.transparent = true;
    helper.renderOrder = 100;
    helper.visible = currentIsSkeletonOnly;
    world.add(helper);
  }
  toggle("wire", false);
  toggle("bone", currentIsSkeletonOnly && Boolean(helper));

  $("bone").disabled = $("bone").hidden = !bones.size;
  centre = Math.max(0.18, size.y * scale * 0.51);
  deepObject = !bones.size && size.z > size.y * 0.46 && size.z > size.x * 0.33;

  reset();
  mixer = new T.AnimationMixer(current);
  mixer.timeScale = (+$("speed").value || 100) / 100;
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
  $("title").textContent = labels[name] || name.replace(/\.glb$/i,"").replace("-Game-Mobile"," · Mobil").replace("-Game-Web"," · Web").replace("-Game-Hero"," · Yakın plan");
  $("faces").textContent = Math.round(faces).toLocaleString("tr");

  const still = !bones.size && !clips.length;
  $("inspectTitle").textContent = currentIsSkeletonOnly
    ? clips.length
      ? "İskelet ve hareketler"
      : "İskeleti incele"
    : still
      ? "Modeli incele"
      : clips.length
        ? "Hareketi dene"
        : "İskeleti incele";
  $("views").hidden = false;
  document.querySelector(".strip").hidden = document.querySelector(
    ".time",
  ).hidden = !clips.length;
  const extras = res.scene.children[0]?.userData || {};
  $("statA").textContent = still ? "Parça" : "Kemik";
  $("statB").textContent = still
    ? extras.depth
      ? "Kalınlık"
      : "Doku"
    : "Hareket";
  let count = 0;
  current.traverse((o) => {
    if (o.isMesh) count++;
  });
  $("bones").textContent = still ? extras.parts || count : bones.size;
  $("anims").textContent = still
    ? extras.depth
      ? "%" + extras.depth
      : res.parser.json.textures?.length || 0
    : clips.length;

  $("size").textContent = (buf.byteLength / 1e6).toFixed(2) + " MB";
  $("download").href = url;
  $("download").download = name;
  rememberView(name);
  $("export").disabled = false;
  const isProtected = Boolean(state.protected?.includes(name));
  $("renameModel").disabled = $("deleteModel").disabled = isProtected;
  const canArena =
    bones.size > 0 && !currentIsSkeletonOnly && !name.endsWith("-Props.glb");
  $("arenaBtn").hidden = !canArena;
  if (canArena && $("kind").value === "character") {
    setArenaMode(true);
  } else {
    setArenaMode(false);
  }
  updateVariantUI(name);
  renderGameCopyUI();
}
$("library").onchange = () => load($("library").value);
$("renameModel").onclick = async () => {
  if (!selected || state.protected?.includes(selected)) return;
  const next = prompt(
    "Yeni model adı (uzantısız):",
    selected.replace(/\.glb$/i, ""),
  );
  if (!next) return;
  const prev = selected;
  const r = await api("rename", { file: prev, newName: next });
  if (gameCopyState) {
    if (gameCopyState.origFile === prev) gameCopyState.origFile = r.file;
    else if (gameCopyState.copyFile === prev) gameCopyState.copyFile = r.file;
  }
  sync(await api("state"));
  await load(r.file);
  toast("Model adı değiştirildi");
};
$("deleteModel").onclick = async () => {
  if (!selected || state.protected?.includes(selected)) return;
  if (!confirm(selected + " arşivden kalıcı olarak silinsin mi?")) return;
  const prev = selected;
  const r = await api("delete", { file: prev });
  if (
    gameCopyState &&
    (gameCopyState.origFile === prev || gameCopyState.copyFile === prev)
  ) {
    gameCopyState = null;
  }
  sync(await api("state"));
  if (r.files?.length) await load(r.files[0]);
  toast("Model silindi");
};
const gameProfiles = {
  mobile: {
    label: "Telefon",
    hint: "Telefon için daha küçük dosya · Hedef: 12 bin üçgen, 1024 px resim",
  },
  web: {
    label: "Web",
    hint: "Web için dengeli boyut · Hedef: 28 bin üçgen, 1536 px resim",
  },
  hero: {
    label: "Yakın plan",
    hint: "Yakından bakılan modeller için ayrıntılı · Hedef: 55 bin üçgen, 2048 px resim",
  },
};
let gameCopyBusy = false;
let gameCopyState = null;
function selectedGameProfile() {
  const checked = document.querySelector('input[name="gameProfile"]:checked');
  return checked ? checked.value : "web";
}
function updateGameProfileHint() {
  const p = gameProfiles[selectedGameProfile()] || gameProfiles.web;
  $("gameProfileHint").textContent = p.hint;
}
function isAppBusy() {
  return Boolean(state?.busy || state?.job?.busy || gameCopyBusy);
}
function fmtBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + " MB";
  if (n >= 1e3) return Math.round(n / 1e3) + " KB";
  return Math.round(n) + " B";
}
function fmtFaces(faces) {
  const n = Number(faces);
  if (!Number.isFinite(n) || n < 0) return "—";
  return Math.round(n).toLocaleString("tr");
}
function pctDiffText(before, after) {
  const b = Number(before),
    a = Number(after);
  if (!Number.isFinite(b) || !Number.isFinite(a) || b <= 0) return "";
  const pct = Math.round(((b - a) / b) * 100);
  if (pct > 0) return "-%" + pct;
  if (pct < 0) return "+%" + Math.abs(pct);
  return "%0";
}
function fmtMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return "";
  return n < 1000 ? Math.round(n) + " ms" : (n / 1000).toFixed(1) + " sn";
}
function renderGameCopyUI() {
  const busy = isAppBusy();
  const btn = $("gameCopy");
  if (!btn) return;
  btn.disabled = !selected || busy;
  if ($("make")) $("make").disabled = busy;
  if (!gameCopyBusy) {
    btn.textContent =
      state?.busy || state?.job?.busy ? "İşlem sürüyor…" : "Kopya hazırla";
  }
  for (const inp of document.querySelectorAll('input[name="gameProfile"]')) {
    inp.disabled = busy;
  }
  const box = $("gameCopyResult");
  if (!gameCopyState) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const gc = gameCopyState;
  $("gcBytes").textContent =
    fmtBytes(gc.beforeBytes) + " → " + fmtBytes(gc.afterBytes);
  $("gcFaces").textContent =
    fmtFaces(gc.beforeFaces) + " → " + fmtFaces(gc.afterFaces);
  const prof = gameProfiles[gc.profile] || { label: gc.profile };
  const parts = [prof.label];
  const bPct = pctDiffText(gc.beforeBytes, gc.afterBytes);
  if (bPct) parts.push("Boyut " + bPct);
  const fPct = pctDiffText(gc.beforeFaces, gc.afterFaces);
  if (fPct) parts.push("Üçgen " + fPct);
  $("gcSummary").textContent = parts.join(" · ");
  const origExists = Boolean(state.files?.includes(gc.origFile));
  const copyExists = Boolean(state.files?.includes(gc.copyFile));
  $("gcShowOrig").disabled = !origExists || busy;
  $("gcShowCopy").disabled = !copyExists || busy;
  const viewingCopy = selected === gc.copyFile;
  $("gcShowOrig").classList.toggle("on", !viewingCopy && selected === gc.origFile);
  $("gcShowCopy").classList.toggle("on", viewingCopy);
}
for (const inp of document.querySelectorAll('input[name="gameProfile"]')) {
  inp.onchange = updateGameProfileHint;
}
$("gameCopy").onclick = async () => {
  if (!selected) return;
  if (isAppBusy()) {
    toast("Başka bir işlem sürüyor, bitmesini bekle");
    return;
  }
  const profile = selectedGameProfile();
  const sourceFile =
    gameCopyState &&
    selected === gameCopyState.copyFile &&
    state.files?.includes(gameCopyState.origFile)
      ? gameCopyState.origFile
      : selected;
  gameCopyBusy = true;
  $("gameCopy").textContent = "Hazırlanıyor…";
  renderGameCopyUI();
  try {
    const r = await api("gamecopy", { file: sourceFile, profile });
    gameCopyState = {
      origFile: sourceFile,
      copyFile: r.file,
      profile,
      beforeBytes: r.beforeBytes,
      afterBytes: r.afterBytes,
      beforeFaces: r.beforeFaces,
      afterFaces: r.afterFaces,
      ms: r.ms,
    };
    sync(await api("state"));
    await load(r.file);
    const profLabel = (gameProfiles[profile] || { label: profile }).label;
    const bPct = pctDiffText(r.beforeBytes, r.afterBytes);
    toast(
      "Oyun kopyası hazır (" +
        profLabel +
        (bPct ? " · Boyut " + bPct : "") +
        ")",
    );
  } catch (err) {
    dialog(
      "Oyun kopyası hazırlanamadı",
      err?.message || "Oyun kopyası oluşturulurken bir hata oluştu.",
    );
  } finally {
    gameCopyBusy = false;
    renderGameCopyUI();
  }
};
$("gcShowOrig").onclick = async () => {
  if (!gameCopyState || isAppBusy()) return;
  if (selected !== gameCopyState.origFile) await load(gameCopyState.origFile);
};
$("gcShowCopy").onclick = async () => {
  if (!gameCopyState || isAppBusy()) return;
  if (selected !== gameCopyState.copyFile) await load(gameCopyState.copyFile);
};
function target() {
  const p = state.projects.find((v) => v.root === $("projects").value);
  $("dir").textContent = p
    ? (p.publicDir ? "public/" : "") + "assets/models/OEMK/"
    : "";
  $("dir").title = p?.dir || "";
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
  const bothInstalled = Boolean(s.cpu && s.gpu);
  $("status").textContent = bothInstalled
    ? "İşlemci ve ekran kartı hazır"
    : s.gpu
      ? "Ekran kartı hazır"
      : s.cpu
        ? "İşlemci hazır"
        : "Atölye hazır";
  for (const opt of $("engine").options) {
    if (opt.value === "gpu")
      opt.textContent = s.gpu
        ? "Ekran kartı tabanlı"
        : "Ekran kartı tabanlı";
    else if (opt.value === "cpu")
      opt.textContent = s.cpu
        ? "İşlemci tabanlı"
        : "İşlemci tabanlı";
    else if (opt.value === "hybrid") {
      opt.disabled = !bothInstalled;
      opt.textContent = bothInstalled
        ? "Karma"
        : "Karma";
    } else if (opt.value === "base") {
      opt.textContent = "Hazır modeli kullan";
    }
  }
  if ($("engine").value === "hybrid" && !bothInstalled) {
    $("engine").value = s.gpu ? "gpu" : s.cpu ? "cpu" : "base";
    settings();
  }
  renderGameCopyUI();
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
    "Oyun projesine aktarıldı",
    "Model klasörü\n" +
      r.path +
      "\n\nYükleme dosyası\n" +
      r.module +
      "\n\nİçe aktarma yolunu oyun dosyana göre düzenle." +
      (r.code.includes("actor.update")
        ? " Hareket için update çağrısını oyun döngüne ekle."
        : ""),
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
    b.textContent = "Blender dosyası (.blend)";
  }
};
async function downloadFormat(fmt) {
  if (!selected) return;
  const r = await fetch("/api/format", {
    method: "POST",
    headers: {
      "X-OEMK": document.querySelector("meta[name=token]").content,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: selected, format: fmt }),
  });
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw Error(err.error || fmt.toUpperCase() + " dışa aktarılamadı.");
  }
  const blob = await r.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = selected.replace(/\.glb$/i, "") + "." + fmt;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast(fmt.toUpperCase() + " dosyası indirildi");
}
$("dlObj").onclick = () => downloadFormat("obj");
$("dlStl").onclick = () => downloadFormat("stl");
$("makeLods").onclick = async () => {
  if (!selected) return;
  const btn = $("makeLods");
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = "Hazırlanıyor…";
  try {
    const r = await api("lods", { file: selected });
    sync(await api("state"));
    toast(
      "Uzaklık kopyaları (LOD) eklendi: " +
        r.lods
          .map((x) => x.file + " (" + x.faces.toLocaleString("tr") + ")")
          .join(", "),
    );
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
};
$("cancelMake").onclick = async () => {
  $("cancelMake").disabled = true;
  await api("cancel");
  toast("İptal isteği gönderildi");
};
async function follow() {
  $("make").disabled = true;
  $("progressWrap").hidden = false;
  $("cancelMake").disabled = false;
  $("hybridLanes").hidden = true;
  if (state?.job) state.job.busy = true;
  renderGameCopyUI();
  let shownPreview = "";
  try {
    for (;;) {
      const s = await api("state"),
        j = s.job;
      if (j.hybrid) {
        $("hybridLanes").hidden = false;
        $("gpuStage").textContent =
          plainStage(j.gpuStage) || "Ekran kartı hazırlanıyor…";
        $("gpuFill").style.width =
          Math.max(4, Math.min(100, Number(j.gpuPercent) || 8)) + "%";
        $("cpuStage").textContent =
          plainStage(j.cpuStage) || "İşlemci hazırlanıyor…";
        $("cpuFill").style.width =
          Math.max(4, Math.min(100, Number(j.cpuPercent) || 8)) + "%";
      }
      if (j.busy && j.previewFile && j.previewFile !== shownPreview) {
        shownPreview = j.previewFile;
        sync(s);
        await load(j.previewFile);
        toast(
          "İşlemci taslağı açıldı, ekran kartı ayrıntılı modeli hazırlıyor…",
        );
      }
      if (!j.busy) {
        $("progressFill").style.width = j.error || j.cancelled ? "0%" : "100%";
        if (j.variants) {
          for (const f of Object.values(j.variants)) {
            if (f) variantGroups[f] = j.variants;
          }
        }
        sync(s);
        if(j.installed)settings();
        if (j.error) throw Error(plainStage(j.error));
        if (j.cancelled) {
          toast("Üretim iptal edildi");
          return true;
        }
        if (j.file) {
          await load(j.file);
          if (j.warning) {
            $("warning").textContent = plainStage(j.warning);
            $("warning").hidden = false;
            if (j.cacheHit) toast("Kayıtlı önbellekten yüklendi");
            dialog("Karakter uyarısı", plainStage(j.warning));
          } else {
            $("warning").hidden = true;
            const baseMsg =
              plainStage(j.info) ||
              (shownPreview ? "Ekran kartı son modeli hazır" : "Model hazır");
            toast(
              j.cacheHit
                ? /önbellek/i.test(baseMsg)
                  ? baseMsg
                  : "Önbellekten yüklendi · " + baseMsg
                : baseMsg,
            );
          }
        }
        return false;
      }
      const sec = Math.floor((Date.now() - j.start) / 1000);
      const pct = Math.max(4, Math.min(99, Number(j.percent) || 10));
      $("progress").textContent =
        (plainStage(j.stage) || "Hazırlanıyor") +
        " · %" +
        pct +
        " · " +
        sec +
        " sn";
      $("progressFill").style.width = pct + "%";
      await wait(900);
    }
  } finally {
    if (state?.job) state.job.busy = false;
    $("make").disabled = false;
    $("progressWrap").hidden = true;
    $("hybridLanes").hidden = true;
    $("cancelMake").disabled = false;
    renderGameCopyUI();
  }
}
async function runSingleJob(
  overrideImg = null,
  overrideName = null,
  overrideSeed = null,
) {
  $("warning").hidden = true;
  const engine = flat() ? "outline" : $("engine").value;
  let image = overrideImg;
  if (!image && engine !== "base") {
    image = $("preview").src;
    if (!image.startsWith("data:"))
      image = await read(await (await fetch(image)).blob());
  }
  const rawSeed = $("seed").value.trim();
  const parsedSeed = rawSeed ? Number.parseInt(rawSeed, 10) : NaN;
  const seedVal =
    overrideSeed !== null
      ? overrideSeed
      : ["gpu", "hybrid"].includes(engine) &&
          Number.isFinite(parsedSeed) &&
          parsedSeed > 0
        ? parsedSeed
        : null;
  await api("make", {
    engine,
    source: selected,
    image,
    cleaned: overrideImg ? false : cleanedImage,
    accelerate: Boolean($("accelerate").checked),
    kind: $("kind").value,
    depth: +$("depth").value,
    edge: $("edge").value,
    mask: typed ? "alpha" : $("mask").value,
    mode: $("kind").value === "character" ? $("mode").value : "static",
    propMode: $("kind").value === "character" ? $("propLock").value : "none",
    propLock: $("kind").value === "character" ? $("propLock").value : "none",
    mixamo: Boolean($("mixamo")?.checked),
    jointAdjust:
      $("kind").value === "character"
        ? {
            shoulder: +$("adjSh").value || 0,
            hip: +$("adjHip").value || 0,
            knee: +$("adjKnee").value || 0,
          }
        : null,
    budget: $("budget").value,
    name: overrideName || $("name").value,
    preset: $("quality").value,
    guidance: $("guidance").value,
    seed: seedVal,
    forceFresh: Boolean($("forceFresh")?.checked),
    high: $("quality").value === "high",
  });
  return await follow();
}
$("make").onclick = async () => {
  if(!flat()&&!$("setupNotice").hidden)return getEngine($("engine").value);
  if (isAppBusy()) return;
  const varN =
    !flat() && ["gpu", "hybrid"].includes($("engine").value)
      ? Math.max(1, Math.min(3, Number($("varCount").value) || 1))
      : 1;
  if (varN > 1) {
    const baseName = ($("name").value || "Model").trim();
    const rawSeed = $("seed").value.trim();
    const parsedBase = rawSeed ? Number.parseInt(rawSeed, 10) : NaN;
    const baseSeed =
      Number.isFinite(parsedBase) && parsedBase > 0
        ? parsedBase
        : Math.floor(100000 + Math.random() * 899000);
    for (let k = 0; k < varN; k++) {
      const stop = await runSingleJob(
        null,
        baseName + "_v" + (k + 1),
        baseSeed + k * 7919,
      );
      if (stop) return;
    }
  } else {
    const cancelled = await runSingleJob();
    if (cancelled) return;
  }
  while (batchQueue.length) {
    const next = batchQueue.shift();
    renderQueue();
    const stop = await runSingleJob(next.src, next.name);
    if (stop) break;
  }
};
$("quit").onclick = async () => {
  await api("quit");
  renderer.setAnimationLoop(null);
  clearInterval(heartbeat);
  document.body.textContent = "OEMK kapatıldı. Pencereyi kapatabilirsin.";
  window.close();
};
settings();
updateGameProfileHint();
hardware();
sync(await api("state"));
if (state.gpu) $("engine").value = "gpu";
else if (state.cpu) $("engine").value = "cpu";
else $("engine").value = "cpu";
$("quality").value = "normal";
settings();
if (state.files?.length)
  await load(state.files.includes("Ev.glb") ? "Ev.glb" : state.files[0]);
if (state.job?.busy) follow();
const heartbeat = setInterval(() => api("state").catch(() => {}), 45000);
