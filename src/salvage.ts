// Salvage kinds: what they are called, what they look like on the ground, in the
// hauler bed and on the yard signs, and where their sorting bays are.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { rng, type Lot } from './state';

export const CONCRETE = 0, STEEL = 1, GLASS = 2, TIMBER = 3;
export const KINDS = [
  { id: 'concrete', label: 'Concrete', color: '#a3a19a', shades: ['#a3a19a', '#8b8983', '#b6b3aa'], look: 'grey chunks' },
  { id: 'steel', label: 'Steel', color: '#a8482a', shades: ['#a8482a', '#873a24', '#bd5f36'], look: 'rusty beams' },
  { id: 'glass', label: 'Glass', color: '#8fdccb', shades: ['#8fdccb', '#bdeee3', '#6fc4bd'], look: 'pale green cullet' },
  { id: 'timber', label: 'Timber', color: '#c79a55', shades: ['#c79a55', '#a97d42', '#d6b06e'], look: 'tan planks' },
];

/** One material for every pile, sign icon and bed load: colour lives in the vertices. */
export const PILE_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85, metalness: 0 });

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
const BOX = new THREE.BoxGeometry(1, 1, 1), DODECA = new THREE.DodecahedronGeometry(1, 0), OCTA = new THREE.OctahedronGeometry(1, 0), ROD = new THREE.CylinderGeometry(1, 1, 1, 5);
/** An I-beam, 1 long on x, about 0.22 tall. */
function ibeam(out: THREE.BufferGeometry[], color: string, m: THREE.Matrix4) {
  part(out, BOX, color, m.clone().multiply(xf(0, 0, 0, 0, 0, 0, 1, 0.18, 0.035)));
  part(out, BOX, color, m.clone().multiply(xf(0, 0.1, 0, 0, 0, 0, 1, 0.035, 0.17)));
  part(out, BOX, color, m.clone().multiply(xf(0, -0.1, 0, 0, 0, 0, 1, 0.035, 0.17)));
}
const done = (parts: THREE.BufferGeometry[]) => { const g = mergeGeometries(parts, false)!; g.computeBoundingSphere(); return g; };

const piles = new Map<number, THREE.BufferGeometry>();
/** A heap of one salvage kind, about 2.6 m across, sitting on y = 0. Three variants per kind. */
export function pileGeometry(kind: number, variant: number): THREE.BufferGeometry {
  const key = kind * 8 + (variant % 3); let g = piles.get(key); if (g) return g;
  const r = rng(key * 97 + 5), out: THREE.BufferGeometry[] = [], sh = KINDS[kind].shades, c = () => sh[(r() * sh.length) | 0];
  if (kind === CONCRETE) {
    for (let i = 0; i < 9; i++) part(out, DODECA, c(), xf((r() - .5) * 2, 0.22 + r() * 0.5, (r() - .5) * 2, r() * 3, r() * 3, r() * 3, 0.4 + r() * 0.5, 0.28 + r() * 0.32, 0.4 + r() * 0.5));
    for (let i = 0; i < 2; i++) part(out, ROD, '#7d3a24', xf((r() - .5) * 1.2, 0.8, (r() - .5) * 1.2, r() * 1.1, 0, r() * 1.1 - 0.5, 0.035, 1.7, 0.035));
  } else if (kind === STEEL) {
    const a0 = r() * 3;
    for (let i = 0; i < 6; i++) ibeam(out, c(), xf((r() - .5) * 0.8, 0.14 + i * 0.15, (r() - .5) * 0.8, (r() - .5) * 0.2, a0 + (i % 2) * 1.2 + (r() - .5) * 0.5, (r() - .5) * 0.16, 2.1 + r() * 0.8, 1.15, 1.15));
    for (let i = 0; i < 6; i++) part(out, ROD, '#7d3a24', xf(0.75 + (i % 3) * 0.09, 0.08 + ((i / 3) | 0) * 0.09, -0.7 + (r() - .5) * 0.1, Math.PI / 2, a0 + 0.6, 0, 0.04, 2.3, 0.04));
  } else if (kind === GLASS) {
    for (let i = 0; i < 11; i++) part(out, OCTA, c(), xf((r() - .5) * 2, 0.12 + r() * 0.45, (r() - .5) * 2, (r() - .5) * 1.5, r() * 6, (r() - .5) * 1.5, 0.45 + r() * 0.45, 0.07, 0.3 + r() * 0.3));
    for (let i = 0; i < 9; i++) part(out, OCTA, c(), xf((r() - .5) * 1.7, 0.3 + r() * 0.5, (r() - .5) * 1.7, r() * 3, r() * 3, r() * 3, 0.2 + r() * 0.16, 0.3 + r() * 0.2, 0.2 + r() * 0.12));
  } else {
    const a0 = r() * 3;
    for (let l = 0; l < 3; l++) for (let i = 0; i < 4; i++) {
      const off = (i - 1.5) * 0.5 + (r() - .5) * 0.08, along = l % 2 === 0;
      part(out, BOX, c(), xf(along ? (r() - .5) * 0.3 : off, 0.07 + l * 0.14, along ? off : (r() - .5) * 0.3, 0, (along ? 0 : Math.PI / 2) + (r() - .5) * 0.12, 0, 2.2 + r() * 0.3, 0.11, 0.34).premultiply(xf(0, 0, 0, 0, a0)));
    }
    for (let i = 0; i < 2; i++) part(out, BOX, c(), xf((r() - .5) * 1.4, 0.5, (r() - .5) * 1.4, 0.2, r() * 6, 0.35 + r() * 0.2, 2.2, 0.11, 0.34));
  }
  g = done(out); piles.set(key, g); return g;
}

const icons: THREE.BufferGeometry[] = [];
/** A simple shape that stands for a kind, about 1 m across, centred on the origin: block, I-beam, shard, planks. */
export function iconGeometry(kind: number): THREE.BufferGeometry {
  if (icons[kind]) return icons[kind];
  const out: THREE.BufferGeometry[] = [], sh = KINDS[kind].shades;
  if (kind === CONCRETE) { part(out, BOX, sh[0], xf(0, -0.05, 0, 0, 0, 0, 0.78, 0.7, 0.78)); part(out, BOX, sh[1], xf(0.18, 0.36, 0.1, 0, 0.5, 0, 0.36, 0.26, 0.36)); }
  else if (kind === STEEL) { part(out, BOX, sh[0], xf(0, 0, 0, 0, 0, 0, 0.16, 0.6, 0.5)); for (const y of [-0.37, 0.37]) part(out, BOX, sh[0], xf(0, y, 0, 0, 0, 0, 0.8, 0.16, 0.5)); }
  else if (kind === GLASS) { part(out, OCTA, sh[0], xf(0, 0, 0, 0, 0, 0, 0.46, 0.6, 0.3)); part(out, OCTA, sh[1], xf(0.34, -0.26, 0, 0, 0, 0.5, 0.2, 0.3, 0.18)); }
  else for (let i = 0; i < 3; i++) part(out, BOX, sh[i], xf((i - 1) * 0.07, (i - 1) * 0.28, 0, 0, 0, 0, 0.9, 0.2, 0.5));
  return icons[kind] = done(out);
}

/** Half extents of one falling chunk of each kind at scale 1. */
export const CHUNK_HALF = [[0.42, 0.34, 0.42], [0.75, 0.12, 0.09], [0.48, 0.06, 0.34], [0.75, 0.06, 0.17]];
/** Geometry of one falling chunk (white; colour comes from the material and the instance). */
export function chunkGeometry(kind: number): THREE.BufferGeometry {
  const out: THREE.BufferGeometry[] = [];
  if (kind === CONCRETE) part(out, DODECA, '#ffffff', xf(0, 0, 0, 0, 0, 0, 0.48, 0.38, 0.48));
  else if (kind === STEEL) ibeam(out, '#ffffff', xf(0, 0, 0, 0, 0, 0, 1.5, 1, 1));
  else if (kind === GLASS) part(out, OCTA, '#ffffff', xf(0, 0, 0, 0, 0, 0, 0.5, 0.07, 0.36));
  else part(out, BOX, '#ffffff', xf(0, 0, 0, 0, 0, 0, 1.5, 0.11, 0.34));
  const g = done(out); g.deleteAttribute('color'); return g;
}

/** The yard is split into four sorting bays, one per kind: concrete NW, steel NE, glass SW, timber SE (north = -z). */
export interface Bay { kind: number; x: number; z: number; sx: number; sz: number; half: number }
export function yardBays(yard: Lot): Bay[] {
  const q = yard.size / 4;
  return [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sz], kind) => ({ kind, x: yard.x + sx * q, z: yard.z + sz * q, sx, sz, half: q }));
}
/** Kind of the bay at a position, or -1 outside the yard. */
export function bayAt(yard: Lot, x: number, z: number): number {
  if (Math.abs(x - yard.x) >= yard.size / 2 || Math.abs(z - yard.z) >= yard.size / 2) return -1;
  return (x > yard.x ? 1 : 0) + (z > yard.z ? 2 : 0);
}
