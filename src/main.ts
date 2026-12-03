import {
  Application, Color, Entity, FILLMODE_FILL_WINDOW, GAMMA_SRGB, RESOLUTION_AUTO,
  TONEMAP_ACES, Vec3, Quat, createGraphicsDevice,
} from 'playcanvas';
import { loadBullet } from './ammo';
import { loadModel, loadPlayground } from './assets';
import { drawDebug } from './debug';
import { driveKeys, Input } from './input';
import { neutral, STEP, SkiSimulation } from './physics';
import { defaults, tuningGroups, type Settings } from './tuning';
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
const resetProgress = element<HTMLProgressElement>('reset-progress');

const STORAGE_KEY = 'stomp-tuning-v3';

function configureSettings(settings: Settings) {
  const panel = element('settings');
  let saved: Partial<Settings> = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {};
  } catch { /* Keep defaults when storage is unavailable. */ }
  const persist = () => {
    try { localStorage.setItem(STORAGE_KEY,JSON.stringify(settings)); }
    catch { /* Tuning still works for this play session. */ }
  };
  const resetRows: (()=>void)[] = [];
  for (const [name,rows] of tuningGroups) {
    const group = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = name;
    group.append(legend);
    for (const [key,label,min,max,step = .05] of rows) {
      const row = document.createElement('label');
      row.className = 'setting';
      const title = document.createElement('span');
      title.textContent = label;
      const range = document.createElement('input');
      range.type = 'range';
      range.min = String(min);
      range.max = String(max);
      range.step = String(step);
      const choice = saved[key];
      if (typeof choice === 'number' && Number.isFinite(choice)) settings[key] = clamp(choice,min,max);
      const value = document.createElement('output');
      const display = () => {
        range.value = String(settings[key]);
        value.value = key === 'airAssistance' || key === 'landingAssistance'
          ? Math.round(settings[key]*100)+'%' : settings[key].toFixed(step === 1 ? 0 : 2);
      };
      display();
      resetRows.push(display);
      range.addEventListener('input',()=>{
        settings[key] = Number(range.value);
        display();
      });
      range.addEventListener('change',persist);
      row.append(title,range,value);
      group.append(row);
    }
    panel.append(group);
  }
  element('tuning-reset').addEventListener('click',()=>{
    Object.assign(settings,defaults);
    for (const refresh of resetRows) refresh();
    persist();
  });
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
    input.clear(true);
    commands = { ...neutral };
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
    if (state === 'paused') input.clear();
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
  const input = new Input({
    cancelJump:()=>sim.cancelJump(), reset, slow:()=>{slow=!slow;},
    debug:showDebug, camera:changeCamera, pause:setPause,
  });
  const displayedKeys = driveKeys.map(key=>[key,document.querySelector<HTMLElement>(`[data-key="${key}"]`)!] as const);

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
  configureSettings(sim.settings);

  const xyz = (v:Vec3) => [v.x,v.y,v.z].map(n=>n.toFixed(1)).join(' / ');
  const round = (value:number)=>value.toFixed(0);
  const jointsByName = new Map(sim.links.map(link=>[link.config.name,link]));
  const joint = (name:string) => jointsByName.get(name)!;
  const details = document.querySelector<HTMLDetailsElement>('.pose-readout')!;
  const angles = (name:string)=>sim.relative(joint(name).config).getEulerAngles();
  const heading = (name:string)=>{
    const direction = sim.rotation('pelvis').invert().transformVector(sim.rotation(name).transformVector(Vec3.BACK));
    return Math.atan2(direction.x,direction.z)*180/Math.PI;
  };
  const degrees = (values:number[]) => values.map(round).join(' / ')+'°';
  function drawTelemetry() {
    element('speed').textContent = round(sim.velocity().length()*3.6).padStart(2,'0');
    element('rate').textContent = (sim.settings.speed*(slow ? .35 : 1)).toFixed(2)+'×';
    const phase = sim.stance === 'fallen' ? 'FALLEN' : sim.jumpDrive.phase !== 'neutral'
      ? sim.jumpDrive.phase.toUpperCase() : sim.stance === 'forward' ? 'ON SNOW' : sim.stance.toUpperCase();
    element('phase').textContent = state === 'riding' ? phase : state.toUpperCase();
    if (!debugOn) return;
    element('jump-phase').textContent = sim.jumpDrive.phase;
    element('rider-state').textContent = sim.riderState+' / '+round(100*sim.muscleActivity)+'%';
    element('correction').textContent = sim.airCorrection.length().toFixed(2)+' Nm';
    element('timing').textContent = round(fps)+' FPS / '+(STEP*1000).toFixed(2)+' ms';
    element('bodies').textContent = sim.bodies.size+' dynamic / '+sim.links.length+' joints';
    element('com').textContent = xyz(sim.centerOfMass())+' m';
    element('linear').textContent = xyz(sim.velocity())+' m/s';
    element('angular').textContent = xyz(sim.angular())+' rad/s';
    element('contacts').textContent = sim.contacts.leftSki.length+' / '+sim.contacts.rightSki.length;
    element('forces').textContent = ['leftSki','rightSki'].map(n=>round(sim.forces.get(n)!.length())).join(' / ')+' N';
    element('motors').textContent = ['waist','leftHip'].map(n=>round(joint(n).torque.length())).join(' / ')+' Nm';
    if (!details.open) return;
    element('torso-target').textContent = degrees(joint('waist').target);
    const torso = angles('waist');
    element('torso-actual').textContent = degrees([torso.x,torso.y,torso.z]);
    element('ski-heading').textContent = degrees([sim.requestedSkiYaw,heading('leftSki'),heading('rightSki')]);
    element('left-shoulder').textContent = degrees(joint('leftShoulder').target);
    element('right-shoulder').textContent = degrees(joint('rightShoulder').target);
    element('elbow-target').textContent = degrees([joint('leftElbow').target[0],joint('rightElbow').target[0]]);
    element('left-pressure').textContent = sim.snow.leftSki.pressure.map(round).join(' / ')+' N';
    element('right-pressure').textContent = sim.snow.rightSki.pressure.map(round).join(' / ')+' N';
    const momentum = sim.momentum();
    element('linear-momentum').textContent = xyz(momentum.linear)+' kg·m/s';
    element('angular-momentum').textContent = xyz(momentum.angular)+' kg·m²/s';
    element('stance-readout').textContent = sim.stance;

  }

  app.on('update',(dt:number)=>{
    commands = input.sample();
    const held = input.resetProgress;
    resetProgress.hidden = held === null;
    resetProgress.value = held ?? 0;
    if (state === 'ready' && commands.jump) {
      reset();
      commands = { ...neutral };
    }
    if (debugOn) {
      for (const [key,node] of displayedKeys) node.classList.toggle('pressed',input.pressed(key));
    }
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
        input.clear();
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
    const endClearance = (name: string,z: number) => {
      const point = sim.rotation(name).transformVector(new Vec3(0,0,z)).add(sim.position(name));
      return point.y-heightAt(point.x,point.z);
    };
    Object.assign(window,{stompDiagnostics:{
      read:()=>({
        state, ticks:sim.ticks, count, slow, sideCamera, debugOn, commands,
        position:arr(sim.position()), velocity:arr(sim.velocity()),
        waist:arr(angles('waist')), leftHip:arr(angles('leftHip')),
        shoulder:arr(angles('leftShoulder')), elbow:arr(angles('leftElbow')),
        armLifts:['leftShoulder','rightShoulder'].map(name=>{
          const arm = sim.relative(joint(name).config).transformVector(Vec3.DOWN);
          return Math.acos(clamp(arm.dot(Vec3.DOWN),-1,1))*180/Math.PI;
        }),
        shoulderTargets:[...joint('leftShoulder').target,...joint('rightShoulder').target],
        reach:sim.upperPose.reach, wind:sim.upperPose.wind,
        pressure:[...sim.snow.leftSki.pressure,...sim.snow.rightSki.pressure],
        jumpPhase:sim.jumpDrive.phase, compression:sim.jumpDrive.compression,
        riderState:sim.riderState, muscleActivity:sim.muscleActivity,
        extension:sim.jumpDrive.extension, correction:sim.airCorrection.length(), fps,
        skiYaw:sim.rotation('pelvis').invert().mul(sim.rotation('leftSki')).getEulerAngles().y,
        skiClearance:[endClearance('leftSki',.76),endClearance('leftSki',-.76)],
        grounded:sim.grounded, stance:sim.stance, contacts:[sim.contacts.leftSki.length,sim.contacts.rightSki.length],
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
  status.textContent = 'A/D steer, W/S butter, arrows move your torso. Hold and release Space to pop.';
  start.disabled = false;
  app.start();
}

game().catch((error:unknown)=>{
  console.error(error);
  status.textContent = 'STOMP could not load. Reload in a browser with WebGL 2.';
});
