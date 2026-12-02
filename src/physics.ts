import { Quat, Vec3 } from 'playcanvas';
import type Ammo from 'ammojs3';
import type { Bullet } from './ammo';
import { joints, parts, skiSections, type JointConfig, type Triple } from './rig';
import { clamp, heightAt, makeTerrain, SPAWNS, TERRAIN } from './terrain';

export const STEP = 1 / 120;
const DEG = Math.PI / 180;
const COLLISION_TERRAIN = 1, COLLISION_RIG = 2;
const SKIS = ['leftSki','rightSki'];

export type Commands = { extend: number; steer: number; lean: number; twist: number };
export const neutral: Commands = { extend: 0, steer: 0, lean: 0, twist: 0 };
export const defaults = { stiffness: 1, damping: 1, friction: 1, grip: 1,
  balance: .85, upper: 1, lower: 1, speed: 1 };
export type Settings = typeof defaults;
type Body = Ammo.btRigidBody;
type Link = { config: JointConfig; constraint: Ammo.btGeneric6DofConstraint; target: Triple; torque: Vec3 };
type Contact = { point: Vec3; normal: Vec3; impulse: number };

export function vector(v: Ammo.btVector3) { return new Vec3(v.x(),v.y(),v.z()); }

export class SkiSimulation {
  readonly world: Ammo.btDiscreteDynamicsWorld;
  private readonly dispatcher: Ammo.btCollisionDispatcher;
  private readonly groundPointer: number;
  private readonly scratch: Ammo.btVector3;
  private readonly zero: Ammo.btVector3;
  private readonly lookup = new Map<number,string>();
  readonly bodies = new Map<string, Body>();
  readonly links: Link[] = [];
  readonly contacts: Record<string, Contact[]> = {};
  readonly forces = new Map<string, Vec3>();
  readonly skiDrive = [new Vec3(),new Vec3()];
  readonly settings = { ...defaults };
  readonly commands = { ...neutral };
  ticks = 0;
  spawn = 0;
  jumpTime = 0;
  private waitingJump = false;
  private groundedDamping = false;
  private readonly guide: Ammo.btGeneric6DofConstraint;
  private guideLive = false;

  constructor(private ammo: Bullet) {
    this.scratch = new ammo.btVector3(0,0,0);
    this.zero = new ammo.btVector3(0,0,0);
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
    const ground = this.body(0,shape,COLLISION_TERRAIN,COLLISION_RIG,
      new Vec3((minX+maxX)/2,(minY+maxY)/2,(minZ+maxZ)/2));
    ground.setFriction(.62);
    this.groundPointer = ammo.getPointer(ground);

    for (const [name, part] of Object.entries(parts)) {
      const collider = part.shape ? this.skiShape() : new ammo.btBoxShape(this.vec(...part.size.map(x=>x/2) as Triple));
      collider.setMargin(part.shape ? .006 : .008);
      const body = this.body(part.mass,collider,COLLISION_RIG,COLLISION_TERRAIN);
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
      this.links.push({ config,constraint,target:[...config.rest],torque:new Vec3() });
    }
    const center = this.transform(Vec3.ZERO);
    this.guide = new ammo.btGeneric6DofConstraint(this.get('pelvis'),center,true);
    this.guide.setLinearLowerLimit(this.vec(1,1,1));
    this.guide.setLinearUpperLimit(this.vec(-1,-1,-1));
    ammo.destroy(center);
    this.reset();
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
  get grounded() { return SKIS.some(name=>this.contacts[name].length > 0); }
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
    if (this.guideLive) this.world.removeConstraint(this.guide);
    this.guideLive = false;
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
      this.world.addRigidBody(body,COLLISION_RIG,COLLISION_TERRAIN);
      body.activate(true);
      this.ammo.destroy(transform);
      this.contacts[name] = [];
      this.forces.get(name)!.set(0,0,0);
    }
    for (const link of this.links) this.world.addConstraint(link.constraint,true);
    this.constraintsLive = true;
    for (const link of this.links) {
      link.target = [...link.config.rest];
      link.torque.set(0,0,0);
    }
    Object.assign(this.commands,neutral);
    this.ticks = 0;
    for (const torque of this.skiDrive) torque.set(0,0,0);
    this.waitingJump = false;
    this.jumpTime = 0;
  }
  private constraintsLive = false;

  jump() { this.waitingJump = true; }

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
    const { extend, steer, lean, twist } = this.commands;
    const active = this.jumpTime > 0 ? 1 : extend;
    const side = config.child.startsWith('left') ? 1 : -1;
    let target: Triple = [x,y,z];
    if (config.name === 'waist') target = [x+lean*32,-twist*44,z];
    if (config.name.endsWith('Hip')) target = [x+active*14,-steer*32,-steer*7+side*2];
    if (config.name.endsWith('Knee')) target = [x-active*29,0,0];
    if (config.name.endsWith('Ankle')) target = [x+active*15,-steer*8,steer*7];
    link.target = target;
    if (!config.strength) return;

    const child = this.rotation(config.child);
    const desired = this.rotation(config.parent).mul(new Quat().setFromEulerAngles(...target));
    const inverse = child.clone().invert();
    const error = inverse.clone().mul(desired);
    const direction = new Vec3(error.x,error.y,error.z).mulScalar(error.w < 0 ? -2 : 2);
    const relativeRate = inverse.transformVector(this.angular(config.child).sub(this.angular(config.parent)));
    const invI = vector(this.get(config.child).getInvInertiaDiagLocal());
    const tune = config.channel === 'upper' ? this.settings.upper : config.channel === 'lower' ? this.settings.lower : 1;
    const spring = 2350*this.settings.stiffness*tune;
    const damp = 35*this.settings.damping*Math.sqrt(tune);
    const implicit = 1 + damp*STEP + spring*STEP*STEP;
    const rateGain = damp + spring*STEP;
    const torque = new Vec3(
      (direction.x*spring-relativeRate.x*rateGain)/(Math.max(invI.x,.01)*implicit),
      (direction.y*spring-relativeRate.y*rateGain)/(Math.max(invI.y,.01)*implicit),
      (direction.z*spring-relativeRate.z*rateGain)/(Math.max(invI.z,.01)*implicit),
    );
    const maxTorque = config.strength * Math.max(.15,tune);
    if (torque.lengthSq() > maxTorque**2) torque.normalize().mulScalar(maxTorque);
    child.transformVector(torque,link.torque);
    this.torque(config.child,link.torque);
    this.torque(config.parent,link.torque.clone().mulScalar(-1));
  }

  private supportLegs() {
    const rest = .96 + this.commands.extend * .135;
    const forward = this.rotation('pelvis').transformVector(Vec3.BACK);
    forward.y = 0;
    forward.normalize();
    const across = new Vec3().cross(Vec3.UP,forward);
    const balance = this.grounded && this.jumpTime === 0 ? clamp(this.settings.balance,0,1) : 0;
    for (const [side,sign] of [['left',1],['right',-1]] as const) {
      const boot = side+'Boot';
      const span = this.position().sub(this.position(boot));
      const length = span.length();
      if (length < .05) continue;
      const speed = this.velocity().sub(this.velocity(boot));
      const axis = span.clone().mulScalar(1/length);
      const stiffness = this.settings.stiffness, damping = this.settings.damping;
      const axial = clamp((rest-length)*2150*stiffness-speed.dot(axis)*145*damping,-185,720);
      const force = axis.mulScalar(axial);
      if (balance) {
        // On snow, the balance assist also drives each boot towards the stance below its hip.
        // The two ends of each drive receive equal and opposite reaction forces.
        const error = span.clone().addScaled(across,sign*.17).addScaled(forward,.065);
        const stance = new Vec3(
          clamp(-error.x*1050*stiffness-speed.x*115*damping,-470,470),
          clamp((rest-span.y)*2900*stiffness-speed.y*137*damping,-155,890),
          clamp(-error.z*1050*stiffness-speed.z*115*damping,-470,470),
        );
        force.lerp(force,stance,balance);
      }
      this.push('pelvis',force);
      this.push(boot,force.mulScalar(-1));
    }
  }

  private grip(name: string) {
    const contacts = this.contacts[name];
    if (!contacts.length) return;
    const p = this.position(name);
    const dx = heightAt(p.x+.5,p.z)-heightAt(p.x-.5,p.z);
    const dz = heightAt(p.x,p.z+.5)-heightAt(p.x,p.z-.5);
    const normal = new Vec3(-dx,1,-dz).normalize();
    const rotation = this.rotation(name);
    const forward = rotation.transformVector(Vec3.BACK);
    forward.addScaled(normal,-forward.dot(normal)).normalize();
    const side = new Vec3().cross(normal,forward).normalize();
    const edge = Math.abs(rotation.transformVector(Vec3.RIGHT).dot(normal));
    const v = this.velocity(name);
    const load = clamp(contacts.reduce((sum,c)=>sum+c.impulse,0)/STEP,100,910);
    const glide = v.dot(forward), slip = v.dot(side);
    const fwd = Math.min(Math.abs(glide)*12,load*.026*this.settings.friction);
    const cross = Math.min(Math.abs(slip)*115,load*(.32+edge*.95)*this.settings.grip);
    this.push(name,forward.mulScalar(-Math.sign(glide)*fwd).addScaled(side,-Math.sign(slip)*cross));
  }

  private updateBalanceGuide() {
    // A world-referenced angular limit supplies optional training assistance.
    // All translations and yaw remain free, and the guide is absent in flight.
    const ratio = clamp(this.settings.balance,0,1.5);
    const up = this.rotation('pelvis').transformVector(Vec3.UP);
    const enabled = ratio > .05 && up.y > .56 && this.grounded && this.jumpTime === 0;
    if (enabled) {
      const support = clamp(ratio,0,1);
      const pitch = (72-49*support)*DEG;
      const roll = (65-51*support)*DEG;
      this.guide.setAngularLowerLimit(this.vec(-pitch,1,-roll));
      this.guide.setAngularUpperLimit(this.vec(pitch,-1,roll));
      if (!this.guideLive) this.world.addConstraint(this.guide,true);
    } else if (this.guideLive) this.world.removeConstraint(this.guide);
    this.guideLive = enabled;
  }

  step(command: Commands) {
    const amount = 1-Math.exp(-STEP*12);
    for (const key of Object.keys(neutral) as (keyof Commands)[]) {
      this.commands[key] += (command[key]-this.commands[key])*amount;
    }
    for (const force of this.forces.values()) force.set(0,0,0);
    if (this.waitingJump && this.grounded && this.jumpTime === 0) {
      const reaction = new Vec3();
      for (const ski of SKIS) {
        for (const contact of this.contacts[ski]) reaction.add(contact.normal);
      }
      // A grounded push-off applies one contact impulse. Airborne controls are internal motors only.
      reaction.normalize().mulScalar(264);
      this.get('pelvis').applyCentralImpulse(this.vec(reaction.x,reaction.y,reaction.z));
      this.forces.get('pelvis')!.addScaled(reaction,1/STEP);
      this.jumpTime = .14;
    }
    this.waitingJump = false;
    this.updateBalanceGuide();
    if (this.groundedDamping !== this.grounded) {
      this.groundedDamping = this.grounded;
      for (const body of this.bodies.values()) {
        body.setDamping(this.groundedDamping ? .018 : 0,this.groundedDamping ? .14 : 0);
      }
    }
    for (const link of this.links) this.motor(link);
    this.supportLegs();
    const pelvis = this.rotation('pelvis');
    const yawAxis = pelvis.transformVector(Vec3.UP);
    const inverse = pelvis.clone().invert();
    for (const [index,name] of SKIS.entries()) {
      const forward = inverse.transformVector(this.rotation(name).transformVector(Vec3.BACK));
      const error = -.62*this.commands.steer - Math.atan2(forward.x,forward.z);
      const rate = this.angular(name).sub(this.angular()).dot(yawAxis);
      const power = Math.abs(this.commands.steer)*this.settings.lower;
      const torque = clamp((error*118-rate*10)*power,-82,82);
      this.skiDrive[index].copy(yawAxis).mulScalar(torque);
      this.torque(name,this.skiDrive[index]);
      this.torque('pelvis',yawAxis.clone().mulScalar(-torque));
    }

    if (this.grounded) {
      const up = this.rotation('pelvis').transformVector(Vec3.UP)
        .addScaled(this.rotation('torso').transformVector(Vec3.UP),.6).normalize();
      // A bounded ground-only balance motor. Reduced assistance permits a full wipeout.
      const upright = new Vec3(-this.commands.steer*.12,1,-.10+this.commands.lean*.14).normalize();
      const correction = new Vec3().cross(up,upright).mulScalar(890);
      const rate = this.angular().mulScalar(.36).addScaled(this.angular('torso'),.64);
      correction.addScaled(new Vec3(clamp(rate.x,-5,5),0,clamp(rate.z,-5,5)),-51);
      correction.y = -clamp(rate.y,-3,3)*14;
      if (correction.length() > 580) correction.normalize().mulScalar(580);
      correction.mulScalar(this.settings.balance);
      this.torque('pelvis',correction.clone().mulScalar(.31));
      this.torque('torso',correction.mulScalar(.69));
    }
    this.jumpTime = Math.max(0,this.jumpTime-STEP);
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
  }
}
