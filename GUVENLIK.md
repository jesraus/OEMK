# OEMK / 3D Model Atölyesi 1.0 güvenlik kontrolleri

[Resmî Windows paketi · 90,62 MB](https://github.com/jesraus/OEMK/releases/download/v1.0/OEMK-Windows.zip)

| Dosya | Yayın öncesi kontrol |
|---|---|
| OEMK-Windows.zip | Microsoft Defender hem arşivde hem de açılmış klasörde tehdit bulmadı. Yeni ZIP için tam VirusTotal raporu yok. Aşağıdaki bağlantılar içeriği değişmeyen iki dosyanın önceki raporlarıdır. |
| OEMK.cmd | [VirusTotal · 0/61](https://www.virustotal.com/gui/file/d7272fa1f805b223bb09a552b77a9e7abf8579210ee39035853b9f1b3e0b8b2c) · Başlatma komutları [burada](OEMK.cmd) okunabilir. |
| Studio/engines/node.exe | [VirusTotal · tespit yok](https://www.virustotal.com/gui/file/58e74bf02fc5bbacc41dcb8bef089961cd5bddd37830b87784e4fc624d145d1f) · Node.js 24.14.1 dosyasının Windows imzası geçerli. |

Başlatıcı raporları yalnızca ilgili iki dosyayı kapsar. Sonradan indirilen yapay zekâ bileşenleri ayrı dosyalardır. Tarama sonuçları zamanla değişebilir ve sıfır risk garantisi vermez. Deneme amaçlı derlenmiş OEMK.exe dosyası [7/69 tespit](https://www.virustotal.com/gui/file/768a1205efd6fe6c3f84ea686881ea0105effaa5ef4e61f0c1c38f005b9dd1e5) aldığı için dağıtıma alınmadı. Bu tespitlerin nedeni doğrulanmadı.

## İndirdiğin dosyayı kontrol et

Windows’ta ZIP’in bulunduğu klasörde PowerShell aç ve aşağıdaki komutu çalıştır.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\OEMK-Windows.zip
```

Beklenen SHA-256 değeri `98026d33532c8702ed1ee294ca20fd3ee8304e41bab2138cd0ba9c37ba0a47c9`. Harflerin büyük veya küçük olması fark etmez. Değer farklıysa dosyayı çalıştırma. Güvenlik yazılımını açık tut.

## Donanım ve gizlilik

Üretim işlemciyi tam kapasiteye çıkarabilir. Deneme sırasında işlemci kullanımı %100’e ulaştı. Ekran kartında düşük yükte 52–53 °C görüldü. En yüksek yükteki sıcaklıklar ve işlemci sıcaklığı doğrulanmadı. Uygulama hız aşırtma veya BIOS ayarı yapmaz. Bilgisayar çok ısınıyor veya kararsızlaşıyorsa işlemi durdur. Bellek azsa iki yöntemi birlikte çalıştırmaktan kaçın.

OEMK yerel çalışır. Tarama için herkese açık dağıtım dosyaları [VirusTotal](https://docs.virustotal.com/docs/how-it-works) hizmetine [kullanım koşulları](https://cloud.google.com/terms) ve [gizlilik bildirimi](https://cloud.google.com/terms/secops/privacy-notice) kapsamında gönderildi. Uygulama kullanıcı projelerini VirusTotal’a göndermez. Özel dosyaları herkese açık tarama hizmetlerine yükleme.

[Başlangıç](KURULUM.md) · [İletişim ve destek](https://www.instagram.com/nuveworks/)
