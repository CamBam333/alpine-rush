import type { Commands } from './physics';

export const driveKeys = ['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'];
const RESET_HOLD_MS = 300;
const gameKeys = new Set([...driveKeys,'KeyR','KeyT','KeyF','KeyC','Escape']);

type Actions = { cancelJump(): void; reset(): void; slow(): void; debug(): void; camera(): void; pause(): void };
export class Input {
  private keys = new Set<string>();
  private previousPad = new Set<number>();
  private waitForPadNeutral = false;
  private resetStart: number | undefined;
  private resetTimer: number | undefined;
  private resetFired = false;

  constructor(private readonly actions: Actions) {
    const bindings: Record<string,()=>void> = {
      KeyT:actions.slow, KeyF:actions.debug, KeyC:actions.camera, Escape:actions.pause,
    };
    addEventListener('keydown',event=>{
      const nativeControl = event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement;
      if (!gameKeys.has(event.code) || nativeControl && (event.code.startsWith('Arrow') || event.code === 'Space')) return;
      event.preventDefault();
      if (event.repeat) return;
      this.keys.add(event.code);
      if (event.code==='KeyR' && this.resetStart===undefined) {
        this.resetStart = performance.now();
        this.scheduleReset();
      }
      bindings[event.code]?.();
    });
    addEventListener('keyup',event=>{
      this.keys.delete(event.code);
      if (event.code !== 'KeyR') return;
      this.finishReset();
      this.clearReset();
    });
    addEventListener('blur',()=>this.clear());
    document.addEventListener('visibilitychange',()=>{ if (document.hidden) this.clear(); });
  }

  pressed(key: string) { return this.keys.has(key); }

  get resetProgress() {
    return this.resetStart===undefined ? null : Math.min(1,(performance.now()-this.resetStart)/RESET_HOLD_MS);
  }

  private finishReset() {
    if (this.resetFired || this.resetProgress !== 1) return;
    this.resetFired = true;
    this.actions.reset();
  }

  private scheduleReset() {
    if (this.resetStart===undefined) return;
    const remaining = RESET_HOLD_MS-(performance.now()-this.resetStart);
    if (remaining<=0) this.finishReset();
    else this.resetTimer = window.setTimeout(()=>this.scheduleReset(),remaining);
  }

  private clearReset() {
    window.clearTimeout(this.resetTimer);
    this.resetStart = undefined;
    this.resetTimer = undefined;
    this.resetFired = false;
  }

  clear(preserveCompletedHold = false) {
    this.keys.clear();
    if (!preserveCompletedHold || !this.resetFired) this.clearReset();
    this.waitForPadNeutral = true;
    this.actions.cancelJump();
  }

  sample(): Commands {
    let pad = Array.from(navigator.getGamepads?.() ?? []).find(gamepad=>gamepad?.connected);
    if (this.waitForPadNeutral) {
      this.waitForPadNeutral = !!pad && (pad.axes.some(axis=>Math.abs(axis)>.14) || pad.buttons.some(button=>button.pressed));
      if (this.waitForPadNeutral) pad = undefined;
    }
    const button = (i: number) => pad?.buttons[i]?.pressed === true;
    const nextPad = new Set<number>();
    const buttons: [number,()=>void][] = [
      [1,this.actions.pause], [2,this.actions.debug], [3,this.actions.reset],
    ];
    for (const [index,action] of buttons) {
      if (!button(index)) continue;
      nextPad.add(index);
      if (!this.previousPad.has(index)) action();
    }
    this.previousPad = nextPad;
    if (this.waitForPadNeutral) pad = undefined;
    const axis = (i: number) => {
      const value = pad?.axes[i] ?? 0;
      return Math.sign(value)*Math.max(0,Math.abs(value)-.14)/.86;
    };
    const pair = (positive: string, negative: string) => Number(this.keys.has(positive))-Number(this.keys.has(negative));
    return {
      pressure:pair('KeyW','KeyS') || -axis(1),
      steer:pair('KeyD','KeyA') || axis(0),
      lean:pair('ArrowUp','ArrowDown') || -axis(3),
      twist:pair('ArrowRight','ArrowLeft') || axis(2),
      jump:this.keys.has('Space') || !this.waitForPadNeutral && button(0),
    };
  }
}
