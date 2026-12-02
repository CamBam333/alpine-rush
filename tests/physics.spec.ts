import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Vec3 } from 'playcanvas';
import type { Bullet } from '../src/ammo';
import { SkiSimulation, neutral, STEP } from '../src/physics';
import { SPAWNS, heightAt } from '../src/terrain';

const require = createRequire(import.meta.url);
let sim: SkiSimulation;
const run = (steps: number, input = {}) => {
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

test('compress and extend alter physical knee articulation', () => {
  const knee = sim.links.find(link=>link.config.name==='leftKnee')!;
  run(80,{extend:-1});
  const crouched = sim.relative(knee.config).getEulerAngles().x;
  run(80,{extend:1});
  expect(crouched - sim.relative(knee.config).getEulerAngles().x).toBeGreaterThan(12);
});

test('grounded pop produces an airborne interval while retaining downhill momentum', () => {
  run(110);
  expect(sim.grounded).toBe(true);
  sim.jump();
  let airborne = 0, rise = 0;
  const p = sim.centerOfMass();
  for (let i=0;i<100;i++) {
    sim.step({...neutral,twist:.4,steer:-.2});
    if (!sim.grounded) airborne++;
    rise = Math.max(rise,sim.centerOfMass().y-p.y);
  }
  expect(airborne*STEP).toBeGreaterThan(.075);
  expect(rise).toBeGreaterThan(.07);
  expect(sim.centerOfMass().z-p.z).toBeGreaterThan(.75);
  expect(sim.grounded).toBe(true);
});

test('default balance supports a descent over the first two jumps', () => {
  let upright = 0, touched = 0, aired = 0;
  for (let i=0;i<1650 && sim.position().z<65;i++) {
    sim.step(neutral);
    const p = sim.position();
    if (p.y-heightAt(p.x,p.z)>.62) upright++;
    if (sim.grounded) touched++;
    else if (p.z>20 && p.z<34) aired++;
  }
  expect(sim.position().z).toBeGreaterThanOrEqual(65);
  expect(upright/sim.ticks).toBeGreaterThan(.86);
  expect(touched/sim.ticks).toBeGreaterThan(.60);
  expect(aired).toBeGreaterThan(1);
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
