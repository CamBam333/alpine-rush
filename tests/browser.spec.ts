import { expect, test, type Page } from '@playwright/test';

type Snapshot = {
  state: string; ticks: number; count: number; slow: boolean; sideCamera: boolean; debugOn:boolean;
  commands: { steer:number; pressure:number; lean:number; twist:number; jump:boolean };
  position: number[]; skiYaw:number; waist: number[]; leftHip: number[]; renderers: number;
  reach:number; wind:number; shoulder:number[]; armLifts:number[]; pressure:number[];
  bodies: number; joints: number; settings: { balance:number; airAssistance:number };
  grounded:boolean; stance:string; skiClearance:number[]; jumpPhase:string; compression:number; extension:number; correction:number;
  riderState:string; muscleActivity:number;
};
declare global {
  interface Window { stompDiagnostics: { read():Snapshot; verifyModel(url:string):Promise<number> }; }
}
const read = (page:Page) => page.evaluate(()=>window.stompDiagnostics.read());

async function holdReset(page: Page) {
  const count = (await read(page)).count;
  await page.keyboard.down('KeyR');
  await expect.poll(async()=>(await read(page)).count).toBe(count+1);
  await page.keyboard.up('KeyR');
}

test('loads all playground and rig models, displays the scene, and supports independent controls', async ({page},info)=>{
  const assets = new Set<string>();
  const errors: string[] = [];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{
    if (!response.ok()) return;
    const name = new URL(response.url()).pathname;
    if (name.endsWith('.glb')) assets.add(name);
  });
  const wasm = page.waitForResponse(response=>response.ok() &&
    response.headers()['content-type']?.includes('application/wasm'));
  await page.goto('/?diagnostics',{waitUntil:'domcontentloaded'});
  await expect(page.getByRole('button',{name:'Drop in'})).toBeEnabled({timeout:35000});
  await wasm;
  await expect(page).toHaveTitle(/STOMP/);
  expect(assets.size).toBe(12);
  expect(await read(page)).toMatchObject({ bodies:17,joints:16,renderers:18 });
  await page.locator('canvas').evaluate(node=>{
    if (!(node as HTMLCanvasElement).getContext('webgl2')) throw new Error('WebGL 2 unavailable');
  });
  await page.screenshot({path:info.outputPath('stomp.png')});

  await page.getByRole('button',{name:'Drop in'}).click();
  await page.keyboard.down('KeyD');
  await page.keyboard.down('KeyW');
  await page.keyboard.down('ArrowLeft');
  await expect.poll(async ()=>{
    const s = await read(page);
    return s.commands.steer===1 && s.commands.pressure===1 && s.commands.twist===-1 && s.waist[1]>8 && s.skiYaw< -7;
  },{timeout:25000}).toBe(true);
  await page.keyboard.up('KeyD');
  await page.keyboard.up('KeyW');
  await page.keyboard.up('ArrowLeft');

  await page.keyboard.press('KeyF');
  await expect(page.getByRole('complementary',{name:'Physics tuning'})).toBeVisible();
  await expect(page.locator('#bodies')).toHaveText('17 dynamic / 16 joints');
  await expect(page.locator('#timing')).toContainText('8.33 ms');
  await page.screenshot({path:info.outputPath('physics.png')});
  await page.getByLabel('Ground balance assistance').fill('0.35');
  expect((await read(page)).settings.balance).toBe(.35);
  await page.keyboard.press('KeyT');
  await expect(page.locator('#rate')).toHaveText('0.35×');
  await page.keyboard.press('KeyC');
  expect((await read(page)).sideCamera).toBe(true);

  await page.locator('#spawn').selectOption('2');
  expect((await read(page)).position[2]).toBeCloseTo(88,0);
  await page.keyboard.press('Escape');
  const paused = await read(page);
  expect(paused.state).toBe('paused');
  await expect(page.getByRole('button',{name:'Resume'})).toBeVisible();
  expect((await read(page)).ticks).toBe(paused.ticks);
  await page.getByRole('button',{name:'Resume'}).click();
  await holdReset(page);
  expect((await read(page)).count).toBe(3);
  expect(errors).toEqual([]);
});

test('accepts glTF with an external buffer through the model loader', async ({page})=>{
  const mesh = {
    asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],
    meshes:[{primitives:[{attributes:{POSITION:0}}]}],
    buffers:[{byteLength:36,uri:'fixture.bin'}],
    bufferViews:[{buffer:0,byteLength:36,target:34962}],
    accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[0,0,0],max:[1,1,0]}],
  };
  const vertices = Buffer.from(new Float32Array([0,0,0,1,0,0,0,1,0]).buffer);
  await page.route('**/fixture.gltf',route=>route.fulfill({json:mesh}));
  await page.route('**/fixture.bin',route=>route.fulfill({contentType:'application/octet-stream',body:vertices}));
  await page.goto('/?diagnostics',{waitUntil:'domcontentloaded'});
  await expect(page.getByRole('button',{name:'Drop in'})).toBeEnabled();
  expect(await page.evaluate(()=>window.stompDiagnostics.verifyModel('/fixture.gltf'))).toBe(1);
});


test('held Space charges, release pops, reset clears input and tuning persists', async ({page},info)=>{
  await page.goto('/?diagnostics',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Drop in'}).click();
  await page.keyboard.press('KeyF');
  await expect.poll(async()=>(await read(page)).grounded).toBe(true);
  await page.keyboard.down('Space');
  await expect(page.locator('[data-key=Space]')).toHaveClass(/pressed/);
  await expect.poll(async()=>(await read(page)).jumpPhase).toBe('compressed');
  expect((await read(page)).extension).toBe(0);
  await page.screenshot({path:info.outputPath('compression.png')});
  await page.keyboard.up('Space');
  await expect.poll(async()=>(await read(page)).jumpPhase,{intervals:[35,50],timeout:7000})
    .toMatch(/extending|airborne|landing recovery/);
  await expect(page.locator('[data-key=Space]')).not.toHaveClass(/pressed/);

  await holdReset(page);
  await expect.poll(async()=>(await read(page)).grounded).toBe(true);
  await page.keyboard.down('Space');
  await expect.poll(async()=>(await read(page)).compression).toBeGreaterThan(.25);
  await holdReset(page);
  await page.keyboard.up('Space');
  expect((await read(page)).commands.jump).toBe(false);
  expect((await read(page)).compression).toBe(0);

  const air = page.getByLabel('Air stability assistance');
  await air.fill('0.60');
  expect((await read(page)).settings.airAssistance).toBe(.6);
  await page.reload({waitUntil:'domcontentloaded'});
  await expect(page.getByRole('button',{name:'Drop in'})).toBeEnabled();
  expect((await read(page)).settings.airAssistance).toBe(.6);
  await page.keyboard.press('KeyF');
  await page.getByRole('button',{name:'Reset tuning to defaults'}).click();
  expect((await read(page)).settings.airAssistance).toBe(.15);
  await page.reload({waitUntil:'domcontentloaded'});
  await expect(page.getByRole('button',{name:'Drop in'})).toBeEnabled();
  expect((await read(page)).settings.airAssistance).toBe(.15);
});


test('R needs one continuous 300 ms hold even in slow motion', async ({page},info)=>{
  await page.goto('/?diagnostics',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Drop in'}).click();
  await page.keyboard.press('KeyT');
  const count = (await read(page)).count;
  const early = await page.evaluate(async()=>{
    dispatchEvent(new KeyboardEvent('keydown',{code:'KeyR'}));
    await new Promise(resolve=>setTimeout(resolve,140));
    dispatchEvent(new KeyboardEvent('keyup',{code:'KeyR'}));
    return window.stompDiagnostics.read().count;
  });
  expect(early).toBe(count);
  await expect(page.getByRole('progressbar',{name:'Reset hold progress'})).toBeHidden();

  const duration = await page.evaluate(async()=>{
    const started = performance.now();
    const previous = window.stompDiagnostics.read().count;
    dispatchEvent(new KeyboardEvent('keydown',{code:'KeyR'}));
    while (window.stompDiagnostics.read().count===previous && performance.now()-started<1600) {
      await new Promise(resolve=>setTimeout(resolve,8));
    }
    return performance.now()-started;
  });
  expect(duration).toBeGreaterThanOrEqual(300);
  expect(duration).toBeLessThan(650);
  await expect(page.getByRole('progressbar',{name:'Reset hold progress'})).toBeVisible();
  await page.screenshot({path:info.outputPath('reset-hold.png')});
  await page.evaluate(async()=>{
    for (let i=0;i<4;i++) {
      dispatchEvent(new KeyboardEvent('keydown',{code:'KeyR',repeat:true}));
      await new Promise(resolve=>setTimeout(resolve,100));
    }
  });
  expect((await read(page)).count).toBe(count+1);
  expect((await read(page)).slow).toBe(true);
  await page.keyboard.up('KeyR');
  await expect(page.getByRole('progressbar',{name:'Reset hold progress'})).toBeHidden();
  await holdReset(page);
  expect((await read(page)).count).toBe(count+2);
});


test('W and S change ski pressure and lift opposite ends in the rendered game', async ({page},info)=>{
  await page.goto('/?diagnostics',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Drop in'}).click();
  await page.keyboard.press('KeyC');
  for (const [key,sign] of [['KeyW',1],['KeyS',-1]] as const) {
    await expect.poll(async()=>(await read(page)).ticks).toBeGreaterThan(155);
    await page.keyboard.down(key);
    await page.keyboard.down('ArrowLeft');
    await expect.poll(async()=>{
      const current = await read(page);
      const [tip,tail] = current.skiClearance;
      return current.commands.pressure===sign && current.commands.twist===-1 &&
        current.stance==='forward' && (tail-tip)*sign>.023;
    },{timeout:12000,intervals:[60,90]}).toBe(true);
    if (sign===1) await page.screenshot({path:info.outputPath('forward-butter.png')});
    await page.keyboard.up('ArrowLeft');
    await page.keyboard.up(key);
    await holdReset(page);
  }
});


test('captures neutral, wound, compressed and airborne physical poses in sequence', async ({page},info)=>{
  await page.goto('/?diagnostics',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Drop in'}).click();
  await page.keyboard.press('KeyC');
  await page.keyboard.press('KeyT');
  await expect.poll(async()=>(await read(page)).ticks).toBeGreaterThan(55);
  const first = await read(page);
  await page.screenshot({path:info.outputPath('01-neutral.png')});

  await page.keyboard.down('KeyA');
  await page.keyboard.down('ArrowRight');
  await expect.poll(async()=>{
    const v = await read(page);
    return v.grounded && v.waist[1]<-42 && v.skiYaw>5 && Math.max(...v.armLifts)>68 &&
      Math.max(...first.armLifts)<32;
  },{timeout:12000,intervals:[70,100]}).toBe(true);
  await page.screenshot({path:info.outputPath('02-wound.png')});

  await page.keyboard.down('Space');
  await expect.poll(async()=>(await read(page)).jumpPhase,{timeout:12000}).toBe('compressed');
  expect((await read(page)).extension).toBe(0);
  await page.screenshot({path:info.outputPath('03-compressed.png')});
  await page.keyboard.up('ArrowRight');
  await page.keyboard.down('ArrowLeft');
  await page.keyboard.up('Space');
  await expect.poll(async()=>{
    const runner = await read(page);
    return runner.riderState==='airborne controlled' && runner.muscleActivity===1;
  },{intervals:[45,70],timeout:9000}).toBe(true);
  await page.screenshot({path:info.outputPath('04-airborne.png')});
  await page.keyboard.up('ArrowLeft');
  await page.keyboard.up('KeyA');

  await page.keyboard.press('KeyF');
  await page.getByText('Pose, contact and momentum').click();
  await expect(page.locator('#ski-heading')).toContainText('°');
  await expect(page.locator('#elbow-target')).toContainText('°');
  await expect(page.locator('#linear-momentum')).toContainText('kg·m/s');
  await expect(page.locator('#rider-state')).toContainText('%');
  await expect(page.locator('#left-pressure')).toContainText(' N');
  await page.screenshot({path:info.outputPath('05-readout.png')});
});
