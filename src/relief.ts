// The shape of the land before anyone touched it. Pure functions of position, so
// the saved state, the terrain system and the city all agree without talking.

/** Everything inside this rectangle is deformable terrain. Outside it the ground is flat at y = 0. */
export const LAND = { x0: -135, x1: 135, z0: -112, z1: 258 };
export const inLand = (x: number, z: number) => x >= LAND.x0 && x <= LAND.x1 && z >= LAND.z0 && z <= LAND.z1;

function hash(ix: number, iz: number) { let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function noise(x: number, z: number) {
  const ix = Math.floor(x), iz = Math.floor(z); let fx = x - ix, fz = z - iz; fx = fx * fx * (3 - 2 * fx); fz = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}
/** Rolling ground under the city block, in metres: broad rises and dips of a few metres, gentle enough to drive and build on. Not faded at the LAND edge; the terrain system does that. */
export function cityRelief(x: number, z: number) {
  return 1.5 + 5.2 * (noise(x / 85 + 11.3, z / 85 + 4.7) - 0.5) + 1.6 * (noise(x / 34 + 2.1, z / 34 + 9.4) - 0.5);
}
/** Height of a lot's flat pad: the relief at its centre, to the nearest 10 cm. */
export const lotHeight = (x: number, z: number) => Math.round(cityRelief(x, z) * 10) / 10;
