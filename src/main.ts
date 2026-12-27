import { hostLan } from './lan';
import { setupTouch, TOUCH } from './touch';
import * as THREE from 'three';
import { T } from './tuning';
import { loadState, saveState, clearState, validState, score as cityScore, type State, type Building, type Machine } from './state';
import { Sky } from './sky';
import { City } from './city';
import { buildCrusher, buildHauler } from './machines';
import { Collapse, frameOf, FRAME_NAMES } from './collapse';
import { KINDS, bayAt } from './salvage';
import { createWrecker } from './wrecker';
import { createPlane } from './plane';
import { createBike } from './bike';
import { LAND, inWild, TWO_PLAYER, type Ctx, type MachineDef, type System } from './systems/api';
import { systems as systemFactories } from './systems';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const $ = (id: string) => document.getElementById(id)!;
const opt = (id: string) => document.getElementById(id); // HUD parts added later; pages without them still work
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, TOUCH ? 1.5 : 2));   // phones have dense screens and weak graphics chips
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(55, 1, 0.5, 2500);

const S: State = loadState();
S.load ??= []; S.stock ??= [0, 0, 0, 0]; S.sorted ??= 0; S.carried = S.load.length;
const sky = new Sky(scene, renderer), city = new City(scene, S);
const crusher = buildCrusher(), hauler = buildHauler();
scene.add(crusher.group, hauler.group);
const models = new Map<string, THREE.Object3D>([['crusher', crusher.group], ['hauler', hauler.group]]);
const defs = new Map<string, MachineDef>();
const LABELS: Record<string, string> = { crusher: 'Crusher', hauler: 'Hauler' };
const yard = S.lots.find(l => l.kind === 'yard')!;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const findMachine = (type: string) => S.machines.find(m => m.type === type)!;

// ---- input
const keys: Record<string, boolean> = {};
let resetting = false; // set by Shift+R so the page does not save the old game again on its way out
let skyPreview = Number(new URLSearchParams(location.search).get('sky') ?? NaN); // ?sky=0.8 previews a sky
let zoom = 1;
addEventListener('keydown', e => {
  keys[e.code] = true;
  if (['Space', 'Tab', 'Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  if (e.code === 'Tab') { // cycle through machines that have a model
    S.machines[S.active].v = 0;
    S.active = nextMachine(S.active, e.shiftKey ? -1 : 1, split ? active2 : -1);
    const type = S.machines[S.active].type; toast('Now driving the ' + (LABELS[type] ?? type).toLowerCase() + '.'); emit('switch', { type });
  }
  if (e.code === 'KeyP' && TWO_PLAYER) { // a second player on the same keyboard, in the right half of the screen
    if (remote) { toast('Player 2 is on another computer.'); return; }
    setPlayers(!split, false);
    toast(split ? 'Two players. Player 2: I J K L drive, Enter use, O switch machine.' : 'One player.');
  }
  if (e.code === 'KeyO' && split) switch2();
  if (e.code === 'KeyT') { todoOpen = !todoOpen; const el = opt('todo'); if (el) el.style.display = todoOpen ? 'block' : 'none'; if (todoOpen) drawTodo(); }
  if (e.code === 'Escape' && todoOpen) { todoOpen = false; const el = opt('todo'); if (el) el.style.display = 'none'; }
  if (e.code === 'KeyR' && e.shiftKey) { resetting = true; clearState(); location.reload(); }
  if (e.code === 'KeyS' && (e.metaKey || e.ctrlKey)) { // save now; with Shift, also download the world as a file
    e.preventDefault(); keys.KeyS = false;
    const ok = saveWorld();
    if (e.shiftKey) {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(S)], { type: 'application/json' }));
      a.download = 'second-spring-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast('World downloaded as a file. Drop that file on the game to open it again.');
    } else toast(ok ? 'World saved in this browser. It will be here next time you open the game.' : 'Could not save: this browser is refusing to store the world. Download it as a file with Shift + Cmd/Ctrl + S.');
  }
  if (e.code === 'BracketRight') skyPreview = clamp((isNaN(skyPreview) ? totalScore() : skyPreview) + 0.1, 0, 1);
  if (e.code === 'BracketLeft') skyPreview = clamp((isNaN(skyPreview) ? totalScore() : skyPreview) - 0.1, 0, 1);
  if (e.code === 'Backslash') skyPreview = NaN;
});
addEventListener('keyup', e => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
// Holding the left mouse button on the world is the same as holding Space.
canvas.addEventListener('pointerdown', e => { if (e.button === 0 && e.pointerType === 'mouse') { keys.Space = true; e.preventDefault(); } });   // a finger on the world looks around instead (touch.ts)
for (const ev of ['pointerup', 'pointercancel']) addEventListener(ev, e => { if ((e as PointerEvent).pointerType === 'mouse' && ((e as PointerEvent).button === 0 || ev === 'pointercancel')) keys.Space = false; });
// Look around: drag with the right (or middle) mouse button to orbit the camera; Z puts it back behind the machine.
let camYaw = 0, camPitch = 0, looking = false;
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('pointerdown', e => { if (e.button === 2 || e.button === 1) { looking = true; canvas.setPointerCapture(e.pointerId); e.preventDefault(); } });
addEventListener('pointerup', e => { if (e.button === 2 || e.button === 1) looking = false; });
addEventListener('pointercancel', () => { looking = false; });
addEventListener('pointermove', e => { if (!looking) return; camYaw += e.movementX * 0.006; camPitch = clamp(camPitch + e.movementY * 0.004, -0.6, 1.1); });
addEventListener('keydown', e => { if (e.code === 'KeyZ' && !e.repeat) { camYaw = 0; camPitch = 0; } });
// Trackpad: two-finger swipe looks around, pinch zooms. A mouse wheel (big vertical steps, no sideways motion) still zooms.
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const wheelMouse = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY));
  if (e.ctrlKey) zoom = clamp(zoom * Math.exp(e.deltaY * 0.01), 0.5, 2.2);
  else if (wheelMouse) zoom = clamp(zoom * (e.deltaY > 0 ? 1.1 : 0.9), 0.5, 2.2);
  else { camYaw += e.deltaX * 0.004; camPitch = clamp(camPitch + e.deltaY * 0.003, -0.6, 1.1); }
}, { passive: false });

// ---- debris and dust
const MAXD = 420, debris = new THREE.InstancedMesh(new THREE.BoxGeometry(0.55, 0.38, 0.45), new THREE.MeshStandardMaterial({ color: 0x8f8d88, roughness: 1 }), MAXD);
debris.castShadow = true; debris.frustumCulled = false; scene.add(debris);
interface Bit { p: THREE.Vector3; v: THREE.Vector3; r: THREE.Euler; w: THREE.Vector3; life: number; s: number }
const bits: Bit[] = [], dummy = new THREE.Object3D();
function spawnDebris(x: number, y: number, z: number, n: number, spread = 1) {
  for (let i = 0; i < n && bits.length < MAXD; i++) bits.push({
    p: new THREE.Vector3(x + (Math.random() - .5) * spread, y + Math.random() * 1.2, z + (Math.random() - .5) * spread),
    v: new THREE.Vector3((Math.random() - .5) * 7, 1 + Math.random() * 4, (Math.random() - .5) * 7),
    r: new THREE.Euler(Math.random() * 6, Math.random() * 6, 0), w: new THREE.Vector3(Math.random() * 6, Math.random() * 6, Math.random() * 6), life: 3.5 + Math.random() * 1.5, s: 0.5 + Math.random() * 1.1,
  });
}
const MAXP = 900, dustGeo = new THREE.BufferGeometry(); dustGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAXP * 3), 3));
const dustPts = new THREE.Points(dustGeo, new THREE.PointsMaterial({ color: 0xc9bfae, size: 2.4, transparent: true, opacity: 0.28, depthWrite: false })); dustPts.frustumCulled = false; scene.add(dustPts);
const dust: { p: THREE.Vector3; v: THREE.Vector3; life: number }[] = [];
function spawnDust(x: number, y: number, z: number, n: number, spread: number) {
  for (let i = 0; i < n; i++) { if (dust.length >= MAXP) dust.shift(); dust.push({ p: new THREE.Vector3(x + (Math.random() - .5) * spread, y + Math.random() * 2, z + (Math.random() - .5) * spread), v: new THREE.Vector3((Math.random() - .5) * 3, 0.6 + Math.random() * 1.6, (Math.random() - .5) * 3), life: 1.6 + Math.random() * 1.4 }); }
}

// ---- helpers
let toastT = 0;
function toast(msg: string) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; toastT = 3.5; }
function nearestPoint(b: Building, x: number, z: number) { return [clamp(x, b.x - b.w / 2, b.x + b.w / 2), clamp(z, b.z - b.d / 2, b.z + b.d / 2)]; }
/** One salvage load lands on the building's lot, nudged clear of loads already lying there. */
function addSalvage(b: Building, kind: number, x: number, z: number, quiet: boolean) {
  const lot = S.lots[b.lot], lim = lot.size / 2 - 1.4, x0 = x, z0 = z;
  x = clamp(x, lot.x - lim, lot.x + lim); z = clamp(z, lot.z - lim, lot.z + lim);
  for (let k = 1; k < 40 && S.rubble.some(r => Math.abs(r.x - x) < 2.1 && Math.abs(r.z - z) < 2.1 && Math.hypot(r.x - x, r.z - z) < 2.1); k++) {
    const a = k * 2.4, d = 1.3 + k * 0.3; x = clamp(x0 + Math.cos(a) * d, lot.x - lim, lot.x + lim); z = clamp(z0 + Math.sin(a) * d, lot.z - lim, lot.z + lim);
  }
  const r = { id: S.nextId++, x, z, lot: lot.id, kind }; S.rubble.push(r); city.addRubble(r, !quiet);
  if (!quiet) { emit('salvage', { kind, x, z }); once('salvage', 'Debris settles into salvage: grey concrete, rusty steel, pale glass, tan timber. Fetch it with the hauler (Tab).'); }
}
const said: Record<string, boolean> = (S.ext.core ??= {}).said ??= {};
function once(key: string, msg: string) { if (said[key]) return; said[key] = true; toast(msg); }
const lotAt = (x: number, z: number) => S.lots.find(l => Math.abs(x - l.x) < l.size / 2 + 0.3 && Math.abs(z - l.z) < l.size / 2 + 0.3);
/** Height machines, debris and the camera stand on: whatever the terrain says (lot pads are flat at lot.y). */
const groundY = (x: number, z: number) => ctx.heightAt(x, z);

// ---- the systems contract (see systems/api.ts)
const listeners: Record<string, ((d: any) => void)[]> = {};
function emit(event: string, data?: any) { for (const fn of listeners[event] ?? []) fn(data); }
const ctx: Ctx = {
  scene, camera, renderer, S, sky, city, keys, stats: {},
  heightAt: () => 0, waterAt: () => 0, moistureAt: () => 0.3,
  soilAt: (x, z) => { if (inWild(x, z)) return 0.5; const l = lotAt(x, z); return l && l.kind === 'building' ? l.heal : 0; },
  surfaceAt: () => 'ground', peel: () => 0,
  coverAt: () => 0, canopyAt: () => 0,
  on: (event, fn) => { (listeners[event] ??= []).push(fn); }, emit,
  addMachine(def) {
    defs.set(def.type, def); models.set(def.type, def.model); LABELS[def.type] = def.label; scene.add(def.model);
    if (!S.machines.some(m => m.type === def.type)) S.machines.push({ type: def.type, x: def.spawn.x, z: def.spawn.z, a: def.spawn.a, v: 0 });
  },
  activeMachine: () => S.machines[S.active], toast, spawnDust, spawnDebris, score: () => totalScore(),
};
const collapse = new Collapse(scene, S, {
  groundY, spawnDust, spawnDebris, addSalvage,
  floorDown: b => emit('floorDown', { building: b }),
  collapsed: (b, floors, pieces) => {
    emit('collapse', { building: b, floors, pieces });
    if (b.left === 0) toast('Building down. Once the dust settles, haul the salvage to the yard so the lot can heal.');
    else if (floors > 1) toast(floors + ' floors came down at once.');
  },
});
ctx.on('lotFreed', (d: any) => city.freeLot(d?.lot));   // terrain: this lot is open ground now, so nothing flat may stay drawn on it
const systems: System[] = [];
for (const make of systemFactories) { try { systems.push(make(ctx)); } catch (err) { console.error('System failed to start', err); } }
// the wrecking-ball crane is a core machine, registered the same way system machines are so the save order stays stable
const wrecker = createWrecker({ scene, keys, collapse, groundY, spawnDust, spawnDebris, emit, saved: (S.ext.core ??= {}).wrecker ??= {} }, { x: 2, z: 13.5, a: 0 });
ctx.addMachine(wrecker.def);
ctx.addMachine(createPlane({ x: -60, z: 72, a: 0 }));
if (TWO_PLAYER) ctx.addMachine(createPlane({ x: -60, z: 86, a: 0 }, 'plane2', 'Plane 2', 0x2f7fb8));
const bestJump = () => +S.ext.core.bestJump || 0;
ctx.addMachine(createBike({ x: 54, z: 64, a: Math.PI / 2 }, 'bike', 'Dirt bike', 0x8fd13a, bestJump));
if (TWO_PLAYER) ctx.addMachine(createBike({ x: 60, z: 64, a: Math.PI / 2 }, 'bike2', 'Dirt bike 2', 0xf07a1f, bestJump));
if (!models.has(S.machines[S.active]?.type)) S.active = 0;
// ---- two players on one keyboard: player 2's keys stand in for player 1's
const P2: Record<string, string> = { KeyW: 'KeyI', KeyS: 'KeyK', KeyA: 'KeyJ', KeyD: 'KeyL', Space: 'Enter', KeyX: 'Comma', KeyC: 'Period', KeyQ: 'KeyH', KeyE: 'Semicolon', KeyF: 'Quote' };
const SHARED = ['KeyX', 'KeyC', 'KeyQ', 'KeyE', 'KeyF'];   // keys that machines read straight from `keys`
type Held = (code: string) => boolean;
const k1: Held = c => !!keys[c], k2: Held = c => !!keys[P2[c]];
let split = TWO_PLAYER && !!S.ext.core.split, active2: number = S.ext.core.p2 ?? -1;
function nextMachine(from: number, dir: number, skip: number) {
  let i = from;
  for (let n = 0; n < S.machines.length; n++) { i = (i + dir + S.machines.length) % S.machines.length; if (i !== skip && models.has(S.machines[i].type)) return i; }
  return from;
}
if (split && (active2 < 0 || active2 === S.active || !models.has(S.machines[active2]?.type))) active2 = nextMachine(S.active, 1, -1);
document.body.classList.toggle('split', split);
// ---- LAN play: a guest on another computer is player 2; their view is streamed to them instead of taking half this screen
let remote = false;
const GUEST: Record<string, string> = { KeyW: 'KeyI', KeyS: 'KeyK', KeyA: 'KeyJ', KeyD: 'KeyL', Space: 'Enter', KeyX: 'Comma', KeyC: 'Period', KeyQ: 'KeyH', KeyE: 'Semicolon', KeyF: 'Quote', ShiftLeft: 'ShiftRight', ShiftRight: 'ShiftRight' };
function setPlayers(two: boolean, far: boolean) {
  split = two; remote = two && far; S.ext.core.split = split && !remote;
  if (split) { if (active2 < 0 || active2 === S.active || !models.has(S.machines[active2]?.type)) active2 = nextMachine(S.active, 1, -1); view2.ready = false; }
  else if (active2 >= 0) S.machines[active2].v = 0;
  S.ext.core.p2 = active2; document.body.classList.toggle('split', split && !remote); resize();
}
const switch2 = () => { S.machines[active2].v = 0; active2 = nextMachine(active2, 1, S.active); S.ext.core.p2 = active2; view2.ready = false; };
if (!TWO_PLAYER) opt('key-p')?.remove(), opt('key-p2')?.remove();
const lan = !TWO_PLAYER ? null : hostLan({
  onJoin() { setPlayers(true, true); toast('A second player joined from another computer.'); },
  onLeave() { for (const c of Object.values(GUEST)) keys[c] = false; setPlayers(false, false); toast('The second player left.'); },
  onKey(code, down) { if (code === 'Tab') { if (down && split) switch2(); } else if (GUEST[code]) keys[GUEST[code]] = down; },
  onUrls(urls) { const e = opt('lan'); if (e && urls.length) { e.innerHTML = 'Player 2 opens <b></b>'; e.firstElementChild!.textContent = urls[0].replace(/^https?:\/\//, '').replace(/\/$/, ''); e.style.display = 'block'; } },
});
/** The keys of whoever is driving this machine, or null when it is parked. */
const keysFor = (o: Machine): Held | null => o === S.machines[S.active] ? k1 : split && o === S.machines[active2] ? k2 : null;
/** Everything the restoration score is made of, as [group, points possible, parts]. Points add up to 100. */
function breakdown() {
  const standing = S.buildings.reduce((n, b) => n + b.left, 0), lots = S.lots.filter(l => l.kind === 'building'), heal = lots.reduce((n, l) => n + l.heal, 0) / lots.length;
  const groups: { name: string; weight: number; parts: { label: string; share: number; value: number; todo: string }[] }[] = [{ name: 'City block', weight: 0.5, parts: [
    { label: 'Buildings taken down', share: 0.4, value: 1 - standing / S.totalFloors, todo: `${standing} floors are still standing. Use the crusher or the wrecker.` },
    { label: 'Salvage hauled to the yard', share: 0.3, value: S.totalSalvage > 0 ? Math.min(1, S.hauled / S.totalSalvage) : 0, todo: `${Math.max(0, S.totalSalvage - S.hauled)} loads are still out there or not yet made. Collect them with the hauler and tip them at the yard.` },
    { label: 'Lots healed', share: 0.3, value: heal, todo: 'A lot heals by itself once its building is down and all its salvage is collected.' },
  ] }];
  const NAMES: Record<string, string> = { terrain: 'River and water', unpave: 'Roads', vegetation: 'Plants', wildlife: 'Wildlife', build: 'Structures' };
  for (const s of systems) if (s.weight && s.score) groups.push({ name: NAMES[s.name] ?? s.name, weight: s.weight, parts: s.parts?.() ?? [{ label: 'Progress', share: 1, value: clamp(s.score(), 0, 1), todo: '' }] });
  const W = groups.reduce((n, g) => n + g.weight, 0);
  return groups.map(g => ({ name: g.name, points: 100 * g.weight / W, parts: g.parts.map(p => ({ ...p, value: clamp(p.value, 0, 1) })) }));
}
let todoOpen = false, todoT = 0;
function drawTodo() {
  const el = opt('todo'); if (!el) return;
  const esc = (t: string) => t.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
  let html = '<h2>What is left <kbd>T</kbd></h2>', missing = 0;
  for (const g of breakdown()) {
    const got = g.parts.reduce((n, p) => n + p.share * p.value, 0) * g.points;
    html += `<h3><span>${esc(g.name)}</span><b>${got.toFixed(1)} of ${g.points.toFixed(1)}</b></h3>`;
    for (const p of g.parts) {
      const done = p.value >= 0.995; if (!done) missing += (1 - p.value) * p.share * g.points;
      html += `<div class="${done ? 'ok' : 'no'}"><i>${done ? '✓' : Math.floor(p.value * 100) + '%'}</i><span>${esc(p.label)}${done || !p.todo ? '' : '<small>' + esc(p.todo) + '</small>'}</span><em>${done ? '' : '−' + ((1 - p.value) * p.share * g.points).toFixed(1)}</em></div>`;
    }
  }
  html += `<p>${missing < 0.05 ? 'Everything is done.' : missing.toFixed(1) + ' points to go. The number on the right of each line is what finishing it adds.'}</p>`;
  if (el.innerHTML !== html) el.innerHTML = html;
}
function totalScore() {
  let sum = 0.5 * cityScore(S), w = 0.5;
  for (const s of systems) if (s.weight && s.score) { sum += s.weight * clamp(s.score(), 0, 1); w += s.weight; }
  return sum / w;
}

// ---- simulation
let crushCd = 0, jawOpen = 1, boomA = -0.25, boomL = 4.5, shake = 0, dumpCd = 0, pickCd = 0, target: Building | null = null, targetDist = 0;
let aimH = 1.5, aimBase = 0, jawHit = false, bay = -1;   // boom height above the lot, whether the jaw is on structure, bay the hauler is in
const reticle = new THREE.Mesh(new THREE.TorusGeometry(1, 0.05, 6, 28), new THREE.MeshBasicMaterial({ color: '#ffd76a', transparent: true, opacity: 0.85, depthTest: false, fog: false }));
reticle.renderOrder = 5; reticle.visible = false; scene.add(reticle);
const FAR = 220;   // how far past the edge of the land an aircraft may go
/** Aircraft: W S set the speed, A D bank into a turn, C X climb and descend. Too slow and it sinks back onto its wheels. */
function fly(m: Machine, K: Held, dt: number) {
  const gy = groundY(m.x, m.z), thr = (K('KeyW') ? 1 : 0) - (K('KeyS') ? 1 : 0), turn = (K('KeyD') ? 1 : 0) - (K('KeyA') ? 1 : 0), lift = (K('KeyC') ? 1 : 0) - (K('KeyX') ? 1 : 0);
  let y = m.y ?? gy; const air = y > gy + 0.05, fx: any = m;
  m.v = clamp(m.v + (thr * (thr > 0 ? 9 : 14) - (air ? 0.4 : thr ? 0 : 4)) * dt, 0, T.planeSpeed);
  const flying = m.v >= T.planeStall;
  m.a += turn * dt * (air ? T.planeTurn : T.planeTurn * clamp(m.v / 6, 0, 1));
  const vy = flying ? lift * T.planeClimb : air ? -9 : 0;
  y = clamp(y + vy * dt, gy, T.planeCeiling); if (!flying && !air) y = gy;
  m.x = clamp(m.x + Math.cos(m.a) * m.v * dt, LAND.x0 - FAR, LAND.x1 + FAR); m.z = clamp(m.z + Math.sin(m.a) * m.v * dt, LAND.z0 - FAR, LAND.z1 + FAR);
  for (const b of S.buildings) { // standing buildings are solid up to their roof
    if (b.left <= 0 || y > collapse.baseOf(b) + collapse.topOf(b) + 1) continue;
    const hx = b.w / 2 + 2.5, hz = b.d / 2 + 2.5, dx = m.x - b.x, dz = m.z - b.z;
    if (Math.abs(dx) < hx && Math.abs(dz) < hz) { if (hx - Math.abs(dx) < hz - Math.abs(dz)) m.x = b.x + Math.sign(dx || 1) * hx; else m.z = b.z + Math.sign(dz || 1) * hz; m.v *= 0.5; }
  }
  const g2 = groundY(m.x, m.z); if (y < g2) y = g2;
  m.y = y; m.air = y > g2 + 0.05;
  // attitude for drawing: bank with the turn, nose up or down with the climb
  const k = Math.min(1, dt * 4);
  fx._bank = (fx._bank ?? 0) + ((m.air ? turn * 0.6 : 0) - (fx._bank ?? 0)) * k; fx._pitch = (fx._pitch ?? 0) + ((m.air ? vy / 30 : 0) - (fx._pitch ?? 0)) * k;
}
/** Dirt bike: quick on the ground, and when the ground drops away under a fast bike it flies until it lands. */
function ride(m: Machine, K: Held, sprint: boolean, dt: number) {
  const def = defs.get(m.type)!, fx: any = m, gy = groundY(m.x, m.z), thr = (K('KeyW') ? 1 : 0) - (K('KeyS') ? 1 : 0), turn = (K('KeyD') ? 1 : 0) - (K('KeyA') ? 1 : 0);
  let y = m.y ?? gy, air = !!m.air, vy: number = fx._vy ?? 0;
  if (!air) {
    const top = def.speed * (sprint ? T.bikeBurst : 1) * (ctx.waterAt(m.x, m.z) > T.deepWater ? T.wadeSpeed : 1);
    m.v += (thr * top * (thr < 0 ? 0.35 : 1) - m.v) * Math.min(1, dt * (thr ? 2.2 : 1.2));
    m.a += turn * T.turn * 1.25 * dt * clamp(Math.abs(m.v) / 5, 0, 1) * (m.v < 0 ? -1 : 1);
  } else { m.a += turn * 2.6 * dt; fx._spin = (fx._spin ?? 0) + Math.abs(turn) * 2.6 * dt; }
  const c = Math.cos(air ? fx._dir : m.a), s = Math.sin(air ? fx._dir : m.a);   // in the air it keeps going the way it left the ground
  m.x = clamp(m.x + c * m.v * dt, LAND.x0 + 3, LAND.x1 - 3); m.z = clamp(m.z + s * m.v * dt, LAND.z0 + 3, LAND.z1 - 3);
  for (const b of S.buildings) {
    if (b.left <= 0 || y > collapse.baseOf(b) + collapse.topOf(b) + 1) continue;
    const hx = b.w / 2 + 1.4, hz = b.d / 2 + 1.4, dx = m.x - b.x, dz = m.z - b.z;
    if (Math.abs(dx) < hx && Math.abs(dz) < hz) { if (hx - Math.abs(dx) < hz - Math.abs(dz)) m.x = b.x + Math.sign(dx || 1) * hx; else m.z = b.z + Math.sign(dz || 1) * hz; m.v *= 0.4; }
  }
  if (!air) for (const o of S.machines) if (o !== m && models.has(o.type) && !o.air) { const dx = m.x - o.x, dz = m.z - o.z, d = Math.hypot(dx, dz) || 1, r = defs.get(o.type)?.jump ? 2 : 3.6; if (d < r) { m.x = o.x + dx / d * r; m.z = o.z + dz / d * r; } }
  const g2 = groundY(m.x, m.z);
  if (!air) {
    const vyG = (g2 - gy) / Math.max(dt, 1e-4);   // how fast the ground under the wheels is rising or falling
    if (vy - vyG > T.bikeLaunch && Math.abs(m.v) > 7) { air = true; vy = Math.min(vy, T.bikeMaxLift); y = gy + vy * dt; fx._dir = m.a; fx._jx = m.x; fx._jz = m.z; fx._jt = 0; fx._spin = 0; fx._peak = 0; }
    else { y = g2; vy = vyG; }
  }
  if (air) {
    vy -= T.bikeGravity * dt; y += vy * dt; fx._jt += dt; fx._peak = Math.max(fx._peak, y - g2);
    if (y <= g2) { // touchdown
      y = g2; air = false; vy = 0;
      const dist = Math.hypot(m.x - fx._jx, m.z - fx._jz), spins = Math.floor((fx._spin + 0.6) / (Math.PI * 2));
      if (fx._jt > 0.45 && dist > 3) {
        const best = dist > (+S.ext.core.bestJump || 0); if (best) S.ext.core.bestJump = Math.round(dist * 10) / 10;
        toast(`${best ? 'New best jump' : 'Jump'}: ${dist.toFixed(1)} m, ${fx._peak.toFixed(1)} m high, ${fx._jt.toFixed(1)} s in the air` + (spins ? `, ${spins * 360}° spin` : '') + '.');
        spawnDust(m.x, g2 + 0.2, m.z, 8, 2); emit('jump', { x: m.x, z: m.z, dist, time: fx._jt });
      }
      m.a = fx._dir + (spins ? 0 : 0) + (m.a - fx._dir) * 0;   // land pointing the way it was travelling
    }
  }
  m.y = y; m.air = air; fx._vy = vy;
  const k = Math.min(1, dt * 6); fx._pitch = (fx._pitch ?? 0) + ((air ? clamp(vy / 22, -0.6, 0.6) : 0) - (fx._pitch ?? 0)) * k; fx._bank = 0;
}
function drive(m: Machine, K: Held, sprint: boolean, dt: number) {
  const def = defs.get(m.type), c = Math.cos(m.a), s = Math.sin(m.a);
  if (def?.fly) { fly(m, K, dt); return; }
  if (def?.jump) { ride(m, K, sprint, dt); return; }
  const thr = (K('KeyW') ? 1 : 0) - (K('KeyS') ? 1 : 0), turn = (K('KeyD') ? 1 : 0) - (K('KeyA') ? 1 : 0);
  // climbing costs speed, gently; wading through deep water costs a lot
  const dir = m.v < 0 || (Math.abs(m.v) < 0.05 && (K('KeyS') && !K('KeyW'))) ? -1 : 1, grade = (groundY(m.x + c * 2 * dir, m.z + s * 2 * dir) - groundY(m.x - c * 2 * dir, m.z - s * 2 * dir)) / 4;
  const going = clamp(1 - T.slopeDrag * Math.max(0, grade), T.slopeMinSpeed, 1) * (ctx.waterAt(m.x, m.z) > T.deepWater ? T.wadeSpeed : 1);
  const top = (def ? def.speed : T.speed[m.type]) * (sprint ? T.sprint : 1) * going;
  const tracked = def ? def.tracked : m.type === 'crusher';
  m.v += (thr * top * (thr < 0 ? 0.6 : 1) - m.v) * Math.min(1, dt * 5);
  // tracks pivot on the spot; wheels need to be rolling to steer
  m.a += turn * T.turn * dt * (tracked ? 1 : clamp(Math.abs(m.v) / 4, 0, 1) * (m.v < 0 ? -1 : 1));
  m.x = clamp(m.x + c * m.v * dt, LAND.x0 + 3, LAND.x1 - 3); m.z = clamp(m.z + s * m.v * dt, LAND.z0 + 3, LAND.z1 - 3);
  for (const b of S.buildings) { // standing buildings are solid
    if (b.left <= 0) continue;
    const hx = b.w / 2 + 2.3, hz = b.d / 2 + 2.3, dx = m.x - b.x, dz = m.z - b.z;
    if (Math.abs(dx) < hx && Math.abs(dz) < hz) { if (hx - Math.abs(dx) < hz - Math.abs(dz)) m.x = b.x + Math.sign(dx || 1) * hx; else m.z = b.z + Math.sign(dz || 1) * hz; m.v *= 0.6; }
  }
  // a building that is coming down shoves machines back rather than hurting them
  for (const o of S.machines) if (models.has(o.type) && collapse.pushOut(o, dt) && o === m) m.v *= 0.8;
  for (const o of S.machines) if (o !== m && models.has(o.type) && !o.air) { const dx = m.x - o.x, dz = m.z - o.z, d = Math.hypot(dx, dz) || 1; if (d < 4.6) { m.x = o.x + dx / d * 4.6; m.z = o.z + dz / d * 4.6; } }
}
function step(dt: number) {
  const m = S.machines[S.active];
  drive(m, k1, !!(keys.ShiftLeft || (!split && keys.ShiftRight)), dt);
  if (split) drive(S.machines[active2], k2, !!keys.ShiftRight, dt);

  // crusher: find the building the boom can reach
  const cr = findMachine('crusher'), cc = Math.cos(cr.a), cs = Math.sin(cr.a);
  target = null; targetDist = 1e9;
  for (const b of S.buildings) {
    if (b.left <= 0) continue;
    const [px, pz] = nearestPoint(b, cr.x, cr.z), dx = px - cr.x, dz = pz - cr.z, d = Math.hypot(dx, dz) || 0.01;
    if (d < T.reach && (dx * cc + dz * cs) / d > 0.55 && d < targetDist) { target = b; targetDist = d; }
  }
  // the boom is raised and lowered by hand (C / X); it never points above what is left of the building
  const kc = keysFor(cr);
  if (kc) aimH += ((kc('KeyC') ? 1 : 0) - (kc('KeyX') ? 1 : 0)) * T.aimSpeed * dt;
  aimH = clamp(aimH, 0.9, target ? Math.max(1.2, collapse.topOf(target) - 0.4) : 21);
  aimBase = target ? collapse.baseOf(target) : groundY(cr.x, cr.z);   // aimH is measured from the building's own ground
  jawHit = collapse.aim(cr.x, cr.z, cc, cs, aimBase + aimH, T.reach);
  const hit = collapse.hit;
  crushCd -= dt;
  const crushing = !!kc && kc('Space') && jawHit;
  if (crushing && crushCd <= 0) {
    crushCd = T.crushInterval; jawOpen = 0; shake = Math.max(shake, 0.18);
    collapse.bite(hit.x, hit.y, hit.z, cr.x, cr.z);
    spawnDebris(hit.x, hit.y, hit.z, 6, 1.6); spawnDust(hit.x, hit.y, hit.z, 5, 2); emit('bite', { x: hit.x, y: hit.y, z: hit.z });
    once('bite', 'Each bite tears out wall panels, beams and columns. Take out enough of one floor and everything above it falls.');
  }
  jawOpen += ((crushing ? 0.5 + 0.5 * Math.sin(performance.now() / 60) : 1) - jawOpen) * Math.min(1, dt * 9);
  // aim the boom at the bite point, or hold it at the chosen height, or rest it out front
  const reachOut = jawHit ? hit.t : target ? Math.min(T.reach, targetDist + 1.2) : 0;
  const fd = reachOut ? Math.max(1.5, reachOut - 2.4) : 4.4, fh = reachOut ? aimBase + aimH - groundY(cr.x, cr.z) - 2.7 + 0.25 : -1.3;
  boomA += (Math.atan2(fh, fd) - boomA) * Math.min(1, dt * 5); boomL += (Math.hypot(fd, fh) - boomL) * Math.min(1, dt * 5);
  crusher.setBoom(boomA + (crushing ? Math.sin(performance.now() / 45) * 0.015 : 0), boomL); crusher.setJaw(jawOpen);

  // falling pieces, heaps and salvage
  collapse.update(dt);
  shake = Math.max(shake, Math.min(T.shakeMax, collapse.takeShake()));

  // hauler: scoops salvage it drives up to, and tips it out at the yard
  const h = findMachine('hauler');
  pickCd -= dt;
  if (S.load.length < T.carryMax && pickCd <= 0) {
    let best = -1, bd = T.pickupRadius;
    for (let i = 0; i < S.rubble.length; i++) { const r = S.rubble[i], d = Math.hypot(r.x - h.x, r.z - h.z); if (d < bd) { bd = d; best = i; } }
    if (best >= 0) {
      const r = S.rubble[best]; city.removeRubble(r.id); S.rubble.splice(best, 1); S.load.push(r.kind ?? 0); pickCd = T.pickupInterval;
      spawnDust(r.x, groundY(r.x, r.z) + 0.5, r.z, 8, 2); emit('pickup', { x: r.x, z: r.z, kind: r.kind });
      if (S.load.length >= T.carryMax) toast('Hauler is full. Tip it at the salvage yard: each kind has its own bay.');
    }
  }
  // in a bay, loads of that bay's kind tip themselves for a bonus; holding Space tips whatever is left at the mixed rate
  dumpCd -= dt; bay = bayAt(yard, h.x, h.z);
  if (S.load.length > 0 && dumpCd <= 0 && bay >= 0) {
    let i = S.load.lastIndexOf(bay);
    if (i < 0 && keysFor(h)?.('Space')) i = S.load.length - 1;
    if (i >= 0) {
      const kind = S.load[i], sorted = kind === bay, pay = Math.round(T.salvageValue[kind] * (sorted ? T.bayBonus : T.mixedRate));
      S.load.splice(i, 1); S.hauled++; S.salvage += pay; S.stock[kind]++; if (sorted) S.sorted++; dumpCd = T.dumpInterval;
      spawnDust(h.x - Math.cos(h.a) * 4, yard.y + 1, h.z - Math.sin(h.a) * 4, 6, 2); emit('dump', { x: h.x, z: h.z, kind, sorted, pay });
      if (sorted) once('sorted', KINDS[kind].label + ' in the ' + KINDS[kind].label.toLowerCase() + ' bay: sorted salvage pays a bonus.');
    }
  }
  S.carried = S.load.length;
  hauler.setLoad(S.load);

  // cleared lots heal on their own
  for (const lot of S.lots) {
    if (lot.kind !== 'building' || lot.heal >= 1) continue;
    const b = S.buildings.find(q => q.lot === lot.id)!;
    if (b.left === 0 && !collapse.busy(b.id) && !S.rubble.some(r => r.lot === lot.id)) lot.heal = Math.min(1, lot.heal + dt / T.healSeconds);
  }
  if (!S.done && cityScore(S) > 0.995) { S.done = true; toast('The block is green again. The open land to the south is next.'); }

  // machines added by systems, then the systems themselves
  for (const o of S.machines) {
    const d = defs.get(o.type); if (!d?.update) continue;
    const K = keysFor(o);
    if (K === k2) { // lend player 2's keys to machines that read `keys` themselves
      const was = SHARED.map(c => keys[c]); for (const c of SHARED) keys[c] = k2(c);
      d.update(dt, o, true, k2('Space'));
      SHARED.forEach((c, i) => { keys[c] = was[i]; });
    } else d.update(dt, o, !!K, !!K && K('Space'));
  }
  ctx.stats.city = cityScore(S); ctx.stats.buildingsStanding = S.buildings.filter(b => b.left > 0).length; ctx.stats.rubble = S.rubble.length;
  for (const sys of systems) sys.update(dt);
  ctx.stats.restoration = totalScore();

  // bits of falling concrete
  for (let i = bits.length - 1; i >= 0; i--) {
    const b = bits[i]; b.life -= dt; if (b.life <= 0) { bits.splice(i, 1); continue; }
    b.v.y -= 22 * dt; b.p.addScaledVector(b.v, dt);
    const gy = groundY(b.p.x, b.p.z) + 0.2;
    if (b.p.y < gy) { b.p.y = gy; b.v.y *= -0.28; b.v.x *= 0.55; b.v.z *= 0.55; b.w.multiplyScalar(0.5); }
    b.r.x += b.w.x * dt; b.r.y += b.w.y * dt;
  }
  for (let i = dust.length - 1; i >= 0; i--) { const d = dust[i]; d.life -= dt; if (d.life <= 0) { dust.splice(i, 1); continue; } d.p.addScaledVector(d.v, dt); d.v.multiplyScalar(1 - dt * 0.8); }
  if (shake > 0) shake -= dt;
}

// ---- drawing
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), focus = new THREE.Vector3(); let camReady = false;
const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3(), _mx = new THREE.Matrix4(), _q = new THREE.Quaternion();
function seat(g: THREE.Object3D, m: Machine, snap: boolean) { // sit a machine on the ground, pitched and rolled to match it
  if (m.air) { g.position.set(m.x, m.y!, m.z); g.rotation.set((m as any)._bank ?? 0, -m.a, (m as any)._pitch ?? 0, 'YZX'); return; }
  const c = Math.cos(m.a), s = Math.sin(m.a), hl = 2.4, hw = 1.5;
  const hf = groundY(m.x + c * hl, m.z + s * hl), hb = groundY(m.x - c * hl, m.z - s * hl), hr = groundY(m.x - s * hw, m.z + c * hw), hL = groundY(m.x + s * hw, m.z - c * hw);
  _f.set(c * 2 * hl, hf - hb, s * 2 * hl).normalize(); _r.set(-s * 2 * hw, hr - hL, c * 2 * hw).normalize();
  _u.crossVectors(_r, _f).normalize(); _r.crossVectors(_f, _u);
  _q.setFromRotationMatrix(_mx.makeBasis(_f, _u, _r));
  if (snap) g.quaternion.copy(_q); else g.quaternion.slerp(_q, 0.2);
  const y = (hf + hb + hr + hL) / 4; g.position.set(m.x, snap ? y : g.position.y + (y - g.position.y) * 0.35, m.z);
}
type View = { pos: THREE.Vector3; look: THREE.Vector3; ready: boolean };
const view1: View = { pos: camPos, look: camLook, ready: false }, view2: View = { pos: new THREE.Vector3(), look: new THREE.Vector3(), ready: false };
function aimCamera(v: View, m: Machine, yaw: number, pitch: number, dt: number) { // chase camera behind a machine, plus the orbit offsets
  const my = m.air ? m.y! : groundY(m.x, m.z);
  const lookUp = m.type === 'wrecker' ? 3.5 : m.type === 'crusher' && target ? clamp((Math.max(aimH, collapse.topOf(target) * 0.6) + collapse.baseOf(target) - my) * 0.45, 0, 9) : 0;   // tilt up at tall buildings
  const oa = m.a + yaw, oc = Math.cos(oa), os = Math.sin(oa);
  const baseD = (T.camDist + lookUp * 0.9) * zoom, baseH = (T.camHeight + lookUp * 0.25) * zoom, arm = Math.hypot(baseD, baseH);
  const tilt = clamp(Math.atan2(baseH, baseD) + pitch, 0.06, 1.45), dist = arm * Math.cos(tilt), px = m.x - oc * dist, pz = m.z - os * dist;
  const py = Math.max(my + arm * Math.sin(tilt), groundY(px, pz) + 1.5);
  const k = v.ready ? Math.min(1, dt * 3.5) : 1; v.ready = true;
  v.pos.x += (px - v.pos.x) * k; v.pos.y += (py - v.pos.y) * k; v.pos.z += (pz - v.pos.z) * k;
  v.look.x += (m.x + oc * 4 - v.look.x) * k; v.look.y += (my + 2.5 + lookUp - v.look.y) * k; v.look.z += (m.z + os * 4 - v.look.z) * k;
  camera.position.copy(v.pos);
  if (shake > 0) { camera.position.x += (Math.random() - .5) * shake; camera.position.y += (Math.random() - .5) * shake; }
  camera.lookAt(v.look);
}
function draw(dt: number) {
  for (const m of S.machines) { const g = models.get(m.type); if (g) seat(g, m, !camReady); }
  bits.forEach((b, i) => { dummy.position.copy(b.p); dummy.rotation.copy(b.r); dummy.scale.setScalar(b.s * Math.min(1, b.life)); dummy.updateMatrix(); debris.setMatrixAt(i, dummy.matrix); });
  debris.count = bits.length; debris.instanceMatrix.needsUpdate = true;
  const dp = dustGeo.attributes.position.array as Float32Array; dust.forEach((d, i) => { dp[i * 3] = d.p.x; dp[i * 3 + 1] = d.p.y; dp[i * 3 + 2] = d.p.z; });
  dustGeo.setDrawRange(0, dust.length); dustGeo.attributes.position.needsUpdate = true;

  const m = S.machines[S.active], def = defs.get(m.type);
  // arrow keys look around; minus and equals zoom
  camYaw += ((keys.ArrowRight ? 1 : 0) - (keys.ArrowLeft ? 1 : 0)) * 1.9 * dt;
  camPitch = clamp(camPitch + ((keys.ArrowUp ? 1 : 0) - (keys.ArrowDown ? 1 : 0)) * 1.1 * dt, -0.6, 1.1);
  zoom = clamp(zoom * Math.exp(((keys.Minus ? 1 : 0) - (keys.Equal ? 1 : 0)) * 1.2 * dt), 0.5, 2.2);
  const p = totalScore();
  city.refresh(S, false, sky.lamps);
  const W = innerWidth, H = innerHeight, side = split && !remote, vw = side ? W / 2 : W, crDriven = !!keysFor(findMachine('crusher'));
  view1.ready = camReady; camReady = true;
  if (remote && lan) { // player 2's view: drawn small in a corner, copied to the stream canvas, then painted over by player 1's view
    const d = S.machines[active2], sw = Math.min(W, lan.canvas.width, Math.floor(H * 16 / 9)), sh = Math.round(sw * 9 / 16), pr = renderer.getPixelRatio();
    camera.aspect = 16 / 9; camera.updateProjectionMatrix();
    aimCamera(view2, d, 0, 0, dt);
    reticle.visible = crDriven && jawHit;
    if (reticle.visible) { reticle.position.set(collapse.hit.x, collapse.hit.y, collapse.hit.z); reticle.quaternion.copy(camera.quaternion); reticle.scale.setScalar(T.biteRadius * (0.92 + 0.08 * jawOpen)); }
    sky.dome.position.copy(camera.position);   // the sun and its shadows stay where player 1's view left them: one shadow pass a frame, not two
    renderer.setScissorTest(false); renderer.setViewport(0, 0, sw, sh);
    renderer.shadowMap.autoUpdate = false; renderer.render(scene, camera); renderer.shadowMap.autoUpdate = true;
    lan.g.drawImage(canvas, 0, (H - sh) * pr, sw * pr, sh * pr, 0, 0, lan.canvas.width, lan.canvas.height);
    const dd = defs.get(d.type);
    lan.say({ machine: LABELS[d.type] ?? d.type, tip: dd?.tip?.(d) ?? (d.type === 'crusher' ? 'Face a building and hold Space to bite. X / C lower and raise the boom.' : d.type === 'hauler' ? 'Drive up to salvage to load it, then tip each kind in its matching yard bay. ' + S.load.length + ' aboard.' : '') });
    camera.aspect = W / H; camera.updateProjectionMatrix();
  }
  renderer.setScissorTest(side);
  (side ? [m, S.machines[active2]] : [m]).forEach((d, i) => {
    const my = groundY(d.x, d.z);
    aimCamera(i ? view2 : view1, d, i ? 0 : camYaw, i ? 0 : camPitch, dt);
    reticle.visible = crDriven && jawHit;
    if (reticle.visible) { reticle.position.set(collapse.hit.x, collapse.hit.y, collapse.hit.z); reticle.quaternion.copy(camera.quaternion); reticle.scale.setScalar(T.biteRadius * (0.92 + 0.08 * jawOpen)); }
    focus.set(d.x, my, d.z);
    sky.update(isNaN(skyPreview) ? p : skyPreview, i ? 0 : dt, focus, camera);
    renderer.setViewport(i * vw, 0, vw, H); renderer.setScissor(i * vw, 0, vw, H);
    renderer.render(scene, camera);
  });
  const p2 = opt('p2');
  if (p2) { const d = side ? S.machines[active2] : null, t = d ? 'Player 2 · ' + (LABELS[d.type] ?? d.type) + ' · I J K L drive · Enter use · O switch · , . boom · H ; level/tip · \' mix' : ''; if (p2.textContent !== t) p2.textContent = t; }

  $('pct').textContent = Math.round(p * 100) + '%'; ($('bar').firstElementChild as HTMLElement).style.width = p * 100 + '%';
  $('machine').textContent = LABELS[m.type] ?? m.type;
  $('load').textContent = S.load.length + ' / ' + T.carryMax; $('salvage').textContent = String(S.salvage);
  const pipKey = S.load.join(''), pips = opt('pips');
  if (pips && pips.dataset.k !== pipKey) { pips.dataset.k = pipKey; pips.innerHTML = S.load.map(k => '<i class="k' + k + '" title="' + KINDS[k].label + '"></i>').join(''); }
  for (let k = 0; k < 4; k++) { const e = opt('stock' + k), v = String(S.stock[k]); if (e && e.textContent !== v) e.textContent = v; opt('bay' + k)?.classList.toggle('on', m.type === 'hauler' && bay === k); }
  const standing = S.buildings.some(b => b.left > 0), aboard = S.load.length, names = 'grey concrete, rusty steel, pale glass, tan timber';
  let tip: string;
  if (def) tip = def.tip?.(m) ?? '';
  else if (m.type === 'crusher') {
    tip = jawHit && target ? 'Hold Space to bite this ' + FRAME_NAMES[frameOf(target)] + ' building. X / C lower and raise the boom. Cut columns and walls low and every floor above drops at once; nibble from the top for a tidy job.'
      : jawHit ? 'Hold Space to bite. X / C lower and raise the boom.'
      : target ? 'Nothing in the jaw here. Lower or raise the boom with X / C, or turn to find standing columns and walls.'
      : standing ? 'Drive up to a building and face it. X / C set the boom height: a floor falls once about half its columns and walls are gone.'
      : 'Every building is down. Press Tab for another machine.';
  } else if (bay >= 0 && aboard) {
    const k = KINDS[bay].label, match = S.load.includes(bay);
    tip = match ? k + ' bay: your ' + k.toLowerCase() + ' tips here for a bonus.' : k + ' bay, but no ' + k.toLowerCase() + ' aboard. Find the matching bay by its sign (block, beam, shard, planks), or hold Space to tip here at the mixed rate.';
  } else if (aboard >= T.carryMax) tip = 'Full. Drive into the yard under the yellow beam. Four bays: ' + names + '. Tip each kind in its own bay for a bonus.';
  else if (S.rubble.length) tip = 'Drive up to salvage to load it (' + names + ').' + (aboard ? ' Tip each kind in its matching yard bay for a bonus.' : '');
  else if (aboard) tip = 'Drive into the yard under the yellow beam and tip each kind in its matching bay.';
  else tip = collapse.collapsing ? 'Wait for the dust to settle.' : standing ? 'No salvage yet. Press Tab for the crusher.' : 'All clear. The lots are healing.';
  const tipEl = $('tip'); if (tipEl.textContent !== tip) tipEl.textContent = tip;
  if (toastT > 0) { toastT -= dt; if (toastT <= 0) $('toast').style.display = 'none'; }
}

function resize() { const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); camera.aspect = (split && !remote ? w / 2 : w) / h; camera.updateProjectionMatrix(); }
addEventListener('resize', resize); resize();

// handy in the browser console; `paused` freezes the simulation but keeps drawing
setupTouch({ canvas, look: (dx, dy) => { camYaw += dx * 0.006; camPitch = clamp(camPitch + dy * 0.004, -0.6, 1.1); }, zoomBy: f => { zoom = clamp(zoom * f, 0.5, 2.2); }, activeType: () => S.machines[S.active].type });
const game = { breakdown, get split() { return split; }, get remote() { return remote; }, lan, S, step, T, ctx, systems, collapse, wrecker, paused: false, get aimH() { return aimH; }, set aimH(v: number) { aimH = v; }, get jawHit() { return jawHit; }, /** Jump the camera straight to the active machine (after teleporting one from the console). */ snapCamera() { camReady = false; } };
let last = performance.now(), saveT = 0, raf = 0, fpsN = 0, fpsT = last, hostFps = 0;
/** Ask every system to write its latest state, then store the world. */
function saveWorld() { for (const sys of systems) { try { (sys as any).save?.(); } catch { /* keep going */ } } return saveState(S); }
function frame(now: number) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (!game.paused) step(dt);
  draw(dt);
  if ((saveT += dt) > 1 && !resetting) { saveT = 0; saveState(S); }
  if (todoOpen && (todoT += dt) > 0.5) { todoT = 0; drawTodo(); }
  fpsN++; if (now - fpsT > 1000) { hostFps = Math.round(fpsN * 1000 / (now - fpsT)); fpsN = 0; fpsT = now; lan?.stat({ fps: hostFps }); }
  raf = requestAnimationFrame(frame);
}
raf = requestAnimationFrame(frame);
addEventListener('beforeunload', () => { if (!resetting) saveWorld(); });
// a world file dropped on the game replaces the current world
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', async e => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0]; if (!f) return;
  try {
    const s = JSON.parse(await f.text());
    if (!validState(s)) { toast('That file is not a Second Spring world this version can open.'); return; }
    resetting = true; saveState(s); location.reload();
  } catch { toast('Could not read that file.'); }
});
(window as any).game = game;

// Any edit to the game code saves progress, then reloads the page, which restores it.
if (import.meta.hot) import.meta.hot.dispose(() => { if (!resetting) saveState(S); cancelAnimationFrame(raf); });
