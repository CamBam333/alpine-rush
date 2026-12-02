export type Triple = [number, number, number];
export type PartConfig = { model: string; mass: number; size: Triple; shape?: 'ski' };
export type JointConfig = {
  name: string; parent: string; child: string; a: Triple; b: Triple;
  rest: Triple; limits: Triple; strength: number; channel?: 'upper' | 'lower';
};

export const skiSections = [
  { z: -.94, w: .04, base: .049 },
  { z: -.79, w: .068, base: .014 },
  { z: -.55, w: .073, base: -.037 },
  { z: .25, w: .068, base: -.040 },
  { z: .61, w: .082, base: -.026 },
  { z: .82, w: .077, base: .014 },
  { z: .96, w: .053, base: .079 },
  { z: 1.03, w: .025, base: .123 },
];

export const parts: Record<string, PartConfig> = {
  pelvis: { model: 'pelvis', mass: 12, size: [.39, .24, .26] },
  torso: { model: 'torso', mass: 21.08, size: [.46, .47, .29] },
  head: { model: 'head', mass: 4.5, size: [.25, .27, .25] },
};

export const joints: JointConfig[] = [
  { name: 'waist', parent: 'pelvis', child: 'torso', a: [0,.115,0], b: [0,-.23,0],
    rest: [6,0,0], limits: [48,55,30], strength: 125, channel: 'upper' },
  { name: 'neck', parent: 'torso', child: 'head', a: [0,.235,0], b: [0,-.13,0],
    rest: [-6,0,0], limits: [35,55,35], strength: 14 },
];

for (const [side, sign] of [['left', 1], ['right', -1]] as const) {
  const add = (part: string, model: string, mass: number, size: Triple, shape?: 'ski') => {
    parts[side + part] = { model, mass, size, shape };
  };
  add('UpperArm', 'upper-arm', 2.45, [.115,.29,.12]);
  add('Forearm', 'forearm', 1.55, [.10,.27,.105]);
  add('Hand', 'hand', .48, [.09,.13,.095]);
  add('Thigh', 'thigh', 6.7, [.17,.44,.17]);
  add('Shin', 'lower-leg', 3.2, [.133,.44,.135]);
  add('Boot', 'ski-boot', 1.65, [.16,.18,.29]);
  add('Ski', side + '-ski', 2.45, [.164,.08,1.97], 'ski');

  const link = (name: string, parent: string, child: string, a: Triple, b: Triple,
    rest: Triple, limits: Triple, strength: number, channel?: 'upper'|'lower') => {
    joints.push({ name: side + name, parent, child: side + child, a, b, rest, limits, strength, channel });
  };
  link('Shoulder', 'torso', 'UpperArm', [.23*sign,.15,0], [0,.145,0], [-10,0,23*sign], [75,55,75], 45);
  link('Elbow', side+'UpperArm', 'Forearm', [0,-.145,0], [0,.135,0], [-23,0,0], [105,14,14], 27);
  link('Wrist', side+'Forearm', 'Hand', [0,-.135,0], [0,.065,0], [0,0,0], [27,20,25], 5);
  link('Hip', 'pelvis', 'Thigh', [.165*sign,-.097,0], [0,.22,0], [-23,0,0], [83,48,29], 225, 'lower');
  link('Knee', side+'Thigh', 'Shin', [0,-.22,0], [0,.22,0], [47,0,0], [112,9,9], 255, 'lower');
  link('Ankle', side+'Shin', 'Boot', [0,-.22,0], [0,.070,-.038], [-24,0,0], [70,40,27], 178, 'lower');
  link('Binding', side+'Boot', 'Ski', [0,-.093,0], [0,.035,.025], [0,0,0], [0,0,0], 0);
}
