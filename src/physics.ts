import { Quat, Vec3 } from 'playcanvas';
import type Ammo from 'ammojs3';
import type { Bullet } from './ammo';
import { joints, parts, skiSections, type JointConfig, type Triple } from './rig';
import { JumpDrive } from './jump';
import { defaults } from './tuning';
import { clamp, heightAt, makeTerrain, SPAWNS, TERRAIN } from './terrain';

export const STEP = 1 / 120;
const DEG = Math.PI / 180;
const COLLISION_TERRAIN = 1, COLLISION_RIG = 2, COLLISION_SKIS = 4;
const SKIS = ['leftSki','rightSki'];
const analogKeys = ['pressure','steer','lean','twist'] as const;
const wrap = (angle: number) => Math.atan2(Math.sin(angle),Math.cos(angle));

export type Commands = { pressure: number; steer: number; lean: number; twist: number; jump: boolean };
export const neutral: Commands = { pressure: 0, steer: 0, lean: 0, twist: 0, jump: false };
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
  private readonly contactLever: Ammo.btVector3;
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
  readonly jumpDrive = new JumpDrive();
  readonly airCorrection = new Vec3();
  private airBlend = 0;
  private groundedDamping = false;
  private readonly guide: Ammo.btGeneric6DofConstraint;
  private guideLive = false;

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
      this.links.push({ config,constraint,target:[...config.rest],torque:new Vec3() });
    }
    const center = this.transform(Vec3.ZERO);
    this.guide = new ammo.btGeneric6DofConstraint(this.get('pelvis'),center,true);
    this.guide.setLinearLowerLimit(this.vec(1,1,1));
    this.guide.setLinearUpperLimit(this.vec(-1,-1,-1));
    ammo.destroy(center);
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
      link.torque.set(0,0,0);
    }
    Object.assign(this.commands,neutral);
    this.ticks = 0;
    for (const torque of this.skiDrive) torque.set(0,0,0);
    this.jumpDrive.reset();
    this.airCorrection.set(0,0,0);
    this.airBlend = 0;
    this.groundedDamping = false;
    for (const body of this.bodies.values()) body.setDamping(0,0);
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
    const { pressure, steer, lean, twist } = this.commands;
    const pose = this.jumpDrive.legPose;
    const tune = this.settings;
    const side = config.child.startsWith('left') ? 1 : -1;
    const strength = config.channel === 'lower' ? tune.lower : tune.upper;
    let muscle = 1;
    let target: Triple = [x,y,z];
    let axisGains: Triple = [1,1,1];
    if (config.name === 'waist') {
      target = [x+lean*30*clamp(tune.torsoLean,.25,1.3),-twist*40*clamp(tune.torsoTwist,.25,1.3),z];
      axisGains = [tune.torsoLean,tune.torsoTwist,1];
    }
    if (config.name.endsWith('Hip')) {
      muscle = tune.hip;
      target = [x+pose*13+pressure*9,-steer*28,-steer*6+side*2.3];
    }
    if (config.name.endsWith('Knee')) {
      muscle = tune.knee;
      target = [x-pose*30+pressure*2,0,0];
    }
    if (config.name.endsWith('Ankle')) {
      muscle = tune.ankle;
      target = [x+pose*14-pressure*10,-steer*9,steer*8];
    }
    const readyArms = Math.abs(twist)*.88+Math.abs(lean)*.12;
    if (config.name.endsWith('Shoulder')) {
      muscle = tune.shoulders;
      const spread = 27*readyArms+5*this.jumpDrive.compression+9*this.jumpDrive.extension;
      target = [x+lean*12+side*twist*20,-side*twist*10,z+side*spread*tune.armExtension];
    }
    if (config.name.endsWith('Elbow')) {
      muscle = Math.sqrt(tune.shoulders);
      target = [x-23*readyArms+twist*side*10,0,0];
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
    const active = 1+(tune.airControl-1)*this.airBlend;
    const stiffness = 2350*tune.stiffness*strength*muscle*active;
    const damping = tune.damping*(config.channel === 'lower' ? tune.legDamping : tune.upperDamping);
    const landing = config.channel === 'lower' && this.jumpDrive.phase === 'landing recovery' ? tune.landingAssistance : 0;
    const kd = 35*damping*Math.sqrt(strength) + 24*landing;
    const pd = (error: number, rate: number, inertia: number, gain: number) => {
      const kp = stiffness*gain;
      return (error*kp-rate*(kd+kp*STEP))/(Math.max(inertia,.01)*(1+kd*STEP+kp*STEP*STEP));
    };
    const torque = new Vec3(
      pd(direction.x,relativeRate.x,invI.x,axisGains[0]),
      pd(direction.y,relativeRate.y,invI.y,axisGains[1]),
      pd(direction.z,relativeRate.z,invI.z,axisGains[2]),
    );
    const maxTorque = config.strength*Math.max(.15,strength*active*Math.sqrt(muscle));
    if (torque.lengthSq() > maxTorque**2) torque.normalize().mulScalar(maxTorque);
    child.transformVector(torque,link.torque);
    this.torque(config.child,link.torque);
    this.torque(config.parent,link.torque.clone().mulScalar(-1));
  }

  private supportLegs() {
    const rest = .96 + this.jumpDrive.legPose*.17;
    const forward = this.rotation('pelvis').transformVector(Vec3.BACK);
    forward.y = 0;
    forward.normalize();
    const across = new Vec3().cross(Vec3.UP,forward);
    const balance = this.grounded && this.jumpDrive.phase !== 'extending' ? clamp(this.settings.balance,0,1) : 0;
    for (const [side,sign] of [['left',1],['right',-1]] as const) {
      const boot = side+'Boot';
      const span = this.position().sub(this.position(boot));
      const length = span.length();
      if (length < .05) continue;
      const speed = this.velocity().sub(this.velocity(boot));
      const axis = span.clone().mulScalar(1/length);
      const stiffness = this.settings.stiffness;
      const damping = this.settings.damping*this.settings.legDamping;
      const axial = clamp((rest-length)*2150*stiffness-speed.dot(axis)*145*damping,-185,720);
      const force = axis.mulScalar(axial);
      if (balance) {
        // On snow, the balance assist also drives each boot towards the stance below its hip.
        // The two ends of each drive receive equal and opposite reaction forces.
        const error = span.clone().addScaled(across,sign*.185).addScaled(forward,.065-this.commands.pressure*.165);
        const stance = new Vec3(
          clamp(-error.x*1050*stiffness-speed.x*115*damping,-470,470),
          clamp((rest-span.y)*2900*stiffness-speed.y*137*damping,-155,890),
          clamp(-error.z*1050*stiffness-speed.z*115*damping,-470,470),
        );
        force.lerp(force,stance,balance);
      }
      const ski = side+'Ski';
      if (this.contacts[ski].length) {
        // Extend against each loaded boot. The resultant takeoff comes from Bullet's snow contact.
        force.y += 2180*this.jumpDrive.extension;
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
    const patch = new Vec3();
    let impulse = 0;
    for (const contact of contacts) {
      const weight = Math.max(.02,contact.impulse);
      patch.addScaled(contact.point,weight);
      impulse += weight;
    }
    const lever = patch.mulScalar(1/impulse).sub(p).mulScalar(.29);
    const v = this.velocity(name).add(new Vec3().cross(this.angular(name),lever));
    const load = clamp(impulse/STEP,42,1050);
    const glide = v.dot(forward), slip = v.dot(side);
    const fwd = -.027*load*this.settings.friction*Math.tanh(glide*4);
    const sliding = 1-.22*Math.min(Math.abs(slip)/5,1);
    const grip = load*(.34+Math.pow(edge,.8)*.81)*this.settings.grip*sliding;
    const cross = grip > 0 ? -grip*Math.tanh(slip*135/grip) : 0;
    const force = forward.mulScalar(fwd).addScaled(side,cross);
    this.contactLever.setValue(lever.x,lever.y,lever.z);
    this.get(name).applyForce(this.vec(force.x,force.y,force.z),this.contactLever);
    this.forces.get(name)!.add(force);
  }

  private driveSkis() {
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
    const softer = 1/(1+.038*speed);
    const control = this.settings.steering*this.settings.lower*(1+(this.settings.airControl-1)*this.airBlend);
    const target = -.68*steer*softer*Math.sqrt(this.settings.steering);
    const parallel = this.grounded ? clamp((divergence*78+(rates[1]-rates[0])*5.5*this.settings.steeringDamping)*this.settings.alignment,-38,38) : 0;
    const tracking = this.grounded ? .10+.90*Math.abs(steer) : Math.abs(steer);
    let reaction = 0;
    for (const [index,name] of SKIS.entries()) {
      const error = wrap(target-headings[index]);
      const drive = clamp((error*123*softer-(rates[index]-rate.dot(up))*10*this.settings.steeringDamping)*tracking*control,-76,76);
      this.skiDrive[index].copy(up).mulScalar(drive+(index===0 ? parallel : -parallel));
      this.torque(name,this.skiDrive[index]);
      reaction -= drive;
    }
    this.torque('pelvis',up.clone().mulScalar(reaction));

    if (this.grounded && this.settings.alignment > 0) {
      const across = pelvis.transformVector(Vec3.RIGHT);
      across.y = 0;
      across.normalize();
      const delta = this.position('leftSki').sub(this.position('rightSki'));
      const separation = delta.dot(across);
      const closing = this.velocity('leftSki').sub(this.velocity('rightSki')).dot(across);
      const force = clamp((.265-separation)*790-Math.min(closing,0)*41,0,175)*this.settings.alignment;
      if (separation < .265) {
        this.push('leftSki',across.mulScalar(force));
        this.push('rightSki',across.mulScalar(-1));
      }
    }
  }

  private stabilizeAir() {
    const enabled = this.settings.airAssistance;
    this.airCorrection.set(0,0,0);
    if (this.grounded || enabled === 0 || this.settings.angularDamping === 0) return;
    // Damp relative wobble only. Equal and opposite reactions conserve whole-rig rotation.
    const q = this.rotation('pelvis');
    const relative = q.clone().invert().transformVector(this.angular('torso').sub(this.angular()));
    const excess = (x: number) => Math.sign(x)*Math.max(0,Math.abs(x)-1.10);
    const { lean, twist, steer } = this.commands;
    relative.set(excess(relative.x)*(1-.91*Math.abs(lean)),
      excess(relative.y)*(1-.91*Math.abs(twist)),excess(relative.z)*(1-.80*Math.abs(steer)));
    const comingDown = this.velocity().y < -.4;
    const ski = this.position('leftSki');
    const close = comingDown ? clamp(1-(ski.y-heightAt(ski.x,ski.z))/.64,0,1) : 0;
    const blend = enabled*this.airBlend;
    relative.mulScalar(-8.5*blend*this.settings.angularDamping*(1+close*this.settings.landingAssistance*.5));
    const limit = this.settings.correctionTorque*blend;
    if (relative.lengthSq() > limit*limit) relative.normalize().mulScalar(limit);
    q.transformVector(relative,this.airCorrection);
    this.torque('torso',this.airCorrection);
    this.torque('pelvis',this.airCorrection.clone().mulScalar(-1));
  }

  private updateBalanceGuide() {
    // A world-referenced angular limit supplies optional training assistance.
    // All translations and yaw remain free, and the guide is absent in flight.
    const ratio = clamp(this.settings.balance,0,1.5);
    const up = this.rotation('pelvis').transformVector(Vec3.UP);
    const enabled = ratio > .05 && up.y > .56 && this.grounded && this.jumpDrive.phase !== 'extending';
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
    for (const key of analogKeys) {
      const rate = key === 'steer' ? 12*this.settings.steering : 12;
      this.commands[key] += (command[key]-this.commands[key])*(1-Math.exp(-STEP*rate));
    }
    this.commands.jump = command.jump;
    const stanceHeight = this.position().y-(this.position('leftBoot').y+this.position('rightBoot').y)*.5;
    this.jumpDrive.update(command.jump,this.grounded,stanceHeight,this.settings,STEP);
    this.airBlend += (Number(!this.grounded)-this.airBlend)*(1-Math.exp(-STEP*13));
    for (const force of this.forces.values()) force.set(0,0,0);
    this.updateBalanceGuide();
    if (this.groundedDamping !== this.grounded) {
      this.groundedDamping = this.grounded;
      for (const body of this.bodies.values()) {
        body.setDamping(this.groundedDamping ? .018 : 0,this.groundedDamping ? .14 : 0);
      }
    }
    for (const link of this.links) this.motor(link);
    this.supportLegs();
    this.driveSkis();
    this.stabilizeAir();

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
