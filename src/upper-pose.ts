import { Quat, Vec3 } from 'playcanvas';
import type { Triple } from './rig';
import { clamp } from './terrain';

export class UpperBodyPose {
  wind = 0;
  reach = 0;
  private lean = 0;
  private armTurn = 0;
  private tilt = 0;
  engagement = 0;

  reset() {
    this.wind = 0;
    this.reach = 0;
    this.lean = 0;
    this.armTurn = 0;
    this.tilt = 0;
    this.engagement = 0;
  }

  update(twist: number, armInput: number, lean: number, pressure: number,
    compressed: number, extension: number, air: number, dt: number) {
    // Relax the arms over several steps so letting go or reversing still moves real mass.
    const windRate = 8+2*air+compressed*6;
    this.wind += (twist-this.wind)*(1-Math.exp(-dt*windRate));
    this.armTurn += (armInput-this.armTurn)*(1-Math.exp(-dt*(armInput*this.wind < 0 ? 8 : 15)));
    this.lean += (lean-this.lean)*(1-Math.exp(-dt*12));
    // A lean spreads both arms. A press or diagonal input banks the reach through a turn.
    const bank = this.armTurn*clamp(pressure*(1-air)+this.lean,-1,1);
    this.tilt += (bank-this.tilt)*(1-Math.exp(-dt*12));
    const effort = Math.max(Math.abs(armInput),Math.abs(lean));
    const reach = clamp(Math.max(Math.abs(this.armTurn),Math.abs(this.lean),compressed*effort)+
      .11*compressed+.12*extension+.2*air,0,1);
    this.reach += (reach-this.reach)*(1-Math.exp(-dt*22));
    // Keep the muscles engaged as the hands decelerate after release.
    this.engagement += (effort-this.engagement)*(1-Math.exp(-dt*(effort>this.engagement ? 20 : 2)));
  }

  shoulder(side: number, extension: number): Triple {
    // Negative local Y runs down the arm. Local Z faces ahead in the torso frame.
    const spread = clamp(this.reach*extension,0,1.1);
    const turn = side*this.armTurn;
    const lift = clamp(25+56*spread+(-4*turn+5*Math.max(0,-turn)+side*this.tilt*27)*extension,15,112)*Math.PI/180;
    // Sweep with the waist. The turning arm reaches behind the skier, the other wraps forward.
    const sweep = (17+extension*(turn*(turn<0 ? 50 : 14)-5*this.reach)+6*this.lean)*Math.PI/180;
    const outward = Math.sin(lift);
    const direction = new Vec3(
      side*outward*Math.cos(sweep),
      -Math.cos(lift),
      outward*Math.sin(sweep),
    );
    const shoulder = new Quat().setFromDirections(Vec3.DOWN,direction);
    // Axial swivel sets the bend plane for the child's elbow. It doesn't change reach.
    shoulder.mul(new Quat().setFromAxisAngle(Vec3.DOWN,turn*12*extension));
    const angles = shoulder.getEulerAngles();
    return [clamp(angles.x,-90,90),clamp(angles.y,-62,62),clamp(angles.z,-118,118)];
  }

  elbow(side: number): Triple {
    const turn = side*this.armTurn;
    return [-32+12*this.reach-16*Math.max(0,turn)+9*Math.max(0,-turn),0,0];
  }
}
