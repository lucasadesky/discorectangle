// The contract between the core game (main.ts) and the optional systems in this folder.
// A system lives in one file, exports `create(ctx)`, and talks to the rest of the game only through `Ctx`.
import type * as THREE from 'three';
import type { State, Machine } from '../state';
import type { Sky } from '../sky';
import type { City } from '../city';

/** Open land south of the city block, where the river runs. Since the whole of LAND (relief.ts) became deformable terrain, WILD is just the name of this southern part. */
export const WILD = { x0: -135, x1: 135, z0: 58, z1: 258 };
export { LAND, inLand } from '../relief';
export const inWild = (x: number, z: number) => x >= WILD.x0 && x <= WILD.x1 && z >= WILD.z0 && z <= WILD.z1;

/** An extra drivable machine. Model axes: +x forward, +y up, +z right, origin on the ground. */
export interface MachineDef {
  type: string;                      // unique id, also stored in the save
  label: string;                     // shown in the HUD, e.g. "Dozer"
  model: THREE.Object3D;
  speed: number;                     // metres per second
  tracked: boolean;                  // true: pivots on the spot; false: must roll to steer
  jump?: boolean;                    // true: light and fast; the core rides it and lets it leave the ground off ramps
  fly?: boolean;                     // true: an aircraft; the core flies it (W S speed, A D bank, C X climb and descend)
  spawn: { x: number; z: number; a: number };
  /** Called every frame for this machine. `action` is true while it is the active machine and Space is held. */
  update?(dt: number, m: Machine, active: boolean, action: boolean): void;
  /** One-line hint shown at the bottom of the screen while this machine is active. */
  tip?(m: Machine): string;
}

export interface System {
  name: string;
  /** Share of the restoration score this system owns (the city block itself has weight 0.5). */
  weight?: number;
  /** 0..1 progress for this system; needed if weight is set. */
  score?(): number;
  /** What the score is made of, for the "what is left" panel. Shares add up to 1. */
  parts?(): Part[];
  /** Internals for tests and the browser console. */
  debug?: any;
  update(dt: number): void;
}

export interface Ctx {
  scene: THREE.Scene; camera: THREE.PerspectiveCamera; renderer: THREE.WebGLRenderer;
  S: State; sky: Sky; city: City;
  /** Pressed keys by KeyboardEvent.code. Read only. */
  keys: Record<string, boolean>;
  /** Shared numbers any system may write and any may read (always read with `?? 0`).
   *  main.ts writes: city (0..1 city-block score), restoration (0..1 total), buildingsStanding, rubble.
   *  terrain writes: waterArea (m2 of open water), wetland (0..1), riverNatural (0..1), paved (0..1 share of the original road and car-park surface still down).
   *  build writes: structures (count built).
   *  vegetation writes: grass, shrub, tree (0..1 share of growable land), treeCount.
   *  wildlife writes: species (count present). */
  stats: Record<string, number>;
  /** Ground height in metres at a world position, everywhere: city streets, lot pads (lot.y) and open land alike. Terrain replaces this; default is 0. */
  heightAt(x: number, z: number): number;
  /** Water depth in metres (0 = dry). Terrain replaces this. */
  waterAt(x: number, z: number): number;
  /** Soil moisture 0..1. Terrain replaces this; default 0.3. */
  moistureAt(x: number, z: number): number;
  /** How growable the ground is, 0..1: 0 on roads, standing buildings and unhealed lots; a lot's heal value on lots; 0.5 in WILD by default. Terrain may wrap it. */
  soilAt(x: number, z: number): number;
  /** What the ground is made of at a position: 'paved' (road or car-park surface: cannot be dug until peeled), 'pad' (a lot that still has a building, salvage or is not yet healed, and the salvage yard: flat, cannot be dug), 'lining' (river concrete), or 'ground' (diggable). Terrain replaces this; default 'ground'. */
  surfaceAt(x: number, z: number): 'ground' | 'paved' | 'pad' | 'lining';
  /** Strip paving within `radius` metres of a point. Returns how many square metres came up. Terrain replaces this; default does nothing. */
  peel(x: number, z: number, radius: number): number;
  /** Plant cover 0..1 and tree canopy 0..1 at a position. Vegetation replaces these; default 0. */
  coverAt(x: number, z: number): number;
  canopyAt(x: number, z: number): number;
  /** Events. Core emits: 'bite' {x,y,z}, 'floorDown' {building}, 'pickup' {x,z}, 'dump' {x,z}, 'switch' {type}.
   *  Systems may emit their own, e.g. wildlife emits 'species' {name}. */
  on(event: string, fn: (data: any) => void): void;
  emit(event: string, data?: any): void;
  addMachine(def: MachineDef): void;
  activeMachine(): Machine;
  toast(msg: string): void;
  spawnDust(x: number, y: number, z: number, n: number, spread: number): void;
  spawnDebris(x: number, y: number, z: number, n: number, spread?: number): void;
  /** Total restoration 0..1 across the city block and every scoring system. */
  score(): number;
}
/** Per-system saved data lives in ctx.S.ext[name]. It is written to localStorage about once a second as JSON, so keep it small (well under 100 KB) and plain. */
/** One line of the restoration breakdown: `share` of the system's score this part is worth, how far along it is, and what to do next. */
export type Part = { label: string; share: number; value: number; todo: string };
/** Two-player extras (a second copy of the newer machines, split screen, LAN play). On when the game is run from the project
 *  folder with `npm run dev` or `npm run host`; off in the built web version, which is single player. */
export const TWO_PLAYER: boolean = import.meta.env.DEV;
export type Create = (ctx: Ctx) => System;
