# Sürüm notları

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
