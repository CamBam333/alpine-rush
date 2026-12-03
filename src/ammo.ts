import type Ammo from 'ammojs3';
import loaderUrl from 'ammojs3/dist/ammo.wasm.js?url&no-inline';
import wasmUrl from 'ammojs3/dist/ammo.wasm.wasm?url&no-inline';

export type Bullet = typeof Ammo & { getPointer(object: object): number };

export async function loadBullet() {
  const loader = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = loaderUrl;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('The Ammo.js loader could not be loaded.'));
    document.head.appendChild(script);
  });
  const binary = fetch(wasmUrl).then((response) => {
    if (!response.ok) throw new Error('The Bullet WebAssembly binary could not be loaded.');
    return response.arrayBuffer();
  });
  const [, wasmBinary] = await Promise.all([loader, binary]);
  const scope = globalThis as typeof globalThis & { Ammo?: typeof Ammo };
  const factory = scope.Ammo;
  if (!factory) throw new Error('The Ammo.js loader did not expose its factory.');
  const bullet = await factory({ wasmBinary }) as unknown as Bullet;
  // This simulation manages Bullet directly. Do not start PlayCanvas's separate physics world.
  scope.Ammo = undefined;
  return bullet;
}
