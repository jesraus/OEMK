# OEMK · Esinlenilen Açık Kaynak Projeler ve İyileştirmeler

OEMK (**MIT Lisansı**) tamamen açık kaynaklı bir projedir: [github.com/jesraus/OEMK](https://github.com/jesraus/OEMK).  
Ücretli bulut tabanlı 3D üretim servislerine (Meshy AI, Tripo AI vb.) alternatif olarak, aşağıdaki topluluk ve açık kaynak projelerinden güç alarak ve esinlenerek tek bir yerel Windows atölyesinde birleştirilmiştir.

## 1. Kullanılan ve Esinlenilen Açık Kaynak Motorlar

| Bileşen | Kaynak Depo | OEMK’deki Görevi | OEMK’de Yapılan İyileştirmeler |
|---|---|---|---|
| **TripoSR** & **Modelado** | [VAST-AI-Research/TripoSR](https://github.com/VAST-AI-Research/TripoSR) · [alegauss/modelado](https://github.com/alegauss/modelado) | CPU ağırlıklı hızlı görselden-3B üretimi | 3 hız/kalite profili (`192` Hızlı / `256` Dengeli / `384 --step 1` Yüksek), şeffaf/2D-temizlenmiş görsellerde otomatik `--keep-background`, `preprocess.mjs` ile otomatik kenar kırpma ve ortalama. |
| **Microsoft TRELLIS.2** & **trellis.cpp** | [microsoft/TRELLIS.2](https://github.com/microsoft/TRELLIS.2) · [pwilkin/trellis.cpp](https://github.com/pwilkin/trellis.cpp) · [GGUF Ağırlıkları](https://huggingface.co/ilintar/trellis2-gguf) | NVIDIA GPU ile yüksek kaliteli PBR dokulu 3B üretim | `--fa-fast` (F16 K/V hızlı FlashAttention), çok çekirdekli `--threads`, Hızlı profilde `--steps 8 --box-uv` (~%40 daha hızlı), şeffaf/temizlenmiş görsellerde alfa koruma, aksi halde BiRefNet maskeleme. |
| **SkinTokens CPU** | [localai-org/skin-tokens.cpp](https://github.com/localai-org/skin-tokens.cpp) · [GGUF Ağırlıkları](https://huggingface.co/LocalAI-io/SkinTokens-GGUF) | Deneysel otomatik kemik ve ağırlık tahmini (CPU / WSL) | `skin-build.sh` içinde `-O3 -march=native` + `nproc` çok çekirdekli yerel derleme; çalıştırmada `--postprocess` ağırlık temizleme desteği. |
| **Blender Rigger** & **Blender** | [asu37/Rigger](https://github.com/asu37/Rigger) · [blender.org](https://www.blender.org/) | Tek tıkla Blender’da açma ve `.blend` üretimi | `blender.py` ile otomatik glTF içe aktarma, armatür görünürlüğü (`show_in_front`) ve Rigger eklentisinin oturuma yüklenmesi. |
| **Three.js** | [mrdoob/three.js](https://github.com/mrdoob/three.js) | Canlı 3D önizleme, iskelet görünümü ve oyunlara aktarım | Orijinal / Uyarlanmış / İskelet / Eşyalar arası canlı geçiş, PNG yakalama, otomatik `addOEMK()` yükleyici modülü üretimi. |
| **glTF-Transform** & **Meshoptimizer** | [donmccurdy/glTF-Transform](https://github.com/donmccurdy/glTF-Transform) · [zeux/meshoptimizer](https://github.com/zeux/meshoptimizer) | Oyun için üçgen sadeleştirme, GLB işleme ve doğrulama | Sıfır bellek ayırmalı hızlı ağırlıklandırma, poz açısı telafili 19 kemikli rig, ayrı iskelet GLB ve el/sırt eşyası ayırma (`-Props.glb`). |
| **sharp** & **d3-contour** | [lovell/sharp](https://github.com/lovell/sharp) · [d3/d3-contour](https://github.com/d3/d3-contour) | Logo/harf kabartma ve görsel ön-işleme | İç boşlukları (ör. B, 8, O) koruyan 3B kontur motoru (`outline.mjs`) ve 3D öncesi otomatik kırpma/ölçekleme (`preprocess.mjs`). |

## 2. OEMK’ye Özgü Açık Kaynak Modüller

- **`Studio/motion.mjs`**: Gövde/bacak dilimlerinden yoğun medyan merkezleme, başlangıç poz açısı kuaterniyon telafisi, el eşyası kilidi, el/sırt eşyası çıkarma ve ayrı `-Props.glb` ayırma, ayrı görünür `-Skeleton.glb` üretimi, güvensiz poz koruması.
- **`Studio/preprocess.mjs`**: 3D motorlara göndermeden önce görselin boş şeffaf kenarlarını kırpıp özneyi kare çerçeveye ortalayan hızlı ön-işleyici.
- **`Studio/outline.mjs`**: PNG, JPEG, WebP, SVG ve metin girdilerinden delikleri koruyan 3B kabartma motoru.
- **`Studio/export.mjs`**: Mevcut Three.js oyun projelerinin kaynak koduna dokunmadan GLB ve ES modül yükleyicisi yerleştirme.
- **`Studio/launcher.cs`**: **OEMK** açılış ekranı, yerel sunucu yaşam döngüsü ve güvenli yerel klasör seçici.

## 3. Lisans Sorumluluğu

OEMK’nin kendi kaynak kodu [MIT Lisansı](LICENSE) altındadır. Kurulum betiği (`Kur.ps1`) aracılığıyla kendi depolarından indirilen tüm açık kaynak motorlar ve model ağırlıkları kendi özgün lisanslarına tabidir; ticari dağıtım öncesinde ilgili bileşenlerin lisans şartlarını kontrol edin.
