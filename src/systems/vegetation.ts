// Vegetation: plants that spread by themselves wherever the ground allows it.
// A coarse grid covers the city block and the WILD. Every cell holds a little succession
// state (grass, shrub, tree, reed). Nothing here runs on a timer: each cell reads soil,
// moisture and water through ctx and grows, spreads or dies back accordingly.
import * as THREE from 'three';
import { WILD, inWild, type Ctx, type System } from './api';
import type { Machine } from '../state';

// ---- tunables -------------------------------------------------------------------------
export const V = {
  sweepSeconds: 1.6,     // time for the simulation to visit every cell once
  saveSeconds: 4,        // how often the packed grid is written to S.ext.vegetation
  // conditions
  soilMin: 0.15,         // below this nothing establishes and plants die back
  drown: 0.08,           // metres of standing water that dry-land plants tolerate
  treeDrown: 0.3,        // established trees stand a little more water
  moistBase: 0.35,       // growth factor at moisture 0 ...
  moistGain: 1.5,        // ... rising by this per unit of moisture (capped at 1)
  restSeconds: 75, disturbStep: 0.12,   // freshly moved ground (height changed by more than this) grows nothing for this long
  dieback: 0.12,         // cover lost per second when the ground turns hostile
  // grass and herbs
  grassGrow: 0.25,       // logistic growth rate at perfect conditions
  sparse: 0.25, lush: 1.5, // grass ceiling = sparse + lush * fitness (capped at 1); fitness = soil * moisture factor
  spread: 0.2,           // establishment rate per unit of neighbour seed pressure (scaled by fitness^1.5)
  arrival: 1 / 700,      // long-distance arrival per cell-second, scaled by fitness^4, only into empty 27 m blocks
  // shrubs
  shrubSoil: 0.3, shrubGrass: 0.5, shrubGrow: 1 / 45, shrubSpread: 1 / 14, shrubArrive: 1 / 110,
  // trees
  treeSoil: 0.4, treeGrass: 0.6, treeGrow: 1 / 150, treeEstablish: 1 / 40,
  // reeds
  reedSoil: 0.05, reedDieback: 0.04, reedMaxDepth: 0.7, reedMoist: 0.62, reedGrow: 1 / 14, reedSpread: 1 / 14, reedArrive: 1 / 900,
  // seeder
  sowRange: 13, sowNear: 2, sowHalfAngle: 0.5, sowRate: 1.5, sownLast: 40,
  // score
  scoreCover: 0.45, scoreShrub: 0.2, scoreTree: 0.35,   // weights, sum 1
  fullCover: 0.85, fullShrub: 0.25, fullTree: 0.35,      // shares that count as "full"
  // instance caps
  maxTuft: 20000, maxFlower: 2200, maxShrub: 4200, maxTree: 2400, maxReed: 5000,
};

const CELL = 3, X0 = -136.5, Z0 = -114, W = 91, H = 124, // covers all of LAND, north edge included
  N = W * H, BLOCK = 9, BW = Math.ceil(W / BLOCK), BH = Math.ceil(H / BLOCK);
const LOT_Y = 0.31;
const MIXES = ['meadow', 'woodland', 'wetland'];

const clamp = (v: number, a: number, b: number) => v < a ? a : v > b ? b : v;
const sstep = (a: number, b: number, v: number) => { const k = clamp((v - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
function hash(i: number, salt: number) {
  let n = Math.imul(i + 1, 374761393) ^ Math.imul(salt + 1, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function noise(x: number, z: number, salt: number) { // smooth value noise, 0..1
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz, u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const p = (a: number, b: number) => hash((a * 7919 + b * 104729) | 0, salt);
  return (p(ix, iz) * (1 - u) + p(ix + 1, iz) * u) * (1 - v) + (p(ix, iz + 1) * (1 - u) + p(ix + 1, iz + 1) * u) * v;
}

// ---- procedural plant geometry ---------------------------------------------------------
const _c0 = new THREE.Color(), _c1 = new THREE.Color();
/** Non-indexed copy of a geometry with a bottom-to-top colour gradient baked into vertex colours. */
function tint(geo: THREE.BufferGeometry, bottom: string, top: string = bottom) {
  const g = geo.index ? geo.toNonIndexed() : geo, pos = g.attributes.position, col = new Float32Array(pos.count * 3);
  g.computeBoundingBox(); const y0 = g.boundingBox!.min.y, y1 = g.boundingBox!.max.y;
  _c0.set(bottom); _c1.set(top);
  for (let i = 0; i < pos.count; i++) { const k = y1 > y0 ? (pos.getY(i) - y0) / (y1 - y0) : 0; col[i * 3] = _c0.r + (_c1.r - _c0.r) * k; col[i * 3 + 1] = _c0.g + (_c1.g - _c0.g) * k; col[i * 3 + 2] = _c0.b + (_c1.b - _c0.b) * k; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); return g;
}
function merge(parts: THREE.BufferGeometry[]) {
  let n = 0; for (const p of parts) n += p.attributes.position.count;
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3); let o = 0;
  for (const p of parts) { pos.set(p.attributes.position.array as Float32Array, o); col.set(p.attributes.color.array as Float32Array, o); o += p.attributes.position.count * 3; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.computeVertexNormals(); return g;
}
/** Push vertices around by a hash of their position, so shared corners stay together. */
function rough(geo: THREE.BufferGeometry, amount: number, salt: number) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), k = (Math.round(x * 53) * 73856093) ^ (Math.round(y * 53) * 19349663) ^ (Math.round(z * 53) * 83492791);
    const s = 1 + (hash(k, salt) - 0.5) * 2 * amount; pos.setXYZ(i, x * s, y * s, z * s);
  }
  return geo;
}
function blob(r: number, detail: number, x: number, y: number, z: number, sy: number, salt: number, bottom: string, top: string) {
  const g = rough(new THREE.IcosahedronGeometry(r, detail), 0.16, salt); g.scale(1, sy, 1); g.rotateY(salt * 1.7); g.translate(x, y, z); return tint(g, bottom, top);
}
function stick(r0: number, r1: number, len: number, sides: number, x: number, y: number, z: number, tiltX: number, tiltZ: number, bottom: string, top: string = bottom) {
  const g = new THREE.CylinderGeometry(r1, r0, len, sides, 1, true); g.translate(0, len / 2, 0); g.rotateX(tiltX); g.rotateZ(tiltZ); g.translate(x, y, z); return tint(g, bottom, top);
}

function tuftGeo() { // a clump of bent, tapering blades
  const pos: number[] = [], col: number[] = [], lo = new THREE.Color('#4f7f2e'), hi = new THREE.Color('#a9cf5c');
  const blades = 8;
  for (let b = 0; b < blades; b++) {
    const a = b / blades * Math.PI * 2 + hash(b, 1) * 0.8, lean = 0.25 + hash(b, 2) * 0.5, h = 0.45 + hash(b, 3) * 0.4, w = 0.07 + hash(b, 4) * 0.04;
    const r0 = 0.05 + hash(b, 5) * 0.22, ca = Math.cos(a), sa = Math.sin(a), tx = -sa * w, tz = ca * w;
    const bx = ca * r0, bz = sa * r0, mx = bx + ca * lean * 0.35 * h, mz = bz + sa * lean * 0.35 * h, my = h * 0.58, ex = bx + ca * lean * h, ez = bz + sa * lean * h, ey = h;
    const P = [[bx - tx, 0, bz - tz], [bx + tx, 0, bz + tz], [mx - tx * 0.7, my, mz - tz * 0.7], [mx + tx * 0.7, my, mz + tz * 0.7], [ex, ey, ez]];
    for (const i of [0, 1, 2, 1, 3, 2, 2, 3, 4]) { pos.push(...P[i]); const k = P[i][1] / h; col.push(lo.r + (hi.r - lo.r) * k, lo.g + (hi.g - lo.g) * k, lo.b + (hi.b - lo.b) * k); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.computeVertexNormals(); return g;
}
function swardGeo() { // a low, irregular cushion of turf that reads as ground cover from a distance
  const g = new THREE.ConeGeometry(1, 0.16, 7, 1); g.translate(0, 0.08, 0);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) if (pos.getY(i) < 0.01) { const a = Math.atan2(pos.getZ(i), pos.getX(i)), s = 0.86 + 0.28 * hash(Math.round(a * 10), 9); pos.setX(i, pos.getX(i) * s); pos.setZ(i, pos.getZ(i) * s); }
  return tint(g, '#d9e3c4', '#ffffff');
}
function flowerGeo(petal: string, heart: string) { // a few stems, each with a faceted bloom
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 5; i++) {
    const a = i * 2.4 + 0.3, r = 0.12 + hash(i, 11) * 0.3, h = 0.4 + hash(i, 12) * 0.35, x = Math.cos(a) * r, z = Math.sin(a) * r;
    parts.push(stick(0.018, 0.012, h, 3, x, 0, z, 0, 0, '#4c7a30', '#6f9c3f'));
    const head = new THREE.ConeGeometry(0.11, 0.07, 6, 1); head.rotateX(Math.PI + (hash(i, 13) - 0.5) * 0.7); head.translate(x, h + 0.02, z); parts.push(tint(head, petal));
    const eye = new THREE.OctahedronGeometry(0.04, 0); eye.translate(x, h + 0.055, z); parts.push(tint(eye, heart));
    if (i % 2 === 0) { const leaf = new THREE.ConeGeometry(0.05, 0.2, 3, 1); leaf.rotateZ(1.1); leaf.rotateY(a); leaf.translate(x, h * 0.4, z); parts.push(tint(leaf, '#5d8f38')); }
  }
  return merge(parts);
}
function shrubGeo() {
  return merge([
    stick(0.07, 0.04, 0.9, 4, 0, 0, 0, 0.25, 0.2, '#5a4632'), stick(0.06, 0.035, 0.8, 4, 0.1, 0, 0.05, -0.35, -0.3, '#5a4632'), stick(0.05, 0.03, 0.7, 4, -0.05, 0, -0.1, 0.1, 0.55, '#5a4632'),
    blob(0.78, 1, 0, 0.95, 0, 0.82, 1, '#35612c', '#6f9f40'),
    blob(0.55, 0, 0.6, 0.62, 0.25, 0.85, 2, '#2f5a2b', '#5f913b'),
    blob(0.5, 0, -0.5, 0.7, -0.4, 0.9, 3, '#3a6a2e', '#7aa845'),
    blob(0.4, 0, -0.15, 0.55, 0.62, 0.8, 4, '#33602b', '#689a3d'),
  ]);
}
function broadleafGeo() { // rounded, many-lobed crown on a forked trunk; about 7.5 m tall
  const bark = '#5b4634', bark2 = '#7a624a';
  return merge([
    stick(0.34, 0.2, 2.5, 7, 0, 0, 0, 0.04, -0.05, bark, bark2),
    stick(0.2, 0.11, 2.3, 6, 0.1, 2.4, -0.1, 0.5, -0.4, bark2), stick(0.18, 0.1, 2.2, 6, 0.1, 2.4, -0.1, -0.45, 0.5, bark2), stick(0.16, 0.09, 2.6, 5, 0.1, 2.4, -0.1, 0.1, 0.12, bark2),
    blob(2.0, 1, 0, 5.5, 0, 0.82, 5, '#2e5f2a', '#6ea642'),
    blob(1.45, 1, 1.45, 4.5, 0.7, 0.8, 6, '#2b5928', '#5f983b'),
    blob(1.5, 1, -1.3, 4.7, -0.8, 0.8, 7, '#31642c', '#74ad46'),
    blob(1.2, 0, 0.3, 4.3, -1.6, 0.85, 8, '#2a5627', '#5a9238'),
    blob(1.15, 0, -0.5, 4.2, 1.5, 0.85, 9, '#2f602a', '#6aa140'),
    blob(1.2, 0, -0.2, 6.8, 0.3, 0.8, 10, '#3d7331', '#86b950'),
  ]);
}
function spireGeo() { // narrow tiered crown with drooping, ragged skirts; about 10 m tall
  const parts: THREE.BufferGeometry[] = [stick(0.3, 0.07, 9.4, 6, 0, 0, 0, 0.015, 0.02, '#4e3b2c', '#6b5540')];
  const tiers = 6;
  for (let i = 0; i < tiers; i++) {
    const k = i / (tiers - 1), r = 2.1 - k * 1.55, h = 2.5 - k * 0.7, y = 1.5 + k * 6.2;
    const g = new THREE.ConeGeometry(r, h, 9, 1), pos = g.attributes.position;
    for (let v = 0; v < pos.count; v++) if (pos.getY(v) < 0) { // ragged, drooping rim
      const a = Math.atan2(pos.getZ(v), pos.getX(v)), q = Math.round(a * 9 / (Math.PI * 2)), odd = ((q % 2) + 2) % 2;
      const s = Math.hypot(pos.getX(v), pos.getZ(v)) < 0.01 ? 1 : (odd ? 1.08 : 0.78) + (hash(q + i * 17, 21) - 0.5) * 0.14;
      pos.setXYZ(v, pos.getX(v) * s, pos.getY(v) - (odd ? 0.32 : 0) + (Math.hypot(pos.getX(v), pos.getZ(v)) < 0.01 ? 0.5 : 0), pos.getZ(v) * s);
    }
    g.rotateY(i * 0.7); g.translate((hash(i, 22) - 0.5) * 0.12, y + h / 2, (hash(i, 23) - 0.5) * 0.12);
    parts.push(tint(g, i % 2 ? '#1f4a35' : '#234f33', i % 2 ? '#3f7d55' : '#4b8a52'));
  }
  return merge(parts);
}
function reedGeo() { // tall stalks, some with dark seed heads, a few arching leaves
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 9; i++) {
    const a = i * 2.4, r = 0.08 + hash(i, 31) * 0.5, h = 1.3 + hash(i, 32) * 1.0, x = Math.cos(a) * r, z = Math.sin(a) * r, tx = (hash(i, 33) - 0.5) * 0.3, tz = (hash(i, 34) - 0.5) * 0.3;
    parts.push(stick(0.035, 0.014, h, 3, x, 0, z, tx, tz, '#6d8f3e', '#b5c46a'));
    if (i % 3 !== 2) { const head = new THREE.CylinderGeometry(0.05, 0.055, 0.34, 5); head.translate(0, h + 0.1, 0); head.rotateX(tx); head.rotateZ(tz); head.translate(x, 0, z); parts.push(tint(head, '#5c3d24', '#7b5632')); }
    else { const leaf = new THREE.ConeGeometry(0.06, h * 0.8, 3, 1); leaf.translate(0, h * 0.4, 0); leaf.rotateZ(0.5 + hash(i, 35) * 0.3); leaf.rotateY(a); leaf.translate(x, 0, z); parts.push(tint(leaf, '#5f8a3a', '#9dbb58')); }
  }
  return merge(parts);
}

// ---- an instanced layer with slot allocation and partial uploads ------------------------
class Layer {
  mesh: THREE.InstancedMesh; private mat: Float32Array; private col: Float32Array;
  private free: number[] = []; private high = 0; private lo = 1e9; private hi = -1; private clo = 1e9; private chi = -1;
  constructor(scene: THREE.Scene, geo: THREE.BufferGeometry, material: THREE.Material, public cap: number, shadow: boolean) {
    this.mesh = new THREE.InstancedMesh(geo, material, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mat = this.mesh.instanceMatrix.array as Float32Array; this.col = this.mesh.instanceColor.array as Float32Array;
    this.mat.fill(0);
    this.mesh.count = 0; this.mesh.frustumCulled = false; this.mesh.castShadow = shadow; this.mesh.receiveShadow = true;
    scene.add(this.mesh);
  }
  get used() { return this.high - this.free.length; }
  alloc() { if (this.free.length) return this.free.pop()!; if (this.high >= this.cap) return -1; return this.high++; }
  release(slot: number) { const o = slot * 16; for (let k = 0; k < 16; k++) this.mat[o + k] = 0; this.touch(slot); this.free.push(slot); }
  private touch(slot: number) { if (slot < this.lo) this.lo = slot; if (slot > this.hi) this.hi = slot; }
  /** Rotation about y, scale, a lean of the up axis, and a shear so flat things lie along a slope. */
  write(slot: number, px: number, py: number, pz: number, rot: number, sx: number, sy: number, sz: number, gx = 0, gz = 0, lx = 0, lz = 0) {
    const m = this.mat, o = slot * 16, c = Math.cos(rot), s = Math.sin(rot);
    const xx = c * sx, xz = -s * sx, zx = s * sz, zz = c * sz;
    m[o] = xx; m[o + 1] = gx * xx + gz * xz; m[o + 2] = xz; m[o + 3] = 0;
    m[o + 4] = lx * sy; m[o + 5] = sy; m[o + 6] = lz * sy; m[o + 7] = 0;
    m[o + 8] = zx; m[o + 9] = gx * zx + gz * zz; m[o + 10] = zz; m[o + 11] = 0;
    m[o + 12] = px; m[o + 13] = py; m[o + 14] = pz; m[o + 15] = 1;
    this.touch(slot);
  }
  color(slot: number, r: number, g: number, b: number) {
    const o = slot * 3; this.col[o] = r; this.col[o + 1] = g; this.col[o + 2] = b;
    if (slot < this.clo) this.clo = slot; if (slot > this.chi) this.chi = slot;
  }
  flush() {
    if (this.hi >= this.lo) { const a = this.mesh.instanceMatrix; a.addUpdateRange(this.lo * 16, (this.hi - this.lo + 1) * 16); a.needsUpdate = true; this.lo = 1e9; this.hi = -1; this.mesh.count = this.high; }
    if (this.chi >= this.clo) { const a = this.mesh.instanceColor!; a.addUpdateRange(this.clo * 3, (this.chi - this.clo + 1) * 3); a.needsUpdate = true; this.clo = 1e9; this.chi = -1; }
  }
}

// ---- the seed spreader model ------------------------------------------------------------
function buildSeeder() {
  const g = new THREE.Group();
  const M = (color: number, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.15, ...o });
  const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m; };
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d), cyl = (r: number, h: number, seg = 20) => new THREE.CylinderGeometry(r, r, h, seg);
  const body = M(0x7fae3c), trim = M(0x567d2a), dark = M(0x3a4045, { roughness: 0.9, metalness: 0 }), steel = M(0x555b5f, { metalness: 0.5, roughness: 0.45 });
  const cream = M(0xe9dfc2, { roughness: 0.8 }), seed = M(0xc9a45a, { roughness: 1, metalness: 0, flatShading: true }), glass = M(0x9fd0de, { roughness: 0.08, metalness: 0.6 });
  const lamp = M(0xfff2c0, { emissive: 0xffe9a0, emissiveIntensity: 1.5 });
  for (const [x, r, w] of [[-1.35, 0.8, 0.6], [1.25, 0.55, 0.45]]) for (const z of [-1.05, 1.05]) {
    add(g, cyl(r, w, 22), dark, x, r, z).rotation.x = Math.PI / 2; add(g, cyl(r * 0.5, w + 0.04, 12), steel, x, r, z).rotation.x = Math.PI / 2;
    for (let i = 0; i < 6; i++) { const lug = add(g, box(0.18, 0.1, w + 0.06), dark, x + Math.cos(i * 1.047) * r, r + Math.sin(i * 1.047) * r, z); lug.rotation.z = i * 1.047 + Math.PI / 2; }
  }
  add(g, box(3.6, 0.3, 1.2), dark, -0.05, 0.85, 0);                       // chassis
  add(g, box(1.5, 0.75, 1.25), body, 0.95, 1.35, 0);                      // engine cover
  add(g, box(1.55, 0.08, 1.32), trim, 0.95, 1.75, 0);
  add(g, box(0.05, 0.5, 0.9), dark, 1.71, 1.32, 0);
  for (let i = 0; i < 4; i++) add(g, box(0.06, 0.08, 1.0), dark, 1.72, 1.12 + i * 0.14, 0); // grille bars
  add(g, box(0.08, 0.16, 0.22), lamp, 1.72, 1.6, -0.45); add(g, box(0.08, 0.16, 0.22), lamp, 1.72, 1.6, 0.45);
  add(g, cyl(0.07, 0.9, 10), steel, 0.5, 2.15, 0.45); add(g, cyl(0.1, 0.16, 10), dark, 0.5, 2.62, 0.45);   // exhaust
  // open cab: seat, wheel, roll frame with a small roof
  add(g, box(0.6, 0.14, 0.7), dark, -0.35, 1.35, 0); add(g, box(0.14, 0.6, 0.7), dark, -0.68, 1.65, 0);
  const col = add(g, cyl(0.035, 0.7, 8), steel, 0.12, 1.75, 0); col.rotation.z = 0.5; add(g, cyl(0.22, 0.04, 14), dark, -0.05, 2.05, 0).rotation.z = 0.5;
  for (const z of [-0.6, 0.6]) { add(g, cyl(0.045, 1.5, 8), trim, -0.85, 2.0, z); add(g, cyl(0.045, 1.4, 8), trim, 0.25, 2.05, z).rotation.z = -0.12; }
  add(g, box(1.5, 0.08, 1.4), body, -0.3, 2.78, 0); add(g, box(0.05, 0.5, 1.1), glass, 0.3, 2.45, 0);
  // hopper at the back, feeding a spinning disc
  const hop = add(g, new THREE.CylinderGeometry(0.95, 0.35, 1.1, 4, 1), cream, -1.75, 2.0, 0); hop.rotation.y = Math.PI / 4;
  const rim = add(g, new THREE.CylinderGeometry(1.0, 0.95, 0.1, 4, 1), trim, -1.75, 2.58, 0); rim.rotation.y = Math.PI / 4;
  const heap = add(g, new THREE.IcosahedronGeometry(0.62, 1), seed, -1.75, 2.5, 0); heap.scale.set(1, 0.35, 1);
  add(g, cyl(0.12, 0.5, 8), steel, -1.75, 1.25, 0);
  add(g, box(0.9, 0.12, 0.2), steel, -1.4, 1.2, -0.45); add(g, box(0.9, 0.12, 0.2), steel, -1.4, 1.2, 0.45);
  const disc = new THREE.Group(); disc.position.set(-1.75, 0.98, 0); g.add(disc);
  add(disc, cyl(0.6, 0.06, 16), steel);
  for (let i = 0; i < 6; i++) { const v = add(disc, box(0.5, 0.1, 0.05), dark, Math.cos(i * 1.047) * 0.3, 0.07, Math.sin(i * 1.047) * 0.3); v.rotation.y = -i * 1.047; }
  // side chutes that throw the seed forward past the cab
  for (const z of [-0.85, 0.85]) { const ch = add(g, box(1.9, 0.14, 0.3), trim, -0.6, 1.02, z); ch.rotation.z = 0.06; add(g, box(0.3, 0.2, 0.36), cream, 0.45, 1.1, z); }
  return { group: g, disc };
}

// ---- the system -------------------------------------------------------------------------
export function create(ctx: Ctx): System {
  const G = new Float32Array(N), SH = new Float32Array(N), TR = new Float32Array(N), RE = new Float32Array(N);   // grass, shrub, tree, reed: 0..1
  const sown = new Float32Array(N), sownMix = new Uint8Array(N);
  const soilA = new Float32Array(N), waterA = new Float32Array(N), moistA = new Float32Array(N), HT = new Float32Array(N).fill(-999), rest = new Float32Array(N), CAN = new Float32Array(N);
  const lastKey = new Int32Array(N).fill(-1), blockVeg = new Uint16Array(BW * BH);
  const land = new Uint8Array(N), onLot = new Uint8Array(N), wild = new Uint8Array(N);
  const shrubOk = new Uint8Array(N), treeOk = new Uint8Array(N), treeKind = new Uint8Array(N), flowerKind = new Int8Array(N);
  let landCells = 0;
  const bx0 = new Float32Array(N).fill(-1e9), bx1 = new Float32Array(N).fill(1e9), bz0 = new Float32Array(N).fill(-1e9), bz1 = new Float32Array(N).fill(1e9);   // the lot or WILD rectangle a cell's plants must stay inside
  for (let i = 0; i < N; i++) {
    const x = X0 + (i % W + 0.5) * CELL, z = Z0 + (((i / W) | 0) + 0.5) * CELL;
    wild[i] = inWild(x, z) ? 1 : 0;
    for (const l of ctx.S.lots) if (Math.abs(x - l.x) < l.size / 2 && Math.abs(z - l.z) < l.size / 2) { onLot[i] = 1; if (l.kind === 'building') land[i] = 1; bx0[i] = l.x - l.size / 2; bx1[i] = l.x + l.size / 2; bz0[i] = l.z - l.size / 2; bz1[i] = l.z + l.size / 2; }
    if (wild[i]) { land[i] = 1; bx0[i] = WILD.x0; bx1[i] = WILD.x1; bz0[i] = WILD.z0; bz1[i] = WILD.z1; }
    if (land[i]) landCells++;
    // patchy suitability so shrubs and trees come up as thickets, stands and glades rather than a uniform carpet
    shrubOk[i] = hash(i, 41) < 0.28 + 0.4 * noise(x / 34, z / 34, 42) ? 1 : 0;
    treeOk[i] = hash(i, 43) < 0.04 + 0.36 * sstep(0.3, 0.75, noise(x / 46, z / 46, 44)) ? 1 : 0;
    treeKind[i] = noise(x / 60, z / 60, 45) + (hash(i, 46) - 0.5) * 0.3 > 0.56 ? 1 : 0;
    flowerKind[i] = hash(i, 47) < 0.12 + 0.5 * sstep(0.4, 0.7, noise(x / 22, z / 22, 48)) ? Math.min(2, (noise(x / 30, z / 30, 49) * 3.4 + hash(i, 50) * 0.8 - 0.4) | 0) : -1;
    if (flowerKind[i] < -1) flowerKind[i] = 0;
  }
  const blockOf = (i: number) => ((i % W) / BLOCK | 0) + (((i / W) | 0) / BLOCK | 0) * BW;

  // ---- restore
  const B64 = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
  let mix = 0;
  try {
    const sv = ctx.S.ext.vegetation;
    if (sv && sv.v === 1 && sv.w === W && sv.h === H && typeof sv.d === 'string') {
      const s = atob(sv.d);
      if (s.length === N * 2) for (let i = 0; i < N; i++) {
        const a = s.charCodeAt(i * 2), b = s.charCodeAt(i * 2 + 1);
        G[i] = (a >> 4) / 15; SH[i] = (a & 15) / 15; TR[i] = (b >> 3) / 31; RE[i] = (b & 7) / 7;
        if (G[i] > 0) blockVeg[blockOf(i)]++;
      }
      mix = clamp(sv.mix | 0, 0, MIXES.length - 1);
    }
  } catch { /* corrupt save: start bare */ }
  let saveDirty = false, saveT = 0;
  function save() {
    const u = new Uint8Array(N * 2);
    for (let i = 0; i < N; i++) {
      const q = (v: number, n: number) => v <= 0 ? 0 : Math.max(1, Math.round(v * n));
      u[i * 2] = q(G[i], 15) << 4 | q(SH[i], 15); u[i * 2 + 1] = q(TR[i], 31) << 3 | q(RE[i], 7);
    }
    ctx.S.ext.vegetation = { v: 1, w: W, h: H, d: B64(u), mix };
  }

  // ---- layers
  const leafMat = (o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, flatShading: true, ...o });
  const sward = new Layer(ctx.scene, swardGeo(), leafMat({ roughness: 1 }), N, false);
  const tufts = new Layer(ctx.scene, tuftGeo(), leafMat({ side: THREE.DoubleSide }), V.maxTuft, false);
  const flowers = [flowerGeo('#f2c838', '#b9651c'), flowerGeo('#8f7be6', '#f1e08a'), flowerGeo('#f4f1e6', '#e9b730')].map(g => new Layer(ctx.scene, g, leafMat(), V.maxFlower, false));
  const shrubs = new Layer(ctx.scene, shrubGeo(), leafMat(), V.maxShrub, true);
  const trees = [new Layer(ctx.scene, broadleafGeo(), leafMat(), V.maxTree, true), new Layer(ctx.scene, spireGeo(), leafMat(), V.maxTree, true)];
  const reeds = new Layer(ctx.scene, reedGeo(), leafMat(), V.maxReed, false);
  const layers = [sward, tufts, ...flowers, shrubs, ...trees, reeds];
  const mk = () => new Int32Array(N).fill(-1);
  const sSward = mk(), sTuft0 = mk(), sTuft1 = mk(), sFlower = mk(), sShrub = mk(), sTree = mk(), sReed = mk();

  function place(layer: Layer, slots: Int32Array, i: number, present: boolean) { // returns the slot to write, or -1
    let s = slots[i];
    if (!present) { if (s >= 0) { layer.release(s); slots[i] = -1; } return -1; }
    if (s < 0) { s = layer.alloc(); if (s < 0) return -1; slots[i] = s; }
    return s;
  }
  const baseY = (_i: number, x: number, z: number) => ctx.heightAt(x, z) || 0; // the terrain is the ground everywhere now, lots included
  const DRY = new THREE.Color('#a8a65a'), LUSH = new THREE.Color('#5c9c3c'), WET = new THREE.Color('#4a8f4c');

  /** Bring one cell's instances in line with its state. Only rewrites when something visibly changed. */
  function refresh(i: number, force: boolean) {
    const g = G[i], s = SH[i], t = TR[i], r = RE[i];
    const key = Math.ceil(g * 40) | Math.ceil(s * 40) << 6 | Math.ceil(t * 120) << 12 | Math.ceil(r * 24) << 19;
    if (!force && key === lastKey[i]) return;
    lastKey[i] = key;
    const cx = X0 + (i % W + 0.5) * CELL, cz = Z0 + (((i / W) | 0) + 0.5) * CELL, y = HT[i], m = moistA[i];
    let slot: number;
    // turf cushion, laid along the slope
    if ((slot = place(sward, sSward, i, g > 0.03)) >= 0) {
      let gx = 0, gz = 0;
      if (wild[i]) { gx = (ctx.heightAt(cx + 1.5, cz) - ctx.heightAt(cx - 1.5, cz)) / 3 || 0; gz = (ctx.heightAt(cx, cz + 1.5) - ctx.heightAt(cx, cz - 1.5)) / 3 || 0; }
      const rad = 1.0 + 1.45 * sstep(0, 0.7, g), k = clamp(g * (0.55 + m), 0, 1), w = sstep(0.6, 0.9, m), b = 0.92 + hash(i, 60) * 0.16;
      const e = rad * 0.9; sward.write(slot, clamp(cx + (hash(i, 61) - 0.5) * 0.8, bx0[i] + e, bx1[i] - e), y + 0.02, clamp(cz + (hash(i, 62) - 0.5) * 0.8, bz0[i] + e, bz1[i] - e), hash(i, 63) * 6.28, rad, 0.6 + g, rad, gx, gz);
      sward.color(slot, (DRY.r + (LUSH.r - DRY.r) * k + (WET.r - LUSH.r) * w * k) * b, (DRY.g + (LUSH.g - DRY.g) * k + (WET.g - LUSH.g) * w * k) * b, (DRY.b + (LUSH.b - DRY.b) * k + (WET.b - LUSH.b) * w * k) * b);
    }
    for (let j = 0; j < 2; j++) {
      const slots = j ? sTuft1 : sTuft0, at = j ? 0.45 : 0.1;
      if ((slot = place(tufts, slots, i, g > at)) >= 0) {
        const px = clamp(cx + (hash(i, 70 + j) - 0.5) * 2.5, bx0[i] + 0.4, bx1[i] - 0.4), pz = clamp(cz + (hash(i, 72 + j) - 0.5) * 2.5, bz0[i] + 0.4, bz1[i] - 0.4), sc = (0.55 + 0.75 * sstep(at, 1, g)) * (0.8 + hash(i, 74 + j) * 0.5), b = 0.8 + hash(i, 76 + j) * 0.4;
        tufts.write(slot, px, y + (wild[i] ? ctx.heightAt(px, pz) - ctx.heightAt(cx, cz) || 0 : 0), pz, hash(i, 78 + j) * 6.28, sc * 1.5, sc, sc * 1.5);
        tufts.color(slot, b * (0.9 + (1 - m) * 0.25), b, b * 0.9);
      }
    }
    const fk = flowerKind[i];
    if (fk >= 0 && (slot = place(flowers[fk], sFlower, i, g > 0.55)) >= 0) {
      const px = clamp(cx + (hash(i, 80) - 0.5) * 2.2, bx0[i] + 0.4, bx1[i] - 0.4), pz = clamp(cz + (hash(i, 81) - 0.5) * 2.2, bz0[i] + 0.4, bz1[i] - 0.4), sc = (0.5 + 0.9 * sstep(0.55, 1, g)) * (0.9 + hash(i, 82) * 0.5);
      flowers[fk].write(slot, px, y + (wild[i] ? ctx.heightAt(px, pz) - ctx.heightAt(cx, cz) || 0 : 0), pz, hash(i, 83) * 6.28, sc * 1.6, sc * 1.3, sc * 1.6);
      const b = 0.9 + hash(i, 84) * 0.2; flowers[fk].color(slot, b, b, b);
    }
    if ((slot = place(shrubs, sShrub, i, s > 0.03)) >= 0) {
      const px = clamp(cx + (hash(i, 90) - 0.5) * 1.6, bx0[i] + 0.4, bx1[i] - 0.4), pz = clamp(cz + (hash(i, 91) - 0.5) * 1.6, bz0[i] + 0.4, bz1[i] - 0.4), v = 0.8 + hash(i, 92) * 0.5, sc = (0.22 + 0.78 * s) * v;
      shrubs.write(slot, px, y + (wild[i] ? ctx.heightAt(px, pz) - ctx.heightAt(cx, cz) || 0 : 0) - 0.03, pz, hash(i, 93) * 6.28, sc * 1.15, sc * (0.9 + hash(i, 94) * 0.3), sc * 1.15);
      const b = 0.82 + hash(i, 95) * 0.3, w = hash(i, 96); shrubs.color(slot, b * (0.92 + w * 0.2), b, b * (0.85 + (1 - w) * 0.2));
    }
    const tl = trees[treeKind[i]];
    if ((slot = place(tl, sTree, i, t > 0.02)) >= 0) {
      // saplings are thin whips; height comes first, girth and crown spread later
      const px = clamp(cx + (hash(i, 100) - 0.5) * 1.4 + 0.7, bx0[i] + 0.4, bx1[i] - 0.4), pz = clamp(cz + (hash(i, 101) - 0.5) * 1.4 - 0.7, bz0[i] + 0.4, bz1[i] - 0.4), v = 0.78 + hash(i, 102) * 0.5;
      const sy = (0.07 + 0.93 * Math.pow(t, 0.75)) * v, sxz = (0.05 + 0.95 * Math.pow(t, 1.15)) * v * (0.9 + hash(i, 103) * 0.25);
      tl.write(slot, px, y + (wild[i] ? ctx.heightAt(px, pz) - ctx.heightAt(cx, cz) || 0 : 0) - 0.05, pz, hash(i, 104) * 6.28, sxz, sy, sxz, 0, 0, (hash(i, 105) - 0.5) * 0.1, (hash(i, 106) - 0.5) * 0.1);
      const b = 0.84 + hash(i, 107) * 0.28, w = hash(i, 108), young = 1 - sstep(0.1, 0.6, t);
      tl.color(slot, b * (0.9 + w * 0.22 + young * 0.15), b * (1 + young * 0.12), b * (0.86 + (1 - w) * 0.2));
    }
    if ((slot = place(reeds, sReed, i, r > 0.05)) >= 0) {
      const px = clamp(cx + (hash(i, 110) - 0.5) * 1.8, bx0[i] + 0.4, bx1[i] - 0.4), pz = clamp(cz + (hash(i, 111) - 0.5) * 1.8, bz0[i] + 0.4, bz1[i] - 0.4), sc = (0.3 + 0.7 * r) * (0.8 + hash(i, 112) * 0.45);
      reeds.write(slot, px, y + (wild[i] ? ctx.heightAt(px, pz) - ctx.heightAt(cx, cz) || 0 : 0) - 0.05, pz, hash(i, 113) * 6.28, sc * 1.5, sc, sc * 1.5);
      const b = 0.85 + hash(i, 114) * 0.3; reeds.color(slot, b, b, b * 0.9);
    }
  }

  // ---- simulation of one cell
  const NB: [number, number, number][] = [];
  for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) { const d = Math.hypot(dx, dz); if (d > 0) NB.push([dx, dz, d < 1.1 ? 1 : d < 1.5 ? 0.6 : d < 2.1 ? 0.3 : d < 2.3 ? 0.18 : 0.1]); }
  const acc = { g: 0, s: 0, t: 0, r: 0, cover: 0, land: 0, trees: 0 };
  let pub = { g: 0, s: 0, t: 0, r: 0, cover: 0, trees: 0 };
  const fitness = (soil: number, moist: number) => soil * clamp(V.moistBase + V.moistGain * moist, 0, 1);
  const wetness = (water: number, moist: number) => water > 0.01 ? 1 : sstep(V.reedMoist, V.reedMoist + 0.23, moist);

  function visit(i: number, dt: number) {
    const cx = i % W, cz = (i / W) | 0, x = X0 + (cx + 0.5) * CELL, z = Z0 + (cz + 0.5) * CELL;
    const soil = clamp(ctx.soilAt(x, z) || 0, 0, 1), water = Math.max(0, ctx.waterAt(x, z) || 0), moist = clamp(ctx.moistureAt(x, z) || 0, 0, 1), y = baseY(i, x, z);
    let force = false;
    if (HT[i] > -900 && Math.abs(y - HT[i]) > V.disturbStep) rest[i] = V.restSeconds;   // dug, tipped or bulldozed since the last look: raw earth
    if (Math.abs(y - HT[i]) > 0.03) { HT[i] = y; force = true; }
    const resting = rest[i] > 0; if (resting) rest[i] -= dt;
    soilA[i] = soil; waterA[i] = water; moistA[i] = moist;
    let g = G[i], s = SH[i], t = TR[i], r = RE[i];
    const g0 = g, s0 = s, t0 = t, r0 = r;
    if (resting) { // whatever grew here went with the dirt, and nothing takes until the ground has settled
      if (g0 > 0 || s0 > 0 || t0 > 0 || r0 > 0) { if (g0 > 0) blockVeg[blockOf(i)]--; G[i] = SH[i] = TR[i] = RE[i] = 0; g = s = t = r = 0; saveDirty = true; force = true; }
    } else if (dt > 0 && (soil > 0 || water > 0 || g > 0 || s > 0 || t > 0 || r > 0)) {
      const f = fitness(soil, moist), dry = water < V.drown, viable = soil >= V.soilMin && dry;
      const sw = sown[i], sm = sownMix[i];
      const edge = cx < 2 || cz < 2 || cx >= W - 2 || cz >= H - 2;
      // grass and herbs: the pioneers
      if (!viable) g -= dt * V.dieback;
      else if (g > 0) { // logistic, up to a ceiling set by how good the ground is: thin dry soil only carries a sparse sward
        const top = clamp(V.sparse + V.lush * f, 0, 1);
        g = g < top ? Math.min(top, g + dt * V.grassGrow * f * (1 + sw * (sm === 0 ? 4 : 1.5)) * (g + 0.15) * (top - g) / top) : Math.max(top, g - dt * 0.02);
      }
      else {
        let p = 0;
        if (!edge) for (const [dx, dz, w] of NB) { const q = G[i + dx + dz * W]; if (q > 0.3) p += w * Math.min(1, (q - 0.3) * 2.5); }
        const rate = V.spread * p * f * Math.sqrt(f) + (blockVeg[blockOf(i)] === 0 ? V.arrival * f * f * f * f : 0);
        if (rate > 0 && Math.random() < 1 - Math.exp(-rate * dt)) g = 0.06;
      }
      // shrubs follow once there is a sward to shelter them
      if (s > 0) { if (!viable || soil < V.shrubSoil * 0.6) s -= dt * V.dieback * 0.5; else s += dt * V.shrubGrow * f * (1 + sw) * (1.1 - s); }
      else if (viable && soil >= V.shrubSoil) {
        let rate = 0;
        if (shrubOk[i] && g > V.shrubGrass && !edge) {
          let p = 0; for (let k = 0; k < 8; k++) { const q = SH[i + NB8[k]]; if (q > 0.4) p += q - 0.4; }
          rate = (V.shrubSpread * p + V.shrubArrive) * f;
        }
        if (sw > 0.2 && sm === 1 && g > 0.15 && hash(i, 120) < 0.7) rate += sw / 5;
        if (rate > 0 && Math.random() < 1 - Math.exp(-rate * dt)) s = 0.05;
      }
      // trees need a nurse: a shrub here, or shrubs or grown trees next door
      if (t > 0) { if (soil < V.soilMin || water > V.treeDrown) t -= dt * V.dieback * 0.35; else t += dt * V.treeGrow * f * (1 + sw) * (1.12 - t); }
      else if (viable && soil >= V.treeSoil) {
        let rate = 0;
        if (treeOk[i] && g > V.treeGrass && !edge) {
          let nurse = s > 0.5;
          for (let k = 0; k < 8 && !nurse; k++) nurse = SH[i + NB8[k]] > 0.6 || TR[i + NB8[k]] > 0.5;
          if (nurse) rate = V.treeEstablish * f;
        }
        if (sw > 0.2 && sm === 1 && g > 0.15 && hash(i, 121) < 0.4) rate += sw / 9;
        if (rate > 0 && Math.random() < 1 - Math.exp(-rate * dt)) t = 0.03;
      }
      // reeds and rushes on wet margins and in the shallows
      const wet = wetness(water, moist), reedOk = wet > 0.3 && water < V.reedMaxDepth && soil >= V.reedSoil;   // a lined channel (soil 0) grows nothing
      if (r > 0) { if (!reedOk) { if (wet < 0.15 || water > V.reedMaxDepth * 1.3 || soil < V.reedSoil) r -= dt * V.reedDieback; } else r += dt * V.reedGrow * wet * (1.1 - r - 0.5 * water / V.reedMaxDepth); }
      else if (reedOk) {
        let p = 0; if (!edge) for (let k = 0; k < 8; k++) { const q = RE[i + NB8[k]]; if (q > 0.3) p += q - 0.3; }
        const rate = (V.reedSpread * p + V.reedArrive) * wet * (1 - 0.7 * water / V.reedMaxDepth) + (sw > 0.2 && sm === 2 ? 2 : 0);
        if (Math.random() < 1 - Math.exp(-rate * dt)) r = 0.08;
      }
      g = clamp(g, 0, 1); s = clamp(s, 0, 1); t = clamp(t, 0, 1); r = clamp(r, 0, 1);
      if (sw > 0) sown[i] = Math.max(0, sw - dt / V.sownLast);
      if (g !== g0 || s !== s0 || t !== t0 || r !== r0) {
        if (g0 <= 0 && g > 0) blockVeg[blockOf(i)]++; else if (g0 > 0 && g <= 0) blockVeg[blockOf(i)]--;
        G[i] = g; SH[i] = s; TR[i] = t; RE[i] = r; saveDirty = true;
      }
    }
    // canopy: a grown crown reaches over the neighbouring cells
    let can = t;
    if (cx > 0 && cz > 0 && cx < W - 1 && cz < H - 1) for (let k = 0; k < 8; k++) { const q = TR[i + NB8[k]]; if (q > 0.35) { const c = (q - 0.35) / 0.65 * (k < 4 ? 0.8 : 0.5); if (c > can) can = c; } }
    CAN[i] = can;
    if (land[i] && water < 0.3) { acc.land++; acc.g += g; acc.s += s; acc.t += can; acc.cover += 1 - (1 - g) * (1 - s) * (1 - can) * (1 - r); }
    acc.r += r; if (t > 0.12) acc.trees++;
    refresh(i, force);
  }
  const NB8 = [-1, 1, -W, W, -W - 1, -W + 1, W - 1, W + 1];

  function publish() {
    const n = Math.max(1, acc.land, landCells * 0.25);   // never let a tiny growable area inflate the shares
    pub = { g: acc.g / n, s: acc.s / n, t: acc.t / n, r: acc.r / Math.max(1, landCells), cover: acc.cover / n, trees: acc.trees };
    acc.g = acc.s = acc.t = acc.r = acc.cover = acc.land = acc.trees = 0;
    ctx.stats.grass = pub.g; ctx.stats.shrub = pub.s; ctx.stats.tree = pub.t; ctx.stats.treeCount = pub.trees; ctx.stats.reed = pub.r; ctx.stats.plantCover = pub.cover;
  }

  // first pass: sample conditions, build instances for the restored state, fill in the stats
  for (let i = 0; i < N; i++) visit(i, 0);
  publish();
  for (const l of layers) l.flush();

  // ---- queries for other systems
  function sample(A: Float32Array, x: number, z: number) { // bilinear over cell centres
    const fx = (x - X0) / CELL - 0.5, fz = (z - Z0) / CELL - 0.5;
    if (fx < -0.5 || fz < -0.5 || fx > W - 0.5 || fz > H - 0.5) return 0;
    const ix = clamp(Math.floor(fx), 0, W - 2), iz = clamp(Math.floor(fz), 0, H - 2), u = clamp(fx - ix, 0, 1), v = clamp(fz - iz, 0, 1), o = ix + iz * W;
    return (A[o] * (1 - u) + A[o + 1] * u) * (1 - v) + (A[o + W] * (1 - u) + A[o + W + 1] * u) * v;
  }
  ctx.canopyAt = (x, z) => clamp(sample(CAN, x, z), 0, 1);
  ctx.coverAt = (x, z) => clamp(1 - (1 - sample(G, x, z)) * (1 - sample(SH, x, z)) * (1 - sample(CAN, x, z)) * (1 - sample(RE, x, z)), 0, 1);

  // ---- the seeder
  const seeder = buildSeeder();
  const FAN_R = 5, FAN_A = 11, fanPos = new Float32Array(FAN_R * FAN_A * 3), fanIdx: number[] = [];
  for (let a = 0; a < FAN_A - 1; a++) for (let r = 0; r < FAN_R - 1; r++) { const p = a * FAN_R + r; fanIdx.push(p, p + 1, p + FAN_R, p + 1, p + FAN_R + 1, p + FAN_R); }
  const fanGeo = new THREE.BufferGeometry(); fanGeo.setAttribute('position', new THREE.BufferAttribute(fanPos, 3)); fanGeo.setIndex(fanIdx);
  const fanMat = new THREE.MeshBasicMaterial({ color: 0x9fe870, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide, fog: false });
  const fan = new THREE.Mesh(fanGeo, fanMat); fan.frustumCulled = false; fan.renderOrder = 3; fan.visible = false; ctx.scene.add(fan);
  const edgeMat = new THREE.LineBasicMaterial({ color: 0xeaffd0, transparent: true, opacity: 0.8, depthWrite: false, fog: false });
  const edgeN = FAN_A * 2 + 1, edgePos = new Float32Array(edgeN * 3), edgeGeo = new THREE.BufferGeometry(); edgeGeo.setAttribute('position', new THREE.BufferAttribute(edgePos, 3));
  const fanEdge = new THREE.Line(edgeGeo, edgeMat); fanEdge.frustumCulled = false; fanEdge.renderOrder = 4; fan.add(fanEdge);
  const lotY = (x: number, z: number) => { return ctx.heightAt(x, z) || 0; };
  const groundY = (x: number, z: number) => inWild(x, z) ? Math.max(ctx.heightAt(x, z) || 0, (ctx.heightAt(x, z) || 0) + Math.max(0, ctx.waterAt(x, z) || 0)) : Math.max(ctx.heightAt(x, z) || 0, lotY(x, z));

  /** Why seed would or would not take at a spot, for the chosen mix. */
  function judge(x: number, z: number): { ok: boolean; why: string; soil: number; moist: number } {
    const soil = clamp(ctx.soilAt(x, z) || 0, 0, 1), water = Math.max(0, ctx.waterAt(x, z) || 0), moist = clamp(ctx.moistureAt(x, z) || 0, 0, 1);
    const wet = wetness(water, moist);
    if (mix === 2) {
      if (water >= V.reedMaxDepth) return { ok: false, why: 'deep', soil, moist };
      if (wet <= 0.3) return { ok: false, why: 'dryForReeds', soil, moist };
      if (soil < V.reedSoil) return { ok: false, why: water > 0.01 ? 'lined' : 'dead', soil, moist };
      return { ok: true, why: 'good', soil, moist };
    }
    if (water >= V.drown) return { ok: false, why: soil < V.reedSoil ? 'lined' : 'wet', soil, moist };
    if (soil <= 0.02) return { ok: false, why: 'dead', soil, moist };
    if (soil < V.soilMin) return { ok: false, why: 'poor', soil, moist };
    if (soil < V.shrubSoil || fitness(soil, moist) < 0.2) return { ok: true, why: 'thin', soil, moist };
    return { ok: true, why: 'good', soil, moist };
  }
  const MARK: Record<string, number> = { good: 0x9fe870, thin: 0xd9d860, poor: 0xe09a4a, dead: 0xc9584a, wet: 0x5aa7e0, deep: 0x5aa7e0, dryForReeds: 0xe09a4a, lined: 0xc9584a };

  let fWas = false, spin = 0, sowFx = 0, lastJudge = { ok: false, why: 'dead', soil: 0, moist: 0 }, sownAny = 0;
  function seederUpdate(dt: number, m: Machine, active: boolean, action: boolean) {
    fan.visible = active;
    if (!active) { fWas = false; return; }
    const f = !!ctx.keys.KeyF;
    if (f && !fWas) { mix = (mix + 1) % MIXES.length; saveDirty = true; ctx.toast('Seed mix: ' + MIXES[mix] + '.'); }
    fWas = f;
    const c = Math.cos(m.a), s = Math.sin(m.a);
    lastJudge = judge(m.x + c * (V.sowNear + V.sowRange) / 2, m.z + s * (V.sowNear + V.sowRange) / 2);
    // marker: a fan draped over the ground ahead
    let o = 0;
    for (let a = 0; a < FAN_A; a++) for (let r = 0; r < FAN_R; r++) {
      const ang = m.a + (a / (FAN_A - 1) * 2 - 1) * V.sowHalfAngle, d = V.sowNear + (V.sowRange - V.sowNear) * r / (FAN_R - 1), px = m.x + Math.cos(ang) * d, pz = m.z + Math.sin(ang) * d;
      fanPos[o++] = px; fanPos[o++] = groundY(px, pz) + 0.14; fanPos[o++] = pz;
    }
    fanGeo.attributes.position.needsUpdate = true;
    let e = 0; const put = (p: number) => { edgePos[e++] = fanPos[p * 3]; edgePos[e++] = fanPos[p * 3 + 1] + 0.02; edgePos[e++] = fanPos[p * 3 + 2]; };
    for (let a = 0; a < FAN_A; a++) put(a * FAN_R + FAN_R - 1);
    for (let a = FAN_A - 1; a >= 0; a--) put(a * FAN_R);
    put(FAN_R - 1);
    edgeGeo.attributes.position.needsUpdate = true;
    fanMat.color.setHex(MARK[lastJudge.why] ?? 0x9fe870); fanMat.opacity = action ? 0.42 + 0.1 * Math.sin(performance.now() / 70) : 0.26;

    if (!action) return;
    spin += dt * 22; seeder.disc.rotation.y = spin;
    // sow every cell whose centre lies in the cone
    const R = V.sowRange, cosH = Math.cos(V.sowHalfAngle + 0.08);
    const cx0 = Math.max(0, Math.floor((m.x - R - X0) / CELL)), cx1 = Math.min(W - 1, Math.floor((m.x + R - X0) / CELL)), cz0 = Math.max(0, Math.floor((m.z - R - Z0) / CELL)), cz1 = Math.min(H - 1, Math.floor((m.z + R - Z0) / CELL));
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
      const x = X0 + (cx + 0.5) * CELL - m.x, z = Z0 + (cz + 0.5) * CELL - m.z, d = Math.hypot(x, z);
      if (d < V.sowNear - 1 || d > R + 0.5 || (x * c + z * s) / (d || 1) < cosH) continue;
      const i = cx + cz * W;
      sown[i] = Math.min(1, sown[i] + dt * V.sowRate); sownMix[i] = mix;
      // seed takes at once where the ground allows it; elsewhere it just lies there and is lost
      if (sown[i] > 0.25) {
        const viable = soilA[i] >= V.soilMin && waterA[i] < V.drown;
        if (mix !== 2 && viable && G[i] < 0.1) { if (G[i] <= 0) blockVeg[blockOf(i)]++; G[i] = 0.1; saveDirty = true; sownAny++; refresh(i, false); }
        if (mix === 2 && RE[i] <= 0 && wetness(waterA[i], moistA[i]) > 0.3 && waterA[i] < V.reedMaxDepth && soilA[i] >= V.reedSoil) { RE[i] = 0.1; saveDirty = true; sownAny++; refresh(i, false); }
      }
    }
    sowFx -= dt;
    if (sowFx <= 0) {
      sowFx = 0.12;
      const d = V.sowNear + Math.random() * (V.sowRange - V.sowNear), a = m.a + (Math.random() * 2 - 1) * V.sowHalfAngle, px = m.x + Math.cos(a) * d, pz = m.z + Math.sin(a) * d;
      ctx.spawnDust(px, groundY(px, pz) + 0.2, pz, 1, 1.5);
      ctx.emit('sow', { x: px, z: pz, ok: lastJudge.ok, mix: MIXES[mix] });
    }
  }
  function seederTip(): string {
    const j = lastJudge, pct = (v: number) => Math.round(v * 100) + '%', name = MIXES[mix] + ' mix';
    const tail = ' F: change mix.';
    switch (j.why) {
      case 'dead': return 'Dead ground ahead (paving, rubble or an unhealed lot): seed will not take here.' + tail;
      case 'poor': return 'Soil too poor ahead (' + pct(j.soil) + ', needs ' + pct(V.soilMin) + '): seed would be wasted.' + tail;
      case 'wet': return 'Too wet ahead: standing water drowns the ' + name + '. Press F for the wetland mix.';
      case 'deep': return 'Water too deep ahead, even for reeds. Sow the shallows and the banks.' + tail;
      case 'dryForReeds': return 'Too dry ahead for the wetland mix (moisture ' + pct(j.moist) + '). Find the water margin.' + tail;
      case 'lined': return 'Water over a sealed bed ahead: nothing can root until the lining is broken up.' + tail;
      case 'thin': return 'Thin ground (soil ' + pct(j.soil) + ', moisture ' + pct(j.moist) + '): seed takes but grows slowly; shrubs need soil ' + pct(V.shrubSoil) + ', trees ' + pct(V.treeSoil) + '. Space: sow ' + name + '.' + tail;
      default: return 'Good ground (soil ' + pct(j.soil) + ', moisture ' + pct(j.moist) + '). Hold Space to sow the ' + name + '.' + tail;
    }
  }
  ctx.addMachine({ type: 'seeder', label: 'Seeder', model: seeder.group, speed: 10, tracked: false, spawn: { x: 12, z: 50, a: Math.PI / 2 }, update: seederUpdate, tip: seederTip });

  // ---- per-frame: advance a strip of the grid
  let cursor = 0, owed = 0;
  const rowT = new Float64Array(H); let clock = 0;
  return {
    name: 'vegetation', weight: 0.3,
    debug: { G, SH, TR, rest, V, cellAt: (x: number, z: number) => clamp(Math.floor((z - Z0) / CELL), 0, H - 1) * W + clamp(Math.floor((x - X0) / CELL), 0, W - 1) },
    parts: () => [
      { label: 'Ground covered by plants', share: V.scoreCover, value: Math.min(1, pub.cover / V.fullCover), todo: `Plants need to cover ${Math.round(V.fullCover * 100)}% of the land that counts (building lots and the open land). Sow bare patches with the seeder; poor soil needs compost or a glasshouse nearby.` },
      { label: 'Shrubs', share: V.scoreShrub, value: Math.min(1, pub.s / V.fullShrub), todo: `Shrubs on ${Math.round(V.fullShrub * 100)}% of that land. Sow the shrub mix (F on the seeder), or wait: they follow grass.` },
      { label: 'Trees', share: V.scoreTree, value: Math.min(1, pub.t / V.fullTree), todo: `Tree canopy over ${Math.round(V.fullTree * 100)}% of that land. Sow the tree mix on good soil and give it time.` },
    ],
    score() {
      return V.scoreCover * Math.min(1, pub.cover / V.fullCover) + V.scoreShrub * Math.min(1, pub.s / V.fullShrub) + V.scoreTree * Math.min(1, pub.t / V.fullTree);
    },
    update(dt: number) {
      if (!(dt > 0)) return;
      clock += dt; owed += dt * H / V.sweepSeconds;
      let rows = Math.min(H, Math.floor(owed)); owed -= rows; if (owed > H) owed = H;
      while (rows-- > 0) {
        const cdt = Math.min(clock - rowT[cursor], 6); rowT[cursor] = clock;
        for (let i = cursor * W, e = i + W; i < e; i++) visit(i, cdt);
        if (++cursor >= H) { cursor = 0; publish(); }
      }
      for (const l of layers) l.flush();
      if ((saveT += dt) > V.saveSeconds && saveDirty) { saveT = 0; saveDirty = false; save(); }
    },
  };
}
