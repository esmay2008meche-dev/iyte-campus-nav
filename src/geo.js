// =====================================================================
//  >>> BURAYI SİZ DOLDURUN <<<
//  CONTROL_POINTS: Kampüste gerçek GPS (lat, lon) bilinen en az 2 (ideal 3-5) nokta.
//  x, z değerleri: Blender (X, Y) → Three.js (x, z) = (X, -Y)
//  Boş bırakılırsa GPS devre dışı kalır; kullanıcı başlangıç binasını elle seçer.
// =====================================================================
export const CONTROL_POINTS = [
  // { lat: 0, lon: 0, x: 0, z: 0 },  // Blender (X, Y) → Three.js (x, z) = (X, -Y)
  // { lat: 0, lon: 0, x: 0, z: 0 },
  // { lat: 0, lon: 0, x: 0, z: 0 },
];
// Kampüs sınırları (Three.js x/z, metre). Pan sınırı ve "Kampüste değilsiniz" kontrolü için.
export const CAMPUS_BOUNDS = { minX: -500, maxX: 500, minZ: -500, maxZ: 500 }; // ben güncelleyeceğim
// =====================================================================

const M_PER_DEG_LAT = 110540;
const M_PER_DEG_LON_EQ = 111320;

let T = null; // { a, b, tx, tz, lat0, lon0, kLon }

function toLocal(lat, lon, lat0, lon0, kLon) {
  // e: doğu (m), u: güney (m)  → Three.js x: doğu, z: güney
  return { e: (lon - lon0) * kLon, u: -(lat - lat0) * M_PER_DEG_LAT };
}

function fit() {
  T = null;
  const pts = CONTROL_POINTS.filter((p) => [p.lat, p.lon, p.x, p.z].every(Number.isFinite));
  if (pts.length < 2) return;
  const lat0 = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
  const lon0 = pts.reduce((s, p) => s + p.lon, 0) / pts.length;
  const kLon = M_PER_DEG_LON_EQ * Math.cos((lat0 * Math.PI) / 180);
  const L = pts.map((p) => ({ ...toLocal(p.lat, p.lon, lat0, lon0, kLon), x: p.x, z: p.z }));
  const n = L.length;
  const em = L.reduce((s, p) => s + p.e, 0) / n, um = L.reduce((s, p) => s + p.u, 0) / n;
  const xm = L.reduce((s, p) => s + p.x, 0) / n, zm = L.reduce((s, p) => s + p.z, 0) / n;
  let num1 = 0, num2 = 0, den = 0;
  for (const p of L) {
    const e = p.e - em, u = p.u - um, x = p.x - xm, z = p.z - zm;
    num1 += e * x + u * z;
    num2 += e * z - u * x;
    den += e * e + u * u;
  }
  if (den < 1e-9) return;
  // x = a*e - b*u + tx ; z = b*e + a*u + tz  (ölçek + rotasyon + öteleme, en küçük kareler)
  const a = num1 / den, b = num2 / den;
  T = { a, b, tx: xm - (a * em - b * um), tz: zm - (b * em + a * um), lat0, lon0, kLon };
}
fit();

export function isGpsEnabled() {
  return T !== null;
}
if (!T) {
  console.warn('[geo] CONTROL_POINTS en az 2 nokta içermiyor: GPS devre dışı, başlangıç binası elle seçilecek. src/geo.js dosyasını doldurun.');
}

export function latLonToModel(lat, lon) {
  if (!T) return null;
  const { e, u } = toLocal(lat, lon, T.lat0, T.lon0, T.kLon);
  return { x: T.a * e - T.b * u + T.tx, z: T.b * e + T.a * u + T.tz };
}

/** 1 model birimi kaç metre? (Afin ölçeğinden; GPS yoksa model metre varsayılır.) */
export function metersPerUnit() {
  return T ? 1 / (Math.hypot(T.a, T.b) || 1) : 1;
}

/** Pusula yönü (derece, kuzeyden saat yönünde) → model düzleminde birim vektör {x, z}. */
export function headingToModelDir(deg) {
  if (!T) return null;
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const x = T.b * c + T.a * s, z = -T.a * c + T.b * s;
  const l = Math.hypot(x, z) || 1;
  return { x: x / l, z: z / l };
}

export function insideBounds(x, z, margin = 0) {
  const B = CAMPUS_BOUNDS;
  return x >= B.minX - margin && x <= B.maxX + margin && z >= B.minZ - margin && z <= B.maxZ + margin;
}

/**
 * GPS takibi. onFix({x,z,accuracy}), onStatus('ok'|'denied'|'unavailable'|'unsupported'|'outside'|'disabled')
 */
export function createGpsTracker({ onFix, onStatus }) {
  let watchId = null;
  let sx = null, sz = null;
  const ALPHA = 0.35;

  function start() {
    if (!T) { onStatus('disabled'); return; }
    if (!('geolocation' in navigator)) { onStatus('unsupported'); return; }
    if (watchId !== null) return;
    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        if (accuracy > 50) return; // zayıf okuma
        const m = latLonToModel(latitude, longitude);
        if (!m) return;
        if (!insideBounds(m.x, m.z, 30)) { onStatus('outside'); return; }
        if (sx === null) { sx = m.x; sz = m.z; }
        else { sx += (m.x - sx) * ALPHA; sz += (m.z - sz) * ALPHA; }
        onStatus('ok');
        onFix({ x: sx, z: sz, accuracy });
      },
      (err) => onStatus(err.code === 1 ? 'denied' : 'unavailable'),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 }
    );
  }
  function stop() {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null; sx = sz = null;
  }
  return { start, stop };
}
