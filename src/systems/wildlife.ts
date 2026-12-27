// Wildlife: animals that move in on their own once the habitat suits them, and the field guide that records them.
// Nothing here is placed by the player. Each kind has a list of habitat needs read from ctx.stats (and from the
// populations of other kinds); when every need has held for a few seconds the kind arrives, its numbers grow toward
// a carrying capacity that rises with the habitat, and it thins out again if the habitat is lost.
// Individuals are placed with ctx.coverAt / canopyAt / waterAt / heightAt, falling back to healed city lots.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { WILD, inWild, type Ctx, type System } from './api';

// ---------------------------------------------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------------------------------------------
export const W = {
  arriveHold: 4,        // seconds every need must hold before a kind arrives
  arriveGap: 5,         // minimum seconds between two arrivals, so they come one at a time
  loseAt: 0.8,          // a need counts as lost once it falls below this share of its threshold
  thinEvery: 1.5,       // seconds between departures while a kind is over capacity
  minShare: 0.3,        // share of the full population supported right at the thresholds
  popTick: 0.5,         // seconds between population updates
  samplesWild: 5,       // habitat probes per frame in the wild
  samplesLot: 2,        // habitat probes per frame on city lots
  sitePool: 80,         // remembered sites per habitat type
  coverMin: 0.35,       // plant cover that counts as meadow
  canopyMin: 0.35,      // canopy that counts as a perch
  shallowMax: 0.45,     // deepest water a wader or frog will use, metres
  swimMin: 0.2,         // shallowest water a duck will paddle on
  lotHealMin: 0.6,      // lot heal that counts as meadow
  healedAt: 0.9,        // lot heal that counts as a "healed lot" in the needs
  perchBase: 1.8,       // height above ground of a perch in a tree: this ...
  perchGain: 3.4,       // ... plus this times the canopy value there
  groupSize: 7,         // birds per flock
  lotY: 0.31,           // kerb height of city lots (matches main.ts)
  scoreEase: 0.6,       // how fast the score follows the species count, per second
};

type NeedKey = 'healed' | 'city' | 'grass' | 'shrub' | 'tree' | 'treeCount' | 'waterArea' | 'wetland' | 'riverNatural' | 'buildingsStanding' | 'restoration' | 'hares' | 'insects' | 'snowArea';
interface Need { key: NeedKey; at: number; full?: number; max?: boolean }
const NEED_LABEL: Record<NeedKey, [string, 'n' | '%' | 'm2']> = {
  healed: ['Healed city lots', 'n'], city: ['City block restored', '%'], grass: ['Grass and meadow cover', '%'], shrub: ['Shrub cover', '%'],
  tree: ['Tree cover', '%'], treeCount: ['Trees grown', 'n'], waterArea: ['Open water', 'm2'], wetland: ['Wetland', '%'],
  riverNatural: ['River running naturally', '%'], buildingsStanding: ['Quiet: buildings left standing', 'n'], restoration: ['Overall restoration', '%'],
  hares: ['Hares living here', 'n'], insects: ['Butterflies, bees and dragonflies', 'n'], snowArea: ['Snow on high ground', 'm2'],
};
type SiteKind = 'meadow' | 'canopy' | 'shore' | 'shallow' | 'water' | 'snow';
type Mode = 'flock' | 'flit' | 'frog' | 'duck' | 'heron' | 'roam';

interface Spec {
  id: string; name: string; plural: string; blurb: string; arrive: string;
  needs: Need[]; cap: number; start: number; grow: number;      // full population, first arrivals, seconds per new arrival
  mode: Mode; sites: SiteKind[]; scale: number;
}
// The order here is the order of the guide, and roughly the order things arrive.
export const SPECIES: Spec[] = [
  { id: 'sparrow', name: 'House sparrow', plural: 'sparrows', mode: 'flock', sites: ['meadow', 'canopy'], scale: 0.8, cap: 28, start: 4, grow: 3,
    blurb: 'Small, loud and never alone. Flocks pick over open ground for seed and lift off together at the first rumble of an engine.',
    arrive: 'Sparrows are picking over the first green lot.',
    needs: [{ key: 'healed', at: 1, full: 7 }] },
  { id: 'butterfly', name: 'Meadow butterfly', plural: 'butterflies', mode: 'flit', sites: ['meadow'], scale: 1, cap: 36, start: 3, grow: 2.5,
    blurb: 'Drifts from flower to flower on warm days. Its caterpillars eat only wild plants, so a patch of meadow is its whole world.',
    arrive: 'Butterflies have found the wildflowers.',
    needs: [{ key: 'healed', at: 2, full: 9 }, { key: 'city', at: 0.25, full: 0.9 }] },
  { id: 'bee', name: 'Bumblebee', plural: 'bumblebees', mode: 'flit', sites: ['meadow'], scale: 1, cap: 28, start: 3, grow: 2.5,
    blurb: 'A round, furry forager that works the flowers from first light. Where bumblebees are busy, seed sets and the meadow spreads itself.',
    arrive: 'Bumblebees are working the meadow.',
    needs: [{ key: 'healed', at: 4, full: 10 }, { key: 'city', at: 0.4, full: 1 }] },
  { id: 'hare', name: 'Brown hare', plural: 'hares', mode: 'roam', sites: ['meadow'], scale: 1.25, cap: 10, start: 2, grow: 8,
    blurb: 'Long ears, long legs, and a home that is no more than a dip in the grass. It feeds in the open and trusts its speed.',
    arrive: 'A hare has slipped in through the long grass.',
    needs: [{ key: 'healed', at: 6, full: 10 }, { key: 'buildingsStanding', at: 4, max: true }] },
  { id: 'frog', name: 'Common frog', plural: 'frogs', mode: 'frog', sites: ['shore', 'shallow'], scale: 1.2, cap: 14, start: 3, grow: 4,
    blurb: 'Spends the day at the water\u2019s edge, half in and half out. It needs still, clean shallows to lay its spawn in spring.',
    arrive: 'Frogs are calling from the water\u2019s edge.',
    needs: [{ key: 'wetland', at: 0.08, full: 0.6 }, { key: 'riverNatural', at: 0.1, full: 0.6 }] },
  { id: 'dragonfly', name: 'Dragonfly', plural: 'dragonflies', mode: 'flit', sites: ['shore', 'shallow'], scale: 1, cap: 22, start: 2, grow: 3,
    blurb: 'Hunts on the wing along the bank, darting and hovering. Its young live underwater for years, so it stays only where the river runs clean.',
    arrive: 'Dragonflies are patrolling the bank.',
    needs: [{ key: 'waterArea', at: 2600, full: 4500 }, { key: 'riverNatural', at: 0.3, full: 0.8 }] },
  { id: 'duck', name: 'Mallard', plural: 'mallards', mode: 'duck', sites: ['water', 'shallow'], scale: 1.3, cap: 8, start: 2, grow: 8,
    blurb: 'Dabbles in the shallows with its tail in the air, sieving the water for seeds and small life.',
    arrive: 'A pair of ducks has settled on the water.',
    needs: [{ key: 'waterArea', at: 2800, full: 5000 }, { key: 'wetland', at: 0.2, full: 0.7 }, { key: 'grass', at: 0.12, full: 0.5 }] },
  { id: 'thrush', name: 'Song thrush', plural: 'thrushes', mode: 'flock', sites: ['canopy', 'meadow'], scale: 0.9, cap: 14, start: 2, grow: 5,
    blurb: 'A speckled singer of hedges and woodland edges. It needs thick shrubs to nest in and a tree to sing from.',
    arrive: 'A thrush is singing from the new trees.',
    needs: [{ key: 'shrub', at: 0.06, full: 0.22 }, { key: 'treeCount', at: 12, full: 150 }] },
  { id: 'heron', name: 'Grey heron', plural: 'herons', mode: 'heron', sites: ['shallow', 'shore'], scale: 1.25, cap: 3, start: 1, grow: 20,
    blurb: 'Stands in the shallows without moving for minutes at a time, then strikes. A heron only bothers with water that is full of life.',
    arrive: 'A heron is standing in the shallows.',
    needs: [{ key: 'wetland', at: 0.35, full: 0.8 }, { key: 'riverNatural', at: 0.55, full: 0.9 }, { key: 'buildingsStanding', at: 4, max: true }] },
  { id: 'fox', name: 'Red fox', plural: 'foxes', mode: 'roam', sites: ['meadow'], scale: 1.25, cap: 3, start: 1, grow: 20,
    blurb: 'Quiet, curious and mostly seen at the edges. It follows the hares into scrub where it can lie up unseen.',
    arrive: 'A fox is nosing along the scrub.',
    needs: [{ key: 'shrub', at: 0.12, full: 0.25 }, { key: 'hares', at: 3, full: 8 }, { key: 'buildingsStanding', at: 2, max: true }] },
  { id: 'deer', name: 'Roe deer', plural: 'deer', mode: 'roam', sites: ['meadow'], scale: 1.2, cap: 6, start: 2, grow: 14,
    blurb: 'Shy browsers that keep close to cover. They will not settle until the last building is down and the woods have closed in.',
    arrive: 'Deer have stepped out of the trees.',
    needs: [{ key: 'tree', at: 0.15, full: 0.38 }, { key: 'grass', at: 0.3, full: 0.6 }, { key: 'buildingsStanding', at: 0, max: true }] },
  { id: 'bat', name: 'Pipistrelle bat', plural: 'bats', mode: 'flit', sites: ['canopy', 'meadow'], scale: 1.1, cap: 20, start: 3, grow: 4,
    blurb: 'Flits around the treetops catching insects on the wing. Bats need old trees to roost in and a great many insects, so they come last.',
    arrive: 'Bats are hunting over the canopy.',
    needs: [{ key: 'tree', at: 0.25, full: 0.4 }, { key: 'insects', at: 40, full: 75 }, { key: 'restoration', at: 0.75, full: 0.95 }] },
  { id: 'snowhare', name: 'Mountain hare', plural: 'mountain hares', mode: 'roam', sites: ['snow'], scale: 1.2, cap: 5, start: 2, grow: 10,
    blurb: 'White all over but for the black tips of its ears. It keeps to the snow line, where a pale coat is the best place to hide.',
    arrive: 'Something white is moving on the snow: a mountain hare.',
    needs: [{ key: 'snowArea', at: 40, full: 200 }] },
];

// Flight and movement numbers per kind.
const FLIT: Record<string, { speed: number; k: number; lo: number; hi: number; radius: number; pauseP: number; pause: [number, number]; reloc: number; leg: [number, number]; flap: number; amp: number; base: number }> = {
  butterfly: { speed: 1.3, k: 2.5, lo: 0.4, hi: 1.7, radius: 3.5, pauseP: 0.3, pause: [1.5, 4], reloc: 0.12, leg: [1.5, 4], flap: 13, amp: 1.0, base: 0.25 },
  bee:       { speed: 2.6, k: 4, lo: 0.3, hi: 1.0, radius: 3, pauseP: 0.6, pause: [0.7, 2], reloc: 0.1, leg: [1, 3], flap: 70, amp: 0.5, base: 0.2 },
  dragonfly: { speed: 5.5, k: 6, lo: 0.35, hi: 1.2, radius: 5, pauseP: 0.75, pause: [0.4, 1.6], reloc: 0.08, leg: [0.6, 2], flap: 55, amp: 0.22, base: 0.05 },
  bat:       { speed: 5.2, k: 2.2, lo: 4.5, hi: 10, radius: 13, pauseP: 0, pause: [0, 0], reloc: 0.04, leg: [0.5, 1.4], flap: 17, amp: 0.8, base: 0.1 },
};
const ROAM: Record<string, { walk: number; run: number; fleeR: number; fleeD: number; range: number; idle: [number, number]; turn: number; stride: number; dry: boolean }> = {
  hare: { walk: 2.2, run: 9, fleeR: 12, fleeD: 22, range: 18, idle: [2, 8], turn: 5, stride: 7, dry: true },
  snowhare: { walk: 1.8, run: 9, fleeR: 10, fleeD: 9, range: 7, idle: [3, 9], turn: 5, stride: 7, dry: true },
  fox:  { walk: 2.0, run: 7.5, fleeR: 16, fleeD: 28, range: 45, idle: [2, 8], turn: 4, stride: 8, dry: true },
  deer: { walk: 1.5, run: 8.5, fleeR: 20, fleeD: 32, range: 24, idle: [7, 18], turn: 3, stride: 5, dry: false },
};
const BIRD = { speed: 7.5, flushR: 11, rest: [7, 20] as [number, number], wheel: [3, 7] as [number, number] };

// ---------------------------------------------------------------------------------------------------------------
// Low-poly models. Axes: +x forward, +y up, +z right. Parts are merged into one vertex-coloured geometry per body,
// with moving parts (wings, legs, necks, tails) as separate "limbs" drawn through their own InstancedMesh.
// ---------------------------------------------------------------------------------------------------------------
type V3 = [number, number, number];
const _pm = new THREE.Matrix4(), _pc = new THREE.Color();
function paint(g: THREE.BufferGeometry, color: number, at: V3 = [0, 0, 0], rot: V3 = [0, 0, 0], scale: V3 = [1, 1, 1]) {
  const geo = g.index ? g.toNonIndexed() : g;
  geo.deleteAttribute('uv');
  _pm.compose(new THREE.Vector3(...at), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)), new THREE.Vector3(...scale));
  geo.applyMatrix4(_pm);
  const n = geo.attributes.position.count, col = new Float32Array(n * 3); _pc.set(color);
  for (let i = 0; i < n; i++) { col[i * 3] = _pc.r; col[i * 3 + 1] = _pc.g; col[i * 3 + 2] = _pc.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
const ball = (sx: number, sy: number, sz: number, color: number, at?: V3, rot?: V3) => paint(new THREE.SphereGeometry(1, 8, 6), color, at, rot, [sx, sy, sz]);
const block = (w: number, h: number, d: number, color: number, at?: V3, rot?: V3) => paint(new THREE.BoxGeometry(w, h, d), color, at, rot);
const spike = (r: number, h: number, color: number, at?: V3, rot?: V3) => paint(new THREE.ConeGeometry(r, h, 6), color, at, rot);
const rod = (rTop: number, rBot: number, h: number, color: number, at?: V3, rot?: V3) => paint(new THREE.CylinderGeometry(rTop, rBot, h, 6), color, at, rot);
/** A flat blade in the y = 0 plane, fanned around the first point. Points on the hinge line (z = 0) take the inner colour. */
function flat(pts: [number, number][], inner: number, outer = inner) {
  const pos: number[] = [], col: number[] = [], nor: number[] = [], ci = new THREE.Color(inner), co = new THREE.Color(outer);
  const push = (p: [number, number]) => { pos.push(p[0], 0, p[1]); nor.push(0, 1, 0); const c = Math.abs(p[1]) < 1e-4 ? ci : co; col.push(c.r, c.g, c.b); };
  for (let i = 1; i < pts.length - 1; i++) { push(pts[0]); push(pts[i]); push(pts[i + 1]); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}
const join = (...parts: THREE.BufferGeometry[]) => mergeGeometries(parts, false)!;
const FWD: V3 = [0, 0, -Math.PI / 2]; // turns a cone's tip from +y to +x

interface Slot { at: V3; axis: 'x' | 'y' | 'z'; sign?: number; mirror?: boolean }
interface LimbDef { geo: THREE.BufferGeometry; slots: Slot[]; thin?: boolean }
interface RigDef { body: THREE.BufferGeometry; limbs: LimbDef[]; shadow?: boolean; tints?: number[]; pose: number[]; poseScale?: number[] }
const wingSlots = (x: number, y: number, z: number): Slot[] => [{ at: [x, y, z], axis: 'x', sign: -1 }, { at: [x, y, -z], axis: 'x', sign: 1, mirror: true }];

function birdRig(back: number, breast: number, cap: number, cheek: number, wing: number, o: { bib?: boolean; speckle?: boolean }): RigDef {
  const dark = 0x3b342c, parts = [
    ball(0.19, 0.125, 0.125, back, [0, 0.15, 0], [0, 0, 0.3]),
    ball(0.135, 0.105, 0.112, breast, [0.06, 0.128, 0], [0, 0, 0.3]),
    ball(0.085, 0.08, 0.08, cap, [0.165, 0.258, 0]),
    ball(0.05, 0.045, 0.083, cheek, [0.185, 0.236, 0]),
    spike(0.028, 0.085, dark, [0.275, 0.25, 0], FWD),
    block(0.16, 0.02, 0.095, wing, [-0.245, 0.083, 0], [0, 0, 0.25]),
    ball(0.012, 0.012, 0.012, 0x15120f, [0.215, 0.27, 0.06]), ball(0.012, 0.012, 0.012, 0x15120f, [0.215, 0.27, -0.06]),
    rod(0.009, 0.009, 0.08, dark, [0.02, 0.035, 0.04]), rod(0.009, 0.009, 0.08, dark, [0.02, 0.035, -0.04]),
  ];
  if (o.bib) parts.push(ball(0.04, 0.05, 0.05, 0x2a2420, [0.2, 0.185, 0]));
  if (o.speckle) for (const [x, y, z] of [[0.183, 0.17, 0.04], [0.183, 0.17, -0.04], [0.172, 0.1, 0.04], [0.172, 0.1, -0.04], [0.193, 0.135, 0], [0.135, 0.055, 0.05], [0.135, 0.055, -0.05], [0.15, 0.15, 0.085], [0.15, 0.15, -0.085]]) parts.push(ball(0.011, 0.011, 0.011, 0x4a3524, [x, y, z]));
  return {
    body: join(...parts),
    limbs: [{ geo: flat([[0.1, 0], [0.07, 0.2], [-0.05, 0.38], [-0.15, 0.22], [-0.12, 0]], wing, dark), slots: wingSlots(0, 0.2, 0.08), thin: true }],
    pose: [-1.25, -1.25], poseScale: [0.5],
  };
}
function buildRigs(): Record<string, RigDef> {
  const R: Record<string, RigDef> = {};
  R.sparrow = birdRig(0x8a6a48, 0xcfc6b4, 0x6b4a32, 0xddd6c8, 0x6e5238, { bib: true });
  R.thrush = birdRig(0x7a5a3a, 0xeadfc4, 0x7a5a3a, 0xd8c8a4, 0x5e452c, { speckle: true });

  R.butterfly = {
    body: join(block(0.17, 0.028, 0.028, 0x2b2420), ball(0.022, 0.022, 0.022, 0x2b2420, [0.1, 0.005, 0]),
      block(0.07, 0.006, 0.006, 0x2b2420, [0.14, 0.03, 0.02], [0, -0.3, 0.6]), block(0.07, 0.006, 0.006, 0x2b2420, [0.14, 0.03, -0.02], [0, 0.3, 0.6])),
    limbs: [{ geo: join(flat([[0.0, 0], [0.07, 0], [0.16, 0.13], [0.1, 0.24], [0.0, 0.16]], 0xffffff, 0x8a8078), flat([[0.0, 0], [0.0, 0.15], [-0.1, 0.18], [-0.14, 0.07], [-0.07, 0]], 0xffffff, 0xb0a69c)), slots: wingSlots(0, 0.012, 0.012), thin: true }],
    tints: [0xf29a38, 0xf4ecd8, 0x7fa8e8, 0xf2d24a, 0xe8744a], pose: [0.5, 0.5],
  };
  R.bee = {
    body: join(ball(0.05, 0.045, 0.045, 0xe8b830, [0.035, 0, 0]), ball(0.075, 0.058, 0.058, 0xf0c63c, [-0.06, -0.005, 0]),
      ball(0.014, 0.06, 0.06, 0x2a2218, [-0.035, -0.005, 0]), ball(0.014, 0.052, 0.052, 0x2a2218, [-0.085, -0.005, 0]), ball(0.02, 0.03, 0.03, 0xf4efe2, [-0.128, -0.005, 0]),
      ball(0.032, 0.03, 0.032, 0x2a2218, [0.09, -0.005, 0])),
    limbs: [{ geo: flat([[0.03, 0], [0.025, 0.07], [-0.005, 0.125], [-0.05, 0.1], [-0.035, 0]], 0xe6eef2, 0xcfdde4), slots: wingSlots(0.02, 0.04, 0.02), thin: true }],
    pose: [0.3, 0.3],
  };
  R.dragonfly = {
    body: join(block(0.36, 0.026, 0.026, 0x2fa7a0, [-0.21, 0, 0]), block(0.06, 0.03, 0.03, 0x1d5f66, [-0.4, 0, 0]), ball(0.07, 0.045, 0.045, 0x2b7f8a, [0, 0, 0]),
      ball(0.035, 0.035, 0.03, 0x7fd8c8, [0.085, 0.005, 0.028]), ball(0.035, 0.035, 0.03, 0x7fd8c8, [0.085, 0.005, -0.028])),
    limbs: [{ geo: join(flat([[0.0, 0], [0.05, 0], [0.09, 0.32], [0.03, 0.34]], 0xd6ecf2, 0xbfdfe8), flat([[-0.01, 0], [-0.01, 0.3], [-0.08, 0.28], [-0.06, 0]], 0xd6ecf2, 0xbfdfe8)), slots: wingSlots(0, 0.03, 0.02), thin: true }],
    pose: [0.15, 0.15],
  };
  R.bat = {
    body: join(ball(0.095, 0.06, 0.06, 0x3d323a, [0, 0, 0]), ball(0.05, 0.048, 0.048, 0x4a3c40, [0.1, 0.015, 0]), ball(0.02, 0.018, 0.02, 0x6a5650, [0.145, 0.005, 0]),
      spike(0.022, 0.07, 0x2c2429, [0.1, 0.07, 0.03]), spike(0.022, 0.07, 0x2c2429, [0.1, 0.07, -0.03]), block(0.07, 0.012, 0.05, 0x2c2429, [-0.11, -0.01, 0])),
    limbs: [{ geo: flat([[0.0, 0], [0.08, 0], [0.11, 0.2], [0.07, 0.46], [-0.02, 0.33], [-0.07, 0.37], [-0.08, 0.22], [-0.13, 0.2], [-0.11, 0]], 0x4a3c44, 0x30272d), slots: wingSlots(0, 0.02, 0.03), thin: true }],
    pose: [-0.05, -0.05],
  };
  R.frog = {
    body: join(ball(0.13, 0.08, 0.105, 0x5f9a3c, [0, 0.085, 0], [0, 0, 0.3]), ball(0.1, 0.05, 0.09, 0xcdd68e, [0.03, 0.055, 0], [0, 0, 0.3]),
      ball(0.08, 0.052, 0.09, 0x67a542, [0.115, 0.125, 0]), ball(0.03, 0.03, 0.03, 0xd8c860, [0.125, 0.175, 0.055]), ball(0.03, 0.03, 0.03, 0xd8c860, [0.125, 0.175, -0.055]),
      ball(0.014, 0.018, 0.014, 0x1c1c16, [0.145, 0.18, 0.066]), ball(0.014, 0.018, 0.014, 0x1c1c16, [0.145, 0.18, -0.066]),
      block(0.15, 0.045, 0.055, 0x4b7f30, [-0.05, 0.035, 0.115], [0, -0.45, 0]), block(0.15, 0.045, 0.055, 0x4b7f30, [-0.05, 0.035, -0.115], [0, 0.45, 0]),
      block(0.11, 0.022, 0.05, 0x4b7f30, [-0.11, 0.012, 0.15], [0, 0.3, 0]), block(0.11, 0.022, 0.05, 0x4b7f30, [-0.11, 0.012, -0.15], [0, -0.3, 0]),
      rod(0.016, 0.02, 0.1, 0x4b7f30, [0.1, 0.05, 0.07], [0, 0, -0.2]), rod(0.016, 0.02, 0.1, 0x4b7f30, [0.1, 0.05, -0.07], [0, 0, -0.2])),
    limbs: [], pose: [],
  };
  R.duck = { // origin on the waterline
    body: join(ball(0.25, 0.115, 0.145, 0x9a8a76, [0, 0.05, 0]), ball(0.17, 0.075, 0.15, 0x6e5e4e, [-0.04, 0.09, 0]), ball(0.1, 0.1, 0.115, 0x5a3a2a, [0.15, 0.06, 0]),
      spike(0.06, 0.16, 0xece6da, [-0.27, 0.11, 0], [0, 0, 1.15]), block(0.07, 0.03, 0.06, 0x24201c, [-0.21, 0.12, 0]),
      rod(0.04, 0.05, 0.16, 0x2f6b4a, [0.19, 0.18, 0], [0, 0, -0.3]), block(0.075, 0.02, 0.075, 0xf2efe6, [0.175, 0.135, 0], [0, 0, -0.3]),
      ball(0.075, 0.068, 0.066, 0x2f6b4a, [0.225, 0.28, 0]), block(0.1, 0.026, 0.062, 0xe0b040, [0.325, 0.262, 0], [0, 0, -0.1]),
      ball(0.011, 0.011, 0.011, 0x12100e, [0.25, 0.3, 0.058]), ball(0.011, 0.011, 0.011, 0x12100e, [0.25, 0.3, -0.058])),
    limbs: [], pose: [], shadow: true,
  };
  R.heron = {
    body: join(ball(0.3, 0.15, 0.14, 0x8f9ba8, [-0.05, 0.74, 0], [0, 0, 0.35]), ball(0.23, 0.1, 0.15, 0x5f6b7a, [-0.11, 0.75, 0], [0, 0, 0.35]),
      block(0.2, 0.03, 0.1, 0x4c5764, [-0.36, 0.6, 0], [0, 0, 0.75]), ball(0.1, 0.1, 0.1, 0xdfe4e8, [0.17, 0.8, 0])),
    limbs: [
      { geo: join(rod(0.02, 0.016, 0.62, 0x9a9160, [0, -0.31, 0]), block(0.14, 0.015, 0.09, 0x9a9160, [0.03, -0.62, 0])), slots: [{ at: [-0.02, 0.63, 0.06], axis: 'z' }, { at: [-0.02, 0.63, -0.06], axis: 'z' }] },
      { geo: join(rod(0.036, 0.05, 0.3, 0xdfe4e8, [0.055, 0.13, 0], [0, 0, -0.4]), rod(0.03, 0.036, 0.26, 0xe8ecef, [0.085, 0.37, 0], [0, 0, 0.22]),
          ball(0.095, 0.052, 0.046, 0xf0f2f4, [0.1, 0.51, 0]), block(0.13, 0.018, 0.05, 0x23262b, [0.05, 0.55, 0]), block(0.16, 0.012, 0.014, 0x23262b, [-0.08, 0.52, 0], [0, 0, 0.35]),
          spike(0.024, 0.26, 0xdba33a, [0.31, 0.5, 0], FWD), ball(0.011, 0.011, 0.011, 0x12100e, [0.14, 0.525, 0.04]), ball(0.011, 0.011, 0.011, 0x12100e, [0.14, 0.525, -0.04])),
        slots: [{ at: [0.2, 0.84, 0], axis: 'z' }] },
      { geo: flat([[0.0, 0], [0.2, 0], [0.24, 0.42], [0.12, 0.82], [-0.08, 0.74], [-0.2, 0.38], [-0.22, 0]], 0x8f9ba8, 0x3f4853), slots: wingSlots(-0.05, 0.84, 0.1), thin: true },
    ],
    pose: [0.12, -0.1, 0, 0, 0], poseScale: [1, 1, 0], shadow: true,
  };
  const hareFur = 0xa58a68, harePale = 0xd9c9ae;
  R.hare = {
    body: join(ball(0.24, 0.15, 0.13, hareFur, [0, 0.28, 0], [0, 0, -0.12]), ball(0.15, 0.16, 0.14, hareFur, [-0.13, 0.26, 0]), ball(0.12, 0.11, 0.11, harePale, [0.13, 0.24, 0]),
      ball(0.1, 0.09, 0.08, hareFur, [0.25, 0.41, 0]), ball(0.055, 0.05, 0.05, harePale, [0.33, 0.385, 0]), ball(0.014, 0.014, 0.014, 0x2a1c14, [0.385, 0.395, 0]),
      ball(0.03, 0.15, 0.045, hareFur, [0.19, 0.6, 0.045], [0.12, 0, 0.3]), ball(0.03, 0.15, 0.045, hareFur, [0.19, 0.6, -0.045], [-0.12, 0, 0.3]),
      ball(0.025, 0.035, 0.036, 0x2e241c, [0.153, 0.725, 0.06], [0, 0, 0.3]), ball(0.025, 0.035, 0.036, 0x2e241c, [0.153, 0.725, -0.06], [0, 0, 0.3]),
      ball(0.014, 0.016, 0.01, 0x1a1410, [0.29, 0.44, 0.07]), ball(0.014, 0.016, 0.01, 0x1a1410, [0.29, 0.44, -0.07]), ball(0.055, 0.055, 0.055, 0xf4efe6, [-0.275, 0.31, 0])),
    limbs: [
      { geo: rod(0.03, 0.022, 0.26, hareFur, [0, -0.12, 0]), slots: [{ at: [0.15, 0.25, 0.07], axis: 'z' }, { at: [0.15, 0.25, -0.07], axis: 'z' }] },
      { geo: join(rod(0.05, 0.03, 0.22, hareFur, [0, -0.1, 0]), block(0.17, 0.04, 0.055, hareFur, [0.05, -0.215, 0])), slots: [{ at: [-0.15, 0.235, 0.095], axis: 'z' }, { at: [-0.15, 0.235, -0.095], axis: 'z' }] },
    ],
    pose: [0.15, 0.15, -0.1, -0.1], shadow: true,
  };
  const snowFur = 0xf3f1ea, snowPale = 0xffffff;
  R.snowhare = {
    body: join(ball(0.24, 0.15, 0.13, snowFur, [0, 0.28, 0], [0, 0, -0.12]), ball(0.15, 0.16, 0.14, snowFur, [-0.13, 0.26, 0]), ball(0.12, 0.11, 0.11, snowPale, [0.13, 0.24, 0]),
      ball(0.1, 0.09, 0.08, snowFur, [0.25, 0.41, 0]), ball(0.055, 0.05, 0.05, snowPale, [0.33, 0.385, 0]), ball(0.014, 0.014, 0.014, 0x2a1c14, [0.385, 0.395, 0]),
      ball(0.03, 0.15, 0.045, snowFur, [0.19, 0.6, 0.045], [0.12, 0, 0.3]), ball(0.03, 0.15, 0.045, snowFur, [0.19, 0.6, -0.045], [-0.12, 0, 0.3]),
      ball(0.025, 0.035, 0.036, 0x2e241c, [0.153, 0.725, 0.06], [0, 0, 0.3]), ball(0.025, 0.035, 0.036, 0x2e241c, [0.153, 0.725, -0.06], [0, 0, 0.3]),
      ball(0.014, 0.016, 0.01, 0x1a1410, [0.29, 0.44, 0.07]), ball(0.014, 0.016, 0.01, 0x1a1410, [0.29, 0.44, -0.07]), ball(0.055, 0.055, 0.055, 0xf4efe6, [-0.275, 0.31, 0])),
    limbs: [
      { geo: rod(0.03, 0.022, 0.26, snowFur, [0, -0.12, 0]), slots: [{ at: [0.15, 0.25, 0.07], axis: 'z' }, { at: [0.15, 0.25, -0.07], axis: 'z' }] },
      { geo: join(rod(0.05, 0.03, 0.22, snowFur, [0, -0.1, 0]), block(0.17, 0.04, 0.055, snowFur, [0.05, -0.215, 0])), slots: [{ at: [-0.15, 0.235, 0.095], axis: 'z' }, { at: [-0.15, 0.235, -0.095], axis: 'z' }] },
    ],
    pose: [0.15, 0.15, -0.1, -0.1], shadow: true,
  };
  const foxFur = 0xc8642a, foxDark = 0x3a2a22, foxPale = 0xf0e8dc;
  R.fox = {
    body: join(ball(0.33, 0.13, 0.12, foxFur, [0, 0.37, 0]), ball(0.11, 0.115, 0.1, foxPale, [0.23, 0.335, 0]), rod(0.07, 0.09, 0.2, foxFur, [0.31, 0.45, 0], [0, 0, -0.75]),
      ball(0.11, 0.09, 0.095, foxFur, [0.4, 0.52, 0]), spike(0.055, 0.19, foxPale, [0.525, 0.49, 0], FWD), ball(0.02, 0.02, 0.02, 0x16120f, [0.615, 0.49, 0]),
      spike(0.042, 0.13, foxDark, [0.37, 0.645, 0.058]), spike(0.042, 0.13, foxDark, [0.37, 0.645, -0.058]),
      ball(0.013, 0.015, 0.01, 0x16120f, [0.455, 0.55, 0.075]), ball(0.013, 0.015, 0.01, 0x16120f, [0.455, 0.55, -0.075])),
    limbs: [
      { geo: join(rod(0.036, 0.024, 0.32, foxDark, [0, -0.15, 0]), block(0.07, 0.03, 0.045, foxDark, [0.015, -0.3, 0])), slots: [{ at: [0.21, 0.31, 0.07], axis: 'z' }, { at: [0.21, 0.31, -0.07], axis: 'z' }, { at: [-0.22, 0.31, 0.07], axis: 'z' }, { at: [-0.22, 0.31, -0.07], axis: 'z' }] },
      { geo: join(ball(0.22, 0.078, 0.078, foxFur, [-0.2, 0, 0]), ball(0.085, 0.06, 0.06, foxPale, [-0.38, 0, 0])), slots: [{ at: [-0.29, 0.39, 0], axis: 'z' }] },
    ],
    pose: [0.2, -0.2, -0.2, 0.2, 0.3], shadow: true,
  };
  const deerFur = 0xa9784a, deerPale = 0xe9dcc4, deerDark = 0x4a3524;
  R.deer = {
    body: join(ball(0.42, 0.2, 0.16, deerFur, [0, 0.86, 0]), ball(0.3, 0.12, 0.13, deerPale, [0.02, 0.76, 0]), ball(0.2, 0.2, 0.17, deerFur, [0.26, 0.9, 0]),
      ball(0.1, 0.15, 0.135, 0xf4eee2, [-0.37, 0.89, 0]), block(0.03, 0.1, 0.05, deerFur, [-0.435, 0.93, 0], [0, 0, 0.2])),
    limbs: [
      { geo: join(rod(0.045, 0.024, 0.68, deerFur, [0, -0.34, 0]), block(0.06, 0.06, 0.05, deerDark, [0.005, -0.69, 0])), slots: [{ at: [0.28, 0.74, 0.09], axis: 'z' }, { at: [0.28, 0.74, -0.09], axis: 'z' }, { at: [-0.3, 0.74, 0.09], axis: 'z' }, { at: [-0.3, 0.74, -0.09], axis: 'z' }] },
      { geo: join(rod(0.06, 0.085, 0.42, deerFur, [0.1, 0.17, 0], [0, 0, -0.5]), ball(0.13, 0.078, 0.072, deerFur, [0.27, 0.39, 0], [0, 0, -0.15]), ball(0.05, 0.045, 0.048, deerDark, [0.385, 0.365, 0]),
          ball(0.022, 0.05, 0.085, deerFur, [0.17, 0.455, 0.115], [0.5, 0, 0]), ball(0.022, 0.05, 0.085, deerFur, [0.17, 0.455, -0.115], [-0.5, 0, 0]),
          ball(0.014, 0.016, 0.01, 0x16120f, [0.3, 0.42, 0.066]), ball(0.014, 0.016, 0.01, 0x16120f, [0.3, 0.42, -0.066]),
          rod(0.01, 0.014, 0.24, 0xd8cdb8, [0.19, 0.57, 0.06], [-0.3, 0, 0.15]), rod(0.01, 0.014, 0.24, 0xd8cdb8, [0.19, 0.57, -0.06], [0.3, 0, 0.15]),
          rod(0.008, 0.01, 0.11, 0xd8cdb8, [0.22, 0.6, 0.075], [-0.3, 0, -0.8]), rod(0.008, 0.01, 0.11, 0xd8cdb8, [0.22, 0.6, -0.075], [0.3, 0, -0.8])),
        slots: [{ at: [0.34, 0.96, 0], axis: 'z' }] },
    ],
    pose: [0.12, -0.12, -0.12, 0.12, 0], shadow: true,
  };
  return R;
}

const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _p = new THREE.Vector3(), _p2 = new THREE.Vector3(), _s = new THREE.Vector3(), _s2 = new THREE.Vector3();
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _m3 = new THREE.Matrix4(), _tint = new THREE.Color();
const LA = new Float32Array(8), LS = new Float32Array(4);

/** One kind of animal drawn as a handful of InstancedMeshes: a body plus its moving limbs. */
class Rig {
  body: THREE.InstancedMesh; limbs: { mesh: THREE.InstancedMesh; def: LimbDef }[] = []; n = 0; tints: THREE.Color[] | null;
  constructor(scene: THREE.Scene, def: RigDef, max: number, solid: THREE.Material, thin: THREE.Material) {
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, count: number) => {
      const im = new THREE.InstancedMesh(geo, mat, count); im.count = 0; im.frustumCulled = false; im.castShadow = !!def.shadow; im.receiveShadow = false; scene.add(im); return im;
    };
    this.body = mk(def.body, solid, max);
    for (const l of def.limbs) this.limbs.push({ mesh: mk(l.geo, l.thin ? thin : solid, max * l.slots.length), def: l });
    this.tints = def.tints ? def.tints.map(h => new THREE.Color(h)) : null;
  }
  begin() { this.n = 0; }
  /** `la` holds one angle per limb slot in order; `ls` one scale per limb (0 hides it). */
  put(x: number, y: number, z: number, yaw: number, pitch: number, roll: number, s: number, la: ArrayLike<number>, ls: ArrayLike<number> | null, tint = 0) {
    const i = this.n++;
    _q.setFromEuler(_e.set(roll, -yaw, pitch, 'YZX')); _m.compose(_p.set(x, y, z), _q, _s.set(s, s, s));
    this.body.setMatrixAt(i, _m);
    let k = 0;
    for (let li = 0; li < this.limbs.length; li++) {
      const L = this.limbs[li], slots = L.def.slots, sc = ls ? ls[li] : 1;
      for (let j = 0; j < slots.length; j++) {
        const sl = slots[j];
        _q2.setFromAxisAngle(AXES[sl.axis], la[k++] * (sl.sign ?? 1));
        _m2.compose(_p2.set(sl.at[0], sl.at[1], sl.at[2]), _q2, _s2.set(sc, sc, sl.mirror ? -sc : sc));
        L.mesh.setMatrixAt(i * slots.length + j, _m3.multiplyMatrices(_m, _m2));
        if (this.tints && li === 0) L.mesh.setColorAt(i * slots.length + j, this.tints[tint % this.tints.length]);
      }
    }
  }
  end() {
    this.body.count = this.n; this.body.instanceMatrix.needsUpdate = true;
    for (const L of this.limbs) { L.mesh.count = this.n * L.def.slots.length; L.mesh.instanceMatrix.needsUpdate = true; if (L.mesh.instanceColor) L.mesh.instanceColor.needsUpdate = true; }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------------------------------------------
interface Animal {
  x: number; y: number; z: number; yaw: number; pitch: number; roll: number;
  vx: number; vy: number; vz: number; v: number;
  s: number; out: boolean;                       // scale-in 0..1, and whether it is leaving
  st: number; tm: number; ph: number; tint: number; grp: number;
  hx: number; hz: number; tx: number; ty: number; tz: number;
  a0: number; a1: number; a2: number; a3: number; a4: number; a5: number;
}
interface Group { x: number; y: number; z: number; high: boolean; st: number; tm: number; cx: number; cy: number; cz: number; R: number; th: number; w: number; nx: number; nz: number; nhigh: boolean; ver: number }
interface Rec { seen: number; here: number; pop: number; at: number; pct: number }
interface Site { x: number; z: number; k: SiteKind }

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const wrap = (a: number) => { a = (a + Math.PI) % (Math.PI * 2); return (a < 0 ? a + Math.PI * 2 : a) - Math.PI; };
const turnToward = (a: number, b: number, max: number) => a + clamp(wrap(b - a), -max, max);
const num = (v: number) => (v > 0 || v < 0 ? v : 0); // NaN and undefined become 0

export function create(ctx: Ctx): System {
  const S = ctx.S, N = SPECIES.length;
  const st = (k: string) => num(ctx.stats[k] ?? 0);

  // ---- saved data
  const old = S.ext.wildlife, save: { v: number; t: number; sp: Record<string, Rec> } = { v: 1, t: num(old?.t), sp: {} };
  for (const sp of SPECIES) {
    const o = old?.sp?.[sp.id];
    save.sp[sp.id] = { seen: o?.seen ? 1 : 0, here: o?.here ? 1 : 0, pop: clamp(Math.round(num(o?.pop)), 0, sp.cap), at: num(o?.at), pct: num(o?.pct) };
    if (!save.sp[sp.id].here) save.sp[sp.id].pop = 0;
  }
  S.ext.wildlife = save;
  const recs = SPECIES.map(sp => save.sp[sp.id]);
  const idx: Record<string, number> = {}; SPECIES.forEach((sp, i) => { idx[sp.id] = i; });
  const hold = new Float32Array(N), growT = new Float32Array(N), capNow = new Int32Array(N);
  let arriveCd = 0, popT = 0, spawnT = 0, booting = true;
  const present = () => recs.reduce((n, r) => n + r.here, 0);
  let scoreNow = present() / N;

  // ---- world queries (always through ctx at call time: other systems replace these functions)
  const lots = S.lots;
  const lotAt = (x: number, z: number) => { if (Math.abs(x) > 62 || Math.abs(z) > 50) return null; for (const l of lots) if (Math.abs(x - l.x) < l.size / 2 && Math.abs(z - l.z) < l.size / 2) return l; return null; };
  const groundY = (x: number, z: number) => num(ctx.heightAt(x, z)); // the terrain is the ground everywhere now, lots included
  const water = (x: number, z: number) => inWild(x, z) ? Math.max(0, num(ctx.waterAt(x, z))) : 0;
  const cover = (x: number, z: number) => Math.max(0, num(ctx.coverAt(x, z)));
  const canopy = (x: number, z: number) => Math.max(0, num(ctx.canopyAt(x, z)));
  const lotMeadow = (x: number, z: number) => { const l = lotAt(x, z); return !!l && l.kind === 'building' && l.heal >= W.lotHealMin; };
  const nearWater = (x: number, z: number) => water(x + 3, z) > 0 || water(x - 3, z) > 0 || water(x, z + 3) > 0 || water(x, z - 3) > 0;
  const perchY = (x: number, z: number) => groundY(x, z) + W.perchBase + W.perchGain * Math.min(1, canopy(x, z));
  const surfaceY = (x: number, z: number) => groundY(x, z) + water(x, z);
  let mx = 0, mz = 0; // the active machine
  function segHitsBox(x0: number, z0: number, x1: number, z1: number, cx: number, cz: number, hx: number, hz: number) {
    let t0 = 0, t1 = 1;
    for (let ax = 0; ax < 2; ax++) {
      const p = ax ? z0 : x0, d = ax ? z1 - z0 : x1 - x0, c = ax ? cz : cx, h = ax ? hz : hx;
      if (Math.abs(d) < 1e-6) { if (Math.abs(p - c) > h) return false; continue; }
      let a = (c - h - p) / d, b = (c + h - p) / d; if (a > b) { const t = a; a = b; b = t; }
      t0 = Math.max(t0, a); t1 = Math.min(t1, b); if (t0 > t1) return false;
    }
    return true;
  }
  /** True if a straight line misses every standing building (and, if `dry`, any water deeper than a paddle). */
  function pathClear(x0: number, z0: number, x1: number, z1: number, dry: boolean) {
    for (const b of S.buildings) if (b.left > 0 && segHitsBox(x0, z0, x1, z1, b.x, b.z, b.w / 2 + 1, b.d / 2 + 1)) return false;
    if (dry) for (let i = 1; i <= 5; i++) { const t = i / 5; if (water(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t) > 0.35) return false; }
    return true;
  }
  function pushOutOfBuildings(a: Animal) {
    for (const b of S.buildings) {
      if (b.left <= 0) continue;
      const hx = b.w / 2 + 0.6, hz = b.d / 2 + 0.6, dx = a.x - b.x, dz = a.z - b.z;
      if (Math.abs(dx) < hx && Math.abs(dz) < hz) { if (hx - Math.abs(dx) < hz - Math.abs(dz)) a.x = b.x + Math.sign(dx || 1) * hx; else a.z = b.z + Math.sign(dz || 1) * hz; }
    }
  }

  // ---- habitat sites: a rolling sample of places that currently suit each way of life
  const pools: Record<SiteKind, Site[]> = { meadow: [], canopy: [], shore: [], shallow: [], water: [], snow: [] };
  function remember(k: SiteKind, x: number, z: number) { const p = pools[k]; if (p.length < W.sitePool) p.push({ x, z, k }); else p[(Math.random() * p.length) | 0] = { x, z, k }; }
  function valid(k: SiteKind, x: number, z: number) {
    if (k === 'meadow') return lotMeadow(x, z) || (inWild(x, z) && water(x, z) === 0 && cover(x, z) >= W.coverMin * 0.85);
    if (k === 'canopy') return canopy(x, z) >= W.canopyMin * 0.85;
    if (k === 'snow') return snowy(x, z);
    const w = water(x, z);
    if (k === 'shore') return w === 0 && nearWater(x, z);
    if (k === 'shallow') return w > 0 && w < W.shallowMax;
    return w >= W.swimMin;
  }
  const snowy = (x: number, z: number) => st('snowArea') > 0 && (ctx.heightAt(x, z) || 0) >= st('snowLine') - 0.4 && water(x, z) === 0;
  function probe(nWild: number, nLot: number) {
    if (st('snowArea') > 0) { // snow is a small target: look around the snowy spot the terrain reports
      const x = st('snowX') + rand(-5, 5), z = st('snowZ') + rand(-5, 5);
      if (snowy(x, z)) remember('snow', x, z);
    }
    for (let i = 0; i < nLot; i++) {
      const l = lots[(Math.random() * lots.length) | 0];
      if (l.kind !== 'building' || l.heal < W.lotHealMin) continue;
      const x = l.x + rand(-1, 1) * (l.size / 2 - 1.5), z = l.z + rand(-1, 1) * (l.size / 2 - 1.5);
      remember('meadow', x, z);
      if (canopy(x, z) >= W.canopyMin) remember('canopy', x, z);
    }
    for (let i = 0; i < nWild; i++) {
      const x = rand(WILD.x0 + 4, WILD.x1 - 4), z = rand(WILD.z0 + 4, WILD.z1 - 4), w = water(x, z);
      if (w > 0) { if (w < W.shallowMax) remember('shallow', x, z); if (w >= W.swimMin) remember('water', x, z); continue; }
      if (nearWater(x, z)) remember('shore', x, z);
      if (cover(x, z) >= W.coverMin) remember('meadow', x, z);
      if (canopy(x, z) >= W.canopyMin) remember('canopy', x, z);
    }
  }
  /** A currently valid site of one of the given kinds, optionally near a point and away from the machine. */
  function pick(kinds: SiteKind[], nx?: number, nz?: number, maxD = 1e9, away = 0): Site | null {
    for (const k of kinds) {
      const pool = pools[k];
      for (let i = 0; i < 6 && pool.length; i++) {
        const j = (Math.random() * pool.length) | 0, s = pool[j];
        if (!valid(k, s.x, s.z)) { pool[j] = pool[pool.length - 1]; pool.pop(); continue; }
        if (nx !== undefined && (s.x - nx) ** 2 + (s.z - nz!) ** 2 > maxD * maxD) continue;
        if (away && (s.x - mx) ** 2 + (s.z - mz) ** 2 < away * away) continue;
        return s;
      }
    }
    return null;
  }

  // ---- needs
  function metric(k: NeedKey): number {
    if (k === 'healed') { let n = 0; for (const l of lots) if (l.kind === 'building' && l.heal >= W.healedAt) n++; return n; }
    if (k === 'hares') return recs[idx.hare].pop;
    if (k === 'insects') return recs[idx.butterfly].pop + recs[idx.bee].pop + recs[idx.dragonfly].pop;
    return st(k);
  }
  const needMet = (n: Need, v: number) => n.max ? v <= n.at : v >= n.at;
  const needLost = (n: Need, v: number) => n.max ? v > n.at : v < n.at * W.loseAt;
  function needText(n: Need, v: number) {
    const [label, unit] = NEED_LABEL[n.key];
    if (n.max) return label + ': ' + Math.round(v) + (n.at === 0 ? ', needs none' : ', needs ' + n.at + ' or fewer');
    if (unit === '%') return label + ': ' + Math.floor(v * 100 + 1e-6) + '%, needs ' + Math.round(n.at * 100) + '%';
    if (unit === 'm2') return label + ': ' + Math.floor(v) + ' m\u00b2, needs ' + n.at + ' m\u00b2';
    return label + ': ' + Math.floor(v) + ', needs ' + n.at;
  }

  function populations() {
    for (let i = 0; i < N; i++) {
      const sp = SPECIES[i], r = recs[i];
      let met = true, lost = false, f = 1;
      for (const n of sp.needs) {
        const v = metric(n.key);
        if (!needMet(n, v)) met = false;
        if (needLost(n, v)) lost = true;
        if (!n.max) f = Math.min(f, clamp((v - n.at) / ((n.full ?? n.at * 2) - n.at || 1), 0, 1));
      }
      if (!r.here) {
        capNow[i] = 0;
        hold[i] = met ? hold[i] + W.popTick : 0;
        if (hold[i] >= W.arriveHold && arriveCd <= 0) {
          const first = !r.seen;
          r.here = 1; r.pop = Math.min(sp.cap, sp.start); growT[i] = 0; hold[i] = 0; arriveCd = W.arriveGap;
          if (first) { r.seen = 1; r.at = Math.round(save.t); r.pct = Math.round(st('restoration') * 100); }
          ctx.toast(first ? sp.arrive : cap1(sp.plural) + ' are back.');
          ctx.emit('species', { id: sp.id, name: sp.name, first, count: present(), total: N });
          ui.pulse();
        }
        continue;
      }
      const cap = lost ? 0 : Math.max(1, Math.round(sp.cap * (W.minShare + (1 - W.minShare) * f)));
      capNow[i] = cap; growT[i] += W.popTick;
      if (r.pop < cap && growT[i] >= sp.grow) { r.pop++; growT[i] = 0; }
      else if (r.pop > cap && growT[i] >= W.thinEvery) {
        r.pop--; growT[i] = 0;
        if (r.pop <= 0) { r.pop = 0; r.here = 0; ctx.toast('The ' + sp.plural + ' have moved away. Their habitat is gone.'); ctx.emit('speciesLost', { id: sp.id, name: sp.name, count: present(), total: N }); }
      }
    }
    ctx.stats.species = present();
  }
  const cap1 = (s: string) => s[0].toUpperCase() + s.slice(1);

  // ---- models
  const solid = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85, metalness: 0 });
  const thin = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.8, metalness: 0, side: THREE.DoubleSide });
  const defs = buildRigs();
  const rigs = SPECIES.map(sp => new Rig(ctx.scene, defs[sp.id], sp.cap + 4, solid, thin));
  const live: Animal[][] = SPECIES.map(() => []);
  const groups: Group[][] = SPECIES.map(() => []);

  function blank(x: number, y: number, z: number): Animal {
    return { x, y, z, yaw: rand(-3.14, 3.14), pitch: 0, roll: 0, vx: 0, vy: 0, vz: 0, v: 0, s: 0, out: false, st: 0, tm: rand(0, 2), ph: rand(0, 6.28), tint: (Math.random() * 16) | 0, grp: 0,
      hx: x, hz: z, tx: x, ty: y, tz: z, a0: 0, a1: 0, a2: 0, a3: 0, a4: 0, a5: -1 };
  }
  function spawn(i: number): boolean {
    const sp = SPECIES[i], L = live[i];
    if (sp.mode === 'flock') {
      const G = groups[i], want = Math.max(1, Math.ceil(recs[i].pop / W.groupSize));
      while (G.length < want) {
        const s = pick(sp.sites, undefined, undefined, 1e9, 14) ?? pick(sp.sites); if (!s) break;
        const high = s.k === 'canopy';
        G.push({ x: s.x, z: s.z, y: high ? perchY(s.x, s.z) : groundY(s.x, s.z), high, st: 0, tm: rand(...BIRD.rest), cx: 0, cy: 0, cz: 0, R: 6, th: 0, w: 1, nx: s.x, nz: s.z, nhigh: high, ver: 0 });
      }
      if (!G.length) return false;
      const count = G.map(() => 0); for (const a of L) if (!a.out) count[a.grp]++;
      let g = 0; for (let k = 1; k < G.length; k++) if (count[k] < count[g]) g = k;
      const ang = rand(0, 6.28), d = booting ? rand(0, 3) : rand(30, 45), a = blank(G[g].x + Math.cos(ang) * d, G[g].y + (booting ? 2 : rand(10, 16)), G[g].z + Math.sin(ang) * d);
      a.grp = g; a.st = 1; a.a3 = rand(-0.9, 0.9); a.a4 = Math.random(); L.push(a); return true;
    }
    const s = pick(sp.sites, undefined, undefined, 1e9, sp.mode === 'roam' || sp.mode === 'heron' ? 24 : 0) ?? (sp.mode === 'roam' ? null : pick(sp.sites));
    if (!s) return false;
    const a = blank(s.x, groundY(s.x, s.z), s.z);
    if (sp.mode === 'flit') { a.y = surfaceY(s.x, s.z) + rand(FLIT[sp.id].lo, FLIT[sp.id].hi); a.tm = 0; a.ty = a.y; }
    if (sp.mode === 'duck') a.y = surfaceY(s.x, s.z);
    L.push(a); return true;
  }
  function census() {
    for (let i = 0; i < N; i++) {
      const L = live[i]; let alive = 0; for (const a of L) if (!a.out) alive++;
      const want = recs[i].pop;
      for (let k = booting ? 40 : 2; k > 0 && alive < want; k--) { if (!spawn(i)) break; alive++; }
      if (alive > want) for (let k = L.length - 1; k >= 0; k--) if (!L[k].out) { L[k].out = true; break; }
    }
  }

  // ---- behaviours. Each one moves the animal, then draws it through its Rig.
  function flockGroups(i: number, dt: number) {
    const sp = SPECIES[i];
    for (const g of groups[i]) {
      if (g.st === 0) {
        g.tm -= dt;
        if (g.tm <= 0 || (g.x - mx) ** 2 + (g.z - mz) ** 2 < BIRD.flushR ** 2) {
          const kinds: SiteKind[] = sp.id === 'sparrow' && Math.random() < 0.6 ? ['meadow', 'canopy'] : ['canopy', 'meadow'];
          const s = pick(kinds, g.x, g.z, 130, 16);
          g.nx = s ? s.x : g.x; g.nz = s ? s.z : g.z; g.nhigh = s ? s.k === 'canopy' : g.high;
          g.cx = g.x + (g.nx - g.x) * 0.35 + rand(-4, 4); g.cz = g.z + (g.nz - g.z) * 0.35 + rand(-4, 4);
          const blocked = !pathClear(g.x, g.z, g.nx, g.nz, false) || !!S.buildings.find(b => b.left > 0 && Math.hypot(b.x - g.cx, b.z - g.cz) < 16);
          g.cy = Math.max(g.y, groundY(g.nx, g.nz)) + (blocked ? rand(22, 26) : rand(6, 10));
          g.R = rand(5, 8.5); g.w = (Math.random() < 0.5 ? -1 : 1) * rand(0.8, 1.2); g.th = rand(0, 6.28); g.tm = rand(...BIRD.wheel) + (blocked ? 2 : 0); g.st = 1;
        }
      } else if (g.st === 1) {
        g.tm -= dt; g.th += g.w * dt;
        if (g.tm <= 0) { g.x = g.nx; g.z = g.nz; g.high = g.nhigh; g.y = g.high ? perchY(g.x, g.z) : groundY(g.x, g.z); g.ver++; g.st = 2; g.tm = 9; }
      } else { g.tm -= dt; if (g.tm <= 0) { g.st = 0; g.tm = rand(...BIRD.rest); } }
    }
  }
  function bird(a: Animal, dt: number, i: number, rig: Rig, scale: number) {
    const G = groups[i], g = G[a.grp] ?? G[0];
    if (!g) { a.out = true; return; }
    if (a.a5 !== g.ver) { // the flock has a new perch: choose my own spot there
      const r = g.high ? 1.6 : 2.4, ang = rand(0, 6.28), d = Math.sqrt(Math.random()) * r;
      a.tx = g.x + Math.cos(ang) * d; a.tz = g.z + Math.sin(ang) * d; a.ty = g.high ? g.y + rand(-0.5, 0.9) : groundY(a.tx, a.tz); a.a5 = g.ver;
    }
    if (a.st === 0) {
      if (g.st === 1) { a.tm -= dt; if (a.tm <= 0) { a.st = 1; a.vy = 3.5; a.vx = rand(-2, 2); a.vz = rand(-2, 2); } }
      else {
        a.a1 -= dt;
        if (a.a1 <= 0) { // a hop, a look around, or a peck
          a.a1 = rand(0.5, 3); a.yaw += rand(-1.5, 1.5);
          if (!g.high && Math.random() < 0.6) { const nx = a.tx + rand(-0.5, 0.5), nz = a.tz + rand(-0.5, 0.5); if ((nx - g.x) ** 2 + (nz - g.z) ** 2 < 9) { a.tx = nx; a.tz = nz; a.ty = groundY(nx, nz); a.a0 = 0.22; } }
          else if (!g.high) a.a2 = 0.45;
        }
      }
      const k = Math.min(1, dt * 12); a.x += (a.tx - a.x) * k; a.z += (a.tz - a.z) * k;
      if (a.a0 > 0) a.a0 -= dt; if (a.a2 > 0) a.a2 -= dt;
      a.y = a.ty + (a.a0 > 0 ? Math.sin(Math.PI * a.a0 / 0.22) * 0.12 : 0);
      a.pitch = a.a2 > 0 ? -0.75 * Math.sin(Math.PI * a.a2 / 0.45) : 0; a.roll = 0;
      LA[0] = LA[1] = -1.25; LS[0] = 0.5;
    } else {
      let tx = a.tx, ty = a.ty, tz = a.tz;
      if (g.st === 1) { const th = g.th + a.a3, r = g.R * (0.7 + 0.6 * a.a4); tx = g.cx + Math.cos(th) * r; tz = g.cz + Math.sin(th) * r; ty = g.cy + Math.sin(th * 2 + a.a3 * 4) * 1.2; }
      else { const hd = Math.hypot(tx - a.x, tz - a.z); if (hd > 2.5) ty += Math.min(4, hd * 0.35); }
      const dx = tx - a.x, dy = ty - a.y, dz = tz - a.z, d = Math.hypot(dx, dy, dz) || 1e-3, sp = BIRD.speed * (g.st === 1 ? 1 : clamp(d / 3, 0.35, 1.15)), k = Math.min(1, dt * 3.2);
      a.vx += (dx / d * sp - a.vx) * k; a.vy += (dy / d * sp - a.vy) * k; a.vz += (dz / d * sp - a.vz) * k;
      a.x += a.vx * dt; a.y += a.vy * dt; a.z += a.vz * dt;
      const yaw = Math.atan2(a.vz, a.vx), turn = wrap(yaw - a.yaw) / Math.max(dt, 1e-3);
      a.yaw = yaw; a.roll += (clamp(turn * 0.3, -0.9, 0.9) - a.roll) * Math.min(1, dt * 6); a.pitch = clamp(a.vy / BIRD.speed, -0.6, 0.6);
      if (g.st !== 1 && d < 0.7) { a.st = 0; a.tm = rand(0, 0.7); a.a1 = rand(0.3, 2); a.vx = a.vy = a.vz = 0; }
      a.ph += dt * 24;
      const glide = g.st === 1 && Math.sin(a.ph * 0.07 + a.a3 * 5) > 0.55;
      LA[0] = LA[1] = glide ? 0.12 : Math.sin(a.ph) * 0.95 + 0.1; LS[0] = 1;
    }
    rig.put(a.x, a.y, a.z, a.yaw, a.pitch, a.roll, a.s * scale, LA, LS);
  }

  function flit(a: Animal, dt: number, sp: Spec, rig: Rig) {
    const P = FLIT[sp.id];
    const retarget = () => {
      if (Math.random() < P.reloc || !valid(sp.sites[0], a.hx, a.hz) && !valid(sp.sites[sp.sites.length - 1], a.hx, a.hz)) {
        const s = pick(sp.sites, a.x, a.z, 55); if (s && pathClear(a.x, a.z, s.x, s.z, false)) { a.hx = s.x; a.hz = s.z; }
      }
      const ang = rand(0, 6.28), d = Math.sqrt(Math.random()) * P.radius;
      a.tx = a.hx + Math.cos(ang) * d; a.tz = a.hz + Math.sin(ang) * d; a.ty = surfaceY(a.tx, a.tz) + rand(P.lo, P.hi); a.tm = rand(P.leg[0], P.leg[1]) + 2;
    };
    if (a.st === 1) { // pausing: a butterfly settles, a bee works a flower, a dragonfly hovers
      a.tm -= dt; const k = Math.min(1, dt * 5); a.vx -= a.vx * k; a.vy -= a.vy * k; a.vz -= a.vz * k;
      if (a.tm <= 0) { a.st = 0; retarget(); }
    } else {
      a.tm -= dt;
      const dx = a.tx - a.x, dy = a.ty - a.y, dz = a.tz - a.z, d = Math.hypot(dx, dy, dz) || 1e-3;
      if (d < 0.35 || a.tm <= 0) { if (Math.random() < P.pauseP && d < 1.5) { a.st = 1; a.tm = rand(P.pause[0], P.pause[1]); } else retarget(); }
      const k = Math.min(1, dt * P.k);
      a.vx += (dx / d * P.speed - a.vx) * k; a.vy += (dy / d * P.speed * 0.8 - a.vy) * k; a.vz += (dz / d * P.speed - a.vz) * k;
    }
    a.x += a.vx * dt; a.y += a.vy * dt; a.z += a.vz * dt;
    const hs = Math.hypot(a.vx, a.vz);
    if (hs > 0.25) { const yaw = Math.atan2(a.vz, a.vx), turn = wrap(yaw - a.yaw); a.yaw += turn * Math.min(1, dt * 10); a.roll += (clamp(turn * 2, -0.8, 0.8) - a.roll) * Math.min(1, dt * 5); } else a.roll *= 1 - Math.min(1, dt * 4);
    a.pitch = sp.id === 'bat' ? clamp(a.vy / P.speed, -0.5, 0.5) : 0;
    const settled = sp.id === 'butterfly' && a.st === 1;
    a.ph += dt * (settled ? 2.5 : P.flap);
    const f = P.base + Math.sin(a.ph) * (settled ? 0.5 : P.amp) + (settled ? 0.5 : 0);
    LA[0] = LA[1] = f;
    const bob = sp.id === 'butterfly' && !settled ? Math.sin(a.ph * 0.5) * 0.07 : sp.id === 'bee' ? Math.sin(a.ph * 0.05) * 0.03 : 0;
    rig.put(a.x, a.y + bob, a.z, a.yaw, a.pitch, a.roll, a.s * sp.scale, LA, null, a.tint);
  }

  function frog(a: Animal, dt: number, sp: Spec, rig: Rig) {
    if (a.st === 0) {
      a.tm -= dt;
      const scared = (a.x - mx) ** 2 + (a.z - mz) ** 2 < 64;
      if (a.tm <= 0 || (scared && a.tm > 0.25)) {
        let ang = scared ? Math.atan2(a.z - mz, a.x - mx) + rand(-0.6, 0.6) : Math.hypot(a.hx - a.x, a.hz - a.z) > 2.2 ? Math.atan2(a.hz - a.z, a.hx - a.x) + rand(-0.5, 0.5) : rand(0, 6.28);
        for (let tries = 0; tries < 4; tries++, ang += 1.6) {
          const d = rand(0.6, 1.2), tx = a.x + Math.cos(ang) * d, tz = a.z + Math.sin(ang) * d, w = water(tx, tz);
          if (!inWild(tx, tz) || (!scared && w > 0.6) || (!scared && w === 0 && !nearWater(tx, tz) && tries < 3)) continue;
          a.a0 = a.x; a.a1 = a.z; a.a2 = a.y; a.tx = tx; a.tz = tz; a.ty = groundY(tx, tz) + (w > 0.12 ? w - 0.06 : 0); a.yaw = ang; a.st = 1; a.tm = 0; break;
        }
        if (a.st === 0) a.tm = scared ? 0.25 : rand(1, 3);
      }
      a.pitch = 0;
    } else {
      a.tm += dt / 0.42; const t = Math.min(1, a.tm);
      a.x = a.a0 + (a.tx - a.a0) * t; a.z = a.a1 + (a.tz - a.a1) * t; a.y = a.a2 + (a.ty - a.a2) * t + Math.sin(Math.PI * t) * 0.38; a.pitch = Math.cos(Math.PI * t) * 0.6;
      if (t >= 1) { a.st = 0; a.tm = rand(1.5, 7); a.pitch = 0; }
    }
    rig.put(a.x, a.y, a.z, a.yaw, a.pitch, 0, a.s * sp.scale, LA, null);
  }

  function duck(a: Animal, dt: number, sp: Spec, rig: Rig) {
    const scared = (a.x - mx) ** 2 + (a.z - mz) ** 2 < 100;
    const choose = () => {
      let best = -1, bx = a.x, bz = a.z;
      for (let i = 0; i < 5; i++) {
        const ang = rand(0, 6.28), d = rand(2, 8), x = a.hx + Math.cos(ang) * d, z = a.hz + Math.sin(ang) * d;
        if (water(x, z) < W.swimMin || water((x + a.x) / 2, (z + a.z) / 2) < 0.1) continue;
        const sc = scared ? (x - mx) ** 2 + (z - mz) ** 2 : Math.random(); if (sc > best) { best = sc; bx = x; bz = z; }
      }
      if (best < 0) { const s = pick(sp.sites, a.x, a.z, 30); if (s) { a.hx = s.x; a.hz = s.z; bx = s.x; bz = s.z; best = 0; } }
      if (best >= 0) { a.tx = bx; a.tz = bz; a.st = 1; a.tm = 20; } else a.tm = 2;
    };
    if (a.st === 0) { a.tm -= dt; a.v *= 1 - Math.min(1, dt * 2); if (a.a0 > 0) a.a0 -= dt; if (a.tm <= 0 || (scared && a.a0 <= 0)) choose(); }
    else {
      const dx = a.tx - a.x, dz = a.tz - a.z, d = Math.hypot(dx, dz);
      a.yaw = turnToward(a.yaw, Math.atan2(dz, dx), 1.8 * dt); a.v += ((scared ? 1.8 : 0.75) - a.v) * Math.min(1, dt * 2); a.tm -= dt;
      const nx = a.x + Math.cos(a.yaw) * a.v * dt, nz = a.z + Math.sin(a.yaw) * a.v * dt;
      if (water(nx, nz) > 0.05) { a.x = nx; a.z = nz; } else a.tm = 0;
      if (d < 0.6 || a.tm <= 0) { a.st = 0; a.tm = rand(2, 7); if (Math.random() < 0.4 && !scared) a.a0 = 1.8; }
    }
    a.ph += dt * 2;
    const dab = a.st === 0 && a.a0 > 0 ? Math.sin(Math.PI * clamp(a.a0 / 1.8, 0, 1)) : 0;
    a.y = surfaceY(a.x, a.z) + Math.sin(a.ph) * 0.012 - 0.02;
    rig.put(a.x, a.y - dab * 0.05, a.z, a.yaw, -dab * 1.15 + Math.sin(a.ph * 0.7) * 0.03, Math.sin(a.ph * 0.9) * 0.03, a.s * sp.scale, LA, null);
  }

  function heron(a: Animal, dt: number, sp: Spec, rig: Rig) {
    const scared = (a.x - mx) ** 2 + (a.z - mz) ** 2 < 18 * 18;
    let legL = 0.08, legR = -0.06, neck = 0, wing = 0, wingS = 0;
    if (a.st === 0) { // standing watch, now and then a strike
      a.tm -= dt; if (a.a0 > 0) a.a0 -= dt; else if (Math.random() < dt * 0.12) a.a0 = 0.9;
      neck = a.a0 > 0 ? -1.15 * Math.sin(Math.PI * clamp(a.a0 / 0.9, 0, 1)) ** 2 : Math.sin(a.ph * 0.3) * 0.04;
      a.ph += dt; a.pitch = a.a0 > 0 ? neck * 0.25 : 0;
      if (scared || a.tm <= 0) {
        const s = scared || Math.random() < 0.3 ? pick(sp.sites, a.x, a.z, 160, 30) : null;
        if (s && Math.hypot(s.x - a.x, s.z - a.z) > 10) { a.tx = s.x; a.tz = s.z; a.hx = s.x; a.hz = s.z; a.st = 2; a.vy = 2; a.a1 = Math.max(groundY(a.x, a.z), groundY(s.x, s.z)) + rand(6, 9); a.a0 = 0; }
        else {
          a.tm = rand(6, 20);
          for (let i = 0; i < 4; i++) { const ang = rand(0, 6.28), d = rand(1.5, 5), x = a.x + Math.cos(ang) * d, z = a.z + Math.sin(ang) * d, w = water(x, z); if (w > 0 && w < W.shallowMax) { a.tx = x; a.tz = z; a.st = 1; a.tm = 15; break; } }
        }
      }
      a.y = groundY(a.x, a.z);
    } else if (a.st === 1) { // wading a few slow steps
      const dx = a.tx - a.x, dz = a.tz - a.z, d = Math.hypot(dx, dz);
      a.yaw = turnToward(a.yaw, Math.atan2(dz, dx), 2 * dt); a.x += Math.cos(a.yaw) * 0.55 * dt; a.z += Math.sin(a.yaw) * 0.55 * dt; a.ph += dt * 3.2; a.tm -= dt;
      legL = Math.sin(a.ph) * 0.4; legR = -legL; neck = Math.sin(a.ph) * 0.08; a.y = groundY(a.x, a.z); a.pitch = 0;
      if (d < 0.4 || a.tm <= 0 || scared) { a.st = 0; a.tm = scared ? 0 : rand(6, 20); }
    } else { // flying to another stretch of shallows
      const hx = a.tx - a.x, hz = a.tz - a.z, hd = Math.hypot(hx, hz), gy = groundY(a.tx, a.tz), ty = hd < 10 ? gy + hd * 0.25 : a.a1;
      const dy = ty - a.y, d = Math.hypot(hx, dy, hz) || 1e-3, spd = hd < 6 ? 3 + hd * 0.6 : 7.5, k = Math.min(1, dt * 1.6);
      a.vx += (hx / d * spd - a.vx) * k; a.vy += (dy / d * spd - a.vy) * k; a.vz += (hz / d * spd - a.vz) * k;
      a.x += a.vx * dt; a.y = Math.max(a.y + a.vy * dt, groundY(a.x, a.z)); a.z += a.vz * dt;
      if (Math.hypot(a.vx, a.vz) > 0.3) a.yaw = turnToward(a.yaw, Math.atan2(a.vz, a.vx), 3 * dt);
      a.pitch = clamp(a.vy / 7.5, -0.4, 0.4); a.ph += dt * 5.5;
      wing = Math.sin(a.ph) * 0.75 + 0.1; wingS = 1; legL = legR = -1.3; neck = 0.45;
      if (hd < 0.8 && Math.abs(a.y - gy) < 0.8) { a.st = 0; a.tm = rand(6, 20); a.vx = a.vy = a.vz = 0; a.y = gy; a.pitch = 0; }
    }
    LA[0] = legL; LA[1] = legR; LA[2] = neck; LA[3] = LA[4] = wing; LS[0] = 1; LS[1] = 1; LS[2] = wingS;
    rig.put(a.x, a.y, a.z, a.yaw, a.pitch, 0, a.s * sp.scale, LA, LS);
  }

  function roam(a: Animal, dt: number, sp: Spec, rig: Rig, L: Animal[]) {
    const P = ROAM[sp.id], d2m = (a.x - mx) ** 2 + (a.z - mz) ** 2;
    if (a.st !== 2 && d2m < P.fleeR * P.fleeR) { // bolt directly away from the machine
      const base = Math.atan2(a.z - mz, a.x - mx);
      for (const off of [0, 0.6, -0.6, 1.2, -1.2, 2, -2]) {
        const ang = base + off + rand(-0.2, 0.2); a.tx = clamp(a.x + Math.cos(ang) * P.fleeD, WILD.x0 + 4, WILD.x1 - 4); a.tz = clamp(a.z + Math.sin(ang) * P.fleeD, -52, WILD.z1 - 4);
        if (pathClear(a.x, a.z, a.tx, a.tz, P.dry)) break;
      }
      a.st = 2; a.tm = 5;
    }
    if (a.st === 0) {
      a.tm -= dt; a.v *= 1 - Math.min(1, dt * 6);
      if (a.tm <= 0) {
        let tx = NaN, tz = NaN;
        const lead = L[0];
        if (sp.id === 'deer' && lead !== a && Math.random() < 0.75) { const x = lead.tx + rand(-6, 6), z = lead.tz + rand(-6, 6); if (water(x, z) === 0 && (x - mx) ** 2 + (z - mz) ** 2 > P.fleeR ** 2) { tx = x; tz = z; } } // keep with the herd
        if (isNaN(tx)) { const s = pick(sp.sites, a.x, a.z, P.range, P.fleeR + 6); if (s) { tx = s.x + rand(-1, 1); tz = s.z + rand(-1, 1); } }
        if (!isNaN(tx) && pathClear(a.x, a.z, tx, tz, P.dry)) { a.tx = tx; a.tz = tz; a.st = 1; a.tm = 25; } else a.tm = rand(1, 3);
      }
    } else {
      const dx = a.tx - a.x, dz = a.tz - a.z, d = Math.hypot(dx, dz), run = a.st === 2;
      a.yaw = turnToward(a.yaw, Math.atan2(dz, dx), P.turn * dt * (run ? 2 : 1));
      a.v += ((run ? P.run : P.walk) - a.v) * Math.min(1, dt * 4); a.tm -= dt;
      a.x += Math.cos(a.yaw) * a.v * dt; a.z += Math.sin(a.yaw) * a.v * dt;
      if (d < 0.8 || a.tm <= 0) { a.st = 0; a.tm = run ? rand(0.5, 1.5) : rand(P.idle[0], P.idle[1]); a.a0 = Math.random(); }
    }
    pushOutOfBuildings(a);
    a.y += (groundY(a.x, a.z) - a.y) * Math.min(1, dt * 12);
    a.ph += a.v * dt * P.stride;
    const moving = a.v > 0.25, sw = Math.sin(a.ph), s = a.s * sp.scale;
    let y = a.y, pitch = 0;
    if (sp.id === 'hare' || sp.id === 'snowhare') {
      if (moving) { y += Math.max(0, sw) * 0.13 * s; pitch = Math.cos(a.ph) * 0.2; LA[0] = LA[1] = sw * 0.7; LA[2] = LA[3] = -sw * 0.9; }
      else { const up = a.a0 > 0.65 ? 1 : 0; a.a1 += (up - a.a1) * Math.min(1, dt * 4); pitch = a.a1 * 0.5; LA[0] = LA[1] = 0.15 - a.a1 * 0.5; LA[2] = LA[3] = -0.1 - a.a1 * 0.5; }
    } else {
      const amp = moving ? (a.st === 2 ? 0.8 : 0.5) : 0;
      LA[0] = sw * amp; LA[1] = -sw * amp; LA[2] = -sw * amp; LA[3] = sw * amp;
      if (sp.id === 'fox') { LA[4] = moving ? (a.st === 2 ? 0.25 : -0.1) + Math.sin(a.ph * 0.5) * 0.08 : -0.35 + Math.sin(save.t * 1.7 + a.tint) * 0.08; y += moving ? Math.abs(sw) * 0.02 : 0; }
      else { // deer: head down to graze, up when walking or when the machine is anywhere near
        const want = moving ? 0.12 : d2m < (P.fleeR * 2) ** 2 || a.a0 > 0.7 ? 0.2 : -1.75 + Math.sin(save.t * 2.3 + a.tint) * 0.06;
        a.a1 += (want - a.a1) * Math.min(1, dt * 3); LA[4] = a.a1; y += moving ? Math.abs(sw) * 0.03 : 0;
      }
    }
    rig.put(a.x, y, a.z, a.yaw, pitch, 0, s, LA, null);
  }

  // ---- field guide and chip
  const ui = buildUI();
  function buildUI() {
    for (const id of ['wl-style', 'wl-chip', 'wl-guide']) document.getElementById(id)?.remove();
    const style = document.createElement('style'); style.id = 'wl-style';
    style.textContent = `
#wl-chip{position:fixed;right:16px;top:16px;display:flex;align-items:center;gap:9px;padding:8px 12px;margin:0;cursor:pointer;color:var(--text,#f3f1e8);
  background:var(--glass,rgba(24,28,26,.62));border:1px solid var(--edge,rgba(255,255,255,.14));border-radius:10px;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
  font:500 13px var(--body,sans-serif);z-index:5;transition:border-color .2s}
#wl-chip:hover,#wl-chip[aria-expanded=true]{border-color:rgba(255,255,255,.34)}
#wl-chip:focus-visible,#wl-guide .wl-close:focus-visible{outline:2px solid var(--leaf,#9fd36a);outline-offset:2px}
#wl-chip small{color:var(--muted,#b9bdb2);text-transform:uppercase;letter-spacing:.08em;font-size:11px}
#wl-chip b{font-family:var(--display,sans-serif);font-size:17px;font-variant-numeric:tabular-nums}
#wl-chip b i{font-style:normal;color:var(--muted,#b9bdb2);font-weight:600}
#wl-chip kbd,#wl-guide kbd{font-family:var(--display,sans-serif);font-size:12px;color:var(--text,#f3f1e8);background:rgba(255,255,255,.1);border-radius:4px;padding:0 6px}
#wl-chip .wl-dot{width:8px;height:8px;border-radius:50%;background:var(--leaf,#9fd36a);opacity:.35}
#wl-chip.has .wl-dot{opacity:1}
#wl-chip.new{animation:wl-pulse 1.6s ease-out 2}
@keyframes wl-pulse{0%{box-shadow:0 0 0 0 rgba(159,211,106,.7)}100%{box-shadow:0 0 0 16px rgba(159,211,106,0)}}
#wl-guide{position:fixed;left:50%;top:72px;bottom:104px;transform:translateX(-50%);width:min(900px,calc(100% - 32px));display:flex;flex-direction:column;padding:0;
  color:var(--text,#f3f1e8);background:rgba(22,26,24,.9);border:1px solid var(--edge,rgba(255,255,255,.14));border-radius:12px;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
  font:400 14px/1.45 var(--body,sans-serif);z-index:20;outline:none;box-shadow:0 18px 60px rgba(0,0,0,.35),0 0 0 100vmax rgba(10,12,11,.32)}
#wl-guide[hidden]{display:none}
#wl-guide header{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding:16px 20px 12px;border-bottom:1px solid var(--edge,rgba(255,255,255,.14))}
#wl-guide h2{font-family:var(--display,sans-serif);font-size:22px;letter-spacing:-.01em;margin:0 0 2px}
#wl-guide header p{margin:0;color:var(--muted,#b9bdb2);max-width:60ch}
#wl-guide .wl-close{flex:none;display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;border:1px solid var(--edge,rgba(255,255,255,.14));background:rgba(255,255,255,.06);color:var(--text,#f3f1e8);font:500 13px var(--body,sans-serif);cursor:pointer}
#wl-guide .wl-close:hover{background:rgba(255,255,255,.12)}
#wl-guide .wl-list{overflow-y:auto;padding:14px 20px 18px;display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:10px;align-content:start;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.25) transparent}
.wl-card{display:grid;grid-template-columns:104px 1fr;gap:12px;padding:12px;border-radius:10px;background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.07);min-width:0}
.wl-card.here{background:rgba(159,211,106,.08);border-color:rgba(159,211,106,.28)}
.wl-pic{width:104px;height:78px;border-radius:8px;background:rgba(0,0,0,.22);display:grid;place-items:center;overflow:hidden}
.wl-pic img{width:100%;height:100%;object-fit:contain;display:block}
.wl-card.locked .wl-pic img{filter:brightness(0) invert(1);opacity:.42}
.wl-card.gone .wl-pic img{filter:grayscale(1);opacity:.6}
.wl-card h3{font-family:var(--display,sans-serif);font-size:17px;margin:0;letter-spacing:-.005em}
.wl-card.locked h3{color:var(--muted,#b9bdb2)}
.wl-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:4px}
.wl-count{flex:none;font:600 12px var(--body,sans-serif);color:#17200f;background:var(--leaf,#9fd36a);border-radius:999px;padding:1px 9px;font-variant-numeric:tabular-nums}
.wl-card.gone .wl-count{background:var(--salvage,#f0b84a)}
.wl-card p{margin:0 0 6px;color:var(--text,#f3f1e8)}
.wl-card small{color:var(--muted,#b9bdb2);font-size:12px}
.wl-needs{list-style:none;margin:4px 0 0;padding:0;display:grid;gap:3px;font-size:13px}
.wl-needs li{display:grid;grid-template-columns:16px 1fr;gap:7px;align-items:baseline;color:var(--muted,#b9bdb2)}
.wl-needs li::before{content:"";width:10px;height:10px;border-radius:50%;border:1.5px solid rgba(255,255,255,.4);align-self:center;justify-self:center}
.wl-needs li.ok{color:var(--text,#f3f1e8)}
.wl-needs li.ok::before{background:var(--leaf,#9fd36a);border-color:var(--leaf,#9fd36a);box-shadow:inset 0 0 0 2px rgba(22,26,24,.9)}
.wl-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media (max-width:620px){#wl-chip{top:auto;bottom:76px;right:16px}#wl-guide{top:16px;bottom:16px}#wl-guide .wl-list{grid-template-columns:1fr}.wl-card{grid-template-columns:72px 1fr}.wl-pic{width:72px;height:54px}}
@media (prefers-reduced-motion:reduce){#wl-chip.new{animation:none}}`;
    document.head.appendChild(style);

    const chip = document.createElement('button'); chip.id = 'wl-chip'; chip.type = 'button';
    chip.setAttribute('aria-controls', 'wl-guide'); chip.setAttribute('aria-expanded', 'false'); chip.title = 'Open the field guide (G)';
    chip.innerHTML = '<span class="wl-dot"></span><small>Wildlife</small><b></b><kbd>G</kbd>';
    const chipN = chip.querySelector('b')!;
    const panel = document.createElement('section'); panel.id = 'wl-guide'; panel.hidden = true; panel.tabIndex = -1;
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Field guide');
    panel.innerHTML = '<header><div><h2>Field guide</h2><p></p></div><button type="button" class="wl-close" aria-label="Close the field guide">Close <kbd>Esc</kbd></button></header><div class="wl-list"></div>';
    const sub = panel.querySelector('p')!, list = panel.querySelector('.wl-list') as HTMLElement;
    const cards = SPECIES.map(() => { const c = document.createElement('article'); c.className = 'wl-card'; list.appendChild(c); return c; });
    const htmlNow: string[] = SPECIES.map(() => ''), pics: string[] = [];
    document.body.append(chip, panel);
    let open = false, chipText = '', uiT = 0;

    function portraits() { // render each model once to a small picture; locked kinds show it as a silhouette
      const w = 416, h = 312, r = ctx.renderer, rt = new THREE.WebGLRenderTarget(w, h); rt.texture.colorSpace = THREE.SRGBColorSpace;
      const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 50), buf = new Uint8Array(w * h * 4);
      scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f7a, 2.2)); const sun = new THREE.DirectionalLight(0xfff2dd, 2.4); sun.position.set(2, 5, 4); scene.add(sun);
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const g2 = cv.getContext('2d')!;
      const prevRT = r.getRenderTarget(), prevColor = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha();
      try {
        r.setClearColor(0x000000, 0);
        SPECIES.forEach((sp, i) => {
          const def = defs[sp.id], grp = new THREE.Group(); grp.add(new THREE.Mesh(def.body, solid));
          let k = 0;
          def.limbs.forEach((l, li) => { const sc = def.poseScale ? def.poseScale[li] : 1; for (const sl of l.slots) {
            const m = new THREE.Mesh(l.geo, thin); m.position.set(...sl.at); m.quaternion.setFromAxisAngle(AXES[sl.axis], (def.pose[k++] ?? 0) * (sl.sign ?? 1)); m.scale.set(sc, sc, sl.mirror ? -sc : sc); grp.add(m);
          } });
          if (def.tints) grp.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh && m.material === thin) { m.material = thin.clone(); (m.material as THREE.MeshStandardMaterial).color.set(def.tints![0]); } });
          scene.add(grp); grp.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(grp), c = box.getCenter(new THREE.Vector3()), rad = box.getSize(new THREE.Vector3()).length() / 2;
          cam.position.copy(c).add(new THREE.Vector3(0.45, 0.4, 1).normalize().multiplyScalar(10)); cam.lookAt(c);
          const half = rad * 0.92; cam.left = -half * w / h; cam.right = half * w / h; cam.top = half; cam.bottom = -half; cam.updateProjectionMatrix();
          r.setRenderTarget(rt); r.clear(); r.render(scene, cam); r.readRenderTargetPixels(rt, 0, 0, w, h, buf);
          const img = g2.createImageData(w, h);
          for (let y = 0; y < h; y++) img.data.set(buf.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
          g2.putImageData(img, 0, 0); pics[i] = cv.toDataURL('image/png');
          scene.remove(grp);
        });
      } catch (err) { console.warn('wildlife: portraits unavailable', err); }
      r.setRenderTarget(prevRT); r.setClearColor(prevColor, prevAlpha); rt.dispose();
    }
    function refresh() {
      const n = present(), text = n + ' / ' + N;
      if (text !== chipText) { chipText = text; chipN.innerHTML = n + ' <i>/ ' + N + '</i>'; chip.classList.toggle('has', n > 0); chip.setAttribute('aria-label', 'Wildlife: ' + n + ' of ' + N + ' kinds present. Open the field guide.'); }
      if (!open) return;
      sub.textContent = n === 0 ? 'Nothing lives here yet. Animals arrive on their own once the land can feed and shelter them. Each entry lists what that animal is waiting for.'
        : n + ' of ' + N + ' kinds live here now. Animals arrive on their own once the land suits them. Each locked entry lists what that animal is waiting for.';
      SPECIES.forEach((sp, i) => {
        const r = recs[i], state = r.here ? 'here' : r.seen ? 'gone' : 'locked';
        const pic = '<div class="wl-pic">' + (pics[i] ? '<img alt="" src="' + pics[i] + '">' : '') + '</div>';
        const needs = () => '<ul class="wl-needs">' + sp.needs.map(nd => { const v = metric(nd.key), ok = needMet(nd, v); return '<li class="' + (ok ? 'ok' : '') + '"><span>' + needText(nd, v) + '<span class="wl-sr">' + (ok ? ' (met)' : ' (not yet)') + '</span></span></li>'; }).join('') + '</ul>';
        const when = 'First seen ' + (r.at < 60 ? 'in the first minute' : 'after ' + Math.floor(r.at / 60) + ' min') + ', at ' + r.pct + '% restoration';
        let body: string;
        if (state === 'here') body = '<div class="wl-head"><h3>' + sp.name + '</h3><span class="wl-count">' + r.pop + ' here</span></div><p>' + sp.blurb + '</p><small>' + when + (capNow[i] > r.pop ? '. Room for ' + capNow[i] + '.' : '') + '</small>';
        else if (state === 'gone') body = '<div class="wl-head"><h3>' + sp.name + '</h3><span class="wl-count">Moved away</span></div><small>' + when + '. To bring them back:</small>' + needs();
        else body = '<div class="wl-head"><h3>Not yet seen</h3></div><small>Waiting for:</small>' + needs();
        const html = pic + '<div>' + body + '</div>';
        if (html !== htmlNow[i]) { htmlNow[i] = html; cards[i].className = 'wl-card ' + state; cards[i].innerHTML = html; }
      });
    }
    function setOpen(v: boolean) {
      if (v === open) return;
      open = v; panel.hidden = !v; chip.setAttribute('aria-expanded', String(v));
      if (v) { if (!pics.length) portraits(); refresh(); panel.focus({ preventScroll: true }); }
      else (document.activeElement as HTMLElement | null)?.blur?.();
    }
    chip.addEventListener('click', () => { setOpen(!open); if (!open) chip.blur(); });
    panel.querySelector('.wl-close')!.addEventListener('click', () => setOpen(false));
    addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'KeyG' && !e.repeat) setOpen(!open);
      else if (e.code === 'Escape' && open) setOpen(false);
    });
    // While the guide is open the arrow and paging keys scroll it instead of steering the machine.
    addEventListener('keydown', e => {
      if (!open) return;
      const page = list.clientHeight * 0.85, by = e.code === 'ArrowDown' ? 60 : e.code === 'ArrowUp' ? -60 : e.code === 'PageDown' ? page : e.code === 'PageUp' ? -page : e.code === 'Home' ? -1e6 : e.code === 'End' ? 1e6 : 0;
      if (!by) return;
      list.scrollBy({ top: by }); e.preventDefault(); e.stopPropagation();
    }, true);
    refresh();
    return {
      tick(dt: number) { if ((uiT += dt) >= 0.5) { uiT = 0; refresh(); } },
      pulse() { chip.classList.remove('new'); void chip.offsetWidth; chip.classList.add('new'); setTimeout(() => chip.classList.remove('new'), 3400); },
      setOpen, isOpen: () => open,
    };
  }

  // ---- the frame
  let errors = 0, costMs = 0;
  function update(rawDt: number) {
    const t0 = performance.now(), dt = clamp(rawDt, 0, 0.1);
    save.t += dt;
    const m = ctx.activeMachine(); if (m) { mx = m.x; mz = m.z; }
    probe(booting ? 500 : W.samplesWild, booting ? 60 : W.samplesLot);
    arriveCd -= dt;
    if ((popT += dt) >= W.popTick) { popT -= W.popTick; if (popT > W.popTick) popT = 0; populations(); }
    if ((spawnT += dt) >= 0.2 || booting) { spawnT = 0; census(); }
    booting = false;
    for (let i = 0; i < N; i++) {
      const sp = SPECIES[i], L = live[i], rig = rigs[i];
      rig.begin();
      if (sp.mode === 'flock') { flockGroups(i, dt); if (!L.length && !recs[i].here) groups[i].length = 0; }
      for (let k = L.length - 1; k >= 0; k--) {
        const a = L[k];
        if (a.out) { a.s -= dt / 0.9; if (a.s <= 0) { L[k] = L[L.length - 1]; L.pop(); continue; } } else if (a.s < 1) a.s = Math.min(1, a.s + dt / 0.9);
        LA.fill(0);
        if (sp.mode === 'flock') bird(a, dt, i, rig, sp.scale);
        else if (sp.mode === 'flit') flit(a, dt, sp, rig);
        else if (sp.mode === 'roam') roam(a, dt, sp, rig, L);
        else if (sp.mode === 'frog') frog(a, dt, sp, rig);
        else if (sp.mode === 'duck') duck(a, dt, sp, rig);
        else heron(a, dt, sp, rig);
      }
      rig.end();
    }
    scoreNow += (present() / N - scoreNow) * Math.min(1, dt * W.scoreEase);
    ui.tick(dt);
    costMs += (performance.now() - t0 - costMs) * 0.05;
  }

  ctx.stats.species = present();
  return {
    name: 'wildlife', weight: 0.2,
    parts: () => [{ label: 'Species living here', share: 1, value: scoreNow, todo: 'Open the field guide (G) to see what each missing animal needs.' }],
    score: () => scoreNow,
    update(dt: number) {
      if (errors >= 20) return; // something is badly wrong: stand down rather than take the game with us
      try { update(dt); } catch (err) { if (++errors === 1 || errors === 20) console.error('wildlife: error in update' + (errors === 20 ? ', stopping' : ''), err); }
    },
    // for the console and for tests: window.game.systems.find(s => s.name === 'wildlife').debug
    debug: { W, SPECIES, recs, live, pools, ui, metric, cost: () => costMs, animals: () => live.reduce((n, l) => n + l.length, 0) },
  } as System;
}
