// Deformable land for the whole of LAND: the rolling ground under the city (streets, lot pads)
// and the open land to the south with its river. A height grid, a per-cell surface (ground, paving,
// lot pad, river lining), a shallow-water simulation on the same grid, two machines that reshape it
// (earthmover, breaker), and a score for how natural the river has become.
import * as THREE from 'three';
import { TWO_PLAYER, LAND, type Ctx, type System } from './api';
import { cityRelief } from '../relief';
import type { Machine } from '../state';

// ---- tunables -------------------------------------------------------------
const K = {
  cell: 2,                 // metres per grid cell
  riverZ: 148,             // the straight channel runs along x at this z
  bedIn: -1.0, bedOut: -2.0, rim: 0.5,   // channel bed height at inlet / outlet, and its concrete rim
  inflow: 7,               // river discharge, m3 per second
  springFlow: 4, springMax: 20, springReach: 5.5, springDrill: 2.2, springGap: 5,   // bored springs: m3/s each, how many, how far ahead, seconds to drill, cap distance
  simDt: 0.05,             // water step, seconds
  simSpeed: 2,             // water seconds simulated per real second
  maxSteps: 3,             // water steps per frame at most
  friction: 0.02,          // bed friction; higher = slower, deeper river
  maxFlowSpeed: 6,         // m/s cap for stability
  evap: 0.004,             // m/s lost from films thinner than 5 cm (stops endless puddle creep)
  wet: 0.03,               // depth that counts (and draws) as water
  snow0: 9, snow1: 12,     // ground this high starts to carry snow, and this high is white
  dozeReach: 3.6, dozeRadius: 2.4, dozeRate: 45, dozeCap: 60,   // bulldozer: blade distance and width, m3/s at full speed, m3 the blade can push
  hMin: -4, hMax: 24,       // limits for reshaped ground
  edgeSlope: 0.45,         // ground may rise/fall this much per metre from the LAND edge (edge stays at 0)
  edgeBlend: 13,           // generated ground fades to 0 over this many metres at the LAND edge
  seam0: 50, seam1: 82,    // z range over which the city relief blends into the open land's start state
  padRamp: 5,              // metres of ramp from a lot's flat pad out to the surrounding relief
  paved: { x0: -64.5, x1: 64.5, z0: -51, z1: 51 },   // the road rectangle
  peelDrop: 0.08,          // peeled road sits this much lower than the asphalt beside it
  soilSeconds: 45,         // time for peeled subsoil to loosen into soil
  freedLoose: 235,         // looseness (0..255) given to a lot's ground when the lot is released
  repose: 0.85,            // steepest slope (rise over run) loose dirt holds before it slumps
  slumpRate: 0.25,         // share of the excess moved per pass, per pair of cells
  wadeDepth: 0.6, wadeSpeed: 0.35,       // terrain machines crawl at this share of top speed in water deeper than wadeDepth
  digReach: 6, digRadius: 4, digRate: 25, dumpRate: 50, levelRate: 2.2, hopper: 240, // earthmover; rates in m3/s
  breakReach: 5.6, breakRadius: 4.5, breakTime: 0.7,                                  // breaker
  moistStep: 0.07,         // moisture lost per cell away from water (reach about 28 m)
  moistBase: 0.1,
  wetlandTarget: 3500,     // m2 of shallow water outside the old channel for wetland = 1
  wetlandDepth: 0.6,       // "shallow" means below this depth
  sinuBase: 1.04, sinuTarget: 1.4,       // flow path length / straight length that scores 0 and 1
  scoreLining: 0.35, scoreMeander: 0.4, scoreWetland: 0.25,
  saveDelay: 1.5, waterSaveEvery: 10,
};
const COL = { // sRGB; converted to linear once below
  fill: '#7d7468', asphalt: '#53575a', pad: '#8a8780', gravel: '#5e5850', concrete: '#8d8b85', stained: '#4f5447', rubble: '#77726a', soil: '#7b5234', wet: '#33291f',
  murky: '#6b6540', clear: '#3aa3a0',
};

const C = K.cell, X0 = LAND.x0, Z0 = LAND.z0, X1 = LAND.x1, Z1 = LAND.z1;
const NX = Math.round((X1 - X0) / C) + 1, NZ = Math.round((Z1 - Z0) / C) + 1, N = NX * NZ;
const GROUND = 0, LINING = 1, RUBBLE = 2, STRUCT = 3, PAVED = 4, PAD = 5;      // cell types
const clamp = (v: number, a: number, b: number) => v < a ? a : v > b ? b : v;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function hash2(i: number, j: number, s: number) {
  let n = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(s, 1274126177);
  n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x: number, z: number, s: number) {
  const xi = Math.floor(x), zi = Math.floor(z), tx = x - xi, tz = z - zi, u = tx * tx * (3 - 2 * tx), v = tz * tz * (3 - 2 * tz);
  return lerp(lerp(hash2(xi, zi, s), hash2(xi + 1, zi, s), u), lerp(hash2(xi, zi + 1, s), hash2(xi + 1, zi + 1, s), u), v);
}
/** Where the river ran before it was straightened: a faint dry depression the player can follow. */
function oldCourse(x: number) {
  const t = clamp((x + 125) / 250, 0, 1);
  return K.riverZ + 40 * Math.pow(Math.sin(Math.PI * t), 0.8) * Math.sin(2 * Math.PI * (x + 125) / 165);
}

// ---- save packing: bytes -> zero-run-length -> base64 -----------------------
function pack(bytes: Uint8Array): string {
  const out: number[] = [];
  for (let i = 0; i < bytes.length;) {
    if (bytes[i] === 0) { let n = 1; while (n < 255 && i + n < bytes.length && bytes[i + n] === 0) n++; out.push(0, n); i += n; } else out.push(bytes[i++]);
  }
  let s = ''; for (let i = 0; i < out.length; i += 8192) s += String.fromCharCode.apply(null, out.slice(i, i + 8192) as any);
  return btoa(s);
}
function unpack(str: string, n: number): Uint8Array | null {
  const s = atob(str), out = new Uint8Array(n); let o = 0;
  for (let i = 0; i < s.length; i++) { const b = s.charCodeAt(i); if (b === 0) o += s.charCodeAt(++i); else { if (o >= n) return null; out[o++] = b; } }
  return o === n ? out : null;
}

// ---- model helpers (same style as machines.ts) --------------------------------
const M = (color: number | string, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.15, ...o });
const box = (w: number, hh: number, dd: number) => new THREE.BoxGeometry(w, hh, dd);
const cyl = (r: number, hh: number, seg = 20) => new THREE.CylinderGeometry(r, r, hh, seg);
function add(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m;
}
const DARK = M(0x3a4045, { roughness: 0.9, metalness: 0 }), STEEL = M(0x555b5f, { metalness: 0.5, roughness: 0.45 });
const GLASS = M(0x9fd0de, { roughness: 0.08, metalness: 0.6 }), LAMP = M(0xfff2c0, { emissive: 0xffe9a0, emissiveIntensity: 1.5 });
const DIRT = M(0x6b4a32, { roughness: 1, metalness: 0, flatShading: true });
function track(parent: THREE.Object3D, z: number, len: number) {
  const run = len - 1.1;
  add(parent, box(run, 1.1, 0.95), DARK, 0, 0.55, z);
  for (const x of [-run / 2, run / 2]) add(parent, cyl(0.55, 0.95), DARK, x, 0.55, z).rotation.x = Math.PI / 2;
  for (let i = -2; i <= 2; i++) add(parent, cyl(0.3, 1.02, 14), STEEL, i * run / 4.4, 0.42, z).rotation.x = Math.PI / 2;
  add(parent, box(run * 0.9, 0.12, 1.05), STEEL, 0, 1.13, z);
}

function buildEarthmover(paint = 0xc8552e, dark = 0x96391c) {
  const g = new THREE.Group(), body = M(paint), trim = M(dark);
  track(g, -1.55, 5.6); track(g, 1.55, 5.6);
  add(g, box(3.4, 0.5, 2.2), DARK, 0, 0.95, 0);
  add(g, box(1.5, 0.9, 2.8), body, 0.9, 1.65, 0);                                   // engine deck under the cab
  add(g, box(1.6, 1.7, 1.9), body, 0.9, 2.95, 0);                                   // cab
  add(g, box(0.06, 1.1, 1.6), GLASS, 1.72, 3.1, 0); add(g, box(1.2, 1.0, 0.06), GLASS, 0.9, 3.1, -0.96); add(g, box(1.2, 1.0, 0.06), GLASS, 0.9, 3.1, 0.96);
  add(g, box(1.8, 0.14, 2.1), trim, 0.9, 3.87, 0);
  add(g, box(0.12, 0.2, 0.3), LAMP, 1.78, 4.02, -0.7); add(g, box(0.12, 0.2, 0.3), LAMP, 1.78, 4.02, 0.7);
  add(g, cyl(0.12, 1.1, 10), STEEL, 0.25, 4.3, -0.8); add(g, cyl(0.16, 0.22, 10), DARK, 0.25, 4.9, -0.8);
  // open hopper at the back: the dirt you are carrying sits in it
  add(g, box(3.1, 0.2, 2.9), trim, -1.75, 1.3, 0);
  add(g, box(3.1, 1.3, 0.16), body, -1.75, 2.0, -1.42); add(g, box(3.1, 1.3, 0.16), body, -1.75, 2.0, 1.42);
  add(g, box(0.16, 1.3, 2.9), body, -3.25, 2.0, 0); add(g, box(0.16, 1.3, 2.9), body, -0.25, 2.0, 0);
  for (const x of [-2.7, -1.75, -0.8]) for (const z of [-1.52, 1.52]) add(g, box(0.16, 1.3, 0.08), trim, x, 2.0, z);
  const heap = add(g, new THREE.IcosahedronGeometry(1, 1), DIRT, -1.75, 1.5, 0);
  // loader arms and a wide bucket
  const arm = new THREE.Group(); arm.position.set(1.7, 1.45, 0); g.add(arm);
  for (const z of [-1.28, 1.28]) { add(arm, box(3.0, 0.3, 0.24), body, 1.5, 0, z); add(arm, cyl(0.1, 1.5, 8), STEEL, 0.9, 0.35, z).rotation.z = Math.PI / 2; }
  add(arm, cyl(0.2, 2.9, 10), STEEL, 0, 0, 0).rotation.x = Math.PI / 2;
  const bucket = new THREE.Group(); bucket.position.set(3.0, 0, 0); arm.add(bucket);
  add(bucket, box(0.16, 1.1, 3.5), trim, 0, 0.05, 0); add(bucket, box(1.2, 0.14, 3.5), trim, 0.6, -0.5, 0);
  add(bucket, box(1.2, 1.1, 0.14), trim, 0.6, 0.05, -1.75); add(bucket, box(1.2, 1.1, 0.14), trim, 0.6, 0.05, 1.75);
  const tooth = new THREE.ConeGeometry(0.11, 0.4, 6);
  for (let i = -4; i <= 4; i++) add(bucket, tooth, STEEL, 1.35, -0.5, i * 0.4).rotation.z = -Math.PI / 2;
  const scoop = add(bucket, box(0.95, 0.6, 3.2), DIRT, 0.6, -0.12, 0);
  return { group: g, arm, bucket, heap, scoop };
}

function buildBreaker() {
  const g = new THREE.Group(), body = M(0x8a9a3c), trim = M(0x66742a);
  track(g, -1.5, 5.2); track(g, 1.5, 5.2);
  add(g, box(3.0, 0.5, 2.1), DARK, 0, 0.95, 0);
  add(g, cyl(1.25, 0.3, 24), STEEL, 0, 1.3, 0);
  add(g, box(3.4, 1.3, 2.8), body, -0.8, 2.1, 0); add(g, box(3.4, 0.12, 2.9), trim, -0.8, 2.8, 0);
  add(g, box(0.9, 1.3, 2.8), trim, -2.9, 2.05, 0);
  for (let i = 0; i < 4; i++) add(g, box(0.08, 0.7, 1.1), DARK, -1.9 + i * 0.24, 2.2, 1.41);
  add(g, box(1.5, 1.7, 1.25), body, 0.7, 3.0, -0.75);
  add(g, box(0.06, 1.1, 1.05), GLASS, 1.47, 3.1, -0.75); add(g, box(1.1, 1.0, 0.06), GLASS, 0.7, 3.1, -1.39);
  add(g, box(1.7, 0.14, 1.45), trim, 0.7, 3.9, -0.75);
  add(g, box(0.12, 0.2, 0.3), LAMP, 1.5, 4.05, -0.75);
  // cranked boom with a hydraulic hammer on the end
  const boom = new THREE.Group(); boom.position.set(1.2, 2.6, 0.5); g.add(boom);
  add(boom, cyl(0.38, 0.8, 14), STEEL).rotation.x = Math.PI / 2;
  const a1 = 0.6, a2 = -1.0, l1 = 3.4, l2 = 3.0, ex = Math.cos(a1) * l1, ey = Math.sin(a1) * l1;
  add(boom, box(l1, 0.5, 0.5), body, ex / 2, ey / 2, 0).rotation.z = a1;
  add(boom, cyl(0.3, 0.7, 12), STEEL, ex, ey, 0).rotation.x = Math.PI / 2;
  add(boom, box(l2, 0.4, 0.42), body, ex + Math.cos(a2) * l2 / 2, ey + Math.sin(a2) * l2 / 2, 0).rotation.z = a2;
  add(boom, cyl(0.1, 2.2, 8), STEEL, ex * 0.55, ey * 0.55 + 0.5, 0).rotation.z = a1 + Math.PI / 2;
  const hammer = new THREE.Group(); hammer.position.set(ex + Math.cos(a2) * l2, ey + Math.sin(a2) * l2, 0); boom.add(hammer);
  add(hammer, box(0.6, 1.3, 0.6), DARK, 0, -0.3, 0); add(hammer, box(0.7, 0.2, 0.7), trim, 0, 0.3, 0);
  const chisel = add(hammer, cyl(0.1, 1.3, 8), STEEL, 0, -1.5, 0);
  add(hammer, new THREE.ConeGeometry(0.1, 0.3, 8), STEEL, 0, -2.3, 0).rotation.x = Math.PI;
  return { group: g, boom, hammer, chisel };
}

/** A ring draped on the ground (or the water) showing exactly where a tool acts. */
function buildBorer(paint = 0x3f78b8, dark = 0x2a5488) {
  const g = new THREE.Group(), body = M(paint), trim = M(dark);
  track(g, -1.5, 5.0); track(g, 1.5, 5.0);
  add(g, box(3.0, 0.5, 2.1), DARK, 0, 0.95, 0);
  add(g, box(2.6, 1.2, 2.7), body, -1.1, 2.0, 0); add(g, box(2.6, 0.12, 2.8), trim, -1.1, 2.66, 0);
  add(g, cyl(0.8, 2.2, 16), trim, -1.3, 3.3, 0);                                              // water tank
  add(g, box(1.4, 1.6, 1.3), body, 0.5, 2.9, -0.7);
  add(g, box(0.06, 1.0, 1.05), GLASS, 1.22, 3.0, -0.7); add(g, box(1.0, 0.9, 0.06), GLASS, 0.5, 3.0, -1.36);
  add(g, box(1.6, 0.14, 1.5), trim, 0.5, 3.76, -0.7); add(g, box(0.12, 0.2, 0.3), LAMP, 1.25, 3.9, -0.7);
  // drill mast out front, reaching over the ring
  add(g, box(4.4, 0.3, 0.3), STEEL, 3.2, 2.2, 0.45); add(g, box(4.4, 0.3, 0.3), STEEL, 3.2, 2.2, -0.45);
  const mast = new THREE.Group(); mast.position.set(5.5, 0, 0); g.add(mast);
  for (const z of [-0.4, 0.4]) add(mast, box(0.22, 6.2, 0.22), body, 0, 3.6, z);
  for (let y = 1.2; y < 6.6; y += 0.9) add(mast, box(0.12, 0.12, 0.8), STEEL, 0, y, 0);
  add(mast, box(0.7, 0.4, 1.1), trim, 0, 6.8, 0);
  const bit = new THREE.Group(); bit.position.y = 2.2; mast.add(bit);
  add(bit, cyl(0.12, 4.2, 10), STEEL, 0, 2.1, 0);
  const tipM = add(bit, new THREE.ConeGeometry(0.42, 1.1, 8), DARK, 0, -0.5, 0); tipM.rotation.x = Math.PI;
  for (let n = 0; n < 4; n++) add(bit, box(0.7, 0.06, 0.16), STEEL, 0, 0.3 + n * 0.5, 0).rotation.y = n * 0.8;
  return { group: g, bit };
}
function buildDozer(paint = 0x8e4a86, dark = 0x653163) {
  const g = new THREE.Group(), body = M(paint), trim = M(dark);
  track(g, -1.6, 5.4); track(g, 1.6, 5.4);
  add(g, box(3.6, 0.5, 2.3), DARK, 0, 0.95, 0);
  add(g, box(2.4, 1.3, 2.5), body, 0.9, 1.95, 0); add(g, box(2.5, 0.12, 2.6), trim, 0.9, 2.66, 0);   // engine hood
  for (let i = 0; i < 4; i++) add(g, box(0.08, 0.8, 2.0), DARK, 2.12, 1.95, 0).position.x = 2.12 + i * 0.001;
  add(g, cyl(0.12, 1.3, 8), DARK, 1.5, 3.2, 0.7);                                                  // exhaust
  add(g, box(1.7, 1.8, 2.3), body, -1.2, 2.5, 0);
  add(g, box(0.06, 1.0, 2.0), GLASS, -0.33, 2.8, 0); add(g, box(1.3, 1.0, 0.06), GLASS, -1.2, 2.8, -1.16); add(g, box(1.3, 1.0, 0.06), GLASS, -1.2, 2.8, 1.16);
  add(g, box(2.0, 0.14, 2.6), trim, -1.2, 3.47, 0); add(g, box(0.12, 0.2, 0.3), LAMP, -0.3, 3.62, 0.8); add(g, box(0.12, 0.2, 0.3), LAMP, -0.3, 3.62, -0.8);
  // blade on push arms; the whole group rides up and down
  const blade = new THREE.Group(); blade.position.y = 0.7; g.add(blade);
  for (const z of [-1.95, 1.95]) add(blade, box(3.4, 0.22, 0.22), STEEL, 2.0, 0.75, z);
  const face = add(blade, box(0.28, 1.5, 4.6), trim, 3.6, 0.8, 0); face.rotation.z = 0.12;
  add(blade, box(0.34, 0.16, 4.7), STEEL, 3.7, 0.08, 0);                                           // cutting edge
  for (const z of [-2.3, 2.3]) add(blade, box(0.7, 1.5, 0.1), trim, 3.85, 0.8, z);                 // side plates
  const heap = add(blade, new THREE.DodecahedronGeometry(1.1, 0), DIRT, 4.6, 0.5, 0); heap.visible = false;
  return { group: g, blade, heap };
}
function buildMarker(radius: number) {
  const SEG = 48, pos = new Float32Array((SEG + 1) * 6), idx: number[] = [];
  for (let s = 0; s < SEG; s++) { const a = s * 2, b = a + 2; idx.push(a, a + 1, b, a + 1, b + 1, b); }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setIndex(idx);
  const mat = new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, fog: false });
  const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.renderOrder = 3; mesh.visible = false;
  // small cross in the middle
  const dot = new THREE.Mesh(new THREE.RingGeometry(0.25, 0.5, 16), mat); dot.rotation.x = -Math.PI / 2; dot.renderOrder = 3; mesh.add(dot);
  return {
    mesh, mat,
    place(cx: number, cz: number, surf: (x: number, z: number) => number) {
      for (let s = 0; s <= SEG; s++) {
        const a = s / SEG * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        for (let q = 0; q < 2; q++) { const r = radius - q * 0.4, x = cx + ca * r, z = cz + sa * r, o = (s * 2 + q) * 3; pos[o] = x; pos[o + 1] = surf(x, z) + 0.2; pos[o + 2] = z; }
      }
      geo.attributes.position.needsUpdate = true; dot.position.set(cx, surf(cx, cz) + 0.22, cz);
    },
  };
}

export function create(ctx: Ctx): System {
  // ---- grid data ----------------------------------------------------------------
  const h = new Float64Array(N), h0 = new Float64Array(N);       // ground height now / as generated (doubles, so a pad reads exactly lot.y)
  const d = new Float32Array(N);                                  // water depth
  const fx = new Float32Array(N), fz = new Float32Array(N);       // flow (m3/s) to the +x / +z neighbour
  const sc = new Float32Array(N), tmp = new Float32Array(N);
  const moist = new Float32Array(N), hp = new Float32Array(N).fill(1), rnd = new Float32Array(N), env = new Float32Array(N);
  const type = new Uint8Array(N), type0 = new Uint8Array(N), loose = new Uint8Array(N);
  const padLot = new Int8Array(N).fill(-1), fresh = new Uint8Array(N);   // which lot a pad cell belongs to; peeled cells still loosening
  const lots = ctx.S.lots ?? [], lotFree: boolean[] = lots.map(() => false);
  let pavedTotal = 0, pavedLeft = 0;
  const srcCells: number[] = [], sinkCells: number[] = [];
  const springs: number[] = [];   // cells where the player has bored a spring
  let liningTotal = 0, liningLeft = 0, flags = 0;
  const ld = [0, 0];   // dirt in each earthmover's hopper
  const dzl = [0, 0];  // dirt in front of each bulldozer's blade
  const totals = { inflow: 0, outflow: 0, edge: 0, evap: 0 };      // m3, for checking conservation

  function generate() {
    // spoil heaps and dry hollows on the open land, placed by a fixed seed
    const heaps: number[][] = [], hollows: number[][] = [];
    for (let n = 0, tries = 0; heaps.length < 11 && tries < 400; tries++, n++) {
      const x = lerp(X0 + 30, X1 - 30, hash2(n, 1, 9)), z = lerp(84, Z1 - 30, hash2(n, 2, 9));
      if (Math.abs(z - K.riverZ) < 26 || (z < 96 && Math.abs(x) < 34) || heaps.some(q => Math.hypot(q[0] - x, q[1] - z) < 26)) continue;
      heaps.push([x, z, 2.4 + hash2(n, 3, 9) * 3.2, 7 + hash2(n, 4, 9) * 6, 6 + hash2(n, 5, 9) * 5, hash2(n, 6, 9) * 3.1]);
    }
    for (const x of [-52, 38]) hollows.push([x, oldCourse(x) + (x < 0 ? 6 : -6), 0.9, 13]);
    const P = K.paved;
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      const k = j * NX + i, x = X0 + i * C, z = Z0 + j * C, e = Math.min(x - X0, X1 - x, z - Z0, Z1 - z), dz = Math.abs(z - K.riverZ);
      rnd[k] = hash2(i, j, 5); env[k] = e * K.edgeSlope;
      const wz = smooth(K.seam0, K.seam1, z);       // 0 = city relief, 1 = open land
      let y = 0;
      if (wz > 0) {
        y = 0.35 + (vnoise(x / 38, z / 38, 1) * 0.65 + vnoise(x / 17, z / 17, 2) * 0.35 - 0.5) * 0.9 + (vnoise(x / 6, z / 6, 3) - 0.5) * 0.14;
        for (const [hx, hz, hh, rx, rz, rot] of heaps) {
          const c = Math.cos(rot), s = Math.sin(rot), ax = (x - hx) * c + (z - hz) * s, az = -(x - hx) * s + (z - hz) * c, q = ax * ax / (rx * rx) + az * az / (rz * rz);
          if (q < 6) y += hh * Math.exp(-q * 1.3) * (0.75 + 0.5 * vnoise(x / 5, z / 5, 4));
        }
        for (const [hx, hz, dep, r] of hollows) y -= dep * Math.exp(-((x - hx) ** 2 + (z - hz) ** 2) / (r * r)) * smooth(9, 16, dz);
        const slope = (oldCourse(x + 1) - oldCourse(x - 1)) / 2, off = Math.abs(z - oldCourse(x)) / Math.sqrt(1 + slope * slope);
        y -= 0.9 * Math.exp(-((off / 7) ** 2)) * smooth(9, 15, dz) * smooth(125, 118, Math.abs(x));
      }
      if (wz < 1) y = lerp(cityRelief(x, z), y, wz);
      // lots: a flat pad at lot.y over the footprint (and the ring of cells whose quads touch it), then a ramp out to the relief
      let onLot = -1;
      for (let n = 0; n < lots.length; n++) {
        const l = lots[n], half = l.size / 2 + 0.25, ox = Math.abs(x - l.x) - half, oz = Math.abs(z - l.z) - half;
        if (ox < C && oz < C) { y = l.y ?? 0; onLot = n; break; }
        const dr = Math.hypot(Math.max(ox - C, 0), Math.max(oz - C, 0));
        if (dr < K.padRamp) y = lerp(l.y ?? 0, y, smooth(0, K.padRamp, dr));
      }
      const inPaved = x >= P.x0 && x <= P.x1 && z >= P.z0 && z <= P.z1;
      if (onLot >= 0 && lots[onLot].kind !== 'parking') { type[k] = PAD; padLot[k] = onLot; } else if (inPaved) type[k] = PAVED;
      y *= smooth(0, K.edgeBlend, e);
      if (Math.abs(x) <= 125.5 && dz <= 14) {           // the straightened, concrete-lined channel
        const bed = lerp(K.bedIn, K.bedOut, (x + 125) / 250);
        y = dz <= 4 ? bed : dz <= 8 ? lerp(bed, K.rim, (dz - 4) / 4) : lerp(K.rim, y, (dz - 8) / 6);
        if (dz <= 8) {
          type[k] = Math.abs(x) >= 121 ? STRUCT : LINING;
          if (dz <= 4 && x < -122) srcCells.push(k);
          if (dz <= 6 && x > 124) sinkCells.push(k);
        }
      } else if (Math.abs(x) > 125.5 && Math.abs(x) < 129 && dz <= 10) type[k] = STRUCT;   // under the headwalls
      h[k] = clamp(y, -env[k], env[k]);
      if (type[k] === LINING) liningTotal++;
      if (type[k] === PAVED) pavedTotal++;
    }
    h0.set(h); type0.set(type); liningLeft = liningTotal; pavedLeft = pavedTotal;
  }

  // ---- water ----------------------------------------------------------------------
  let wj0 = 0, wj1 = NZ - 1;            // rows that hold water (everything outside is dry and is skipped)
  function rescanWater() { wj0 = NZ; wj1 = -1; for (let k = 0; k < N; k++) if (d[k] > 0) { const j = (k / NX) | 0; if (j < wj0) wj0 = j; if (j > wj1) wj1 = j; } for (const k of srcCells) { const j = (k / NX) | 0; if (j < wj0) wj0 = j; if (j > wj1) wj1 = j; } for (const k of springs) { const j = (k / NX) | 0; if (j < wj0) wj0 = j; if (j > wj1) wj1 = j; } }
  function simStep(dt: number) {
    const g = 9.81 * dt, cf = dt * K.friction, umax = K.maxFlowSpeed * C, ja = Math.max(1, wj0 - 1), jb = Math.min(NZ - 2, wj1 + 1);
    for (let j = ja; j <= jb; j++) {
      let k = j * NX;
      for (let i = 0; i < NX - 1; i++, k++) {
        const ha = h[k], hb = h[k + 1], Ha = ha + d[k], Hb = hb + d[k + 1], dE = (Ha > Hb ? Ha : Hb) - (ha > hb ? ha : hb);
        if (dE <= 1e-4) { fx[k] = 0; continue; }
        let f = fx[k] + g * dE * (Ha - Hb);
        f /= 1 + cf * Math.abs(f) / (dE * dE * C);
        const cap = umax * dE; fx[k] = f > cap ? cap : f < -cap ? -cap : f;
      }
    }
    for (let j = ja - 1; j <= jb; j++) {
      let k = j * NX + 1;
      for (let i = 1; i < NX - 1; i++, k++) {
        const ha = h[k], hb = h[k + NX], Ha = ha + d[k], Hb = hb + d[k + NX], dE = (Ha > Hb ? Ha : Hb) - (ha > hb ? ha : hb);
        if (dE <= 1e-4) { fz[k] = 0; continue; }
        let f = fz[k] + g * dE * (Ha - Hb);
        f /= 1 + cf * Math.abs(f) / (dE * dE * C);
        const cap = umax * dE; fz[k] = f > cap ? cap : f < -cap ? -cap : f;
      }
    }
    // never let a cell give away more water than it holds
    const vol = C * C / dt;
    for (let j = ja; j <= jb; j++) {
      let k = j * NX + 1;
      for (let i = 1; i < NX - 1; i++, k++) {
        const out = (fx[k] > 0 ? fx[k] : 0) + (fx[k - 1] < 0 ? -fx[k - 1] : 0) + (fz[k] > 0 ? fz[k] : 0) + (fz[k - NX] < 0 ? -fz[k - NX] : 0), avail = d[k] * vol;
        sc[k] = out > avail ? avail / out : 1;
      }
    }
    for (let j = ja; j <= jb; j++) { let k = j * NX; for (let i = 0; i < NX - 1; i++, k++) { const f = fx[k]; if (f > 0) { if (sc[k] < 1) fx[k] = f * sc[k]; } else if (f < 0 && sc[k + 1] < 1) fx[k] = f * sc[k + 1]; } }
    for (let j = ja - 1; j <= jb; j++) { let k = j * NX + 1; for (let i = 1; i < NX - 1; i++, k++) { const f = fz[k]; if (f > 0) { if (sc[k] < 1) fz[k] = f * sc[k]; } else if (f < 0 && sc[k + NX] < 1) fz[k] = f * sc[k + NX]; } }
    const inv = dt / (C * C), ev = K.evap * dt; let evap = 0, n0 = NZ, n1 = -1;
    for (let j = ja; j <= jb; j++) {
      let k = j * NX + 1, any = 0;
      for (let i = 1; i < NX - 1; i++, k++) {
        let v = d[k] + (fx[k - 1] - fx[k] + fz[k - NX] - fz[k]) * inv;
        if (v > 0 && v < 0.05) { const l = v < ev ? v : ev; v -= l; evap += l; }
        any += d[k] = v > 0 ? (v < 12 ? v : 12) : 0;      // also turns NaN into 0
      }
      if (any > 0) { if (j < n0) n0 = j; n1 = j; }
    }
    for (const k of srcCells) { const j = (k / NX) | 0; if (j < n0) n0 = j; if (j > n1) n1 = j; }
    for (const k of springs) { const j = (k / NX) | 0; if (j < n0) n0 = j; if (j > n1) n1 = j; }
    wj0 = n0; wj1 = n1;
    // water that reaches the outer edge of the land runs off and is gone
    let edge = 0;
    if (ja === 1) for (let i = 1; i < NX - 1; i++) edge += fz[i] < 0 ? -fz[i] : 0;
    if (jb === NZ - 2) for (let i = 1; i < NX - 1; i++) edge += fz[(NZ - 2) * NX + i] > 0 ? fz[(NZ - 2) * NX + i] : 0;
    for (let j = ja; j <= jb; j++) edge += fx[j * NX] < 0 ? -fx[j * NX] : 0, edge += fx[j * NX + NX - 2] > 0 ? fx[j * NX + NX - 2] : 0;
    totals.edge += edge * dt; totals.evap += evap * C * C;
    const add1 = K.inflow * dt / (srcCells.length * C * C);
    for (const k of srcCells) d[k] += add1;
    totals.inflow += K.inflow * dt;
    if (springs.length) { const a = K.springFlow * dt / (C * C); for (const k of springs) d[k] += a; totals.inflow += K.springFlow * dt * springs.length; }
    for (const k of sinkCells) { const v = d[k], out = Math.min(v, Math.sqrt(9.81 * v) * v * dt / C); d[k] = v - out; totals.outflow += out * C * C; }
  }

  // ---- moisture (whole grid, run twice a second) -------------------------------------
  let moistTick = 0;
  const freshStep = Math.max(1, Math.round(200 * 0.5 / K.soilSeconds));   // the pass runs every half second
  function moisturePass(rate: number) {
    const step = K.moistStep, dg = step * 1.414, wet = K.wet;
    for (let k = 0; k < N; k++) tmp[k] = d[k] > wet && (type[k] === GROUND || type[k] === RUBBLE) ? 1 : 0;
    for (let j = 1; j < NZ - 1; j++) for (let i = 1, k = j * NX + 1; i < NX - 1; i++, k++) {
      if (type[k] !== GROUND && type[k] !== RUBBLE) continue;         // concrete, asphalt and pads do not wick water
      let v = tmp[k], c: number; const y = h[k] * 0.06;
      c = tmp[k - 1] - step - Math.max(0, y - h[k - 1] * 0.06); if (c > v) v = c;
      c = tmp[k - NX] - step - Math.max(0, y - h[k - NX] * 0.06); if (c > v) v = c;
      c = tmp[k - NX - 1] - dg; if (c > v) v = c;
      c = tmp[k - NX + 1] - dg; if (c > v) v = c;
      tmp[k] = v;
    }
    for (let j = NZ - 2; j > 0; j--) for (let i = NX - 2, k = j * NX + NX - 2; i > 0; i--, k--) {
      if (type[k] !== GROUND && type[k] !== RUBBLE) continue;
      let v = tmp[k], c: number; const y = h[k] * 0.06;
      c = tmp[k + 1] - step - Math.max(0, y - h[k + 1] * 0.06); if (c > v) v = c;
      c = tmp[k + NX] - step - Math.max(0, y - h[k + NX] * 0.06); if (c > v) v = c;
      c = tmp[k + NX + 1] - dg; if (c > v) v = c;
      c = tmp[k + NX - 1] - dg; if (c > v) v = c;
      tmp[k] = v;
    }
    moistTick++;
    for (let k = 0; k < N; k++) {
      const lined = type[k] !== GROUND && type[k] !== RUBBLE, target = d[k] > wet ? 1 : lined ? 0.04 : Math.max(K.moistBase, tmp[k]);
      moist[k] += (target - moist[k]) * rate;
      if (lined) continue;
      // damp ground slowly comes back to life on its own; freshly peeled subsoil loosens whatever the weather
      if (moist[k] > 0.45 && loose[k] < 170 && (k + moistTick) % 3 === 0) loose[k]++;
      if (fresh[k]) { if (loose[k] >= 200) fresh[k] = 0; else if (rate < 1) loose[k] = Math.min(200, loose[k] + freshStep); }
    }
  }

  // ---- sampling ----------------------------------------------------------------------
  const inside = (x: number, z: number) => x >= X0 && x <= X1 && z >= Z0 && z <= Z1;
  function sample(a: Float32Array | Float64Array, x: number, z: number) {
    const gx = (x - X0) / C, gz = (z - Z0) / C, i = Math.min(NX - 2, Math.max(0, Math.floor(gx))), j = Math.min(NZ - 2, Math.max(0, Math.floor(gz)));
    const tx = clamp(gx - i, 0, 1), tz = clamp(gz - j, 0, 1), k = j * NX + i, p = a[k], q = a[k + 1], r = a[k + NX], t = a[k + NX + 1];
    if (p === q && p === r && p === t) return p;         // flat quad (a lot pad): exact, no rounding
    return (p * (1 - tx) + q * tx) * (1 - tz) + (r * (1 - tx) + t * tx) * tz;
  }
  const nearest = (x: number, z: number) => clamp(Math.round((z - Z0) / C), 0, NZ - 1) * NX + clamp(Math.round((x - X0) / C), 0, NX - 1);
  const isSoil = (k: number) => type[k] === GROUND || type[k] === RUBBLE;
  const soilOf = (k: number) => { const t = type[k]; return t !== GROUND && t !== RUBBLE ? 0 : clamp((t === RUBBLE ? 0.1 : 0.2) + loose[k] / 255 * 0.6 + moist[k] * 0.15, 0, 1); };
  const prevH = ctx.heightAt, prevW = ctx.waterAt, prevM = ctx.moistureAt, prevS = ctx.soilAt, prevSurf = ctx.surfaceAt, prevPeel = ctx.peel;
  ctx.heightAt = (x, z) => inside(x, z) ? sample(h, x, z) : prevH(x, z);
  ctx.waterAt = (x, z) => { if (!inside(x, z)) return prevW(x, z); const v = sample(d, x, z); return v > 0.015 ? v : 0; };
  ctx.moistureAt = (x, z) => inside(x, z) ? clamp(sample(moist, x, z), 0, 1) : prevM(x, z);
  ctx.soilAt = (x, z) => {
    if (!inside(x, z)) return prevS(x, z);
    const n = nearest(x, z), t = type[n];
    if (t === PAD) { const l = lots[padLot[n]]; return l && l.kind === 'building' ? clamp(l.heal, 0, 1) : 0; }   // a healing lot greens through its heal value
    if (t !== GROUND && t !== RUBBLE) return 0;
    const gx = (x - X0) / C, gz = (z - Z0) / C, i = Math.min(NX - 2, Math.floor(gx)), j = Math.min(NZ - 2, Math.floor(gz)), tx = gx - i, tz = gz - j, k = j * NX + i;
    const soil = (soilOf(k) * (1 - tx) + soilOf(k + 1) * tx) * (1 - tz) + (soilOf(k + NX) * (1 - tx) + soilOf(k + NX + 1) * tx) * tz;
    return h[n] > K.snow0 ? soil * (1 - clamp((h[n] - K.snow0) / (K.snow1 - K.snow0), 0, 1)) : soil;   // nothing grows under snow
  };
  ctx.surfaceAt = (x, z) => {
    if (!inside(x, z)) return prevSurf ? prevSurf(x, z) : 'ground';
    const t = type[nearest(x, z)];
    return t === PAVED ? 'paved' : t === PAD ? 'pad' : t === LINING || t === STRUCT ? 'lining' : 'ground';
  };
  /** Strip paving inside a disc. The cells become bare subsoil that loosens into soil over K.soilSeconds. */
  ctx.peel = (x, z, radius) => {
    if (!inside(x, z)) return prevPeel ? prevPeel(x, z, radius) : 0;
    const R = Math.max(radius, 0.1), i0 = Math.max(1, Math.ceil((x - R - X0) / C)), i1 = Math.min(NX - 2, Math.floor((x + R - X0) / C)), j0 = Math.max(1, Math.ceil((z - R - Z0) / C)), j1 = Math.min(NZ - 2, Math.floor((z + R - Z0) / C));
    let n = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * NX + i, dx = X0 + i * C - x, dz = Z0 + j * C - z;
      if (type[k] !== PAVED || dx * dx + dz * dz > R * R) continue;
      type[k] = GROUND; loose[k] = 0; fresh[k] = 1; h[k] -= K.peelDrop; pavedLeft--; n++;
      if (j < dirtyJ0) dirtyJ0 = j; if (j > dirtyJ1) dirtyJ1 = j;
    }
    if (n) { saveDirty = true; ctx.stats.paved = pavedTotal ? pavedLeft / pavedTotal : 0; }
    return n * C * C;
  };
  /** Top of whatever is there: ground, or the water over it. */
  const topAt = (x: number, z: number) => inside(x, z) ? sample(h, x, z) + Math.max(0, sample(d, x, z)) : 0;

  // ---- meshes ------------------------------------------------------------------------
  const lin = (hex: string) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
  const cFill = lin(COL.fill), cGravel = lin(COL.gravel), cConc = lin(COL.concrete), cStain = lin(COL.stained), cRubble = lin(COL.rubble), cSoil = lin(COL.soil), cWet = lin(COL.wet), cAsph = lin(COL.asphalt), cPad = lin(COL.pad);
  const index = new Uint32Array((NX - 1) * (NZ - 1) * 6);
  for (let j = 0, o = 0; j < NZ - 1; j++) for (let i = 0; i < NX - 1; i++) {
    const a = j * NX + i, b = a + 1, c = a + NX, e = c + 1;
    if ((i + j) & 1) { index[o++] = a; index[o++] = c; index[o++] = e; index[o++] = a; index[o++] = e; index[o++] = b; }
    else { index[o++] = a; index[o++] = c; index[o++] = b; index[o++] = b; index[o++] = c; index[o++] = e; }
  }
  const gPos = new Float32Array(N * 3), gCol = new Float32Array(N * 3), wPos = new Float32Array(N * 3), wCol = new Float32Array(N * 4);
  for (let k = 0; k < N; k++) { gPos[k * 3] = wPos[k * 3] = X0 + (k % NX) * C; gPos[k * 3 + 2] = wPos[k * 3 + 2] = Z0 + Math.floor(k / NX) * C; }
  const gGeo = new THREE.BufferGeometry(), gPosA = new THREE.BufferAttribute(gPos, 3), gColA = new THREE.BufferAttribute(gCol, 3);
  gPosA.setUsage(THREE.DynamicDrawUsage); gColA.setUsage(THREE.DynamicDrawUsage);
  gGeo.setAttribute('position', gPosA); gGeo.setAttribute('color', gColA); gGeo.setIndex(new THREE.BufferAttribute(index, 1));
  const ground = new THREE.Mesh(gGeo, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.96, metalness: 0 }));
  ground.receiveShadow = true; ground.frustumCulled = false; ctx.scene.add(ground);
  const wGeo = new THREE.BufferGeometry(), wPosA = new THREE.BufferAttribute(wPos, 3), wColA = new THREE.BufferAttribute(wCol, 4);
  wPosA.setUsage(THREE.DynamicDrawUsage); wColA.setUsage(THREE.DynamicDrawUsage);
  wGeo.setAttribute('position', wPosA); wGeo.setAttribute('color', wColA); wGeo.setIndex(new THREE.BufferAttribute(index, 1));
  const waterMat = new THREE.MeshStandardMaterial({ color: COL.murky, vertexColors: true, transparent: true, flatShading: true, roughness: 0.22, metalness: 0.05, depthWrite: false });
  const water = new THREE.Mesh(wGeo, waterMat); water.frustumCulled = false; water.renderOrder = 1; water.receiveShadow = true; ctx.scene.add(water);
  const murky = new THREE.Color(COL.murky), clear = new THREE.Color(COL.clear);

  function colourNode(k: number) {
    const t = type[k], r = rnd[k], m = moist[k], o = k * 3; let cr: number, cg: number, cb: number, shade = 0.9 + 0.2 * r;
    if (t === PAVED || t === PAD) {
      const b = t === PAVED ? cAsph : cPad; cr = b[0]; cg = b[1]; cb = b[2]; shade = t === PAVED ? 0.9 + 0.2 * r : 0.96 + 0.08 * r;
      if (d[k] > K.wet) shade *= 0.75;
    } else if (t === LINING || t === STRUCT) {
      const dmg = (1 - hp[k]) * 0.7, st = d[k] > K.wet ? 0.75 : m * 0.3, joint = (k % NX) % 6 === 0 ? 0.9 : 1;   // darker expansion joints every 12 m
      cr = lerp(lerp(cConc[0], cRubble[0] * 0.7, dmg), cStain[0], st); cg = lerp(lerp(cConc[1], cRubble[1] * 0.7, dmg), cStain[1], st); cb = lerp(lerp(cConc[2], cRubble[2] * 0.7, dmg), cStain[2], st);
      shade = (0.94 + 0.1 * r) * joint;
    } else {
      const L = loose[k] / 255, base = t === RUBBLE ? cRubble : cFill, i = k % NX;
      const sl = i > 0 && i < NX - 1 && k >= NX && k < N - NX ? Math.max(Math.abs(h[k + 1] - h[k - 1]), Math.abs(h[k + NX] - h[k - NX])) / (2 * C) : 0;
      const gv = clamp((sl - 0.12) * 3 + (h[k] - 1.2) * 0.25, 0, 0.8) * (1 - L), wetK = d[k] > K.wet ? 0.85 : clamp(m * 0.8, 0, 0.75);
      cr = lerp(lerp(lerp(base[0], cSoil[0], L), cGravel[0], gv), cWet[0], wetK); cg = lerp(lerp(lerp(base[1], cSoil[1], L), cGravel[1], gv), cWet[1], wetK); cb = lerp(lerp(lerp(base[2], cSoil[2], L), cGravel[2], gv), cWet[2], wetK);
      if (L < 0.2 && m < 0.3 && r > 0.8) shade = 0.74;                 // cracks in the dry crust
      else if (t === RUBBLE) shade = 0.78 + 0.4 * r;
      const sn = clamp((h[k] - K.snow0 + (r - 0.5) * 1.2) / (K.snow1 - K.snow0), 0, 1) * clamp(1.9 - sl * 1.1, 0.55, 1);   // snow on high ground, thinner on steep faces
      if (sn > 0) { cr = lerp(cr, 0.93, sn); cg = lerp(cg, 0.95, sn); cb = lerp(cb, 0.99, sn); shade = lerp(shade, 1.02, sn); }
    }
    gCol[o] = cr * shade; gCol[o + 1] = cg * shade; gCol[o + 2] = cb * shade;
  }
  function refreshRows(j0: number, j1: number, positions: boolean) {
    j0 = Math.max(0, j0); j1 = Math.min(NZ - 1, j1);
    for (let k = j0 * NX, e = (j1 + 1) * NX; k < e; k++) { if (positions) gPos[k * 3 + 1] = h[k]; colourNode(k); }
    const start = j0 * NX * 3, count = (j1 - j0 + 1) * NX * 3;
    gColA.addUpdateRange(start, count); gColA.needsUpdate = true;
    if (positions) { gPosA.addUpdateRange(start, count); gPosA.needsUpdate = true; }
  }
  let simTime = 0;
  function refreshWater(j0 = 0, j1 = NZ - 1) {
    const wet = K.wet; j0 = Math.max(0, j0); j1 = Math.min(NZ - 1, j1); if (j1 < j0) return;
    for (let j = j0, k = j0 * NX; j <= j1; j++) for (let i = 0; i < NX; i++, k++) {
      const v = d[k], o = k * 3, q = k * 4; let y: number, a: number, s = 1;
      if (v > wet) {
        y = h[k] + v + 0.012 * Math.sin(simTime * 1.6 + i * 1.3 + j * 0.9);
        a = v < 0.9 ? 0.5 + v * 0.42 : 0.88;
        const qx = fx[k] + (i > 0 ? fx[k - 1] : 0), qz = fz[k] + (j > 0 ? fz[k - NX] : 0), sp = Math.sqrt(qx * qx + qz * qz) / (4 * C * v);   // flow speed, m/s
        s = Math.max(0.6, 1 - v * 0.18) + Math.min(0.5, sp * 0.22);                                                                          // fast water reads lighter
      } else {
        let sum = 0, n = 0;
        if (i > 0 && d[k - 1] > wet) { sum += h[k - 1] + d[k - 1]; n++; }
        if (i < NX - 1 && d[k + 1] > wet) { sum += h[k + 1] + d[k + 1]; n++; }
        if (j > 0 && d[k - NX] > wet) { sum += h[k - NX] + d[k - NX]; n++; }
        if (j < NZ - 1 && d[k + NX] > wet) { sum += h[k + NX] + d[k + NX]; n++; }
        if (n) { y = Math.min(sum / n, h[k] - 0.04); a = 0.5; } else { y = h[k] - 0.4; a = 0; }
      }
      wPos[o + 1] = y; wCol[q] = wCol[q + 1] = wCol[q + 2] = s; wCol[q + 3] = a;
    }
    wPosA.addUpdateRange(j0 * NX * 3, (j1 - j0 + 1) * NX * 3); wColA.addUpdateRange(j0 * NX * 4, (j1 - j0 + 1) * NX * 4);
    wPosA.needsUpdate = true; wColA.needsUpdate = true;
  }

  // culvert headwalls: the river arrives through pipes on the west side and leaves through a barred outfall on the east
  function buildCulverts() {
    const conc = M(COL.concrete, { roughness: 0.95, metalness: 0 }), hole = new THREE.MeshBasicMaterial({ color: 0x0b0d0e }), rust = M(0x8a4b2c, { roughness: 0.9, metalness: 0.2 }), g = new THREE.Group();
    for (const side of [-1, 1]) {
      const bed = side < 0 ? K.bedIn : K.bedOut, x = side * 126.4, top = 1.7;
      add(g, box(3.6, top - bed + 1.5, 21), conc, x, (top + bed - 1.5) / 2, K.riverZ);
      add(g, box(4.0, 0.3, 21.6), conc, x, top + 0.15, K.riverZ);
      for (const z of [-9.6, 9.6]) add(g, box(7, top - bed + 1, 0.8), conc, x - side * 2.5, (top + bed - 1) / 2, K.riverZ + z).rotation.z = side * 0.12;
      if (side < 0) for (const z of [-2.7, 2.7]) {
        add(g, cyl(1.5, 1.4, 20), conc, x + 2.0, bed + 1.35, K.riverZ + z).rotation.z = Math.PI / 2;
        const m = add(g, new THREE.CircleGeometry(1.25, 20), hole, x + 2.72, bed + 1.35, K.riverZ + z); m.rotation.y = Math.PI / 2; m.castShadow = false;
      } else {
        const m = add(g, box(0.1, 2.2, 11), hole, x - 1.83, bed + 1.15, K.riverZ); m.castShadow = false;
        for (let z = -5; z <= 5; z += 1) add(g, box(0.14, 2.4, 0.14), rust, x - 1.95, bed + 1.2, K.riverZ + z);
        add(g, box(0.18, 0.18, 11.2), rust, x - 1.95, bed + 2.3, K.riverZ);
      }
      for (let z = -9; z <= 9; z += 3) add(g, cyl(0.05, 1.1, 6), STEEL, x, top + 0.85, K.riverZ + z);   // handrail
      add(g, cyl(0.05, 18, 6), STEEL, x, top + 1.4, K.riverZ).rotation.x = Math.PI / 2;
    }
    ctx.scene.add(g);
  }

  // ---- editing the land ----------------------------------------------------------------
  const bI = new Int32Array(256), bW = new Float32Array(256); let bN = 0, bBlocked = 0, bTotal = 0, bConc = 0, bPaved = 0, bPad = 0;
  let dirtyJ0 = NZ, dirtyJ1 = -1, colJ0 = NZ, colJ1 = -1, saveDirty = false, saveT = 0;
  let sI0 = NX, sI1 = -1, sJ0 = NZ, sJ1 = -1;     // box of cells that may still need to slump
  /** Collect the cells under a round brush. soil = true: diggable ground; false: intact lining. Also counts what is in the way. */
  function gather(cx: number, cz: number, R: number, soil: boolean) {
    bN = 0; bBlocked = 0; bTotal = 0; bConc = 0; bPaved = 0; bPad = 0;
    const i0 = Math.max(1, Math.ceil((cx - R - X0) / C)), i1 = Math.min(NX - 2, Math.floor((cx + R - X0) / C)), j0 = Math.max(1, Math.ceil((cz - R - Z0) / C)), j1 = Math.min(NZ - 2, Math.floor((cz + R - Z0) / C));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const dx = X0 + i * C - cx, dz = Z0 + j * C - cz, q = (dx * dx + dz * dz) / (R * R);
      if (q >= 1 || bN >= 256) continue;
      const k = j * NX + i, t = type[k], isSoil = t === GROUND || t === RUBBLE; bTotal++;
      if (!isSoil) { bBlocked++; if (t === PAVED) bPaved++; else if (t === PAD) bPad++; else bConc++; }
      if (soil ? !isSoil : t !== LINING) continue;
      bI[bN] = k; bW[bN++] = (1 - q) * (1 - q);
    }
  }
  function touched(k: number, dh: number) {
    const j = (k / NX) | 0, i = k - j * NX; if (j < dirtyJ0) dirtyJ0 = j; if (j > dirtyJ1) dirtyJ1 = j;
    if (i < sI0) sI0 = i; if (i > sI1) sI1 = i; if (j < sJ0) sJ0 = j; if (j > sJ1) sJ1 = j;
    loose[k] = Math.min(235, loose[k] + Math.abs(dh) * 400 + 1);
    if (type[k] === RUBBLE && loose[k] > 150) type[k] = GROUND;
    saveDirty = true;
  }
  /** Lower the ground under the brush by up to `vol` m3; returns the volume actually removed. High spots go first. */
  function dig(cx: number, cz: number, R: number, vol: number) {
    gather(cx, cz, R, true); if (!bN || vol <= 0) return 0;
    let lo = 1e9, sw = 0, got = 0;
    for (let n = 0; n < bN; n++) lo = Math.min(lo, h[bI[n]]);
    for (let n = 0; n < bN; n++) { bW[n] *= 0.35 + Math.min(1, (h[bI[n]] - lo) / 0.8); sw += bW[n]; }
    for (let n = 0; n < bN; n++) {
      const k = bI[n], nh = Math.max(h[k] - vol * bW[n] / (sw * C * C), Math.max(K.hMin, -env[k])), dh = h[k] - nh;
      if (dh > 0) { h[k] = nh; got += dh * C * C; touched(k, dh); }
    }
    return got;
  }
  /** Raise the ground under the brush by up to `vol` m3; returns the volume actually placed. Low spots fill first. */
  function dump(cx: number, cz: number, R: number, vol: number) {
    gather(cx, cz, R, true); if (!bN || vol <= 0) return 0;
    let hi = -1e9, sw = 0, put = 0;
    for (let n = 0; n < bN; n++) hi = Math.max(hi, h[bI[n]]);
    for (let n = 0; n < bN; n++) { bW[n] *= 0.35 + Math.min(1, (hi - h[bI[n]]) / 0.8); sw += bW[n]; }
    for (let n = 0; n < bN; n++) {
      const k = bI[n], nh = Math.min(h[k] + vol * bW[n] / (sw * C * C), Math.min(K.hMax, env[k])), dh = nh - h[k];
      if (dh > 0) { h[k] = nh; put += dh * C * C; touched(k, dh); }
    }
    return put;
  }
  /** Pull the ground under the brush toward its own average. Returns net volume removed (about 0). */
  function level(cx: number, cz: number, R: number, amount: number) {
    gather(cx, cz, R, true); if (bN < 2) return 0;
    let sw = 0, sh = 0, net = 0;
    for (let n = 0; n < bN; n++) { sw += bW[n]; sh += bW[n] * h[bI[n]]; }
    const mean = sh / sw, c = Math.min(1, amount);
    for (let n = 0; n < bN; n++) {
      const k = bI[n], nh = clamp(h[k] + (mean - h[k]) * bW[n] * c, Math.max(K.hMin, -env[k]), Math.min(K.hMax, env[k])), dh = nh - h[k];
      if (Math.abs(dh) > 1e-5) { h[k] = nh; net -= dh * C * C; touched(k, dh * 0.3); }
    }
    return net;
  }
  /** One relaxation pass: wherever worked ground is steeper than the angle of repose, some of the excess slides to the lower cell.
   *  Only diggable cells move (paving, pads and concrete hold a vertical face), and volume is conserved exactly. Returns metres of excess found. */
  function slumpPass() {
    if (sJ1 < 0) return 0;
    const i0 = Math.max(1, sI0 - 1), i1 = Math.min(NX - 2, sI1 + 1), j0 = Math.max(1, sJ0 - 1), j1 = Math.min(NZ - 2, sJ1 + 1), T = K.repose * C; let excess = 0;
    sI0 = NX; sI1 = -1; sJ0 = NZ; sJ1 = -1;
    for (let j = j0; j <= j1; j++) for (let i = i0, k = j * NX + i0; i <= i1; i++, k++) {
      if (!isSoil(k) || env[k] < 3) continue;
      for (let q = 0; q < 2; q++) {
        const nb = q ? k + NX : k + 1; if (!isSoil(nb) || env[nb] < 3) continue;
        const diff = h[k] - h[nb], ex = (diff < 0 ? -diff : diff) - T; if (ex <= 0.01) continue;
        const mv = (diff < 0 ? -ex : ex) * K.slumpRate; h[k] -= mv; h[nb] += mv; excess += ex;
        const jn = q ? j + 1 : j, im = q ? i : i + 1;
        if (i < sI0) sI0 = i; if (im > sI1) sI1 = im; if (j < sJ0) sJ0 = j; if (jn > sJ1) sJ1 = jn;
        if (j < dirtyJ0) dirtyJ0 = j; if (jn > dirtyJ1) dirtyJ1 = jn;
        if (loose[k] < 120) loose[k] += 4; if (loose[nb] < 120) loose[nb] += 4;
      }
    }
    if (excess > 0) saveDirty = true;
    return excess;
  }
  /** Building lots are fixed pads until the building is down, its salvage hauled and the lot healed; then they become ordinary ground. */
  function checkLots() {
    for (let n = 0; n < lots.length; n++) {
      const l = lots[n]; if (lotFree[n] || l.kind !== 'building') continue;
      const b = ctx.S.buildings.find(q => q.lot === l.id);
      if ((b && b.left > 0) || l.heal < 1 || ctx.S.rubble.some(r => r.lot === l.id)) continue;
      lotFree[n] = true; let any = false;
      for (let k = 0; k < N; k++) if (padLot[k] === n && type[k] === PAD) { type[k] = GROUND; loose[k] = K.freedLoose; any = true; const j = (k / NX) | 0; if (j < colJ0) colJ0 = j; if (j > colJ1) colJ1 = j; }
      if (any) { saveDirty = true; ctx.emit('lotFreed', { lot: l.id, x: l.x, z: l.z }); }
    }
  }
  /** Hammer intact lining under the brush. Returns how many cells broke through. */
  function hammer(cx: number, cz: number, R: number, dt: number) {
    gather(cx, cz, R, false); let broke = 0;
    for (let n = 0; n < bN; n++) {
      const k = bI[n], j = (k / NX) | 0;
      hp[k] -= dt / K.breakTime * (0.35 + 0.65 * bW[n]);
      if (j < colJ0) colJ0 = j; if (j > colJ1) colJ1 = j;
      if (hp[k] <= 0) {
        type[k] = RUBBLE; loose[k] = 20; liningLeft--; broke++; saveDirty = true;
        h[k] = clamp(h[k] + (rnd[k] - 0.45) * 0.24, -env[k], env[k]);
        if (j < dirtyJ0) dirtyJ0 = j; if (j > dirtyJ1) dirtyJ1 = j;
        if (broke <= 3) ctx.spawnDebris(X0 + (k % NX) * C, h[k] + 0.3, Z0 + j * C, 4, 2);
      }
    }
    return broke;
  }

  // ---- save / restore --------------------------------------------------------------------
  function writeSave() {
    const hb = new Uint8Array(N * 2), mb = new Uint8Array(N), wb = new Uint8Array(N);
    for (let k = 0; k < N; k++) {
      const q = clamp(Math.round((h[k] - h0[k]) * 200), -32767, 32767) & 0xffff; hb[k * 2] = q & 255; hb[k * 2 + 1] = q >> 8;
      mb[k] = (type[k] ^ type0[k]) | ((loose[k] >> 3) << 3);
      wb[k] = Math.min(255, Math.round(d[k] * 50));
    }
    const hs = pack(hb), ms = pack(mb); let ws = pack(wb);
    if (hs.length + ms.length + ws.length > 90000) ws = '';     // keep the save small: water can refill
    ctx.S.ext.terrain = { v: 2, h: hs, m: ms, w: ws, load: Math.round(ld[0] * 100) / 100, load2: Math.round(ld[1] * 100) / 100, flags, springs: springs.slice(), doze: Math.round(dzl[0] * 100) / 100, doze2: Math.round(dzl[1] * 100) / 100 };
    saveDirty = false; saveT = 0;
  }
  function readSave(): boolean {
    try {
      const s = ctx.S.ext.terrain; if (!s || s.v !== 2) return false;
      const hb = unpack(s.h, N * 2), mb = unpack(s.m, N), wb = s.w ? unpack(s.w, N) : new Uint8Array(N); if (!hb || !mb || !wb) return false;
      liningLeft = 0; pavedLeft = 0;
      for (let k = 0; k < N; k++) {
        let q = hb[k * 2] | (hb[k * 2 + 1] << 8); if (q > 32767) q -= 65536;
        h[k] = clamp(h0[k] + q / 200, -env[k], env[k]);
        type[k] = type0[k] ^ (mb[k] & 7); loose[k] = mb[k] & 248; d[k] = wb[k] / 50;
        if (type[k] === LINING) liningLeft++;
        if (type[k] === PAVED) pavedLeft++;
        fresh[k] = type0[k] === PAVED && type[k] === GROUND && loose[k] < 200 ? 1 : 0;
        if (type0[k] === PAD && type[k] !== PAD) lotFree[padLot[k]] = true;
      }
      ld[0] = clamp(+s.load || 0, 0, K.hopper); ld[1] = clamp(+s.load2 || 0, 0, K.hopper); flags = s.flags | 0;
      dzl[0] = clamp(+s.doze || 0, 0, K.dozeCap); dzl[1] = clamp(+s.doze2 || 0, 0, K.dozeCap);
      springs.length = 0; if (Array.isArray(s.springs)) for (const k of s.springs) if (Number.isInteger(k) && k >= 0 && k < N && springs.length < K.springMax) springs.push(k);
      return true;
    } catch { return false; }
  }

  // ---- start-up ----------------------------------------------------------------------------
  generate();
  if (!readSave()) {
    h.set(h0); type.set(type0); loose.fill(0); fresh.fill(0); lotFree.fill(false); liningLeft = liningTotal; pavedLeft = pavedTotal; ld[0] = ld[1] = 0; flags = 0; springs.length = 0; dzl[0] = dzl[1] = 0;
    for (let k = 0; k < N; k++) {   // start with the channel running rather than waiting for it to fill
      const x = X0 + (k % NX) * C, level0 = lerp(K.bedIn, K.bedOut, (x + 125) / 250) + 0.7;
      d[k] = (type[k] === LINING || type[k] === STRUCT) && Math.abs(x) <= 125.5 ? Math.max(0, level0 - h[k]) : 0;
    }
    rescanWater(); for (let n = 0; n < 300; n++) simStep(K.simDt);
    totals.inflow = totals.outflow = totals.edge = totals.evap = 0;
  }
  rescanWater(); checkLots(); ctx.stats.paved = pavedTotal ? pavedLeft / pavedTotal : 0;
  moisturePass(1); moistTick = 0;
  refreshRows(0, NZ - 1, true); refreshWater(); buildCulverts();

  // ---- flying clods: make it obvious where dirt comes from and goes to ---------------------------
  const MAXC = 70, clods = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(0.32, 0), DIRT, MAXC), cl: { ax: number; ay: number; az: number; bx: number; by: number; bz: number; t: number; s: number }[] = [], dummy = new THREE.Object3D();
  clods.castShadow = true; clods.frustumCulled = false; clods.count = 0; ctx.scene.add(clods);
  function throwClod(ax: number, ay: number, az: number, bx: number, by: number, bz: number) { if (cl.length < MAXC) cl.push({ ax, ay, az, bx, by, bz, t: 0, s: 0.6 + Math.random() * 0.8 }); }

  // ---- machines ------------------------------------------------------------------------------------
  const keys = ctx.keys, br = buildBreaker(), brMark = buildMarker(K.breakRadius);
  ctx.scene.add(brMark.mesh);
  /** Deep water is heavy going: hold one of this system's machines to a crawl while it is in it. */
  function wade(m: Machine, speed: number) { if (sample(d, m.x, m.z) > K.wadeDepth) { const lim = speed * K.wadeSpeed; m.v = clamp(m.v, -lim, lim); return true; } return false; }
  let brWading = false;
  /** One earthmover: its own model, ring, arm state and hopper (ld[i]). */
  function makeEarthmover(i: number, paint?: number, dark?: number) {
  const em = buildEarthmover(paint, dark), emMark = buildMarker(K.digRadius);
  ctx.scene.add(emMark.mesh);
  let emMode = 0, emBlocked = false, emWhy = 'concrete', emStuck = '', emArm = 0.3, emTilt = 0, fxT = 0, evT = 0;
  let emWading = false;
  function earthmoverUpdate(dt: number, m: Machine, active: boolean, action: boolean) {
    const c = Math.cos(m.a), s = Math.sin(m.a), mx = m.x + c * K.digReach, mz = m.z + s * K.digReach, R = K.digRadius, onLand = inside(mx, mz);
    emMode = !active || !onLand ? 0 : action ? 1 : keys.KeyE ? 2 : keys.KeyQ ? 3 : 0; emStuck = '';
    emWading = active && inside(m.x, m.z) && wade(m, 8);
    if (active && onLand) { gather(mx, mz, R, true); emBlocked = bTotal > 0 && (bBlocked / bTotal > 0.6 || !bN); if (bBlocked) emWhy = bPaved >= bPad && bPaved >= bConc ? 'paved' : bPad >= bConc ? 'pad' : 'concrete'; } else emBlocked = false;
    let moved = 0;
    if (emMode === 1) {
      if (ld[i] >= K.hopper - 0.01) emStuck = 'full';
      else { moved = dig(mx, mz, R, Math.min(K.digRate * dt, K.hopper - ld[i])); ld[i] += moved; if (!moved) emStuck = emBlocked ? emWhy : 'limit'; }
    } else if (emMode === 2) {
      if (ld[i] <= 0.01) emStuck = 'empty';
      else { moved = dump(mx, mz, R, Math.min(K.dumpRate * dt, ld[i])); ld[i] = Math.max(0, ld[i] - moved); if (!moved) emStuck = emBlocked ? emWhy : 'limit'; }
    } else if (emMode === 3) { ld[i] = clamp(ld[i] + level(mx, mz, R, K.levelRate * dt), 0, K.hopper); moved = bN ? 1 : 0; if (!bN) emStuck = emWhy; }
    if (moved > 0) {
      fxT -= dt; evT -= dt;
      const gy = ctx.heightAt(m.x, m.z) + 2.6, hx = m.x - c * 1.75, hz = m.z - s * 1.75;
      if (fxT <= 0) {
        fxT = 0.06;
        const a = Math.random() * 6.28, r = Math.sqrt(Math.random()) * R * 0.8, px = mx + Math.cos(a) * r, pz = mz + Math.sin(a) * r, py = ctx.heightAt(px, pz);
        if (emMode === 1) throwClod(px, py, pz, hx, gy, hz); else if (emMode === 2) throwClod(hx, gy, hz, px, py, pz);
        if (Math.random() < 0.35) ctx.spawnDust(px, py, pz, 1, 2);
      }
      if (evT <= 0) { evT = 0.3; ctx.emit(emMode === 1 ? 'dig' : emMode === 2 ? 'dumpDirt' : 'level', { x: mx, z: mz }); }
    }
    // model: arm down to work, bucket tips when dumping, heap in the hopper shows the ld[i]
    const k = Math.min(1, dt * 7), working = moved > 0;
    emArm += ((emMode === 1 || emMode === 3 ? -0.42 : emMode === 2 ? 0.15 : 0.3) + (working ? Math.sin(simTime * 9) * 0.04 : 0) - emArm) * k;
    emTilt += ((emMode === 2 ? -0.9 : emMode === 1 ? -0.1 : 0.25) - emTilt) * k;
    em.arm.rotation.z = emArm; em.bucket.rotation.z = emTilt - emArm * 0.6;
    const f = ld[i] / K.hopper;
    em.heap.visible = f > 0.004; em.heap.scale.set(1.45, 0.15 + f * 1.35, 1.3); em.heap.position.y = 1.45 + f * 0.35;
    em.scoop.visible = working && emMode !== 3;
    emMark.mesh.visible = active && onLand;
    if (active && onLand) { emMark.place(mx, mz, topAt); emMark.mat.color.setHex(emStuck && emStuck !== 'empty' && emStuck !== 'full' || (emBlocked && !emMode) ? 0xff4a3a : emMode === 1 ? 0xff9d3c : emMode === 2 ? 0x9fe07a : emMode === 3 ? 0x8fd0ff : 0xffe08a); }
  }
  function earthmoverTip() {
    const l = `Hopper ${Math.round(ld[i])} / ${K.hopper} m³.`;
    if (emStuck === 'full') return `Hopper full. Hold E to tip the dirt out at the ring. ${l}`;
    if (emStuck === 'empty') return `Nothing to tip. Hold Space to dig some dirt first. ${l}`;
    const why = emStuck === 'concrete' || emStuck === 'paved' || emStuck === 'pad' ? emStuck : emBlocked ? emWhy : '';
    if (why === 'paved') return `Paved under the ring. Peel it first with the peeler (Tab). ${l}`;
    if (why === 'pad') return `This lot is not cleared yet: take the building down, haul the salvage and let the lot heal. (The salvage yard stays.) ${l}`;
    if (why === 'concrete') return `Concrete under the ring. Break it out with the breaker first (Tab). ${l}`;
    if (emStuck === 'limit') return `Cannot go further here: too deep, too high, or too close to the edge of the land. ${l}`;
    if (emWading) return `Deep water: the tracks can only crawl. ${l}`;
    return `Space: dig at the ring. E: tip the load out. Q: level the ground. ${l}`;
  }
  return { model: em.group, update: earthmoverUpdate, tip: earthmoverTip };
  }
  const em1 = makeEarthmover(0), em2 = TWO_PLAYER ? makeEarthmover(1, 0x2f8f83, 0x1d5f57) : null;
  let brOn = false, brOver = false, brAng = 0, strikeT = 0;
  function breakerUpdate(dt: number, m: Machine, active: boolean, action: boolean) {
    const c = Math.cos(m.a), s = Math.sin(m.a), mx = m.x + c * K.breakReach, mz = m.z + s * K.breakReach, onLand = inside(mx, mz);
    brOver = false; brOn = false; brWading = active && inside(m.x, m.z) && wade(m, 7);
    if (active && onLand) {
      gather(mx, mz, K.breakRadius, false); brOver = bN > 0;
      if (action && brOver) {
        brOn = true;
        const broke = hammer(mx, mz, K.breakRadius, dt), y = ctx.heightAt(mx, mz);
        strikeT -= dt;
        if (strikeT <= 0) { strikeT = 0.2; ctx.spawnDebris(mx, y + 0.2, mz, 2, 2.5); ctx.spawnDust(mx, y, mz, 2, 3); ctx.emit('bite', { x: mx, y, z: mz }); }
        if (broke) {
          ctx.emit('liningBroken', { x: mx, z: mz, cells: broke }); ctx.spawnDust(mx, y, mz, 6, 5);
          if (!(flags & 1)) { flags |= 1; ctx.toast('The lining is cracking open. Broken ground can be dug with the earthmover.'); }
          if (liningLeft === 0 && !(flags & 4)) { flags |= 4; ctx.toast('All the concrete is out. The river is free to move.'); }
        }
      }
    }
    // aim the hammer at the ground under the ring, and rattle it while working
    const want = active && onLand ? clamp(Math.atan2(ctx.heightAt(mx, mz) - ctx.heightAt(m.x, m.z), 4.4), -0.5, 0.4) : 0.25;
    brAng += (want - brAng) * Math.min(1, dt * 5); br.boom.rotation.z = brAng;
    br.hammer.rotation.z = -brAng; br.chisel.position.y = -1.5 + (brOn ? Math.sin(simTime * 70) * 0.14 : 0);
    brMark.mesh.visible = active && onLand;
    if (active && onLand) { brMark.place(mx, mz, topAt); brMark.mat.color.setHex(brOn ? 0xff9d3c : brOver ? 0xffe08a : 0x9aa0a4); }
  }
  function breakerTip() {
    const left = Math.round(liningLeft / liningTotal * 100);
    if (liningLeft === 0) return 'All the lining is broken out. Press Tab for the earthmover and reshape the river.';
    if (brWading && !brOver) return 'Deep water: the tracks can only crawl.';
    return (brOver ? 'Hold Space to hammer the concrete under the ring.' : 'Drive to the concrete river channel and put the ring on the lining.') + ` ${left}% of the lining is left.`;
  }
  ctx.addMachine({ type: 'earthmover', label: 'Earthmover', model: em1.model, speed: 8, tracked: true, spawn: { x: -6, z: 64, a: Math.PI / 2 }, update: em1.update, tip: em1.tip });
  if (em2) ctx.addMachine({ type: 'earthmover2', label: 'Earthmover 2', model: em2.model, speed: 8, tracked: true, spawn: { x: -18, z: 64, a: Math.PI / 2 }, update: em2.update, tip: em2.tip });
  // ---- borer: drills a spring wherever the player wants water to start --------------------------
  const springLooks = new Map<number, THREE.Group>();
  const STONE = M(0x8d8a80, { roughness: 1, metalness: 0, flatShading: true }), POOL = new THREE.MeshStandardMaterial({ color: 0x4f9fd0, roughness: 0.15, metalness: 0.3, transparent: true, opacity: 0.85 });
  function syncSprings() {
    for (const [k, g] of springLooks) if (!springs.includes(k)) { ctx.scene.remove(g); springLooks.delete(k); }
    for (const k of springs) if (!springLooks.has(k)) {
      const g = new THREE.Group();
      for (let n = 0; n < 7; n++) { const a = n / 7 * 6.283, st = add(g, new THREE.DodecahedronGeometry(0.42 + (n % 3) * 0.08, 0), STONE, Math.cos(a) * 1.05, 0.12, Math.sin(a) * 1.05); st.rotation.set(n, n * 2, n * 3); }
      const dome = add(g, new THREE.SphereGeometry(0.75, 14, 8), POOL, 0, 0.1, 0); dome.scale.y = 0.45; dome.castShadow = false; g.userData.dome = dome;
      ctx.scene.add(g); springLooks.set(k, g);
    }
  }
  syncSprings();
  const springXZ = (k: number) => [X0 + (k % NX) * C, Z0 + ((k / NX) | 0) * C];
  function makeBorer(i: number, paint?: number, dark?: number) {
  const bo = buildBorer(paint, dark), boMark = buildMarker(1.6);
  ctx.scene.add(boMark.mesh);
  let boT = 0, boWhy = '', boNear = -1, boHeld = false, boSpin = 0;
  function borerUpdate(dt: number, m: Machine, active: boolean, action: boolean) {
    const c = Math.cos(m.a), s = Math.sin(m.a), mx = m.x + c * K.springReach, mz = m.z + s * K.springReach, onLand = inside(mx, mz);
    if (i === 0) for (const [k, g] of springLooks) { const [x, z] = springXZ(k); g.position.set(x, h[k], z); g.userData.dome.position.y = 0.1 + Math.max(0, d[k]) + Math.sin(simTime * 5 + k) * 0.05; }
    boMark.mesh.visible = active && onLand; boWhy = ''; boNear = -1;
    if (active) wade(m, 7);
    if (!active || !onLand) { boT = 0; boHeld = false; bo.bit.position.y = 2.2; return; }
    const k = clamp(Math.round((mz - Z0) / C), 1, NZ - 2) * NX + clamp(Math.round((mx - X0) / C), 1, NX - 2);
    for (const q of springs) { const [x, z] = springXZ(q); if (Math.hypot(x - mx, z - mz) < K.springGap) boNear = q; }
    if (boNear < 0) boWhy = type[k] === PAVED ? 'paved' : type[k] === PAD ? 'pad' : type[k] !== GROUND ? 'concrete' : springs.length >= K.springMax ? 'max' : '';
    if (!action) boHeld = false;
    const working = action && !boHeld && !boWhy;
    if (working) {
      boT += dt; boSpin += dt * 14;
      const y = ctx.heightAt(mx, mz); if (Math.random() < dt * 14) ctx.spawnDust(mx, y, mz, 1, 1.5);
      if (boT >= K.springDrill) {
        boT = 0; boHeld = true;   // one spring per press
        if (boNear >= 0) { springs.splice(springs.indexOf(boNear), 1); ctx.toast('Spring capped. The water already out will drain away.'); ctx.emit('springCapped', { x: mx, z: mz }); }
        else { springs.push(k); ctx.toast('Water! This spring will keep flowing. It runs downhill from here.'); ctx.emit('spring', { x: mx, z: mz }); ctx.spawnDust(mx, y, mz, 8, 4); }
        syncSprings(); rescanWater(); saveDirty = true;
      }
    } else if (!action) boT = 0;
    bo.bit.position.y = 2.2 - (working ? 1.9 * Math.min(1, boT / K.springDrill) : 0); bo.bit.rotation.y = boSpin;
    boMark.place(mx, mz, topAt); boMark.mat.color.setHex(boWhy ? 0xff4a3a : boNear >= 0 ? 0x8fd0ff : working ? 0xff9d3c : 0xffe08a);
  }
  function borerTip() {
    const n = `${springs.length} of ${K.springMax} springs.`;
    if (boWhy === 'paved') return `Paved under the ring. Peel it first with the peeler (Tab). ${n}`;
    if (boWhy === 'pad') return `This lot is not cleared yet. ${n}`;
    if (boWhy === 'concrete') return `Concrete under the ring: drill on open ground. ${n}`;
    if (boWhy === 'max') return `All ${K.springMax} springs are in use. Put the ring on one and hold Space to cap it.`;
    if (boNear >= 0) return `Hold Space to cap this spring. ${n}`;
    return `Hold Space to drill a spring at the ring. Water runs downhill from it, so start high. ${n}`;
  }
  ctx.addMachine({ type: 'breaker', label: 'Breaker', model: br.group, speed: 7, tracked: true, spawn: { x: 6, z: 64, a: Math.PI / 2 }, update: breakerUpdate, tip: breakerTip });
  return { model: bo.group, update: borerUpdate, tip: borerTip };
  }
  const bo1 = makeBorer(0), bo2 = TWO_PLAYER ? makeBorer(1, 0x4aa3a0, 0x2c6f6d) : null;
  // ---- bulldozer: pushes high ground into low ground, to the level its tracks are on --------------
  function makeDozer(i: number, paint?: number, dark?: number) {
  const dz = buildDozer(paint, dark), dzMark = buildMarker(K.dozeRadius);
  ctx.scene.add(dzMark.mesh);
  let dzBlade = -0.1, dzMode = 0, dzWhy = '', dzEv = 0, dzWading = false, dzY = 0.7;
  function dozerUpdate(dt: number, m: Machine, active: boolean, action: boolean) {
    const c = Math.cos(m.a), s = Math.sin(m.a), bx = m.x + c * K.dozeReach, bz = m.z + s * K.dozeReach, R = K.dozeRadius, onLand = inside(bx, bz) && inside(m.x, m.z);
    dzMode = 0; dzWhy = ''; dzWading = active && inside(m.x, m.z) && wade(m, 8);
    if (active) dzBlade = clamp(dzBlade + ((keys.KeyC ? 1 : 0) - (keys.KeyX ? 1 : 0)) * 0.5 * dt, -0.8, 0.8);
    let moved = 0;
    if (active && onLand) {
      gather(bx, bz, R, true); if (bTotal > 0 && (bBlocked / bTotal > 0.6 || !bN)) dzWhy = bPaved >= bPad && bPaved >= bConc ? 'paved' : bPad >= bConc ? 'pad' : 'concrete';
      const ref = sample(h, m.x, m.z) + dzBlade, hb = sample(h, bx, bz), fwd = clamp(m.v / 8, 0, 1), vol = K.dozeRate * fwd * dt;
      if (action && fwd > 0.05 && !dzWhy) {
        if (hb > ref + 0.04) { // cutting: a full blade spills forward, so the pile rolls along in front
          if (dzl[i] >= K.dozeCap - 0.01) dzl[i] -= dump(bx + c * R * 1.5, bz + s * R * 1.5, R, vol);
          moved = dig(bx, bz, R, Math.min(vol, K.dozeCap - dzl[i])); dzl[i] += moved; dzMode = 1;
        } else if (hb < ref - 0.04 && dzl[i] > 0.01) { moved = dump(bx, bz, R, Math.min(vol * 1.5, dzl[i])); dzl[i] -= moved; dzMode = 2; }
      } else if (!action && dzl[i] > 0.01) { moved = dump(bx, bz, R, Math.min(K.dumpRate * dt, dzl[i])); dzl[i] -= moved; dzMode = 2; if (!moved) dzl[i] = Math.max(0, dzl[i] - K.dumpRate * dt * 0.2); }
      dzl[i] = clamp(dzl[i], 0, K.dozeCap);
      if (moved > 0) { dzEv -= dt; if (dzEv <= 0) { dzEv = 0.3; ctx.emit(dzMode === 1 ? 'dig' : 'dumpDirt', { x: bx, z: bz }); if (Math.random() < 0.6) ctx.spawnDust(bx, ctx.heightAt(bx, bz), bz, 1, 2); } }
    }
    dzY += ((active && action ? dzBlade : 0.7) - dzY) * Math.min(1, dt * 7); dz.blade.position.y = dzY;
    const f = dzl[i] / K.dozeCap; dz.heap.visible = f > 0.02; dz.heap.scale.set(0.5 + f * 0.9, 0.3 + f * 0.9, 1.9);
    dzMark.mesh.visible = active && onLand;
    if (active && onLand) { dzMark.place(bx, bz, topAt); dzMark.mat.color.setHex(dzWhy ? 0xff4a3a : dzMode === 1 ? 0xff9d3c : dzMode === 2 ? 0x9fe07a : 0xffe08a); }
  }
  function dozerTip() {
    const l = `Blade ${Math.round(dzl[i])} / ${K.dozeCap} m³, set ${dzBlade >= 0 ? '+' : '−'}${Math.abs(dzBlade).toFixed(1)} m.`;
    if (dzWhy === 'paved') return `Paved under the blade. Peel it first with the peeler (Tab). ${l}`;
    if (dzWhy === 'pad') return `This lot is not cleared yet. ${l}`;
    if (dzWhy === 'concrete') return `Concrete under the blade. Break it out with the breaker first. ${l}`;
    if (dzWading) return `Deep water: the tracks can only crawl. ${l}`;
    return `Hold Space and drive forward: the blade shaves high ground and fills hollows, level with the tracks. X / C set the blade lower or higher. Let go of Space to drop the load. ${l}`;
  }
  return { model: dz.group, update: dozerUpdate, tip: dozerTip };
  }
  const dz1 = makeDozer(0), dz2 = TWO_PLAYER ? makeDozer(1, 0xd98a2b, 0x9a5c14) : null;
  ctx.addMachine({ type: 'dozer', label: 'Bulldozer', model: dz1.model, speed: 8, tracked: true, spawn: { x: 30, z: 64, a: Math.PI / 2 }, update: dz1.update, tip: dz1.tip });
  if (dz2) ctx.addMachine({ type: 'dozer2', label: 'Bulldozer 2', model: dz2.model, speed: 8, tracked: true, spawn: { x: 42, z: 64, a: Math.PI / 2 }, update: dz2.update, tip: dz2.tip });
  ctx.addMachine({ type: 'borer', label: 'Borer', model: bo1.model, speed: 7, tracked: true, spawn: { x: 18, z: 64, a: Math.PI / 2 }, update: bo1.update, tip: bo1.tip });
  if (bo2) ctx.addMachine({ type: 'borer2', label: 'Borer 2', model: bo2.model, speed: 7, tracked: true, spawn: { x: 18, z: 76, a: Math.PI / 2 }, update: bo2.update, tip: bo2.tip });

  // ---- scoring ---------------------------------------------------------------------------------------
  let sWater = 0, sWetland = 0, sMeander = 0, sSinu = 1, firstStats = true;
  function computeStats() {
    let wetN = 0, shallow = 0, sumAbs = 0, sumX = 0; const wet = K.wet;
    for (let j = Math.max(1, wj0), je = Math.min(NZ - 2, wj1); j <= je; j++) for (let i = 1, k = j * NX + 1; i < NX - 1; i++, k++) {
      const v = d[k]; if (v <= wet) continue;
      wetN++; if (v < K.wetlandDepth && type0[k] === GROUND) shallow++;   // shallow water outside the old channel footprint
      const qx = 0.5 * (fx[k - 1] + fx[k]), qz = 0.5 * (fz[k - NX] + fz[k]), q = Math.sqrt(qx * qx + qz * qz);
      if (q > 0.05) { sumAbs += q; sumX += qx; }
    }
    // flow-weighted path length over downstream progress = sinuosity of the river as it actually runs
    const through = K.inflow * (NX - 12), sinu = sumX > through * 0.05 ? Math.min(2.2, sumAbs / sumX) : 1;
    const meander = clamp((sinu - K.sinuBase) / (K.sinuTarget - K.sinuBase), 0, 1) * clamp(sumX / (through * 0.5), 0, 1);
    const wl = clamp(shallow * C * C / K.wetlandTarget, 0, 1), e = firstStats ? 1 : 0.12; firstStats = false;
    sWater = wetN * C * C; sSinu += (sinu - sSinu) * e; sMeander += (meander - sMeander) * e; sWetland += (wl - sWetland) * e;
    const lining = 1 - liningLeft / liningTotal;
    { // snow: how much ground is high enough, and one snowy spot (a different one each pass) for wildlife to find
      const line = (K.snow0 + K.snow1) / 2; let n = 0, pickK = -1;
      for (let k = 0; k < N; k++) if (h[k] >= line && (type[k] === GROUND || type[k] === RUBBLE) && d[k] <= K.wet) { n++; if (Math.random() * n < 1) pickK = k; }
      ctx.stats.snowArea = n * C * C; ctx.stats.snowLine = line;
      if (pickK >= 0) { ctx.stats.snowX = X0 + (pickK % NX) * C; ctx.stats.snowZ = Z0 + ((pickK / NX) | 0) * C; }
    }
    ctx.stats.waterArea = sWater; ctx.stats.wetland = sWetland; ctx.stats.riverNatural = clamp(0.4 * lining + 0.6 * sMeander, 0, 1);
    ctx.stats.liningLeft = liningLeft / liningTotal; ctx.stats.sinuosity = sSinu; ctx.stats.paved = pavedTotal ? pavedLeft / pavedTotal : 0;
    if (sWetland > 0.08 && !(flags & 2)) { flags |= 2; saveDirty = true; ctx.toast('Water is spreading over open ground. A wetland is starting.'); }
    if (sMeander > 0.5 && !(flags & 8)) { flags |= 8; saveDirty = true; ctx.toast('The river is finding its bends again.'); }
  }
  const scoreNow = () => clamp(K.scoreLining * (1 - liningLeft / liningTotal) + K.scoreMeander * sMeander + K.scoreWetland * sWetland, 0, 1);
  computeStats();

  // ---- per-frame --------------------------------------------------------------------------------------
  let acc = 0, slowT = 0, slowPhase = 0, rowCursor = 0, frame = 0, waterSaveT = 0, lotT = 0, pw0 = 0, pw1 = NZ - 1;
  const sys = {
    name: 'terrain', weight: 0.3, score: scoreNow,
    parts: () => [
      { label: 'River lining broken out', share: K.scoreLining, value: 1 - liningLeft / liningTotal, todo: 'Hammer the concrete channel with the breaker.' },
      { label: 'River bends', share: K.scoreMeander, value: sMeander, todo: 'Dig a winding course with the earthmover so the river runs about 40% longer than a straight line, and keep most of the flow in it.' },
      { label: 'Wetland', share: K.scoreWetland, value: sWetland, todo: `Get ${K.wetlandTarget} m² of shallow water (under about knee deep) outside the old channel: dig wide shallow basins beside the river, or drill springs with the borer.` },
    ],
    update(dt: number) {
      frame++;
      acc = Math.min(acc + dt * K.simSpeed, K.simDt * K.maxSteps);
      while (acc >= K.simDt) { simStep(K.simDt); acc -= K.simDt; simTime += K.simDt; }
      // staggered whole-grid work: moisture and stats take turns, four passes a second in total
      if ((lotT += dt) > 1) { lotT = 0; checkLots(); }
      slumpPass();
      if ((slowT += dt) > 0.25) { slowT = 0; if (slowPhase ^= 1) moisturePass(0.08); else computeStats(); }
      // ground: changed rows now, everything else a few rows per frame (moisture and wetness creep slowly)
      if (dirtyJ1 >= 0) { refreshRows(dirtyJ0 - 1, dirtyJ1 + 1, true); dirtyJ0 = NZ; dirtyJ1 = -1; }
      if (colJ1 >= 0) { refreshRows(colJ0, colJ1, false); colJ0 = NZ; colJ1 = -1; }
      refreshRows(rowCursor, Math.min(NZ - 1, rowCursor + 5), false); rowCursor = rowCursor + 6 >= NZ ? 0 : rowCursor + 6;
      if (frame & 1) { refreshWater(Math.min(wj0, pw0) - 2, Math.max(wj1, pw1) + 2); pw0 = wj0; pw1 = wj1; }
      waterMat.color.copy(murky).lerp(clear, smooth(0.05, 0.85, ctx.stats.restoration ?? 0));
      // clods
      for (let i = cl.length - 1; i >= 0; i--) { cl[i].t += dt / 0.55; if (cl[i].t >= 1) cl.splice(i, 1); }
      for (let i = 0; i < cl.length; i++) {
        const p = cl[i], t = p.t; dummy.position.set(lerp(p.ax, p.bx, t), lerp(p.ay, p.by, t) + 4 * t * (1 - t) * 3, lerp(p.az, p.bz, t));
        dummy.rotation.set(t * 5 + i, t * 3, 0); dummy.scale.setScalar(p.s); dummy.updateMatrix(); clods.setMatrixAt(i, dummy.matrix);
      }
      if (clods.count || cl.length) { clods.count = cl.length; clods.instanceMatrix.needsUpdate = true; }
      // save: soon after an edit, and now and then so pooled water survives a reload
      saveT += dt; waterSaveT += dt;
      if ((saveDirty && saveT > K.saveDelay) || waterSaveT > K.waterSaveEvery) { writeSave(); waterSaveT = 0; }
    },
    /** For the console and tests: window.game.systems[0].debug */
    debug: {
      NX, NZ, h, d, type, loose, moist, padLot, K, totals, dig, dump, level, hammer, simStep, slumpPass, checkLots, rescanWater, writeSave, computeStats,
      load: () => ld[0], setLoad: (v: number) => { ld[0] = v; },
      waterVolume: () => { let s = 0; for (let k = 0; k < N; k++) s += d[k]; return s * C * C; },
      groundVolume: () => { let s = 0; for (let k = 0; k < N; k++) s += h[k]; return s * C * C; },
      liningLeft: () => liningLeft, liningTotal: () => liningTotal,
    },
  };
  return sys;
}
