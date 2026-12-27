// A small single-engine plane for seeing the land from above. Flight itself is handled in main.ts (machines with `fly`).
import * as THREE from 'three';
import type { Machine } from './state';
import type { MachineDef } from './systems/api';
import { T } from './tuning';

const M = (color: number, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.15, ...o });
function add(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m;
}
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

export function createPlane(spawn: { x: number; z: number; a: number }, type = 'plane', label = 'Plane', paint = 0xd8453a): MachineDef {
  const g = new THREE.Group(), body = M(0xf2ead8), stripe = M(paint), dark = M(0x2c3034, { roughness: 0.9 }), glass = M(0x9fd0de, { roughness: 0.08, metalness: 0.6 }), steel = M(0x8a9096, { metalness: 0.5, roughness: 0.4 });
  // fuselage: a tapered hull built from a stretched cylinder and a tail cone
  const hull = add(g, new THREE.CylinderGeometry(0.75, 0.62, 3.6, 10), body, 0.4, 1.75, 0); hull.rotation.z = -Math.PI / 2;
  const tail = add(g, new THREE.CylinderGeometry(0.62, 0.18, 3.4, 10), body, -3.1, 1.83, 0); tail.rotation.z = -Math.PI / 2;
  const nose = add(g, new THREE.CylinderGeometry(0.5, 0.75, 0.9, 10), stripe, 2.65, 1.75, 0); nose.rotation.z = -Math.PI / 2;
  add(g, new THREE.ConeGeometry(0.28, 0.5, 10), steel, 3.3, 1.75, 0).rotation.z = -Math.PI / 2;
  add(g, box(3.5, 0.12, 1.36), stripe, 0.4, 1.55, 0);                                           // cheat line down each side
  // cabin and high wing with struts
  add(g, box(1.7, 0.75, 1.25), glass, 0.75, 2.55, 0); add(g, box(1.9, 0.1, 1.35), body, 0.7, 2.97, 0);
  add(g, box(1.7, 0.16, 10.6), body, 0.7, 3.08, 0); add(g, box(0.5, 0.17, 10.7), stripe, 1.35, 3.08, 0);
  for (const s of [-1, 1]) {
    add(g, box(1.3, 0.2, 0.5), stripe, 0.7, 3.1, s * 5.3);
    const strut = add(g, box(0.1, 0.1, 3.0), steel, 0.75, 2.3, s * 1.95); strut.rotation.x = s * -0.56;
  }
  // tail
  add(g, box(1.0, 0.1, 3.4), body, -4.3, 1.95, 0); add(g, box(0.9, 1.5, 0.1), body, -4.3, 2.7, 0); add(g, box(0.5, 0.5, 0.11), stripe, -4.5, 3.25, 0);
  // undercarriage
  for (const s of [-1, 1]) {
    const leg = add(g, box(0.1, 1.2, 0.1), steel, 0.9, 0.85, s * 0.95); leg.rotation.x = s * 0.5;
    add(g, new THREE.CylinderGeometry(0.36, 0.36, 0.24, 14), dark, 0.9, 0.36, s * 1.25).rotation.x = Math.PI / 2;
  }
  add(g, new THREE.CylinderGeometry(0.16, 0.16, 0.14, 10), dark, -4.4, 1.35, 0).rotation.x = Math.PI / 2; add(g, box(0.08, 0.5, 0.08), steel, -4.4, 1.6, 0);
  // propeller
  const prop = new THREE.Group(); prop.position.set(3.2, 1.75, 0); g.add(prop);
  add(prop, box(0.06, 2.6, 0.22), dark); add(prop, box(0.06, 0.22, 2.6), dark);
  const disc = add(prop, new THREE.CylinderGeometry(1.3, 1.3, 0.02, 20), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false })); disc.rotation.z = Math.PI / 2; disc.castShadow = false;

  return {
    type, label, model: g, speed: T.planeSpeed, tracked: false, fly: true, spawn,
    update(dt: number, m: Machine) {
      prop.rotation.x += dt * (6 + Math.abs(m.v) * 2.2);
      (disc.material as THREE.MeshBasicMaterial).opacity = Math.min(0.22, Math.abs(m.v) / 60); prop.children[0].visible = prop.children[1].visible = Math.abs(m.v) < 9;
    },
    tip(m: Machine) {
      const air = !!m.air, stall = air && m.v < T.planeStall;
      if (stall) return 'Too slow to fly: hold W to speed up, or let it settle onto the ground.';
      if (air) return 'A / D bank and turn. C climbs, X descends. W and S change speed. Slow down low over open ground to land.';
      return m.v >= T.planeStall ? 'Fast enough: hold C to lift off.' : `Hold W to gather speed along open ground, then hold C to lift off at ${T.planeStall} m/s. A / D steer.`;
    },
  };
}
