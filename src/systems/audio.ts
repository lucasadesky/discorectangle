// Procedural, adaptive soundscape. Nothing is loaded: every sound is synthesised with the Web Audio API.
// The mix is the progress bar: traffic hum and street wind at restoration 0, water, insects, frogs and a dawn chorus by 1.
//
// Structure
//   computeMix(inputs)  pure: stats and surroundings -> target level per layer
//   Soundscape          the node graph, built on any BaseAudioContext (live or offline) and driven by a Mix
//   create(ctx)         the game system: gesture unlock, mute chip, events, per-frame driving
import type { Ctx, System } from './api';

// ---------------------------------------------------------------- tunables
/** Static level of each bus (linear gain). Change these to rebalance the mix. */
export const LEVEL: Record<string, number> = {
  hum: 0.12, wind: 0.6, distant: 0.24, leaves: 0.17, water: 0.3, insects: 0.075, frogs: 0.5, birds: 0.18, engine: 0.3, sfx: 0.4, pad: 0.03,
};
/** Share of each bus sent to the shared reverb. */
export const SEND: Record<string, number> = { distant: 0.7, frogs: 0.22, birds: 0.3, sfx: 0.12, pad: 0.6, wind: 0.1 };
export const TUNE = {
  master: 0.9,              // level into the compressor
  trim: 0.6,                // level after the limiter (sets the headroom)
  defaultVolume: 0.8,       // user volume at first run
  fade: 1.4,                // seconds: time constant of layer crossfades
  engineFloor: 0.42,        // engine level at full restoration relative to restoration 0
  engineIdle: 0.42,         // idle loudness relative to full throttle
  voiceCap: 14,             // generative one-shot voices sounding at once (events may use 5 more)
  lookAhead: 0.35,          // seconds scheduled ahead of the clock
  birdGap: [6, 0.42],       // mean seconds between bird phrases at density 0 and 1
  frogGap: [5, 0.5],        // same for frog calls
  clankGap: [7, 18],        // seconds between far-off clanks at full degradation (min, max)
  buzzGap: [9, 24],         // seconds between electrical buzzes
  padFrom: 0.7,             // restoration at which the pad starts to appear
  waterReach: 55,           // metres at which open water is still audible
  speciesForFullChorus: 10, // stats.species that counts as a full cast
};
/** Engine character by machine class. f = firing frequency in Hz at idle and flat out, lp = low-pass cutoff. */
const ENGINES: Record<string, { f0: number; f1: number; lp0: number; lp1: number; gain: number; clatter: number }> = {
  heavy: { f0: 23, f1: 50, lp0: 190, lp1: 480, gain: 1, clatter: 0.55 },   // tracked diesel: crusher, dozer, breaker
  medium: { f0: 31, f1: 78, lp0: 280, lp1: 800, gain: 0.72, clatter: 0.12 }, // hauler and unknown machines
  light: { f0: 44, f1: 112, lp0: 380, lp1: 1100, gain: 0.46, clatter: 0.05 }, // seeders, planters, small carts
};
function engineClass(type: string) {
  const t = (type || '').toLowerCase();
  if (/crush|doz|break|excav|crane|digg|plough|plow|dredg/.test(t)) return ENGINES.heavy;
  if (/seed|plant|sow|cart|drone|mow|water|spray/.test(t)) return ENGINES.light;
  return ENGINES.medium;
}

// ---------------------------------------------------------------- the mix
export interface AudioInputs {
  restoration: number; standing: number;            // 0..1 total score; share of buildings still standing
  grass: number; shrub: number; tree: number;       // 0..1
  species: number; wetland: number; riverNatural: number; waterArea: number;
  nearWater: number; nearCover: number; nearCanopy: number; // 0..1 around the active machine
  cityNear: number;                                 // 1 in the block, falling off out in the wild
}
export interface Mix {
  hum: number; wind: number; distant: number; leaves: number; water: number; insects: number;
  frogs: number; birds: number; pad: number; engine: number;
}
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const num = (v: any) => (typeof v === 'number' && isFinite(v) ? v : 0);

/** Target level 0..1 for every layer. frogs and birds are densities (how often they call), the rest are gains. */
export function computeMix(i: AudioInputs): Mix {
  const r = clamp(num(i.restoration)), standing = clamp(num(i.standing));
  const grass = clamp(num(i.grass)), shrub = clamp(num(i.shrub)), tree = clamp(num(i.tree));
  const nearWater = clamp(num(i.nearWater)), cover = clamp(num(i.nearCover)), canopy = clamp(num(i.nearCanopy));
  const degraded = Math.pow(1 - r, 1.3) * (0.3 + 0.7 * standing);
  const river = clamp(0.55 * clamp(num(i.riverNatural)) + 0.45 * clamp(num(i.waterArea) / 2500));
  const cast = clamp(num(i.species) / TUNE.speciesForFullChorus);
  return {
    hum: clamp(degraded * lerp(0.45, 1, clamp(num(i.cityNear)))),
    wind: clamp(Math.pow(1 - r, 1.1) * (0.45 + 0.55 * standing) * (1 - 0.6 * canopy)),
    distant: clamp(degraded),
    leaves: clamp(0.12 * grass + 0.18 * shrub + 0.55 * tree + 0.45 * canopy),
    water: clamp(nearWater * (0.4 + 0.6 * river) + 0.14 * clamp(num(i.riverNatural))),
    insects: clamp(0.6 * grass + 0.45 * cover + 0.1 * shrub),
    frogs: clamp(num(i.wetland)) * (0.3 + 0.7 * nearWater),
    birds: clamp(0.45 * cast + 0.3 * tree + 0.4 * r - 0.06),
    pad: smooth(TUNE.padFrom, 1, r),
    engine: lerp(1, TUNE.engineFloor, r),
  };
}

// ---------------------------------------------------------------- the graph
type Note = { at: number; dur: number; f0: number; f1: number; amp: number; soft?: boolean };
interface Bus { in: GainNode; wet: GainNode }
interface Singer { call: number; base: number; pan: number; amp: number }
/** Bird call kinds in the order they join the chorus. */
export const CALLS = ['chirp', 'tsip', 'twoNote', 'warble', 'trill', 'whistle', 'coo'];
export type Shot = 'bite' | 'floorDown' | 'pickup' | 'dump' | 'switch' | 'scrape' | 'sow';

export class Soundscape {
  readonly ac: BaseAudioContext;
  /** Everything, before the master compressor. */
  readonly out: GainNode;
  private rnd: () => number;
  private bus: Record<string, Bus> = {};
  private layer: Record<string, GainNode> = {};
  private white: AudioBuffer; private brown: AudioBuffer; private wobble: AudioBuffer;
  private voices: [number, number][] = [];
  private next: Record<string, number> = {};
  private birdsRoster: Singer[] = []; private frogRoster: Singer[] = [];
  private eng: { a: OscillatorNode; b: OscillatorNode; sub: OscillatorNode; lump: OscillatorNode; fire: OscillatorNode; lp: BiquadFilterNode; gain: GainNode; clatter: GainNode };
  /** Counts of one-shot voices started, by kind. Handy for tests. */
  readonly fired: Record<string, number> = {};

  constructor(ac: BaseAudioContext, opts: { solo?: string; rng?: () => number } = {}) {
    this.ac = ac; this.rnd = opts.rng ?? Math.random;
    this.out = ac.createGain(); this.out.gain.value = TUNE.master;
    this.white = this.noiseBuffer(3, false); this.brown = this.noiseBuffer(4, true); this.wobble = this.wobbleBuffer(8, 13);

    // shared reverb from a generated impulse response
    const verb = ac.createConvolver(); verb.buffer = this.impulse(1.9);
    const verbOut = ac.createGain(); verbOut.gain.value = 0.55; verb.connect(verbOut); verbOut.connect(this.out);
    for (const name of Object.keys(LEVEL)) {
      const on = !opts.solo || opts.solo === name ? 1 : 0;
      const input = ac.createGain(), level = ac.createGain(), wet = ac.createGain();
      level.gain.value = LEVEL[name] * on; wet.gain.value = LEVEL[name] * on;
      input.connect(level); level.connect(this.out); wet.connect(verb);
      if (SEND[name]) { const s = ac.createGain(); s.gain.value = SEND[name]; level.connect(s); s.connect(verb); }
      this.bus[name] = { in: input, wet };
    }
    for (const name of ['hum', 'wind', 'leaves', 'water', 'insects', 'pad']) {
      const g = ac.createGain(); g.gain.value = 0; g.connect(this.bus[name].in); this.layer[name] = g;
    }
    this.buildHum(); this.buildWind(); this.buildLeaves(); this.buildWater(); this.buildInsects(); this.buildPad();
    this.eng = this.buildEngine();

    // a fixed cast, so each singer keeps its voice and its place in the stereo field
    for (let i = 0; i < 12; i++) this.birdsRoster.push({ call: i % CALLS.length, base: 0.8 + this.rnd() * 0.4, pan: (this.rnd() * 2 - 1) * 0.9, amp: 0.35 + this.rnd() * 0.65 });
    for (let i = 0; i < 6; i++) this.frogRoster.push({ call: i % 3, base: 0.8 + this.rnd() * 0.45, pan: (this.rnd() * 2 - 1) * 0.8, amp: 0.45 + this.rnd() * 0.55 });
  }

  // ---- buffers
  private noiseBuffer(seconds: number, brown: boolean) {
    const n = Math.floor(seconds * this.ac.sampleRate), buf = this.ac.createBuffer(2, n, this.ac.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c); let last = 0;
      for (let i = 0; i < n; i++) {
        const w = Math.random() * 2 - 1;
        if (brown) { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else d[i] = w;
      }
      if (brown) { const fade = Math.min(2000, n >> 2); for (let i = 0; i < fade; i++) { const k = i / fade; d[i] = d[i] * k + d[n - fade + i] * (1 - k); } } // soften the loop seam
    }
    return buf;
  }
  /** Smooth random curve in -1..1 with about `rate` turning points a second; used to make filters wander. */
  private wobbleBuffer(seconds: number, rate: number) {
    const sr = this.ac.sampleRate, n = Math.floor(seconds * sr), buf = this.ac.createBuffer(1, n, sr), d = buf.getChannelData(0);
    const knots = Math.max(2, Math.floor(seconds * rate)), v: number[] = [];
    for (let i = 0; i < knots; i++) v.push(Math.random() * 2 - 1);
    for (let i = 0; i < n; i++) {
      const p = (i / n) * knots, k = Math.floor(p), t = p - k, s = t * t * (3 - 2 * t);
      d[i] = v[k % knots] * (1 - s) + v[(k + 1) % knots] * s;
    }
    return buf;
  }
  private impulse(seconds: number) {
    const sr = this.ac.sampleRate, n = Math.floor(seconds * sr), buf = this.ac.createBuffer(2, n, sr);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c); let lp = 0;
      for (let i = 0; i < n; i++) {
        const t = i / n, w = Math.random() * 2 - 1;
        lp += (w - lp) * lerp(0.55, 0.08, t);                    // the tail gets darker as it decays
        d[i] = lp * Math.pow(1 - t, 2.4) * Math.min(1, i / 300) * 0.5;
      }
    }
    return buf;
  }

  // ---- small node helpers
  private loop(buf: AudioBuffer, rate = 1) {
    const s = this.ac.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
    s.start(0, Math.random() * (buf.duration - 0.1)); return s;
  }
  private osc(type: OscillatorType, f: number) { const o = this.ac.createOscillator(); o.type = type; o.frequency.value = f; o.start(0); return o; }
  private gain(v: number) { const g = this.ac.createGain(); g.gain.value = v; return g; }
  private filter(type: BiquadFilterType, f: number, q = 0.7) { const b = this.ac.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }
  private pan(p: number): AudioNode {
    if (!(this.ac as any).createStereoPanner) return this.gain(1);
    const n = this.ac.createStereoPanner(); n.pan.value = clamp(p, -1, 1); return n;
  }
  private chain(...nodes: AudioNode[]) { for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]); return nodes[nodes.length - 1]; }
  /** Add `depth * lfo` to an AudioParam. */
  private mod(src: AudioNode, depth: number, param: AudioParam) { const g = this.gain(depth); src.connect(g); g.connect(param); }

  // ---- continuous layers
  private buildHum() {
    const out = this.layer.hum, lp = this.filter('lowpass', 210, 0.5);
    this.chain(this.loop(this.brown, 0.9), this.filter('lowpass', 150, 0.6), this.gain(1.5), out);   // traffic bed
    this.chain(this.loop(this.brown, 1.3), this.filter('bandpass', 320, 0.8), this.gain(0.35), out);  // tyre wash
    for (const [type, f, g] of [['sine', 49, 0.2], ['sine', 49.6, 0.2], ['triangle', 73.7, 0.12], ['triangle', 98.9, 0.07], ['sine', 99.5, 0.06]] as [OscillatorType, number, number][])
      this.chain(this.osc(type, f), this.gain(g), lp);                                                  // plant hum, beating slowly
    lp.connect(out);
  }
  private buildWind() {
    const out = this.layer.wind, amp = this.gain(0.62), src = this.loop(this.white, 0.8);
    const a = this.filter('bandpass', 720, 10), b = this.filter('bandpass', 1480, 16), body = this.filter('bandpass', 380, 1.2);
    this.mod(this.osc('sine', 0.11), 230, a.frequency); this.mod(this.osc('sine', 0.047), 140, a.frequency);
    this.mod(this.osc('sine', 0.083), 380, b.frequency); this.mod(this.loop(this.wobble, 0.05), 200, b.frequency);
    this.mod(this.osc('sine', 0.13), 0.26, amp.gain); this.mod(this.loop(this.wobble, 0.03), 0.12, amp.gain);
    this.chain(src, a, this.gain(1), amp); this.chain(src, b, this.gain(0.5), amp); this.chain(src, body, this.gain(0.1), amp);
    amp.connect(out);
  }
  private buildLeaves() {
    const out = this.layer.leaves, gust = this.gain(0.56), src = this.loop(this.white, 1.1);
    this.mod(this.osc('sine', 0.09), 0.24, gust.gain); this.mod(this.osc('sine', 0.23), 0.1, gust.gain); this.mod(this.loop(this.wobble, 0.06), 0.1, gust.gain);
    const hi = this.filter('lowpass', 7600, 0.5); this.mod(this.osc('sine', 0.07), 1400, hi.frequency);
    this.chain(src, this.filter('highpass', 2300, 0.5), hi, gust);
    this.chain(src, this.filter('bandpass', 950, 0.6), this.gain(0.22), gust);
    gust.connect(out);
  }
  private buildWater() {
    const out = this.layer.water;
    this.chain(this.loop(this.brown, 1.6), this.filter('bandpass', 420, 0.7), this.gain(1.1), out);     // body of the flow
    for (const [f, q, depth, g, rate, p] of [[1250, 3.2, 520, 0.55, 1, -0.4], [2300, 4.5, 800, 0.3, 0.71, 0.45], [3900, 5, 1100, 0.14, 1.37, 0.1]]) {
      const bp = this.filter('bandpass', f, q); this.mod(this.loop(this.wobble, rate), depth, bp.frequency); // wandering bands read as trickle and burble
      const amp = this.gain(g); this.mod(this.loop(this.wobble, rate * 0.6), g * 0.45, amp.gain);
      this.chain(this.loop(this.white, 0.9 + rate * 0.1), bp, amp, this.pan(p), out);
    }
  }
  private buildInsects() {
    const out = this.layer.insects;
    // crickets: a pure tone chopped into pulses, the pulses grouped into chirps
    for (const [f, pulse, chirp, p, g] of [[4250, 31, 1.35, -0.6, 1], [4720, 27, 1.9, 0.55, 0.8], [3880, 34, 0.83, 0.15, 0.7], [5300, 38, 2.4, -0.2, 0.45]]) {
      const pulses = this.gain(0.5), group = this.gain(0.5);
      this.mod(this.osc('sine', pulse), 0.5, pulses.gain); this.mod(this.osc('square', chirp), 0.5, group.gain);
      this.chain(this.osc('sine', f), pulses, group, this.gain(g), this.pan(p), out);
    }
    // grasshopper: a dry rasp of band-passed noise that swells and stops
    const rasp = this.gain(0.5), swell = this.gain(0.4);
    this.mod(this.osc('sawtooth', 23), 0.5, rasp.gain); this.mod(this.osc('sine', 0.19), 0.4, swell.gain);
    this.chain(this.loop(this.white, 1.2), this.filter('bandpass', 7600, 3), rasp, swell, this.pan(0.7), out);
  }
  private buildPad() {
    // three stacked fifths, each breathing at its own slow rate: a held colour, never a tune
    const out = this.layer.pad, lp = this.filter('lowpass', 1100, 0.5);
    for (const [f, rate, p] of [[185, 0.031, -0.5], [277.5, 0.043, 0.5], [416.3, 0.057, 0], [555, 0.023, 0.3]]) {
      const amp = this.gain(0.3); this.mod(this.osc('sine', rate), 0.3, amp.gain);
      const pn = this.pan(p); this.chain(this.osc('sine', f), amp, pn); this.chain(this.osc('sine', f * 1.004), this.gain(0.5), amp); pn.connect(lp);
    }
    lp.connect(out);
  }
  private buildEngine() {
    const e = ENGINES.medium, gain = this.gain(0), lp = this.filter('lowpass', e.lp0, 1.2), lumpy = this.gain(0.78);
    const a = this.osc('sawtooth', e.f0), b = this.osc('square', e.f0 * 2.01), sub = this.osc('sine', e.f0 * 0.5), lump = this.osc('sine', e.f0 * 0.5), fire = this.osc('sawtooth', e.f0);
    this.chain(a, this.gain(0.55), lp); this.chain(b, this.gain(0.16), lp); this.chain(sub, this.gain(0.5), lp);
    this.mod(lump, 0.22, lumpy.gain); this.chain(lp, lumpy, gain);
    const clatter = this.gain(0), beat = this.gain(0.5); this.mod(fire, 0.5, beat.gain);              // track and valve clatter, pulsed by the firing rate
    this.chain(this.loop(this.white, 0.7), this.filter('bandpass', 1150, 1.1), beat, clatter, gain);
    gain.connect(this.bus.engine.in);
    return { a, b, sub, lump, fire, lp, gain, clatter };
  }

  // ---- driving the continuous layers
  /** Move every layer towards `m`. `tc` is the crossfade time constant; 0 jumps. */
  setMix(m: Mix, t = this.ac.currentTime, tc = TUNE.fade) {
    for (const k of Object.keys(this.layer)) {
      const p = this.layer[k].gain, v = clamp(num((m as any)[k]));
      if (tc > 0) p.setTargetAtTime(v, t, tc); else p.setValueAtTime(v, t);
    }
  }
  /** Engine of the active machine. load 0 = idle, 1 = flat out; `level` scales it (the mix's engine value); on = false is silence. */
  setEngine(type: string, load: number, level: number, on = true, t = this.ac.currentTime, tc = 0.14) {
    const c = engineClass(type), l = clamp(num(load)), f = lerp(c.f0, c.f1, l), e = this.eng;
    const set = (p: AudioParam, v: number, k = tc) => { if (k > 0) p.setTargetAtTime(v, t, k); else p.setValueAtTime(v, t); };
    set(e.a.frequency, f); set(e.b.frequency, f * 2.01); set(e.sub.frequency, f * 0.5); set(e.lump.frequency, f * 0.5); set(e.fire.frequency, f);
    set(e.lp.frequency, lerp(c.lp0, c.lp1, l));
    set(e.clatter.gain, c.clatter * (0.25 + 0.75 * l), tc * 2);
    set(e.gain.gain, on ? c.gain * lerp(TUNE.engineIdle, 1, l) * clamp(num(level)) : 0, tc * 2);
  }

  // ---- one-shot voices
  private claim(t: number, dur: number, kind: string, extra = 0) {
    const now = this.ac.currentTime; let n = 0;
    for (let i = this.voices.length - 1; i >= 0; i--) { const v = this.voices[i]; if (v[1] < now) this.voices.splice(i, 1); else if (v[0] <= t && v[1] > t) n++; }
    if (n >= TUNE.voiceCap + extra) return false;
    this.voices.push([t, t + dur]); this.fired[kind] = (this.fired[kind] ?? 0) + 1; return true;
  }
  /** One oscillator plays a whole phrase: pitch and loudness are automated note by note. */
  private phrase(notes: Note[], t: number, wave: OscillatorType, pan: number, amp: number, bus: string, kind: string, shape?: AudioNode, extra = 0) {
    if (!notes.length) return;
    const last = notes[notes.length - 1], dur = last.at + last.dur + 0.05;
    if (!this.claim(t, dur, kind, extra)) return;
    const o = this.ac.createOscillator(), g = this.ac.createGain(); o.type = wave; g.gain.value = 0;
    o.frequency.setValueAtTime(Math.max(20, notes[0].f0), t);
    for (const n of notes) {
      const a = t + n.at, att = n.soft ? n.dur * 0.35 : Math.min(0.012, n.dur * 0.3);
      o.frequency.setValueAtTime(Math.max(20, n.f0), a); o.frequency.exponentialRampToValueAtTime(Math.max(20, n.f1), a + n.dur);
      g.gain.setValueAtTime(0, a); g.gain.linearRampToValueAtTime(n.amp * amp, a + att);
      if (n.soft) g.gain.linearRampToValueAtTime(n.amp * amp * 0.7, a + n.dur * 0.7);
      g.gain.linearRampToValueAtTime(0, a + n.dur);
    }
    if (shape) this.chain(o, shape, g); else o.connect(g);
    this.chain(g, this.pan(pan), this.bus[bus].in);
    o.start(t); o.stop(t + dur);
  }
  private birdNotes(call: number, base: number): Note[] {
    const r = this.rnd, out: Note[] = [];
    switch (CALLS[call]) {
      case 'chirp': { const f = 4300 * base, n = 1 + Math.floor(r() * 3); for (let i = 0; i < n; i++) out.push({ at: i * 0.12, dur: 0.065, f0: f, f1: f * 0.7, amp: 0.8 }); break; }
      case 'tsip': { const f = 6900 * base, n = 2 + Math.floor(r() * 3); for (let i = 0; i < n; i++) out.push({ at: i * 0.085, dur: 0.035, f0: f * 0.93, f1: f, amp: 0.5 }); break; }
      case 'twoNote': { const f = 2550 * base, k = 0.78 + r() * 0.09; out.push({ at: 0, dur: 0.19, f0: f, f1: f * 0.985, amp: 0.8, soft: true }, { at: 0.26, dur: 0.25, f0: f * k, f1: f * k * 0.97, amp: 0.7, soft: true }); break; }
      case 'warble': { let at = 0; const n = 5 + Math.floor(r() * 4); for (let i = 0; i < n; i++) { const f = (2600 + r() * 2300) * base, d = 0.06 + r() * 0.05; out.push({ at, dur: d, f0: f, f1: f * (0.8 + r() * 0.4), amp: 0.5 + r() * 0.3 }); at += d + 0.02 + r() * 0.03; } break; }
      case 'trill': { const f = 3900 * base, n = 8 + Math.floor(r() * 7); for (let i = 0; i < n; i++) { const hi = i % 2 ? 1.12 : 1; out.push({ at: i * 0.046, dur: 0.034, f0: f * hi, f1: f * hi * 0.96, amp: 0.6 * Math.sin(Math.PI * (i + 1) / (n + 1)) + 0.15 }); } break; }
      case 'whistle': { const f = 1850 * base; out.push({ at: 0, dur: 0.33, f0: f, f1: f * 1.36, amp: 0.7, soft: true }, { at: 0.4, dur: 0.13, f0: f * 1.45, f1: f * 1.28, amp: 0.55, soft: true }); break; }
      default: { const f = 430 * base; let at = 0; for (const d of [0.27, 0.17, 0.4]) { out.push({ at, dur: d, f0: f, f1: f * 0.92, amp: 1, soft: true }); at += d + 0.09; } }   // coo
    }
    return out;
  }
  private bird(t: number, s: Singer, amp = 1, pan = s.pan, extra = 0) {
    const call = CALLS[s.call];
    this.phrase(this.birdNotes(s.call, s.base), t, 'sine', pan, s.amp * amp * (call === 'coo' ? 1.1 : call === 'tsip' ? 0.6 : 1), 'birds', 'bird:' + call, undefined, extra);
  }
  private frog(t: number, s: Singer, amp = 1, pan = s.pan, extra = 0) {
    const r = this.rnd, notes: Note[] = [];
    if (s.call === 2) { // peeper: thin rising peeps
      const f = 2700 * s.base, n = 2 + Math.floor(r() * 3);
      for (let i = 0; i < n; i++) notes.push({ at: i * 0.21, dur: 0.09, f0: f, f1: f * 1.1, amp: 0.5, soft: true });
      this.phrase(notes, t, 'sine', pan, s.amp * amp, 'frogs', 'frog:peep', undefined, extra); return;
    }
    // croak: a buzzy low tone chopped into fast pulses through a throat-sized resonance
    const f = (s.call ? 150 : 215) * s.base, rate = s.call ? 0.03 : 0.022, groups = s.call ? 1 : 2, per = s.call ? 9 + Math.floor(r() * 6) : 5; let at = 0;
    for (let k = 0; k < groups; k++) { for (let i = 0; i < per; i++) { notes.push({ at, dur: rate * 0.8, f0: f * (1 + 0.012 * i), f1: f * (1 + 0.012 * i) * 0.97, amp: 0.55 + 0.45 * Math.sin(Math.PI * (i + 0.5) / per) }); at += rate; } at += 0.09; }
    this.phrase(notes, t, 'sawtooth', pan, s.amp * amp, 'frogs', 'frog:croak', this.filter('bandpass', (s.call ? 780 : 1250) * s.base, 3.5), extra);
  }
  /** A burst of filtered noise shaped by `points` ([seconds from start, gain]); `grit` adds a random crackle at that many steps a second. */
  private burst(t: number, dur: number, buf: AudioBuffer, f: AudioNode, points: [number, number][], pan: number, dest: AudioNode, grit = 0, rate = 1) {
    const s = this.ac.createBufferSource(), g = this.ac.createGain(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate; g.gain.value = 0;
    g.gain.setValueAtTime(points[0][1], t + points[0][0]);
    for (let i = 1; i < points.length; i++) g.gain.linearRampToValueAtTime(points[i][1], t + points[i][0]);
    let tail: AudioNode = g;
    if (grit > 0) { // random stepped gain: reads as fragments rather than hiss
      const c = this.ac.createGain(), n = Math.floor(dur * grit); c.gain.value = 1;
      for (let i = 0; i < n; i++) c.gain.setValueAtTime(this.rnd() < 0.45 ? 0.08 + this.rnd() * 0.15 : 0.4 + this.rnd() * 0.6, t + i / grit);
      g.connect(c); tail = c;
    }
    this.chain(s, f, g); this.chain(tail, this.pan(pan), dest);
    s.start(t, this.rnd() * (buf.duration - 0.2)); s.stop(t + dur + 0.02);
  }
  /** Struck metal: a few inharmonic partials with a fast decay. */
  private clank(t: number, f: number, dur: number, amp: number, pan: number, dest: AudioNode, tone?: AudioNode) {
    const g = this.ac.createGain(); g.gain.setValueAtTime(amp, t); g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    for (const [k, a] of [[1, 1], [2.32, 0.6], [3.87, 0.4], [5.21, 0.2]]) {
      const o = this.ac.createOscillator(), og = this.ac.createGain(); o.type = k === 1 ? 'triangle' : 'sine'; o.frequency.value = f * k * (1 + (this.rnd() - 0.5) * 0.02);
      og.gain.setValueAtTime(a, t); og.gain.exponentialRampToValueAtTime(0.001, t + dur / (0.6 + 0.4 * k));
      this.chain(o, og, g); o.start(t); o.stop(t + dur + 0.02);
    }
    if (tone) this.chain(g, tone, this.pan(pan), dest); else this.chain(g, this.pan(pan), dest);
  }
  private thud(t: number, f0: number, f1: number, dur: number, amp: number, dest: AudioNode) {
    const o = this.ac.createOscillator(), g = this.ac.createGain(); o.type = 'sine';
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(amp, t + 0.008); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    this.chain(o, g, dest); o.start(t); o.stop(t + dur + 0.02);
  }

  /** Game events. pan -1..1, near 0..1 (1 = right here). */
  shot(kind: Shot, pan = 0, near = 1, t = this.ac.currentTime + 0.01) {
    const b = this.bus.sfx, r = this.rnd, a = 0.35 + 0.65 * clamp(near);
    switch (kind) {
      case 'bite':
        if (!this.claim(t, 0.4, 'bite', 5)) return;
        this.burst(t, 0.2, this.white, this.filter('bandpass', 1300 + r() * 600, 0.9), [[0, 0.75 * a], [0.05, 0.4 * a], [0.2, 0]], pan, b.in, 110);   // concrete crunch
        this.burst(t, 0.12, this.brown, this.filter('lowpass', 420, 0.7), [[0, 0.9 * a], [0.12, 0]], pan, b.in);
        this.clank(t + 0.015, 610 + r() * 260, 0.22, 0.11 * a, pan, b.in);                                                                            // jaw closing
        this.thud(t, 95, 52, 0.14, 0.4 * a, b.in);
        break;
      case 'floorDown':
        if (!this.claim(t, 2.4, 'floorDown', 5)) return;
        this.burst(t, 2.2, this.brown, this.filter('lowpass', 170, 0.8), [[0, 0], [0.06, 1.5 * a], [0.5, 1 * a], [2.2, 0]], pan * 0.5, b.in, 0, 0.8);   // the slab going
        this.burst(t, 2.2, this.brown, this.filter('lowpass', 300, 0.6), [[0, 0], [0.1, 0.5 * a], [2.2, 0]], pan * 0.5, b.wet);                         // and its tail in the street
        this.thud(t, 70, 34, 0.7, 0.6 * a, b.in);
        this.burst(t + 0.08, 1.7, this.white, this.filter('bandpass', 2300, 0.8), [[0, 0], [0.12, 0.42 * a], [0.7, 0.22 * a], [1.7, 0]], pan, b.in, 46); // debris rattle
        this.burst(t + 0.2, 1.3, this.white, this.filter('bandpass', 900, 1.2), [[0, 0.3 * a], [1.3, 0]], -pan, b.wet, 28);
        this.clank(t + 0.25 + r() * 0.2, 380 + r() * 120, 0.5, 0.07 * a, pan, b.wet);
        break;
      case 'pickup': {
        if (!this.claim(t, 0.4, 'pickup', 5)) return;
        const f = this.filter('bandpass', 500, 1.4); f.frequency.setValueAtTime(450, t); f.frequency.exponentialRampToValueAtTime(1700, t + 0.26);       // bucket scraping up
        this.burst(t, 0.3, this.white, f, [[0, 0], [0.04, 0.5 * a], [0.3, 0]], pan, b.in, 70);
        this.thud(t + 0.24, 130, 70, 0.12, 0.35 * a, b.in);
        this.clank(t + 0.25, 820 + r() * 200, 0.12, 0.04 * a, pan, b.in);
        break;
      }
      case 'dump':
        if (!this.claim(t, 0.3, 'dump', 5)) return;
        this.burst(t, 0.26, this.white, this.filter('bandpass', 1500 + r() * 900, 0.8), [[0, 0], [0.03, 0.4 * a], [0.26, 0]], pan, b.in, 90);             // gravel pour; repeated dumps overlap into a stream
        this.burst(t + 0.05, 0.2, this.brown, this.filter('lowpass', 380, 0.7), [[0, 0.5 * a], [0.2, 0]], pan, b.in);
        break;
      case 'scrape': { // blade or bucket working earth: used for other systems' dig, level and peel events
        if (!this.claim(t, 0.35, 'scrape', 2)) return;
        const f = this.filter('bandpass', 380, 1); f.frequency.setValueAtTime(300 + r() * 120, t); f.frequency.exponentialRampToValueAtTime(760, t + 0.3);
        this.burst(t, 0.32, this.brown, f, [[0, 0], [0.08, 0.9 * a], [0.32, 0]], pan, b.in, 55, 1.4);
        this.burst(t, 0.3, this.white, this.filter('bandpass', 1900, 0.8), [[0, 0], [0.1, 0.12 * a], [0.3, 0]], pan, b.in, 80);
        break;
      }
      case 'sow': // seed scattering: a light dry patter
        if (!this.claim(t, 0.3, 'sow', 2)) return;
        this.burst(t, 0.28, this.white, this.filter('highpass', 4200, 0.6), [[0, 0], [0.05, 0.16 * a], [0.28, 0]], pan, b.in, 130);
        break;
      case 'switch': {
        if (!this.claim(t, 0.5, 'switch', 5)) return;
        this.burst(t, 0.012, this.white, this.filter('highpass', 2600, 0.7), [[0, 0.32], [0.012, 0]], 0, b.in);                                            // switch click
        const notes: Note[] = []; for (let i = 0; i < 6; i++) notes.push({ at: 0.05 + i * (0.075 - i * 0.006), dur: 0.05, f0: 46 + i * 7, f1: 40 + i * 7, amp: 0.5 + i * 0.06 });
        this.phrase(notes, t, 'sawtooth', 0, 0.5, 'sfx', 'switch:crank', this.filter('lowpass', 420, 1), 5);                                               // starter turning over
        break;
      }
    }
  }
  /** A newly arrived species announces itself once, in its own voice. */
  flourish(name: string, t = this.ac.currentTime + 0.05) {
    const s = (name || '').toLowerCase(); let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    this.fired.flourish = (this.fired.flourish ?? 0) + 1;
    if (/frog|toad|newt|peeper/.test(s)) { const f: Singer = { call: h % 3, base: 0.9 + (h % 7) * 0.04, pan: 0, amp: 1 }; this.frog(t, f, 1.3, -0.15, 5); this.frog(t + 0.85, f, 1.1, 0.15, 5); return; }
    if (/cricket|grasshopper|cicada|beetle|bee|dragonfl|damselfl|butterfl|moth|insect|hoverfl/.test(s)) { // a short stridulation
      const f = 4100 + (h % 9) * 140, notes: Note[] = []; for (let k = 0; k < 3; k++) for (let i = 0; i < 7; i++) notes.push({ at: k * 0.34 + i * 0.031, dur: 0.02, f0: f, f1: f * 0.99, amp: 0.7 });
      this.phrase(notes, t, 'sine', 0, 1.3, 'birds', 'flourish:insect', undefined, 5); return;
    }
    if (/fish|trout|minnow|otter|beaver|stickleback|perch|eel/.test(s)) { // something breaks the surface
      this.thud(t, 620, 190, 0.16, 0.5, this.bus.birds.in); this.thud(t + 0.19, 900, 420, 0.09, 0.25, this.bus.birds.in);
      this.burst(t, 0.3, this.white, this.filter('bandpass', 2400, 1.2), [[0, 0.3], [0.3, 0]], 0, this.bus.birds.in, 60); return;
    }
    if (/deer|fox|hare|rabbit|hedgehog|mouse|squirrel|badger|stoat|weasel|boar|lizard|snake/.test(s)) { // movement in the undergrowth
      for (const [at, p] of [[0, -0.3], [0.33, 0.1], [0.58, 0.35]]) this.burst(t + at, 0.24, this.white, this.filter('highpass', 2600, 0.6), [[0, 0], [0.06, 0.4], [0.24, 0]], p, this.bus.birds.in, 38);
      return;
    }
    const call = /owl|dove|pigeon/.test(s) ? CALLS.indexOf('coo') : h % CALLS.length;
    const b: Singer = { call, base: 0.85 + ((h >> 3) % 10) * 0.03, pan: 0, amp: 1 };
    this.bird(t, b, 1.5, -0.12, 5); this.bird(t + 0.95, b, 1.25, 0.12, 5);
  }

  // ---- the generative scheduler
  /** Queue the calls that begin between `from` and `to`. Call it often with a short window ahead of the clock. */
  schedule(from: number, to: number, m: Mix) {
    const r = this.rnd;
    const stream = (key: string, on: boolean, gap: () => number, play: (t: number) => void) => {
      if (!on) { delete this.next[key]; return; }
      let t = this.next[key]; if (t === undefined || t < from - 1) t = from + r() * gap();
      let guard = 0; while (t < to && guard++ < 64) { if (t >= from) play(t); t += Math.max(0.05, gap()); }
      this.next[key] = t;
    };
    stream('bird', m.birds > 0.02, () => lerp(TUNE.birdGap[0], TUNE.birdGap[1], Math.sqrt(clamp(m.birds))) * (0.35 + r() * 1.3), t => {
      const kinds = Math.max(1, Math.min(CALLS.length, Math.round(1 + m.birds * (CALLS.length - 1) * 1.15))); // variety grows with density
      const cast = this.birdsRoster.filter(s => s.call < kinds), s = cast[Math.floor(r() * Math.min(cast.length, 2 + Math.ceil(m.birds * 10)))];
      this.bird(t, s, 0.7 + r() * 0.3);
      if (r() < 0.25 * m.birds) this.bird(t + 0.7 + r() * 0.5, s, 0.6); // sometimes it answers itself
    });
    stream('frog', m.frogs > 0.03, () => lerp(TUNE.frogGap[0], TUNE.frogGap[1], Math.sqrt(clamp(m.frogs))) * (0.4 + r() * 1.2), t => {
      this.frog(t, this.frogRoster[Math.floor(r() * Math.min(this.frogRoster.length, 1 + Math.ceil(m.frogs * 5)))], 0.6 + 0.4 * m.frogs);
    });
    stream('clank', m.distant > 0.08, () => lerp(TUNE.clankGap[0], TUNE.clankGap[1], r()) / Math.max(0.25, m.distant), t => {
      if (!this.claim(t, 1.2, 'distant:clank')) return;
      const p = r() * 1.6 - 0.8, f = 240 + r() * 260, d = this.bus.distant;
      this.clank(t, f, 0.9, 0.5 * m.distant, p, d.in, this.filter('lowpass', 1500, 0.5));
      if (r() < 0.5) this.clank(t + 0.16 + r() * 0.2, f * (0.8 + r() * 0.5), 0.6, 0.3 * m.distant, p, d.in, this.filter('lowpass', 1300, 0.5));
    });
    stream('buzz', m.distant > 0.12, () => lerp(TUNE.buzzGap[0], TUNE.buzzGap[1], r()) / Math.max(0.3, m.distant), t => {
      const n = 4 + Math.floor(r() * 7), notes: Note[] = []; let at = 0;                                   // a failing sign or transformer, flickering
      for (let i = 0; i < n; i++) { const d = 0.03 + r() * 0.16; notes.push({ at, dur: d, f0: 100, f1: 100, amp: 0.4 + r() * 0.5 }); at += d + r() * 0.07; }
      this.phrase(notes, t, 'sawtooth', r() * 1.4 - 0.7, 0.16 * m.distant, 'distant', 'distant:buzz', this.filter('bandpass', 2400, 0.7));
    });
  }
}

/** Gentle compressor, then a limiter. Returns the node to connect onwards. */
export function master(scape: Soundscape): AudioNode {
  const ac = scape.ac, comp = ac.createDynamicsCompressor(), limit = ac.createDynamicsCompressor();
  comp.threshold.value = -20; comp.knee.value = 12; comp.ratio.value = 3.5; comp.attack.value = 0.012; comp.release.value = 0.3;
  limit.threshold.value = -8; limit.knee.value = 2; limit.ratio.value = 20; limit.attack.value = 0.002; limit.release.value = 0.12;
  const trim = ac.createGain(); trim.gain.value = TUNE.trim;      // the compressors add make-up gain; this takes it back off
  scape.out.connect(comp); comp.connect(limit); limit.connect(trim); return trim;
}

// ---------------------------------------------------------------- the game system
const CSS = `
#audio-chip{left:16px;bottom:20px;padding:6px 10px;display:flex;align-items:center;gap:8px;color:var(--muted);font:inherit;font-size:13px;cursor:pointer;user-select:none;-webkit-user-select:none}
#audio-chip button{all:unset;display:flex;align-items:center;gap:8px;cursor:pointer;color:var(--text)}
#audio-chip button:focus-visible{outline:2px solid var(--leaf);outline-offset:3px;border-radius:4px}
#audio-chip svg{width:18px;height:18px;display:block;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
#audio-chip .on{stroke:var(--leaf)}
#audio-chip.muted .on{display:none}
#audio-chip:not(.muted) .off{display:none}
#audio-chip.muted button{color:var(--muted)}
#audio-chip kbd{font-family:var(--display);color:var(--text);background:rgba(255,255,255,.1);border-radius:4px;padding:0 6px}
#audio-chip input{width:0;opacity:0;margin:0;accent-color:var(--leaf);transition:width .2s,opacity .2s;height:14px;cursor:pointer}
#audio-chip:hover input,#audio-chip input:focus-visible{width:84px;opacity:1}
@media (max-width:980px){#audio-chip{bottom:76px}}
@media (prefers-reduced-motion:reduce){#audio-chip input{transition:none}}
`;

export function create(ctx: Ctx): System & { debug(): any } {
  const saved = (ctx.S.ext.audio ??= {}) as { muted?: boolean; volume?: number };
  if (typeof saved.muted !== 'boolean') saved.muted = false;
  if (typeof saved.volume !== 'number' || !isFinite(saved.volume)) saved.volume = TUNE.defaultVolume;
  saved.volume = clamp(saved.volume);

  let ac: AudioContext | null = null, scape: Soundscape | null = null, vol: GainNode | null = null, failed = false;
  let chip: HTMLElement | null = null, slider: HTMLInputElement | null = null;
  const near = { water: 0, cover: 0, canopy: 0 };
  let sampleT = 0, driveT = 0, lastType = '';

  const applyVolume = () => {
    if (chip) { chip.classList.toggle('muted', !!saved.muted); chip.querySelector('button')?.setAttribute('aria-pressed', String(!!saved.muted)); chip.title = saved.muted ? 'Sound off (M)' : 'Sound on (M)'; }
    if (slider) slider.value = String(Math.round(saved.volume! * 100));
    if (ac && vol) { try { vol.gain.setTargetAtTime(saved.muted ? 0 : saved.volume! * saved.volume!, ac.currentTime, 0.04); } catch { /* context closed */ } }
  };
  const toggleMute = () => { saved.muted = !saved.muted; applyVolume(); };

  /** Create the context on the first key or pointer press; browsers refuse to make sound before that. */
  function unlock() {
    if (failed) return;
    try {
      if (!ac) {
        const AC: typeof AudioContext | undefined = (window as any).AudioContext ?? (window as any).webkitAudioContext;
        if (!AC) { failed = true; return; }
        ac = new AC({ latencyHint: 'interactive' });
        scape = new Soundscape(ac);
        vol = ac.createGain(); vol.gain.value = 0;
        master(scape).connect(vol); vol.connect(ac.destination);
        scape.setMix(computeMix(inputs()), ac.currentTime, 0.5);
        applyVolume();
      }
      if (ac.state === 'suspended' && !document.hidden) ac.resume().catch(() => { /* still locked: try again on the next press */ });
    } catch (err) { failed = true; ac = null; scape = null; console.warn('Audio unavailable', err); }
  }

  function inputs(): AudioInputs {
    const st = ctx.stats, total = ctx.S.buildings?.length || 0, m = ctx.activeMachine();
    return {
      restoration: num(st.restoration), standing: total ? clamp(num(st.buildingsStanding ?? total) / total) : 1,
      grass: num(st.grass), shrub: num(st.shrub), tree: num(st.tree), species: num(st.species),
      wetland: num(st.wetland), riverNatural: num(st.riverNatural), waterArea: num(st.waterArea),
      nearWater: near.water, nearCover: near.cover, nearCanopy: near.canopy,
      cityNear: m ? 1 - smooth(60, 220, num(m.z)) : 1,
    };
  }
  /** What is around the active machine: nearest open water, and the plant cover and canopy close by. */
  function sample() {
    const m = ctx.activeMachine(); if (!m) return;
    let water = 0, cover = 0, canopy = 0, n = 0;
    try {
      if (ctx.waterAt(m.x, m.z) > 0) water = 1;
      for (const rad of [7, 16, 28, 42, TUNE.waterReach]) {
        if (water >= 1 - rad / (TUNE.waterReach + 8)) break;
        for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4 + rad; if (ctx.waterAt(m.x + Math.cos(a) * rad, m.z + Math.sin(a) * rad) > 0) { water = Math.max(water, 1 - rad / (TUNE.waterReach + 8)); break; } }
      }
      for (const rad of [0, 6, 14]) for (let k = 0; k < (rad ? 6 : 1); k++) {
        const a = k * Math.PI / 3 + rad, x = m.x + Math.cos(a) * rad, z = m.z + Math.sin(a) * rad;
        cover += num(ctx.coverAt(x, z)); canopy += num(ctx.canopyAt(x, z)); n++;
      }
    } catch { /* another system is mid-change: keep the last values */ return; }
    near.water = water; near.cover = n ? clamp(cover / n) : 0; near.canopy = n ? clamp(canopy / n * 1.5) : 0;
  }
  /** Stereo position and nearness of a world point, heard from the active machine. */
  function place(d: any): [number, number] {
    const m = ctx.activeMachine(); if (!m || !d || typeof d.x !== 'number' || typeof d.z !== 'number') return [0, 1];
    const dx = d.x - m.x, dz = d.z - m.z, side = -Math.sin(m.a) * dx + Math.cos(m.a) * dz;
    return [clamp(side / 14, -0.8, 0.8), 1 / (1 + Math.hypot(dx, dz) / 45)];
  }
  const live = () => !!scape && !!ac && ac.state === 'running';
  const shot = (kind: Shot) => (d: any) => { if (!live()) return; try { const [p, n] = place(d); scape!.shot(kind, p, n); } catch { /* never let sound break the game */ } };
  ctx.on('bite', shot('bite')); ctx.on('pickup', shot('pickup')); ctx.on('dump', shot('dump'));
  ctx.on('floorDown', d => shot('floorDown')(d?.building));
  // events other systems emit today; harmless if they never fire
  for (const ev of ['dig', 'level', 'peel']) ctx.on(ev, shot('scrape'));
  ctx.on('dumpDirt', shot('dump')); ctx.on('sow', shot('sow')); ctx.on('liningBroken', shot('bite'));
  ctx.on('switch', () => { if (live()) try { scape!.shot('switch'); } catch { /* ignore */ } });
  ctx.on('species', d => { if (live()) try { scape!.flourish(String(d?.name ?? d?.id ?? '')); } catch { /* ignore */ } });

  if (typeof document !== 'undefined') {
    try {
      const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
      document.getElementById('audio-chip')?.remove();
      chip = document.createElement('div'); chip.id = 'audio-chip'; chip.className = 'hud';
      chip.innerHTML = '<button type="button" tabindex="-1" aria-label="Sound" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4z"/><path class="on" d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/><path class="off" d="M16 9.5l5 5M21 9.5l-5 5"/></svg><kbd>M</kbd></button><input type="range" min="0" max="100" step="1" tabindex="-1" aria-label="Volume">';
      const btn = chip.querySelector('button')!; slider = chip.querySelector('input')!;
      // never keep keyboard focus: Space and the arrow keys belong to the machines
      btn.addEventListener('click', () => { toggleMute(); btn.blur(); });
      slider.addEventListener('input', () => { saved.volume = clamp(Number(slider!.value) / 100); if (saved.muted && saved.volume > 0) saved.muted = false; applyVolume(); });
      slider.addEventListener('change', () => slider!.blur()); slider.addEventListener('pointerup', () => slider!.blur());
      slider.addEventListener('keydown', e => { e.preventDefault(); slider!.blur(); });
      chip.addEventListener('wheel', e => { e.stopPropagation(); saved.volume = clamp(saved.volume! + (e.deltaY < 0 ? 0.05 : -0.05)); applyVolume(); }, { passive: true });
      document.body.appendChild(chip); applyVolume();
    } catch { chip = null; slider = null; }
    addEventListener('keydown', e => { unlock(); if (e.code === 'KeyM' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) toggleMute(); });
    addEventListener('pointerdown', unlock);
    document.addEventListener('visibilitychange', () => { // the game loop stops in a hidden tab, so the sound should too
      if (!ac) return;
      try { if (document.hidden) ac.suspend().catch(() => { }); else ac.resume().catch(() => { }); } catch { /* ignore */ }
    });
  }

  return {
    name: 'audio',
    /** For the console and tests: game.systems.find(s => s.name === 'audio').debug() */
    debug: () => ({ state: ac?.state ?? (failed ? 'unavailable' : 'waiting for a key or click'), muted: saved.muted, volume: saved.volume, near: { ...near }, mix: computeMix(inputs()), fired: { ...(scape?.fired ?? {}) } }),
    update(dt: number) {
      if ((sampleT -= dt) <= 0) { sampleT = 0.25; sample(); }
      if (!live() || (driveT -= dt) > 0) return;
      driveT = 0.07;
      try {
        const now = ac!.currentTime, mix = computeMix(inputs()), m = ctx.activeMachine();
        scape!.setMix(mix, now);
        if (m) {
          const k = ctx.keys, throttle = k.KeyW || k.ArrowUp || k.KeyS || k.ArrowDown ? 0.22 : 0;
          const load = clamp(Math.abs(num(m.v)) / 11 + throttle + (k.Space ? 0.3 : 0));
          scape!.setEngine(m.type, load, mix.engine, true, now, m.type === lastType ? 0.14 : 0.3); lastType = m.type;
        } else scape!.setEngine('', 0, 0, false, now);
        scape!.schedule(now, now + TUNE.lookAhead, mix);
      } catch { /* a bad frame is not worth a broken game */ }
    },
  };
}
