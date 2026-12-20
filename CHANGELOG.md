# Sürüm notları

## v1.7.0 · 21 Aralık 2026

- **Sıfır Kurulum · Tek Tıkla `OEMK.exe` Otomatik Kurulum (`launcher.cs`)**:
  - `OEMK-Windows.zip` çıkarılıp doğrudan **`OEMK.exe`**’ye tıklandığında eksik olan her şey otomatik kurulur (Node.js veya komut satırı gerekmez):
    1. **[1/4] Taşınabilir Node.js**: Bilgisayarda Node.js yoksa resmi `node-v22.14.0-win-x64.zip` (~33 MB) otomatik indirilip `Studio\engines\nodejs` içine çıkarılır.
    2. **[2/4] Uygulama Paketleri**: `Studio\node_modules` eksikse otomatik kurulur (~15 sn).
    3. **[3/4] Hızlı 3D Motoru (Modelado + TripoSR)**: Hiçbir 3D motoru kurulu değilse ilk açılışta tek seferlik SHA-256 doğrulamalı Modelado + TripoSR (~1,7 GB) canlı MB ilerlemesiyle sessizce kurulur (istersen açılış ekranından `Atla` ile anında arayüze geçilebilir).
    4. **[4/4] Anında Açılış**: Sonraki açılışlarda tüm kontroller `0 ms` geçer ve uygulama ~1,5 sn’de açılır; NVIDIA 8 GB+ GPU sahipleri isterse uygulama içinden tek tıkla **`⬇ GPU Kur (~19 GB)`** ile TRELLIS.2 1024 PBR ekleyebilir.

## v1.6.0 · 21 Aralık 2026

- **3×–4× Hızlandırma Paketi (TRELLIS.2 GPU + PBR Son-İşleme)**:
  - **TRELLIS.2 GPU (`server.mjs`)**: Tüm profillerde F16 Tensor Core hızlandırmalı `--fa-fast` etkinleştirildi; `Turbo`, `Hızlı PBR` ve `Yüksek (1024)` profillerinde 40–120 sn süren tek çekirdekli CPU `xatlas` darboğazı `<1 sn` süren `--box-uv` ile değiştirildi; `Yüksek 1024` için `--steps 9 --max-tokens 28672` ile 6–8 dk süren üretim ~2 dk’ya indirildi.
  - **Yeni Varsayılan Profil**: **Hızlı PBR · 512 / 2K + Normal (~45 sn)** varsayılan seçili gelir (otomatik PBR keskinleştirme + tangent-space normal haritasıyla yüksek netlikte hızlı çıktı).
  - **4×–16× Hızlı PBR Son-İşleme (`preprocess.mjs`)**: Normal haritası üretimi 1024 px tavanlı ve hızlı PNG sıkıştırmayla (`compressionLevel: 2`) saniyenin altında tamamlanır ve GLB boyutunu küçültür.
- **`.bat` Bağımsız Uygulama İçi 1-Tıkla Kurulum (`⬇ CPU Kur` / `⬇ GPU Kur`)**: `Kurulum.bat` olmasa bile uygulama içinden doğrudan `Kur.ps1` ile tek tıkla TripoSR (~2 GB) veya TRELLIS.2 (~19 GB) kurulumu başlatılır (`Kurulum.bat` da `OEMK-Windows.zip` içinde yer almaya devam eder).

## v1.5.3 · 21 Aralık 2026

- **Eksik Motor (`trellis-cli.exe ENOENT` / `modelado-cli.exe ENOENT`) Koruması & Uygulama İçi Kurulum Düğmesi (`server.mjs`, `app.js`)**:
  - `state.gpu` ve `state.cpu` kontrolleri artık hem `.exe` ikilisini hem model ağırlıklarını birlikte doğrular; kurulu olmayan motorlar menüde `(Kurulu değil)` olarak işaretlenir.
  - Kurulu olmayan bir motorla üretim başlatılırsa ham `spawn ... ENOENT` yerine anlaşılır Türkçe yönlendirme gösterilir.
  - Sol panele eksik motor durumunda otomatik görünen **`⬇ Motorları Kur (Kurulum.bat)`** tek tıkla kurulum düğmesi (`/api/setup`) eklendi.

## v1.5.2 · 21 Aralık 2026

- **`OEMK.exe` "Yanıt Vermiyor" Donma Düzeltmesi (`launcher.cs`)**:
  - Tüm ağ, paket kurulumu (`npm ci`) ve sunucu başlatma işlemleri gerçek bir arka plan iş parçacığına (`Thread`) taşındı; açılış ekranı artık gerçek WinForms mesaj döngüsü (`Application.Run`) ve akıcı hareketli ilerleme çubuğuyla çalışır, Windows hiçbir koşulda **(Yanıt Vermiyor)** uyarısı vermez.
  - Windows WPAD/proxy algılamasına takılabilen `HttpWebRequest` yerine `< 2 ms` yanıt veren doğrudan `TcpClient` sağlık kontrolüne geçildi.
  - `node.exe` artık asılı pipe bırakmadan temiz başlatılır (`EPIPE` çökme riski giderildi); hata oluşursa gerçek teşhis çıktısı `Studio\server-error.log` dosyasına yazılır.

## v1.5.1 · 21 Aralık 2026

- **İlk Kurulum & "Yerel Sunucu Açılamadı" Kalıcı Düzeltmesi (`launcher.cs`, `Kurulum.bat`, `Kur.ps1`, `server.mjs`)**:
  - `OEMK.exe` artık `Studio\node_modules` eksikse ilk açılışta paketleri **otomatik kurup** sunucuyu başlatır (`OEMK-Windows.zip` çıkarıp doğrudan çift tıklamak yeterli).
  - `node.exe` bulunamadığında `C:\Program Files\nodejs`, `%LOCALAPPDATA%\Programs\nodejs` ve `PATH` yollarını otomatik tarar; Node.js hiç kurulu değilse indirme sayfasını (`nodejs.org`) açmayı önerir.
  - Başlatıcı artık `server.mjs` hata çıktısını yakalayıp açılış ekranını kapatarak gerçek hata sebebini gösterir ve `Studio\server-error.log` dosyasına yazar; yavaş disklerde başlangıç bekleme süresi 20 sn’ye çıkarıldı.
  - Komut satırı veya PowerShell 7 bilmeyenler için çift tıklanabilir **`Kurulum.bat`** kurulum sihirbazı eklendi; `Kur.ps1` Windows PowerShell 5.1 ve 7 ile tam uyumlu hâle getirildi (`-UiOnly` seçeneği eklendi).

## v1.5.0 · 21 Aralık 2026

- **Yerel BiRefNet AI Arka Plan Silme (`✨ AI Arka Plan Sil` + `/api/bgremove`)**: 3D üretime geçmeden önce yerel GPU `birefnet.gguf` (1024-cascade) ile arka planı anında temizleyip sonucu önizlemede görme ve gerekirse 2D temizleyiciyle düzeltme.
- **Tohum (`Seed`) + Detay Bağlılığı (`Guidance`) + Çoklu Aday Üretimi (1–3 Varyant)**: TRELLIS.2 için `--seed`, `--gss` / `--gsh` keskin detay bağlılığı ve tek tıkla 2–3 farklı tohumla çoklu aday üretimi eklendi.
- **Canlı PBR & Işık Stüdyosu (`/api/retexture`)**: 4 hazır ışık ortamı (`Stüdyo`, `Gün Işığı`, `Dramatik Rim`, `Gece / Neon`), canlı Doku Keskinliği / Normal Kabartma / Canlılık / Roughness / Metalness kaydırıcıları ve ayarları yeni `-PBR.glb` dosyasına kalıcı kaydetme eklendi.
- **Çoklu Format & Oyun Motorları (`formats.mjs`, `motion.mjs`)**: Tek tıkla Wavefront `.OBJ` ve Binary `.STL` (3D baskı/CAD) indirme, otomatik `LOD1` (16K) + `LOD2` (5K) paketi üretimi (`/api/lods`) ve karakterlerde **Mixamo / Unity Humanoid (`mixamorig:`)** kemik adlandırma seçeneği eklendi.
- **Deneme Sahnesi Canlı Eşya Soketi (`⚔ Tak`) & 360° Vitrin Videosu (`🎬 360°`)**: WASD Deneme Sahnesi’ndeki karakterin Sağ El / Sol El / Sırt kemiğine arşivdeki herhangi bir `-Props.glb` veya ekipmanı canlı takıp ölçeklendirme ve tek tıkla 360° dönen `.webm` video kaydı eklendi.

## v1.4.2 · 21 Aralık 2026

- **Motor Bazlı Dinamik Kalite Profilleri (`app.js`)**: TripoSR (CPU) seçildiğinde kalite menüsü artık gerçek `192 / 256 / 384` çözünürlük ve süre etiketlerini, TRELLIS.2 (GPU) seçildiğinde `512 / 1024 · 1K/2K/4K PBR` etiketlerini gösterir.
- **2D Eşya Temizleyici & Toplu Kuyruk Düzeltmeleri (`app.js`)**: Sihirli Değnek sonrası yeniden açılışta araç düğmesi/etiketi sıfırlanması düzeltildi, `Ctrl+Z` geri alma kısayolu eklendi; üretim iptal edildiğinde toplu kuyruk artık bir sonraki görsele geçmeden durur.
- **Canlı İlerleme, Arena & Blender Dayanıklılığı (`server.mjs`, `arena.js`, `blender.py`, `index.html`)**: TRELLIS.2 `[flow]` yüzde taşma hatası (erken `%82` takılması) düzeltildi; Deneme Sahnesi’nde ölüm zamanlayıcısı ve bot vurulma parlaklığı temizlendi; `blender.py` Rigger eklentisi yoksa çökmeden `.blend` üretecek şekilde korumaya alındı; açılışta DirectML kutucuğu ve başlık titremesi giderildi.

## v1.4.1 · 21 Aralık 2026

- **Otomatik PBR Doku Keskinleştirme & Tangent-Space Normal Map (`preprocess.mjs` + `motion.mjs`)**: Üretilen dokulu modellerin `baseColorTexture` PNG atlasına kenar koruyucu keskinleştirme uygulanır ve eksik olan PBR `normalTexture` otomatik sentezlenerek yüzey detayları (zırh çizgileri, kumaş kıvrımları, taş/ahşap dokusu) belirginleştirilir.
- **Küçük Görsellerde Otomatik Netleştirme**: 720 px altındaki düşük çözünürlüklü girdiler TRELLIS.2/TripoSR öncesi Lanczos3 ile 1024 px’e yükseltilip hafifçe keskinleştirilir.
- **Kod ve Disk Temizliği**: TRELLIS.2 üretimi sonrası `runs/` içinde kalan 70–150 MB’lık geçici `base.ply` dosyaları otomatik temizlenir; arayüzdeki eski `5 hareket` / `1.2` metinleri `10 hareket` / `1.4.1` olarak tutarlı hâle getirildi.

## v1.4.0 · 21 Aralık 2026

- **TRELLIS.2 1024 Geometri + 2K/4K PBR Netlik Profili**: Diskte kurulu `shape_flow_1024.gguf` ve `tex_flow_1024.gguf` (4× daha yüksek DINOv3@1024 görsel çözümleme) etkinleştirildi. GPU kurulu bilgisayarlarda **TRELLIS.2 · GPU PBR** varsayılan motor olarak seçilir; 4 kademe profil eklendi (**Hızlı 512/1K**, **Dengeli 512/2K**, **Yüksek 1024/2K**, **Ultra 1024 + 4K PBR**).
- **UV Dikişlerini Koruyan Sadeleştirme (`motion.mjs` `optimize`)**: PBR UV dokulu modellerde doku kenarlarını bulanıklaştıran `weld()` + `lockBorder: false` hatası düzeltildi (`lockBorder: true`, `error: 0.0012`); hedef üçgen seçeneklerine **64.000 · Yüksek Netlik** (yeni varsayılan) ve **120.000 · Stüdyo** eklendi.
- **Stüdyo Kalitesinde 3D Önizleme (`app.js`)**: Tüm PBR dokularında maksimum anizotropik filtreleme (`maxAnisotropy`), 2.5× yüksek DPI çizimi ve 3 noktalı stüdyo aydınlatması (ana + soğuk kenar + dolgu ışığı) eklendi.
- **Canlı 1024 İlerleme Takibi**: `trellis-cli` `[1..7/7]` ve `[flow] n/m` çıktıları anlık yüzde çubuğuna bağlandı.

## v1.3.0 · 21 Aralık 2026

- **Canlı WASD Karakter Deneme Sahnesi (`Studio/web/arena.js`)**: Karakter seçildiğinde veya üretildiğinde otomatik açılan, her zaman tutarlı **Hasar Botu** (can barı, vurma tepkisi, geri sekme, hasar sayısı ve otomatik yenilenme), **Zıplama Engeli**, **2 kademeli Zıplama Platformu** ve **Çömelme Kapısı** eklendi. Ev, aksesuar, ekipman, logo ve yazılarda otomatik kapanır ve görünmez.
- **10 Oyun Animasyonu + Hız + Eklem İnce Ayarı**: `Idle`, `Walk`, `Run`, `Jump`, `Fall`, `Crouch`, `Wave`, `Attack`, `Hit`, `Death` klipleri, oynatma hızı kaydırıcısı (`0.25x–2.0x`) ve Omuz/Kalça/Diz ince ayar kaydırıcıları eklendi.
- **3D Eşya Kesiminde Delik Kapatma ve Ayrı Düğümler**: El ve sırt eşyaları ayrıldığında kesilen gövde yüzeyi üçgen fanıyla kapatılır; ayrılan eşyalar `-Props.glb` içinde `HandProp_Right` / `HandProp_Left` / `BackProp` adlarıyla ayrı düğümler olarak saklanır.
- **Three.js Soketle Eşya Takma (`attachProp`)**: Aktarılan karakter modülü artık `actor.attachProp('./Esya-Props.glb', 'RightHand')` yardımcı fonksiyonunu içerir.
- **Dışarıdan `.glb` Yükleme, Sihirli Değnek, İptal, Arşiv Yönetimi ve Toplu Kuyruk**:
  - Hazır `.glb` dosyaları doğrudan sürüklenip arşive yüklenebilir; birden fazla görsel seçilince toplu kuyrukla arka arkaya üretilir.
  - 2D eşya temizleyicide renk seçici **🪄 Sihirli değnek** eklendi.
  - Gerçek zamanlı ilerleme çubuğu (`%` ve tahmini kalan süre), **✕ Üretimi iptal et**, arşivden **Ad değiştir / Sil**, **DirectML GPU hızlandırma** kutucuğu ve otomatik **Blender sürüm algılama** eklendi.

## v1.2.0 · 21 Aralık 2026

- **2D ve 3D el/sırt eşyası çıkarma ve ayırma**:
  - Karakter görseli yüklendiğinde üretimden önce **Görselden el/sırt eşyası çıkar (2D)** penceresiyle fırça silgisi, geri getirme, geri alma ve tek tıkla otomatik yan çıkıntı temizleme eklendi.
  - 3D aşamada **Eşya işleme (El / Sırt)** menüsüne `El/sırt eşyasını çıkar (temiz karakter)` ve `El/sırt eşyasını ayır (ayrı -Props.glb)` seçenekleri ile önizlemede **Eşyalar** sekmesi eklendi.
- **Motor ve hız iyileştirmeleri**:
  - `Studio/preprocess.mjs`: Şeffaf görsellerde boş kenar kırpma + kare ortalama ve büyük görsel ön ölçekleme.
  - TripoSR/Modelado ve TRELLIS.2 CUDA için **Hızlı / Dengeli / Yüksek** profilleri (`192/256/384`, `--keep-background`, `--fa-fast`, `--steps 8 --box-uv`, çok çekirdekli `--threads`).
  - SkinTokens için `--postprocess` ağırlık temizleme ve `skin-build.sh` içinde `-O3 -march=native` + tüm çekirdekler (`nproc`).
  - `Studio/motion.mjs` içinde sıfır bellek ayırmalı hızlı skaler ağırlıklandırma döngüsü.
- **OEMK açılış ekranı ve tam açık kaynak belgelendirmesi**:
  - `OEMK.exe` açılış ekranı büyük **OEMK** başlığı ve açık kaynak alt başlığıyla yenilendi.
  - Kök dizine [LICENSE](LICENSE) (MIT), [KURULUM.md](KURULUM.md) ve [KAYNAKLAR.md](KAYNAKLAR.md) eklendi; uygulama üst çubuğuna **ⓘ Açık Kaynak** (kurulum, esinlenilen kaynaklar ve iyileştirmeler) penceresi eklendi.

## v1.1.0 · 21 Aralık 2026

- **Çoklu nesne kategorileri**: Genel nesne, ev ve yapı, ekipman, aksesuar, logo ve amblem, harf ve yazı ile karakter ve canlı modları eklendi. Sabit nesnelerde iskelet varsayılan olarak kapalıdır.
- **Logo ve yazı dış hat motoru (`outline.mjs`)**: PNG, JPEG, WebP, SVG ve doğrudan metin girdilerinden iç boşlukları koruyan hacimli 3B kabartma GLB üretimi eklendi.
- **Karakter çıktısı ve iskelet soyutlama**: Orijinal ham GLB (değiştirmeden), uyarlanmış 19 kemikli rig + 5 hareket, ayrı **Sadece iskelet** GLB (Three.js’de görünür kemik geometrisiyle) ve **Tümü** seçenekleri eklendi. Mevcut iskeletli GLB’lerde orijinal kemikler ve animasyonlar korunarak iskelet çıkarılır.
- **Poz telafisi ve el eşyası kilidi**: Gövde ekseni ham sınır kutusu yerine yoğun gövde/bacak dilimlerinden ölçülür; aşırı aykırı aksesuarlar ve kol/bacak asimetrisi sınırlanır; başlangıç poz açıları kuaterniyonla telafi edilir. Sol/Sağ el eşyası kilidi eklendi. Güvenilir olmayan pozlarda bozuk koşu yerine Türkçe uyarı verilerek orijinal model korunur.
- **Önizleme ve tema**: Orijinal / Uyarlanmış / İskelet tek tıkla önizleme anahtarı, mevcut açıdan **PNG kaydet** düğmesi, kalıcı karanlık mod (`themes.css` + açılış ekranı desteği) ve yeni bıyıklı OEMK simgesi eklendi.
- **Otomatik testler**: Logo/delik, elde eşya merkez koruması, T-pose/asimetrik poz koşu telafisi, güvensiz poz atlama ve mevcut iskelet çıkarma için `node --test` regresyon testleri eklendi.

## v1.0.0 · 20 Aralık 2026

- İlk Windows sürümü (`OEMK.exe`, `Kur.ps1`, `Studio/`).
- TripoSR CPU, TRELLIS.2 CUDA GPU, 19 kemikli OEMK insansı animasyon seti, deneysel SkinTokens WSL desteği, donanım taraması, Blender 5.2 / Rigger ve tek tıkla Three.js aktarımı.
