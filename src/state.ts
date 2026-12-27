// All game progress lives in one plain object. It is saved to localStorage
// about once a second, so a hot reload or page refresh picks up where you were.
import { T } from './tuning';
import { lotHeight } from './relief';

/** `y` is the height of the lot's flat pad (see relief.ts); everything standing on the lot sits at that height. */
export interface Lot { id: number; x: number; z: number; y: number; size: number; kind: 'building' | 'yard' | 'parking'; heal: number }
export interface Building { id: number; lot: number; x: number; z: number; w: number; d: number; floors: number; left: number; hp: number; tint: number;
  /** Which structural pieces are gone: base64 bitset in the piece order of collapse.ts. */ gone: string;
  /** Salvage loads this building yields / has already dropped, per kind [concrete, steel, glass, timber]. Filled in by collapse.ts. */ quota: number[]; spawned: number[] }
/** One load of salvage lying on a lot. kind: 0 concrete, 1 steel, 2 glass, 3 timber. */
export interface Rubble { id: number; x: number; z: number; lot: number; kind: number }
export interface Machine { type: string; x: number; z: number; a: number; v: number; /** Flying machines only: height, and whether it is off the ground. */ y?: number; air?: boolean }
export interface State {
  version: number; seed: number; lots: Lot[]; buildings: Building[]; rubble: Rubble[]; machines: Machine[];
  active: number; carried: number; salvage: number; hauled: number; totalFloors: number; nextId: number; done: boolean;
  /** Kinds aboard the hauler, in loading order (carried === load.length). */ load: number[];
  /** Loads tipped at the yard per kind; sorted = how many of those went into their matching bay. */ stock: number[]; sorted: number;
  /** Salvage loads the whole block yields (sum of every building's quota). */ totalSalvage: number;
  ext: Record<string, any>; // per-system saved data, keyed by system name
}

const KEY = 'second-spring-state', VERSION = 3;   // the key keeps the game's first name so worlds saved before the rename still open
export const FLOOR_H = 3;

export function rng(a: number) {
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

export function newState(seed = 11): State {
  const r = rng(seed), COLS = 4, ROWS = 3, LOT = 18, PITCH = 27;
  const lots: Lot[] = [], buildings: Building[] = [];
  let id = 1;
  for (let row = 0; row < ROWS; row++) for (let col = 0; col < COLS; col++) {
    const x = (col - (COLS - 1) / 2) * PITCH, z = (row - (ROWS - 1) / 2) * PITCH;
    const kind = col === 0 && row === ROWS - 1 ? 'yard' : col === 2 && row === 1 ? 'parking' : 'building';
    const lot: Lot = { id: lots.length, x, z, y: lotHeight(x, z), size: LOT, kind, heal: 0 };
    lots.push(lot);
    if (kind === 'building') {
      const floors = 2 + Math.floor(r() * 6);
      buildings.push({ id: id++, lot: lot.id, x: x + (r() - .5) * 2, z: z + (r() - .5) * 2, w: 9 + r() * 4.5, d: 9 + r() * 4.5, floors, left: floors, hp: T.floorHp, tint: r(), gone: '', quota: [], spawned: [0, 0, 0, 0] });
    }
  }
  const yard = lots.find(l => l.kind === 'yard')!;
  return {
    version: VERSION, seed, lots, buildings, rubble: [],
    machines: [
      { type: 'crusher', x: yard.x - 3, z: yard.z - PITCH / 2, a: 0, v: 0 },
      { type: 'hauler', x: yard.x + 7, z: yard.z - PITCH / 2, a: 0, v: 0 },
    ],
    active: 0, carried: 0, salvage: 0, hauled: 0, load: [], stock: [0, 0, 0, 0], sorted: 0, totalSalvage: 0,
    totalFloors: buildings.reduce((n, b) => n + b.floors, 0), nextId: id, done: false, ext: {},
  };
}

export function loadState(): State {
  try {
    // the world is kept in localStorage so it is still there next visit; sessionStorage is read once for worlds from before that change
    const s = JSON.parse(localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || 'null');
    if (validState(s)) { s.ext ??= {}; return s; }
  } catch { /* storage unavailable or corrupt: start fresh */ }
  return newState();
}
/** True for something that looks like a world this version of the game can open. */
export function validState(s: any): s is State { return !!s && s.version === VERSION && Array.isArray(s.buildings) && Array.isArray(s.lots) && Array.isArray(s.machines); }
/** Returns false when the browser refused to store it (storage full or blocked). */
export function saveState(s: State): boolean { try { localStorage.setItem(KEY, JSON.stringify(s)); return true; } catch { return false; } }
export function clearState() { try { localStorage.removeItem(KEY); sessionStorage.removeItem(KEY); } catch { /* ignore */ } }

// Restoration, 0 to 1: buildings taken down, salvage hauled to the yard, and lots regrown.
export function score(s: State): number {
  const standing = s.buildings.reduce((n, b) => n + b.left, 0);
  const healLots = s.lots.filter(l => l.kind === 'building');
  const heal = healLots.reduce((n, l) => n + l.heal, 0) / healLots.length;
  return 0.4 * (1 - standing / s.totalFloors) + 0.3 * (s.totalSalvage > 0 ? Math.min(1, s.hauled / s.totalSalvage) : 0) + 0.3 * heal;
}
