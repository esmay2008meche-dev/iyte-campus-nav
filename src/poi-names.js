// =====================================================================
//  >>> BURAYI SİZ DÜZELTİN <<<
//  Anahtar: GLB'deki "poi_" öneki OLMADAN ham ad (ör. poi_kutuphane → "kutuphane")
//  Değer: ekranda görünecek ad.
// =====================================================================
export const POI_NAMES = {
  kutuphane: 'Kütüphane',
  kimya_muhendisligi: 'Kimya Mühendisliği',
  // yemekhane: 'Yemekhane',
};

// Otomatik başlık üretiminde sık geçen kelimelerin Türkçe karakterli hali.
const WORD_FIX = {
  muhendisligi: 'Mühendisliği', muhendislik: 'Mühendislik', kutuphane: 'Kütüphane',
  fakultesi: 'Fakültesi', universitesi: 'Üniversitesi', yurdu: 'Yurdu', kafeterya: 'Kafeterya',
  rektorluk: 'Rektörlük', ogrenci: 'Öğrenci', isleri: 'İşleri', spor: 'Spor', salonu: 'Salonu',
  fen: 'Fen', bilimleri: 'Bilimleri', laboratuvari: 'Laboratuvarı', giris: 'Giriş', kapisi: 'Kapısı',
};

export function prettifyName(rawKey) {
  return rawKey
    .split('_')
    .filter(Boolean)
    .map((w) => {
      const lw = w.toLocaleLowerCase('tr');
      if (WORD_FIX[lw]) return WORD_FIX[lw];
      return lw.charAt(0).toLocaleUpperCase('tr') + lw.slice(1);
    })
    .join(' ');
}

/** "poi_kimya_muhendisligi" → "Kimya Mühendisliği" */
export function displayName(rawName) {
  const key = rawName.replace(/^poi_/i, '').replace(/\.\d+$/, '').toLocaleLowerCase('en');
  return POI_NAMES[key] || prettifyName(key);
}
