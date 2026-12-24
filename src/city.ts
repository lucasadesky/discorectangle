// The city block: lot pads (each flat at its own lot.y; the terrain system draws the streets and ground), the salvage yard with its sorting bays, salvage piles
// and the plants that come back once a lot is cleared. (Buildings themselves live in collapse.ts.)
import * as THREE from 'three';
import { rng, type State, type Lot, type Rubble } from './state';
import { LAND, inLand } from './relief';
import { KINDS, PILE_MAT, pileGeometry, iconGeometry, yardBays } from './salvage';

const M = (color: number | string, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, ...o });
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
function add(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, shadow = true) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = shadow; m.receiveShadow = true; parent.add(m); return m;
}

const PAINT = M('#d8d4c4'), STEEL = M('#5b6064', { metalness: 0.5, roughness: 0.5 });
const HAZARD = M('#f0b84a');
/** Half thickness of a lot pad: its surface is this far above lot.y. */
const PAD = 0.03;

interface LotView { freed?: boolean; paint: THREE.Object3D[]; lot: Lot; slab: THREE.Mesh; mat: THREE.MeshStandardMaterial; pad?: THREE.Mesh; plants: { obj: THREE.Object3D; at: number }[]; last: number }

export class City {
  group = new THREE.Group();
  private rubble = new Map<number, THREE.Object3D>();
  private growing: { obj: THREE.Object3D; t0: number }[] = [];
  private heaps: THREE.Mesh[] = []; private heapShown = [-1, -1, -1, -1];
  private lots: LotView[] = []; private S: State;
  // handles for the unpaving system: the road surface, street lamps, parked cars, far towers and the waste ground
  paved = new THREE.Group(); lamps: { obj: THREE.Object3D; x: number; z: number }[] = []; cars: { obj: THREE.Object3D; x: number; z: number }[] = [];
  skyline = new THREE.Group(); wasteMat = M('#5d5953');
  private lampMat = M('#fff2c0', { emissive: '#ffd98a', emissiveIntensity: 2 });
  private cA = new THREE.Color(); private cB = new THREE.Color();

  constructor(scene: THREE.Scene, S: State) {
    scene.add(this.group); this.S = S;
    this.ground(S);
    for (const lot of S.lots) this.buildLot(lot, S);
    for (const r of S.rubble) this.addRubble(r, false);
    this.backdrop();
    this.refresh(S, true);
  }

  private ground(S: State) {
    const g = this.group;
    // waste ground around LAND; everything inside LAND is drawn by the terrain system. `paved` stays as an empty handle.
    const wasteMat = this.wasteMat, E = 1500; g.add(this.paved, this.skyline);
    for (const [x0, x1, z0, z1] of [[-E, E, -E, LAND.z0], [-E, E, LAND.z1, E], [-E, LAND.x0, LAND.z0, LAND.z1], [LAND.x1, E, LAND.z0, LAND.z1]]) {
      const p = add(g, new THREE.PlaneGeometry(x1 - x0, z1 - z0), wasteMat, (x0 + x1) / 2, -0.02, (z0 + z1) / 2, false); p.rotation.x = -Math.PI / 2;
    }
    // street lamps on one corner of each lot
    for (const lot of S.lots) {
      const x = lot.x - lot.size / 2 + 0.6, z = lot.z - lot.size / 2 + 0.6, p = new THREE.Group(); p.position.set(x, lot.y, z);
      add(p, new THREE.CylinderGeometry(0.1, 0.14, 6.5, 10), STEEL, 0, 3.25, 0); add(p, box(1.6, 0.1, 0.12), STEEL, -0.7, 6.45, 0);
      add(p, box(0.6, 0.12, 0.3), this.lampMat, -1.3, 6.36, 0, false); p.rotation.y = Math.PI / 4; g.add(p); this.lamps.push({ obj: p, x, z });
    }
  }

  private buildLot(lot: Lot, S: State) {
    const g = this.group, r = rng(lot.id * 31 + 5), s = lot.size;
    const mat = M(lot.kind === 'parking' ? '#3a3d3f' : '#9c9a93');
    // a thin pad lying on the ground at lot.y; `top` is its surface, which everything on the lot stands on
    const top = lot.y + PAD, slab = add(g, box(s, PAD * 2, s), mat, lot.x, lot.y, lot.z, false);
    const view: LotView = { lot, slab, mat, plants: [], last: -1, paint: [] };
    this.lots.push(view);
    if (lot.kind === 'yard') {
      mat.color.set('#77746c');
      for (const [w, d, x, z] of [[s, 0.5, 0, -s / 2 + 0.25], [s, 0.5, 0, s / 2 - 0.25], [0.5, s, -s / 2 + 0.25, 0], [0.5, s, s / 2 - 0.25, 0]]) add(g, box(w, 0.04, d), HAZARD, lot.x + x, top + 0.02, lot.z + z, false);
      // four sorting bays, one per salvage kind: coloured pad and outline, a low wall, a sign with the kind's shape, and its stockpile
      for (const bay of yardBays(lot)) {
        const k = KINDS[bay.kind], col = M(k.color), soft = M(new THREE.Color(k.color).lerp(new THREE.Color('#77746c'), 0.6).getHex()), h = bay.half - 0.75;
        add(g, box(h * 2, 0.03, h * 2), soft, bay.x, top + 0.015, bay.z, false);
        for (const [w, d, x, z] of [[h * 2, 0.3, 0, -h], [h * 2, 0.3, 0, h], [0.3, h * 2, -h, 0], [0.3, h * 2, h, 0]]) add(g, box(w, 0.05, d), col, bay.x + x, top + 0.03, bay.z + z, false);
        const wx = lot.x + bay.sx * (s / 2 - 0.55);
        add(g, box(0.4, 1.3, h * 2), col, wx, top + 0.65, bay.z);
        const sign = new THREE.Group(); sign.position.set(wx, top, bay.z); sign.rotation.y = Math.atan2(-bay.sx, -bay.sz);
        add(sign, new THREE.CylinderGeometry(0.11, 0.14, 4.4, 10), STEEL, 0, 2.2, 0);
        add(sign, box(2.9, 2.5, 0.16), col, 0, 5.3, 0); add(sign, box(2.5, 2.1, 0.2), M('#23282b'), 0, 5.3, 0);
        for (const z of [-0.2, 0.2]) add(sign, iconGeometry(bay.kind), PILE_MAT, 0, 5.3, z).scale.set(1.7, 1.7, 0.6);
        g.add(sign);
        const heap = add(g, pileGeometry(bay.kind, 1), PILE_MAT, bay.x + bay.sx * (h - 2), top, bay.z + bay.sz * 1.2); heap.visible = false; this.heaps[bay.kind] = heap;
      }
      const beam = add(g, new THREE.CylinderGeometry(0.7, 0.7, 60, 16, 1, true), new THREE.MeshBasicMaterial({ color: '#f0b84a', transparent: true, opacity: 0.22, fog: false, depthWrite: false, side: THREE.DoubleSide }), lot.x, lot.y + 30, lot.z, false);
      beam.receiveShadow = false;
      return;
    }
    if (lot.kind === 'parking') {
      for (let i = -3; i <= 3; i++) for (const z of [-5.5, 5.5]) view.paint.push(add(g, box(0.12, 0.02, 4.6), PAINT, lot.x + i * 2.6, top + 0.01, lot.z + z, false));
      const colours = ['#7c8a91', '#9a4f43', '#c9c4b5', '#3f4a52', '#b08a45'];
      for (let i = 0; i < 6; i++) {
        if (r() < 0.25) continue;
        const car = new THREE.Group(), paint = M(colours[(r() * colours.length) | 0], { roughness: 0.4, metalness: 0.3 }), row = i < 3 ? -5.5 : 5.5;
        car.position.set(lot.x + ((i % 3) - 1) * 5.2 + 1.3, top, lot.z + row); car.rotation.y = Math.PI / 2 + (r() - .5) * 0.08;
        add(car, box(4, 0.75, 1.75), paint, 0, 0.72, 0); add(car, box(2.2, 0.7, 1.6), M('#2c3a45', { roughness: 0.15, metalness: 0.5 }), -0.2, 1.4, 0); add(car, box(2.3, 0.06, 1.66), paint, -0.2, 1.77, 0);
        for (const x of [-1.25, 1.25]) for (const z of [-0.82, 0.82]) add(car, new THREE.CylinderGeometry(0.36, 0.36, 0.25, 16), M('#1c1d1f'), x, 0.36, z).rotation.x = Math.PI / 2;
        g.add(car); this.cars.push({ obj: car, x: car.position.x, z: car.position.z });
      }
      return;
    }
    // what grows back: grass first, then flowers, then young trees
    const b = S.buildings.find(q => q.lot === lot.id)!;
    view.pad = add(g, box(b.w + 1, 0.04, b.d + 1), M('#6f6d68'), b.x, top + 0.02, b.z, false);
    // plants on healed lots come from the vegetation system
  }

  /** Show one salvage load on the ground. It grows in over half a second unless `grow` is false. */
  addRubble(r: Rubble, grow = true) {
    const p = new THREE.Mesh(pileGeometry(r.kind ?? 0, r.id), PILE_MAT); p.castShadow = true; p.receiveShadow = true;
    p.position.set(r.x, (this.S.lots[r.lot]?.y ?? 0) + PAD, r.z); p.rotation.y = (r.id * 2.399) % 6.283;
    if (grow) { p.scale.setScalar(0.01); this.growing.push({ obj: p, t0: performance.now() }); }
    this.group.add(p); this.rubble.set(r.id, p);
  }
  /** The terrain has turned this lot into open, diggable ground: stop drawing its pad for good. */
  freeLot(lot: Lot | undefined) { const v = this.lots.find(q => q.lot === lot || q.lot.id === lot?.id); if (!v || v.lot.kind === 'yard') return; v.freed = true; v.slab.visible = false; if (v.pad) v.pad.visible = false; for (const q of v.paint) q.visible = false; }
  removeRubble(id: number) { const p = this.rubble.get(id); if (p) { this.group.remove(p); this.rubble.delete(id); } }

  // Far skyline that looms in the haze, and hills that only show once the air clears.
  private backdrop() {
    const r = rng(77), tower = M('#4c5157'), hill = M('#6f9a52', { flatShading: true });
    for (let i = 0; i < 46; i++) {
      const a = i / 46 * Math.PI * 2 + r() * 0.1, d = 120 + r() * 70, h = 18 + r() * 60, w = 10 + r() * 14;
      const tx = Math.cos(a) * d, tz = Math.sin(a) * d, mg = 18;   // towers stand on the flat waste ground, never on the terrain
      if (tx > LAND.x0 - mg && tx < LAND.x1 + mg && tz > LAND.z0 - mg && tz < LAND.z1 + mg) continue;
      add(this.skyline, box(w, h, 10 + r() * 14), tower, Math.cos(a) * d, h / 2, Math.sin(a) * d, false).rotation.y = r() * 3;
    }
    for (let i = 0; i < 26; i++) {
      const a = i / 26 * Math.PI * 2 + r() * 0.2, d = 330 + r() * 120; if (inLand(Math.cos(a) * d, Math.sin(a) * d)) continue; const m = add(this.group, new THREE.IcosahedronGeometry(1, 2), hill, Math.cos(a) * d, -6, Math.sin(a) * d, false);
      m.scale.set(70 + r() * 60, 30 + r() * 45, 70 + r() * 60);
    }
  }

  // Bring lot colours, plants and lamps in line with the state.
  refresh(S: State, force = false, lamps = 1) {
    this.lampMat.emissiveIntensity = 0.15 + lamps * 3;
    for (let i = this.growing.length - 1; i >= 0; i--) {
      const g = this.growing[i], k = Math.min(1, (performance.now() - g.t0) / 550); g.obj.scale.setScalar(Math.max(0.01, k * k * (3 - 2 * k)));
      if (k >= 1) this.growing.splice(i, 1);
    }
    S.stock?.forEach((n, k) => {
      if (n === this.heapShown[k] || !this.heaps[k]) return;
      this.heapShown[k] = n; const h = this.heaps[k], f = Math.min(1, n / 30); h.visible = n > 0; h.scale.set(0.8 + f * 1.1, 0.7 + f * 2.2, 0.8 + f * 1.1);
    });
    for (const v of this.lots) {
      if (v.lot.kind === 'yard' || (!force && Math.abs(v.lot.heal - v.last) < 0.004)) continue;
      const h = v.last = v.lot.heal;
      for (const q of v.paint) q.visible = h < 0.02;
      if (h < 0.35) this.cA.set(v.lot.kind === 'parking' ? '#3a3d3f' : '#9c9a93').lerp(this.cB.set('#6e4f38'), h / 0.35); else this.cA.set('#6e4f38').lerp(this.cB.set('#76a84f'), (h - 0.35) / 0.65);
      v.mat.color.copy(this.cA); v.slab.visible = !v.freed && h < (v.lot.kind === 'parking' ? 0.3 : 0.9);   // once healed, the terrain's own soil and the plants show instead
      if (v.pad) v.pad.visible = !v.freed && h < 0.12;
      for (const p of v.plants) { const k = Math.min(1, Math.max(0, (h - p.at) / 0.12)), e = k * k * (3 - 2 * k); p.obj.visible = e > 0.001; p.obj.scale.setScalar(Math.max(0.001, e)); }
    }
  }
}
