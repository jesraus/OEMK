<p align="center"><img src="Studio/web/OEMK.png" alt="OEMK" width="100"></p>

# OEMK / 3D Model Atölyesi

Bir fotoğrafı, logoyu veya yazıyı oyununda kullanabileceğin üç boyutlu bir modele dönüştür. Karaktere iskelet ekle, hareketlerini dene ve modeli telefon ya da tarayıcı için küçült. Çalışmaların bilgisayarında kalır.

**[Windows için indir · 90,62 MB](https://github.com/jesraus/OEMK/releases/latest/download/OEMK-Windows.zip)**  ·  [Başlangıç](KURULUM.md)  ·  [VirusTotal · başlatıcı](https://www.virustotal.com/gui/file/d7272fa1f805b223bb09a552b77a9e7abf8579210ee39035853b9f1b3e0b8b2c)  ·  [Güvenlik ve dosya özetleri](GUVENLIK.md)  ·  [Destek](https://www.instagram.com/nuveworks/)

![OEMK çalışma alanı ve örnek sahil evi](docs/atolye.png)

## İlk modelini hazırla

1. ZIP dosyasını tamamen çıkar. **OEMK.cmd** dosyasına çift tıkla. Hesap açman veya başka bir siteden program yüklemen gerekmez.
2. Sol taraftan **Karakter**, **Nesne**, **Ev/Yapı**, **Ekipman**, **Aksesuar**, **Logo** veya **Yazı** seç. Elinde model varsa üstten **Hazır GLB** seç.
3. Görseli ekle. Gerekirse arka planı temizle, sonucu kontrol edip **Uygula** düğmesine bas. Modeli oluşturduktan sonra orta alanda döndürerek incele.
4. Sağdan **Küçük GLB indir** veya oyun klasörünü seçip **Projeye aktar** düğmesine bas.

## 22 Aralık güncellemesi

- Önce ne yükleyeceğini seç. Örnek görseller doğru açıyı bulmana yardım eder.
- Arka planı sildikten sonra yakınlaş, renge tıkla veya silinecek yerin çevresini çiz. **Geri getir** ile eksik kısmı boya. Ayakkabıya yapışan zemini **Ayağın altını temizle** ile düzelt.
- **İskeleti yenile** ile ham modeli saklanan karakterin hareketlerini yeniden hazırla.
- Three.js için küçük kopya aktarımında varsayılan sınır 300 KB. Daha büyük dosya otomatik gönderilmez.

**Neden ayrı indirmeler var?** Hazır GLB dosyaları, yazı, logo ve küçültme ilk açılışta çalışır. Fotoğraftan üç boyutlu model üretimi için gereken büyük dosyalar tercih ettiğin yönteme bağlıdır. OEMK bunları onayınla indirir. Bir yöntemi indirdikten sonra o yöntem çevrimdışı çalışır.

## Hangi seçeneği kullanmalıyım?

| Çalışma şekli | Ne yapar? | İlk kullanım |
|---|---|---|
| İşlemci tabanlı | Basit renkli taslak hazırlar. | Yaklaşık 2 GB |
| Ekran kartı tabanlı | Renk ve yüzey ayrıntılarını işler. Uyumlu NVIDIA kartı gerekir. | Yaklaşık 17 GB |
| Karma | İşlemci taslağı gösterirken ekran kartı son modeli hazırlar. Bellek gereksinimi artar. | İki seçeneği birlikte kullanır |

**Modelleri karşılaştır** aynı resimden üretilmiş iki gerçek örneği gösterir. Resme tıklayıp üç boyutlu sonucu inceleyebilirsin. Donanım önerisi, algılanan donanım ve boş belleğe dayanır. Uyum puanı bir başarı olasılığı değildir.

![İki yöntemle üretilen Atlas örnekleri](docs/karsilastirma.png)

## Oyunda daha küçük dosyalar

**Kopya hazırla** seçtiğin ayrıntı düzeyini dener. Dosya boyutunu kesin olarak sınırlamak istiyorsan **Oyun dosyası sınırı** alanını kullan. **Küçük GLB indir** ve **Projeye küçük kopyayı gönder** bu sınıra uyar. Dosya sığmazsa 500 veya 850 KB deneyebilirsin. **Seçili modeli olduğu gibi indir** seçili dosyayı küçültmeden verir.

| Three.js denemesi | Boyut | Kemik | Hareket |
|---|---:|---:|---:|
| Hareketli karakter | 460.208 bayt | 19 | 10 |
| Mikro kopya | 196.628 bayt | 19 | 10 |

Bu örnekte boyut %57 azaldı. Sonuç modelin yüzeyine ve dokularına göre değişir. Küçültme sırasında görselden tekrar model üretilmez. Sıkıştırılmış GLB için Three.js yükleyicisinde MeshoptDecoder gerekir. Otomatik aktarılan yükleme modülü bu ayarı içerir.

## Karakter ve hareket

Önden, tam boy görünen karakterler en iyi başlangıçtır. **Orijinal** seçeneği başlangıç modelini saklar. İstersen iskeleti ayrı al veya orijinal ile hareketli kopyayı birlikte üret. Eşya tutan eli seçebilir, belirgin bir eşyayı ayırabilir ya da görseldeki eşyayı önceden temizleyebilirsin. Birbiriyle birleşen uzuvlarda elle düzeltme gerekebilir. Karmaşık pozlarda koşuyu ve ayak temasını kontrol et.

[Örnek karakter](Studio/assets/Atlas-Pro.glb) · [Ev](Studio/assets/Ev.glb) · [Logo](Studio/assets/OEMK.glb) · [Yazı](Studio/assets/Yazi.glb)

## Three.js ve Blender

Proje klasörünü bir kez seç. **Projeye aktar** GLB ve yükleme modülünü yazar. Oyunun kaynak kodu otomatik değiştirilmez. Arayüzün verdiği yolu sahnendeki dosyaya göre düzenle.

```js
import { addOEMK } from './assets/models/OEMK/Atlas/Atlas.mjs';
const actor = await addOEMK(scene);
if (actor.clips.includes('Walk')) actor.play('Walk');
// Mevcut çizim döngünde her kare için saniye cinsinden çağır.
actor.update(deltaSeconds);
```

Klasik web projelerinde iki dosya da `assets/models/OEMK/` altına yazılır. `public` kullanan projelerde GLB `public/assets/models/OEMK/`, yükleyici ise `src/oemk/` altında bulunur. Doğrudan .blend oluşturma için Blender kurulu olmalıdır. GLB dosyası ayrıca Blender’a içe aktarılabilir.

## Teknik bilgiler

OEMK Windows x64 üzerinde yerel çalışır. Başlatıcı yalnızca bilgisayar içinden erişilen geçici bir bağlantı noktası seçer. İndirilen motorlar `Studio/engines`, modeller `Studio/assets`, ara çıktılar ve üretim önbelleği `Studio/runs` altındadır. Kişisel görselleri veya oyun projelerini yayımlamaz. Kaynak koddan geliştirme için Node.js 24 ile aşağıdaki komutları kullan.

```powershell
cd Studio
npm ci --ignore-scripts
npm test
npm start
```

Geliştirme sunucusu varsayılan olarak `http://127.0.0.1:47639` adresindedir. Windows paketinde başlatıcı, imzalı Node.js çalışma zamanını ve uygulama bağımlılıklarını içerir.

[MIT lisansı](LICENSE) · [Bileşenler ve model kaynakları](KAYNAKLAR.md) · [Sürüm notları](CHANGELOG.md) · [Sorun bildir](https://github.com/jesraus/OEMK/issues)

**English** — A local Windows 3D workspace for image reconstruction, logo extrusion, character rigging and game-ready GLB export. Extract the entire ZIP and double-click OEMK.cmd. Optional AI models download separately. The interface is in Turkish.
