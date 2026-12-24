// The Wrecker: a tracked crane with a lattice jib and a steel ball on a cable. The ball is a real
// pendulum (a point mass on a rope hanging from the jib tip), dragged about by the crane's own
// movement and thrown by the player. Where it meets a building it damages pieces through the
// collapse model in proportion to how fast it is travelling.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { T } from './tuning';
import type { Machine } from './state';
import type { Collapse } from './collapse';
import type { MachineDef } from './systems/api';

export interface WreckerEnv {
  scene: THREE.Scene; keys: Record<string, boolean>; collapse: Collapse;
  groundY(x: number, z: number): number;
  spawnDust(x: number, y: number, z: number, n: number, spread: number): void;
  spawnDebris(x: number, y: number, z: number, n: number, spread?: number): void;
  emit(event: string, data?: any): void;
  /** Where the cable length is remembered between sessions. */
  saved: { cable?: number };
}
export interface Wrecker { def: MachineDef; /** Live numbers for tests and the console. */ ball: { x: number; y: number; z: number; vx: number; vy: number; vz: number; cable: number; reach: number; hits: number; broken: number; charge: number } }

const M = (color: number, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.15, ...o });
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const cyl = (r: number, h: number, seg = 20) => new THREE.CylinderGeometry(r, r, h, seg);
function add(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m;
}
const DARK = M(0x34383d, { roughness: 0.9, metalness: 0 }), STEEL = M(0x555b5f, { metalness: 0.5, roughness: 0.45 });
const GLASS = M(0x9fd0de, { roughness: 0.08, metalness: 0.6 }), LAMP = M(0xfff2c0, { emissive: 0xffe9a0, emissiveIntensity: 1.5 });

// Jib geometry in the machine's own frame (+x forward, +y up): foot pivot and tip.
const FOOT = { x: 1.3, y: 2.7 }, TIP = { x: 7.2, y: 13.2 };

function track(parent: THREE.Object3D, z: number, len: number) {
  const run = len - 1.2;
  add(parent, box(run, 1.15, 1.0), DARK, 0, 0.58, z);
  for (const x of [-run / 2, run / 2]) add(parent, cyl(0.58, 1.0), DARK, x, 0.58, z).rotation.x = Math.PI / 2;
  for (let i = -3; i <= 3; i++) add(parent, cyl(0.28, 1.06, 12), STEEL, i * run / 6.4, 0.4, z).rotation.x = Math.PI / 2;
  add(parent, box(run * 0.92, 0.12, 1.1), STEEL, 0, 1.19, z);
}
/** A square lattice girder along +x from 0 to len: four chords and zig-zag bracing on all four faces, as one mesh. */
function lattice(len: number, side: number, mat: THREE.Material) {
  const parts: THREE.BufferGeometry[] = [], h = side / 2, bays = Math.round(len / 1.05), step = len / bays, diag = Math.hypot(step, side);
  const put = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => { g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1))); parts.push(g); };
  for (const y of [-h, h]) for (const z of [-h, h]) put(box(len, 0.1, 0.1), len / 2, y, z);
  for (let i = 0; i < bays; i++) {
    const x = (i + 0.5) * step, s = i % 2 ? 1 : -1, a = Math.atan2(side, step) * s;
    for (const z of [-h, h]) put(box(diag, 0.06, 0.06), x, 0, z, 0, 0, a);          // side faces
    for (const y of [-h, h]) put(box(diag, 0.06, 0.06), x, y, 0, 0, a, 0);          // top and bottom faces
  }
  for (let i = 0; i <= bays; i += 2) for (const y of [-h, h]) put(box(0.07, 0.07, side), i * step, y, 0);
  const m = new THREE.Mesh(mergeGeometries(parts, false)!, mat); m.castShadow = true; m.receiveShadow = true; return m;
}

function buildModel() {
  const g = new THREE.Group(), body = M(0x6d72d6), trim = M(0xd8d2bd), deep = M(0x4a4ea8);
  track(g, -1.7, 6.4); track(g, 1.7, 6.4);
  add(g, box(3.6, 0.5, 2.5), DARK, 0, 1.0, 0);
  add(g, cyl(1.5, 0.35, 28), STEEL, 0, 1.42, 0);
  // house, counterweight and engine deck
  add(g, box(4.6, 1.7, 3.3), body, -0.9, 2.45, 0); add(g, box(4.7, 0.12, 3.4), trim, -0.9, 3.36, 0);
  add(g, box(1.3, 1.9, 3.5), deep, -3.7, 2.35, 0); add(g, box(0.5, 1.5, 3.3), DARK, -4.5, 2.3, 0);
  for (let i = 0; i < 6; i++) add(g, box(0.08, 0.9, 1.4), DARK, -2.6 + i * 0.22, 2.6, 1.66);
  add(g, cyl(0.14, 1.5, 12), STEEL, -2.6, 4.1, -1.1); add(g, cyl(0.19, 0.28, 12), DARK, -2.6, 4.9, -1.1);
  add(g, cyl(0.55, 1.6, 18), STEEL, -1.5, 3.75, 0.2).rotation.x = Math.PI / 2;        // winch drum
  for (const z of [-0.62, 1.02]) add(g, cyl(0.75, 0.08, 18), deep, -1.5, 3.75, z).rotation.x = Math.PI / 2;
  // cab, front left
  add(g, box(1.8, 2.0, 1.35), body, 1.0, 3.15, -1.0); add(g, box(2.0, 0.14, 1.55), trim, 1.0, 4.2, -1.0);
  add(g, box(0.06, 1.3, 1.15), GLASS, 1.91, 3.3, -1.0); add(g, box(1.35, 1.15, 0.06), GLASS, 1.0, 3.35, -1.68); add(g, box(1.35, 1.15, 0.06), GLASS, 1.0, 3.35, -0.32);
  add(g, box(0.12, 0.2, 0.3), LAMP, 1.95, 4.35, -1.45); add(g, box(0.12, 0.2, 0.3), LAMP, 1.95, 4.35, -0.55);
  for (const x of [-2.9, -1.6, -0.4]) add(g, cyl(0.04, 0.7, 8), STEEL, x, 3.75, 1.55);
  add(g, cyl(0.04, 2.6, 8), STEEL, -1.65, 4.1, 1.55).rotation.z = Math.PI / 2;
  // lattice jib from the foot pivot up to the tip, with a sheave head
  const jx = TIP.x - FOOT.x, jy = TIP.y - FOOT.y, jl = Math.hypot(jx, jy), ja = Math.atan2(jy, jx);
  const jib = new THREE.Group(); jib.position.set(FOOT.x, FOOT.y, 0.35); jib.rotation.z = ja; g.add(jib);
  add(jib, cyl(0.3, 1.3, 14), STEEL).rotation.x = Math.PI / 2;
  jib.add(lattice(jl - 0.5, 0.8, trim));
  add(jib, box(0.9, 0.95, 0.95), body, jl - 0.3, 0, 0); add(jib, cyl(0.42, 0.3, 16), STEEL, jl, 0, 0).rotation.x = Math.PI / 2;
  // A-frame mast behind the cab and the two back-stays that hold the jib up
  const mast = { x: -2.4, y: 6.6 };
  for (const z of [-0.5, 1.2]) { const leg = add(g, box(0.16, 3.5, 0.16), STEEL, mast.x + 0.5, 5.0, z); leg.rotation.z = 0.3; }
  add(g, box(0.2, 0.2, 2.0), STEEL, mast.x, mast.y, 0.35);
  const sx = TIP.x - 0.3 - mast.x, sy = TIP.y - 0.2 - mast.y, sl = Math.hypot(sx, sy);
  for (const z of [0.0, 0.7]) { const stay = add(g, cyl(0.03, sl, 6), DARK, mast.x + sx / 2, mast.y + sy / 2, z); stay.rotation.z = Math.atan2(sy, sx) - Math.PI / 2; }
  const tie = add(g, cyl(0.03, Math.hypot(mast.x + 4.2, mast.y - 3.3), 6), DARK, (mast.x - 4.2) / 2, (mast.y + 3.3) / 2, 0.35); tie.rotation.z = Math.atan2(mast.y - 3.3, mast.x + 4.2) - Math.PI / 2;
  return g;
}

const UP = new THREE.Vector3(0, 1, 0), _d = new THREE.Vector3();

export function createWrecker(env: WreckerEnv, spawn: { x: number; z: number; a: number }): Wrecker {
  const model = buildModel(), R = () => T.ballRadius;
  // the ball, its cable and the ring on the ground under it live in the world, not in the machine
  const ballG = new THREE.Group(), ballMat = M(0x2d3034, { metalness: 0.7, roughness: 0.42 });
  add(ballG, new THREE.SphereGeometry(1, 24, 16), ballMat); add(ballG, cyl(0.22, 0.5, 10), STEEL, 0, 1.1, 0); add(ballG, new THREE.TorusGeometry(0.62, 0.07, 6, 20), STEEL).rotation.x = Math.PI / 2;
  const cable = new THREE.Mesh(cyl(0.045, 1, 6), DARK); cable.castShadow = true;
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x1c1d1f, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.72, 1, 28), ringMat); ring.rotation.x = -Math.PI / 2; ring.renderOrder = 3;
  env.scene.add(ballG, cable, ring);

  const b = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, cable: env.saved.cable ?? (T.cableMin + T.cableMax) / 2, reach: 0, hits: 0, broken: 0, charge: 0 };
  let ready = false, held = false, slowT = 0, hitT = 0, ax = 0, ay = 0, az = 0, pax = 0, paz = 0;

  /** Jib tip in the world, from the machine's position, heading and the pitch of the ground under it. */
  function anchor(m: Machine) {
    const c = Math.cos(m.a), s = Math.sin(m.a), hl = 2.4, hf = env.groundY(m.x + c * hl, m.z + s * hl), hb = env.groundY(m.x - c * hl, m.z - s * hl);
    const p = Math.atan2(hf - hb, 2 * hl), cp = Math.cos(p), sp = Math.sin(p), fx = TIP.x * cp - TIP.y * sp, fy = TIP.x * sp + TIP.y * cp;
    ax = m.x + c * fx; ay = (hf + hb) / 2 + fy; az = m.z + s * fx; b.reach = fx;
  }

  function update(dt: number, m: Machine, active: boolean, action: boolean) {
    anchor(m);
    // first frame, or the crane was moved bodily (a restored save): hang the ball at rest under the tip
    if (!ready || Math.hypot(ax - pax, az - paz) > 4) { ready = true; b.x = ax; b.y = Math.max(ay - b.cable, env.groundY(ax, az) + R()); b.z = az; b.vx = b.vy = b.vz = 0; }
    pax = ax; paz = az;
    const c = Math.cos(m.a), s = Math.sin(m.a), keys = env.keys, r = R();
    if (active) {   // X / C pay the cable out and wind it in
      b.cable = Math.min(T.cableMax, Math.max(T.cableMin, b.cable + ((keys.KeyX ? 1 : 0) - (keys.KeyC ? 1 : 0)) * T.cableSpeed * dt)); env.saved.cable = Math.round(b.cable * 10) / 10;
    }
    // hold the action to haul the ball back towards the crane; letting go throws it forward along the jib
    const winding = active && action;
    if (winding) b.charge = Math.min(1, b.charge + dt / T.ballWindTime);
    else if (held) { const k = T.ballKick * b.charge; b.vx += c * k; b.vz += s * k; b.vy += k * 0.08; b.charge = 0; }
    held = winding;
    const L = b.cable, clear = T.ballClear + r, back = Math.min(Math.sin(T.ballDrawAngle * b.charge) * L, Math.max(0, b.reach - clear - 0.4));
    const tx = ax - c * back, tz = az - s * back, ty = ay - Math.sqrt(Math.max(0.01, L * L - back * back));
    const n = Math.max(2, Math.ceil(dt / 0.006)), h = dt / n, g = T.gravity;
    for (let i = 0; i < n; i++) {
      b.vy -= g * h;
      if (winding) { b.vx += ((tx - b.x) * 26 - b.vx * 7) * h; b.vy += ((ty - b.y) * 26 - b.vy * 7 + g) * h; b.vz += ((tz - b.z) * 26 - b.vz * 7) * h; }
      const ox = b.x, oy = b.y, oz = b.z;
      b.x += b.vx * h; b.y += b.vy * h; b.z += b.vz * h;
      // keep clear of the crane's own house and tracks
      const mx = b.x - m.x, mz = b.z - m.z, md = Math.hypot(mx, mz);
      if (md < clear && b.y < env.groundY(m.x, m.z) + 5 + r) { const k = clear / (md || 1); b.x = m.x + (md ? mx : c) * k; b.z = m.z + (md ? mz : s) * k; }
      // the ground
      const gy = env.groundY(b.x, b.z) + r; let grounded = false;
      if (b.y < gy) { b.y = gy; grounded = true; }
      // the cable: a rope, so it only ever pulls
      let dx = b.x - ax, dy = b.y - ay, dz = b.z - az; const len = Math.hypot(dx, dy, dz);
      if (len > L) { const k = L / len; b.x = ax + dx * k; b.y = ay + dy * k; b.z = az + dz * k; }
      const damp = Math.max(0, 1 - (T.ballDamping + (grounded ? 3 : 0)) * h);
      b.vx = (b.x - ox) / h * damp; b.vy = (b.y - oy) / h * damp; b.vz = (b.z - oz) / h * damp;
      const sp = Math.hypot(b.vx, b.vy, b.vz); if (sp > T.ballMaxSpeed) { const k = T.ballMaxSpeed / sp; b.vx *= k; b.vy *= k; b.vz *= k; }
    }
    // meeting a building
    const speed = Math.hypot(b.vx, b.vy, b.vz), hit = env.collapse.strike(b.x, b.y, b.z, r, b.vx, b.vy, b.vz);
    hitT -= dt; slowT -= dt;
    if (hit.damaged > 0) {
      b.hits++; b.broken += hit.broken;
      const keep = Math.max(0.3, 1 - T.ballLoss * hit.damaged); b.vx *= keep; b.vy *= keep; b.vz *= keep;
      if (hitT <= 0) { hitT = 0.12; env.emit('bite', { x: b.x, y: b.y, z: b.z }); }
      env.spawnDebris(b.x, b.y, b.z, Math.min(16, 4 + hit.damaged * 3), 2.2); env.spawnDust(b.x, b.y, b.z, Math.min(14, 4 + hit.damaged * 2), 3);
    } else if (hit.touched > 0 && speed > 0.4 && speed < T.ballMinSpeed) slowT = 1.6;
    if (hit.depth > 0) {   // still something solid in the way: step out of it and bounce off
      b.x += hit.nx * hit.depth; b.y += hit.ny * hit.depth; b.z += hit.nz * hit.depth;
      const vn = b.vx * hit.nx + b.vy * hit.ny + b.vz * hit.nz;
      if (vn < 0) { const k = (1 + T.ballBounce) * vn; b.vx -= hit.nx * k; b.vy -= hit.ny * k; b.vz -= hit.nz * k; }
      const dx = b.x - ax, dy = b.y - ay, dz = b.z - az, len = Math.hypot(dx, dy, dz); if (len > L) { const k = L / len; b.x = ax + dx * k; b.y = ay + dy * k; b.z = az + dz * k; }
    }
    if (!isFinite(b.x + b.y + b.z + b.vx + b.vy + b.vz)) { b.x = ax; b.y = ay - L; b.z = az; b.vx = b.vy = b.vz = 0; }
    // show it
    ballG.position.set(b.x, b.y, b.z); ballG.scale.setScalar(r);
    _d.set(ax - b.x, ay - b.y, az - b.z); const cl = _d.length() || 1;
    cable.position.set((ax + b.x) / 2, (ay + b.y) / 2, (az + b.z) / 2); cable.scale.set(1, cl, 1); cable.quaternion.setFromUnitVectors(UP, _d.divideScalar(cl));
    const gy = env.groundY(b.x, b.z), hgt = Math.max(0, b.y - r - gy);
    ring.position.set(b.x, gy + 0.07, b.z); ring.scale.setScalar(r * (1 + Math.min(1.2, hgt * 0.08)));
    ringMat.color.setHex(speed >= T.ballMinSpeed ? 0xffc64a : 0x1c1d1f); ringMat.opacity = speed >= T.ballMinSpeed ? 0.8 : 0.45;
  }

  const def: MachineDef = {
    type: 'wrecker', label: 'Wrecker', model, speed: T.speed.wrecker ?? 5, tracked: true, spawn, update,
    tip() {
      const sp = Math.hypot(b.vx, b.vy, b.vz), need = T.ballMinSpeed;
      if (held) return b.charge >= 1 ? 'Wound right back. Let go of Space to throw the ball along the jib.' : 'Winding the ball back… let go of Space to throw it along the jib.';
      if (slowT > 0) return 'Too slow to break anything: the ball needs ' + need + ' m/s and is doing ' + sp.toFixed(1) + '. Hold Space to wind it back, then let go.';
      if (sp >= need) return 'Ball swinging at ' + sp.toFixed(0) + ' m/s: the ring under it glows when it is fast enough to smash walls and cut columns.';
      return 'Park with the wall just past the hanging ball. Hold Space to wind the ball back, let go to swing it. X / C lower and raise it. Driving and turning swing it too.';
    },
  };
  return { def, ball: b };
}
