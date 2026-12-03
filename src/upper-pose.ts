import { Quat, Vec3 } from 'playcanvas';
import type { Triple } from './rig';
import { clamp } from './terrain';

export class UpperBodyPose {
  wind = 0;
  reach = 0;
  private lean = 0;

  reset() { this.wind = 0; this.reach = 0; this.lean = 0; }

  update(twist: number, lean: number, compressed: number, extension: number, air: number, dt: number) {
    // Relax the arms over several steps so letting go or reversing still moves real mass.
    this.wind += (twist-this.wind)*(1-Math.exp(-dt*(Math.abs(twist)>.06 ? 13 : 7)));
    this.lean += (lean-this.lean)*(1-Math.exp(-dt*12));
    const reach = clamp(Math.abs(this.wind)*(.91+.09*air)+.13*Math.abs(this.lean)+
      .11*compressed+.12*extension,0,1);
    this.reach += (reach-this.reach)*(1-Math.exp(-dt*(reach>this.reach ? 12 : 7.5)));
  }

  shoulder(side: number, extension: number): Triple {
    // Negative local Y runs down the arm. Local Z faces ahead in the torso frame.
    const spread = clamp(this.reach*extension,0,1.18);
    const turn = side*this.wind;
    const lead = Math.max(0,turn)*extension;
    const trail = Math.max(0,-turn)*extension;
    const direction = new Vec3(
      side*(.46+.50*spread-.24*lead+.22*trail),
      -.96+.61*spread+.10*lead,
      .18+.59*lead-.51*trail+.16*this.lean,
    ).normalize();
    const shoulder = new Quat().setFromDirections(Vec3.DOWN,direction);
    // Axial swivel sets the bend plane for the child's elbow. It doesn't change reach.
    shoulder.mul(new Quat().setFromAxisAngle(Vec3.DOWN,turn*23*extension));
    const angles = shoulder.getEulerAngles();
    return [clamp(angles.x,-65,65),clamp(angles.y,-45,45),clamp(angles.z,-73,73)];
  }

  elbow(side: number): Triple {
    const turn = side*this.wind;
    return [-32-25*Math.max(0,turn)+24*Math.max(0,-turn)-6*Math.abs(this.lean),0,0];
  }
}
