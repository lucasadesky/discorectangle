// Build: spend the salvage stockpiled at the yard (ctx.S.stock) on habitat structures and machine upgrades.
// A small crane carrier, the Builder, places structures a few metres ahead of itself. Every structure has a real
// effect, delivered by wrapping ctx.soilAt / ctx.moistureAt / ctx.canopyAt with a capped local bonus, so the
// vegetation and wildlife systems respond without knowing this file exists.
// Keys: B opens / closes the menu, digits choose, U swaps between structures and upgrades, Esc closes or puts the
// chosen structure away, Space (or click) places. Everything is saved in ctx.S.ext.build.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LAND, inLand, type Ctx, type System } from './api';
import { T } from '../tuning';
import { KINDS } from '../salvage';
import { rng } from '../state';

// ---------------------------------------------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------------------------------------------
export const B = {
  ahead: 6.5,          // metres in front of the Builder where a structure is placed
  maxSlope: 0.3,       // steepest ground (rise over run) most structures accept
  gap: 0.4,            // free space kept between two structures, metres
  machineGap: 2.2,     // free space kept around the other machines
  bankReach: 8,        // "needs a bank": dry ground this close to water
  dryMax: 0.05,        // water deeper than this is not dry ground
  wetMin: 0.08,        // water at least this deep counts as "in the water"
  soilCap: 0.4,        // most that structures together can add to ctx.soilAt at one spot
  moistCap: 0.5,       // most that structures together can add to ctx.moistureAt at one spot
  soilFloor: 0.02,     // ground with less soil than this (roads, lining, standing buildings) gets no bonus
  cell: 3,             // metres per cell of the bonus grids
  fieldEvery: 4,       // seconds between rebuilds of the bonus grids (slow effects ripen in between)
  assemble: 1.1,       // seconds a structure takes to go up
  scoreTypes: 6,       // distinct types for full marks on variety ...
  scoreTotal: 12,      // ... and structures placed for full marks on quantity
  scoreTypeShare: 0.6, // share of the score that comes from variety
};

type Cost = [number, number, number, number]; // concrete, steel, glass, timber
type Site = 'dry' | 'water' | 'bank';
interface Model { solid: THREE.BufferGeometry; clear?: THREE.BufferGeometry }
interface StructDef {
  id: string; name: string; stat: string; cost: Cost; effect: string; site: Site;
  radius: number;                        // footprint, metres
  block: number;                         // machines are kept this far from the centre (0 = can be driven over)
  slope?: number;                        // overrides B.maxSlope
  plinth?: boolean;                      // seated on the highest ground under it, with a footing that runs down
  soil?: { r: number; add: number };     // ctx.soilAt bonus, full within r/2 and fading to nothing at r
  moist?: { r: number; add: number };    // ctx.moistureAt bonus, same shape
  perch?: { r: number; canopy: number }; // ctx.canopyAt is at least this within r, so birds use it as a perch
  ripen?: number;                        // seconds for a slow effect to reach full strength (starts at 20%)
  build(): Model;
}
interface UpgradeDef { id: string; name: string; unit: string; levels: { cost: Cost; add: number }[]; get(): number; set(v: number): void; text(v: number): string }
interface Placed { t: string; x: number; z: number; a: number; age: number }
interface Save { v: number; placed: Placed[]; up: Record<string, number>; n: number; spent: number[] }
interface Live { rec: Placed; def: StructDef; group: THREE.Group; anim: number; y: number }

// ---------------------------------------------------------------------------------------------------------------
// Low-poly modelling helpers: every part is baked into one vertex-coloured geometry per structure (plus one for
// glass and water), so a placed structure costs one or two draw calls.
// ---------------------------------------------------------------------------------------------------------------
const _c = new THREE.Color(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
const xf = (px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) =>
  new THREE.Matrix4().compose(new THREE.Vector3(px, py, pz), _q.setFromEuler(_e.set(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));
function part(out: THREE.BufferGeometry[], geo: THREE.BufferGeometry, color: string, m: THREE.Matrix4) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  g.deleteAttribute('uv'); g.applyMatrix4(m);
  const n = g.attributes.position.count, col = new Float32Array(n * 3); _c.set(color);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); out.push(g);
}
const BOX = new THREE.BoxGeometry(1, 1, 1), CYL = new THREE.CylinderGeometry(1, 1, 1, 8), CYL5 = new THREE.CylinderGeometry(1, 1, 1, 5), DISC = new THREE.CylinderGeometry(1, 1, 1, 14);
const CONE = new THREE.ConeGeometry(1, 1, 6), DODECA = new THREE.DodecahedronGeometry(1, 0), OCTA = new THREE.OctahedronGeometry(1, 0), PRISM = new THREE.CylinderGeometry(1, 1, 1, 3);
const merge = (parts: THREE.BufferGeometry[]) => { const g = mergeGeometries(parts, false)!; g.computeVertexNormals(); g.computeBoundingSphere(); return g; };
/** A little kit for one model: s = solid parts, c = clear (glass, water) parts. */
function kit(seed: number) {
  const s: THREE.BufferGeometry[] = [], c: THREE.BufferGeometry[] = [], r = rng(seed);
  return {
    r, pick: (a: string[]) => a[(r() * a.length) | 0],
    box: (col: string, x: number, y: number, z: number, w: number, h: number, d: number, rx = 0, ry = 0, rz = 0) => part(s, BOX, col, xf(x, y, z, rx, ry, rz, w, h, d)),
    rod: (col: string, x: number, y: number, z: number, rad: number, len: number, rx = 0, ry = 0, rz = 0, geo: THREE.BufferGeometry = CYL) => part(s, geo, col, xf(x, y, z, rx, ry, rz, rad, len, rad)),
    lump: (col: string, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0, rx = 0) => part(s, DODECA, col, xf(x, y, z, rx, ry, rx * 0.7, sx, sy, sz)),
    cone: (col: string, x: number, y: number, z: number, rad: number, h: number) => part(s, CONE, col, xf(x, y + h / 2, z, 0, 0, 0, rad, h, rad)),
    any: (geo: THREE.BufferGeometry, col: string, m: THREE.Matrix4) => part(s, geo, col, m),
    glass: (geo: THREE.BufferGeometry, col: string, m: THREE.Matrix4) => part(c, geo, col, m),
    done: (): Model => ({ solid: merge(s), clear: c.length ? merge(c) : undefined }),
  };
}
const WOOD = ['#c79a55', '#a97d42', '#d6b06e'], OLDWOOD = ['#8a6a42', '#75583a', '#9a7a50'], CONC = ['#a3a19a', '#8b8983', '#b6b3aa'], RUST = '#a8482a', RUST2 = '#873a24';
const GALV = '#7d858a', PANE = '#bdeee3', PANE2 = '#8fdccb', SOIL = '#4a3a2a', MULCH = '#5d4630', LEAF = '#7fb850', LEAF2 = '#5f9a44', WATER = '#5aa7b8', DARK = '#2c2f2c';
const H = Math.PI / 2;

function logPile(): Model {
  const k = kit(11), rows = [4, 3, 2];
  rows.forEach((n, row) => { for (let i = 0; i < n; i++) {
    const rad = 0.19 + k.r() * 0.05, len = 2.3 + k.r() * 0.5, z = (i - (n - 1) / 2) * 0.46 + (k.r() - .5) * 0.04, y = 0.2 + row * 0.36, x = (k.r() - .5) * 0.25, col = k.pick(OLDWOOD);
    k.rod(col, x, y, z, rad, len, 0, (k.r() - .5) * 0.06, H);
    for (const e of [-1, 1]) k.rod('#d9bd86', x + e * (len / 2 + 0.005), y, z, rad * 0.82, 0.02, 0, 0, H);        // pale cut ends
    if (k.r() < 0.5) k.rod(col, x + (k.r() - .5) * 1.2, y + rad * 0.9, z, 0.05, 0.3, 0.5 * (k.r() - .5), 0, 0.3, CYL5); // branch stub
  } });
  for (const x of [-0.75, 0.75]) for (const z of [-1.02, 1.02]) k.rod(WOOD[1], x, 0.55, z, 0.07, 1.2, 0, 0, z > 0 ? 0.09 : -0.09, CYL5); // stakes
  k.rod(OLDWOOD[1], 0.1, 1.2, 0.05, 0.07, 2.4, H * 0.92, 0, 1.1, CYL5); k.rod(OLDWOOD[2], -0.3, 1.26, -0.1, 0.05, 1.9, H * 1.05, 0, 2.2, CYL5); // brash on top
  for (let i = 0; i < 9; i++) { const a = k.r() * 6.28, d = 1.1 + k.r() * 0.5; k.lump(k.pick([MULCH, '#6d5a36', LEAF2]), Math.cos(a) * d, 0.04, Math.sin(a) * d * 0.9, 0.22 + k.r() * 0.15, 0.05, 0.18 + k.r() * 0.1, k.r() * 6); }
  for (let i = 0; i < 4; i++) k.cone(LEAF, (k.r() - .5) * 2.6, 0, (i % 2 ? 1 : -1) * (1.15 + k.r() * 0.2), 0.09, 0.42);
  return k.done();
}

function stoneRefuge(): Model {
  const k = kit(23);
  for (let i = 0; i < 18; i++) { // the mound: big blocks low and wide, smaller ones on top
    const a = i * 2.4, lvl = i / 18, d = (1 - lvl) * 1.25 + k.r() * 0.15, sz = 0.5 - lvl * 0.2 + k.r() * 0.18;
    k.lump(k.pick(CONC), Math.cos(a) * d, 0.18 + lvl * 0.95, Math.sin(a) * d, sz, sz * 0.62, sz * 0.9, k.r() * 6, k.r() * 0.6);
  }
  k.box(CONC[1], 0.95, 0.42, 0.2, 1.3, 0.14, 0.8, 0, 0.3, 0.55); k.box(CONC[2], -0.7, 0.5, -0.6, 1.1, 0.12, 0.7, 0.3, 1.2, -0.5);   // leaning slabs
  k.box(CONC[0], 0.1, 1.2, 0, 1.0, 0.13, 0.75, 0.08, 0.6, 0.05);                                                                 // basking slab on top
  k.box(DARK, 1.28, 0.2, -0.55, 0.12, 0.26, 0.4, 0, -0.4, 0); k.box(DARK, -0.4, 0.2, 1.3, 0.4, 0.24, 0.12, 0, 0.2, 0);          // ways in
  k.rod('#b0623a', 1.2, 0.17, 0.85, 0.15, 0.7, 0, 0.9, H); k.rod(DARK, 1.42, 0.17, 1.13, 0.11, 0.04, 0, 0.9, H);                // clay pipe
  for (let i = 0; i < 3; i++) k.rod(RUST2, (k.r() - .5) * 1.2, 0.9, (k.r() - .5) * 1.2, 0.025, 1.3, k.r() - .5, 0, k.r() - .5, CYL5); // rebar
  for (let i = 0; i < 6; i++) { const a = k.r() * 6.28; k.lump(k.pick(CONC), Math.cos(a) * 1.7, 0.08, Math.sin(a) * 1.7, 0.2, 0.1, 0.16, k.r() * 6); }
  for (let i = 0; i < 4; i++) { const a = k.r() * 6.28; k.cone(LEAF2, Math.cos(a) * 1.5, 0, Math.sin(a) * 1.5, 0.1, 0.35); }
  return k.done();
}

function clocheRow(): Model {
  const k = kit(31), L = 3.4, Wd = 1.3;
  k.box(SOIL, 0, 0.13, 0, L - 0.1, 0.2, Wd - 0.1);
  for (const z of [-1, 1]) k.box(WOOD[1], 0, 0.14, z * Wd / 2, L, 0.28, 0.07); for (const x of [-1, 1]) k.box(WOOD[0], x * L / 2, 0.14, 0, 0.07, 0.28, Wd + 0.07);
  for (const x of [-1, 1]) for (const z of [-1, 1]) k.box(WOOD[2], x * L / 2, 0.2, z * Wd / 2, 0.11, 0.42, 0.11);
  for (let i = 0; i < 4; i++) {
    const x = (i - 1.5) * 0.8;
    // a tent of two panes on a timber ridge, with glass ends
    for (const s of [-1, 1]) k.glass(BOX, i % 2 ? PANE : PANE2, xf(x, 0.5, s * 0.21, s * 0.62, 0, 0, 0.66, 0.02, 0.66));
    for (const e of [-1, 1]) k.glass(PRISM, PANE, xf(x + e * 0.33, 0.445, 0, 0, 0, H, 0.27, 0.015, 0.55).multiply(xf(0, 0, 0, 0, H, 0)));
    k.box(WOOD[2], x, 0.71, 0, 0.72, 0.04, 0.05);
    for (const z of [-0.25, 0, 0.25]) k.cone(k.pick([LEAF, LEAF2]), x + (k.r() - .5) * 0.3, 0.23, z, 0.07, 0.16 + k.r() * 0.14);
  }
  k.box(WOOD[1], L / 2 + 0.35, 0.09, 0.2, 0.5, 0.18, 0.36, 0, 0.3, 0); for (let i = 0; i < 3; i++) k.cone(LEAF, L / 2 + 0.25 + i * 0.1, 0.18, 0.15 + i * 0.05, 0.05, 0.14); // seed tray
  k.rod('#b0623a', -L / 2 - 0.3, 0.13, -0.3, 0.13, 0.26); k.rod('#b0623a', -L / 2 - 0.34, 0.1, 0.05, 0.1, 0.2);                                                              // pots
  return k.done();
}

function nestPole(): Model {
  const k = kit(41), top = 4.45;
  k.rod(OLDWOOD[0], 0, top / 2, 0, 0.13, top); k.rod(CONC[1], 0, 0.1, 0, 0.42, 0.24, 0, 0, 0, DISC);
  for (const y of [0.5, 2.2, 4.1]) k.rod(GALV, 0, y, 0, 0.15, 0.07);                                        // steel bands
  for (let i = 0; i < 3; i++) { const a = i * 2.094 + 0.4; k.rod(GALV, Math.cos(a) * 0.48, 0.72, Math.sin(a) * 0.48, 0.035, 1.65, 0, -a, 0.6, CYL5); k.box(GALV, Math.cos(a) * 0.95, 0.05, Math.sin(a) * 0.95, 0.24, 0.06, 0.24, 0, -a, 0); }
  k.box(WOOD[0], 0, 3.55, 0, 0.07, 0.07, 1.9); for (const z of [-0.95, 0.95]) k.rod(WOOD[1], 0, 3.55, z, 0.045, 0.02, H, 0, 0);  // perch bar
  for (const z of [-1, 1]) k.rod(GALV, 0, 3.3, z * 0.3, 0.025, 0.72, z * 0.85, 0, 0, CYL5);
  for (let i = 0; i < 4; i++) { const a = i * H + 0.3; k.rod(GALV, Math.cos(a) * 0.3, top - 0.28, Math.sin(a) * 0.3, 0.025, 0.8, 0, -a, -0.85, CYL5); } // platform struts
  k.rod(WOOD[1], 0, top, 0, 0.78, 0.07, 0, 0, 0, CYL); for (let i = 0; i < 4; i++) k.box(WOOD[2], 0, top + 0.045, (i - 1.5) * 0.36, 1.3 - Math.abs(i - 1.5) * 0.3, 0.03, 0.3);
  for (let i = 0; i < 16; i++) { const a = i / 16 * 6.283, rr = 0.5 + k.r() * 0.08; k.rod(k.pick(OLDWOOD), Math.cos(a) * rr, top + 0.14 + (i % 3) * 0.05, Math.sin(a) * rr, 0.03, 0.55 + k.r() * 0.25, H + (k.r() - .5) * 0.3, 0, a + (k.r() - .5) * 0.5, CYL5); } // the nest
  k.rod(MULCH, 0, top + 0.1, 0, 0.42, 0.08, 0, 0, 0, CYL);
  return k.done();
}

function compostBay(): Model {
  const k = kit(53), bw = 1.55, d = 1.5, hgt = 1.15;
  k.box(CONC[1], 0, 0.02, 0, d + 0.5, 0.16, bw * 2 + 0.5);
  for (let i = -2; i <= 2; i++) k.lump(k.pick(CONC), (k.r() - .5) * 0.2 + d / 2 + 0.3, 0.07, i * 0.7, 0.2, 0.09, 0.18, k.r() * 6);
  for (const z of [-bw, 0, bw]) { // three walls running front to back, slatted
    for (const x of [-d / 2, d / 2]) k.box(WOOD[1], x, hgt / 2 + 0.08, z, 0.1, hgt + 0.1, 0.1);
    for (let j = 0; j < 5; j++) k.box(k.pick(WOOD), 0, 0.22 + j * 0.22, z + 0.02, d - 0.04, 0.15, 0.035);
  }
  for (const s of [-1, 1]) { // back slats and a low front board per bay
    for (let j = 0; j < 5; j++) k.box(k.pick(WOOD), -d / 2 + 0.02, 0.22 + j * 0.22, s * bw / 2, 0.035, 0.15, bw - 0.08);
    k.box(WOOD[0], d / 2 - 0.02, 0.22, s * bw / 2, 0.035, 0.15, bw - 0.08); if (s < 0) k.box(WOOD[2], d / 2 - 0.02, 0.44, s * bw / 2, 0.035, 0.15, bw - 0.08);
  }
  // one bay ripe and dark, one fresh and green
  k.lump(SOIL, 0, 0.34, -bw / 2, 0.66, 0.36, 0.66, 0.4); k.lump(MULCH, 0.1, 0.56, -bw / 2 + 0.05, 0.42, 0.2, 0.42, 1.3);
  k.lump('#6d6a3a', 0, 0.42, bw / 2, 0.66, 0.46, 0.66, 0.9); k.lump(LEAF2, -0.1, 0.74, bw / 2 + 0.1, 0.4, 0.2, 0.36, 2.1); k.lump('#b89a4a', 0.2, 0.7, bw / 2 - 0.2, 0.25, 0.14, 0.3, 0.2);
  k.box(WOOD[2], -d / 2 - 0.12, 0.62, -bw / 2, 0.04, 1.2, bw - 0.1, 0, 0, 0.16);                                                  // lid leaning on the back
  k.rod(OLDWOOD[0], d / 2 + 0.2, 0.7, bw + 0.25, 0.025, 1.45, 0, 0, -0.2, CYL5); for (let i = -1; i <= 1; i++) k.rod(GALV, d / 2 + 0.33, 0.08, bw + 0.25 + i * 0.07, 0.012, 0.3, 0, 0, -0.2, CYL5); // fork
  return k.done();
}

function dewPond(): Model {
  const k = kit(67), R = 2.25, n = 14;
  k.rod(CONC[1], 0, 0.04, 0, R + 0.25, 0.1, 0, 0, 0, DISC);
  for (let i = 0; i < n; i++) { const a = i / n * 6.283; k.box(k.pick(CONC), Math.cos(a) * R, 0.2, Math.sin(a) * R, 0.5 + k.r() * 0.1, 0.3 + k.r() * 0.12, 0.98, 0, -a, (k.r() - .5) * 0.1); }
  k.rod('#6c6f6a', 0, 0.1, 0, R - 0.2, 0.08, 0, 0, 0, DISC);                                                 // liner
  for (let i = 0; i < 22; i++) { const a = k.r() * 6.283, d = Math.sqrt(k.r()) * (R - 0.5); k.any(OCTA, k.pick([PANE, PANE2, '#6fc4bd']), xf(Math.cos(a) * d, 0.155, Math.sin(a) * d, 0, k.r() * 6, 0, 0.16 + k.r() * 0.12, 0.02, 0.1 + k.r() * 0.08)); } // cullet glints under the water
  k.glass(DISC, WATER, xf(0, 0.27, 0, 0, 0, 0, R - 0.26, 0.02, R - 0.26));
  for (let i = 0; i < 5; i++) { const a = 0.6 + i * 1.3; k.lump(k.pick(CONC), Math.cos(a) * (R - 0.75), 0.24, Math.sin(a) * (R - 0.75), 0.24, 0.14, 0.2, k.r() * 6); } // stepping stones for small things
  k.box(OLDWOOD[0], R - 0.05, 0.24, 0.3, 1.5, 0.05, 0.3, 0, 0.2, 0.17);                                      // ramp so nothing drowns
  for (let i = 0; i < 7; i++) { const a = 2.2 + i * 0.22; k.cone(i % 2 ? LEAF : LEAF2, Math.cos(a) * (R + 0.38), 0, Math.sin(a) * (R + 0.38), 0.07, 0.5 + k.r() * 0.35); } // rushes
  for (let i = 0; i < 5; i++) { const a = k.r() * 6.283; k.lump(k.pick(CONC), Math.cos(a) * (R + 0.5), 0.06, Math.sin(a) * (R + 0.5), 0.16, 0.08, 0.13, k.r() * 6); }
  return k.done();
}

function gabionBank(): Model {
  const k = kit(79);
  const basket = (x: number, y: number, z: number, w: number, h: number, d: number) => {
    k.box(CONC[1], x, y + h / 2, z, w - 0.06, h - 0.06, d - 0.06);
    for (let i = 0; i < 7; i++) { const fx = (k.r() - .5) * (w - 0.3), fz = (k.r() < 0.5 ? -1 : 1) * (d / 2 - 0.04); k.lump(k.pick(CONC), x + fx, y + 0.15 + k.r() * (h - 0.3), z + fz, 0.14, 0.11, 0.06, k.r() * 6); }
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.box(RUST, x + sx * w / 2, y + h / 2, z + sz * d / 2, 0.035, h, 0.035);  // cage corners
    for (const sy of [0, 1]) for (const sz of [-1, 1]) k.box(RUST, x, y + sy * h, z + sz * d / 2, w, 0.035, 0.035);
    for (const sy of [0, 1]) for (const sx of [-1, 1]) k.box(RUST, x + sx * w / 2, y + sy * h, z, 0.035, 0.035, d);
    for (let i = 1; i < 4; i++) for (const sz of [-1, 1]) k.box(RUST2, x - w / 2 + i * w / 4, y + h / 2, z + sz * d / 2, 0.018, h, 0.018);     // mesh
    for (const sz of [-1, 1]) k.box(RUST2, x, y + h / 2, z + sz * d / 2, w, 0.018, 0.018);
  };
  // the long side lies across the heading, like a short wall facing the water
  for (const z of [-1.1, 0, 1.1]) basket(0, -0.12, z, 1.0, 0.72, 1.08);
  basket(-0.25, 0.58, -0.55, 0.8, 0.6, 1.05); basket(-0.25, 0.58, 0.55, 0.8, 0.6, 1.05);
  for (let i = 0; i < 7; i++) k.rod(OLDWOOD[i % 3], 0.34, 0.66 + (i % 2) * 0.06, -1.5 + i * 0.5, 0.045, 0.9, H, (k.r() - .5) * 0.4, 0, CYL5);  // brushwood bundle on the step
  for (let i = 0; i < 8; i++) k.cone(i % 2 ? LEAF : LEAF2, -0.3 + (k.r() - .5) * 0.5, 1.16, -1.0 + i * 0.28, 0.07, 0.3 + k.r() * 0.3);       // plugs planted in the top
  for (let i = 0; i < 6; i++) k.lump(k.pick(CONC), 0.75 + k.r() * 0.3, 0.07, -1.5 + i * 0.6, 0.22, 0.12, 0.2, k.r() * 6);                   // toe stones
  return k.done();
}

function roostTower(): Model {
  const k = kit(83), legH = 3.7, top = 5.2;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    k.box(OLDWOOD[0], sx * 0.5, legH / 2, sz * 0.5, 0.13, legH + 0.1, 0.13, sz * 0.07, 0, -sx * 0.07);
    k.box(CONC[1], sx * 0.63, 0.06, sz * 0.63, 0.36, 0.16, 0.36);
  }
  for (const y of [1.0, 2.5]) { for (const sz of [-1, 1]) k.box(WOOD[1], 0, y, sz * (0.56 - y * 0.035), 1.05 - y * 0.07, 0.09, 0.05); for (const sx of [-1, 1]) k.box(WOOD[1], sx * (0.56 - y * 0.035), y, 0, 0.05, 0.09, 1.05 - y * 0.07); }
  for (const sz of [-1, 1]) k.box(GALV, 0, 1.75, sz * 0.5, 0.035, 1.9, 0.035, 0, 0, 0.55 * sz);                                  // steel cross ties
  for (const sx of [-1, 1]) k.box(GALV, sx * 0.5, 1.75, 0, 0.035, 1.9, 0.035, 0.55 * sx, 0, 0);
  k.box(WOOD[0], 0, legH + 0.05, 0, 1.0, 0.1, 1.0);                                                                             // deck
  // the roost: a slatted cabinet, open underneath, with a dark landing board
  k.box(OLDWOOD[1], 0, legH + 0.75, 0, 0.82, 1.3, 0.7);
  for (let j = 0; j < 6; j++) for (const sx of [-1, 1]) k.box(j % 2 ? WOOD[1] : WOOD[0], sx * 0.42, legH + 0.26 + j * 0.2, 0, 0.03, 0.15, 0.74, 0, 0, sx * 0.2);
  for (let j = 0; j < 3; j++) k.box(DARK, 0, legH + 0.2 + j * 0.05, 0.36, 0.6, 0.022, 0.03);                                     // entry slots
  k.box(OLDWOOD[2], 0, legH + 0.08, 0.5, 0.7, 0.03, 0.34, 0.3, 0, 0);
  k.glass(BOX, PANE2, xf(0, legH + 0.85, -0.37, 0, 0, 0, 0.6, 0.8, 0.02)); k.box(GALV, 0, legH + 0.85, -0.365, 0.68, 0.88, 0.012);   // sun-warmed glass back
  for (const sx of [-1, 1]) k.box(sx > 0 ? WOOD[2] : WOOD[1], sx * 0.27, top - 0.18, 0, 0.72, 0.05, 0.98, 0, 0, -sx * 0.6);     // pitched roof
  k.box(GALV, 0, top + 0.02, 0, 0.1, 0.04, 1.0);
  k.box(WOOD[0], 0.5, 2.9, 0, 0.3, 0.42, 0.26); k.box(DARK, 0.655, 2.95, 0, 0.01, 0.08, 0.08);                                   // a bird box lower down
  k.rod(WOOD[1], 0, top - 1.0, 0.85, 0.03, 0.9, H, 0, 0, CYL5);
  return k.done();
}

function riffle(): Model {
  const k = kit(97);
  // runs across the heading (along z), so drive at the river square-on; taller than it looks, most of it sits under water
  for (let i = 0; i < 9; i++) { const z = (i - 4) * 0.82, s = 0.46 + k.r() * 0.16; k.lump(k.pick(CONC), (k.r() - .5) * 0.3, 0.3 + k.r() * 0.12, z, s, s * 0.82, s * 0.95, k.r() * 6, k.r() * 0.5); }
  for (let i = 0; i < 8; i++) { const z = (i - 3.5) * 0.9, s = 0.34 + k.r() * 0.14; k.lump(k.pick(CONC), 0.72 + (k.r() - .5) * 0.25, 0.2, z, s, s * 0.7, s, k.r() * 6, k.r() * 0.5); }
  for (let i = 0; i < 12; i++) { const s = 0.18 + k.r() * 0.14; k.lump(k.pick(CONC), 1.3 + k.r() * 1.2, 0.09, (k.r() - .5) * 7, s, s * 0.6, s, k.r() * 6); }           // gravel tail downstream
  for (let i = 0; i < 6; i++) { const s = 0.2 + k.r() * 0.12; k.lump(k.pick(CONC), -0.7 - k.r() * 0.4, 0.1, (k.r() - .5) * 6.6, s, s * 0.6, s, k.r() * 6); }
  for (const z of [-2.6, -0.9, 0.9, 2.6]) { k.rod(RUST, -0.42, 0.5, z, 0.045, 1.5, 0, 0, 0.1, CYL5); k.box(RUST2, -0.42, 1.2, z, 0.14, 0.05, 0.14); }                    // pins holding the crest
  k.rod(OLDWOOD[0], -0.5, 0.56, 0, 0.11, 6.6, H, 0, 0);                                                                                                               // a log wedged behind the pins
  for (const z of [-3.9, 3.9]) { k.lump(CONC[2], 0.1, 0.42, z, 0.62, 0.5, 0.56, z); k.cone(LEAF2, 0.5, 0.2, z * 1.06, 0.08, 0.55); k.cone(LEAF, -0.2, 0.2, z * 1.08, 0.07, 0.7); } // keyed into each bank
  return k.done();
}

function glasshouse(): Model {
  const k = kit(101), L = 5.2, Wd = 3.2, wall = 1.9, ridge = 2.9, base = 0.3, hz = Wd / 2, hx = L / 2;
  k.box(CONC[1], 0, base / 2 - 0.5, 0, L + 0.3, base + 1.0, Wd + 0.3);                 // plinth, running well down for sloping ground
  k.box(CONC[2], 0, base + 0.02, 0, L - 0.2, 0.04, Wd - 0.2);
  for (const z of [-hz, hz]) k.box(CONC[0], 0, base + 0.2, z, L, 0.4, 0.14); for (const x of [-hx, hx]) k.box(CONC[0], x, base + 0.2, 0, 0.14, 0.4, Wd);
  const roofLen = Math.hypot(hz, ridge - wall), pitch = Math.atan2(ridge - wall, hz);
  for (let i = 0; i <= 4; i++) { // steel frames: posts, rafters
    const x = -hx + i * L / 4;
    for (const z of [-hz, hz]) k.box(GALV, x, base + wall / 2 + 0.2, z, 0.07, wall - 0.4 + 0.4, 0.07);
    for (const s of [-1, 1]) k.box(GALV, x, base + (wall + ridge) / 2, s * hz / 2, 0.06, 0.06, roofLen + 0.05, s * pitch, 0, 0);
  }
  k.box(GALV, 0, base + ridge, 0, L + 0.1, 0.08, 0.08); for (const z of [-hz, hz]) { k.box(GALV, 0, base + wall, z, L + 0.06, 0.07, 0.07); k.box(GALV, 0, base + 1.15, z, L, 0.04, 0.04); }
  for (const x of [-hx, hx]) { k.box(GALV, x, base + wall, 0, 0.07, 0.07, Wd); k.box(GALV, x, base + (wall + ridge) / 2, 0, 0.05, ridge - wall, 0.05); }
  for (let i = 0; i < 4; i++) { // glass: side walls and roof, one pane per bay; one roof vent propped open
    const x = -hx + (i + 0.5) * L / 4, w = L / 4 - 0.09;
    for (const z of [-hz, hz]) k.glass(BOX, i % 2 ? PANE : PANE2, xf(x, base + 0.4 + (wall - 0.4) / 2, z, 0, 0, 0, w, wall - 0.44, 0.025));
    for (const s of [-1, 1]) {
      const vent = i === 2 && s === 1;
      k.glass(BOX, i % 2 ? PANE2 : PANE, xf(x, base + (wall + ridge) / 2 + (vent ? 0.2 : 0.03), s * hz / 2 + (vent ? 0.1 : 0), s * pitch - (vent ? 0.4 : 0), 0, 0, w, 0.025, roofLen - 0.06));
      if (vent) k.box(GALV, x, base + wall + 0.42, hz - 0.3, 0.03, 0.55, 0.03, 0.25, 0, 0);
    }
  }
  for (const x of [-hx, hx]) { // gable ends: two panes and a glass triangle; a timber door in the front
    for (const s of [-1, 1]) if (!(x > 0 && s < 0)) k.glass(BOX, PANE, xf(x, base + 0.4 + (wall - 0.4) / 2, s * hz / 2, 0, 0, 0, 0.025, wall - 0.44, hz - 0.1));
    k.glass(PRISM, PANE2, xf(x, base + wall + (ridge - wall) / 3 + 0.02, 0, 0, 0, H, (ridge - wall) / 1.5, 0.02, hz * 1.155).multiply(xf(0, 0, 0, 0, H, 0)));
  }
  k.box(WOOD[0], hx + 0.02, base + 0.95, -hz / 2, 0.06, 1.75, 0.95, 0, 0.5, 0); k.box(WOOD[1], hx, base + 1.86, -hz / 2, 0.09, 0.09, 1.1); k.box(CONC[2], hx + 0.45, base - 0.1, -hz / 2, 0.7, 0.2, 1.1);
  for (const z of [-hz + 0.5, hz - 0.5]) { // staging down both sides with trays of seedlings
    k.box(WOOD[1], -0.15, base + 0.8, z, L - 1.1, 0.06, 0.7); for (const x of [-2.0, -0.1, 1.7]) for (const dz of [-0.28, 0.28]) k.box(WOOD[0], x, base + 0.4, z + dz, 0.07, 0.8, 0.07);
    for (let i = 0; i < 5; i++) { const x = -2.0 + i * 0.92; k.box(DARK, x, base + 0.87, z, 0.7, 0.09, 0.5); for (let j = 0; j < 6; j++) k.cone(k.pick([LEAF, LEAF2]), x - 0.25 + (j % 3) * 0.25, base + 0.9, z - 0.12 + ((j / 3) | 0) * 0.24, 0.07, 0.16 + k.r() * 0.26); }
  }
  k.rod('#3d6f8a', hx + 0.3, base + 0.45, hz - 0.3, 0.3, 0.9, 0, 0, 0, CYL); k.rod(GALV, hx + 0.12, base + 1.4, hz - 0.12, 0.03, 1.2, 0, 0, 0, CYL5);                    // water butt and downpipe
  for (let i = 0; i < 4; i++) { k.rod('#b0623a', -hx - 0.4, 0.14, -0.9 + i * 0.5, 0.15, 0.28); k.cone(LEAF, -hx - 0.4, 0.26, -0.9 + i * 0.5, 0.1, 0.5 + (i % 2) * 0.25); }   // saplings hardening off
  return k.done();
}

// ---------------------------------------------------------------------------------------------------------------
// The catalogue. Order is the menu order: cheap first. Costs are [concrete, steel, glass, timber].
// ---------------------------------------------------------------------------------------------------------------
export const CATALOGUE: StructDef[] = [
  { id: 'logPile', name: 'Log pile', stat: 'logPiles', cost: [0, 0, 0, 2], site: 'dry', radius: 1.7, block: 1.5, soil: { r: 8, add: 0.2 }, ripen: 120, build: logPile,
    effect: 'Rots down slowly: soil within 8 m improves over two minutes.' },
  { id: 'stoneRefuge', name: 'Stone refuge', stat: 'stoneRefuges', cost: [2, 0, 0, 0], site: 'dry', radius: 1.9, block: 1.6, moist: { r: 7, add: 0.15 }, build: stoneRefuge,
    effect: 'Cool, shaded gaps: ground within 7 m holds more moisture.' },
  { id: 'clocheRow', name: 'Cloche row', stat: 'clocheRows', cost: [0, 0, 1, 1], site: 'dry', radius: 2.0, block: 1.6, soil: { r: 5, add: 0.25 }, build: clocheRow,
    effect: 'Seedlings under glass: soil within 5 m is much better at once.' },
  { id: 'nestPole', name: 'Nest pole', stat: 'nestPoles', cost: [0, 1, 0, 2], site: 'dry', radius: 1.1, block: 0.9, perch: { r: 2.5, canopy: 0.8 }, build: nestPole,
    effect: 'Counts as a perch: birds rest here before any tree has grown.' },
  { id: 'compostBay', name: 'Compost bay', stat: 'compostBays', cost: [2, 0, 0, 2], site: 'dry', radius: 2.3, block: 2.0, soil: { r: 20, add: 0.25 }, ripen: 240, build: compostBay,
    effect: 'Enriches soil within 20 m, at full strength after four minutes.' },
  { id: 'dewPond', name: 'Dew pond', stat: 'dewPonds', cost: [3, 0, 2, 0], site: 'dry', radius: 2.7, block: 0, slope: 0.14, moist: { r: 10, add: 0.45 }, build: dewPond,
    effect: 'A lined pool that never dries: ground within 10 m stays damp.' },
  { id: 'gabionBank', name: 'Gabion bank', stat: 'gabionBanks', cost: [3, 2, 0, 0], site: 'bank', radius: 2.0, block: 1.7, soil: { r: 10, add: 0.15 }, moist: { r: 10, add: 0.2 }, build: gabionBank,
    effect: 'Holds a river bank: soil and moisture improve within 10 m.' },
  { id: 'roostTower', name: 'Roost tower', stat: 'roostTowers', cost: [0, 1, 1, 3], site: 'dry', radius: 1.3, block: 1.1, perch: { r: 3, canopy: 1 }, build: roostTower,
    effect: 'Counts as a tall old tree: a roost for birds and bats.' },
  { id: 'riffle', name: 'Riffle weir', stat: 'riffles', cost: [4, 1, 0, 0], site: 'water', radius: 3.4, block: 0, slope: 9, moist: { r: 16, add: 0.4 }, build: riffle,
    effect: 'Holds the river back: banks within 16 m stay wet enough for reeds.' },
  { id: 'glasshouse', name: 'Glasshouse', stat: 'glasshouses', cost: [0, 2, 4, 1], site: 'dry', radius: 3.3, block: 3.0, slope: 0.22, plinth: true, soil: { r: 14, add: 0.3 }, build: glasshouse,
    effect: 'Soil within 14 m improves, so plants take hold on poor ground.' },
];

/** Upgrades change the live tuning object. `add` is added to whatever the tuning value is without the upgrade. */
export const UPGRADES: UpgradeDef[] = [
  { id: 'bed', name: 'Bigger hauler bed', unit: 'loads', get: () => T.carryMax, set: v => { T.carryMax = v; }, text: v => 'The hauler carries ' + v + ' loads.',
    levels: [{ cost: [0, 2, 0, 2], add: 4 }, { cost: [0, 4, 0, 3], add: 8 }, { cost: [1, 6, 0, 4], add: 12 }] },
  { id: 'engine', name: 'Hauler engine', unit: 'm/s', get: () => T.speed.hauler, set: v => { T.speed.hauler = v; }, text: v => 'The hauler drives at ' + v + ' m/s.',
    levels: [{ cost: [0, 2, 1, 0], add: 2 }, { cost: [0, 4, 2, 0], add: 4 }] },
  { id: 'jaw', name: 'Stronger crusher jaw', unit: 'pieces', get: () => T.bitePieces, set: v => { T.bitePieces = v; }, text: v => 'Each bite breaks up to ' + v + ' pieces.',
    levels: [{ cost: [2, 3, 0, 0], add: 1 }, { cost: [4, 5, 0, 0], add: 2 }] },
  { id: 'reach', name: 'Longer crusher boom', unit: 'm', get: () => T.reach, set: v => { T.reach = v; }, text: v => 'The jaw reaches ' + v + ' m.',
    levels: [{ cost: [0, 3, 0, 1], add: 1.5 }, { cost: [0, 6, 1, 2], add: 3 }] },
];

// ---------------------------------------------------------------------------------------------------------------
// The Builder: a compact tracked carrier with a flatbed and a jib crane. +x forward.
// ---------------------------------------------------------------------------------------------------------------
function buildBuilder() {
  const M = (color: number, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.15, ...o });
  const g = new THREE.Group(), body = M(0x6f9f4c), trim = M(0x4d7436), dark = M(0x3a4045, { roughness: 0.9, metalness: 0 }), steel = M(0x555b5f, { metalness: 0.5, roughness: 0.45 });
  const glass = M(0x9fd0de, { roughness: 0.08, metalness: 0.6 }), lamp = M(0xfff2c0, { emissive: 0xffe9a0, emissiveIntensity: 1.5 }), wood = M(0xc79a55, { roughness: 0.9, metalness: 0 }), amber = M(0xf0b84a, { emissive: 0xf0a020, emissiveIntensity: 0.9 });
  const add = (p: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; p.add(m); return m; };
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d), cyl = (r: number, h: number, seg = 16) => new THREE.CylinderGeometry(r, r, h, seg);
  for (const z of [-1.25, 1.25]) { // tracks
    add(g, box(3.3, 0.85, 0.7), dark, 0, 0.45, z);
    for (const x of [-1.65, 1.65]) add(g, cyl(0.43, 0.7, 18), dark, x, 0.45, z).rotation.x = H;
    for (let i = -2; i <= 2; i++) add(g, cyl(0.22, 0.76, 12), steel, i * 0.72, 0.34, z).rotation.x = H;
    add(g, box(3.5, 0.09, 0.8), trim, 0, 0.95, z);
  }
  add(g, box(4.3, 0.34, 2.0), dark, -0.1, 1.05, 0);
  add(g, box(3.0, 0.14, 2.5), trim, -0.85, 1.3, 0);                                     // flatbed
  for (const z of [-1.2, 1.2]) for (const x of [-2.2, -1.2, -0.2]) add(g, box(0.09, 0.5, 0.09), steel, x, 1.6, z);
  for (const z of [-1.2, 1.2]) add(g, box(2.1, 0.07, 0.07), steel, -1.2, 1.83, z);
  for (let i = 0; i < 4; i++) add(g, box(1.7, 0.1, 0.3), wood, -1.45 + (i % 2) * 0.06, 1.42 + ((i / 2) | 0) * 0.11, -0.72 + (i % 2) * 0.34).rotation.y = (i - 1.5) * 0.02;   // a few planks aboard
  add(g, box(0.6, 0.42, 0.6), M(0xa3a19a, { roughness: 1 }), -1.5, 1.58, 0.65); add(g, box(0.9, 0.12, 0.12), M(0xa8482a), -0.9, 1.44, 0.7);
  // cab, front left
  add(g, box(1.35, 1.5, 1.15), body, 1.4, 2.05, -0.62); add(g, box(1.5, 0.1, 1.3), trim, 1.4, 2.85, -0.62);
  add(g, box(0.05, 0.85, 0.95), glass, 2.09, 2.25, -0.62); add(g, box(1.0, 0.8, 0.05), glass, 1.4, 2.28, -1.21); add(g, box(1.0, 0.8, 0.05), glass, 1.4, 2.28, -0.03);
  add(g, box(1.1, 0.75, 1.0), body, 1.55, 1.68, 0.6);                                   // engine cover beside the cab
  for (let i = 0; i < 4; i++) add(g, box(0.05, 0.5, 0.8), dark, 1.2 + i * 0.2, 1.72, 1.11);
  add(g, box(0.1, 0.18, 0.3), lamp, 2.12, 1.55, -0.95); add(g, box(0.1, 0.18, 0.3), lamp, 2.12, 1.55, 0.85);
  add(g, cyl(0.12, 0.16, 10), amber, 1.4, 2.98, -0.62);
  add(g, box(0.4, 0.3, 2.4), dark, 2.25, 1.0, 0);
  // crane: slewing column behind the cab, a two-part jib and a hook on a cable
  add(g, cyl(0.5, 0.2, 18), steel, 0.2, 1.45, 0.3);
  const col = new THREE.Group(); col.position.set(0.2, 1.5, 0.3); g.add(col);
  add(col, box(0.5, 1.9, 0.5), body, 0, 0.95, 0); add(col, box(0.62, 0.16, 0.62), trim, 0, 1.92, 0);
  const jib = new THREE.Group(); jib.position.set(0, 1.75, 0); col.add(jib);
  add(jib, cyl(0.24, 0.66, 12), steel).rotation.x = H;
  add(jib, box(3.4, 0.34, 0.36), body, 1.7, 0, 0); add(jib, box(2.6, 0.22, 0.24), steel, 4.0, 0, 0);
  const ram = add(col, cyl(0.07, 1.5, 8), steel, 0.75, 1.1, 0);
  const tip = new THREE.Group(); tip.position.set(5.25, 0, 0); jib.add(tip);
  add(tip, cyl(0.16, 0.3, 10), dark).rotation.x = H;
  const cable = add(tip, cyl(0.02, 1, 6), dark, 0, -0.5, 0), hook = new THREE.Group(); tip.add(hook);
  add(hook, box(0.26, 0.3, 0.2), amber, 0, 0, 0); add(hook, new THREE.TorusGeometry(0.11, 0.03, 6, 10, Math.PI * 1.4), steel, 0, -0.26, 0);
  let slew = 0, lift = 0.5, drop = 1.2;
  return {
    group: g,
    /** slew: column angle; lift: jib angle above level; drop: cable length. Eased toward the values given. */
    pose(wantSlew: number, wantLift: number, wantDrop: number, k: number) {
      slew += (wantSlew - slew) * k; lift += (wantLift - lift) * k; drop += (wantDrop - drop) * k;
      col.rotation.y = slew; jib.rotation.z = lift; tip.rotation.z = -lift;
      cable.scale.y = drop; cable.position.y = -drop / 2; hook.position.y = -drop - 0.12;
      ram.rotation.z = -0.55 - lift * 0.5; ram.position.set(0.7 + lift * 0.1, 1.15 + lift * 0.35, 0);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
const CSS = `
#bd-menu{position:fixed;left:16px;top:238px;width:min(624px,calc(100% - 32px));max-height:calc(100% - 238px - 84px);display:flex;flex-direction:column;padding:0;z-index:15;
  color:var(--text,#f3f1e8);background:rgba(22,26,24,.86);border:1px solid var(--edge,rgba(255,255,255,.14));border-radius:12px;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
  font:400 13px/1.35 var(--body,sans-serif);box-shadow:0 14px 44px rgba(0,0,0,.32)}
#bd-menu[hidden]{display:none}
#bd-menu header{display:flex;align-items:center;gap:10px;padding:10px 12px 8px;border-bottom:1px solid var(--edge,rgba(255,255,255,.14))}
#bd-menu h2{font-family:var(--display,sans-serif);font-size:18px;letter-spacing:-.01em;margin:0 4px 0 2px}
#bd-menu kbd{font-family:var(--display,sans-serif);font-size:11.5px;color:var(--text,#f3f1e8);background:rgba(255,255,255,.12);border-radius:4px;padding:0 5px;min-width:18px;text-align:center;display:inline-block}
#bd-menu button{font:inherit;color:inherit;cursor:pointer}
#bd-menu button:focus-visible{outline:2px solid var(--leaf,#9fd36a);outline-offset:1px}
.bd-tabs{display:flex;gap:4px}
.bd-tab{display:flex;align-items:center;gap:6px;padding:4px 10px;border-radius:7px;border:1px solid transparent;background:none;font-weight:600;color:var(--muted,#b9bdb2)!important}
.bd-tab:hover{background:rgba(255,255,255,.07)}
.bd-tab[aria-selected=true]{background:rgba(255,255,255,.1);border-color:var(--edge,rgba(255,255,255,.14));color:var(--text,#f3f1e8)!important}
.bd-close{margin-left:4px;display:flex;align-items:center;gap:6px;padding:4px 8px;border-radius:7px;border:1px solid var(--edge,rgba(255,255,255,.14));background:rgba(255,255,255,.06);font-weight:500}
.bd-close:hover{background:rgba(255,255,255,.12)}
.bd-stock{display:flex;align-items:center;gap:11px;margin-left:auto}
.bd-stock small{color:var(--muted,#b9bdb2);text-transform:uppercase;letter-spacing:.08em;font-size:10.5px}
.bd-stock span{display:inline-flex;align-items:center;gap:5px}
.bd-stock b{font-family:var(--display,sans-serif);font-size:15px;color:var(--text,#f3f1e8);font-variant-numeric:tabular-nums}
.bd-sw{display:inline-block;width:10px;height:10px;border-radius:2px;flex:none}
.bd-k0{background:#a3a19a}.bd-k1{background:#b5532f}.bd-k2{background:#8fdccb;transform:rotate(45deg) scale(.82)}.bd-k3{background:repeating-linear-gradient(#c79a55 0 3px,rgba(199,154,85,.35) 3px 4.5px)}
.bd-list{overflow-y:auto;padding:8px 10px;display:grid;grid-template-columns:1fr 1fr;gap:5px;align-content:start;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.25) transparent}
.bd-item{display:grid;grid-template-columns:22px 1fr;gap:1px 8px;align-items:start;text-align:left;padding:6px 8px 7px;border-radius:9px;background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.08);min-width:0}
.bd-item:hover{background:rgba(255,255,255,.09)}
.bd-item.sel{background:rgba(159,211,106,.12);border-color:var(--leaf,#9fd36a)}
.bd-item kbd{margin-top:1px}
.bd-head{display:flex;align-items:center;gap:6px;min-width:0}
.bd-head b{font-family:var(--display,sans-serif);font-size:14.5px;letter-spacing:-.005em;white-space:nowrap}
.bd-head>i{font-style:normal;flex:none;font-size:11px;font-weight:600;color:var(--leaf,#9fd36a)}
.bd-item p{grid-column:2;margin:0;color:var(--muted,#b9bdb2);font-size:12px;line-height:1.3;min-height:2.6em}
.bd-cost{display:flex;gap:3px;margin-left:auto;align-items:center;flex:none}
.bd-chip{display:inline-flex;align-items:center;gap:3px;padding:0 5px 0 4px;border-radius:999px;background:rgba(255,255,255,.08);border:1px solid transparent;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.bd-chip.lack{border-color:rgba(240,130,100,.75);color:#ffb9a6;background:rgba(240,110,80,.1)}
.bd-chip em{font-style:normal;font-weight:500;color:var(--muted,#b9bdb2)}
.bd-flag{font-size:11px;font-weight:600;color:var(--salvage,#f0b84a);white-space:nowrap}
#bd-menu .bd-item.ok kbd{background:var(--leaf,#9fd36a);color:#17200f}
.bd-list.one{grid-template-columns:1fr}
.bd-list.one .bd-item p{min-height:0}
.bd-item.no{background:rgba(255,255,255,.02)}
.bd-item.no .bd-head b,.bd-item.no p{opacity:.66}
.bd-pips{display:inline-flex;gap:3px;flex:none}
.bd-pips u{width:9px;height:9px;border-radius:50%;border:1.5px solid rgba(255,255,255,.4);text-decoration:none}
.bd-pips u.on{background:var(--salvage,#f0b84a);border-color:var(--salvage,#f0b84a)}
.bd-foot{padding:7px 14px 9px;border-top:1px solid var(--edge,rgba(255,255,255,.14));color:var(--muted,#b9bdb2);font-size:12px}
@media (max-width:620px){#bd-menu{top:16px;max-height:calc(100% - 32px)}.bd-list{grid-template-columns:1fr}}`;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const num = (v: any) => (typeof v === 'number' && isFinite(v) ? v : 0);

export function create(ctx: Ctx): System {
  const S = ctx.S;
  const byId = new Map(CATALOGUE.map(d => [d.id, d]));

  // ---- saved data
  const raw = (S.ext.build ??= {}) as Partial<Save>;
  const save: Save = Object.assign(raw, {
    v: 1,
    placed: (Array.isArray(raw.placed) ? raw.placed : []).filter(p => p && byId.has(p.t) && isFinite(p.x) && isFinite(p.z)).map(p => ({ t: p.t, x: +p.x, z: +p.z, a: num(p.a), age: num(p.age) })),
    up: raw.up && typeof raw.up === 'object' ? raw.up : {}, n: num(raw.n), spent: Array.isArray(raw.spent) && raw.spent.length === 4 ? raw.spent.map(num) : [0, 0, 0, 0],
  }) as Save;
  const stock = () => { const s = (S.stock ??= [0, 0, 0, 0]); for (let k = 0; k < 4; k++) s[k] = Math.max(0, Math.floor(num(s[k]))); return s; };
  const afford = (cost: Cost) => { const s = stock(); return cost.every((c, k) => s[k] >= c); };
  const lacking = (cost: Cost) => { const s = stock(); return cost.map((c, k) => (s[k] < c ? (c - s[k]) + ' more ' + KINDS[k].label.toLowerCase() : '')).filter(Boolean).join(' and '); };
  const spend = (cost: Cost) => { const s = stock(); for (let k = 0; k < 4; k++) { s[k] = Math.max(0, s[k] - cost[k]); save.spent[k] += cost[k]; } };
  const costText = (cost: Cost) => cost.map((c, k) => (c ? c + ' ' + KINDS[k].label.toLowerCase() : '')).filter(Boolean).join(', ');

  // ---- materials and models
  const solidMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85, metalness: 0.05 });
  const clearMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.12, metalness: 0.25, transparent: true, opacity: 0.46, depthWrite: false, side: THREE.DoubleSide });
  const ghostMat = new THREE.MeshBasicMaterial({ color: 0x9fd36a, transparent: true, opacity: 0.5, depthWrite: false, fog: false });
  const ringMat = new THREE.LineBasicMaterial({ color: 0x9fd36a, transparent: true, opacity: 0.8, depthTest: false, fog: false });
  const models = new Map<string, Model>();
  const modelOf = (d: StructDef) => { let m = models.get(d.id); if (!m) { m = d.build(); models.set(d.id, m); } return m; };

  const root = new THREE.Group(); root.name = 'build'; ctx.scene.add(root);
  const live: Live[] = [];
  function seatY(def: StructDef, x: number, z: number, a: number) {
    let y = num(ctx.heightAt(x, z));
    if (def.plinth) { const c = Math.cos(a), s = Math.sin(a), r = def.radius * 0.7; for (const [u, v] of [[1, 0.5], [1, -0.5], [-1, 0.5], [-1, -0.5]]) y = Math.max(y, num(ctx.heightAt(x + (c * u - s * v) * r, z + (s * u + c * v) * r))); }
    return y;
  }
  function addLive(rec: Placed, fresh: boolean) {
    const def = byId.get(rec.t)!, m = modelOf(def), group = new THREE.Group();
    const solid = new THREE.Mesh(m.solid, solidMat); solid.castShadow = true; solid.receiveShadow = true; group.add(solid);
    if (m.clear) { const c = new THREE.Mesh(m.clear, clearMat); c.renderOrder = 2; group.add(c); }
    const l: Live = { rec, def, group, anim: fresh ? 0 : 1, y: seatY(def, rec.x, rec.z, rec.a) };
    group.rotation.y = -rec.a; group.position.set(rec.x, l.y, rec.z); if (fresh) group.scale.set(1, 0.02, 1);
    root.add(group); live.push(l); return l;
  }
  for (const rec of save.placed) addLive(rec, false);

  // ---- the bonus grids that ctx.soilAt and ctx.moistureAt add
  const C = B.cell, NX = Math.ceil((LAND.x1 - LAND.x0) / C) + 1, NZ = Math.ceil((LAND.z1 - LAND.z0) / C) + 1;
  const soilF = new Float32Array(NX * NZ), moistF = new Float32Array(NX * NZ);
  const perches: { x: number; z: number; r: number; c: number }[] = [];
  const ripeness = (l: Live) => (l.def.ripen ? 0.2 + 0.8 * clamp(l.rec.age / l.def.ripen, 0, 1) : 1) * (l.anim >= 1 ? 1 : 0);
  function stamp(f: Float32Array, x: number, z: number, r: number, add: number) {
    if (add <= 0) return;
    const i0 = Math.max(0, Math.floor((x - r - LAND.x0) / C)), i1 = Math.min(NX - 1, Math.ceil((x + r - LAND.x0) / C)), j0 = Math.max(0, Math.floor((z - r - LAND.z0) / C)), j1 = Math.min(NZ - 1, Math.ceil((z + r - LAND.z0) / C));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const u = Math.hypot(LAND.x0 + i * C - x, LAND.z0 + j * C - z) / r; if (u >= 1) continue;
      const t = clamp((1 - u) * 2, 0, 1); f[j * NX + i] += add * t * t * (3 - 2 * t);
    }
  }
  function rebuildFields() {
    soilF.fill(0); moistF.fill(0); perches.length = 0;
    for (const l of live) {
      const k = ripeness(l), d = l.def; if (k <= 0) continue;
      if (d.soil) stamp(soilF, l.rec.x, l.rec.z, d.soil.r, d.soil.add * k);
      if (d.moist) stamp(moistF, l.rec.x, l.rec.z, d.moist.r, d.moist.add * k);
      if (d.perch) perches.push({ x: l.rec.x, z: l.rec.z, r: d.perch.r, c: d.perch.canopy });
    }
    for (let i = 0; i < soilF.length; i++) { if (soilF[i] > B.soilCap) soilF[i] = B.soilCap; if (moistF[i] > B.moistCap) moistF[i] = B.moistCap; }
  }
  function sample(f: Float32Array, x: number, z: number) {
    if (!live.length) return 0;
    const gx = (x - LAND.x0) / C, gz = (z - LAND.z0) / C; if (gx < 0 || gz < 0 || gx > NX - 1 || gz > NZ - 1) return 0;
    const i = Math.min(NX - 2, gx | 0), j = Math.min(NZ - 2, gz | 0), tx = gx - i, tz = gz - j, k = j * NX + i;
    return (f[k] * (1 - tx) + f[k + 1] * tx) * (1 - tz) + (f[k + NX] * (1 - tx) + f[k + NX + 1] * tx) * tz;
  }
  /** What structures add to soil and moisture at a point (already capped). */
  const soilBonus = (x: number, z: number) => sample(soilF, x, z), moistBonus = (x: number, z: number) => sample(moistF, x, z);
  const prevSoil = ctx.soilAt, prevMoist = ctx.moistureAt, prevCanopy = ctx.canopyAt;
  ctx.soilAt = (x, z) => { const p = prevSoil(x, z); if (!(p > B.soilFloor)) return p; const b = sample(soilF, x, z); return b > 0 ? Math.min(1, p + b) : p; };
  ctx.moistureAt = (x, z) => { const p = prevMoist(x, z), b = sample(moistF, x, z); return b > 0 ? Math.min(1, p + b) : p; };
  ctx.canopyAt = (x, z) => {
    let p = prevCanopy(x, z);
    for (let i = 0; i < perches.length; i++) { const q = perches[i], dx = x - q.x, dz = z - q.z; if (dx * dx + dz * dz < q.r * q.r && q.c > p) p = q.c; }
    return p;
  };
  rebuildFields();

  // ---- upgrades: re-applied every frame, because the tuning object snaps back to its defaults when tuning.ts is edited
  const wrote: Record<string, number> = {}, base: Record<string, number> = {};
  const levelOf = (u: UpgradeDef) => clamp(Math.floor(num(save.up[u.id])), 0, u.levels.length);
  function applyUpgrades() {
    for (const u of UPGRADES) {
      const cur = u.get(); if (wrote[u.id] === undefined || cur !== wrote[u.id]) base[u.id] = cur;   // someone else changed it: that is the new starting point
      const lv = levelOf(u), want = base[u.id] + (lv ? u.levels[lv - 1].add : 0);
      if (cur !== want) u.set(want); wrote[u.id] = want;
    }
  }
  applyUpgrades();
  function buyUpgrade(u: UpgradeDef) {
    const lv = levelOf(u);
    if (lv >= u.levels.length) { ctx.toast(u.name + ' is fully upgraded.'); return false; }
    const next = u.levels[lv];
    if (!afford(next.cost)) { ctx.toast('Not enough salvage for ' + u.name.toLowerCase() + ': needs ' + lacking(next.cost) + '.'); return false; }
    spend(next.cost); save.up[u.id] = lv + 1; applyUpgrades(); writeStats();
    ctx.toast(u.name + ', level ' + (lv + 1) + '. ' + u.text(u.get())); ctx.emit('upgrade', { id: u.id, level: lv + 1 }); ui.refresh();
    return true;
  }

  // ---- stats and score
  function writeStats() {
    const st = ctx.stats; st.structures = live.length;
    for (const d of CATALOGUE) st[d.stat] = 0;
    for (const l of live) st[l.def.stat]++;
    st.structureTypes = CATALOGUE.reduce((n, d) => n + (st[d.stat] > 0 ? 1 : 0), 0);
    st.upgrades = UPGRADES.reduce((n, u) => n + levelOf(u), 0);
  }
  writeStats();
  const score = () => B.scoreTypeShare * Math.min(1, num(ctx.stats.structureTypes) / B.scoreTypes) + (1 - B.scoreTypeShare) * Math.min(1, live.length / B.scoreTotal);

  // ---- can it go here?
  const yard = S.lots.find(l => l.kind === 'yard');
  /** '' when the structure can be placed at (x, z) facing a; otherwise the reason, ready to follow "Can't build here: ". */
  function judge(def: StructDef, x: number, z: number, a: number, builder?: { x: number; z: number }): string {
    if (!afford(def.cost)) return 'not enough salvage (needs ' + lacking(def.cost) + ')';
    const r = def.radius;
    if (!inLand(x - r - 2, z - r - 2) || !inLand(x + r + 2, z + r + 2)) return 'off the edge of the land';
    for (const b of S.buildings) if (b.left > 0 && Math.abs(x - b.x) < b.w / 2 + r && Math.abs(z - b.z) < b.d / 2 + r) return 'a building is in the way';
    if (yard && Math.abs(x - yard.x) < yard.size / 2 + r && Math.abs(z - yard.z) < yard.size / 2 + r) return 'the yard is for salvage';
    const c = Math.cos(a), s = Math.sin(a), pts: [number, number][] = [[x, z]];
    for (const [u, v] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) pts.push([x + (c * u - s * v) * r * 0.75, z + (s * u + c * v) * r * 0.75]);
    for (const [px, pz] of pts) {
      const sf = ctx.surfaceAt(px, pz);
      if (sf === 'paved') return 'on paving: peel it up first, or use a healed lot or the open land';
      if (sf === 'pad') return 'on an uncleared lot: clear it and let it heal first';
      if (sf === 'lining') return 'on the river\u2019s concrete lining: break that out first';
    }
    const w0 = Math.max(0, num(ctx.waterAt(x, z)));
    if (def.site === 'water') { if (w0 < B.wetMin) return 'needs water: aim it into the river'; }
    else {
      for (const [px, pz] of pts) if (Math.max(0, num(ctx.waterAt(px, pz))) > B.dryMax) return 'must be on dry ground';
      if (def.site === 'bank') {
        let wet = false;
        for (let i = 0; i < 12 && !wet; i++) for (const d of [r + 1, B.bankReach * 0.7, B.bankReach]) { const q = i * Math.PI / 6; if (num(ctx.waterAt(x + Math.cos(q) * d, z + Math.sin(q) * d)) > B.dryMax) { wet = true; break; } }
        if (!wet) return 'needs a bank: dry ground within ' + B.bankReach + ' m of water';
      }
    }
    const hx = num(ctx.heightAt(x + r, z)) - num(ctx.heightAt(x - r, z)), hz = num(ctx.heightAt(x, z + r)) - num(ctx.heightAt(x, z - r));
    if (Math.max(Math.abs(hx), Math.abs(hz)) / (2 * r) > (def.slope ?? B.maxSlope)) return 'too steep: find flatter ground';
    for (const l of live) if (Math.hypot(l.rec.x - x, l.rec.z - z) < l.def.radius + r + B.gap) return 'too close to the ' + l.def.name.toLowerCase();
    for (const m of S.machines) if (!(builder && m.x === builder.x && m.z === builder.z) && Math.hypot(m.x - x, m.z - z) < r + B.machineGap) return 'a machine is in the way';
    return '';
  }
  /** Place a structure, spending its cost. Returns the reason it could not be placed, or ''. */
  function place(def: StructDef, x: number, z: number, a: number, builder?: { x: number; z: number }): string {
    const why = judge(def, x, z, a, builder); if (why) return why;
    spend(def.cost);
    const rec: Placed = { t: def.id, x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100, a: Math.round(a * 1000) / 1000, age: 0 };
    save.placed.push(rec); save.n++;
    const l = addLive(rec, true);
    ctx.spawnDust(x, l.y + 0.4, z, 12, def.radius * 2);
    writeStats(); ctx.emit('built', { type: def.id, x: rec.x, z: rec.z });
    const first = ctx.stats[def.stat] === 1;
    ctx.toast((first ? def.name + ' built. ' : 'Another ' + def.name.toLowerCase() + '. ') + def.effect);
    ui.refresh();
    return '';
  }

  // ---- ghost and placement
  let sel: StructDef | null = null, ghostFor = '', reason = '', aimX = 0, aimZ = 0, wasAction = false, craneT = 0, nagT = 0;
  const ghost = new THREE.Group(); ghost.visible = false; ctx.scene.add(ghost);
  const RING_N = 48, ringGeo = new THREE.BufferGeometry(); ringGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(RING_N * 3), 3));
  const ring = new THREE.LineLoop(ringGeo, ringMat); ring.frustumCulled = false; ring.renderOrder = 6; ring.visible = false; ctx.scene.add(ring);
  function setGhost(def: StructDef) {
    if (ghostFor === def.id) return; ghostFor = def.id;
    ghost.clear(); const m = modelOf(def);
    const a = new THREE.Mesh(m.solid, ghostMat); a.renderOrder = 4; ghost.add(a);
    if (m.clear) { const b = new THREE.Mesh(m.clear, ghostMat); b.renderOrder = 4; ghost.add(b); }
  }
  const reachOf = (d: StructDef) => Math.max(d.soil?.r ?? 0, d.moist?.r ?? 0, d.perch?.r ?? 0);
  function choose(def: StructDef | null) { sel = def; if (!def) { ghost.visible = false; ring.visible = false; } ui.refresh(); }

  const builder = buildBuilder(); builder.pose(0, 0.5, 1.2, 1);
  function builderUpdate(dt: number, m: { x: number; z: number; a: number }, active: boolean, action: boolean) {
    craneT = Math.max(0, craneT - dt);
    // the jib dips toward the work while something is being assembled, and rides high otherwise
    const busy = craneT > 0, showing = active && !!sel;
    builder.pose(busy ? Math.sin(craneT * 7) * 0.05 : 0, busy ? 0.16 : showing ? 0.34 : 0.62, busy ? 1.9 : showing ? 1.5 : 0.9, Math.min(1, dt * 5));
    if (!showing) { ghost.visible = false; ring.visible = false; wasAction = action; return; }
    const def = sel!, c = Math.cos(m.a), s = Math.sin(m.a);
    aimX = m.x + c * B.ahead; aimZ = m.z + s * B.ahead;
    reason = judge(def, aimX, aimZ, m.a, m);
    setGhost(def);
    const y = seatY(def, aimX, aimZ, m.a) + (def.site === 'water' ? 0 : 0.03);
    ghost.visible = true; ghost.position.set(aimX, y, aimZ); ghost.rotation.y = -m.a;
    const col = reason ? 0xff5f4a : 0x9fd36a; ghostMat.color.setHex(col); ringMat.color.setHex(col);
    ghostMat.opacity = 0.42 + 0.1 * Math.sin(performance.now() / 180);
    const rr = reachOf(def), pos = ringGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < RING_N; i++) { const q = i / RING_N * Math.PI * 2, px = aimX + Math.cos(q) * rr, pz = aimZ + Math.sin(q) * rr; pos.setXYZ(i, px, num(ctx.heightAt(px, pz)) + Math.max(0, num(ctx.waterAt(px, pz))) + 0.25, pz); }
    pos.needsUpdate = true; ring.visible = rr > 0;
    nagT -= dt;
    if (action && !wasAction) {
      const why = place(def, aimX, aimZ, m.a, m);
      if (!why) craneT = B.assemble + 0.3;
      else if (nagT <= 0) { nagT = 1.5; ctx.toast('Can\u2019t build the ' + def.name.toLowerCase() + ' here: ' + why + '.'); }
    }
    wasAction = action;
  }
  function builderTip(): string {
    const s = stock(), total = s[0] + s[1] + s[2] + s[3], any = CATALOGUE.some(d => afford(d.cost));
    if (sel) {
      if (reason) return 'Can\u2019t build the ' + sel.name.toLowerCase() + ' here: ' + reason + '. Drive to move the outline. B to choose something else.';
      return 'Space to build the ' + sel.name.toLowerCase() + ' here (' + costText(sel.cost) + '). The ring shows how far it works. B for the menu, Esc to put it away.';
    }
    if (ui.isOpen()) return 'Press a number to choose what to build, U for machine upgrades, Esc to close.';
    if (total === 0) return 'Nothing to build with yet. Salvage has to be tipped at the yard first: bring a building down, load the hauler and tip it. Then press B.';
    if (!any) return 'Press B to see what you can build. The cheapest things need 2 timber, 2 concrete, or 1 glass and 1 timber in the yard.';
    return 'Press B to choose something to build from the salvage in the yard.';
  }
  ctx.addMachine({ type: 'builder', label: 'Builder', model: builder.group, speed: 8, tracked: true, spawn: { x: 22, z: 13.5, a: 0 }, update: builderUpdate, tip: builderTip });
  const onBuilder = () => ctx.activeMachine()?.type === 'builder';

  // ---- the menu
  const ui = buildUI();
  function buildUI() {
    for (const id of ['bd-style', 'bd-menu']) document.getElementById(id)?.remove();
    const style = document.createElement('style'); style.id = 'bd-style'; style.textContent = CSS; document.head.appendChild(style);
    const panel = document.createElement('section'); panel.id = 'bd-menu'; panel.hidden = true; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Build menu');
    panel.innerHTML = '<header><h2>Build</h2><div class="bd-tabs" role="tablist">'
      + '<button type="button" class="bd-tab" role="tab" data-tab="0">Structures</button><button type="button" class="bd-tab" role="tab" data-tab="1">Upgrades <kbd>U</kbd></button></div>'
      + '<div class="bd-stock" aria-label="Salvage in the yard"></div><button type="button" class="bd-close" aria-label="Close the build menu"><kbd>Esc</kbd></button></header>'
      + '<div class="bd-list"></div><div class="bd-foot"></div>';
    const stockEl = panel.querySelector('.bd-stock') as HTMLElement, list = panel.querySelector('.bd-list') as HTMLElement, foot = panel.querySelector('.bd-foot') as HTMLElement;
    const tabs = [...panel.querySelectorAll('.bd-tab')] as HTMLElement[];
    document.body.appendChild(panel);
    let open = false, tab = 0, uiT = 0, htmlStock = '', htmlList = '', htmlFoot = '';
    const keyOf = (i: number) => String((i + 1) % 10);
    const chips = (cost: Cost) => { const s = stock(); return cost.map((c, k) => (c ? '<span class="bd-chip' + (s[k] < c ? ' lack' : '') + '" title="' + KINDS[k].label + ': have ' + s[k] + ', need ' + c + '"><i class="bd-sw bd-k' + k + '"></i>' + s[k] + '<em>/' + c + '</em></span>' : '')).join(''); };
    function refresh() {
      if (!open) return;
      const s = stock();
      const hs = '<small>Yard</small>' + s.map((v, k) => '<span title="' + KINDS[k].label + ' in the yard"><i class="bd-sw bd-k' + k + '"></i><b>' + v + '</b></span>').join('');
      if (hs !== htmlStock) { htmlStock = hs; stockEl.innerHTML = hs; }
      let hl = '';
      if (tab === 0) CATALOGUE.forEach((d, i) => {
        const ok = afford(d.cost), n = num(ctx.stats[d.stat]);
        hl += '<button type="button" class="bd-item ' + (ok ? 'ok' : 'no') + (sel === d ? ' sel' : '') + '" data-i="' + i + '" aria-disabled="' + !ok + '"><kbd>' + keyOf(i) + '</kbd>'
          + '<span class="bd-head"><b>' + d.name + '</b>' + (n ? '<i title="' + n + ' built">\u00d7' + n + '</i>' : '') + '<span class="bd-cost" aria-label="Cost: ' + costText(d.cost) + (ok ? '' : '. Not enough salvage') + '">' + chips(d.cost) + '</span></span><p>' + d.effect + '</p></button>';
      });
      else UPGRADES.forEach((u, i) => {
        const lv = levelOf(u), max = lv >= u.levels.length, next = max ? null : u.levels[lv], ok = !!next && afford(next.cost), now = u.get();
        const pips = '<span class="bd-pips" aria-label="Level ' + lv + ' of ' + u.levels.length + '">' + u.levels.map((_, j) => '<u class="' + (j < lv ? 'on' : '') + '"></u>').join('') + '</span>';
        hl += '<button type="button" class="bd-item ' + (max ? 'max' : ok ? 'ok' : 'no') + '" data-i="' + i + '" aria-disabled="' + !ok + '"><kbd>' + keyOf(i) + '</kbd>'
          + '<span class="bd-head"><b>' + u.name + '</b>' + pips + '<span class="bd-cost">' + (next ? chips(next.cost) : '<span class="bd-flag">Fully upgraded</span>') + '</span></span><p>' + (next ? 'Next: ' + u.text(base[u.id] + next.add).replace(/^./, ch => ch.toLowerCase()) + ' Now ' + now + ' ' + u.unit + '.' : u.text(now)) + '</p></button>';
      });
      if (hl !== htmlList) { htmlList = hl; list.innerHTML = hl; list.classList.toggle('one', tab === 1); }
      const total = s[0] + s[1] + s[2] + s[3];
      const hf = total === 0 && !live.length ? 'The yard is empty. Tip salvage there with the hauler and it becomes building material.'
        : tab === 0 ? 'Chips show have / need; a green key means you can build it. ' + (onBuilder() ? 'Pick one, then place it with Space.' : 'Switch to the Builder (Tab) to place structures.')
        : 'Chips show have / need. Upgrades take effect at once and last for the rest of the game.';
      if (hf !== htmlFoot) { htmlFoot = hf; foot.textContent = hf; }
      tabs.forEach((t, i) => t.setAttribute('aria-selected', String(i === tab)));
    }
    function setOpen(v: boolean, t = tab) {
      if (v === open && t === tab) return;
      open = v; tab = t; panel.hidden = !v; if (v) refresh(); else (document.activeElement as HTMLElement | null)?.blur?.();
    }
    function pick(i: number) {
      if (tab === 0) {
        const d = CATALOGUE[i]; if (!d) return;
        if (!afford(d.cost)) { ctx.toast('Not enough salvage for the ' + d.name.toLowerCase() + ': needs ' + lacking(d.cost) + '.'); return; }
        choose(d); setOpen(false);
        if (!onBuilder()) ctx.toast(d.name + ' chosen. Switch to the Builder (Tab) to place it.');
      } else { const u = UPGRADES[i]; if (u) buyUpgrade(u); }
    }
    list.addEventListener('click', e => { const b = (e.target as HTMLElement).closest('.bd-item') as HTMLElement | null; if (b) { pick(Number(b.dataset.i)); b.blur(); } });
    tabs.forEach((t, i) => t.addEventListener('click', () => { setOpen(true, i); t.blur(); }));
    panel.querySelector('.bd-close')!.addEventListener('click', () => setOpen(false));
    addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (e.code === 'KeyB') setOpen(!open, 0);
      else if (e.code === 'Escape') { if (open) setOpen(false); else if (sel) choose(null); }
      else if (!open) return;
      else if (e.code === 'KeyU') setOpen(true, 1 - tab);
      else if (/^Digit\d$/.test(e.code)) { const d = Number(e.code.slice(5)); pick(d === 0 ? 9 : d - 1); }
    });
    return { refresh, setOpen, isOpen: () => open, tab: () => tab, pick, tick(dt: number) { if (open && (uiT += dt) >= 0.3) { uiT = 0; refresh(); } }, panel };
  }

  // ---- the frame
  let fieldT = 0, statT = 0, seatI = 0, costMs = 0, errors = 0;
  function update(rawDt: number) {
    const t0 = performance.now(), dt = clamp(rawDt, 0, 0.1);
    applyUpgrades();
    let changed = false;
    for (const l of live) {
      l.rec.age += dt;
      if (l.anim < 1) { // goes up from the ground with a small overshoot
        l.anim = Math.min(1, l.anim + dt / B.assemble);
        const t = l.anim, e = 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);
        l.group.scale.set(0.85 + 0.15 * Math.min(1, t * 3), Math.max(0.02, e), 0.85 + 0.15 * Math.min(1, t * 3));
        if (Math.random() < dt * 14) ctx.spawnDust(l.rec.x, l.y + 0.3, l.rec.z, 1, l.def.radius * 2);
        if (l.anim >= 1) { l.group.scale.set(1, 1, 1); changed = true; }
      }
    }
    // one structure a frame is put back on the ground, in case the ground under it has been dug or filled
    if (live.length) {
      const l = live[seatI++ % live.length], y = seatY(l.def, l.rec.x, l.rec.z, l.rec.a);
      if (Math.abs(y - l.y) > 0.01) l.y = y;
      l.group.position.y += (l.y - l.group.position.y) * 0.5;
      if (l.def.site === 'water' && l.anim >= 1) l.group.scale.y = clamp((Math.max(0, num(ctx.waterAt(l.rec.x, l.rec.z))) + 0.45) / 0.7, 1, 2.6); // a weir is as tall as the water it sits in
    }
    // solid structures nudge machines out rather than letting them drive through
    for (const m of S.machines) for (const l of live) {
      if (!l.def.block) continue;
      const dx = m.x - l.rec.x, dz = m.z - l.rec.z, lim = l.def.block + 1.9; if (Math.abs(dx) >= lim || Math.abs(dz) >= lim) continue;
      const d = Math.hypot(dx, dz) || 0.01; if (d < lim) { m.x = l.rec.x + dx / d * lim; m.z = l.rec.z + dz / d * lim; m.v *= 0.9; }
    }
    if (changed || (fieldT += dt) >= B.fieldEvery) { fieldT = 0; rebuildFields(); }
    if ((statT += dt) >= 1) { statT = 0; writeStats(); for (const rec of save.placed) rec.age = Math.round(rec.age * 10) / 10; }
    ui.tick(dt);
    costMs += (performance.now() - t0 - costMs) * 0.05;
  }

  return {
    name: 'build', weight: 0.15, score,
    parts: () => [
      { label: 'Kinds of structure built', share: B.scoreTypeShare, value: Math.min(1, num(ctx.stats.structureTypes) / B.scoreTypes), todo: `Build ${B.scoreTypes} different kinds from the build menu (B). You have ${num(ctx.stats.structureTypes)}.` },
      { label: 'Structures built', share: 1 - B.scoreTypeShare, value: Math.min(1, live.length / B.scoreTotal), todo: `Build ${B.scoreTotal} structures in all. You have ${live.length}.` },
    ],
    update(dt: number) {
      if (errors >= 20) return;
      try { update(dt); } catch (err) { if (++errors === 1 || errors === 20) console.error('build: error in update' + (errors === 20 ? ', stopping' : ''), err); }
    },
    // for the console and for tests: window.game.systems.find(s => s.name === 'build').debug
    debug: { B, CATALOGUE, UPGRADES, save, live, judge, place, choose, buyUpgrade, soilBonus, moistBonus, ui, selected: () => sel, reason: () => reason, aim: () => [aimX, aimZ], cost: () => costMs, rebuildFields, applyUpgrades },
  } as System;
}
