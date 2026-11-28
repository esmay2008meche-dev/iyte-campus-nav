import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Pathfinding } from 'three-pathfinding';
import { displayName } from './poi-names.js';

const ZONE = 'campus';

/**
 * GLB içinden "navmesh" ve "poi_*" düğümlerini çıkarır, zone üretir.
 * Hata durumunda { error: 'mesaj' } döner (konsola da yazar).
 */
export function extractNav(root) {
  root.updateMatrixWorld(true);
  const navRoots = [];
  const pois = [];
  root.traverse((o) => {
    const n = o.name || '';
    if (/^navmesh/i.test(n)) navRoots.push(o);
    else if (/^poi_/i.test(n)) pois.push(o);
  });

  const problems = [];
  if (!navRoots.length) problems.push('GLB içinde adı "navmesh" olan mesh bulunamadı.');
  if (!pois.length) problems.push('GLB içinde adı "poi_" ile başlayan nokta bulunamadı.');
  if (problems.length) {
    problems.forEach((p) => console.error('[nav] ' + p + ' Blender\'da nesne adlarını kontrol edin (README).'));
    return { error: problems.join(' '), navigator: null, pois: [] };
  }

  // navmesh: görünmez yap, dünya uzayında position'ları topla
  const navMeshes = [];
  const all = [];
  const v = new THREE.Vector3();
  for (const r of navRoots) {
    r.visible = false;
    r.traverse((m) => {
      if (!m.isMesh) return;
      m.visible = false;
      m.material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }); // raycast her iki yüzü de görsün
      navMeshes.push(m);
      const pos = m.geometry.getAttribute('position');
      const idx = m.geometry.index;
      const count = idx ? idx.count : pos.count;
      for (let i = 0; i < count; i++) {
        v.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(m.matrixWorld);
        all.push(v.x, v.y, v.z);
      }
    });
  }
  if (!navMeshes.length) {
    const msg = '"navmesh" düğümünün altında mesh geometrisi yok.';
    console.error('[nav] ' + msg);
    return { error: msg, navigator: null, pois: [] };
  }
  let geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(all, 3));
  geo = mergeVertices(geo, 1e-3);
  const zone = Pathfinding.createZone(geo);
  const pf = new Pathfinding();
  pf.setZoneData(ZONE, zone);
  const navigator = new Navigator(pf, zone, navMeshes);

  const seen = new Set();
  const list = [];
  const wp = new THREE.Vector3();
  for (const o of pois) {
    if (seen.has(o.name)) continue;
    seen.add(o.name);
    o.getWorldPosition(wp);
    const snap = navigator.snap(wp);
    if (!snap) { console.warn('[nav] POI navmesh\'e oturtulamadı: ' + o.name); continue; }
    list.push({ id: o.name, label: displayName(o.name), position: wp.clone(), nav: snap.point });
  }
  list.sort((a, b) => a.label.localeCompare(b.label, 'tr'));
  if (!list.length) return { error: 'Hiçbir poi_ noktası navmesh\'e oturtulamadı.', navigator, pois: [] };
  return { error: null, navigator, pois: list };
}

export class Navigator {
  constructor(pf, zone, navMeshes) {
    this.pf = pf;
    this.zone = zone;
    this.navMeshes = navMeshes;
    this.ray = new THREE.Raycaster();
    this.tri = new THREE.Triangle();
    this.bounds = new THREE.Box3();
    for (const m of navMeshes) this.bounds.expandByObject(m);
  }

  _group(p) {
    const g = this.pf.getGroup(ZONE, p);
    if (g !== null && g !== undefined) return g;
    // getGroup 50 birim yarıçap sınırı: bulunamazsa tüm gruplarda en yakını ara
    let best = Infinity, found = null;
    this.zone.groups.forEach((grp, i) => {
      for (const n of grp) {
        const d = n.centroid.distanceToSquared(p);
        if (d < best) { best = d; found = i; }
      }
    });
    return found;
  }

  _closestOnNode(node, p, out) {
    const v = this.zone.vertices;
    this.tri.set(v[node.vertexIds[0]], v[node.vertexIds[1]], v[node.vertexIds[2]]);
    this.tri.closestPointToPoint(p, out);
    return out.distanceToSquared(p);
  }

  /** Noktayı navmesh'e oturtur: { group, node, point, dist } */
  snap(p) {
    const group = this._group(p);
    if (group === null) return null;
    const nodes = this.zone.groups[group];
    const base = this.pf.getClosestNode(p, ZONE, group);
    if (!base) return null;
    const cand = new Set([base]);
    for (const nb of base.neighbours) {
      const n1 = nodes[nb];
      cand.add(n1);
      for (const nb2 of n1.neighbours) cand.add(nodes[nb2]);
    }
    let best = Infinity, bestNode = base;
    const out = new THREE.Vector3(), bp = new THREE.Vector3();
    for (const n of cand) {
      const d = this._closestOnNode(n, p, out);
      if (d < best) { best = d; bestNode = n; bp.copy(out); }
    }
    // Kenarda point-in-polygon başarısız olmasın diye merkeze doğru hafif it
    bp.lerp(bestNode.centroid, 0.08);
    return { group, node: bestNode, point: bp, dist: Math.sqrt(best) };
  }

  /** x,z için zemin yüksekliği (navmesh'e raycast). */
  heightAt(x, z, fallback = 0) {
    this.ray.set(new THREE.Vector3(x, this.bounds.max.y + 50, z), new THREE.Vector3(0, -1, 0));
    const hit = this.ray.intersectObjects(this.navMeshes, false)[0];
    return hit ? hit.point.y : fallback;
  }

  /** İki nokta arası rota: Vector3[] (başlangıç dahil) veya null. */
  route(a, b) {
    const sa = this.snap(a), sb = this.snap(b);
    if (!sa || !sb || sa.group !== sb.group) return null;
    const path = this.pf.findPath(sa.point, sb.point, ZONE, sa.group);
    if (!path || !path.length) return null;
    return [sa.point.clone(), ...path];
  }
}

/** Rota polyline'ı üzerinde ilerleme hesabı. */
export class RouteTrack {
  constructor(points) {
    this.points = points;
    this.cum = [0];
    for (let i = 1; i < points.length; i++) this.cum.push(this.cum[i - 1] + points[i].distanceTo(points[i - 1]));
    this.length = this.cum[this.cum.length - 1];
  }

  /** p'yi rotaya izdüşürür: { along, off, point } (model birimi) */
  project(p) {
    let best = Infinity, along = 0;
    const pt = new THREE.Vector3();
    const ab = new THREE.Vector3(), ap = new THREE.Vector3();
    for (let i = 0; i < this.points.length - 1; i++) {
      const a = this.points[i];
      ab.subVectors(this.points[i + 1], a);
      ap.subVectors(p, a);
      const l2 = ab.lengthSq();
      const t = l2 > 0 ? THREE.MathUtils.clamp(ap.dot(ab) / l2, 0, 1) : 0;
      const qx = a.x + ab.x * t, qy = a.y + ab.y * t, qz = a.z + ab.z * t;
      const d = Math.hypot(qx - p.x, qz - p.z);
      if (d < best) { best = d; along = this.cum[i] + Math.sqrt(l2) * t; pt.set(qx, qy, qz); }
    }
    return { along, off: best, point: pt };
  }
}


const VERT = /* glsl */ `
  attribute vec3 aSide;   // xz yönünde birim yan vektör (köşe için ölçekli)
  attribute float aDist;  // rota başından birikmiş mesafe
  attribute float aU;     // -1..1 şerit enine koordinat
  uniform float uHalf;
  varying float vD;
  varying float vU;
  void main() {
    vD = aDist; vU = aU;
    vec3 p = position + aSide * uHalf * aU;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;
const FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uProgress;
  uniform float uSpacing;
  uniform vec3 uColor;
  varying float vD;
  varying float vU;
  void main() {
    float au = abs(vU);
    float passed = 1.0 - step(uProgress, vD); // 1: geçilmiş kısım
    float edge = smoothstep(0.72, 0.9, au);
    vec3 base = mix(uColor, uColor * 0.55, edge);
    float x = fract((vD - uTime * uSpacing * 0.9) / uSpacing + au * 0.45);
    float arrow = smoothstep(0.50, 0.56, x) * (1.0 - smoothstep(0.74, 0.80, x)) * (1.0 - edge);
    vec3 col = mix(base, vec3(1.0), arrow * (1.0 - passed));
    float a = mix(0.92, 0.22, passed);
    gl_FragColor = vec4(col, a);
  }
`;

/** Zemin şeridi: akan oklar, geçilen kısım soluk. */
export class RouteLine {
  constructor(sc) {
    this.sc = sc;
    this.mesh = null;
    this.uniforms = {
      uTime: { value: 0 }, uProgress: { value: 0 }, uHalf: { value: 1.5 },
      uSpacing: { value: 6 }, uColor: { value: new THREE.Color(0x1a73e8) },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms,
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    });
    sc.onBeforeRender((t) => {
      if (!this.mesh) return;
      const d = sc.camera.position.distanceTo(sc.controls.target);
      const half = THREE.MathUtils.clamp(d * 0.007, 1.0, 5);
      this.uniforms.uHalf.value = half;
      this.uniforms.uSpacing.value = half * 4;
      this.uniforms.uTime.value = t;
    });
  }

  set(points) {
    this.clear();
    const n = points.length;
    if (n < 2) return;
    const pos = new Float32Array(n * 2 * 3), side = new Float32Array(n * 2 * 3);
    const dist = new Float32Array(n * 2), u = new Float32Array(n * 2);
    const idx = [];
    let acc = 0;
    const dir = (i) => {
      const a = points[Math.max(0, i - 1)], b = points[Math.min(n - 1, i + 1)];
      const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
      return [dx / l, dz / l];
    };
    for (let i = 0; i < n; i++) {
      if (i > 0) acc += points[i].distanceTo(points[i - 1]);
      const [dx, dz] = dir(i);
      let sx = -dz, sz = dx;
      if (i > 0 && i < n - 1) { // köşede şerit genişliğini koru (miter, sınırlı)
        const [px, pz] = dir(i - 1 >= 0 ? i - 1 : 0);
        const dot = Math.max(0.5, Math.abs(sx * -pz + sz * px));
        sx /= dot; sz /= dot;
      }
      for (let k = 0; k < 2; k++) {
        const j = i * 2 + k;
        pos.set([points[i].x, points[i].y + 0.4, points[i].z], j * 3);
        side.set([sx, 0, sz], j * 3);
        dist[j] = acc; u[j] = k === 0 ? -1 : 1;
      }
      if (i < n - 1) { const j = i * 2; idx.push(j, j + 1, j + 2, j + 1, j + 3, j + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSide', new THREE.BufferAttribute(side, 3));
    g.setAttribute('aDist', new THREE.BufferAttribute(dist, 1));
    g.setAttribute('aU', new THREE.BufferAttribute(u, 1));
    g.setIndex(idx);
    g.boundingSphere = new THREE.Sphere().setFromPoints(points);
    g.boundingSphere.radius += 10;
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.renderOrder = 10;
    this.mesh.frustumCulled = false;
    this.uniforms.uProgress.value = 0;
    this.sc.overlay.add(this.mesh);
    this.sc.setAnimating('route', true);
  }

  setProgress(along) { this.uniforms.uProgress.value = along; this.sc.requestRender(); }

  clear() {
    if (!this.mesh) return;
    this.sc.overlay.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh = null;
    this.sc.setAnimating('route', false);
  }
}

