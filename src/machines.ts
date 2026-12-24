// Machine models. Local axes: +x forward, +y up, +z right.
import * as THREE from 'three';
import { PILE_MAT, iconGeometry } from './salvage';

const M = (color: number, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.15, ...o });
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const cyl = (r: number, h: number, seg = 24) => new THREE.CylinderGeometry(r, r, h, seg);
function add(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m;
}
const DARK = M(0x3a4045, { roughness: 0.9, metalness: 0 }), STEEL = M(0x555b5f, { metalness: 0.5, roughness: 0.45 });
const GLASS = M(0x9fd0de, { roughness: 0.08, metalness: 0.6 }), LAMP = M(0xfff2c0, { emissive: 0xffe9a0, emissiveIntensity: 1.5 });

function track(parent: THREE.Object3D, z: number, len: number) {
  const run = len - 1.1;
  add(parent, box(run, 1.1, 0.95), DARK, 0, 0.55, z);
  for (const x of [-run / 2, run / 2]) add(parent, cyl(0.55, 0.95), DARK, x, 0.55, z).rotation.x = Math.PI / 2;
  for (let i = -2; i <= 2; i++) add(parent, cyl(0.3, 1.02, 14), STEEL, i * run / 4.4, 0.42, z).rotation.x = Math.PI / 2;
  add(parent, box(run * 0.9, 0.12, 1.05), STEEL, 0, 1.13, z);
}

export interface Crusher { group: THREE.Group; setBoom(angle: number, len: number): void; setJaw(open: number): void }
export function buildCrusher(): Crusher {
  const g = new THREE.Group(), body = M(0xe2a52c), trim = M(0xb97f18);
  track(g, -1.55, 5.6); track(g, 1.55, 5.6);
  add(g, box(3.2, 0.5, 2.2), DARK, 0, 0.95, 0);
  add(g, cyl(1.35, 0.35, 28), STEEL, 0, 1.35, 0);
  add(g, box(3.9, 1.45, 3.0), body, -0.5, 2.25, 0);
  add(g, box(3.9, 0.12, 3.1), trim, -0.5, 3.02, 0);
  add(g, box(1.2, 1.5, 3.0), trim, -2.9, 2.2, 0);                       // counterweight
  add(g, cyl(0.75, 3.0, 20), trim, -3.5, 2.2, 0).rotation.x = Math.PI / 2;
  for (let i = 0; i < 5; i++) add(g, box(0.08, 0.8, 1.2), DARK, -1.9 + i * 0.22, 2.4, 1.51); // engine vents
  add(g, cyl(0.13, 1.3, 12), STEEL, -1.9, 3.6, 0.9); add(g, cyl(0.17, 0.25, 12), DARK, -1.9, 4.3, 0.9);
  // cab
  add(g, box(1.7, 1.9, 1.3), body, 1.0, 3.0, -0.85);
  add(g, box(0.06, 1.25, 1.1), GLASS, 1.86, 3.15, -0.85); add(g, box(1.3, 1.1, 0.06), GLASS, 1.0, 3.2, -1.51); add(g, box(1.3, 1.1, 0.06), GLASS, 1.0, 3.2, -0.19);
  add(g, box(1.9, 0.14, 1.5), trim, 1.0, 4.0, -0.85);
  add(g, box(0.12, 0.2, 0.3), LAMP, 1.9, 4.15, -1.3); add(g, box(0.12, 0.2, 0.3), LAMP, 1.9, 4.15, -0.4);
  // handrail
  for (const x of [-2.2, -0.9, 0.2]) add(g, cyl(0.04, 0.7, 8), STEEL, x, 3.4, 1.4);
  add(g, cyl(0.04, 2.5, 8), STEEL, -1.0, 3.75, 1.4).rotation.z = Math.PI / 2;
  // boom: one telescoping arm so it can reach any floor
  const pivot = new THREE.Group(); pivot.position.set(1.0, 2.7, 0.55); g.add(pivot);
  add(pivot, cyl(0.42, 0.9, 16), STEEL).rotation.x = Math.PI / 2;
  const boom = add(pivot, box(1, 0.5, 0.55), body), inner = add(pivot, box(1, 0.32, 0.36), STEEL);
  const ram = add(pivot, cyl(0.12, 1, 10), STEEL); ram.rotation.z = Math.PI / 2;
  const jaw = new THREE.Group(); pivot.add(jaw);
  add(jaw, box(0.7, 0.7, 0.8), DARK);
  const top = new THREE.Group(), bot = new THREE.Group(); jaw.add(top, bot); top.position.set(0.3, 0.2, 0); bot.position.set(0.3, -0.2, 0);
  add(top, box(1.7, 0.32, 0.7), STEEL, 0.85, 0.1, 0); add(bot, box(1.7, 0.32, 0.7), STEEL, 0.85, -0.1, 0);
  const tooth = new THREE.ConeGeometry(0.12, 0.35, 6);
  for (let i = 0; i < 4; i++) { add(top, tooth, DARK, 0.5 + i * 0.35, -0.2, 0).rotation.x = Math.PI; add(bot, tooth, DARK, 0.65 + i * 0.3, 0.2, 0); }
  return {
    group: g,
    setBoom(angle, len) {
      pivot.rotation.z = angle;
      const outer = Math.min(len, 5.5); boom.scale.x = outer; boom.position.x = outer / 2;
      inner.scale.x = len; inner.position.x = len / 2; ram.scale.y = outer * 0.7; ram.position.set(outer * 0.4, -0.38, 0);
      jaw.position.x = len; jaw.rotation.z = -angle - 0.35;
    },
    setJaw(open) { top.rotation.z = 0.15 + open * 0.55; bot.rotation.z = -0.15 - open * 0.55; },
  };
}

export interface Hauler { group: THREE.Group; /** Show the salvage aboard: one shape per load, by kind (0 concrete, 1 steel, 2 glass, 3 timber). */ setLoad(kinds: number[]): void }
export function buildHauler(): Hauler {
  const g = new THREE.Group(), body = M(0x3a8fa6), trim = M(0x2a6c80);
  for (const x of [-2.6, -1.1, 2.3]) for (const z of [-1.2, 1.2]) {
    add(g, cyl(0.85, 0.65, 26), DARK, x, 0.85, z).rotation.x = Math.PI / 2;
    add(g, cyl(0.42, 0.68, 14), STEEL, x, 0.85, z).rotation.x = Math.PI / 2;
  }
  add(g, box(6.8, 0.45, 1.6), DARK, -0.2, 1.25, 0);
  add(g, box(1.9, 2.0, 2.5), body, 2.5, 2.5, 0); add(g, box(1.0, 0.9, 2.5), body, 3.4, 1.95, 0);     // cab and nose
  add(g, box(0.06, 1.0, 2.1), GLASS, 3.46, 2.95, 0); add(g, box(1.2, 0.9, 0.06), GLASS, 2.5, 2.95, -1.26); add(g, box(1.2, 0.9, 0.06), GLASS, 2.5, 2.95, 1.26);
  add(g, box(2.1, 0.14, 2.7), trim, 2.5, 3.55, 0);
  for (let i = 0; i < 4; i++) add(g, box(0.06, 0.12, 1.8), DARK, 3.92, 1.7 + i * 0.18, 0);
  add(g, box(0.1, 0.25, 0.4), LAMP, 3.92, 2.25, -0.95); add(g, box(0.1, 0.25, 0.4), LAMP, 3.92, 2.25, 0.95);
  add(g, box(0.5, 0.4, 2.7), DARK, 3.7, 1.15, 0);
  add(g, cyl(0.11, 1.6, 12), STEEL, 1.35, 3.4, -1.1);
  // tipping bed
  const bed = new THREE.Group(); bed.position.set(-1.6, 1.6, 0); g.add(bed);
  add(bed, box(4.9, 0.25, 2.9), trim, 0, 0, 0);
  add(bed, box(4.9, 1.3, 0.2), body, 0, 0.75, -1.4); add(bed, box(4.9, 1.3, 0.2), body, 0, 0.75, 1.4);
  add(bed, box(0.2, 1.7, 2.9), body, 2.4, 0.95, 0); add(bed, box(1.0, 0.18, 2.9), body, 2.9, 1.75, 0);
  for (const x of [-1.6, 0, 1.6]) for (const z of [-1.52, 1.52]) add(bed, box(0.18, 1.3, 0.08), trim, x, 0.75, z);
  // the load: one kind-shaped, kind-coloured lump per salvage load, eight to a layer
  const lumps: THREE.Mesh[] = []; let shown = '';
  for (let i = 0; i < 24; i++) {
    const n = i % 8, m = add(bed, iconGeometry(0), PILE_MAT, -1.75 + (n % 4) * 1.12 + ((i * 7) % 5 - 2) * 0.04, 0.55 + ((i / 8) | 0) * 0.62, -0.66 + ((n / 4) | 0) * 1.32);
    m.rotation.y = ((i * 37) % 11 - 5) * 0.09; m.scale.setScalar(1.05); m.visible = false; lumps.push(m);
  }
  return {
    group: g,
    setLoad(kinds) {
      const key = kinds.join(''); if (key === shown) return; shown = key;
      lumps.forEach((m, i) => { m.visible = i < kinds.length; if (m.visible) m.geometry = iconGeometry(kinds[i]); });
    },
  };
}
