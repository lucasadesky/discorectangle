// A dirt bike: fast, light, and it leaves the ground off a ramp. Riding and jumping are handled in main.ts (machines with `jump`).
import * as THREE from 'three';
import type { Machine } from './state';
import type { MachineDef } from './systems/api';
import { T } from './tuning';

const M = (color: number, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.15, ...o });
function add(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m;
}
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

export function createBike(spawn: { x: number; z: number; a: number }, type: string, label: string, paint: number, best: () => number): MachineDef {
  const g = new THREE.Group(), s = new THREE.Group(); s.scale.setScalar(1.45); g.add(s);   // drawn a little large so it reads next to the big machines
  const body = M(paint), dark = M(0x23262a, { roughness: 0.95 }), steel = M(0x9aa0a6, { metalness: 0.6, roughness: 0.35 }), suit = M(0xe9e4d8), skin = M(0x2e3238);
  const wheels: THREE.Mesh[] = [];
  for (const x of [-0.78, 0.82]) {
    const w = add(s, new THREE.TorusGeometry(0.33, 0.1, 8, 18), dark, x, 0.43, 0); wheels.push(w);
    add(s, new THREE.CylinderGeometry(0.1, 0.1, 0.12, 8), steel, x, 0.43, 0).rotation.x = Math.PI / 2;
    for (let n = 0; n < 4; n++) { const sp = add(w, box(0.6, 0.02, 0.02), steel); sp.rotation.z = n * Math.PI / 4; sp.castShadow = false; }
  }
  const fork = add(s, box(0.07, 0.85, 0.2), steel, 0.67, 0.8, 0); fork.rotation.z = 0.36;
  add(s, box(0.9, 0.09, 0.12), steel, -0.36, 0.5, 0).rotation.z = 0.1;                         // swing arm
  add(s, box(0.55, 0.3, 0.26), dark, 0.0, 0.58, 0);                                           // engine
  const tank = add(s, box(0.55, 0.26, 0.3), body, 0.18, 0.93, 0); tank.rotation.z = 0.12;
  add(s, box(0.7, 0.1, 0.24), dark, -0.35, 0.98, 0);                                          // seat
  const tail = add(s, box(0.5, 0.07, 0.22), body, -0.72, 1.02, 0); tail.rotation.z = 0.28;
  const fender = add(s, box(0.5, 0.05, 0.2), body, 0.78, 0.92, 0); fender.rotation.z = -0.15;
  add(s, box(0.06, 0.06, 0.72), steel, 0.5, 1.22, 0);                                         // bars
  add(s, box(0.16, 0.2, 0.26), body, 0.58, 1.12, 0);                                          // number plate
  const pipe = add(s, new THREE.CylinderGeometry(0.05, 0.06, 0.7, 8), steel, -0.5, 0.78, 0.16); pipe.rotation.z = Math.PI / 2 - 0.25;
  // rider, crouched over the bars
  const torso = add(s, box(0.3, 0.55, 0.36), suit, -0.12, 1.42, 0); torso.rotation.z = -0.45;
  add(s, new THREE.SphereGeometry(0.17, 10, 8), body, 0.12, 1.82, 0); add(s, box(0.1, 0.09, 0.26), skin, 0.25, 1.8, 0);   // helmet and visor
  for (const z of [-0.2, 0.2]) {
    const arm = add(s, box(0.5, 0.1, 0.1), suit, 0.25, 1.42, z); arm.rotation.z = -0.5;
    const thigh = add(s, box(0.45, 0.13, 0.13), suit, -0.1, 1.08, z * 0.9); thigh.rotation.z = 0.2;
    const shin = add(s, box(0.12, 0.5, 0.12), skin, 0.02, 0.8, z * 0.95); shin.rotation.z = 0.25;
  }
  return {
    type, label, model: g, speed: T.bikeSpeed, tracked: false, jump: true, spawn,
    update(dt: number, m: Machine) { for (const w of wheels) w.rotation.z -= m.v * dt / 0.6; },
    tip(m: Machine) {
      const b = best(), rec = b > 0 ? ` Best jump so far: ${b.toFixed(1)} m.` : '';
      if (m.air) return 'In the air! A / D spin it round.' + rec;
      return 'W rides, Shift gives a burst, A / D steer. Hit a ramp or a crest fast and it leaves the ground. Build ramps with the bulldozer.' + rec;
    },
  };
}
