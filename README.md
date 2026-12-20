<p align="center"><img src="Studio/web/OEMK.png" width="104" alt="OEMK"></p>

# OEMK · Tamamen Açık Kaynak Yerel 3B Atölye

Tek bir görselden oyun nesnesi üret, karakterin elindeki veya sırtındaki eşyaları çıkarıp ayır, iskelet ve animasyon ekle veya logonu hacimli bir modele dönüştür. **Tamamen açık kaynaklıdır ([MIT Lisansı](LICENSE))** ve yerel bilgisayarında çevrimdışı çalışır.

**[Windows paketini indir](https://github.com/jesraus/OEMK/releases/latest) · [Kurulum Kılavuzu](KURULUM.md) · [Esinlenilen Kaynaklar](KAYNAKLAR.md) · [Lisans (MIT)](LICENSE) · [Sürüm notları](CHANGELOG.md)**

100% open-source (MIT) local image-to-3D studio for Windows. Generate assets with optimized TripoSR (CPU) or TRELLIS.2 (NVIDIA GPU), clean or detach handheld/back character props in 2D & 3D (`-Props.glb`), extrude logos and text, extract or adapt character skeletons with pose compensation, preview animations, and export GLB files for Three.js or Blender. The interface is in Turkish. Download the latest Windows ZIP, extract it, then run `pwsh -File ./Kur.ps1 -SkipGPU -SkipSkin` to install the CPU edition.

![OEMK karanlık temada gerçek TRELLIS.2 ev modeli](docs/ev.png)

## Hangi aracı seçmeliyim?

| Girdi | Önerilen yol | Ne beklemelisin? |
|---|---|---|
| Genel nesne | TripoSR ile hızlı deneme | Tek görselden tahmin edilen renkli yüzey |
| Ev ve yapı | TRELLIS.2 ile çatı ve iki cephenin göründüğü bir açı | Dış cephe modeli. Mimari plan veya iç mekân oluşturmaz. |
| Ekipman | Arka planı sadeleştir, nesnenin tamamını göster | Örneğin ayrı bir kılıç veya çanta. Bağlantı noktasını oyunda seç. |
| Aksesuar | Ürünü yakın çek, silueti kesme | Oyun kopyası için düşük üçgen hedefi |
| Logo ve amblem | Şeffaf PNG veya SVG ile dış hat çıkarma | Dokulu ön ve arka yüz, renkli kenar, iç boşluklar |
| Harf ve yazı | Metin gir veya görsel yükle | Yazı tipi, renk ve kalınlık ayarlı kabartma |
| Karakter ve canlı | Önden, tam boy, ayrık uzuvlar veya mevcut GLB | Orijinal, uyarlanmış rig + 10 hareket, sadece iskelet, tümü veya SkinTokens |

**Hızlı başlangıç** — Sol panelden türü seç, görselini ekle ve üretim motorunu belirle. Üretimin ardından sürümü sağdaki arşivden seç. Modeli fareyle çevir ve kaydırma tekerleğiyle yakınlaştır. Sağ üstteki tema düğmesi açık ve karanlık görünüm arasında geçiş yapar; seçimin sonraki açılış için saklanır. Önizlemedeki **PNG kaydet** düğmesi mevcut açının görüntüsünü indirir.

Logo motoru CPU üzerinde maskeden dış hatları çıkarır ve bu hatlara hacim verir. SVG önce piksellere çevrilir. Kalınlık uzun kenarın %1–40’ı arasında ayarlanır. Fotoğraf, çizim veya yazıdaki küçük boşlukları önizlemede kontrol et.

![OEMK içinde logo modeli](docs/logo.png)

## Kurulum

Windows x64 üzerinde PowerShell 7, Node.js 24 ve npm, Git ve güncel Edge kullan. Blender çıktısı için kurulu herhangi bir güncel Blender sürümü (otomatik algılanır) gerekir. Tam kurulum için en az 30 GB boş alan önerilir. Model dosyaları GitHub paketinin dışında tutulur ve kurulumda kendi kaynaklarından indirilir. Tam model seti yaklaşık 19,6 GB’tır.

1. [En yeni sürümden](https://github.com/jesraus/OEMK/releases/latest) `OEMK-Windows.zip` dosyasını indir ve bir klasöre (örneğin `C:\OEMK`) çıkar.
2. **Sıfır kurulum — doğrudan `OEMK.exe`’ye çift tıkla**: Bilgisayarda Node.js, paketler veya hızlı 3D motoru (Modelado / TripoSR) eksikse `OEMK.exe` ilk açılışta hepsini canlı ilerlemeyle **otomatik kurar** ve uygulamayı açar. NVIDIA 8 GB+ ekran kartın varsa uygulama içinden tek tıkla **`⬇ GPU Kur (~19 GB)`** veya klasördeki `Kurulum.bat` ile TRELLIS.2 1024 PBR motorunu da ekleyebilirsin.
3. Terminalden kurmak istersen `Kur.ps1` dosyasının bulunduğu klasörde aşağıdaki seçeneklerden birini çalıştırabilirsin. Başlatıcıyı (`OEMK.exe`) yanındaki `Studio` klasörüyle birlikte tut. Kaynakları [launcher.cs](Studio/launcher.cs) ve [build.ps1](Studio/build.ps1) içindedir.

| Kurulum | Komut |
|---|---|
| Sadece arayüz ve yerel paketler (30 sn) | `powershell -ExecutionPolicy Bypass -File ./Kur.ps1 -UiOnly` |
| İşlemci, logo, yazı ve insansı hareketleri | `powershell -ExecutionPolicy Bypass -File ./Kur.ps1 -SkipGPU -SkipSkin` |
| İşlemci ve NVIDIA GPU (TRELLIS.2 1024) | `powershell -ExecutionPolicy Bypass -File ./Kur.ps1 -SkipSkin` |
| Tüm motorlar | `powershell -ExecutionPolicy Bypass -File ./Kur.ps1` |

TRELLIS.2 için CUDA 13 uyumlu NVIDIA sürücüsü gerekir. SkinTokens için WSL üzerinde adı `Ubuntu` olan bir dağıtım, C++23, CMake 3.25+, Ninja ve Git gerekir. Ubuntu 26.04 ile GCC 15 üzerinde sınandı. SkinTokens kurulacaksa önce Ubuntu terminalinde çalıştır.

```sh
sudo apt-get update
sudo apt-get install cmake ninja-build g++ git nlohmann-json3-dev
```

## Karakter ve animasyon

Karakter ve canlı kategorisinde hem görselden üretimde hem de **Açık modeli işle** ile mevcut GLB dosyalarında beş çıktı seçeneği sunulur:

| Çıktı seçeneği | Ne üretir? |
|---|---|
| **Tümü · Orijinal + Rig + İskelet** | Ham orijinal GLB (`-Original.glb`), 19 kemikli uyarlanmış rig + 10 hareket (`.glb`) ve gerçek hiyerarşik kemiklerle ayrı iskelet GLB (`-Skeleton.glb`). Önizleme çubuğundan üçü arasında tek tıkla geçilir ve aktif olan GLB, Blender veya Three.js’e aktarılır. |
| **Uyarlanmış rig + 10 hareket** | Gövde merkezini ve eklemleri ayrı dilimlerden ölçüp rigli model üretir; yanında ham orijinal kopyayı da saklar. |
| **Sadece iskelet · 10 hareket** | Three.js ve Blender’da doğrudan görünen kemik geometrisiyle gerçek hiyerarşik eklemleri ve 10 klibi ayrı GLB olarak çıkarır. Model zaten iskeletli veya animasyonluysa mevcut kemik ve klipler bozulmadan korunur. |
| **Orijinal GLB (değiştirmeden)** | Sadeleştirme (`optimize`) ve rig uygulamadan modeli olduğu gibi kaydeder. |
| **SkinTokens · Otomatik iskelet** | CPU üzerinde farklı gövdelere kemik ve ağırlık tahmin eder (deneysel). |

**Poz telafisi, 2D/3D eşya çıkarma ve ayırma** — Karakterin elinde kılıç/asa veya sırtında çanta/pelerin varsa:
- **2D (Üretimden önce)**: **Görselden el/sırt eşyası çıkar (2D)** penceresinde fırça silgisi veya tek tıkla **Otomatik çıkıntı temizle** ile eşyaları 3D üretim başlamadan silebilirsin; temizlenen şeffaf görsel doğrudan `--keep-background` / alfa korumalı işlenir.
- **3D (Model üzerinde)**: **Eşya işleme (El / Sırt)** menüsünden eşyaları `Sol/Sağ ele kilitle`, `El/sırt eşyasını çıkar (temiz karakter)` veya `El/sırt eşyasını ayır (ayrı -Props.glb)` seçebilirsin. Ayrılan eşyalar önizleme çubuğundaki **Eşyalar** sekmesinden ayrı incelenip dışa aktarılır.

Otomatik iskeletleyici gövde eksenini ham sınır kutusundan değil, gövde/bacak dilimlerinin yoğun medyanından hesaplar; kol ve bacak açıları kuaterniyonla telafi edilir. Yan yatmış veya aşırı eğik bir pozda bozuk koşu üretmemek için işlem atlanır, Türkçe uyarı gösterilir ve orijinal model korunur.

## Hız ve Kalite İyileştirmeleri

- **Yerel BiRefNet AI Arka Plan Silme (`✨ AI Arka Plan Sil`)**: 3D üretime başlamadan önce `birefnet.gguf` (1024-cascade) ile arka planı anında temizleyip sonucu doğrulama ve gerekirse 2D fırçayla düzeltme.
- **Tohum (`Seed`), Detay Bağlılığı (`Guidance`) ve Çoklu Aday (1–3 Varyant)**: TRELLIS.2 için `--seed`, `--gss`/`--gsh` keskin detay kontrolü ve tek tıkla 2–3 farklı tohumla aday model üretimi.
- **Canlı PBR & Işık Stüdyosu (`🎨 PBR & Işık Stüdyosu`)**: 4 hazır ışık ortamı (`Stüdyo`, `Gün Işığı`, `Dramatik Rim`, `Gece / Neon`), canlı keskinlik/kabartma/canlılık/roughness/metalness ayarı ve yeni `-PBR.glb` olarak kalıcı kaydetme.
- **Çoklu Format, LOD Paketi ve Mixamo / Unity Humanoid**: Tek tıkla `.OBJ`, 3D baskı/CAD uyumlu Binary `.STL`, otomatik `LOD1` (16K) + `LOD2` (5K) paketi ve `mixamorig:` kemik adlandırması.
- **Deneme Sahnesi Canlı Eşya Soketi (`⚔ Tak`) & 360° Video (`🎬 360°`)**: WASD Deneme Sahnesi’nde karakterin Sağ El / Sol El / Sırt kemiğine canlı eşya takıp test etme ve tek tıkla 360° WebM vitrin videosu indirme.
- **TRELLIS.2 1024 Netlik & 2K/4K PBR**: GPU bulunan sistemlerde varsayılan motor **TRELLIS.2 · GPU PBR** olarak açılır; **Yüksek (`--res 1024 --atlas 2048`)** ve **Ultra (`--res 1024 --tex-res 1024 --atlas 4096 --steps 16`)** profilleri `shape_flow_1024` / `tex_flow_1024` (DINOv3@1024) ile Meshy/Tripo seviyesinde keskin geometri ve PBR doku üretir.
- **UV Dikişi Korumalı Sadeleştirme (`Studio/motion.mjs`)**: Dokulu modellerde `lockBorder: true` ve `error: 0.0012` ile UV sınırları korunur; varsayılan bütçe **64.000** üçgen (veya **120.000 / Orijinali koru**) olarak yükseltildi.
- **Stüdyo 3D Önizleme**: Tüm PBR haritalarında maksimum anizotropik filtreleme (`maxAnisotropy`) ve 3 noktalı stüdyo aydınlatması.
- **Görsel ön-işleme (`Studio/preprocess.mjs`)**: Şeffaf görsellerde boş kenarları kırpıp özneyi kare çerçevede ortalar; yüksek profillerde 1536 px çözünürlüğe kadar keskinliği korur.
- **TripoSR / Modelado profilleri**: **Hızlı** (`192`), **Dengeli** (`256`) ve **Yüksek** (`384 --step 1 --smooth 1`); şeffaf/2D-temizlenmiş görsellerde otomatik `--keep-background`.
- **SkinTokens CPU**: `skin-build.sh` içinde `-O3 -march=native` + `nproc` çekirdekli yerel derleme ve çalıştırmada `--postprocess` ağırlık temizleme.

Ayrıntılı kurulum için [KURULUM.md](KURULUM.md), esinlenilen tüm açık kaynak projeler ve lisanslar için [KAYNAKLAR.md](KAYNAKLAR.md) ile uygulama içindeki **ⓘ Açık Kaynak** penceresine bak.

SkinTokens CPU üzerinde farklı gövdelere kemik ve ağırlık tahmin eder. Otomatik yürüyüş klibi eklemez ve bazı modellerde UV dokusunu kaybedebilir. İnsansı hareket seti **Idle**, **Walk**, **Run**, **Jump**, **Fall**, **Crouch**, **Wave**, **Attack**, **Hit** ve **Death** (10 klip) animasyonlarından oluşur. Karakter seçildiğinde açılan **🎮 Deneme Sahnesi (WASD)** üzerinde sabit **Hasar Botu**, **Zıplama Engeli**, **Platform** ve **Çömelme Kapısı** ile karakteri canlı olarak test edebilirsin (ev, ekipman, aksesuar, logo ve yazılarda görünmez). Üretimden sonra özellikle omuzları, dizleri ve ayakların yere temasını kontrol et; gerekirse **Eklem ince ayarı** kaydırıcılarıyla düzelt.

Three.js aktarımında üretilen modül `actor.attachProp('./Esya-Props.glb', 'RightHand')` soket desteğini de içerir. Bilgisayarındaki hazır `.glb` modelleri doğrudan sürükleyip yükleyebilir, birden fazla görseli toplu kuyruğa ekleyebilir ve üretimi istediğin an iptal edebilirsin.

![OEMK canlı WASD karakter deneme sahnesi, Hasar Botu ve Zıplama Engeli](docs/arena.png)

## Blender

**GLB indir** seçeneği aktif modelin taşınabilir dosyasını verir. **Blender’da aç** o oturumda Rigger kuruluysa otomatik yükler. **Blender dosyası** düzenlenebilir bir `.blend` kopyası üretir. Entegrasyon `C:\Program Files\Blender Foundation\` altındaki en güncel Blender sürümünü otomatik algılar. GLB dosyasını başka bir Blender sürümüne elle de alabilirsin.

## Three.js

Önce **Proje klasörü ekle** ile oyunun ana klasörünü bir kez seç. **Projeye aktar** aktif model (orijinal, uyarlanmış veya sadece iskelet) ile yükleme modülünü yerleştirir. Aynı ad varsa yeni klasör kullanır. Oyunun kaynak dosyaları değişmez. Arayüzde verilen örneği kendi sahnene bir kez bağla.

| Proje türü | GLB | Yükleyici |
|---|---|---|
| Klasik web | `assets/models/OEMK/<ad>/` | GLB ile aynı klasör |
| `public` klasörlü proje | `public/assets/models/OEMK/<ad>/` | `src/oemk/` |

`three` ve `three/addons/` yollarının çözümlendiği bir projede örnek kullanım aşağıdaki gibidir. Dosya yolunu arayüzdeki gerçek adla değiştir. Sahne ve çizim döngüsü mevcut oyundan gelir.

```js
import { addOEMK } from './assets/models/OEMK/Atlas/Atlas.mjs';

const actor = await addOEMK(scene);
actor.model.position.set(0, 0, 0);
if (actor.clips.includes('Walk')) actor.play('Walk');

// Oyunun her karesinde geçen süreyi saniye cinsinden ilet.
function updateCharacter(deltaSeconds) {
  actor.update(deltaSeconds);
}
```

Alt dizinden yayınlanan oyunlarda `addOEMK(scene, modelUrl)` ile özel bir adres verebilirsin. Sabit modellerde `actor.model` yeterlidir.

## Geliştirme ve gizlilik

Model indirmeden örnek arşivini incelemek, logo ve yazı üretmek, iskelet çıkarmak veya testleri çalıştırmak için kaynak dizininde aşağıdaki komutları kullan. Proje seçici gibi Windows işlevleri için EXE gerekir.

```powershell
cd Studio
npm ci --ignore-scripts
npm test
npm start
```

Tarayıcıdan `http://127.0.0.1:47639` adresini aç. Açılışta işlemci, bellek ve ekran kartı bilgileri yerel olarak okunur. **Çıkış** yerel sunucuyu kapatır. Kurulumdan sonra üretim çevrimdışı çalışır. Görseller, oyun klasörleri veya çıktılar otomatik yayımlanmaz.

| Konum | İçerik |
|---|---|
| `Studio/assets` | Örnekler, oluşturulan GLB ve Blender dosyaları |
| `Studio/runs` | İş başına kaynak ve ara dosyalar |
| `Studio/engines` | Yerel motorlar ve model ağırlıkları |
| `Studio/projects.json` | Eklediğin oyun klasörleri |
| `Studio/Deneme` | Oyuna dokunmadan aktarım deneme alanı |

## Sorun giderme

- **GPU belleği yetmiyor.** GPU kullanan diğer işleri kapat veya TripoSR seç. RAM miktarı ekran kartının belleğinden ayrıdır.
- **Yazıda boşluklar doluyor.** Daha büyük bir kaynak ve şeffaf arka plan kullan. Önizlemede özellikle B, 8 ve O karakterlerini kontrol et.
- **Arka yüz doğru çıkmadı.** Tek fotoğrafta görünmeyen ayrıntılar tahmin edilir. Nesneyi çapraz açıdan, sade arka planla yeniden dene.
- **Üçgen sayısı hedefin üstünde.** Sadeleştirme, yüzey hatasını sınırlar. Üçgen bütçesi yaklaşık bir hedeftir.
- **Karakter kayıyor veya eldeki nesne bükülüyor.** **Tümü** seçeneğiyle orijinal kopyayı koru, elde silah/asa varsa **El eşyası kilidi** (Sol / Sağ) seç. Birbirine değen uzuvları mümkünse Blender’da ayır.
- **Three.js dosyayı bulamıyor.** GLB’nin adresini tarayıcıda açarak sınayıp modülün yolunu ve sunucu kökünü kontrol et.

## Örnek ölçümler ve sınırlar

Ryzen 9 8940HX, 16 GB RAM ve RTX 5060 Laptop 8 GB ile Atlas görseli üzerinde ölçüldü. Süreler yalnızca ham model üretimidir.

| Motor | Süre | Ham üçgen | Oyun kopyası |
|---|---:|---:|---:|
| Modelado / TripoSR 256 CPU | 27,8 sn | 101.128 | 24.000 |
| TRELLIS.2 GGUF 512 CUDA | 102,2 sn | 143.550 | 35.996 |

![TripoSR örneği](Studio/web/cpu.png)
![TRELLIS.2 örneği](Studio/web/gpu.png)

İki modelin 19 kemik ve beş kliple Blender’a aktarımı doğrulandı. Three.js test projesinde iki GLB için tüm kliplerde yüzey noktaları hareket etti. SkinTokens CPU örneği 22 kemik üretti. Örnek ve üretilen GLB’ler (ev, logo, yazı, uyarlanmış karakter ve sadece iskelet) Khronos `gltf-validator` doğrulamasından sıfır hata ile geçti. Yeni bir bilgisayarda sıfırdan kurulum ayrıca sınanmadı.

Uyum yüzdesi OEMK’nin yerel donanım hedeflerine göre hesaplanır. Netlik yüzdesi giriş görselinde kenar kontrastını ölçer. Bu değerler üretim başarısını veya nihai model kalitesini garanti etmez. Bir fotoğrafın göstermediği yüzeyler tahmin edilir.

## Bağımlılıklar

- [Modelado](https://github.com/alegauss/modelado) ve [TripoSR](https://github.com/VAST-AI-Research/TripoSR)
- [Microsoft TRELLIS.2](https://github.com/microsoft/TRELLIS.2) için [trellis.cpp](https://github.com/pwilkin/trellis.cpp) Windows CUDA çalışma zamanı ve [GGUF ağırlıkları](https://huggingface.co/ilintar/trellis2-gguf)
- [SkinTokens CPU](https://github.com/localai-org/skin-tokens.cpp) ve [F16 ağırlıkları](https://huggingface.co/LocalAI-io/SkinTokens-GGUF)
- [Rigger](https://github.com/asu37/Rigger), [Blender](https://www.blender.org/), [Three.js](https://threejs.org/), [glTF Transform](https://gltf-transform.dev/), [sharp](https://sharp.pixelplumbing.com/) ve [d3-contour](https://github.com/d3/d3-contour)

Bu bileşenlerin her biri kendi lisansına tabidir. Üretimler yerel çalışır. Görseller ve kullanıcı projeleri GitHub’a otomatik gönderilmez.
