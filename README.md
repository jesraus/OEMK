# OEMK · 3D Atölye

**OEMK.exe** ile başlat. Program, yanındaki **Studio** klasöründen çalışır. Kurulumu tamamlanmış bilgisayarda tekrar indirme gerekmez. Windows yerel sunucusu yalnızca 127.0.0.1:47638 adresini dinler. Çıkış düğmesi sunucuyu kapatır.

## İlk model

1. PNG veya JPG seç. Örnek Atlas robotu hazır gelir. Karakteri önden, tam boy ve kolları gövdesinden ayrı göster.
2. TripoSR işlemcide, TRELLIS.2 ekran kartında çalışır. Modelleri karşılaştır düğmesi örnek sonuçları, kaynak netliğini ve sistem uyumunu gösterir.
3. İnsansı seçeneği 19 kemikli OEMK şablonunu ve beş temel hareketi ekler. SkinTokens farklı gövdelere iskelet ve ağırlık tahmin eder. Hazır hareket eklemez, doku atlasını kaybedebilir. Yüksek detaylı asıl dosyayı Studio/runs altında sakla.
4. Model arşivinden istediğin sürümü seç. Fareyle döndür, tekerlekle yakınlaş, hareketi kontrol et. Blender’da aç düğmesi Rigger’ı o oturumda yükler. Blender dosyası düğmesi düzenlenebilir .blend oluşturur.
5. Proje klasörü ekle ile oyunun ana klasörünü bir kez seç. Projeye aktar, GLB ve yükleme modülünü ekler. Kaynak kodunu değiştirmez. Aynı ad daha önce varsa yeni klasör açar.

![TripoSR örneği](Studio/web/cpu.png)
![TRELLIS.2 örneği](Studio/web/gpu.png)

## Three.js

Klasik web projesinde dosyalar assets/models/OEMK altında bulunur. public klasörü olan projelerde GLB public/assets/models/OEMK altına, modül src/oemk altına yazılır. Three.js ve three/addons/ çözümlemesi gerekir. Arayüzün verdiği modül yolunu uygulamadaki dosyana göre ayarla. Alt dizinde yayınlıyorsan addOEMK fonksiyonuna ikinci parametre olarak GLB adresini verebilirsin.

```js
import { addOEMK } from './assets/models/OEMK/Atlas/Atlas.mjs';
const actor = await addOEMK(scene);
actor.play('Walk');
// Mevcut çizim döngünde her karede çağır. delta saniye cinsinden.
actor.update(delta);
```

Mevcut oyunda aktarılan modeli nereye koyacağını sahne kodu belirler. Aktarım işlemi oyunu kendiliğinden başlatmaz. Hareket adları Idle, Walk, Run, Wave ve Attack. Kemikler yaklaşık yerleşir. Birleşen kollar, üst üste binen bacaklar ve farklı vücut oranları Blender’da düzeltme gerektirebilir.

## Başka bilgisayara kurulum

Windows x64, PowerShell 7, Node.js 24 ve npm, Git, Blender 5.2 ve en az 30 GB boş alan önerilir. GPU üretimi CUDA 13 uyumlu NVIDIA sürücüsü kullanır. İsteğe bağlı SkinTokens, Ubuntu adlı WSL dağıtımında C++23, CMake 3.25+, Ninja, Git ve nlohmann-json3-dev gerektirir. Test ortamı Ubuntu 26.04 ve GCC 15’tir. WSL içinde bağımlılıklar için aşağıdaki komutları kullan.

```sh
sudo apt-get update
sudo apt-get install cmake ninja-build g++ git nlohmann-json3-dev
```

Depoyu veya sürüm paketini yerel kısa bir yola çıkar. PowerShell 7 ile kökte `./Kur.ps1` çalıştır. Sadece TripoSR ve OEMK iskeleti için `./Kur.ps1 -SkipSkin -SkipGPU` yeterlidir. Kurulum paketleri ve yaklaşık 19,6 GB model dosyası kendi depolarından gelir. Çevrimdışı kullanım için bunları kurulu klasörde tut. Windows başlatıcısı imzasızdır. Kaynak kodu Studio/launcher.cs ve derleme betiği Studio/build.ps1 içindedir.

## Örnek ölçümler ve sınırlar

Ryzen 9 8940HX, 16 GB RAM ve RTX 5060 Laptop 8 GB ile Atlas görseli üzerinde ölçüldü. Süreler yalnızca ham model üretimidir.

| Motor | Süre | Ham üçgen | Oyun kopyası |
|---|---:|---:|---:|
| Modelado / TripoSR 256 CPU | 27,8 sn | 101.128 | 24.000 |
| TRELLIS.2 GGUF 512 CUDA | 102,2 sn | 143.550 | 35.996 |

İki modelin 19 kemik ve beş kliple Blender’a aktarımı doğrulandı. Three.js test projesinde iki GLB için tüm kliplerde yüzey noktaları hareket etti. SkinTokens CPU örneği 22 kemik üretti. Örnek GLB’ler Khronos doğrulamasından geçti. Yeni bir bilgisayarda sıfırdan kurulum ayrıca sınanmadı.

Uyum yüzdesi OEMK’nin yerel donanım hedeflerine göre hesaplanır. Netlik yüzdesi giriş görselinde kenar kontrastını ölçer. Bu değerler üretim başarısını veya nihai model kalitesini garanti etmez. Bir fotoğrafın göstermediği yüzeyler tahmin edilir.

## Bağımlılıklar

- [Modelado](https://github.com/alegauss/modelado) ve [TripoSR](https://github.com/VAST-AI-Research/TripoSR)
- [Microsoft TRELLIS.2](https://github.com/microsoft/TRELLIS.2) için [trellis.cpp](https://github.com/pwilkin/trellis.cpp) Windows CUDA çalışma zamanı ve [GGUF ağırlıkları](https://huggingface.co/ilintar/trellis2-gguf)
- [SkinTokens CPU](https://github.com/localai-org/skin-tokens.cpp) ve [F16 ağırlıkları](https://huggingface.co/LocalAI-io/SkinTokens-GGUF)
- [Rigger](https://github.com/asu37/Rigger), [Blender](https://www.blender.org/), [Three.js](https://threejs.org/) ve [glTF Transform](https://gltf-transform.dev/)

Bu bileşenlerin her biri kendi lisansına tabidir. Üretimler yerel çalışır. Görseller ve kullanıcı projeleri GitHub’a otomatik gönderilmez.
