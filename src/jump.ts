import { clamp } from './terrain';
import type { Settings } from './tuning';

export type JumpPhase = 'neutral' | 'compressing' | 'compressed' | 'extending' | 'airborne' | 'landing recovery';

function ease(value: number) {
  const t = clamp(value,0,1);
  return t*t*(3-2*t);
}

export class JumpDrive {
  phase: JumpPhase = 'neutral';
  compression = 0;
  extension = 0;
  legPose = 0;
  private charge = 0;
  private time = 0;
  private unsupported = 0;
  private supported = 0;
  private previousHeld = false;
  private startHeight = 0;

  reset() {
    this.phase = 'neutral';
    this.compression = 0;
    this.extension = 0;
    this.legPose = 0;
    this.charge = 0;
    this.time = 0;
    this.unsupported = 0;
    this.supported = 0;
    this.previousHeld = false;
    this.startHeight = 0;
  }

  cancel(grounded: boolean) {
    this.reset();
    if (!grounded) this.phase = 'airborne';
  }

  private enter(phase: JumpPhase) {
    this.phase = phase;
    this.time = 0;
  }

  update(held: boolean, grounded: boolean, stanceHeight: number, settings: Settings, dt: number) {
    const pressed = held && !this.previousHeld;
    const released = !held && this.previousHeld;
    this.previousHeld = held;
    this.unsupported = grounded ? 0 : this.unsupported+dt;
    this.supported = grounded ? this.supported+dt : 0;
    const offSnow = this.unsupported > .024;

    if (offSnow && this.phase !== 'airborne') this.enter('airborne');
    if (this.supported > .024 && this.phase === 'airborne') this.enter('landing recovery');
    if (grounded && held && (this.phase === 'neutral' || pressed && this.phase === 'landing recovery')) {
      this.enter('compressing');
      this.startHeight = stanceHeight;
    }
    if (released && (this.phase === 'compressing' || this.phase === 'compressed')) {
      if (!offSnow && this.compression > .05) {
        const crouch = clamp((this.startHeight-stanceHeight)/.20,0,1);
        this.charge = this.compression*(.30+.70*crouch);
        this.enter('extending');
      } else this.enter(offSnow ? 'airborne' : 'neutral');
    }

    this.time += dt;
    this.extension = 0;
    if (this.phase === 'compressing' || this.phase === 'compressed') {
      this.compression = Math.min(1,this.compression+dt*3.25*settings.compressionSpeed);
      if (this.compression >= 1 && this.phase === 'compressing') this.enter('compressed');
      this.legPose = -ease(this.compression)*settings.compressionDepth;
    } else if (this.phase === 'extending') {
      const t = this.time*settings.releaseResponse/.18;
      const release = ease(t*1.6);
      this.legPose = (-this.compression*(1-release)+release*this.charge*.9)*settings.compressionDepth;
      // Peak force is reached during extension. It can only react against supported boots.
      this.extension = grounded ? Math.sin(Math.PI*clamp(t,0,1))*this.charge*settings.extensionStrength : 0;
      if (t >= 1) this.enter('neutral');
    } else {
      this.compression *= Math.exp(-dt*10);
      const target = this.phase === 'airborne' && held ? -.53*settings.compressionDepth : 0;
      const landing = this.phase === 'landing recovery' ? -.28*settings.landingAssistance*Math.exp(-this.time*7) : 0;
      this.legPose += (target+landing-this.legPose)*(1-Math.exp(-dt*13));
      if (this.phase === 'landing recovery' && this.time >= .27) this.enter('neutral');
    }
  }
}
