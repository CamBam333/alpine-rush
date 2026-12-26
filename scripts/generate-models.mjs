import { mkdirSync, writeFileSync } from 'node:fs';
import { BoxGeometry, SphereGeometry, calculateNormals } from 'playcanvas';
import { parts, skiSections } from '../src/rig.ts';
import { makeTerrain } from '../src/terrain.ts';

const output = new URL('../public/assets/models/', import.meta.url);
mkdirSync(output, { recursive: true });
const palette = {
  pelvis: [.29,.33,.39], torso: [.39,.46,.55], head: [.79,.81,.84],
  'upper-arm': [.50,.55,.61], forearm: [.33,.38,.45], hand: [.66,.68,.7],
  thigh: [.43,.50,.56], 'lower-leg': [.30,.36,.44], 'ski-boot': [.17,.22,.28],
  'left-ski': [.14,.40,.5], 'right-ski': [.58,.28,.15], playground: [.83,.88,.92],
};

function ski() {
  const positions = [], indices = [];
  for (const [i, { z, w, base }] of skiSections.entries()) {
    positions.push(-w, base+.037, z, w, base+.037, z, w*.84, base, z, -w*.84, base, z);
    if (!i) continue;
    for (let corner = 0; corner < 4; corner++) {
      const a = (i - 1) * 4 + corner, b = (i - 1) * 4 + (corner + 1) % 4;
      indices.push(a, a+4, b, b, a+4, b+4);
    }
  }
  const i = positions.length / 3 - 4;
  indices.push(0, 1, 2, 0, 2, 3, i, i+2, i+1, i, i+3, i+2);
  return { positions, indices };
}

function writeGlb(name, positions, indices, normals) {
  const pos = Buffer.from(new Float32Array(positions).buffer);
  const normal = Buffer.from(new Float32Array(normals).buffer);
  const faces = Buffer.from(new Uint32Array(indices).buffer);
  const data = Buffer.concat([pos, normal, faces]);
  const min = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity];
  for (let i=0; i<positions.length; i++) {
    min[i%3] = Math.min(min[i%3], positions[i]);
    max[i%3] = Math.max(max[i%3], positions[i]);
  }
  const json = Buffer.from(JSON.stringify({
    asset: { version: '2.0', generator: 'STOMP procedural meshes' },
    scenes: [{ nodes: [0] }], scene: 0, nodes: [{ name, mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: {
      baseColorFactor: [...palette[name], 1], metallicFactor: 0, roughnessFactor: .84,
    } }],
    buffers: [{ byteLength: data.length }],
    bufferViews: [{ byteOffset: 0, byteLength: pos.length, target: 34962 },
      { byteOffset: pos.length, byteLength: normal.length, target: 34962 },
      { byteOffset: pos.length + normal.length, byteLength: faces.length, target: 34963 }]
      .map(view => ({ ...view, buffer: 0 })),
    accessors: [{ bufferView: 0, componentType: 5126, count: positions.length/3, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: normals.length/3, type: 'VEC3' },
      { bufferView: 2, componentType: 5125, count: indices.length, type: 'SCALAR' }],
  }));
  const aligned = Buffer.alloc(Math.ceil(json.length/4)*4, 32);
  json.copy(aligned);
  const headers = Buffer.alloc(20), bin = Buffer.alloc(8);
  headers.write('glTF');
  headers.writeUInt32LE(2,4);
  headers.writeUInt32LE(28 + aligned.length + data.length,8);
  headers.writeUInt32LE(aligned.length,12);
  headers.write('JSON',16);
  bin.writeUInt32LE(data.length);
  bin.writeUInt32LE(0x004e4942,4);
  writeFileSync(new URL(name+'.glb', output), Buffer.concat([headers,aligned,bin,data]));
}

const models = new Map(Object.values(parts).map(part => [part.model, part]));
for (const [name, part] of models) {
  const geometry = part.shape ? ski() : name === 'ski-boot' || name === 'pelvis'
    ? new BoxGeometry({ halfExtents: { x: .5, y: .5, z: .5 } })
    : new SphereGeometry({ radius: .5, latitudeBands: 8, longitudeBands: 12 });
  const positions = part.shape ? geometry.positions : geometry.positions.map((point, i)=>point * part.size[i%3]);
  writeGlb(name, positions, geometry.indices, calculateNormals(positions,geometry.indices));
}
const terrain = makeTerrain();
writeGlb('playground', terrain.positions, terrain.indices, calculateNormals(terrain.positions, terrain.indices));
