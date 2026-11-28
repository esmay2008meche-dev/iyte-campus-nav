import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CAMPUS_BOUNDS } from './geo.js';

const FRAME_MS = 1000 / 30; // sadece animasyon varken (ok akışı, nabız) 30 fps
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

export function createScene(canvas) {
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || matchMedia('(pointer: coarse)').matches;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isMobile, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = false;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xcfe3f5);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a97a6, 1.7));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(200, 400, 150);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(50, 1, 1, 6000);
  camera.position.set(0, 300, 300);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.minPolarAngle = 0.12;
  controls.maxPolarAngle = Math.PI / 2 - 0.08;
  controls.minDistance = 15;
  controls.maxDistance = 900;
  controls.screenSpacePanning = false;
  controls.rotateSpeed = 0.7;

  let panBounds = { ...CAMPUS_BOUNDS };
  let initialView = null;
  let tween = null;
  let rafId = 0;
  let lastRender = 0;
  const animating = new Set();
  // İşaretçi/rota nesneleri burada; model statik olduğu için sadece bu grubun matrisi her karede güncellenir.
  const overlay = new THREE.Group();
  scene.add(overlay);
  const beforeRender = [() => overlay.updateMatrixWorld(true)];
  let userDragCb = () => {};

  function clampPan() {
    const t = controls.target;
    const cx = clamp(t.x, panBounds.minX, panBounds.maxX);
    const cz = clamp(t.z, panBounds.minZ, panBounds.maxZ);
    if (cx !== t.x || cz !== t.z) {
      camera.position.x += cx - t.x;
      camera.position.z += cz - t.z;
      t.x = cx;
      t.z = cz;
    }
  }
  controls.addEventListener('change', () => { clampPan(); requestRender(); });
  controls.addEventListener('start', () => { tween = null; requestRender(); });

  // Elle sürükleme algısı → "Beni Takip Et" kapanır
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, fired: false }; });
  canvas.addEventListener('pointermove', (e) => {
    if (!down || down.fired || !e.buttons) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { down.fired = true; userDragCb(); }
  });
  const endDown = () => { down = null; };
  canvas.addEventListener('pointerup', endDown);
  canvas.addEventListener('pointercancel', endDown);

  function resize() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    requestRender();
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 200));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) requestRender(); });

  function requestRender() {
    if (!rafId) rafId = requestAnimationFrame(frame);
  }

  function frame(now) {
    rafId = 0;
    if (document.hidden) return;
    if (tween) {
      const k = clamp((now - tween.start) / tween.ms, 0, 1);
      const e = ease(k);
      camera.position.lerpVectors(tween.p0, tween.p1, e);
      controls.target.lerpVectors(tween.t0, tween.t1, e);
      if (k >= 1) tween = null;
    }
    const moved = controls.update();
    const interacting = moved || !!tween;
    const hasAnim = animating.size > 0;
    if (interacting || !hasAnim || now - lastRender >= FRAME_MS - 2) {
      const t = now / 1000;
      for (const fn of beforeRender) fn(t);
      renderer.render(scene, camera);
      lastRender = now;
    }
    if (interacting || hasAnim) requestRender();
  }

  function flyTo(pos, target, ms = 900) {
    tween = {
      p0: camera.position.clone(), t0: controls.target.clone(),
      p1: pos.clone(), t1: target.clone(),
      start: performance.now(), ms,
    };
    requestRender();
  }

  /** Kamera ofsetini koruyarak hedefe kayar (takip modu). */
  function panTo(target, ms = 700) {
    const off = camera.position.clone().sub(controls.target);
    flyTo(target.clone().add(off), target, ms);
  }

  /** Noktaları kapsayacak şekilde kamerayı yumuşakça odaklar. */
  function frameBounds(points, ms = 1000) {
    if (!points.length) return;
    const box = new THREE.Box3().setFromPoints(points);
    const center = box.getCenter(new THREE.Vector3());
    const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 20);
    const vf = THREE.MathUtils.degToRad(camera.fov) / 2;
    const hf = Math.atan(Math.tan(vf) * camera.aspect);
    const dist = clamp((r * 1.3) / Math.sin(Math.min(vf, hf)), controls.minDistance, controls.maxDistance);
    const horiz = camera.position.clone().sub(controls.target).setY(0);
    if (horiz.lengthSq() < 1e-6) horiz.set(0, 0, 1);
    horiz.normalize();
    const phi = THREE.MathUtils.degToRad(50);
    const target = center.clone();
    if (camera.aspect < 1) target.addScaledVector(horiz, dist * 0.14); // panelin altında kalmasın
    const pos = target.clone().add(new THREE.Vector3(horiz.x * Math.sin(phi), Math.cos(phi), horiz.z * Math.sin(phi)).multiplyScalar(dist));
    flyTo(pos, target, ms);
  }

  /** Yüklenen GLB'yi ekler, statik hale getirir, ilk kamerayı ayarlar. */
  function addModel(root) {
    root.updateMatrixWorld(true);
    root.traverse((o) => { o.matrixAutoUpdate = false; o.frustumCulled = true; });
    scene.add(root);
    scene.updateMatrixWorld(true);
    scene.matrixWorldAutoUpdate = false; // statik sahne: her karede ağaç taranmaz
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    if (!isFinite(size.x) || size.lengthSq() === 0) { console.warn('[scene] Model sınırları hesaplanamadı.'); return box; }
    const inB = center.x >= panBounds.minX && center.x <= panBounds.maxX && center.z >= panBounds.minZ && center.z <= panBounds.maxZ;
    if (!inB) {
      console.warn('[scene] Model merkezi CAMPUS_BOUNDS dışında; pan sınırı model kutusuna ayarlandı. src/geo.js içindeki CAMPUS_BOUNDS değerini güncelleyin.');
      panBounds = { minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z };
    }
    const span = Math.max(size.x, size.z);
    camera.far = Math.max(6000, span * 8);
    controls.maxDistance = Math.max(900, span * 1.6);
    camera.updateProjectionMatrix();
    controls.target.set(clamp(center.x, panBounds.minX, panBounds.maxX), center.y, clamp(center.z, panBounds.minZ, panBounds.maxZ));
    const d = Math.min(span * 0.9, controls.maxDistance);
    camera.position.copy(controls.target).add(new THREE.Vector3(0, d * 0.75, d * 0.65));
    controls.update();
    initialView = { pos: camera.position.clone(), target: controls.target.clone() };
    requestRender();
    return box;
  }

  function resetView(ms = 1000) {
    if (initialView) flyTo(initialView.pos, initialView.target, ms);
  }

  function setAnimating(key, on) {
    if (on) animating.add(key); else animating.delete(key);
    requestRender();
  }

  resize();

  return {
    renderer, scene, overlay, camera, controls, canvas,
    requestRender, flyTo, panTo, frameBounds, addModel, resetView, setAnimating,
    onBeforeRender: (fn) => beforeRender.push(fn),
    onUserDrag: (fn) => { userDragCb = fn; },
  };
}


/** Kullanıcı işaretçisi (nabız + yön oku) ve başlangıç/hedef pinleri. */
export function createMarkers(sc) {
  const camera = sc.camera;
  const scene = sc.overlay;
  const mat = (color, opacity = 1) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  const flat = (geo, m, order) => { const o = new THREE.Mesh(geo, m); o.rotation.x = -Math.PI / 2; o.renderOrder = order; return o; };
  const scaleFor = (obj) => clamp(camera.position.distanceTo(obj.position) * 0.012, 1.2, 8);

  const user = new THREE.Group();
  user.visible = false;
  const pulse = flat(new THREE.CircleGeometry(1.0, 40), mat(0x1a73e8, 0.5), 20);
  const ring = flat(new THREE.CircleGeometry(0.95, 32), mat(0xffffff), 21);
  const dot = flat(new THREE.CircleGeometry(0.68, 32), mat(0x1a73e8), 22);
  const arrowGeo = new THREE.BufferGeometry();
  arrowGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0.02, -3.0, -1.0, 0.02, -1.4, 1.0, 0.02, -1.4], 3));
  const arrow = new THREE.Mesh(arrowGeo, mat(0x1a73e8));
  arrow.renderOrder = 22;
  arrow.visible = false;
  user.add(pulse, ring, dot, arrow);
  scene.add(user);

  function pin(color) {
    const g = new THREE.Group();
    g.visible = false;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.6, 2.2, 14), mat(color));
    cone.rotation.x = Math.PI; cone.position.y = 1.1; cone.renderOrder = 30;
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.95, 16, 12), mat(color));
    ball.position.y = 2.7; ball.renderOrder = 31;
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.38, 12, 8), mat(0xffffff));
    core.position.y = 2.7; core.renderOrder = 32;
    g.add(cone, ball, core);
    scene.add(g);
    return g;
  }
  const startPin = pin(0x1e9e4a);
  const endPin = pin(0xd93025);

  sc.onBeforeRender((t) => {
    if (user.visible) {
      user.scale.setScalar(scaleFor(user));
      const k = (t % 1.6) / 1.6;
      pulse.scale.setScalar(1 + k * 2.2);
      pulse.material.opacity = 0.5 * (1 - k);
    }
    for (const p of [startPin, endPin]) if (p.visible) p.scale.setScalar(scaleFor(p));
  });

  return {
    setUser(pos) {
      if (!pos) { user.visible = false; sc.setAnimating('pulse', false); sc.requestRender(); return; }
      user.position.set(pos.x, pos.y + 0.6, pos.z);
      if (!user.visible) { user.visible = true; sc.setAnimating('pulse', true); }
      sc.requestRender();
    },
    setHeading(dir) {
      if (!dir) arrow.visible = false;
      else { arrow.visible = true; arrow.rotation.y = Math.atan2(-dir.x, -dir.z); }
      sc.requestRender();
    },
    setStart(pos) { startPin.visible = !!pos; if (pos) startPin.position.set(pos.x, pos.y + 0.4, pos.z); sc.requestRender(); },
    setEnd(pos) { endPin.visible = !!pos; if (pos) endPin.position.set(pos.x, pos.y + 0.4, pos.z); sc.requestRender(); },
  };
}

