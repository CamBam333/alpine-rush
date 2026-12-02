import type { Commands } from './physics';

const gameKeys = new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight',
  'Space','KeyR','KeyT','KeyF','KeyC','Escape']);

type Actions = { jump(): void; reset(): void; slow(): void; debug(): void; camera(): void; pause(): void };
export class Input {
  private keys = new Set<string>();
  private previousPad = new Set<number>();
  constructor(actions: Actions) {
    this.actions = actions;
    const bindings: Record<string,()=>void> = {
      Space:actions.jump, KeyR:actions.reset, KeyT:actions.slow, KeyF:actions.debug, KeyC:actions.camera, Escape:actions.pause,
    };
    addEventListener('keydown',(event)=>{
      const nativeControl = event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement;
      if (!gameKeys.has(event.code) || nativeControl && (event.code.startsWith('Arrow') || event.code === 'Space')) return;
      event.preventDefault();
      this.keys.add(event.code);
      if (!event.repeat) bindings[event.code]?.();
    });
    addEventListener('keyup',event=>this.keys.delete(event.code));
    addEventListener('blur',()=>this.keys.clear());
    document.addEventListener('visibilitychange',()=>{ if (document.hidden) this.keys.clear(); });
  }
  private readonly actions: Actions;

  sample(): Commands {
    const pad = Array.from(navigator.getGamepads?.() ?? []).find(gamepad=>gamepad?.connected);
    const button = (i: number) => pad?.buttons[i]?.pressed === true;
    const nextPad = new Set<number>();
    const buttons: [number,()=>void][] = [
      [0,this.actions.jump], [1,this.actions.pause], [2,this.actions.debug], [3,this.actions.reset],
    ];
    for (const [index,action] of buttons) {
      if (!button(index)) continue;
      nextPad.add(index);
      if (!this.previousPad.has(index)) action();
    }
    this.previousPad = nextPad;
    const axis = (i: number) => {
      const value = pad?.axes[i] ?? 0;
      return Math.sign(value)*Math.max(0,Math.abs(value)-.14)/.86;
    };
    const pair = (positive: string, negative: string) => Number(this.keys.has(positive))-Number(this.keys.has(negative));
    return {
      extend:pair('KeyW','KeyS') || -axis(1),
      steer:pair('KeyD','KeyA') || axis(0),
      lean:pair('ArrowUp','ArrowDown') || -axis(3),
      twist:pair('ArrowRight','ArrowLeft') || axis(2),
    };
  }
}
