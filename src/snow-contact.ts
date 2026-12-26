import { Quat, Vec3 } from 'playcanvas';
import { clamp, heightAt } from './terrain';

export type SnowContact = { point: Vec3; normal: Vec3; impulse: number };
type Region = { point: Vec3; normal: Vec3; weight: number; impulse: number };

export class SkiContact {
  // Ordered tip, binding, tail. Only real Bullet contacts populate these regions.
  readonly regions: Region[] = Array.from({length:3},()=>({
    point:new Vec3(),normal:new Vec3(),weight:0,impulse:0,
  }));
  readonly pressure = [0,0,0];
  readonly loadedNormal = new Vec3();
  load = 0;

  sample(contacts: SnowContact[], center: Vec3, rotation: Quat, dt: number) {
    this.load = 0;
    this.loadedNormal.set(0,0,0);
    for (const region of this.regions) {
      region.point.set(0,0,0);
      region.normal.set(0,0,0);
      region.weight = 0;
      region.impulse = 0;
    }
    const forward = rotation.transformVector(Vec3.BACK);
    for (const contact of contacts) {
      const along = contact.point.clone().sub(center).dot(forward);
      const index = along>.30 ? 0 : along<-.30 ? 2 : 1;
      const region = this.regions[index];
      const weight = Math.max(.02,contact.impulse);
      region.weight += weight;
      region.impulse += contact.impulse;
      region.point.addScaled(contact.point,weight);
      region.normal.addScaled(contact.normal,weight);
    }
    for (const [index,region] of this.regions.entries()) {
      if (region.weight) {
        region.point.mulScalar(1/region.weight);
        region.normal.normalize();
      }
      this.pressure[index] = region.impulse/dt;
      this.load += this.pressure[index];
      this.loadedNormal.addScaled(region.normal,this.pressure[index]);
    }
    this.loadedNormal.normalize();
  }

  yawDrag(angular: Vec3, grip: number, runningSupport: number) {
    // A loaded ski resists pivoting across the snow even when its hull reports a small contact patch.
    // This friction couple opposes slip around the surface normal.
    const limit = Math.min(this.load,840)*.55*grip*runningSupport;
    const rate = angular.dot(this.loadedNormal);
    // Leave some of the available damping to the leg motors when pushing off an edge.
    const damping = 150*runningSupport;
    return this.loadedNormal.clone().mulScalar(clamp(-rate*damping,-limit,limit));
  }

  apply(center:Vec3, rotation:Quat, velocity:Vec3, angular:Vec3,
    friction:number, edgeGrip:number, applyForce:(force:Vec3,lever:Vec3)=>void, runningSupport = 0) {
    if (this.load <= 0) return;
    const dx = heightAt(center.x+.5,center.z)-heightAt(center.x-.5,center.z);
    const dz = heightAt(center.x,center.z+.5)-heightAt(center.x,center.z-.5);
    const slope = new Vec3(-dx,1,-dz).normalize();
    const skiForward = rotation.transformVector(Vec3.BACK);
    const skiSide = rotation.transformVector(Vec3.RIGHT);
    const load = Math.min(this.load,1080);

    for (const [index,region] of this.regions.entries()) {
      if (this.pressure[index] <= 0) continue;
      const fraction = this.pressure[index]/this.load;
      const normal = slope.clone();
      // Smooth triangle-seam normals while still accounting for actual local contact slope.
      if (normal.dot(region.normal)>.75) normal.addScaled(region.normal,.18).normalize();
      const forward = skiForward.clone().addScaled(normal,-skiForward.dot(normal)).normalize();
      const side = new Vec3().cross(normal,forward).normalize();
      const edge = Math.abs(skiSide.dot(normal));
      // Use the same point for slip and force, so friction cannot add energy at that point.
      const lever = region.point.clone().sub(center).mulScalar(.31+.69*runningSupport);
      const pointVelocity = new Vec3().cross(angular,lever).add(velocity);
      const glide = pointVelocity.dot(forward), slip = pointVelocity.dot(side);
      const longitudinal = -.027*load*friction*Math.tanh(glide*4);
      const sliding = 1-.22*Math.min(Math.abs(slip)/5,1);
      const grip = load*(.34+Math.pow(edge,.8)*.81)*edgeGrip*sliding;
      const lateral = grip>0 ? -grip*Math.tanh(slip*(135+85*runningSupport)/grip) : 0;
      applyForce(forward.mulScalar(longitudinal).addScaled(side,lateral).mulScalar(fraction),lever);
    }
  }
}
