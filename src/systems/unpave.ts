// Unpaving: the road surface and car park can be peeled away so the block goes
// all the way back to open ground. The terrain system owns the surface itself
// (ctx.surfaceAt / ctx.peel / ctx.stats.paved, and the soil under peeled road);
// this file is the Peeler machine and what comes down with the road: street
// lamps, parked cars, and the far skyline sinking away as restoration rises.
import * as THREE from 'three';
import type { Ctx, System } from './api';

// ---- tunables
const PEEL_WIDTH = 4.5;         // width of the strip the drum lifts
const PEEL_SPEED = 3.2;         // top speed while peeling, m/s
const LAMP_REACH = 5;           // a lamp falls when road this close to it is gone
const CAR_REACH = 3;            // a parked car is scrapped when the drum passes this close
const SALVAGE_PER_M2 = 1 / 9;   // salvage paid for peeled surface
const SKYLINE_FROM = 0.2, SKYLINE_TO = 0.9; // restoration range over which the far towers sink
const WEIGHT = 0.3;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const M = (color: number | string, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.1, ...o });

function buildPeeler() {
  const g = new THREE.Group(), body = M('#b5523a'), trim = M('#8a3b28'), dark = M('#3a4045', { roughness: 0.9 }), steel = M('#6a7074', { metalness: 0.5, roughness: 0.45 });
  const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m; };
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
  for (const z of [-1.45, 1.45]) {
    add(g, box(3.6, 1.0, 0.85), dark, -0.6, 0.5, z);
    for (const x of [-2.4, 1.2]) add(g, new THREE.CylinderGeometry(0.5, 0.5, 0.85, 20), dark, x, 0.5, z).rotation.x = Math.PI / 2;
  }
  add(g, box(4.2, 1.3, 2.4), body, -0.6, 1.75, 0); add(g, box(4.3, 0.12, 2.5), trim, -0.6, 2.45, 0);
  add(g, box(1.4, 1.5, 1.3), body, -1.2, 3.2, -0.5); add(g, box(0.06, 1.0, 1.1), M('#9fd0de', { roughness: 0.08, metalness: 0.6 }), -0.48, 3.3, -0.5);
  add(g, box(1.6, 0.12, 1.5), trim, -1.2, 4.0, -0.5);
  add(g, new THREE.CylinderGeometry(0.12, 0.12, 1.2, 12), steel, 0.6, 3.0, 0.8);
  // cutting drum across the front, with a guard and a ring of teeth
  add(g, box(1.2, 0.9, PEEL_WIDTH + 0.4), trim, 2.3, 1.25, 0);
  const drum = new THREE.Group(); drum.position.set(2.6, 0.55, 0); g.add(drum);
  add(drum, new THREE.CylinderGeometry(0.55, 0.55, PEEL_WIDTH, 24), steel).rotation.x = Math.PI / 2;
  const tooth = new THREE.ConeGeometry(0.09, 0.28, 6);
  for (let i = 0; i < 40; i++) { const a = i * 2.4, t = add(drum, tooth, dark, Math.cos(a) * 0.62, Math.sin(a) * 0.62, (i / 39 - 0.5) * (PEEL_WIDTH - 0.3)); t.rotation.z = a - Math.PI / 2; }
  // conveyor that throws the millings back into the hopper
  const belt = add(g, box(3.4, 0.25, 0.9), dark, 0.2, 2.9, 0.6); belt.rotation.z = 0.35;
  const heap = add(g, new THREE.IcosahedronGeometry(1, 1), M('#44484b', { flatShading: true, roughness: 1 }), -2.2, 2.6, 0.4); heap.scale.set(1.0, 0.4, 0.9);
  return { group: g, drum, heap };
}

export function create(ctx: Ctx): System {
  const { S } = ctx, city = ctx.city as any;
  const parking = S.lots.find(l => l.kind === 'parking');
  const GREEN = new THREE.Color('#6f9a4a');

  // ---- saved state: fallen lamps and scrapped cars (the surface itself is saved by terrain)
  const saved = S.ext.unpave as { lamps?: number[]; cars?: number[] } | undefined;
  const lampsGone = new Set<number>(saved?.lamps ?? []), carsGone = new Set<number>(saved?.cars ?? []);
  let dirty = false;
  function save() { S.ext.unpave = { lamps: [...lampsGone], cars: [...carsGone] }; dirty = false; }

  if (city.paved) city.paved.visible = false; // the core's flat road plane: terrain draws the road now

  // props owned by the core that come down with the road (present once city.ts exposes them)
  const lamps: { obj: THREE.Object3D; x: number; z: number }[] = city.lamps ?? [], cars: { obj: THREE.Object3D; x: number; z: number }[] = city.cars ?? [];
  lamps.forEach((l, i) => { if (lampsGone.has(i)) l.obj.visible = false; });
  cars.forEach((c, i) => { if (carsGone.has(i)) c.obj.visible = false; });
  const falling: { obj: THREE.Object3D; t: number }[] = [];
  const towers: THREE.Mesh[] = (city.skyline?.children ?? []) as THREE.Mesh[];
  const wasteBase = city.wasteMat ? (city.wasteMat.color as THREE.Color).clone() : null;

  /** Lift the paving in a disc; lamps and cars standing on it come away too. Returns m2 peeled. */
  let owed = 0;
  function peelAt(x: number, z: number, r: number) {
    const area = ctx.peel(x, z, r); if (area <= 0) return 0;
    dirty = true;
    lamps.forEach((l, k) => { if (!lampsGone.has(k) && Math.hypot(l.x - x, l.z - z) < LAMP_REACH) { lampsGone.add(k); falling.push({ obj: l.obj, t: 0 }); S.salvage += 3; } });
    cars.forEach((c, k) => { if (!carsGone.has(k) && Math.hypot(c.x - x, c.z - z) < CAR_REACH) { carsGone.add(k); c.obj.visible = false; S.salvage += 10; const y = ctx.heightAt(c.x, c.z); ctx.spawnDebris(c.x, y + 0.8, c.z, 10, 2); ctx.spawnDust(c.x, y + 0.5, c.z, 10, 3); ctx.toast('Car crushed for scrap.'); } });
    owed += area * SALVAGE_PER_M2; const pay = Math.floor(owed); if (pay) { S.salvage += pay; owed -= pay; }
    ctx.emit('peel', { x, z });
    return area;
  }

  // ---- the machine
  const peeler = buildPeeler(); let spin = 0, onPaved = false, under = 'ground';
  ctx.addMachine({
    type: 'peeler', label: 'Peeler', model: peeler.group, speed: 6, tracked: true, spawn: { x: -18, z: 13.5, a: 0 },
    update(dt, m, active, action) {
      const c = Math.cos(m.a), s = Math.sin(m.a), fx = m.x + c * 2.8, fz = m.z + s * 2.8;
      if (active) {
        onPaved = false; under = ctx.surfaceAt(fx, fz);
        for (let w = -PEEL_WIDTH / 2; w <= PEEL_WIDTH / 2; w += PEEL_WIDTH / 4) if (ctx.surfaceAt(fx - s * w, fz + c * w) === 'paved') onPaved = true;
      }
      if (!action) return;
      m.v = clamp(m.v, -PEEL_SPEED, PEEL_SPEED); spin += dt * 14; peeler.drum.rotation.z = -spin;
      // three overlapping discs cover the width of the drum
      for (let w = -1; w <= 1; w++) {
        const x = fx - s * w * PEEL_WIDTH / 3, z = fz + c * w * PEEL_WIDTH / 3;
        if (peelAt(x, z, PEEL_WIDTH / 3 + 0.2) > 0) { const y = ctx.heightAt(x, z); ctx.spawnDebris(x, y + 0.3, z, 3, 1.5); ctx.spawnDust(x, y + 0.2, z, 2, 2); }
      }
    },
    tip() {
      return onPaved ? 'Hold Space and drive to peel the surface away. Bare ground loosens into soil, plants move in by themselves, and the earthmover can then dig it.'
        : under === 'pad' ? 'That is a lot, not road. Roads and the car park can be peeled; lots clear when their building is down and hauled away.'
        : 'Nothing paved under the drum. Roads and the car park can be peeled; lamps and parked cars come away with them.';
    },
  });

  // ---- per-frame upkeep
  let saveT = 0, shown = -1, parkT = 1, parkFrac = 0;
  const progress = () => clamp(1 - (ctx.stats.paved ?? 1), 0, 1);
  return {
    name: 'unpave', weight: WEIGHT, score: progress,
    parts: () => [{ label: 'Paving peeled up', share: 1, value: progress(), todo: 'Peel every street and the car park with the peeler. Check corners, junctions and the strip along each kerb.' }],
    update(dt) {
      // the car park heals like a cleared lot once it is fully stripped (sampled twice a second)
      if (parking) {
        if ((parkT += dt) > 0.5) {
          parkT = 0; let n = 0, bare = 0; const half = parking.size / 2 - 0.5;
          for (let x = -half; x <= half; x += 2) for (let z = -half; z <= half; z += 2) { n++; if (ctx.surfaceAt(parking.x + x, parking.z + z) !== 'paved') bare++; }
          parkFrac = n ? bare / n : 0;
        }
        parking.heal = parkFrac < 1 ? parkFrac * 0.3 : Math.min(1, Math.max(parking.heal, 0.3) + dt / 30);
      }
      // lamps topple, then vanish
      for (let k = falling.length - 1; k >= 0; k--) { const f = falling[k]; f.t += dt; f.obj.rotation.z = Math.min(1.5, f.t * f.t * 3); if (f.t > 1.6) { f.obj.visible = false; falling.splice(k, 1); } }
      // far skyline sinks and the waste ground greens as the whole place recovers
      const p = ctx.stats.restoration ?? 0; shown = shown < 0 ? p : shown + (p - shown) * Math.min(1, dt * 0.5);
      towers.forEach((t, k) => {
        const at = SKYLINE_FROM + (SKYLINE_TO - SKYLINE_FROM) * ((k * 0.618) % 1), keep = clamp(1 - (shown - at) / 0.06, 0, 1), h = (t.geometry as any).parameters?.height ?? 40;
        t.visible = keep > 0.002; t.scale.y = Math.max(0.002, keep); t.position.y = h * keep / 2;
      });
      if (wasteBase) (city.wasteMat.color as THREE.Color).copy(wasteBase).lerp(GREEN, clamp((shown - 0.3) / 0.6, 0, 1) * 0.85);
      ctx.stats.unpaved = progress();
      if ((saveT += dt) > 2 && dirty) { saveT = 0; save(); }
    },
  };
}
