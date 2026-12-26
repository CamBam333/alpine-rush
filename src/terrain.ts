export const TERRAIN = { minX: -32, maxX: 32, minZ: -16, maxZ: 152, step: 1 };
export const SPAWNS = [
  { name: 'Upper slope', z: 0 },
  { name: 'Middle jumps', z: 43 },
  { name: 'Lower jump', z: 88 },
  { name: 'Butter runout', z: 134 },
];
const jumpProfiles = [
  { peak:24, rise:1.66, approach:10, landing:8 },
  { peak:58, rise:1.66, approach:10, landing:8 },
  { peak:80, rise:1.19, approach:9, landing:8 },
  { peak:105, rise:2.02, approach:12, landing:9 },
];
export const JUMPS = jumpProfiles.map(({peak})=>peak);

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const smooth = (t: number) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };

export function heightAt(x: number, z: number) {
  const runout = Math.max(0, z - 116);
  const grade = -.235 * z + .0065 * Math.min(18, runout) ** 2 + .234 * Math.max(0, runout - 18);
  const side = Math.max(0, Math.abs(x) - 11) * .06;
  let y = grade + side ** 2 + Math.cos(x * .17) * Math.sin(z * .16) * .11;
  for (const jump of jumpProfiles) {
    const distance = z - jump.peak;
    const width = 1 - smooth((Math.abs(x) - 4) / 5);
    const approach = clamp((distance + jump.approach) / jump.approach,0,1);
    const landing = clamp(1 - distance / jump.landing,0,1);
    const bump = distance <= 0 ? approach ** 2.25 : landing ** 2.7;
    y += bump * width * jump.rise;
  }
  return y;
}

export function makeTerrain() {
  const { minX, maxX, minZ, maxZ, step } = TERRAIN;
  const stride = (maxX - minX) / step + 1;
  const positions: number[] = [], indices: number[] = [];
  for (let z = minZ; z <= maxZ; z += step) {
    for (let x = minX; x <= maxX; x += step) {
      positions.push(x, heightAt(x, z), z);
      if (x < maxX && z < maxZ) {
        const i = positions.length / 3 - 1;
        indices.push(i, i + stride, i + 1, i + 1, i + stride, i + stride + 1);
      }
    }
  }
  return { positions, indices };
}
