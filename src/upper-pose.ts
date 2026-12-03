import { Quat, Vec3 } from 'playcanvas';
import type { Triple } from './rig';
import { clamp } from './terrain';

export class UpperBodyPose {
  wind = 0;
  reach = 0;
  private lean = 0;
  private armTurn = 0;
  private recentArmInput = 0;
  armRelaxation = 0;

  reset() {
    this.wind = 0;
    this.reach = 0;
    this.lean = 0;
    this.armTurn = 0;
    this.recentArmInput = 0;
    this.armRelaxation = 0;
  }

  update(twist: number, armInput: number, lean: number, compressed: number, extension: number, air: number, dt: number) {
    // Relax the arms over several steps so letting go or reversing still moves real mass.
    const windRate = 6.8+3.2*air;
    this.wind += (twist-this.wind)*(1-Math.exp(-dt*windRate));
    this.armTurn += (armInput-this.armTurn)*(1-Math.exp(-dt*(Math.abs(armInput)>.08 ? 18 : 12)));
    const effort = Math.abs(armInput);
    this.recentArmInput = Math.max(effort,this.recentArmInput*Math.exp(-dt*.65));
    const released = Math.max(0,1-effort*6);
    const relaxation = released*clamp((this.recentArmInput-.35)/.65,0,1);
    this.armRelaxation += (relaxation-this.armRelaxation)*(1-Math.exp(-dt*20));
    this.lean += (lean-this.lean)*(1-Math.exp(-dt*12));
    const reach = clamp(Math.abs(this.armTurn)*(.91+.09*air)+.13*Math.abs(this.lean)+
      .11*compressed+.12*extension,0,1);
    this.reach += (reach-this.reach)*(1-Math.exp(-dt*(reach>this.reach ? 22 : 9)));
  }

  shoulder(side: number, extension: number): Triple {
    // Negative local Y runs down the arm. Local Z faces ahead in the torso frame.
    const spread = clamp(this.reach*extension,0,1.1);
    const turn = side*this.armTurn;
    const lift = clamp(25+48*spread+5*turn,15,83)*Math.PI/180;
    const sweep = (17+turn*54*extension+12*this.lean)*Math.PI/180;
    const outward = Math.sin(lift);
    const direction = new Vec3(
      side*outward*Math.cos(sweep),
      -Math.cos(lift),
      outward*Math.sin(sweep),
    );
    const shoulder = new Quat().setFromDirections(Vec3.DOWN,direction);
    // Axial swivel sets the bend plane for the child's elbow. It doesn't change reach.
    shoulder.mul(new Quat().setFromAxisAngle(Vec3.DOWN,turn*21*extension));
    const angles = shoulder.getEulerAngles();
    return [clamp(angles.x,-80,80),clamp(angles.y,-55,55),clamp(angles.z,-85,85)];
  }

  elbow(side: number): Triple {
    const turn = side*this.armTurn;
    return [-32-25*Math.max(0,turn)+26*Math.max(0,-turn)-4*Math.abs(this.lean),0,0];
  }
}
