import { Application, Color, Entity, FOG_LINEAR, StandardMaterial } from 'playcanvas';
import { heightAt, JUMPS } from './terrain';

export function lightPlayground(app: Application) {
  const { scene } = app;
  scene.fog.type = FOG_LINEAR;
  scene.fog.color.fromString('#bbd2e6');
  scene.fog.start = 42;
  scene.fog.end = 190;
  scene.ambientLight.fromString('#a4b5c8');
  const sun = new Entity('Direction light');
  sun.addComponent('light',{
    type:'directional', color:new Color(1,.955,.88), intensity:1.55, castShadows:true,
    shadowResolution:1024, shadowDistance:32, shadowBias:.16, normalOffsetBias:.048,
  });
  sun.setEulerAngles(53,-42,0);
  app.root.addChild(sun);
}

export function addJumpMarkers(app: Application) {
  const clay = new StandardMaterial();
  clay.diffuse.fromString('#bd6137');
  clay.gloss = .25;
  clay.update();
  for (const z of JUMPS) {
    for (const x of [-7.5,7.5]) {
      const marker = new Entity('Jump sight marker');
      marker.addComponent('render',{ type:'box', material:clay, castShadows:false });
      marker.setPosition(x,heightAt(x,z)+.48,z);
      marker.setLocalScale(.18,.96,.18);
      app.root.addChild(marker);
    }
  }
}
