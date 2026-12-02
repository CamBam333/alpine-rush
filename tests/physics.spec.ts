import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Vec3 } from 'playcanvas';
import type { Bullet } from '../src/ammo';
import { SkiSimulation, neutral, STEP, type Commands } from '../src/physics';
import { SPAWNS, heightAt } from '../src/terrain';

const require = createRequire(import.meta.url);
let sim: SkiSimulation;
const run = (steps: number, input: Partial<Commands> = {}) => {
  for (let i=0;i<steps;i++) sim.step({ ...neutral,...input });
};
test.beforeAll(async () => {
  const load = require('ammojs3/dist/ammo.wasm.js') as (arg: { wasmBinary: Buffer })=>Promise<Bullet>;
  sim = new SkiSimulation(await load({ wasmBinary:readFileSync(require.resolve('ammojs3/dist/ammo.wasm.wasm')) }));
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
    run(80);
    run(70,{ steer,twist:-steer,lean:.35 });
    const waist = sim.links.find(link=>link.config.name==='waist')!;
    const hip = sim.links.find(link=>link.config.name==='leftHip')!;
    expect(waist.target[1]*hip.target[1]).toBeLessThan(0);
    expect(sim.relative(waist.config).transformVector(Vec3.BACK).x*steer).toBeGreaterThan(.12);
    const skiRelative = sim.rotation('pelvis').invert().mul(sim.rotation('leftSki'));
    expect(skiRelative.transformVector(Vec3.BACK).x*steer).toBeLessThan(-.12);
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
  for (const side of [-1,1]) {
    sim.reset(0);
    run(155);
    const initial = sim.position();
    let previous = sim.velocity().normalize(), largestBend = 0;
    for (let i=0;i<240;i++) {
      sim.step({...neutral,steer:side*.65,pressure:side*.25});
      const direction = sim.velocity().normalize();
      largestBend = Math.max(largestBend,Math.acos(Math.max(-1,Math.min(1,previous.dot(direction)))));
      previous = direction;
    }
    const moving = sim.velocity();
    expect((sim.position().x-initial.x)*side).toBeLessThan(-.6);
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
