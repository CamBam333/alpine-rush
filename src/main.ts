import {
  Application, Color, Entity, FILLMODE_FILL_WINDOW, GAMMA_SRGB, RESOLUTION_AUTO,
  TONEMAP_ACES, Vec3, Quat, createGraphicsDevice,
} from 'playcanvas';
import { loadBullet } from './ammo';
import { loadModel, loadPlayground } from './assets';
import { drawDebug } from './debug';
import { Input } from './input';
import { STEP, SkiSimulation, type Settings } from './physics';
import { addJumpMarkers, lightPlayground } from './scenery';
import { SPAWNS, TERRAIN, clamp, heightAt } from './terrain';
import './style.css';

const element = <T extends HTMLElement = HTMLElement>(id:string) => document.getElementById(id) as T;
const canvas = element<HTMLCanvasElement>('game');
const start = element<HTMLButtonElement>('start');
const intro = element('intro');
const status = element('status');
const debug = element('debug');
const pause = element('paused');
const spawn = element<HTMLSelectElement>('spawn');
const debugToggle = element('debug-toggle');
const pauseToggle = element('pause');

const knobs: [keyof Settings,string,number,number][] = [
  ['stiffness','Joint stiffness',.35,1.65], ['damping','Joint damping',.45,1.45],
  ['friction','Snow friction',0,2], ['grip','Edge grip',0,2], ['balance','Balance assistance',0,1.5],
  ['upper','Upper-body strength',.15,1.65], ['lower','Lower-body strength',.15,1.65],
  ['speed','Simulation speed',.1,1.5],
];

function configureSettings(sim: SkiSimulation) {
  for (const [key,name,min,max] of knobs) {
    const row = document.createElement('label');
    row.className = 'setting';
    const title = document.createElement('span');
    title.textContent = name;
    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(min);
    range.max = String(max);
    range.step = '.05';
    range.value = String(sim.settings[key]);
    const value = document.createElement('output');
    value.value = Number(range.value).toFixed(2);
    range.addEventListener('input',()=>{
      sim.settings[key] = Number(range.value);
      value.value = sim.settings[key].toFixed(2);
    });
    row.append(title,range,value);
    element('settings').append(row);
  }
}

type Pose = { position: Vec3; rotation: Quat };

async function game() {
  const [ammo,device] = await Promise.all([loadBullet(),createGraphicsDevice(canvas,{
    deviceTypes:[], antialias:true, alpha:false, powerPreference:'high-performance',
  })]);
  const app = new Application(canvas,{ graphicsDevice:device });
  const gl = canvas.getContext('webgl2');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  const renderer = info && gl?.getParameter(info.UNMASKED_RENDERER_WEBGL);
  const software = typeof renderer === 'string' && /swiftshader|llvmpipe/i.test(renderer);
  app.graphicsDevice.maxPixelRatio = Math.min(devicePixelRatio,software ? .69 : 1.4);
  app.setCanvasFillMode(FILLMODE_FILL_WINDOW);
  app.setCanvasResolution(RESOLUTION_AUTO);
  app.maxDeltaTime = .2;
  addEventListener('resize',()=>app.resizeCanvas());
  lightPlayground(app);
  const nodes = await loadPlayground(app);
  addJumpMarkers(app);
  const sim = new SkiSimulation(ammo);
  const camera = new Entity('Follow camera');
  camera.addComponent('camera',{
    clearColor:new Color(.48,.68,.83), fov:52, nearClip:.085, farClip:250,
    toneMapping:TONEMAP_ACES,gammaCorrection:GAMMA_SRGB,
  });
  app.root.addChild(camera);

  let state:'ready'|'riding'|'paused'|'outside' = 'ready';
  let slow = false, debugOn = false, sideCamera = false;
  let orbit = -.25, elevation = .37, dragging:number|undefined;
  let count = 0, accumulator = 0, hud = 0, fps = 60, frameTime = performance.now();
  let commands = { ...sim.commands };
  const current = new Map<string,Pose>(), previous = new Map<string,Pose>();
  const p = new Vec3(), q = new Quat(), focus = new Vec3(), goal = new Vec3();

  function snapshot(target:Map<string,Pose>) {
    for (const name of sim.bodies.keys()) target.set(name,{position:sim.position(name),rotation:sim.rotation(name)});
  }

  function placeScene(alpha:number, cameraBlend:number) {
    for (const [name,now] of current) {
      const before = previous.get(name)!;
      const node = nodes.get(name)!;
      node.setPosition(p.lerp(before.position,now.position,alpha));
      node.setRotation(q.slerp(before.rotation,now.rotation,alpha));
    }
    const rider = nodes.get('pelvis')!.getPosition();
    const yaw = orbit + (sideCamera ? 1.12 : 0);
    const distance = sideCamera ? 6.5 : 5.8;
    const horizontal = Math.cos(elevation)*distance;
    goal.set(rider.x+Math.sin(yaw)*horizontal,rider.y+Math.sin(elevation)*distance,rider.z-Math.cos(yaw)*horizontal);
    goal.y = Math.max(goal.y,heightAt(goal.x,goal.z)+.75);
    camera.setPosition(p.lerp(camera.getPosition(),goal,cameraBlend));
    const ahead = sideCamera ? .65 : 1.62;
    goal.copy(rider).add(new Vec3(state === 'ready' ? 1.42 : -.22,.43,ahead));
    focus.lerp(focus,goal,cameraBlend);
    camera.lookAt(focus);
  }

  for (const [i,point] of SPAWNS.entries()) spawn.add(new Option(point.name,String(i)));
  function reset() {
    sim.reset(Number(spawn.value));
    snapshot(previous);
    snapshot(current);
    accumulator = 0;
    state = 'riding';
    count++;
    intro.hidden = true;
    pause.hidden = true;
    pauseToggle.setAttribute('aria-pressed','false');
    placeScene(1,1);
  }
  function setPause() {
    if (state === 'ready' || state === 'outside') return;
    state = state === 'paused' ? 'riding' : 'paused';
    pause.hidden = state !== 'paused';
    element('pause-title').textContent = 'Paused';
    element('resume').textContent = 'Resume';
    pauseToggle.setAttribute('aria-pressed',String(state === 'paused'));
  }
  function showDebug() {
    debugOn = !debugOn;
    debug.hidden = !debugOn;
    debugToggle.setAttribute('aria-pressed',String(debugOn));
    hud = 1;
  }
  function changeCamera() { sideCamera = !sideCamera; }
  function jump() {
    if (state === 'ready') reset();
    else if (state === 'riding') sim.jump();
  }
  const input = new Input({jump,reset,slow:()=>{slow=!slow;},debug:showDebug,camera:changeCamera,pause:setPause});

  start.addEventListener('click',reset);
  element('reset').addEventListener('click',reset);
  spawn.addEventListener('change',()=>{ spawn.blur(); reset(); });
  pauseToggle.addEventListener('click',setPause);
  element('resume').addEventListener('click',()=>state==='outside' ? reset() : setPause());
  debugToggle.addEventListener('click',showDebug);
  element('camera').addEventListener('click',changeCamera);
  canvas.addEventListener('pointerdown',event=>{
    dragging = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('lostpointercapture',()=>{ dragging=undefined; });
  canvas.addEventListener('pointermove',event=>{
    if (event.pointerId !== dragging) return;
    orbit -= event.movementX*.006;
    elevation = clamp(elevation+event.movementY*.004,.13,1.05);
  });
  configureSettings(sim);

  const xyz = (v:Vec3) => [v.x,v.y,v.z].map(n=>n.toFixed(1)).join(' / ');
  const round = (value:number)=>value.toFixed(0);
  const joint = (name:string) => sim.links.find(link=>link.config.name===name)!;
  function drawTelemetry() {
    element('speed').textContent = round(sim.velocity().length()*3.6).padStart(2,'0');
    element('rate').textContent = (sim.settings.speed*(slow ? .35 : 1)).toFixed(2)+'×';
    element('phase').textContent = state === 'riding' ? sim.grounded ? 'ON SNOW' : 'AIRBORNE' : state.toUpperCase();
    if (!debugOn) return;
    element('timing').textContent = round(fps)+' FPS / '+(STEP*1000).toFixed(2)+' ms';
    element('bodies').textContent = sim.bodies.size+' dynamic / '+sim.links.length+' joints';
    element('com').textContent = xyz(sim.centerOfMass())+' m';
    element('linear').textContent = xyz(sim.velocity())+' m/s';
    element('angular').textContent = xyz(sim.angular())+' rad/s';
    element('contacts').textContent = sim.contacts.leftSki.length+' / '+sim.contacts.rightSki.length;
    element('forces').textContent = ['leftSki','rightSki'].map(n=>round(sim.forces.get(n)!.length())).join(' / ')+' N';
    element('motors').textContent = ['waist','leftHip'].map(n=>round(joint(n).torque.length())).join(' / ')+' Nm';
  }

  app.on('update',(dt:number)=>{
    commands = input.sample();
    const now = performance.now();
    fps += (1000/Math.max(now-frameTime,1)-fps)*.09;
    frameTime = now;
    if (state === 'riding') {
      accumulator = Math.min(.2,accumulator+dt*sim.settings.speed*(slow ? .35 : 1));
      while (accumulator >= STEP) {
        snapshot(previous);
        sim.step(commands);
        accumulator -= STEP;
      }
      const position = sim.position();
      if (!Number.isFinite(position.y) || position.y < heightAt(position.x,position.z)-6 ||
          Math.abs(position.x) >= TERRAIN.maxX-1 || position.z > TERRAIN.maxZ-2 || position.z < TERRAIN.minZ+2) {
        state = 'outside';
        element('pause-title').textContent = 'End of playground';
        element('resume').textContent = 'Reset';
        pause.hidden = false;
      }
      snapshot(current);
    }
    placeScene(state==='riding' ? accumulator/STEP : 1,1-Math.exp(-dt*7));
    hud += dt;
    if (hud > .085) { hud=0; drawTelemetry(); }
    if (debugOn) drawDebug(app,sim);
  });

  if (new URLSearchParams(location.search).has('diagnostics')) {
    const components = () => [...nodes.values()].reduce((count,node)=>count+node.findComponents('render').length,0);
    const arr = (v:Vec3)=>[v.x,v.y,v.z];
    const angles = (name:string)=>sim.relative(joint(name).config).getEulerAngles();
    Object.assign(window,{stompDiagnostics:{
      read:()=>({
        state, ticks:sim.ticks, count, slow, sideCamera, debugOn, commands,
        position:arr(sim.position()), velocity:arr(sim.velocity()),
        waist:arr(angles('waist')), leftHip:arr(angles('leftHip')),
        skiYaw:sim.rotation('pelvis').invert().mul(sim.rotation('leftSki')).getEulerAngles().y,
        grounded:sim.grounded, contacts:[sim.contacts.leftSki.length,sim.contacts.rightSki.length],
        bodies:sim.bodies.size, joints:sim.links.length, renderers:components(), settings:{...sim.settings},
      }),
      verifyModel:async (url:string)=>{
        const model = await loadModel(app,url);
        const count = model.findComponents('render').length;
        model.destroy();
        return count;
      },
    }});
  }
  snapshot(previous);
  snapshot(current);
  placeScene(1,1);
  status.textContent = 'Four jumps. Independent ski and torso controls.';
  start.disabled = false;
  app.start();
}

game().catch((error:unknown)=>{
  console.error(error);
  status.textContent = 'STOMP could not load. Reload in a browser with WebGL 2.';
});
