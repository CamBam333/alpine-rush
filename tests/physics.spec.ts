import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Quat, Vec3 } from 'playcanvas';
import type { Bullet } from '../src/ammo';
import { SkiSimulation, neutral, STEP, vector, type Commands } from '../src/physics';
import { SkiContact } from '../src/snow-contact';
import { SPAWNS, heightAt } from '../src/terrain';

const require = createRequire(import.meta.url);
let sim: SkiSimulation;
let ammo: Bullet;
const run = (steps: number, input: Partial<Commands> = {}) => {
  for (let i=0;i<steps;i++) sim.step({ ...neutral,...input });
};
test.beforeAll(async () => {
  const load = require('ammojs3/dist/ammo.wasm.js') as (arg: { wasmBinary: Buffer })=>Promise<Bullet>;
  ammo = await load({ wasmBinary:readFileSync(require.resolve('ammojs3/dist/ammo.wasm.wasm')) });
  sim = new SkiSimulation(ammo);
});
test.beforeEach(() => sim.reset(0));

test('articulated body travels downhill on actual ski contacts and resets at every spawn', () => {
  expect(sim.bodies.size).toBe(17);
  expect(sim.links.length).toBe(16);
  const contacts = { left: 0, right: 0 };
  for (let i=0;i<420;i++) {
    sim.step(neutral);
    if (sim.contacts.leftSki.length) contacts.left++;
    if (sim.contacts.rightSki.length) contacts.right++;
  }
  expect(sim.position().z).toBeGreaterThan(4);
  expect(contacts.left).toBeGreaterThan(60);
  expect(contacts.right).toBeGreaterThan(60);
  expect(sim.position().y-heightAt(sim.position().x,sim.position().z)).toBeGreaterThan(.61);
  for (const [i,spawn] of SPAWNS.entries()) {
    sim.reset(i);
    expect(sim.position().z).toBeCloseTo(spawn.z,3);
    expect(sim.ticks).toBe(0);
    expect([...sim.bodies.keys()].every(name=>sim.velocity(name).length()===0)).toBe(true);
  }
});

test('opposing controls actuate the waist and hip separately', () => {
  for (const steer of [-1,1]) {
    sim.reset(0);
    run(140);
    run(100,{ steer,twist:-steer,lean:.15 });
    const waist = sim.links.find(link=>link.config.name==='waist')!;
    const hip = sim.links.find(link=>link.config.name==='leftHip')!;
    expect(waist.target[1]*hip.target[1]).toBeLessThan(0);
    expect(sim.relative(waist.config).transformVector(Vec3.BACK).x*steer).toBeGreaterThan(.12);
    const skiRelative = sim.rotation('pelvis').invert().mul(sim.rotation('leftSki'));
    expect(skiRelative.transformVector(Vec3.BACK).x*steer).toBeLessThan(-.12);
    expect(sim.rotation('leftSki').transformVector(Vec3.BACK).x*steer).toBeLessThan(-.12);
    expect(sim.velocity().normalize().x*steer).toBeLessThan(-.08);
    expect(sim.stance).toBe('forward');
  }
});

test('Space holds physical knee compression, then release drives extension and a real takeoff', () => {
  const knee = sim.links.find(link=>link.config.name==='leftKnee')!;
  run(100);
  const kneeBefore = sim.relative(knee.config).getEulerAngles().x;
  let touched = 0;
  for (let i=0;i<65;i++) {
    sim.step({ ...neutral,jump:true });
    expect(sim.jumpDrive.extension).toBe(0);
    if (sim.grounded) touched++;
  }
  expect(sim.jumpDrive.phase).toBe('compressed');
  expect(touched).toBeGreaterThan(57);
  expect(sim.relative(knee.config).getEulerAngles().x-kneeBefore).toBeGreaterThan(14);

  const p = sim.centerOfMass();
  let airborne = 0, rise = 0, extended = false, landed = false;
  for (let i=0;i<155;i++) {
    sim.step({ ...neutral,twist:.23,steer:-.16 });
    extended ||= sim.jumpDrive.extension > 0;
    if (sim.jumpDrive.phase === 'airborne') {
      airborne++;
      expect(sim.jumpDrive.extension).toBe(0);
    }
    landed ||= sim.jumpDrive.phase === 'landing recovery';
    rise = Math.max(rise,sim.centerOfMass().y-p.y);
  }
  expect(extended).toBe(true);
  expect(airborne*STEP).toBeGreaterThan(.075);
  expect(rise).toBeGreaterThan(.07);
  expect(sim.centerOfMass().z-p.z).toBeGreaterThan(.75);
  expect(landed).toBe(true);
});

test('default balance supports a descent over the first two jumps', () => {
  let upright = 0, touched = 0, aired = 0, crossed = 0;
  for (let i=0;i<1650 && sim.position().z<65;i++) {
    sim.step(neutral);
    const p = sim.position();
    if (p.y-heightAt(p.x,p.z)>.62) upright++;
    if (sim.grounded) {
      touched++;
      const across = sim.rotation('pelvis').transformVector(Vec3.RIGHT);
      for (const z of [-.68,.75]) {
        const tip = (ski: string) => sim.rotation(ski).transformVector(new Vec3(0,0,z)).add(sim.position(ski));
        if (tip('leftSki').sub(tip('rightSki')).dot(across)<0) crossed++;
      }
    }
    else if (p.z>20 && p.z<34) aired++;
  }
  expect(sim.position().z).toBeGreaterThanOrEqual(65);
  expect(upright/sim.ticks).toBeGreaterThan(.86);
  expect(touched/sim.ticks).toBeGreaterThan(.60);
  expect(aired).toBeGreaterThan(1);
  expect(crossed/touched).toBeLessThan(.015);
});

test('the rig can fall when balance assistance is disabled', () => {
  const assistance = sim.settings.balance;
  sim.settings.balance = 0;
  try {
    let bodyHit = false;
    for (let i=0;i<500;i++) {
      sim.step({ ...neutral,lean:1,twist:.55 });
      bodyHit ||= sim.contacts.torso.length>0 || sim.contacts.head.length>0;
    }
    expect(bodyHit).toBe(true);
  } finally {
    sim.settings.balance = assistance;
  }
});


test('left and right steering bend the velocity gradually and release preserves momentum', () => {
  run(155);
  const neutralOrigin = sim.position();
  run(240);
  const neutralDrift = sim.position().x-neutralOrigin.x;
  for (const side of [-1,1]) {
    sim.reset(0);
    run(155);
    const initial = sim.position();
    let previous = sim.velocity().normalize(), largestBend = 0;
    for (let i=0;i<240;i++) {
      sim.step({...neutral,steer:side*.65});
      const direction = sim.velocity().normalize();
      largestBend = Math.max(largestBend,Math.acos(Math.max(-1,Math.min(1,previous.dot(direction)))));
      previous = direction;
    }
    const moving = sim.velocity();
    const lateral = sim.position().x-initial.x;
    expect(lateral*side).toBeLessThan(-.35);
    expect((lateral-neutralDrift)*side).toBeLessThan(-.75);
    expect(sim.position().z-initial.z).toBeGreaterThan(4);
    expect(largestBend).toBeLessThan(.32);
    run(12);
    expect(moving.normalize().dot(sim.velocity().normalize())).toBeGreaterThan(.94);
  }
});

test('pressure and arrow inputs operate the hip, waist and real arm bodies together',()=>{
  run(95);
  const joint = (name: string) => sim.links.find(link=>link.config.name===name)!;
  const hip = joint('leftHip'), shoulder = joint('leftShoulder'), elbow = joint('leftElbow');
  const before = sim.relative(shoulder.config).transformVector(Vec3.DOWN);
  const beforeElbow = sim.relative(elbow.config).transformVector(Vec3.DOWN);
  run(65,{pressure:1,steer:.65,lean:.52,twist:-.9});
  expect(sim.jumpDrive.phase).toBe('neutral');
  expect(hip.target[0]-hip.config.rest[0]).toBeGreaterThan(6);
  expect(joint('waist').target[0]-joint('waist').config.rest[0]).toBeGreaterThan(9);
  expect(sim.relative(shoulder.config).transformVector(Vec3.DOWN).x-before.x).toBeGreaterThan(.15);
  expect(sim.relative(elbow.config).transformVector(Vec3.DOWN).distance(beforeElbow)).toBeGreaterThan(.12);
  expect(sim.commands.pressure).toBeGreaterThan(.9);
  run(48,{pressure:-1});
  expect(hip.target[0]-hip.config.rest[0]).toBeLessThan(-6);
});

test('air controls still actuate joints and the independent correction is bounded and can be disabled',()=>{
  const assistance = sim.settings.airAssistance;
  const cap = sim.settings.correctionTorque;
  sim.settings.correctionTorque = 6;
  try {
    for (const help of [0,.25]) {
      sim.settings.airAssistance = help;
      sim.reset(0);
      run(105);
      run(65,{jump:true});
      let correction = 0, air = 0, arm = 0, skiMotor = 0;
      for (let i=0;i<150;i++) {
        sim.step({...neutral,steer:.6,twist:-.8,lean:.36,jump:i>55 && i<69});
        if (sim.grounded || sim.jumpDrive.phase!=='airborne') continue;
        air++;
        expect(sim.jumpDrive.extension).toBe(0);
        correction = Math.max(correction,sim.airCorrection.length());
        arm = Math.max(arm,sim.links.find(link=>link.config.name==='leftShoulder')!.torque.length());
        skiMotor = Math.max(skiMotor,sim.skiDrive[0].length());
      }
      expect(air).toBeGreaterThan(12);
      expect(arm).toBeGreaterThan(2);
      expect(skiMotor).toBeGreaterThan(2);
      if (help===0) expect(correction).toBe(0);
      else {
        expect(correction).toBeGreaterThan(.05);
        expect(correction).toBeLessThanOrEqual(6*help+.0001);
      }
    }
  } finally {
    sim.settings.airAssistance = assistance;
    sim.settings.correctionTorque = cap;
  }
});

test('reset during a held charge clears joint commands, contacts and assistance',()=>{
  run(100);
  run(55,{jump:true,steer:.7,twist:-.65});
  expect(sim.jumpDrive.compression).toBeGreaterThan(.8);
  sim.reset(1);
  expect(sim.jumpDrive.phase).toBe('neutral');
  expect(sim.jumpDrive.extension).toBe(0);
  expect(sim.jumpDrive.compression).toBe(0);
  expect(sim.commands).toEqual(neutral);
  expect(sim.airCorrection.length()).toBe(0);
  expect(sim.grounded).toBe(false);
  expect(sim.links.every(link=>link.torque.length()===0)).toBe(true);
  run(100);
  expect(sim.jumpDrive.phase).toBe('neutral');
});

// Seed an airborne impact as a test fixture, then let Bullet resolve the contact.
function startLanding(yaw: number, roll: number, speed: number, lift = .77, spin = 0) {
  sim.reset(0);
  const turn = new Quat().setFromAxisAngle(new Vec3(0,1,.215).normalize(),yaw);
  turn.mul(new Quat().setFromEulerAngles(roll,0,0));
  const pivot = sim.position(), offset = new ammo.btVector3(0,0,0);
  const velocity = new ammo.btVector3(0,-1,speed);
  const angular = new ammo.btVector3(spin,0,0);
  const center = sim.centerOfMass().sub(pivot);
  const q = new ammo.btQuaternion();
  const t = new ammo.btTransform();
  for (const [name,body] of sim.bodies) {
    const local = sim.position(name).sub(pivot);
    const p = turn.transformVector(local).add(pivot);
    offset.setValue(p.x,p.y+lift,p.z);
    const rot = turn.clone().mul(sim.rotation(name));
    q.setValue(rot.x,rot.y,rot.z,rot.w);
    t.setIdentity(); t.setOrigin(offset); t.setRotation(q);
    body.setCenterOfMassTransform(t);
    body.getMotionState().setWorldTransform(t);
    const radius = turn.transformVector(local.sub(center));
    velocity.setValue(0,-1-spin*radius.z,speed+spin*radius.y);
    body.setLinearVelocity(velocity);
    body.setAngularVelocity(angular);
    sim.world.updateSingleAabb(body);
  }
  [offset,velocity,angular,q,t].forEach(value=>ammo.destroy(value));
}

test('ordinary takeoff settles into a supported relative pose before touchdown', () => {
  const ankles = sim.links.filter(link=>link.config.name.endsWith('Ankle'));
  run(144);
  run(65,{jump:true});
  expect(sim.riderState).toBe('compressing');
  let popping = false, landing = false, airborne = 0, consecutive = 0;
  let worstSkew = 0, worstAnklePitchError = 0;
  for (let tick=0;tick<140;tick++) {
    sim.step(neutral);
    popping ||= sim.riderState==='popping';
    landing ||= sim.riderState==='landing';
    if (landing) break;
    consecutive = sim.riderState==='airborne controlled' && !sim.grounded ? consecutive+1 : 0;
    if (consecutive < 12) continue;
    airborne++;
    expect(sim.muscleActivity).toBe(1);
    const left = sim.rotation('leftSki').transformVector(Vec3.BACK);
    const right = sim.rotation('rightSki').transformVector(Vec3.BACK);
    const skew = Math.acos(Math.min(1,left.dot(right)))*180/Math.PI;
    worstSkew = Math.max(worstSkew,skew);
    for (const ankle of ankles) {
      const pitch = sim.relative(ankle.config).getEulerAngles().x;
      worstAnklePitchError = Math.max(worstAnklePitchError,Math.abs(pitch-ankle.target[0]));
    }
  }
  expect(popping).toBe(true);
  expect(landing).toBe(true);
  expect(airborne).toBeGreaterThan(27);
  expect(worstSkew).toBeLessThan(16);
  expect(worstAnklePitchError).toBeLessThan(33);
});

test('a rotating skier keeps all major joints active through inversion', () => {
  startLanding(0,0,3,6,6.2);
  const byName = (name:string)=>sim.links.find(link=>link.config.name===name)!;
  const joints = ['waist','neck','leftHip','leftKnee','leftAnkle','leftShoulder','leftElbow'].map(byName);
  const active = joints.map(()=>0);
  let inverted = 0, mostInverted = 1, seenPose = false;
  const before = sim.momentum().angular.x;
  for (let tick=0;tick<92;tick++) {
    sim.step({...neutral,twist:.63,steer:-.52,pressure:.52,lean:.22});
    expect(sim.riderState).toBe('airborne controlled');
    expect(sim.muscleActivity).toBe(1);
    expect(sim.grounded).toBe(false);
    const up = sim.rotation('pelvis').transformVector(Vec3.UP).y;
    mostInverted = Math.min(mostInverted,up);
    if (up>-.50) continue;
    inverted++;
    for (const [index,{torque}] of joints.entries()) active[index] = Math.max(active[index],torque.length());
    const waist = sim.relative(byName('waist').config).getEulerAngles();
    const knee = sim.relative(byName('leftKnee').config).getEulerAngles();
    seenPose ||= waist.y < -19 && knee.x > 26 && knee.x < 67;
  }
  expect(mostInverted).toBeLessThan(-.80);
  expect(inverted).toBeGreaterThan(14);
  expect(Math.min(...active)).toBeGreaterThan(.1);
  expect(seenPose).toBe(true);
  expect(Math.abs(sim.momentum().angular.x-before)).toBeLessThan(3.5);
});

test('a brush of the hand during a supported run keeps the muscles engaged', () => {
  run(150);
  expect(sim.stance).toBe('forward');
  // Feed several light contacts through the same contact readout used by the crash detector.
  for (let frame=0;frame<18;frame++) {
    sim.contacts.leftHand.push({point:sim.position('leftHand'),normal:new Vec3(0,1,0),impulse:.45});
    sim.step(neutral);
    expect(sim.riderState).toBe('grounded');
    expect(sim.muscleActivity).toBe(1);
  }
});

test('forward and switch landings keep the actual travel direction', () => {
  for (const yaw of [0,180]) {
    startLanding(yaw,0,5);
    const desired = yaw===0 ? 'forward' : 'switch';
    const sign = yaw===0 ? 1 : -1;
    let riding = 0;
    for (let i=0;i<330;i++) {
      sim.step(neutral);
      if (sim.stance === desired) riding++;
      if (i>100) {
        expect(sim.rotation('leftSki').transformVector(Vec3.BACK).z*sign).toBeGreaterThan(.47);
        expect(sim.velocity().z).toBeGreaterThan(2.4);
      }
    }
    expect(riding).toBeGreaterThan(145);
    expect(sim.position().z).toBeGreaterThan(13);
  }
});

test('a sideways landing can fall and an upper-body impact stays down until reset', () => {
  for (const [yaw,roll,speed] of [[90,0,8],[20,115,5]]) {
    startLanding(yaw,roll,speed);
    let hit = false, fallen = false, sideways = false;
    const spawn = sim.spawn;
    for (let i=0;i<470;i++) {
      sim.step({...neutral,steer:i>235?.7:0,jump:i>280&&i<325});
      if (sim.stance==='sideways') sideways = true;
      if (sim.stance==='fallen' && !fallen) {
        expect(sim.riderState).toBe('crashed');
        expect(sim.muscleActivity).toBeGreaterThan(.7);
        fallen = true;
      }
      if (fallen) expect(sim.stance).toBe('fallen');
      hit ||= sim.contacts.head.length>0 || sim.contacts.torso.length>0;
    }
    expect(sideways).toBe(true);
    expect(hit).toBe(true);
    expect(fallen).toBe(true);
    expect(sim.position().y-heightAt(sim.position().x,sim.position().z)).toBeLessThan(.52);
    expect(sim.spawn).toBe(spawn);
    expect(sim.ticks).toBe(470);
    expect(sim.jumpDrive.extension).toBe(0);
    expect(sim.muscleActivity).toBeLessThan(.075);
    sim.reset(spawn);
    expect(sim.muscleActivity).toBe(1);
  }
});

test('forward and backward butters shift physical contact and unload the opposite end', () => {
  for (const pressure of [1,-1]) {
    sim.reset(0);
    run(170);
    let samples = 0, contactPosition = 0, mostLift = 0;
    for (let i=0;i<165;i++) {
      sim.step({...neutral,pressure,steer:.10,twist:-.12});
      if (i<28) continue;
      expect(sim.stance).toBe('forward');
      const rotation = sim.rotation('leftSki'), center = sim.position('leftSki');
      const end = rotation.transformVector(new Vec3(0,0,-pressure*.76)).add(center);
      const loadedEnd = rotation.transformVector(new Vec3(0,0,pressure*.76)).add(center);
      const difference = end.y-heightAt(end.x,end.z)-(loadedEnd.y-heightAt(loadedEnd.x,loadedEnd.z));
      mostLift = Math.max(mostLift,difference);
      const inverse = rotation.clone().invert();
      for (const contact of sim.contacts.leftSki) {
        contactPosition += inverse.transformVector(contact.point.clone().sub(center)).z*contact.impulse;
        samples += contact.impulse;
      }
    }
    expect(samples).toBeGreaterThan(1);
    expect(pressure*contactPosition/samples).toBeGreaterThan(.13);
    expect(mostLift, `Butter direction ${pressure}`).toBeGreaterThan(.030);
    run(50);
    expect(Math.abs(sim.commands.pressure)).toBeLessThan(.04);
  }
});


test('upper-body input redistributes physical angular momentum in free flight', () => {
  const verticalMomentum = () => {
    const center = sim.centerOfMass();
    let momentum = 0;
    for (const [name,body] of sim.bodies) {
      const rotation = sim.rotation(name);
      const omega = rotation.clone().invert().transformVector(sim.angular(name));
      const inertia = vector(body.getInvInertiaDiagLocal());
      const spin = rotation.transformVector(new Vec3(omega.x/inertia.x,omega.y/inertia.y,omega.z/inertia.z));
      const offset = sim.position(name).sub(center);
      momentum += spin.y+new Vec3().cross(offset,sim.velocity(name).mulScalar(body.getMass())).y;
    }
    return momentum;
  };
  for (const twist of [-1,1]) {
    startLanding(0,0,3);
    const momentum = verticalMomentum();
    const heading = () => sim.rotation('torso').transformVector(Vec3.BACK).x;
    const initial = heading();
    run(20,{twist,steer:-twist*.45});
    expect(sim.grounded).toBe(false);
    expect((heading()-initial)*twist).toBeLessThan(-.12);
    expect(Math.abs(verticalMomentum()-momentum)).toBeLessThan(1.2);
  }
});


test('upper-body winding reaches asymmetrically and unwinds through the actual arm bodies', () => {
  run(125);
  const shoulder = sim.links.find(link=>link.config.name==='leftShoulder')!;
  const back = sim.links.find(link=>link.config.name==='rightShoulder')!;
  const left = () => sim.relative(shoulder.config).transformVector(Vec3.DOWN);
  const right = () => sim.relative(back.config).transformVector(Vec3.DOWN);
  const neutralReach = left().x;
  run(53,{twist:-1,steer:.55});
  const held = left();
  expect(held.x-neutralReach).toBeGreaterThan(.19);
  expect(Math.abs(held.z-right().z)).toBeGreaterThan(.21);
  const wound = sim.upperPose.wind;
  run(1,{steer:.55});
  expect(Math.abs(sim.upperPose.wind)).toBeGreaterThan(Math.abs(wound)*.85);
  expect(left().distance(held)).toBeLessThan(.12);
  run(59,{twist:1,steer:.55});
  expect(sim.upperPose.wind).toBeGreaterThan(.8);
  expect(left().distance(held)).toBeGreaterThan(.18);
});

test('the arms move early, reverse quickly, and settle on release', () => {
  run(140);
  const shoulder = sim.links.find(link=>link.config.name==='leftShoulder')!;
  const arm = () => sim.relative(shoulder.config).transformVector(Vec3.DOWN);
  const before = arm();
  run(20,{twist:1});
  const motion = Math.acos(Math.min(1,before.dot(arm())))*180/Math.PI;
  expect(motion).toBeGreaterThan(11);
  run(45,{twist:1});
  const wound = arm();
  run(25,{twist:-1});
  expect(arm().distance(wound)).toBeGreaterThan(.55);
  run(55,{twist:-1});
  run(30);
  expect(arm().distance(before)).toBeLessThan(.34);
  run(90);
  let residualSwing = 0;
  for (let tick=0;tick<76;tick++) {
    sim.step(neutral);
    residualSwing = Math.max(residualSwing,arm().distance(before));
  }
  expect(residualSwing).toBeLessThan(.26);
});

// Compare the simulated hands in torso space, independent of pitch, roll and camera angle.
function handSeparation() {
  const span = sim.position('leftHand').sub(sim.position('rightHand'));
  return sim.rotation('torso').invert().transformVector(span);
}

test('loaded arms hold a wide balance reach and sweep to opposite sides without losing mass', () => {
  for (const side of ['left','right']) {
    const mass = (part: string) => sim.bodies.get(side+part)!.getMass();
    expect(mass('UpperArm')+mass('Forearm')+mass('Hand')).toBeCloseTo(3.36);
  }
  for (const twist of [-1,0,1]) {
    sim.reset(0);
    run(145);
    const input = { ...neutral, twist, lean:twist===0 ? 1 : 0 };
    const rest = handSeparation().length();
    run(65,input);
    const spans = [];
    for (let tick=0;tick<120;tick++) {
      sim.step(input);
      const hands = handSeparation();
      spans.push(hands.length());
      expect(Math.abs(hands.y)).toBeLessThan(.15);
      if (twist) expect(twist*hands.z).toBeGreaterThan(.5);
    }
    expect(Math.min(...spans)).toBeGreaterThan(Math.max(1.35,rest+.6));
    expect(Math.max(...spans)-Math.min(...spans)).toBeLessThan(.12);
  }
});

test('the turning hand sweeps behind the skier within half a second and holds the reach', () => {
  for (const twist of [-1,1]) {
    sim.reset(0);
    run(145);
    const side = twist>0 ? 'right' : 'left';
    const { config } = sim.links.find(link=>link.config.name===side+'Shoulder')!;
    const reach = () => {
      const pivot = sim.rotation('torso').transformVector(new Vec3(...config.a)).add(sim.position('torso'));
      return sim.rotation('pelvis').invert().transformVector(sim.position(side+'Hand').sub(pivot));
    };
    run(15,{twist});
    expect(reach().y).toBeLessThan(-.3);
    run(45,{twist});
    for (let i=0;i<90;i++) {
      const hand = reach();
      expect(hand.z).toBeLessThan(-.55);
      expect(Math.abs(hand.x)).toBeLessThan(.14);
      expect(Math.abs(hand.y)).toBeLessThan(.16);
      sim.step({...neutral,twist});
    }
  }
});

test('butter pressure and diagonal leans bank the arms in both directions', () => {
  for (const twist of [-1,1]) {
    for (const [pressure,lean] of [[1,0],[-1,0],[0,1]]) {
      sim.reset(0);
      run(145);
      run(85,{twist,pressure,lean});
      expect(sim.grounded).toBe(true);
      const hands = handSeparation();
      expect(hands.length()).toBeGreaterThan(1.3);
      expect(hands.y*twist*(pressure || lean)).toBeGreaterThan(.3);
    }
  }
});

test('strong shoulder and elbow tuning stays bounded through a sustained reach', () => {
  const initial = { ...sim.settings };
  const arms = sim.links.filter(link=>/Shoulder|Elbow/.test(link.config.name));
  try {
    Object.assign(sim.settings,{ arms:1.65, shoulders:1.65, upperDamping:1.65, shoulderDamping:1.65, elbowDamping:1.65 });
    run(145);
    run(65,{twist:1});
    let peakRate = 0, peakFraction = 0;
    for (let tick=0;tick<120;tick++) {
      sim.step({...neutral,twist:1});
      for (const link of arms) {
        peakRate = Math.max(peakRate,sim.angular(link.config.child).length());
        peakFraction = Math.max(peakFraction,link.torque.length()/link.maxTorque);
      }
    }
    expect(peakRate).toBeLessThan(6);
    expect(peakFraction).toBeLessThan(1);
    expect(handSeparation().length()).toBeGreaterThan(1.35);
  } finally {
    Object.assign(sim.settings,initial);
  }
});

test('alternating torso wind-ups keep both skis tracking downhill', () => {
  const degrees = 180/Math.PI;
  const waist = sim.links.find(link=>link.config.name==='waist')!;
  const shoulders = sim.links.filter(link=>link.config.name.endsWith('Shoulder'));
  const skis = ['leftSki','rightSki'];
  const heading = (direction:Vec3) => Math.atan2(direction.x,direction.z)*degrees;
  const lean = (angle:Vec3) => Math.acos(Math.min(1,Math.max(-1,angle.dot(Vec3.DOWN))))*degrees;
  for (const firstTurn of [-1,1]) {
    sim.reset(0);
    run(140);
    for (const {config} of shoulders) {
      const lift = lean(sim.relative(config).transformVector(Vec3.DOWN));
      expect(lift).toBeGreaterThan(14);
      expect(lift).toBeLessThan(30);
    }
    const start = sim.position();
    const maxArmLift = [0,0];
    let maxSkiYaw = 0, sumSkiYaw = 0, maxTravelYaw = 0, maxTorsoYaw = 0, crossings = 0;
    let worstShoulderGap = 0;
    for (let tick=0;tick<390;tick++) {
      const twist = Math.floor(tick/65)%2===0 ? firstTurn : -firstTurn;
      sim.step({...neutral,twist});
      expect(sim.stance).toBe('forward');
      expect(Math.abs(sim.requestedSkiYaw)).toBe(0);
      maxTravelYaw = Math.max(maxTravelYaw,Math.abs(heading(sim.velocity())));
      maxTorsoYaw = Math.max(maxTorsoYaw,Math.abs(sim.relative(waist.config).getEulerAngles().y));
      for (const name of skis) {
        const yaw = Math.abs(heading(sim.rotation(name).transformVector(Vec3.BACK)));
        maxSkiYaw = Math.max(maxSkiYaw,yaw);
        sumSkiYaw += yaw;
      }
      for (const [i,{config}] of shoulders.entries()) {
        maxArmLift[i] = Math.max(maxArmLift[i],lean(sim.relative(config).transformVector(Vec3.DOWN)));
        const a = sim.rotation(config.parent).transformVector(new Vec3(...config.a)).add(sim.position(config.parent));
        const b = sim.rotation(config.child).transformVector(new Vec3(...config.b)).add(sim.position(config.child));
        worstShoulderGap = Math.max(worstShoulderGap,a.distance(b));
      }
      const across = sim.rotation('pelvis').transformVector(Vec3.RIGHT);
      for (const end of [-.68,.75]) {
        const [left,right] = skis.map(name=>sim.rotation(name).transformVector(new Vec3(0,0,end)).add(sim.position(name)));
        if (left.sub(right).dot(across)<0) crossings++;
      }
    }
    expect(sim.position().z-start.z).toBeGreaterThan(12);
    expect(maxSkiYaw).toBeLessThan(16);
    expect(sumSkiYaw/(390*skis.length)).toBeLessThan(5.5);
    expect(maxTravelYaw).toBeLessThan(8);
    expect(Math.abs(sim.position().x-start.x)).toBeLessThan(.55);
    expect(maxTorsoYaw).toBeGreaterThan(45);
    expect(maxTorsoYaw).toBeLessThan(65);
    expect(Math.min(...maxArmLift)).toBeGreaterThan(75);
    expect(Math.max(...maxArmLift)).toBeLessThan(97);
    expect(worstShoulderGap).toBeLessThan(.035);
    expect(crossings).toBe(0);
  }
});

test('a straight pop on the slope and over a lip keeps an active stance through touchdown', () => {
  for (const start of [145,515]) {
    sim.reset(0);
    run(start);
    run(70,{jump:true});
    let flight = 0;
    for (let i=0;i<240;i++) {
      sim.step(neutral);
      if (sim.grounded && flight) break;
      if (sim.grounded) continue;
      flight++;
      expect(sim.muscleActivity).toBe(1);
      expect(sim.stance).not.toBe('fallen');
      expect(sim.rotation('torso').transformVector(Vec3.UP).y).toBeGreaterThan(.6);
      expect(sim.position('leftSki').distance(sim.position('rightSki'))).toBeLessThan(.55);
      expect(Math.abs(sim.rotation('leftSki').transformVector(Vec3.BACK).y)).toBeLessThan(.55);
    }
    expect(flight).toBeGreaterThan(start===145 ? 40 : 100);
    expect(sim.grounded).toBe(true);
    run(120);
    expect(sim.stance).toBe('forward');
  }
});

test('a braced reversal carries arm momentum into the air and can land in switch', () => {
  const takeoff = (twist:number, earlyReversal:number, extension = 1) => {
    sim.reset(0);
    sim.settings.armExtension = extension;
    run(145);
    run(70,{twist,jump:true});
    expect(sim.grounded).toBe(true);
    expect(sim.jumpDrive.phase).toBe('compressed');
    expect(sim.jumpDrive.extension).toBe(0);
    expect(sim.upperPose.wind*twist).toBeGreaterThan(.94);
    run(earlyReversal,{twist:-twist,jump:true});
    let launch: number | undefined, travel = 0, previous = 0;
    for (let tick=0;tick<150;tick++) {
      sim.step({...neutral,twist:tick<26 ? -twist : 0});
      if (sim.grounded && launch!==undefined) break;
      if (sim.grounded || sim.jumpDrive.phase!=='airborne') continue;
      const direction = sim.rotation('leftSki').transformVector(Vec3.BACK);
      const yaw = Math.atan2(direction.x,direction.z);
      const momentum = sim.momentum().angular.y;
      if (launch===undefined) {
        launch = momentum;
        previous = yaw;
      }
      expect(sim.riderState).toBe('airborne controlled');
      expect(sim.muscleActivity).toBe(1);
      expect(Math.abs(momentum-launch)).toBeLessThan(3);
      travel += Math.atan2(Math.sin(yaw-previous),Math.cos(yaw-previous));
      previous = yaw;
    }
    if (launch===undefined) throw new Error('Charged release did not lead to free flight');
    expect(sim.grounded).toBe(true);
    run(120);
    return { spin:launch*twist, degrees:travel*twist*180/Math.PI, stance:sim.stance };
  };
  const saved = sim.settings.armExtension;
  try {
    for (const direction of [-1,1]) {
      const late = takeoff(direction,0);
      const tucked = takeoff(direction,20,0);
      const loaded = takeoff(direction,20);
      expect(loaded.spin).toBeGreaterThan(late.spin+5);
      expect(loaded.spin).toBeGreaterThan(tucked.spin+4);
      expect(loaded.degrees).toBeGreaterThan(130);
      expect(loaded.degrees).toBeGreaterThan(tucked.degrees+20);
      expect(loaded.stance).toBe('switch');
    }
  } finally {
    sim.settings.armExtension = saved;
  }
});

test('three real contact regions split load and traction never pushes in the direction of slip', () => {
  const ski = new SkiContact();
  const contacts = [
    { point:new Vec3(0,0,.75),normal:new Vec3(0,1,0),impulse:.30 },
    { point:new Vec3(0,0,.03),normal:new Vec3(0,1,0),impulse:.55 },
    { point:new Vec3(0,0,-.68),normal:new Vec3(0,1,0),impulse:.18 },
  ];
  ski.sample(contacts,Vec3.ZERO,Quat.IDENTITY,STEP);
  const speed = new Vec3(2,0,7), angular = new Vec3(0,.6,0);
  const applied: number[] = [];
  ski.apply(Vec3.ZERO,Quat.IDENTITY,speed,angular,1,1,(force,lever)=>{
    applied.push(lever.z);
    expect(force.dot(speed.clone().add(new Vec3().cross(angular,lever)))).toBeLessThan(0);
  });
  expect(applied).toHaveLength(3);
  expect(ski.pressure.map(Math.round)).toEqual([36,66,22]);
  const yawDrag = ski.yawDrag(angular,1,1);
  expect(yawDrag.dot(angular)).toBeLessThan(0);
  expect(yawDrag.length()).toBeLessThanOrEqual(ski.load*.55);
  expect(ski.yawDrag(angular,1,0).length()).toBe(0);
  ski.sample([],Vec3.ZERO,Quat.IDENTITY,STEP);
  expect(ski.load).toBe(0);
  expect(ski.yawDrag(angular,1,1).length()).toBe(0);
  ski.apply(Vec3.ZERO,Quat.IDENTITY,speed,angular,1,1,()=>{ throw new Error('A ski in air has no ground traction'); });
});

test('the butter runout starts on a near-flat section', () => {
  const { z } = SPAWNS[3];
  expect(Math.abs(heightAt(0,z+2)-heightAt(0,z-2))/4).toBeLessThan(.03);
});
