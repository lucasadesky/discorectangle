// Buildings as structures. Every building is a kit of columns, wall panels, edge beams and
// floor-slab cells. A piece stands only while something under it stands; a whole floor fails
// once too few of its columns and walls are left, and everything above comes down. Loose
// pieces fall as simple rigid bodies (boxes that tumble, bounce, shatter and go to sleep),
// then settle into salvage loads of the matching kind.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { T } from './tuning';
import { FLOOR_H, rng, type State, type Building } from './state';
import { KINDS, CONCRETE, STEEL, GLASS, TIMBER, chunkGeometry, CHUNK_HALF } from './salvage';

const COL = 0.45, SLAB = 0.3, WALL = 0.25, STOREY = FLOOR_H - SLAB;
const P_COL = 0, P_PANEL = 1, P_BEAM = 2, P_SLAB = 3, P_ROOF = 4;
const M_BOX = 0, M_PANEL = 1, M_LIT = 2, M_DOOR = 3, M_CYL = 4, M_CHUNK = 5;
const WALLS = ['#b9b3a6', '#a39a8d', '#8f959a', '#b59f8c', '#9a8f86', '#c2bba9'];
// frame type by height: 0 timber (low), 1 concrete (mid), 2 steel (tall)
const FRAME = [
  { col: '#7a5a40', colKind: TIMBER, slab: '#8a6b4f', slabKind: TIMBER, beam: '#6d5138', beamKind: TIMBER },
  { col: '#8d8b85', colKind: CONCRETE, slab: '#8d8b85', slabKind: CONCRETE, beam: '#77746e', beamKind: STEEL },
  { col: '#6b4a3a', colKind: STEEL, slab: '#8d8b85', slabKind: CONCRETE, beam: '#5e5148', beamKind: STEEL },
];
export const frameOf = (b: Building) => b.floors <= 3 ? 0 : b.floors <= 5 ? 1 : 2;
export const FRAME_NAMES = ['timber-framed', 'concrete-framed', 'steel-framed'];

interface Piece {
  rec: Rec; type: number; f: number; mesh: number; slot: number; color: string;
  x: number; y: number; z: number; ry: number; sx: number; sy: number; sz: number;
  hx: number; hy: number; hz: number;       // world-aligned half extents while standing
  kind: number; mass: number; hp: number; w: number;
  state: number;                            // 0 standing, 1 loose (a body), 2 gone
  ground: boolean; deps: Piece[]; sup: boolean; load: number;
}
interface Rec {
  b: Building; base: number;                // height of the lot pad the building stands on
  pieces: Piece[]; nx: number; nz: number; bw: number; bd: number; F: number;
  slabs: Piece[]; support: Piece[][]; floorW: number[];
  failed: number;                           // lowest floor that has failed (= floors still standing)
  standing: number; live: number; awake: number; danger: number;
  acc: number[]; unit: number[]; mass: number[]; dirty: boolean; check: boolean; flushed: boolean;
}
interface Body {
  p: Piece | null; rec: Rec; mesh: number; slot: number;
  x: number; y: number; z: number; vx: number; vy: number; vz: number; q: THREE.Quaternion; wx: number; wy: number; wz: number;
  hx: number; hy: number; hz: number; sx: number; sy: number; sz: number;
  kind: number; mass: number; vol: number;
  state: number;                            // 0 falling, 1 asleep on a standing slab, 2 at rest on the ground
  t: number; still: number; s: number; on: Piece | null; piled: boolean; paid: boolean;
}

export interface Env {
  groundY(x: number, z: number): number;
  spawnDust(x: number, y: number, z: number, n: number, spread: number): void;
  spawnDebris(x: number, y: number, z: number, n: number, spread?: number): void;
  /** Put one salvage load on the building's lot, near (x, z). quiet: restoring a save, no fanfare. */
  addSalvage(b: Building, kind: number, x: number, z: number, quiet: boolean): void;
  floorDown(b: Building): void;
  collapsed(b: Building, floors: number, pieces: number): void;
}

function paint(g: THREE.BufferGeometry, color: string) {
  const n = g.attributes.position.count, col = new Float32Array(n * 3), c = new THREE.Color(color);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
}
/** One wall bay, 1 x 1 x 1 (scaled to the bay): sill, lintel, three piers and two recessed panes. */
function panelGeometry(glass: string, door = false) {
  const parts: THREE.BufferGeometry[] = [];
  const add = (w: number, h: number, d: number, x: number, y: number, z: number, color = '#ffffff') => { const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); paint(g, color); parts.push(g); };
  if (door) {
    add(1, 0.2, 1, 0, 0.4, 0); add(0.26, 0.8, 1, -0.37, -0.1, 0); add(0.26, 0.8, 1, 0.37, -0.1, 0);
    add(0.48, 0.8, 0.45, 0, -0.1, 0, '#4d5660'); add(0.2, 0.3, 0.6, 0, 0.05, 0, glass);
    add(0.8, 0.045, 4.6, 0, 0.33, 2.2, '#b9b7b0');                    // canopy over the door
  } else {
    add(1, 0.28, 1, 0, -0.36, 0); add(1, 0.14, 1, 0, 0.43, 0);
    for (const x of [-0.46, 0, 0.46]) add(0.08, 0.58, 1, x, 0.07, 0);
    for (const x of [-0.23, 0.23]) { add(0.38, 0.58, 0.3, x, 0.07, 0, glass); add(0.38, 0.03, 0.55, x, 0.1, 0, '#70777d'); add(0.025, 0.58, 0.55, x, 0.07, 0, '#70777d'); }
    add(0.96, 0.035, 1.7, 0, -0.215, 0, '#d9d6cc');                    // sill
  }
  return mergeGeometries(parts, false)!;
}

const PX0 = -75, PZ0 = -62, PC = 1.5, PW = 100, PH = 84;   // debris-heap height grid over the city block
const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _v = new THREE.Vector3(), _up = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _col = new THREE.Color(), ID = new THREE.Quaternion(), YAXIS = new THREE.Vector3(0, 1, 0);
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const rnd = () => Math.random() - 0.5;
const S_lotY = (S: State, b: Building) => S.lots[b.lot]?.y ?? 0;

export class Collapse {
  /** Where the jaw meets structure, set by aim(). */
  hit = { x: 0, y: 0, z: 0, t: 0 };
  /** Counters for tuning and tests. */
  stats = { pieces: 0, detached: 0, broken: 0, crumbled: 0, awake: 0, peakAwake: 0, bodies: 0, lastMs: 0, peakMs: 0 };
  private recs: Rec[] = []; private byId = new Map<number, Rec>();
  private meshes: THREE.InstancedMesh[] = []; private touched: boolean[] = [];
  private bodies: Body[] = []; private free: number[][] = [[], [], [], []];
  private pile = new Float32Array(PW * PH); private pileLive = false;
  private shake = 0; private awake = 0;
  private queue: { t: number; b: Building }[] = [];
  private cand: Piece[] = [];

  constructor(scene: THREE.Scene, private S: State, private env: Env) {
    const counts = [0, 0, 0, 0, 0];
    for (const b of S.buildings) { const rec = this.generate(b, counts); this.recs.push(rec); this.byId.set(b.id, rec); }
    const boxMat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 }), panelMat = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, vertexColors: true });
    const geos = [new THREE.BoxGeometry(1, 1, 1), panelGeometry('#5a7686'), panelGeometry('#f3cf7c'), panelGeometry('#5a7686', true), new THREE.CylinderGeometry(1, 1, 1, 18)];
    const inst = (geo: THREE.BufferGeometry, mat: THREE.Material, n: number) => {
      const m = new THREE.InstancedMesh(geo, mat, Math.max(1, n)); m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
      for (let i = 0; i < m.count; i++) { m.setMatrixAt(i, ZERO); m.setColorAt(i, _col.set('#ffffff')); }
      scene.add(m); this.meshes.push(m); this.touched.push(true); return m;
    };
    geos.forEach((g, i) => inst(g, i === M_PANEL || i === M_LIT || i === M_DOOR ? panelMat : boxMat, counts[i]));
    for (let k = 0; k < 4; k++) {
      inst(chunkGeometry(k), new THREE.MeshStandardMaterial({ color: KINDS[k].color, flatShading: true, roughness: k === GLASS ? 0.35 : 0.9, metalness: k === STEEL ? 0.25 : 0 }), T.maxChunks);
      for (let i = T.maxChunks - 1; i >= 0; i--) this.free[k].push(i);
    }
    let total = 0;
    for (const rec of this.recs) { this.restore(rec); total += rec.b.quota.reduce((n, q) => n + q, 0); this.stats.pieces += rec.pieces.length; }
    S.totalSalvage = total;
    this.upload();
  }

  // ---- building the kit of parts
  private generate(b: Building, counts: number[]): Rec {
    const nx = Math.max(2, Math.round(b.w / 3.2)), nz = Math.max(2, Math.round(b.d / 3.2)), bw = b.w / nx, bd = b.d / nz, F = b.floors;
    const fr = FRAME[frameOf(b)], style = frameOf(b), wall = WALLS[(b.tint * WALLS.length) | 0], r = rng(b.id * 17 + 3);
    const BASE = S_lotY(this.S, b);
    const rec: Rec = { b, base: BASE, pieces: [], nx, nz, bw, bd, F, slabs: [], support: [], floorW: [], failed: F, standing: 0, live: 0, awake: 0, danger: 0, acc: [0, 0, 0, 0], unit: [0, 0, 0, 0], mass: [0, 0, 0, 0], dirty: false, check: false, flushed: false };
    const mk = (type: number, f: number, mesh: number, x: number, y: number, z: number, ry: number, sx: number, sy: number, sz: number, kind: number, color: string, hp: number, w: number, deps: Piece[], ground = false): Piece => {
      const turned = Math.abs(Math.sin(ry)) > 0.5;
      const p: Piece = { rec, type, f, mesh, slot: counts[mesh]++, color, x, y, z, ry, sx, sy, sz, hx: (turned ? sz : sx) / 2, hy: sy / 2, hz: (turned ? sx : sz) / 2, kind, mass: sx * sy * sz, hp, w, state: 0, ground, deps, sup: true, load: 0 };
      rec.pieces.push(p); rec.mass[kind] += p.mass; return p;
    };
    const x0 = b.x - b.w / 2, z0 = b.z - b.d / 2;
    let cols: Piece[][] = [], below: Piece[][] = [], slabsBelow: (Piece | undefined)[][] = [], lastPanels: Piece[] = [], lastBeams: Piece[] = [];
    for (let f = 0; f < F; f++) {
      const y0 = BASE + f * FLOOR_H, sup: Piece[] = []; rec.support.push(sup);
      // columns on every grid line crossing
      cols = [];
      for (let i = 0; i <= nx; i++) {
        cols.push([]);
        for (let j = 0; j <= nz; j++) {
          const deps: Piece[] = [];
          if (f > 0) { deps.push(below[i][j]); for (const ci of [i - 1, i]) for (const cj of [j - 1, j]) { const s = slabsBelow[ci]?.[cj]; if (s) deps.push(s); } }
          const c = mk(P_COL, f, M_BOX, x0 + i * bw, y0 + STOREY / 2, z0 + j * bd, 0, COL, STOREY, COL, fr.colKind, fr.col, T.columnHp, 2, deps, f === 0);
          cols[i].push(c); sup.push(c);
        }
      }
      // wall panels and edge beams, bay by bay around the perimeter. Order: north, south, west, east.
      const panels: Piece[] = [], beams: Piece[] = [], sides: [number, number, number, number, number, Piece, Piece, number][] = [];
      for (let i = 0; i < nx; i++) { sides.push([x0 + (i + .5) * bw, z0, Math.PI, bw, i, cols[i][0], cols[i + 1][0], 0]); }
      for (let i = 0; i < nx; i++) { sides.push([x0 + (i + .5) * bw, z0 + b.d, 0, bw, i, cols[i][nz], cols[i + 1][nz], 1]); }
      for (let j = 0; j < nz; j++) { sides.push([x0, z0 + (j + .5) * bd, -Math.PI / 2, bd, j, cols[0][j], cols[0][j + 1], 2]); }
      for (let j = 0; j < nz; j++) { sides.push([x0 + b.w, z0 + (j + .5) * bd, Math.PI / 2, bd, j, cols[nx][j], cols[nx][j + 1], 3]); }
      sides.forEach(([x, z, ry, len, n, ca, cb, side], k) => {
        const glassy = style === 2 || (style === 1 ? (n + f + side) % 2 === 0 : (n + f + side) % 3 === 0);
        const door = f === 0 && side === 1 && n === (nx >> 1);
        const deps = [ca, cb]; if (f > 0) deps.push(lastPanels[k]);
        const pn = mk(P_PANEL, f, door ? M_DOOR : r() < 0.2 ? M_LIT : M_PANEL, x, y0 + STOREY / 2, z, ry, len - COL, STOREY, WALL, glassy ? GLASS : CONCRETE, wall, 1, 1, deps, f === 0);
        panels.push(pn); sup.push(pn);
        beams.push(mk(P_BEAM, f, M_BOX, x, y0 + STOREY + SLAB / 2, z, ry, len + 0.5, SLAB + 0.04, 0.5, fr.beamKind, fr.beam, 1, 0, [ca, cb, pn]));
      });
      // floor slab, one cell per bay
      const slabs: Piece[][] = [];
      for (let i = 0; i < nx; i++) {
        slabs.push([]);
        for (let j = 0; j < nz; j++) {
          const deps = [cols[i][j], cols[i + 1][j], cols[i][j + 1], cols[i + 1][j + 1]];
          if (j === 0) deps.push(panels[i]); if (j === nz - 1) deps.push(panels[nx + i]);
          if (i === 0) deps.push(panels[2 * nx + j]); if (i === nx - 1) deps.push(panels[2 * nx + nz + j]);
          const s = mk(P_SLAB, f, M_BOX, x0 + (i + .5) * bw, y0 + STOREY + SLAB / 2, z0 + (j + .5) * bd, 0, bw, SLAB, bd, fr.slabKind, fr.slab, T.slabHp, 0, deps);
          slabs[i].push(s); rec.slabs.push(s);
        }
      }
      rec.floorW.push(sup.reduce((n, p) => n + p.w, 0));
      below = cols; slabsBelow = slabs; lastPanels = panels; lastBeams = beams;
    }
    // roof: parapet on the top beams, plant and maybe a water tank on the top slab
    const yr = BASE + F * FLOOR_H, top = (x: number, z: number) => slabsBelow[Math.min(nx - 1, Math.max(0, Math.floor((x - x0) / bw)))][Math.min(nz - 1, Math.max(0, Math.floor((z - z0) / bd)))]!;
    lastBeams.forEach(bm => mk(P_ROOF, F, M_BOX, bm.x, yr + 0.3, bm.z, bm.ry, bm.sx - 0.2, 0.6, 0.3, CONCRETE, '#77746e', 1, 0, [bm]));
    for (let i = 0; i < 2; i++) { const x = b.x + (r() - .5) * (b.w - 3.5), z = b.z + (r() - .5) * (b.d - 3.5); mk(P_ROOF, F, M_BOX, x, yr + 0.45, z, 0, 1.8, 0.9, 1.3, STEEL, '#5b6064', 1, 0, [top(x, z)]); }
    if (r() < 0.6) { const x = b.x + (r() - .5) * (b.w - 4), z = b.z + (r() - .5) * (b.d - 4); mk(P_ROOF, F, M_CYL, x, yr + 0.95, z, 0, 1, 1.9, 1, TIMBER, '#8a6b4f', 1, 0, [top(x, z)]); }
    rec.standing = rec.pieces.length;
    return rec;
  }

  /** Bring a building in line with its saved state, and work out its salvage quota. */
  private restore(rec: Rec) {
    const b = rec.b, n = rec.pieces.length;
    if (!b.quota || b.quota.length !== 4) {
      const N = Math.max(1, Math.round(b.floors * T.salvagePerFloor)), mix = T.salvageMix[frameOf(b)].map((w, k) => rec.mass[k] > 0 ? w : 0), sum = mix.reduce((a, c) => a + c, 0) || 1;
      const raw = mix.map(w => w / sum * N), q = raw.map(v => v > 0 ? 1 : 0);
      let left = N - q.reduce((a, c) => a + c, 0);
      while (left < 0) { let k = 0; for (let i = 1; i < 4; i++) if (q[i] > 0 && (q[k] === 0 || raw[i] < raw[k])) k = i; q[k] = 0; left++; }
      while (left-- > 0) { let k = 0; for (let i = 1; i < 4; i++) if (raw[i] - q[i] > raw[k] - q[k]) k = i; q[k]++; }
      b.quota = q;
    }
    b.spawned ??= [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) rec.unit[k] = b.quota[k] > 0 ? rec.mass[k] / b.quota[k] : Infinity;
    let ok = false;
    if (b.gone) try {
      const s = atob(b.gone);
      if (s.length === Math.ceil(n / 8)) { ok = true; for (let i = 0; i < n; i++) if (s.charCodeAt(i >> 3) & (1 << (i & 7))) this.drop(rec.pieces[i]); }
    } catch { /* unreadable: fall back to the floor count */ }
    if (!ok && b.left < b.floors) for (const p of rec.pieces) if (p.f >= b.left) this.drop(p);
    this.settle(rec, true);
    b.left = rec.failed;
    for (const p of rec.pieces) if (p.state === 0) this.place(p);
    // anything that was mid-air when the game was saved turns up as salvage on the lot
    const lost = [0, 0, 0, 0]; for (const p of rec.pieces) if (p.state !== 0) lost[p.kind] += p.mass;
    for (let k = 0; k < 4; k++) while (b.spawned[k] < b.quota[k] && lost[k] - b.spawned[k] * rec.unit[k] >= rec.unit[k] * 0.999) this.spawn(rec, k, b.x + rnd() * b.w, b.z + rnd() * b.d, true);
    if (b.left === 0) this.flush(rec, true);
    rec.dirty = true;
  }
  private drop(p: Piece) { if (p.state === 0) { p.state = 2; p.rec.standing--; } }
  private place(p: Piece) {
    const m = this.meshes[p.mesh];
    m.setMatrixAt(p.slot, _m.compose(_p.set(p.x, p.y, p.z), _q.setFromAxisAngle(YAXIS, p.ry), _s.set(p.sx, p.sy, p.sz)));
    m.setColorAt(p.slot, _col.set(p.color)); this.touched[p.mesh] = true;
  }
  private upload() {
    this.meshes.forEach((m, i) => { if (!this.touched[i]) return; this.touched[i] = false; m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; });
  }
  private encode(rec: Rec) {
    const n = rec.pieces.length, bytes = new Uint8Array(Math.ceil(n / 8));
    for (let i = 0; i < n; i++) if (rec.pieces[i].state !== 0) bytes[i >> 3] |= 1 << (i & 7);
    let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }

  // ---- salvage bookkeeping
  private spawn(rec: Rec, kind: number, x: number, z: number, quiet = false) { rec.b.spawned[kind]++; this.env.addSalvage(rec.b, kind, x, z, quiet); }
  private credit(rec: Rec, kind: number, mass: number, x: number, z: number) {
    rec.acc[kind] += mass;
    while (rec.acc[kind] >= rec.unit[kind] * 0.999 && rec.b.spawned[kind] < rec.b.quota[kind]) { rec.acc[kind] -= rec.unit[kind]; this.spawn(rec, kind, x, z); }
  }
  /** Once a building is fully down and still, whatever salvage it still owes appears on the lot. */
  private flush(rec: Rec, quiet = false) {
    const b = rec.b; rec.flushed = true;
    for (let k = 0; k < 4; k++) while (b.spawned[k] < b.quota[k]) this.spawn(rec, k, b.x + rnd() * b.w, b.z + rnd() * b.d, quiet);
  }
  /** True while a building still has debris moving or settling, so its lot should not heal yet. */
  busy(buildingId: number) { const rec = this.byId.get(buildingId); return !!rec && (rec.live > 0 || (rec.b.left === 0 && !rec.flushed)); }
  /** Height of the tallest standing piece above the lot surface. */
  topOf(b: Building) { const rec = this.byId.get(b.id); let top = -1e9; if (rec) for (const p of rec.pieces) if (p.state === 0 && p.y + p.hy > top) top = p.y + p.hy; return rec ? Math.max(0, top - rec.base) : 0; }
  /** Height of the ground a building stands on (its lot's pad). */
  baseOf(b: Building) { return this.byId.get(b.id)?.base ?? 0; }
  standingPieces(b: Building) { return this.byId.get(b.id)?.standing ?? 0; }
  takeShake() { const s = this.shake; this.shake = 0; return s; }

  // ---- the crusher jaw
  /** Walk a level ray out from (ox, oz) at height y and find where the jaw first meets standing structure. */
  aim(ox: number, oz: number, dx: number, dz: number, y: number, reach: number): boolean {
    const cand = this.cand; cand.length = 0;
    for (const rec of this.recs) {
      const b = rec.b; if (rec.standing === 0 || Math.abs(ox - b.x) > b.w / 2 + reach + 1 || Math.abs(oz - b.z) > b.d / 2 + reach + 1) continue;
      for (const p of rec.pieces) if (p.state === 0 && Math.abs(p.y - y) < p.hy + 0.35) cand.push(p);
    }
    if (!cand.length) return false;
    for (let t = 1.8; t <= reach; t += 0.2) {
      const px = ox + dx * t, pz = oz + dz * t;
      for (const p of cand) if (Math.abs(px - p.x) < p.hx + 0.3 && Math.abs(pz - p.z) < p.hz + 0.3) { this.hit.x = px; this.hit.y = y; this.hit.z = pz; this.hit.t = t; return true; }
    }
    return false;
  }
  /** Bite at a point: damages the nearest few pieces; cut pieces are torn out towards (fromX, fromZ). Returns pieces hit. */
  bite(x: number, y: number, z: number, fromX: number, fromZ: number): number {
    const R = T.biteRadius, hits: { p: Piece; d: number }[] = [];
    for (const rec of this.recs) {
      const b = rec.b; if (rec.standing === 0 || Math.abs(x - b.x) > b.w / 2 + R + 1 || Math.abs(z - b.z) > b.d / 2 + R + 1) continue;
      for (const p of rec.pieces) {
        if (p.state !== 0) continue;
        const ax = Math.max(0, Math.abs(x - p.x) - p.hx), ay = Math.max(0, Math.abs(y - p.y) - p.hy), az = Math.max(0, Math.abs(z - p.z) - p.hz), d = ax * ax + ay * ay + az * az;
        if (d < R * R) hits.push({ p, d });
      }
    }
    hits.sort((a, b) => a.d - b.d); hits.length = Math.min(hits.length, T.bitePieces);
    for (const { p } of hits) {
      if (--p.hp > 0) continue;
      const ux = fromX - p.x, uz = fromZ - p.z, l = Math.hypot(ux, uz) || 1;
      this.detach(p, ux / l * 3 + rnd() * 1.5, 1.2 + Math.random() * 1.6, uz / l * 3 + rnd() * 1.5, 2.5); p.rec.check = true;
    }
    for (const rec of this.recs) if (rec.check) this.settle(rec);
    return hits.length;
  }

  /** What the wrecking ball met on its last strike(). (nx, ny, nz) and depth push it out of structure that is still standing. */
  contact = { touched: 0, damaged: 0, broken: 0, nx: 0, ny: 0, nz: 0, depth: 0 };
  /** A heavy ball of radius r at (x, y, z) moving at (vx, vy, vz). Pieces it touches take damage in proportion to how fast it is
   *  closing on them (nothing below T.ballMinSpeed); pieces knocked out fly off with part of its velocity. */
  strike(x: number, y: number, z: number, r: number, vx: number, vy: number, vz: number) {
    const c = this.contact, speed = Math.hypot(vx, vy, vz) || 1e-6, hits: { p: Piece; d: number; nx: number; ny: number; nz: number }[] = [];
    c.touched = c.damaged = c.broken = 0; c.depth = 0; const R = r + T.ballSplash;
    for (const rec of this.recs) {
      const b = rec.b; if (rec.standing === 0 || Math.abs(x - b.x) > b.w / 2 + R + 1 || Math.abs(z - b.z) > b.d / 2 + R + 1) continue;
      for (const p of rec.pieces) {
        if (p.state !== 0) continue;
        const dx = x - Math.min(p.x + p.hx, Math.max(p.x - p.hx, x)), dy = y - Math.min(p.y + p.hy, Math.max(p.y - p.hy, y)), dz = z - Math.min(p.z + p.hz, Math.max(p.z - p.hz, z)), d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= R * R) continue;
        const d = Math.sqrt(d2); if (d < r) c.touched++;
        if (d > 1e-4) hits.push({ p, d, nx: dx / d, ny: dy / d, nz: dz / d }); else hits.push({ p, d: 0, nx: -vx / speed, ny: -vy / speed, nz: -vz / speed });
      }
    }
    if (!hits.length) return c;
    hits.sort((a, b) => a.d - b.d);
    for (let i = 0; i < hits.length && c.damaged < T.ballPieces; i++) {
      const h = hits[i], p = h.p, closing = -(vx * h.nx + vy * h.ny + vz * h.nz);
      if (closing < T.ballMinSpeed) continue;
      c.damaged++; p.hp -= Math.max(1, Math.round(closing * T.ballDamage * T.ballMass));
      if (p.hp > 0) continue;
      const f = T.ballFling; c.broken++; p.rec.check = true;
      this.detach(p, vx * f + rnd() * 3, Math.max(0, vy * f) + 1 + Math.random() * 2.5, vz * f + rnd() * 3, 4);
    }
    if (c.damaged) this.shake += (0.12 + c.damaged * 0.05) * T.ballMass;
    for (const rec of this.recs) if (rec.check) this.settle(rec);
    for (const h of hits) if (h.p.state === 0 && r - h.d > c.depth) { c.depth = r - h.d; c.nx = h.nx; c.ny = h.ny; c.nz = h.nz; }
    return c;
  }

  // ---- support
  private settle(rec: Rec, quiet = false) {
    rec.check = false;
    const before = rec.failed; let n = 0;
    for (const p of rec.pieces) {
      if (p.state !== 0) { p.sup = false; continue; }
      let s = p.ground; if (!s) for (const d of p.deps) if (d.state === 0 && d.sup) { s = true; break; }
      p.sup = s;
    }
    for (const p of rec.pieces) if (p.state === 0 && !p.sup) { this.detach(p, rnd() * 0.8, 0, rnd() * 0.8, 0.9, quiet); n++; }
    for (let f = 0; f < rec.failed; f++) {
      let w = 0; for (const p of rec.support[f]) if (p.state === 0) w += p.w;
      if (w < T.supportThreshold * rec.floorW[f]) { n += this.fail(rec, f, quiet); break; }
    }
    if (rec.failed < before) {
      rec.b.left = rec.failed;
      if (!quiet) { for (let i = 0; i < before - rec.failed; i++) this.queue.push({ t: i * 0.14, b: rec.b }); this.env.collapsed(rec.b, before - rec.failed, n); }
    }
    if (!quiet && n > 10) rec.danger = Math.max(rec.danger, 2.5);
  }
  /** Floor f can no longer carry the building: it and everything above let go, leaning towards the weakened side. */
  private fail(rec: Rec, f: number, quiet: boolean): number {
    const b = rec.b, BASE = rec.base, yf = BASE + f * FLOOR_H; let lx = 0, lz = 0, n = 0;
    for (const p of rec.support[f]) if (p.state !== 0) { lx += (p.x - b.x) * p.w; lz += (p.z - b.z) * p.w; }
    let l = Math.hypot(lx, lz); if (l < 0.5) { const a = Math.random() * 6.283; lx = Math.cos(a); lz = Math.sin(a); l = 1; }
    lx /= l; lz /= l;
    for (const p of rec.pieces) {
      if (p.state !== 0 || p.f < f) continue;
      const h = Math.max(0, p.y - yf), lat = Math.min(5, T.topple * h) * (0.6 + Math.random() * 0.6);
      const ex = (p.x - b.x) / (b.w / 2), ez = (p.z - b.z) / (b.d / 2), edge = Math.max(Math.abs(ex), Math.abs(ez)) > 0.92 ? 0.3 + Math.random() * 1.1 : 0;
      const ox = Math.abs(ex) >= Math.abs(ez) ? Math.sign(ex) * edge : 0, oz = Math.abs(ex) >= Math.abs(ez) ? 0 : Math.sign(ez) * edge;
      this.detach(p, lx * lat + ox + rnd() * 0.4, -Math.random() * 0.6, lz * lat + oz + rnd() * 0.4, 0.12 + Math.min(0.5, h * 0.03), quiet); n++;   // the block stays together until it lands
    }
    rec.failed = f;
    if (!quiet) {
      this.env.spawnDust(b.x, yf + 1, b.z, 26, Math.max(b.w, b.d)); this.env.spawnDust(b.x, BASE + 0.5, b.z, 20, Math.max(b.w, b.d) + 3);
      this.shake += 0.25 + n * 0.004;
    }
    return n;
  }

  private detach(p: Piece, vx: number, vy: number, vz: number, spin: number, quiet = false) {
    if (p.state !== 0) return;
    const rec = p.rec; p.state = 1; rec.standing--; rec.dirty = true;
    if (p.type === P_SLAB) for (const o of this.bodies) if (o.on === p) { o.on = null; o.state = 0; o.still = 0; }
    if (quiet) { p.state = 2; return; }
    this.stats.detached++;
    if (this.awake >= T.maxBodies) {   // over budget: crumble where it stands
      p.state = 2; this.meshes[p.mesh].setMatrixAt(p.slot, ZERO); this.touched[p.mesh] = true; this.stats.crumbled++;
      this.credit(rec, p.kind, p.mass, p.x, p.z); if (Math.random() < 0.3) this.env.spawnDust(p.x, p.y, p.z, 1, 2);
      return;
    }
    this.awake++; rec.live++;
    this.bodies.push({
      p, rec, mesh: p.mesh, slot: p.slot, x: p.x, y: p.y, z: p.z, vx, vy, vz, q: new THREE.Quaternion().setFromAxisAngle(YAXIS, p.ry),
      wx: rnd() * 2 * spin, wy: rnd() * spin, wz: rnd() * 2 * spin, hx: p.sx / 2, hy: p.sy / 2, hz: p.sz / 2, sx: p.sx, sy: p.sy, sz: p.sz,
      kind: p.kind, mass: p.mass, vol: p.mass, state: 0, t: 0, still: 0, s: 1, on: null, piled: false, paid: false,
    });
  }

  // ---- heap height, so debris stacks instead of lying in one plane
  private pileAt(x: number, z: number) {
    const fx = (x - PX0) / PC - 0.5, fz = (z - PZ0) / PC - 0.5, ix = Math.floor(fx), iz = Math.floor(fz);
    if (ix < 0 || iz < 0 || ix >= PW - 1 || iz >= PH - 1) return 0;
    const tx = fx - ix, tz = fz - iz, i = iz * PW + ix, g = this.pile;
    return (g[i] * (1 - tx) + g[i + 1] * tx) * (1 - tz) + (g[i + PW] * (1 - tx) + g[i + PW + 1] * tx) * tz;
  }
  private addPile(x: number, z: number, vol: number) {
    const ix = Math.floor((x - PX0) / PC), iz = Math.floor((z - PZ0) / PC); if (ix < 1 || iz < 1 || ix >= PW - 1 || iz >= PH - 1) return;
    const add = vol * T.pileBulk / (4 * PC * PC), g = this.pile; this.pileLive = true;
    for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) { const i = (iz + a) * PW + ix + c; g[i] = Math.min(T.pileMax, g[i] + add * (a === 0 && c === 0 ? 1 : a === 0 || c === 0 ? 0.5 : 0.25)); }
  }
  /** The standing slab cell a body would land on, if it is inside a building and above one. */
  private slabUnder(rec: Rec, x: number, z: number, y: number): Piece | null {
    const b = rec.b, lx = x - b.x + b.w / 2, lz = z - b.z + b.d / 2;
    if (rec.failed === 0 || lx < 0.3 || lz < 0.3 || lx > b.w - 0.3 || lz > b.d - 0.3) return null;
    const ci = Math.min(rec.nx - 1, Math.floor(lx / rec.bw)), cj = Math.min(rec.nz - 1, Math.floor(lz / rec.bd)), per = rec.nx * rec.nz;
    for (let f = Math.min(rec.failed, rec.F) - 1; f >= 0; f--) { const s = rec.slabs[f * per + ci * rec.nz + cj]; if (s.state === 0 && s.y + SLAB / 2 <= y + 0.25) return s; }
    return null;
  }

  private write(o: Body) {
    this.meshes[o.mesh].setMatrixAt(o.slot, _m.compose(_p.set(o.x, o.y, o.z), o.q, _s.set(o.sx * o.s, o.sy * o.s, o.sz * o.s))); this.touched[o.mesh] = true;
  }
  private remove(i: number) {
    const o = this.bodies[i], last = this.bodies.pop()!; if (last !== o) this.bodies[i] = last;
    this.meshes[o.mesh].setMatrixAt(o.slot, ZERO); this.touched[o.mesh] = true; o.rec.live--;
    if (o.p) o.p.state = 2; else this.free[o.kind].push(o.slot);
  }
  /** Turn the box's flattest face towards the ground by the fraction k. Returns nothing; changes o.q. */
  private flatten(o: Body, k: number) {
    const q = o.q, ax = 2 * (q.x * q.y + q.w * q.z), ay = 1 - 2 * (q.x * q.x + q.z * q.z), az = 2 * (q.y * q.z - q.w * q.x);
    const sx = Math.abs(ax) / o.hx, sy = Math.abs(ay) / o.hy, sz = Math.abs(az) / o.hz;
    if (sx >= sy && sx >= sz) _v.set(1, 0, 0); else if (sy >= sz) _v.set(0, 1, 0); else _v.set(0, 0, 1);
    const comp = _v.x ? ax : _v.y ? ay : az;
    _v.applyQuaternion(q); _up.set(0, comp >= 0 ? 1 : -1, 0);
    _q2.setFromUnitVectors(_v, _up); if (k < 1) _q2.slerp(ID, 1 - k);
    q.premultiply(_q2).normalize();
  }
  private extent(o: Body) {
    const q = o.q;
    return Math.abs(2 * (q.x * q.y + q.w * q.z)) * o.hx + Math.abs(1 - 2 * (q.x * q.x + q.z * q.z)) * o.hy + Math.abs(2 * (q.y * q.z - q.w * q.x)) * o.hz;
  }
  /** A hard landing: the piece goes, a few chunks of its material fly off. */
  private shatter(o: Body, i: number, vn: number): boolean {
    const n = Math.max(2, Math.min(T.breakChunks, Math.round(o.vol / 0.5) + 1)), free = this.free[o.kind];
    if (free.length < n || this.awake + n > T.maxBodies + 40) return false;
    const h = CHUNK_HALF[o.kind], m = this.meshes[M_CHUNK + o.kind];
    for (let c = 0; c < n; c++) {
      const s = 0.7 + Math.random() * 0.6, slot = free.pop()!;
      m.setColorAt(slot, _col.setScalar(0.8 + Math.random() * 0.3));
      this.bodies.push({
        p: null, rec: o.rec, mesh: M_CHUNK + o.kind, slot, x: o.x + rnd() * o.hx * 1.4, y: o.y + 0.2 + Math.random() * 0.4, z: o.z + rnd() * o.hz * 1.4,
        vx: o.vx * 0.4 + rnd() * vn * 0.45, vy: vn * (0.12 + Math.random() * 0.22), vz: o.vz * 0.4 + rnd() * vn * 0.45,
        q: new THREE.Quaternion(rnd(), rnd(), rnd(), rnd()).normalize(), wx: rnd() * 9, wy: rnd() * 9, wz: rnd() * 9,
        hx: h[0] * s, hy: h[1] * s, hz: h[2] * s, sx: s, sy: s, sz: s, kind: o.kind, mass: o.mass / n, vol: o.vol / n,
        state: 0, t: 0, still: 0, s: 1, on: null, piled: false, paid: false,
      });
      o.rec.live++; this.awake++;
    }
    this.stats.broken++; this.remove(i);
    return true;
  }

  update(dt: number) {
    const t0 = performance.now(), env = this.env, g = T.gravity, bodies = this.bodies;
    for (let i = this.queue.length - 1; i >= 0; i--) { const e = this.queue[i]; if ((e.t -= dt) <= 0) { this.queue.splice(i, 1); env.floorDown(e.b); } }
    for (const rec of this.recs) { rec.awake = 0; if (rec.danger > 0) rec.danger -= dt; }
    let awake = 0, resting = 0, dustBudget = 10;
    for (let i = bodies.length - 1; i >= 0; i--) {
      const o = bodies[i];
      if (o.state === 1) continue;
      if (o.state === 2) {                       // lying on the ground, then settling into salvage
        resting++; o.t += dt;
        if (o.t > T.settleDelay) {
          if (!o.paid) { o.paid = true; this.credit(o.rec, o.kind, o.mass, o.x, o.z); }
          o.s = 1 - (o.t - T.settleDelay) / 0.9; o.y -= dt * 0.2;
          if (o.s <= 0) this.remove(i); else this.write(o);
        }
        continue;
      }
      awake++; o.rec.awake++;
      const yRef = o.y;
      o.vy -= g * dt; o.x += o.vx * dt; o.y += o.vy * dt; o.z += o.vz * dt;
      const q = o.q, hw = dt * 0.5, qx = q.x, qy = q.y, qz = q.z, qw = q.w;
      q.x += hw * (o.wx * qw + o.wy * qz - o.wz * qy); q.y += hw * (o.wy * qw + o.wz * qx - o.wx * qz); q.z += hw * (o.wz * qw + o.wx * qy - o.wy * qx); q.w += hw * (-o.wx * qx - o.wy * qy - o.wz * qz); q.normalize();
      if (!(o.y > -40) || !isFinite(o.x + o.z)) { this.credit(o.rec, o.kind, o.mass, o.rec.b.x, o.rec.b.z); this.remove(i); continue; }
      // debris stays on its own lot
      const lot = this.S.lots[o.rec.b.lot], lim = lot.size / 2 - 0.5;
      if (o.x < lot.x - lim) { o.x = lot.x - lim; o.vx = Math.abs(o.vx) * 0.3; } else if (o.x > lot.x + lim) { o.x = lot.x + lim; o.vx = -Math.abs(o.vx) * 0.3; }
      if (o.z < lot.z - lim) { o.z = lot.z - lim; o.vz = Math.abs(o.vz) * 0.3; } else if (o.z > lot.z + lim) { o.z = lot.z + lim; o.vz = -Math.abs(o.vz) * 0.3; }
      // what is underneath: ground plus heap, or a slab that still stands
      let floor = env.groundY(o.x, o.z) + this.pileAt(o.x, o.z), on: Piece | null = null;
      const slab = this.slabUnder(o.rec, o.x, o.z, yRef);
      if (slab && slab.y + SLAB / 2 > floor) { floor = slab.y + SLAB / 2; on = slab; }
      const ext = this.extent(o);
      if (o.y - ext < floor) {
        const vn = -o.vy; o.y = floor + ext;
        if (vn > 0) {
          if (vn > T.breakSpeed && o.p && this.shatter(o, i, vn)) { this.shake += o.mass * vn * 0.004; if (dustBudget-- > 0) env.spawnDust(o.x, floor + 0.4, o.z, 2, 2); continue; }
          if (vn > 3) {
            this.shake += o.mass * vn * 0.004;
            if (dustBudget-- > 0) env.spawnDust(o.x, floor + 0.3, o.z, vn > 8 ? 2 : 1, 1.6);
            o.wx += rnd() * vn * 0.6; o.wz += rnd() * vn * 0.6; o.vx += rnd() * vn * 0.22; o.vz += rnd() * vn * 0.22;
            if (on) { on.load += o.mass * vn * 0.1; if (on.load > T.slabLoad * on.mass) { on.rec.check = true; this.detach(on, rnd(), -1, rnd(), 0.6); on = null; } }
          }
          o.vy = vn > 2.5 ? vn * 0.2 : 0;
          if (!on && !o.piled) { o.piled = true; this.addPile(o.x, o.z, o.vol); }
        }
        const fr = Math.max(0, 1 - 7 * dt), fw = Math.max(0, 1 - 6 * dt);
        o.vx *= fr; o.vz *= fr; o.wx *= fw; o.wy *= fw; o.wz *= fw;
        this.flatten(o, Math.min(1, 7 * dt));
        if (o.vx * o.vx + o.vy * o.vy + o.vz * o.vz < 0.6 && o.wx * o.wx + o.wy * o.wy + o.wz * o.wz < 1.5) {
          if ((o.still += dt) > 0.3) {             // asleep
            this.flatten(o, 1); o.y = floor + this.extent(o); o.vx = o.vy = o.vz = o.wx = o.wy = o.wz = 0; o.t = 0;
            if (on && on.state === 0) { o.state = 1; o.on = on; on.load += o.mass; if (on.load > T.slabLoad * on.mass) { on.rec.check = true; this.detach(on, rnd(), -1, rnd(), 0.6); } }
            else o.state = 2;
          }
        } else o.still = 0;
      }
      this.write(o);
    }
    this.awake = awake; this.stats.awake = awake; this.stats.bodies = bodies.length; if (awake > this.stats.peakAwake) this.stats.peakAwake = awake;
    if (this.pileLive && awake === 0 && resting === 0) {   // heaps sink away once the debris has settled into salvage
      const g2 = this.pile, k = Math.max(0, 1 - dt * 0.7); let any = false;
      for (let i = 0; i < g2.length; i++) if (g2[i] > 0) { g2[i] = g2[i] < 0.01 ? 0 : g2[i] * k; any = true; }
      this.pileLive = any;
    }
    for (const rec of this.recs) {
      if (rec.check) this.settle(rec);
      if (rec.awake > 8 && rec.danger > 0) rec.danger = Math.max(rec.danger, 0.4);
      if (!rec.flushed && rec.b.left === 0 && rec.live === 0) this.flush(rec);
      if (rec.dirty) { rec.dirty = false; rec.b.gone = this.encode(rec); }
    }
    this.upload();
    const ms = performance.now() - t0; this.stats.lastMs = ms; if (ms > this.stats.peakMs) this.stats.peakMs = ms;
  }

  /** While a building is coming down, shove a machine back out of harm's way. True if it was moved. */
  pushOut(m: { x: number; z: number }, dt: number): boolean {
    let moved = false;
    for (const rec of this.recs) {
      if (rec.danger <= 0) continue;
      const b = rec.b, hx = b.w / 2 + 2.3 + T.collapseClear, hz = b.d / 2 + 2.3 + T.collapseClear, dx = m.x - b.x, dz = m.z - b.z;
      if (Math.abs(dx) >= hx || Math.abs(dz) >= hz) continue;
      const px = hx - Math.abs(dx), pz = hz - Math.abs(dz), step = T.pushSpeed * dt;
      if (px < pz) m.x += Math.sign(dx || 1) * Math.min(px, step); else m.z += Math.sign(dz || 1) * Math.min(pz, step);
      moved = true;
    }
    return moved;
  }
  /** True while any building is in the middle of a big collapse. */
  get collapsing() { return this.recs.some(r => r.danger > 0); }
}
