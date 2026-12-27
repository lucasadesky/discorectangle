// Phone and tablet controls (prototype). A stick on the left drives, buttons on the right work the machine, dragging
// anywhere else looks around and a two-finger pinch zooms. Every button simply presses the same key a keyboard would,
// so the rest of the game does not know the difference.
type Hooks = { canvas: HTMLCanvasElement; look(dx: number, dy: number): void; zoomBy(f: number): void; activeType(): string };

/** True on phones and tablets, or with ?touch in the address for trying the layout on a computer. */
export const TOUCH = matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).has('touch');

// Extra buttons for the machine being driven: [label, key, hold?]
const EXTRA: Record<string, [string, string][]> = {
  crusher: [['Boom up', 'KeyC'], ['Boom down', 'KeyX']],
  wrecker: [['Ball up', 'KeyC'], ['Ball down', 'KeyX']],
  plane: [['Climb', 'KeyC'], ['Descend', 'KeyX']], plane2: [['Climb', 'KeyC'], ['Descend', 'KeyX']],
  dozer: [['Blade up', 'KeyC'], ['Blade down', 'KeyX']], dozer2: [['Blade up', 'KeyC'], ['Blade down', 'KeyX']],
  earthmover: [['Tip out', 'KeyE'], ['Level', 'KeyQ']], earthmover2: [['Tip out', 'KeyE'], ['Level', 'KeyQ']],
  seeder: [['Seed mix', 'KeyF']],
  builder: [['Build menu', 'KeyB']],
};
const USE: Record<string, string> = { crusher: 'Bite', hauler: 'Tip', earthmover: 'Dig', earthmover2: 'Dig', breaker: 'Hammer', peeler: 'Peel', seeder: 'Sow', builder: 'Place', wrecker: 'Swing', dozer: 'Push', dozer2: 'Push', borer: 'Drill', borer2: 'Drill', plane: '', plane2: '', bike: '', bike2: '' };

const press = (code: string, down: boolean) => dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true }));

export function setupTouch(h: Hooks) {
  if (!TOUCH) return;
  document.body.classList.add('touch');
  document.querySelector('meta[name=viewport]')?.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover');
  const css = document.createElement('style');
  css.textContent = `
html,body.touch{touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;overscroll-behavior:none;-webkit-text-size-adjust:100%}
body.touch *{touch-action:pan-y}            /* panels may scroll; nothing may double-tap or pinch the page bigger */
body.touch canvas,body.touch .tc,body.touch .tc *{touch-action:none}
body.touch #keys,body.touch #lan{display:none!important}
body.touch #top{transform:scale(.62);transform-origin:top left;left:max(8px,env(safe-area-inset-left));top:8px}
body.touch #wl-chip{transform:scale(.8);transform-origin:top right}
body.touch #audio-chip{display:none}
body.touch #tip{bottom:auto;top:8px;left:50%;max-width:min(46vw,460px);font-size:12px;padding:6px 10px;line-height:1.25}
body.touch #toast{top:auto;bottom:38%;font-size:13px}
body.touch #todo{font-size:12px}
.tc{position:fixed;z-index:6;touch-action:none}
.tc-stick{left:max(18px,env(safe-area-inset-left));bottom:18px;width:132px;height:132px;border-radius:50%;background:rgba(20,18,14,.38);border:2px solid rgba(255,255,255,.28)}
.tc-knob{position:absolute;left:50%;top:50%;width:58px;height:58px;margin:-29px 0 0 -29px;border-radius:50%;background:rgba(244,236,216,.82);box-shadow:0 2px 8px rgba(0,0,0,.35)}
.tc-right{right:max(18px,env(safe-area-inset-right));bottom:18px;display:flex;align-items:flex-end;gap:10px}
.tc-col{display:flex;flex-direction:column;gap:8px;align-items:stretch}
.tc-btn{font:600 13px/1.1 inherit;color:#f4ecd8;background:rgba(20,18,14,.55);border:2px solid rgba(255,255,255,.3);border-radius:12px;padding:0 12px;min-width:76px;height:46px;display:flex;align-items:center;justify-content:center;text-align:center;touch-action:none}
.tc-btn.on{background:rgba(232,184,74,.9);color:#17130d;border-color:#e8b84a}
.tc-use{width:96px;height:96px;border-radius:50%;font-size:17px;font-weight:800;background:rgba(232,184,74,.82);color:#17130d;border-color:rgba(255,255,255,.55)}
.tc-use.on{background:#fff}
.tc-top{right:max(12px,env(safe-area-inset-right));top:46px;display:flex;gap:8px}
.tc-top .tc-btn{height:38px;min-width:0;font-size:12px}
.tc-turn{position:fixed;inset:0;z-index:20;background:#17130d;color:#f4ecd8;display:none;align-items:center;justify-content:center;text-align:center;font:600 18px/1.4 inherit;padding:32px}
@media (orientation:portrait){body.touch .tc-turn{display:flex}}`;
  document.head.append(css);
  const el = (cls: string, text = '') => { const d = document.createElement('div'); d.className = cls; d.textContent = text; return d; };

  // ---- drive stick
  const stick = el('tc tc-stick'), knob = el('tc-knob'); stick.append(knob); document.body.append(stick);
  const held: Record<string, boolean> = {};
  const set = (code: string, on: boolean) => { if (!!held[code] !== on) { held[code] = on; press(code, on); } };
  let stickId = -1;
  function moveStick(e: PointerEvent) {
    const r = stick.getBoundingClientRect(), R = r.width / 2; let dx = (e.clientX - r.left - R) / R, dy = (e.clientY - r.top - R) / R; const d = Math.hypot(dx, dy);
    if (d > 1) { dx /= d; dy /= d; }
    knob.style.transform = `translate(${dx * R * 0.6}px,${dy * R * 0.6}px)`;
    set('KeyW', dy < -0.3); set('KeyS', dy > 0.45); set('KeyD', dx > 0.32); set('KeyA', dx < -0.32);
  }
  function endStick() { stickId = -1; knob.style.transform = ''; for (const c of ['KeyW', 'KeyS', 'KeyA', 'KeyD']) set(c, false); }
  stick.addEventListener('pointerdown', e => { stickId = e.pointerId; stick.setPointerCapture(e.pointerId); moveStick(e); e.preventDefault(); });
  stick.addEventListener('pointermove', e => { if (e.pointerId === stickId) moveStick(e); });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) stick.addEventListener(ev, e => { if ((e as PointerEvent).pointerId === stickId) endStick(); });

  // ---- buttons: hold buttons keep the key down while a finger is on them; tap buttons press once
  function button(label: string, code: string, hold: boolean, cls = '') {
    const b = el('tc-btn ' + cls, label);
    b.addEventListener('pointerdown', e => { e.preventDefault(); b.setPointerCapture(e.pointerId); b.classList.add('on'); if (hold) set(code, true); else { press(code, true); press(code, false); } });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, () => { b.classList.remove('on'); if (hold) set(code, false); });
    return b;
  }
  const right = el('tc tc-right'), col = el('tc-col'), use = button('Use', 'Space', true, 'tc-use'), fast = button('Fast', 'ShiftLeft', true);
  right.append(col, use); document.body.append(right);
  const top = el('tc tc-top'); top.append(button('Switch', 'Tab', false), button('To do', 'KeyT', false), button('Guide', 'KeyG', false)); document.body.append(top);
  const turn = el('tc-turn', 'Turn your phone sideways to play.'); document.body.append(turn);

  let shown = '';
  function refresh() {
    const t = h.activeType(); if (t === shown) return; shown = t;
    for (const c of ['KeyC', 'KeyX', 'KeyE', 'KeyQ', 'Space']) set(c, false);
    col.replaceChildren(...(EXTRA[t] ?? []).map(([label, code]) => button(label, code, code !== 'KeyF' && code !== 'KeyB')), fast);
    const u = USE[t] ?? 'Use'; use.textContent = u || 'Use'; use.style.visibility = u === '' ? 'hidden' : '';
  }
  refresh(); setInterval(refresh, 200);

  // ---- drag on the world to look around, pinch with two fingers to zoom
  const pts = new Map<number, { x: number; y: number }>(); let pinch = 0;
  h.canvas.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); h.canvas.setPointerCapture(e.pointerId); pinch = 0; e.preventDefault(); });
  h.canvas.addEventListener('pointermove', e => {
    const p = pts.get(e.pointerId); if (!p) return;
    if (pts.size === 1) h.look(e.clientX - p.x, e.clientY - p.y);
    p.x = e.clientX; p.y = e.clientY;
    if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch > 0 && d > 0) h.zoomBy(pinch / d); pinch = d; }
  });
  for (const ev of ['pointerup', 'pointercancel']) h.canvas.addEventListener(ev, e => { pts.delete((e as PointerEvent).pointerId); pinch = 0; });
  addEventListener('contextmenu', e => e.preventDefault());
  // Stop the browser zooming the page: Safari's pinch gestures, double clicks, and a second tap landing soon after the first
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend', 'dblclick']) document.addEventListener(ev, e => e.preventDefault(), { passive: false });
  let lastTap = 0;
  document.addEventListener('touchend', e => {
    const now = performance.now(), quick = now - lastTap < 350; lastTap = now;
    if (quick && !(e.target as HTMLElement).closest?.('button, a, input, [role=button], .bd-item, .bd-tab')) e.preventDefault();   // menu buttons still get their taps
  }, { passive: false });
}
