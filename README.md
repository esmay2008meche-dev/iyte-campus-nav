# İYTE Kampüs Yol Tarifi

Three.js + Vite (vanilla) ile kampüs 3D modeli üzerinde canlı GPS yol tarifi.

## Komutlar
- `npm install`
- `npm run dev` : geliştirme sunucusu (`?debug=1` ile navmesh'e tıklayıp sahte konum belirlenir)
- `npm run build` : `dist/` çıktısı

## Vercel
GitHub reposunu Vercel'e import edin. Framework: **Vite**, Build: `npm run build`, Output: `dist`.
`campus.glb` çok büyükse (>100 MB) repoya girmez: dosyayı bir CDN/depolamaya (ör. Cloudflare R2, Vercel Blob) yükleyin ve
Vercel ortam değişkeni olarak `VITE_MODEL_URL=https://.../campus.glb` verin (CORS açık olmalı).

## Doldurmanız gereken yerler
1. `src/geo.js` → `CONTROL_POINTS` (en az 2, ideal 3-5 nokta: lat/lon + model x/z)
2. `src/geo.js` → `CAMPUS_BOUNDS` (kampüs x/z sınırları, metre)
3. `src/poi-names.js` → `POI_NAMES` (ham ad → görünen ad düzeltmeleri)

## Blender notları
- Yürünebilir alan tek mesh (veya `navmesh` altında) olmalı; adı `navmesh` ile başlasın. Uygulanmış scale/rotation (Ctrl+A) önerilir.
- Navmesh üçgenlenmiş, birbirine bağlı (kopuk adacık yok) ve normalleri yukarı bakan düşük poligonlu bir yüzey olsun.
- Merdiven/rampa için navmesh'i eğimli ve bağlantılı modelleyin; aksi halde yol bulunamaz.
- Hedefler `poi_` ile başlayan Empty'ler: `poi_kutuphane`, `poi_kimya_muhendisligi` (küçük harf, alt çizgi, Türkçe karaktersiz).
- POI'leri bina girişine, navmesh'e yakın (birkaç metre) koyun. Aynı ad iki kez kullanılmasın.
- Dışa aktarım: glTF Binary (.glb), "+Y Up" açık (Blender (X,Y,Z) → Three.js (X,Z,-Y)). Draco/Meshopt/KTX2 desteklenir.
- Model 1 birim = 1 metre olmalı (süre/mesafe buna göre hesaplanır; GPS kalibrasyonunda ölçek otomatik bulunur).
- CONTROL_POINTS: Blender (X, Y) → `x = X`, `z = -Y`. Noktaları kampüse yayılmış, bina köşesi gibi net yerlerden alın (Google Maps'ten lat/lon).
