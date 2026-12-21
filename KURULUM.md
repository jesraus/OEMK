# OEMK / 3D Model Atölyesi

## Windows’ta ilk açılış

1. [OEMK-Windows.zip](https://github.com/jesraus/OEMK/releases/latest/download/OEMK-Windows.zip) dosyasını indir. **Tümünü ayıkla** seçeneğini kullan.
2. Çıkan klasörde **OEMK.cmd** dosyasına çift tıkla. Adres bilgisayarında açılır. Siyah pencere model işlenirken açık kalmalı.
3. Bir harf yaz, bir logo yükle veya örnek evi döndür. Hazır modeller ve bu araçlar için internet gerekmez.
4. Fotoğraftan yeni model üretmek istersen **Çalışma şekli** alanından bir seçenek belirle. Boyutu kontrol edip indirmeyi onayla. İndirme tamamlanınca **Model üret** düğmesini kullan.
5. İşin bitince uygulamadaki **Çıkış** düğmesini kullan.

Hesap, API anahtarı veya ayrı Node.js kurulumu gerekmez. Windows x64 ve WebGL 2 destekli güncel bir tarayıcı gerekir. Uygulama kendi klasörüne yazdığı için bu klasör yazılabilir olmalı. Windows güvenlik uyarısı verirse [dosya bilgilerini kontrol et](GUVENLIK.md).

## İsteğe bağlı bileşenler

| Seçenek | Ne zaman gerekir? | Yaklaşık ek indirme |
|---|---|---|
| İşlemci tabanlı | Sade renkli taslaklar. Güçlü bir ekran kartı gerekmez. | 2 GB |
| Ekran kartı tabanlı | Doku ve renk ayrıntıları. CUDA 13 uyumlu NVIDIA sürücüsü gerekir. | 17 GB |
| Karma | İşlemci ilk taslağı, ekran kartı ayrıntılı modeli üretir. | Her iki seçenek kuruluysa ek indirme yok |

İşlemci aracı ilk istekte kullanıcı hesabına kurulur. İşlemci yolunda en az 3 GB, ekran kartı yolunda en az 20 GB boş depolama alanı ayır. Üretilen dosyalar ayrıca yer kaplar. Ekran kartı yolu için 8 GB ekran kartı belleği ve 16 GB sistem belleği örnek hedeftir. Karma aynı anda iki iş başlattığı için daha çok bellek ister. Boş bellek azsa işlemci taslağı atlanabilir.

GLB dosyasını Blender olmadan alabilirsin. Doğrudan Blender’da açma ve .blend oluşturma, bilgisayarda Blender bulunmasını gerektirir. Deneysel iskelet motoru ayrıca hazırlanmış WSL ortamı gerektirir. Yerleşik insansı hareketleri bunun dışında çalışır.

## Sık sorulanlar

**Daha önce kurdum ama indirme istiyor.** Motorları yüklediğin ana klasördeki OEMK.cmd’yi kullan. Her kopyanın kendi Studio klasörü var. Güncellerken önce üretimi tamamla ve uygulamadan çık. Studio/assets, Studio/engines, Studio/projects.json ve Studio/runs klasörlerini yedekle. Yeni paketin tamamını mevcut klasöre çıkar. Kişisel modellere örneklerle aynı adı verme.

**Görüntü beklediğim gibi çıkmadı.** Sade zemin, net kenarlar ve nesnenin tamamını gösteren bir açı seç. Arka yüz tek görüntüden tahmin edilir. Karakterlerde özellikle kolların ve bacakların birbirinden ayrık görünmesi gerekir. Kalıcı bir sorun varsa başlangıç sayısını değiştirip yeniden dene.

**İlk üretim yavaş.** Hızlı önizlemeyle başla. Hazır bir modeli küçültmek için sağdaki Oyun kopyası bölümünü kullan. Aynı resimle aynı üretim ayarlarında önbellek kullanılabilir. Rastgele başlangıç seçtiğinde yeni sonuç üretilir.

**Üçgen sayısı hedefe inmedi.** Doku sınırlarını, iskeleti ve küçük parçaları korumak için hedef aşılabilir. Dosya boyutunu ve görüntüyü birlikte kontrol et.

[İletişim ve destek](https://www.instagram.com/nuveworks/)
