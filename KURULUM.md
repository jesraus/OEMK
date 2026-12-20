# OEMK · Kurulum Kılavuzu

OEMK **tamamen açık kaynaklıdır (MIT Lisansı)** ve kurulumdan sonra hiçbir ücretli bulut hizmeti olmadan yerel bilgisayarında çevrimdışı çalışır.

## 1. Gereksinimler

- **İşletim sistemi**: Windows 10/11 x64
- **PowerShell 7 (`pwsh`)**, **Node.js 24+ (npm dahil)**, **Git** ve güncel **Microsoft Edge**
- **Blender çıktısı için** (isteğe bağlı): Kurulu herhangi bir güncel Blender sürümü (`C:\Program Files\Blender Foundation\` altından otomatik algılanır)
- **Disk alanı**:
  - Sadece CPU (TripoSR + logo/yazı + 19 kemikli OEMK iskeleti): ~3 GB
  - Tüm motorlar (TRELLIS.2 GPU + SkinTokens dahil): en az 30 GB boş alan (ağırlıklar yaklaşık 19,6 GB)

## 2. Hızlı Kurulum (Önerilen)

1. [GitHub Releases](https://github.com/jesraus/OEMK/releases/latest) sayfasından `OEMK-Windows.zip` dosyasını indir.
2. Arşivi bir klasöre çıkar (örneğin `C:\OEMK`).
3. **Sıfır kurulum — doğrudan `OEMK.exe`’ye çift tıkla**:
   - Bilgisayarda Node.js yoksa taşınabilir Node.js (~33 MB), `Studio\node_modules` (~15 sn) ve hızlı 3D motoru (Modelado + TripoSR) ilk açılışta **otomatik kurulur** ve uygulama açılır.
   - NVIDIA 8 GB+ GPU ile TRELLIS.2 1024 PBR kurmak için uygulama içindeki **`⬇ GPU Kur (~19 GB)`** düğmesine veya klasördeki **`Kurulum.bat`** dosyasına tıklaman yeterli.
4. Terminalden kurmak isteyenler için:

| Kurulum profili | Komut |
|---|---|
| **Sadece arayüz & paketler** (30 sn, ~80 MB) | `powershell -ExecutionPolicy Bypass -File ./Kur.ps1 -UiOnly` |
| **CPU sürümü** (TripoSR + Logo/Yazı + OEMK 19 kemikli iskelet & eşya ayırma) | `powershell -ExecutionPolicy Bypass -File ./Kur.ps1 -SkipGPU -SkipSkin` |
| **CPU + NVIDIA GPU** (TRELLIS.2 1024 CUDA dahil) | `powershell -ExecutionPolicy Bypass -File ./Kur.ps1 -SkipSkin` |
| **Tam kurulum** (Tüm motorlar + SkinTokens WSL) | `powershell -ExecutionPolicy Bypass -File ./Kur.ps1` |

4. Kurulum tamamlandığında `OEMK.exe` dosyasına çift tıkla. Uygulama **OEMK** açılış ekranıyla başlar ve yerel arayüzü (`http://127.0.0.1:47639`) açar.

## 3. GPU (TRELLIS.2) ve SkinTokens Ek Adımları

- **TRELLIS.2 GPU**: CUDA 13 uyumlu güncel NVIDIA sürücüsü ve en az 8 GB VRAM önerilir.
- **SkinTokens (WSL)**: Kurulumdan önce `Ubuntu` adlı WSL dağıtımında derleme araçlarını kur:

```sh
sudo apt-get update
sudo apt-get install cmake ninja-build g++ git nlohmann-json3-dev
```

`Studio/skin-build.sh` betiği tüm işlemci çekirdeklerini (`nproc`) ve `-O3 -march=native` optimizasyonunu kullanarak `skintokens-cli` ikilisini yerel donanımına göre derler.

## 4. Kaynaktan Çalıştırma ve Test (Model İndirmeden)

Sadece arayüzü, örnek arşivi, logo/yazı motorunu, 2D/3D eşya ayırmayı ve testleri denemek için:

```powershell
git clone https://github.com/jesraus/OEMK.git
cd OEMK\Studio
npm ci --ignore-scripts
npm test
npm start
```

Ardından tarayıcıdan `http://127.0.0.1:47639` adresini aç. Başlatıcıyı (`OEMK.exe`) yeniden derlemek için `Studio` klasöründe `pwsh -File ./build.ps1` çalıştır.

## 5. Gizlilik ve Çevrimdışı Kullanım

- `Kur.ps1` yalnızca açık kaynaklı çalışma zamanlarını ve SHA-256 doğrulamalı model ağırlıklarını indirir.
- Kurulumdan sonra üretim tamamen yerel çalışır; görsellerin, karakterlerin ve oyun klasörlerin hiçbir sunucuya gönderilmez.
