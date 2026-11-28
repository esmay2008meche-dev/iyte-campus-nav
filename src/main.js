import * as THREE from 'three';
import './style.css';
import { createScene, createMarkers } from './scene.js';
import { loadCampus } from './loader.js';
import { extractNav, RouteTrack, RouteLine } from './nav.js';
import { createUI } from './ui.js';
import { createGpsTracker, headingToModelDir, isGpsEnabled, metersPerUnit } from './geo.js';

const DEBUG = new URLSearchParams(location.search).get('debug') === '1';
const WALK_MPS = 5000 / 3600; // 5 km/s
const OFF_ROUTE_M = 15;
const ARRIVE_M = 10;

const canvas = document.getElementById('c');
const ui = createUI();
const sc = createScene(canvas);
const markers = createMarkers(sc);
const routeLine = new RouteLine(sc);

let navigator = null;
let navReady = false;
let userPos = null; // THREE.Vector3 (zemine oturmuş)
let route = null; // { track, final, gps, baseOff }
let follow = false;
let arrived = false;
let lastReroute = 0;
let lastFollowPan = 0;
const mpu = () => metersPerUnit();

function setFollow(on) {
  follow = on;
  ui.setFollow(on);
  if (on && userPos) { lastFollowPan = performance.now(); sc.panTo(userPos); }
}

function fmtMeta(units) {
  const m = units * mpu();
  const d = m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
  const min = Math.max(1, Math.ceil(m / WALK_MPS / 60));
  return `${d} · yaklaşık ${min} dk`;
}

function clearRoute() {
  routeLine.clear();
  markers.setStart(null);
  markers.setEnd(null);
  route = null;
  arrived = false;
  ui.hideInfo();
}

function recompute(opts = {}) {
  const { initial, final } = ui.getState();
  if (!navReady || !final) { clearRoute(); return; }
  let start = null;
  if (initial.mode === 'poi') start = initial.poi.nav;
  else if (initial.mode === 'gps' && userPos) start = userPos;
  if (!start) {
    clearRoute();
    if (initial.mode === 'gps') ui.toast('Konumunuz alınamadı, başlangıç binasını seçin');
    return;
  }
  if (initial.mode === 'poi' && initial.poi.id === final.id) {
    clearRoute();
    ui.toast('Başlangıç ve hedef aynı');
    return;
  }
  const pts = navigator.route(start, final.nav);
  if (!pts) {
    clearRoute();
    ui.toast('Bu iki nokta arasında yol bulunamadı', 5000);
    return;
  }
  routeLine.set(pts);
  const isGps = initial.mode === 'gps';
  route = {
    track: new RouteTrack(pts), final, gps: isGps,
    baseOff: isGps ? Math.hypot(userPos.x - pts[0].x, userPos.z - pts[0].z) : 0,
  };
  arrived = false;
  markers.setStart(isGps ? null : pts[0]);
  markers.setEnd(pts[pts.length - 1]);
  updateProgress();
  if (opts.focus !== false) {
    const fp = pts.slice();
    if (userPos) fp.push(userPos);
    setFollow(false);
    sc.frameBounds(fp);
  }
}

function updateProgress() {
  if (!route) return;
  const { track, final } = route;
  let along = 0;
  let straightM = Infinity;
  if (route.gps && userPos) {
    const pr = track.project(userPos);
    along = pr.along;
    if ((pr.off - route.baseOff) * mpu() > OFF_ROUTE_M) {
      const now = performance.now();
      if (now - lastReroute > 3000) {
        lastReroute = now;
        ui.toast('Rotadan saptınız, yol yeniden hesaplanıyor…', 2000);
        recompute({ focus: false });
      }
      return;
    }
    straightM = Math.hypot(userPos.x - final.position.x, userPos.z - final.position.z) * mpu();
  }
  routeLine.setProgress(along);
  const remain = Math.max(0, track.length - along);
  if (route.gps && Math.min(remain * mpu(), straightM) <= ARRIVE_M) {
    if (!arrived) { arrived = true; ui.toast('Vardınız 🎉', 5000); }
    ui.setInfo(final.label, 'Vardınız', true);
    return;
  }
  ui.setInfo(final.label, fmtMeta(remain));
}

function setUser(x, z) {
  const y = navReady ? navigator.heightAt(x, z, userPos ? userPos.y : 0) : 0;
  userPos = (userPos || new THREE.Vector3()).set(x, y, z);
  markers.setUser(userPos);
  ui.setGpsAvailable(true);
  const st = ui.getState();
  if (route && route.gps) updateProgress();
  else if (!route && st.final && st.initial.mode === 'gps') recompute();
  if (follow && performance.now() - lastFollowPan > 600) {
    lastFollowPan = performance.now();
    sc.panTo(userPos);
  }
}

ui.on({
  change: () => recompute(),
  cancel: () => { ui.clearRoute(); clearRoute(); },
  follow: () => {
    if (!userPos) { ui.toast('Konumunuz alınamadı, başlangıç binasını seçin'); return; }
    setFollow(!follow);
  },
  reset: () => { setFollow(false); sc.resetView(); },
});
sc.onUserDrag(() => { if (follow) setFollow(false); });

// ---- GPS ----
const gps = createGpsTracker({
  onFix: ({ x, z }) => setUser(x, z),
  onStatus: (s) => {
    if (s === 'ok') ui.warn(null);
    else if (s === 'outside') { ui.warn('Kampüste değilsiniz. Başlangıç binasını elle seçin.'); ui.setGpsAvailable(false); }
    else if (s === 'denied') { ui.toast('Konum izni verilmedi. Başlangıç binasını elle seçin.', 5000); ui.setGpsAvailable(false); }
    else if (s === 'unavailable' || s === 'unsupported') { ui.toast('Konumunuz alınamadı, başlangıç binasını seçin', 5000); ui.setGpsAvailable(false); }
  },
});

// ---- Pusula (yön oku) ----
let compassOn = false;
function onOrientation(e) {
  let h = null;
  if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading;
  else if (e.absolute && typeof e.alpha === 'number') h = 360 - e.alpha;
  if (h === null || !userPos) return;
  markers.setHeading(headingToModelDir(h));
}
async function startCompass() {
  if (compassOn || typeof DeviceOrientationEvent === 'undefined') return;
  try {
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r !== 'granted') return;
    }
    compassOn = true;
    const ev = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation';
    window.addEventListener(ev, onOrientation, true);
  } catch (err) {
    console.warn('[compass] Pusula başlatılamadı:', err);
  }
}

// ---- Debug: navmesh'e tıklayarak sahte konum ----
function enableDebugClick() {
  ui.toast('Debug: haritaya dokunarak sahte konum belirleyin', 4000);
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let d = null;
  canvas.addEventListener('pointerdown', (e) => { d = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || !navReady) return;
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, sc.camera);
    const hit = ray.intersectObjects(navigator.navMeshes, false)[0];
    if (hit) setUser(hit.point.x, hit.point.z);
  });
}

// ---- Açılış ----
async function boot() {
  const modelPromise = loadCampus(sc.renderer, (pct, loaded, total) => ui.setLoading(pct, loaded, total));
  modelPromise.catch(() => {}); // aşağıda await edilecek

  const gpsOn = isGpsEnabled();
  let wantGps = false;
  if (gpsOn) {
    wantGps = (await ui.showPermission()) === 'allow';
    if (wantGps) startCompass(); // iOS izni kullanıcı dokunuşu içinde istenmeli
  } else {
    console.warn('[main] GPS devre dışı (CONTROL_POINTS boş). Başlangıç binası elle seçilecek.');
  }

  let gltf;
  try {
    gltf = await modelPromise;
  } catch (err) {
    console.error('[main] campus.glb yüklenemedi:', err);
    ui.loadingError('Harita yüklenemedi. Sayfayı yenileyin.');
    return;
  }
  ui.loadingText('Yol ağı hazırlanıyor…');
  await new Promise((r) => setTimeout(r, 30)); // metnin boyanması için

  const model = gltf.scene;
  sc.addModel(model);
  const res = extractNav(model);
  sc.requestRender();
  ui.hideLoading();

  if (res.error) {
    ui.warn('Yol tarifi kullanılamıyor: ' + res.error);
    return;
  }
  navigator = res.navigator;
  navReady = true;
  ui.setPois(res.pois);

  if (!gpsOn) {
    ui.setGpsAvailable(false);
    ui.toast('Konum özelliği kapalı. Başlangıç binasını elle seçin.', 5000);
  } else if (wantGps) {
    gps.start();
  } else {
    ui.setGpsAvailable(false);
  }
  if (DEBUG) enableDebugClick();
}

boot();

