// Sky, fog and light, all driven by one restoration value between 0 and 1.
import * as THREE from 'three';

interface Key { p: number; top: string; hor: string; fogN: number; fogF: number; sun: string; sunI: number; hemi: number; hemiSky: string; hemiGnd: string; disc: number; elev: number; expo: number; cloud: number; lamps: number }
// Edit these to restyle the journey from smog to golden hour.
const KEYS: Key[] = [
  { p: 0.00, top: '#6d655b', hor: '#b08f66', fogN: 18, fogF: 125, sun: '#ffab73', sunI: 1.1, hemi: 2.4, hemiSky: '#c4b294', hemiGnd: '#6a6154', disc: 0.04, elev: 52, expo: 0.95, cloud: 0, lamps: 1 },
  { p: 0.35, top: '#8196a1', hor: '#d5c5a1', fogN: 40, fogF: 210, sun: '#ffe1bb', sunI: 1.9, hemi: 2.0, hemiSky: '#c9d3d6', hemiGnd: '#6a6358', disc: 0.5, elev: 52, expo: 0.92, cloud: 0.1, lamps: 0 },
  { p: 0.70, top: '#3d83d6', hor: '#cde5f2', fogN: 90, fogF: 430, sun: '#fff3de', sunI: 2.9, hemi: 1.8, hemiSky: '#bfe0ff', hemiGnd: '#6b7a4f', disc: 1, elev: 48, expo: 1.0, cloud: 0.9, lamps: 0 },
  { p: 1.00, top: '#346dc2', hor: '#ffd6a1', fogN: 120, fogF: 620, sun: '#ffd49a', sunI: 3.2, hemi: 1.7, hemiSky: '#ffe7c6', hemiGnd: '#6f8a4f', disc: 1, elev: 22, expo: 1.05, cloud: 1, lamps: 0 },
];

const VERT = `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const FRAG = `
uniform vec3 top; uniform vec3 hor; uniform vec3 sunDir; uniform vec3 sunCol; uniform float disc;
varying vec3 vDir;
void main(){
  vec3 d = normalize(vDir);
  vec3 c = mix(hor, top, pow(max(d.y, 0.0), 0.55));
  float s = max(dot(d, sunDir), 0.0);
  c += sunCol * (pow(s, 600.0) * 4.0 * disc + pow(s, 8.0) * 0.22 * disc + pow(s, 2.0) * 0.10);
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export class Sky {
  shown = -1;          // smoothed restoration value actually on screen
  lamps = 1;           // 0..1, how strongly street lamps should glow
  dome: THREE.Mesh; private mat: THREE.ShaderMaterial;
  private sun = new THREE.DirectionalLight(0xffffff, 1);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  private fog = new THREE.Fog(0x888888, 20, 120);
  private clouds = new THREE.Group(); private cloudMat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0, fog: false });
  private c1 = new THREE.Color(); private c2 = new THREE.Color(); private dir = new THREE.Vector3();

  constructor(private scene: THREE.Scene, private renderer: THREE.WebGLRenderer) {
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color() }, hor: { value: new THREE.Color() }, sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunCol: { value: new THREE.Color() }, disc: { value: 0 } },
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), this.mat);
    this.dome.renderOrder = -10; this.dome.frustumCulled = false;
    this.sun.castShadow = true; { const n = matchMedia('(pointer: coarse)').matches ? 1024 : 2048; this.sun.shadow.mapSize.set(n, n); }   // smaller shadow map on phones this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.05;
    const sc = this.sun.shadow.camera; sc.left = -55; sc.right = 55; sc.top = 55; sc.bottom = -55; sc.near = 1; sc.far = 400;
    scene.fog = this.fog;
    scene.add(this.dome, this.sun, this.sun.target, this.hemi, this.clouds);
    const puff = new THREE.IcosahedronGeometry(1, 2);
    let seed = 3; const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 14; i++) {
      const c = new THREE.Group();
      for (let k = 0; k < 5; k++) { const m = new THREE.Mesh(puff, this.cloudMat); const s = 7 + r() * 9; m.scale.set(s * 1.5, s * 0.55, s); m.position.set((k - 2) * 9 + r() * 5, r() * 3, r() * 8); c.add(m); }
      c.position.set((r() - .5) * 700, 95 + r() * 40, (r() - .5) * 700); this.clouds.add(c);
    }
  }

  update(p: number, dt: number, focus: THREE.Vector3, camera: THREE.Camera) {
    this.shown = this.shown < 0 ? p : this.shown + (p - this.shown) * Math.min(1, dt * 0.6);
    const s = Math.min(1, Math.max(0, this.shown));
    let i = 0; while (i < KEYS.length - 2 && s > KEYS[i + 1].p) i++;
    const a = KEYS[i], b = KEYS[i + 1], t = Math.min(1, Math.max(0, (s - a.p) / (b.p - a.p)));
    const mix = (x: string, y: string, out: THREE.Color) => out.set(x).lerp(this.c2.set(y), t);
    mix(a.top, b.top, this.mat.uniforms.top.value);
    mix(a.hor, b.hor, this.mat.uniforms.hor.value);
    this.fog.color.copy(this.mat.uniforms.hor.value); this.fog.near = lerp(a.fogN, b.fogN, t); this.fog.far = lerp(a.fogF, b.fogF, t);
    mix(a.sun, b.sun, this.sun.color); this.mat.uniforms.sunCol.value.copy(this.sun.color);
    this.sun.intensity = lerp(a.sunI, b.sunI, t); this.mat.uniforms.disc.value = lerp(a.disc, b.disc, t);
    mix(a.hemiSky, b.hemiSky, this.hemi.color); mix(a.hemiGnd, b.hemiGnd, this.hemi.groundColor); this.hemi.intensity = lerp(a.hemi, b.hemi, t);
    this.renderer.toneMappingExposure = lerp(a.expo, b.expo, t);
    this.cloudMat.opacity = lerp(a.cloud, b.cloud, t) * 0.92; this.clouds.visible = this.cloudMat.opacity > 0.01;
    this.lamps = lerp(a.lamps, b.lamps, t);
    const el = lerp(a.elev, b.elev, t) * Math.PI / 180, az = -0.9;
    this.dir.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az));
    this.mat.uniforms.sunDir.value.copy(this.dir);
    this.sun.position.copy(focus).addScaledVector(this.dir, 160); this.sun.target.position.copy(focus);
    this.dome.position.copy(camera.position);
    for (const c of this.clouds.children) { c.position.x += dt * 1.5; if (c.position.x > 380) c.position.x = -380; }
  }
}
