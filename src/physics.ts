import { Quat, Vec3 } from 'playcanvas';
import type Ammo from 'ammojs3';
import type { Bullet } from './ammo';
import { joints, parts, skiSections, type JointConfig, type Triple } from './rig';
import { JumpDrive } from './jump';
import { SkiContact, type SnowContact } from './snow-contact';
import { UpperBodyPose } from './upper-pose';
import { defaults } from './tuning';
import { clamp, heightAt, makeTerrain, SPAWNS, TERRAIN } from './terrain';

export const STEP = 1 / 120;
const DEG = Math.PI / 180;
const COLLISION_TERRAIN = 1, COLLISION_RIG = 2, COLLISION_SKIS = 4;
const SKIS = ['leftSki','rightSki'] as const;
const analogKeys = ['pressure','steer','lean','twist'] as const;
const wrap = (angle: number) => Math.atan2(Math.sin(angle),Math.cos(angle));

export type Stance = 'airborne' | 'forward' | 'switch' | 'sideways' | 'fallen';
export type RiderState = 'grounded' | 'compressing' | 'popping' | 'airborne controlled' | 'landing' | 'crashed';

export type Commands = { pressure: number; steer: number; lean: number; twist: number; jump: boolean };
export const neutral: Commands = { pressure: 0, steer: 0, lean: 0, twist: 0, jump: false };
type Body = Ammo.btRigidBody;
type Link = {
  config: JointConfig; constraint: Ammo.btGeneric6DofConstraint; target: Triple;
  drive: Vec3; torque: Vec3; maxTorque: number;
};


export function vector(v: Ammo.btVector3) { return new Vec3(v.x(),v.y(),v.z()); }

export class SkiSimulation {
  readonly world: Ammo.btDiscreteDynamicsWorld;
  private readonly dispatcher: Ammo.btCollisionDispatcher;
  private readonly groundPointer: number;
  private readonly scratch: Ammo.btVector3;
  private readonly zero: Ammo.btVector3;
  private readonly contactLever: Ammo.btVector3;
  private readonly lookup = new Map<number,string>();
  readonly bodies = new Map<string, Body>();
  readonly links: Link[] = [];
  private readonly arms: { shoulder: Link; elbow: Link }[];
  readonly contacts: Record<string, SnowContact[]> = {};
  readonly forces = new Map<string, Vec3>();
  readonly skiDrive = [new Vec3(),new Vec3()];
  readonly snow = { leftSki:new SkiContact(), rightSki:new SkiContact() };
  readonly upperPose = new UpperBodyPose();
  requestedSkiYaw = 0;
  readonly settings = { ...defaults };
  readonly commands = { ...neutral };
  ticks = 0;
  spawn = 0;
  readonly jumpDrive = new JumpDrive();
  readonly airCorrection = new Vec3();
  private airBlend = 0;
  private loadedAlignment = 0;
  private landingBlend = 0;
  muscleActivity = 1;
  stance: Stance = 'airborne';
  private stanceTime = 0;
  private crashEvidence = 0;
  private support = 0;
  private switchDemand = 0;

  constructor(private ammo: Bullet) {
    this.scratch = new ammo.btVector3(0,0,0);
    this.zero = new ammo.btVector3(0,0,0);
    this.contactLever = new ammo.btVector3(0,0,0);
    const config = new ammo.btDefaultCollisionConfiguration();
    this.dispatcher = new ammo.btCollisionDispatcher(config);
    this.world = new ammo.btDiscreteDynamicsWorld(this.dispatcher, new ammo.btDbvtBroadphase(),
      new ammo.btSequentialImpulseConstraintSolver(), config);
    this.world.setGravity(this.vec(0,-9.81,0));
    this.world.getSolverInfo().set_m_numIterations(32);
    this.world.getSolverInfo().set_m_splitImpulse(true);

    const { minX, maxX, minZ, maxZ, step } = TERRAIN;
    const width = (maxX - minX) / step + 1, depth = (maxZ - minZ) / step + 1;
    const heights = ammo._malloc(width * depth * 4);
    const terrain = makeTerrain();
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < width * depth; i++) {
      const y = terrain.positions[i*3+1];
      ammo.HEAPF32[(heights >> 2) + i] = y;
      minY = Math.min(minY,y);
      maxY = Math.max(maxY,y);
    }
    const floatType = (ammo as Bullet & { PHY_FLOAT: Ammo.PHY_ScalarType }).PHY_FLOAT;
    const shape = new ammo.btHeightfieldTerrainShape(width,depth,heights,1,minY,maxY,1,floatType,false);
    shape.setLocalScaling(this.vec(step,1,step));
    const ground = this.body(0,shape,COLLISION_TERRAIN,COLLISION_RIG | COLLISION_SKIS,
      new Vec3((minX+maxX)/2,(minY+maxY)/2,(minZ+maxZ)/2));
    ground.setFriction(.62);
    this.groundPointer = ammo.getPointer(ground);

    for (const [name, part] of Object.entries(parts)) {
      const collider = part.shape ? this.skiShape() : new ammo.btBoxShape(this.vec(...part.size.map(x=>x/2) as Triple));
      collider.setMargin(part.shape ? .006 : .008);
      const [group,mask] = this.collisionFilter(name);
      const body = this.body(part.mass,collider,group,mask);
      body.setFriction(part.shape ? 0 : .34);
      body.setCcdMotionThreshold(.06);
      body.setCcdSweptSphereRadius(part.shape ? .022 : .039);
      this.bodies.set(name,body);
      this.lookup.set(ammo.getPointer(body),name);
      this.contacts[name] = [];
      this.forces.set(name,new Vec3());
    }

    for (const config of joints) {
      const a = this.transform(new Vec3(...config.a)), b = this.transform(new Vec3(...config.b));
      const constraint = new ammo.btGeneric6DofConstraint(this.get(config.parent),this.get(config.child),a,b,true);
      constraint.setLinearLowerLimit(this.zero);
      constraint.setLinearUpperLimit(this.zero);
      constraint.setAngularLowerLimit(this.vec(...config.limits.map(x=>-x*DEG) as Triple));
      constraint.setAngularUpperLimit(this.vec(...config.limits.map(x=>x*DEG) as Triple));
      ammo.destroy(a);
      ammo.destroy(b);
      this.links.push({ config,constraint,target:[...config.rest],drive:new Vec3(),torque:new Vec3(),maxTorque:0 });
    }
    this.arms = this.links.filter(link=>link.config.name.endsWith('Shoulder')).map(shoulder=>({
      shoulder, elbow:this.links.find(link=>link.config.parent===shoulder.config.child)!,
    }));
    this.reset();
  }

  private collisionFilter(name: string): [number,number] {
    // Ski hulls can hit the other ski and the snow. The rest of the rig hits the snow only.
    return parts[name].shape ? [COLLISION_SKIS,COLLISION_SKIS | COLLISION_TERRAIN] :
      [COLLISION_RIG,COLLISION_TERRAIN];
  }

  private skiShape() {
    const hull = new this.ammo.btConvexHullShape();
    for (const { z,w,base } of skiSections) {
      for (const sign of [-1,1]) {
        hull.addPoint(this.vec(w*sign,base+.037,z),false);
        hull.addPoint(this.vec(w*.84*sign,base,z),false);
      }
    }
    hull.recalcLocalAabb();
    return hull;
  }

  private vec(x: number,y: number,z: number) { this.scratch.setValue(x,y,z); return this.scratch; }

  private transform(p: Vec3, q = Quat.IDENTITY) {
    const t = new this.ammo.btTransform();
    t.setIdentity();
    t.setOrigin(this.vec(p.x,p.y,p.z));
    const rotation = new this.ammo.btQuaternion(q.x,q.y,q.z,q.w);
    t.setRotation(rotation);
    this.ammo.destroy(rotation);
    return t;
  }

  private body(mass: number,shape: Ammo.btCollisionShape,group: number,mask: number,p = Vec3.ZERO) {
    const transform = this.transform(p);
    const motion = new this.ammo.btDefaultMotionState(transform);
    const inertia = this.vec(0,0,0);
    if (mass) shape.calculateLocalInertia(mass,inertia);
    const info = new this.ammo.btRigidBodyConstructionInfo(mass,motion,shape,inertia);
    const body = new this.ammo.btRigidBody(info);
    this.world.addRigidBody(body,group,mask);
    if (mass) body.setActivationState(4);
    this.ammo.destroy(info);
    this.ammo.destroy(transform);
    return body;
  }

  get(name: string) { return this.bodies.get(name)!; }
  position(name = 'pelvis') { return vector(this.get(name).getCenterOfMassPosition()); }
  velocity(name = 'pelvis') { return vector(this.get(name).getLinearVelocity()); }
  angular(name = 'pelvis') { return vector(this.get(name).getAngularVelocity()); }
  rotation(name: string) {
    const q = this.get(name).getOrientation();
    return new Quat(q.x(),q.y(),q.z(),q.w());
  }
  relative(link: JointConfig) {
    return this.rotation(link.parent).invert().mul(this.rotation(link.child));
  }
  momentum() {
    const center = this.centerOfMass(), linear = new Vec3(), angular = new Vec3();
    for (const [name,body] of this.bodies) {
      const force = this.velocity(name).mulScalar(parts[name].mass);
      const rotation = this.rotation(name);
      const rate = rotation.clone().invert().transformVector(this.angular(name));
      const inertia = vector(body.getInvInertiaDiagLocal());
      rate.set(rate.x/inertia.x,rate.y/inertia.y,rate.z/inertia.z);
      linear.add(force);
      angular.add(rotation.transformVector(rate)).add(new Vec3().cross(this.position(name).sub(center),force));
    }
    return { linear, angular };
  }

  get grounded() { return SKIS.some(name=>this.contacts[name].length > 0); }
  get riderState(): RiderState {
    if (this.stance === 'fallen') return 'crashed';
    switch (this.jumpDrive.phase) {
      case 'compressing': case 'compressed': return 'compressing';
      case 'extending': return 'popping';
      case 'airborne': return 'airborne controlled';
      case 'landing recovery': return 'landing';
      default: return this.grounded ? 'grounded' : 'airborne controlled';
    }
  }
  centerOfMass() {
    const center = new Vec3();
    let total = 0;
    for (const [name, config] of Object.entries(parts)) {
      center.addScaled(this.position(name),config.mass);
      total += config.mass;
    }
    return center.mulScalar(1/total);
  }

  reset(spawn = this.spawn) {
    this.spawn = spawn;
    const pos = new Map<string, Vec3>();
    const rot = new Map<string, Quat>();
    const z = SPAWNS[spawn].z;
    const pitch = Math.atan2(heightAt(0,z-.5)-heightAt(0,z+.5),1)/DEG;
    pos.set('pelvis',new Vec3(0,0,z));
    rot.set('pelvis',new Quat().setFromEulerAngles(pitch,0,0));
    for (const { config } of this.links) {
      const parent = rot.get(config.parent)!;
      const child = parent.clone().mul(new Quat().setFromEulerAngles(...config.rest));
      const origin = pos.get(config.parent)!.clone().add(parent.transformVector(new Vec3(...config.a)))
        .sub(child.transformVector(new Vec3(...config.b)));
      pos.set(config.child,origin);
      rot.set(config.child,child);
    }
    let offset = -Infinity;
    for (const ski of SKIS) {
      for (const { z,base } of skiSections) {
        const p = rot.get(ski)!.transformVector(new Vec3(0,base,z)).add(pos.get(ski)!);
        offset = Math.max(offset,heightAt(p.x,p.z)-p.y+.026);
      }
    }
    if (this.constraintsLive) for (const link of this.links) this.world.removeConstraint(link.constraint);
    // Re-add to clear persistent manifolds and prevent previous contacts leaking into spawn.
    for (const [name,body] of this.bodies) {
      this.world.removeRigidBody(body);
      const p = pos.get(name)!;
      p.y += offset;
      const transform = this.transform(p,rot.get(name)!);
      body.setCenterOfMassTransform(transform);
      body.getMotionState().setWorldTransform(transform);
      body.setLinearVelocity(this.zero);
      body.setAngularVelocity(this.zero);
      body.clearForces();
      this.world.addRigidBody(body,...this.collisionFilter(name));
      body.activate(true);
      this.ammo.destroy(transform);
      this.contacts[name] = [];
      this.forces.get(name)!.set(0,0,0);
    }
    for (const link of this.links) this.world.addConstraint(link.constraint,true);
    this.constraintsLive = true;
    for (const link of this.links) {
      link.target = [...link.config.rest];
      link.drive.set(0,0,0);
      link.torque.set(0,0,0);
      link.maxTorque = 0;
    }
    Object.assign(this.commands,neutral);
    this.ticks = 0;
    for (const torque of this.skiDrive) torque.set(0,0,0);
    this.jumpDrive.reset();
    this.airCorrection.set(0,0,0);
    this.airBlend = 0;
    this.loadedAlignment = 0;
    this.landingBlend = 0;
    this.muscleActivity = 1;
    this.upperPose.reset();
    this.requestedSkiYaw = 0;
    for (const ski of SKIS) this.snow[ski].sample([],Vec3.ZERO,Quat.IDENTITY,STEP);
    this.stance = 'airborne';
    this.stanceTime = 0;
    this.crashEvidence = 0;
    this.support = 0;
    this.switchDemand = 0;
  }
  private constraintsLive = false;

  cancelJump() { this.jumpDrive.cancel(this.grounded); }

  private push(name: string, force: Vec3) {
    this.get(name).applyForce(this.vec(force.x,force.y,force.z),this.zero);
    this.forces.get(name)!.add(force);
  }

  private torque(name: string, torque: Vec3) {
    this.get(name).applyTorque(this.vec(torque.x,torque.y,torque.z));
  }

  private motor(link: Link) {
    const { config } = link;
    const [x,y,z] = config.rest;
    const { pressure, steer, lean } = this.commands;
    const skiInput = steer*(1-this.switchDemand*.26);
    const pitchInput = pressure*(this.settings.butter+(1.15-this.settings.butter)*this.airBlend);
    const pose = this.jumpDrive.legPose;
    const tune = this.settings;
    const side = config.child.startsWith('left') ? 1 : -1;
    const strength = config.channel === 'lower' ? tune.lower : tune.upper;
    let muscle = 1, jointDamping = 1;
    let target: Triple = [x,y,z];
    let axisGains: Triple = [1,1,1];
    let airInertia: Triple = [1,1,1];
    let airResponse = 1;
    let naturalDamping = this.airBlend;
    let swivelInertia = 0;
    if (config.name === 'waist') {
      target = [x+lean*32*clamp(tune.torsoLean,.25,1.3),-clamp(this.upperPose.wind*54*tune.torsoTwist,-64,64),z];
      axisGains = [tune.torsoLean,tune.torsoTwist,1];
      airInertia = [1.65,1.12,1.45];
      muscle = 1+this.jumpDrive.compression*1.15;
    }
    if (config.name.endsWith('Hip')) {
      muscle = tune.hip;
      axisGains = [1,1.13+.8*this.loadedAlignment,1.08];
      airInertia = [1.10,1.55,1.42];
      jointDamping = tune.hipDamping;
      target = [x+pose*13+pitchInput*12,-skiInput*31,-skiInput*6+side*2.3];
    }
    if (config.name.endsWith('Knee')) {
      muscle = tune.knee;
      jointDamping = tune.kneeDamping;
      airInertia = [1.20,1.28,1.28];
      target = [x-pose*30+pitchInput*4,0,0];
    }
    if (config.name.endsWith('Ankle')) {
      muscle = tune.ankle;
      jointDamping = tune.ankleDamping;
      // The rigid boot and ski move as a unit. The ski adds much more pitch and yaw inertia than roll.
      airInertia = [2.7,1.2,1];
      airResponse = .80;
      naturalDamping = this.airBlend*.65;
      target = [x+pose*14+pitchInput*(6+8*this.airBlend),-skiInput*8,skiInput*11];
    }
    if (config.name.endsWith('Shoulder')) {
      muscle = 1.12*tune.shoulders*tune.arms;
      jointDamping = tune.shoulderDamping*1.18;
      // A bent forearm loads shoulder rotation during a throw and through takeoff.
      swivelInertia = 2.5*this.upperPose.engagement*Math.max(this.airBlend,this.jumpDrive.compression);
      naturalDamping = 1;
      target = this.upperPose.shoulder(side,tune.armExtension);
    }
    if (config.name.endsWith('Elbow')) {
      muscle = tune.arms*(1+.4*this.upperPose.engagement);
      jointDamping = tune.elbowDamping*1.10;
      naturalDamping = 1;
      target = this.upperPose.elbow(side);
    }
    link.target = target;
    if (!config.strength) return;

    const child = this.rotation(config.child);
    const desired = this.rotation(config.parent).mul(new Quat().setFromEulerAngles(...target));
    const inverse = child.clone().invert();
    const error = inverse.clone().mul(desired);
    const direction = new Vec3(error.x,error.y,error.z).mulScalar(error.w < 0 ? -2 : 2);
    const relativeRate = inverse.transformVector(this.angular(config.child).sub(this.angular(config.parent)));
    const invI = vector(this.get(config.child).getInvInertiaDiagLocal());
    const active = this.muscleActivity*(1+(tune.airControl-1)*this.airBlend);
    const stiffness = 2350*tune.stiffness*strength*muscle;
    const damping = tune.damping*jointDamping*(config.channel === 'lower' ? tune.legDamping : tune.upperDamping);
    const landing = config.channel === 'lower' ? this.landingBlend*tune.landingAssistance : 0;
    const pd = (error: number, rate: number, inverseInertia: number, axis: number) => {
      const kp = stiffness*axisGains[axis]*active*(1+(airResponse-1)*this.airBlend);
      const baseline = 35*Math.sqrt(strength);
      const kd = (baseline+(1.89*Math.sqrt(kp)-baseline)*naturalDamping)*damping+40*landing;
      const inertiaScale = 1+(airInertia[axis]-1)*this.airBlend+(axis===1 ? swivelInertia : 0);
      return inertiaScale*(error*kp-rate*(kd+kp*STEP))/
        (Math.max(inverseInertia,.01)*(1+kd*STEP+kp*STEP*STEP));
    };
    const torque = new Vec3(
      pd(direction.x,relativeRate.x,invI.x,0),
      pd(direction.y,relativeRate.y,invI.y,1),
      pd(direction.z,relativeRate.z,invI.z,2),
    );
    link.maxTorque = config.strength*strength*active*Math.sqrt(muscle);
    child.transformVector(torque,link.drive);
  }

  private supportArms() {
    const effort = Math.max(this.upperPose.engagement,.65*this.airBlend)*this.muscleActivity;
    if (this.stance === 'fallen' || effort < .001) return;
    const tune = this.settings;
    const strength = tune.upper*tune.arms;
    const stiffness = 330*strength*tune.stiffness; // N/m
    const damping = 35*Math.sqrt(strength)*tune.upperDamping*tune.damping; // N·s/m
    const torso = this.rotation('torso');
    const torsoRate = this.angular('torso');
    for (const { shoulder,elbow } of this.arms) {
      const upper = shoulder.config.child, lower = elbow.config.child;
      const upperAxis = new Vec3(0,-parts[upper].size[1],0);
      const lowerAxis = new Vec3(0,-parts[lower].size[1],0);
      const upperTarget = torso.clone().mul(new Quat().setFromEulerAngles(...shoulder.target));
      const lowerTarget = upperTarget.clone().mul(new Quat().setFromEulerAngles(...elbow.target));
      const target = upperTarget.transformVector(upperAxis).add(lowerTarget.transformVector(lowerAxis));
      const arm = this.rotation(upper).transformVector(upperAxis);
      const forearm = this.rotation(lower).transformVector(lowerAxis);
      // Measure wrist velocity in the moving torso frame so the muscles don't brake a spin.
      const velocity = new Vec3().cross(this.angular(upper).sub(torsoRate),arm)
        .add(new Vec3().cross(this.angular(lower).sub(torsoRate),forearm));
      const reach = arm.add(forearm);
      const force = target.sub(reach).mulScalar(stiffness).addScaled(velocity,-damping).mulScalar(effort);
      // Turn the wrist spring into paired joint torques, subject to the regular muscle limits.
      shoulder.drive.add(new Vec3().cross(reach,force));
      elbow.drive.add(new Vec3().cross(forearm,force));
    }
  }

  private applyMotor(link: Link) {
    const { config, maxTorque } = link;
    if (!maxTorque) return;
    // A short muscle response time suppresses alternating torque spikes at high gains.
    if (config.name.endsWith('Shoulder') || config.name.endsWith('Elbow')) {
      link.torque.lerp(link.torque,link.drive,.5);
    } else if (config.channel === 'lower') {
      link.torque.lerp(link.torque,link.drive,1-.45*this.airBlend);
    } else {
      link.torque.copy(link.drive);
    }
    if (link.torque.lengthSq() > maxTorque**2) link.torque.normalize().mulScalar(maxTorque);
    if (config.name === 'waist' && this.loadedAlignment > 0) {
      const yawAxis = this.rotation(config.parent).transformVector(Vec3.UP);
      const yaw = link.torque.dot(yawAxis);
      const limit = maxTorque*(1-.52*this.loadedAlignment*(1-this.jumpDrive.compression));
      link.torque.addScaled(yawAxis,clamp(yaw,-limit,limit)-yaw);
    }
    this.torque(config.child,link.torque);
    this.torque(config.parent,link.torque.clone().mulScalar(-1));
  }

  private supportLegs() {
    const rest = .96 + this.jumpDrive.legPose*.17;
    const forward = this.rotation('pelvis').transformVector(Vec3.BACK);
    forward.y = 0;
    forward.normalize();
    const across = new Vec3().cross(Vec3.UP,forward);
    const butter = clamp(this.commands.pressure*this.settings.butter,-1.35,1.35);
    const balance = this.jumpDrive.phase !== 'extending' ? clamp(this.settings.balance,0,1)*this.support : 0;
    if (this.stance === 'fallen') return;
    // While extending against snow, resist pitching over the tips or tails with a
    // small change in push direction. Deliberate lean releases this resistance.
    const pitchCorrection = this.jumpDrive.extension > 0 && this.grounded
      ? clamp(-this.momentum().angular.dot(across)*.008,-.12,.12)*
        this.settings.balance*(1-Math.min(1,Math.abs(this.commands.lean)+Math.abs(butter)))
      : 0;
    for (const [side,sign] of [['left',1],['right',-1]] as const) {
      const boot = side+'Boot';
      const span = this.position().sub(this.position(boot));
      const length = span.length();
      if (length < .05) continue;
      const speed = this.velocity().sub(this.velocity(boot));
      const axis = span.clone().mulScalar(1/length);
      const squeeze = Math.max(0,-this.jumpDrive.legPose);
      const stiffness = this.settings.stiffness*(1+(this.settings.compressionStrength-1)*squeeze);
      const damping = this.settings.damping*this.settings.legDamping*
        (1+this.landingBlend*this.settings.landingAssistance*.45);
      // Unloaded legs follow their joint targets instead of fighting full standing spring force.
      const axial = clamp((rest-length)*2150*stiffness-speed.dot(axis)*145*damping,-185,720)*
        (1-.45*this.airBlend);
      const force = axis.mulScalar(axial);
      if (balance) {
        // On snow, the balance assist also drives each boot towards the stance below its hip.
        // The two ends of each drive receive equal and opposite reaction forces.
        const error = span.clone().addScaled(across,sign*.185).addScaled(forward,.065-butter*.23);
        const stance = new Vec3(
          clamp(-error.x*1050*stiffness-speed.x*115*damping,-470,470),
          clamp((rest-span.y)*2900*stiffness-speed.y*137*damping,-155,890),
          clamp(-error.z*1050*stiffness-speed.z*115*damping,-470,470),
        );
        force.lerp(force,stance,balance);
      }
      const ski = `${side}Ski` as const;
      if (this.contacts[ski].length) {
        // Push mainly along the loaded snow normal. Taper before the leg hits full extension.
        const supported = clamp(this.snow[ski].load/122,0,1);
        const normal = this.snow[ski].loadedNormal;
        const push = 3460*this.jumpDrive.extension*supported*clamp((1.01-length)/.14,0,1);
        force.addScaled(normal,.8*push);
        force.addScaled(forward,pitchCorrection*push);
        force.y += .2*push;
        // Absorb rapid leg compression after ski contact, including the first frames of a hard landing.
        if ((this.stance === 'forward' || this.stance === 'switch') &&
            (this.jumpDrive.phase === 'landing recovery' || this.airBlend>.55)) {
          const closing = Math.max(0,-speed.y-1);
          force.y += Math.min(2800,1900*closing*this.settings.landingAssistance)*supported;
        }
      }
      this.push('pelvis',force);
      // A butter moves part of the load along the actual ski, with a reaction at the pelvis.
      const load = clamp(force.y,0,820)*Math.min(.94,Math.abs(butter))*.95;
      if (this.contacts[ski].length && load > .5 && this.jumpDrive.extension < .1) {
        const rotation = this.rotation(ski);
        const lever = rotation.transformVector(new Vec3(0,0,Math.sign(butter)*.92));
        const pressureForce = new Vec3(0,-load,0);
        this.forceAt(ski,pressureForce,lever);
        const momentArm = this.position(ski).add(lever).sub(this.position(boot));
        this.torque('pelvis',new Vec3().cross(momentArm,pressureForce).mulScalar(-1));
        force.y -= load;
      }
      this.push(boot,force.mulScalar(-1));
    }
  }

  private grip(name: typeof SKIS[number]) {
    if (!this.contacts[name].length) return;
    const snow = this.snow[name];
    const angular = this.angular(name);
    // Deliberate edging can release the running ski's resistance to pivoting.
    const edgeRelease = Math.max(0,1-2*Math.abs(this.commands.steer));
    const runningSupport = this.loadedAlignment*edgeRelease**2*(1-.55*Math.abs(this.commands.pressure));
    snow.apply(this.position(name),this.rotation(name),this.velocity(name),
      angular,this.settings.friction,this.settings.grip,
      (force,lever)=>this.forceAt(name,force,lever),runningSupport);
    if (runningSupport > 0 && snow.load > 0) {
      this.torque(name,snow.yawDrag(angular,this.settings.grip,runningSupport));
    }
  }

  private forceAt(name: string, force: Vec3, lever: Vec3) {
    this.contactLever.setValue(lever.x,lever.y,lever.z);
    this.get(name).applyForce(this.vec(force.x,force.y,force.z),this.contactLever);
    this.forces.get(name)!.add(force);
  }

  private driveSkis() {
    if (this.stance === 'fallen') {
      for (const torque of this.skiDrive) torque.set(0,0,0);
      this.requestedSkiYaw = 0;
      return;
    }
    const pelvis = this.rotation('pelvis');
    const up = pelvis.transformVector(Vec3.UP);
    const inverse = pelvis.clone().invert();
    const guides = SKIS.map(name=>inverse.transformVector(this.rotation(name).transformVector(Vec3.BACK)));
    const headings = guides.map(axis=>Math.atan2(axis.x,axis.z));
    const divergence = wrap(headings[1]-headings[0]);
    const rate = this.angular();
    const rates = SKIS.map(name=>this.angular(name).dot(up));
    const steer = this.commands.steer;
    const speed = this.velocity().length();
    const softer = (1-this.switchDemand*.34)/(1+.038*speed);
    const control = this.settings.steering*this.settings.lower*(1+(this.settings.airControl-1)*this.airBlend);
    const target = -.78*steer*softer*Math.sqrt(this.settings.steering);
    this.requestedSkiYaw = target/DEG;
    const neutralAlignment = this.loadedAlignment*(1-.52*Math.abs(steer)-.29*Math.abs(this.commands.pressure));
    const airAlignment = this.airBlend*(1-.60*Math.abs(steer));
    // A deep crouch braces the hips against the skis. Only the loaded edges can
    // contribute external yaw torque, even if the player reverses in midair.
    const brace = this.loadedAlignment*this.jumpDrive.compression*(1-Math.abs(steer));
    const across = pelvis.transformVector(Vec3.RIGHT);
    const parallel = clamp((divergence*78+(rates[1]-rates[0])*5.5*this.settings.steeringDamping)*this.settings.alignment,-38,38)*
      (neutralAlignment+airAlignment);
    const neutralTracking = (.10+.20*(1-Math.abs(steer))**3)*neutralAlignment;
    const commandedTracking = .90*Math.abs(steer);
    let reaction = 0;
    for (const [index,name] of SKIS.entries()) {
      const error = wrap(target-headings[index]);
      const damping = (rates[index]-rate.dot(up))*10*this.settings.steeringDamping;
      const stanceDrive = (error*142/(1+.034*speed)-damping)*neutralTracking;
      const steeringDrive = (error*123*softer-damping)*commandedTracking;
      const legDrive = (error*192-.85*damping)*this.airBlend+(error*325-.55*damping)*brace;
      const drive = clamp((stanceDrive+steeringDrive+legDrive)*control,-108,108);
      this.skiDrive[index].copy(up).mulScalar(drive+(index===0 ? parallel : -parallel));
      this.torque(name,this.skiDrive[index]);
      reaction -= drive;
      if (!this.grounded) {
        const pitch = Math.asin(clamp(guides[index].y,-1,1));
        const relativeRate = this.angular(name).sub(rate).dot(across);
        const flex = (pitch+this.commands.pressure*.46)*85-relativeRate*9;
        const torque = across.clone().mulScalar(clamp(flex,-43,43)*this.airBlend*this.settings.lower);
        this.torque(name,torque);
        this.torque('pelvis',torque.mulScalar(-1));
      }
    }
    this.torque('pelvis',up.clone().mulScalar(reaction));

    if (!this.grounded) {
      // Keep a stance relative to the rotating hips. The pelvis takes the opposite moment.
      const span = this.position('leftBoot').sub(this.position('rightBoot'));
      const relativeSpeed = this.velocity('leftBoot').sub(this.velocity('rightBoot')).sub(new Vec3().cross(rate,span));
      const goal = across.clone().mulScalar(.36);
      const force = goal.sub(span).mulScalar(900).addScaled(relativeSpeed,-73)
        .mulScalar(this.airBlend*this.settings.alignment*this.settings.lower);
      if (force.lengthSq()>190**2) force.normalize().mulScalar(190);
      this.push('leftBoot',force);
      this.torque('pelvis',new Vec3().cross(span,force).mulScalar(-1));
      this.push('rightBoot',force.mulScalar(-1));
    }

    if (this.support > 0 && this.settings.alignment > 0) {
      across.y = 0;
      across.normalize();
      const delta = this.position('leftSki').sub(this.position('rightSki'));
      const separation = delta.dot(across);
      const closing = this.velocity('leftSki').sub(this.velocity('rightSki')).dot(across);
      const force = clamp((.265-separation)*790-Math.min(closing,0)*41,0,175)*this.settings.alignment*this.support;
      if (separation < .265) {
        this.push('leftSki',across.mulScalar(force));
        this.push('rightSki',across.mulScalar(-1));
      }
    }
  }

  private stabilizeAir() {
    const enabled = this.settings.airAssistance;
    this.airCorrection.set(0,0,0);
    if (this.grounded || this.stance === 'fallen' || enabled === 0 || this.settings.angularDamping === 0) return;
    // Damp relative wobble only. Equal and opposite reactions conserve whole-rig rotation.
    const q = this.rotation('pelvis');
    const relative = q.clone().invert().transformVector(this.angular('torso').sub(this.angular()));
    const excess = (x: number) => Math.sign(x)*Math.max(0,Math.abs(x)-1.10);
    const { lean, twist, steer } = this.commands;
    relative.set(excess(relative.x)*(1-.91*Math.abs(lean)),
      excess(relative.y)*(1-.91*Math.abs(twist)),excess(relative.z)*(1-.80*Math.abs(steer)));
    const blend = enabled*this.airBlend;
    relative.mulScalar(-8.5*blend*this.settings.angularDamping);
    const limit = this.settings.correctionTorque*blend;
    if (relative.lengthSq() > limit*limit) relative.normalize().mulScalar(limit);
    q.transformVector(relative,this.airCorrection);
    this.torque('torso',this.airCorrection);
    this.torque('pelvis',this.airCorrection.clone().mulScalar(-1));
  }

  private updateStance() {
    if (this.stance === 'fallen') return;
    const normal = new Vec3();
    for (const ski of SKIS) {
      for (const patch of this.snow[ski].regions) normal.addScaled(patch.normal,patch.weight);
    }
    if (normal.lengthSq() < .01) normal.copy(Vec3.UP);
    else normal.normalize();
    const velocity = this.velocity();
    velocity.addScaled(normal,-velocity.dot(normal));
    const leftHeading = this.rotation('leftSki').transformVector(Vec3.BACK);
    const rightHeading = this.rotation('rightSki').transformVector(Vec3.BACK);
    const skisDiverged = leftHeading.dot(rightHeading) < .55;
    const heading = leftHeading.add(rightHeading);
    heading.addScaled(normal,-heading.dot(normal));
    const dot = heading.normalize().dot(velocity.clone().normalize());
    const p = this.position();
    const clear = p.y-heightAt(p.x,p.z);
    // Repeated body load, especially with no usable ski support, confirms a crash.
    let core = 0, limbs = 0;
    for (const [name,contacts] of Object.entries(this.contacts)) {
      if (parts[name].shape || name.endsWith('Boot')) continue;
      for (const {impulse} of contacts) {
        if (name==='head' || name==='torso' || name==='pelvis') core += impulse;
        else limbs += impulse;
      }
    }
    const skiLoad = this.snow.leftSki.load+this.snow.rightSki.load;
    const lossOfSupport = skiLoad < 180 || clear < .52;
    const impact = core > 1.0;
    const sustainedLimbLoad = lossOfSupport && clear < .66 && limbs > (skisDiverged ? 1.5 : 2.1);
    if (impact || sustainedLimbLoad) {
      this.crashEvidence += STEP*(impact ? 1+clamp((core-3)/18,0,1.4) : .65);
    } else this.crashEvidence = Math.max(0,this.crashEvidence-STEP*(lossOfSupport ? .65 : 2));
    if (this.crashEvidence >= .085) {
      this.stance = 'fallen';
      this.support = 0;
      this.jumpDrive.reset();
      return;
    }
    const skiUp = Math.max(...SKIS.filter(name=>this.contacts[name].length>0)
      .map(name=>this.rotation(name).transformVector(Vec3.UP).y));
    const stance: Stance = !this.grounded ? 'airborne' :
      skiUp<.32 || velocity.length()>2.35 && Math.abs(dot)<.50 ? 'sideways' :
      velocity.length()>.85 && dot<-.55 ? 'switch' : 'forward';

    this.stanceTime = stance === this.stance ? this.stanceTime+STEP : 0;
    this.stance = stance;
    this.switchDemand += ((stance === 'switch' ? this.settings.switchDifficulty : 0)-this.switchDemand)
      *(1-Math.exp(-STEP*9));
    // Let the knees absorb first contact, then start bracing once both skis carry load.
    const safe = (stance === 'forward' || stance === 'switch') && clear>.40 && !impact;
    const landing = this.jumpDrive.phase === 'landing recovery' && SKIS.every(name=>this.snow[name].load>60);
    const loaded = safe ? clamp((this.stanceTime-(landing ? .02 : .10))/(landing ? .18 : .24),0,1) : 0;
    this.support = loaded*(1-this.switchDemand*.52);
  }

  private balanceOnSnow() {
    if (!this.support || this.jumpDrive.phase === 'extending') return;
    const rotation = this.rotation('pelvis');
    const up = rotation.transformVector(Vec3.UP)
      .addScaled(this.rotation('torso').transformVector(Vec3.UP),.54).normalize();
    const forward = rotation.transformVector(Vec3.BACK);
    forward.y = 0;
    forward.normalize();
    const side = new Vec3().cross(Vec3.UP,forward);
    const butter = clamp(this.commands.pressure*this.settings.butter,-1,1);
    const desired = new Vec3(0,1,0).addScaled(forward,-.085+butter*.19)
      .addScaled(side,-this.commands.steer*.13).normalize();
    const torque = new Vec3().cross(up,desired).mulScalar(695);
    const rate = this.angular().mulScalar(.36).addScaled(this.angular('torso'),.64);
    torque.addScaled(new Vec3(clamp(rate.x,-5,5),0,clamp(rate.z,-5,5)),-43);
    // Resist spinning out under a loaded carve. This damps rate regardless of heading.
    torque.y = this.commands.steer === 0 ? 0 : -clamp(rate.y,-4,4)*13*this.settings.steeringDamping*
      Math.abs(this.commands.steer);
    if (torque.lengthSq()>420**2) torque.normalize().mulScalar(420);
    torque.mulScalar(this.settings.balance*this.support);
    this.torque('pelvis',torque.clone().mulScalar(.34));
    this.torque('torso',torque.mulScalar(.66));
  }
  step(command: Commands) {
    for (const key of analogKeys) {
      const rate = key === 'steer' ? 12*this.settings.steering : 12;
      this.commands[key] += (command[key]-this.commands[key])*(1-Math.exp(-STEP*rate));
    }
    this.updateStance();
    if (this.stance === 'fallen') Object.assign(this.commands,neutral);
    this.commands.jump = this.stance !== 'fallen' && command.jump;
    const stanceHeight = this.position().y-(this.position('leftBoot').y+this.position('rightBoot').y)*.5;
    if (this.stance !== 'fallen') {
      this.jumpDrive.update(this.commands.jump,this.grounded,stanceHeight,this.settings,STEP);
    }
    this.airBlend += (Number(!this.grounded)-this.airBlend)*(1-Math.exp(-STEP*13));
    const landing = this.jumpDrive.phase === 'landing recovery' && this.grounded;
    this.landingBlend += (Number(landing)-this.landingBlend)*(1-Math.exp(-STEP*(landing ? 28 : 11)));
    const activity = this.stance === 'fallen' ? .06 : 1;
    this.muscleActivity += (activity-this.muscleActivity)*(1-Math.exp(-STEP*19));
    // Running-stance support fades as the skis unload.
    const load = this.snow.leftSki.load+this.snow.rightSki.load;
    const alignment = this.support*clamp(load/450,0,1);
    this.loadedAlignment += (alignment-this.loadedAlignment)*(1-Math.exp(-STEP*24));
    const armInput = this.stance === 'fallen' ? 0 : command.twist;
    this.upperPose.update(this.commands.twist,armInput,this.commands.lean,this.commands.pressure,
      this.jumpDrive.compression,this.jumpDrive.extension,this.airBlend,STEP);
    for (const force of this.forces.values()) force.set(0,0,0);
    for (const link of this.links) this.motor(link);
    this.supportArms();
    for (const link of this.links) this.applyMotor(link);
    this.supportLegs();
    this.driveSkis();
    this.stabilizeAir();

    this.balanceOnSnow();
    for (const ski of SKIS) this.grip(ski);
    if (this.grounded) {
      const drag = this.velocity();
      this.push('pelvis',drag.mulScalar(-(.48+.33*drag.length())));
    }
    this.world.stepSimulation(STEP,0);
    this.readContacts();
    this.ticks++;
  }

  private readContacts() {
    for (const points of Object.values(this.contacts)) points.length = 0;
    for (let i=0;i<this.dispatcher.getNumManifolds();i++) {
      const manifold = this.dispatcher.getManifoldByIndexInternal(i);
      const a = this.ammo.getPointer(manifold.getBody0()), b = this.ammo.getPointer(manifold.getBody1());
      const groundOnB = b === this.groundPointer;
      if (!groundOnB && a !== this.groundPointer) continue;
      const name = this.lookup.get(groundOnB ? a : b);
      if (!name) continue;
      for (let j=0;j<manifold.getNumContacts();j++) {
        const p = manifold.getContactPoint(j);
        if (p.getDistance() > .012) continue;
        this.contacts[name].push({
          point:vector(groundOnB ? p.getPositionWorldOnB() : p.getPositionWorldOnA()),
          normal:vector(p.get_m_normalWorldOnB()).mulScalar(groundOnB?1:-1),
          impulse:p.getAppliedImpulse(),
        });
      }
    }
    for (const ski of SKIS) {
      const hits = this.contacts[ski];
      const snow = this.snow[ski];
      if (hits.length) snow.sample(hits,this.position(ski),this.rotation(ski),STEP);
      else if (snow.load || snow.regions.some(patch=>patch.weight)) snow.sample([],Vec3.ZERO,Quat.IDENTITY,STEP);
    }
  }
}
