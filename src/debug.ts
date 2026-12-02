import { Application, Color, Vec3 } from 'playcanvas';
import { SkiSimulation } from './physics';
import { parts, skiSections } from './rig';

const cyan = new Color(.08,.79,.84), orange = new Color(1,.53,.22);
const yellow = new Color(1,.91,.31), green = new Color(.33,1,.5), violet = new Color(.91,.41,.99);
const edges = [[0,1],[0,2],[0,4],[1,3],[1,5],[2,3],[2,6],[3,7],[4,5],[4,6],[5,7],[6,7]];

export function drawDebug(app: Application, sim: SkiSimulation) {
  for (const [name, part] of Object.entries(parts)) {
    const center = sim.position(name), rotation = sim.rotation(name);
    const world = (v:Vec3) => rotation.transformVector(v).add(center);
    const line = (a:Vec3,b:Vec3) => app.drawLine(world(a),world(b),cyan,false);
    if (part.shape) {
      const rings = skiSections.map(({z,w,base})=>[
        new Vec3(-w,base+.037,z),new Vec3(w,base+.037,z),
        new Vec3(w*.84,base,z),new Vec3(-w*.84,base,z),
      ]);
      rings.forEach((ring,i)=>ring.forEach((corner,j)=>{
        line(corner,ring[(j+1)%4]);
        if (i+1<rings.length) line(corner,rings[i+1][j]);
      }));
    } else {
      const corners = Array.from({length:8},(_,i)=>new Vec3(
        (i&1 ? .5 : -.5)*part.size[0], (i&2 ? .5 : -.5)*part.size[1], (i&4 ? .5 : -.5)*part.size[2],
      ));
      for (const [a,b] of edges) line(corners[a],corners[b]);
    }
    const force = sim.forces.get(name)!;
    if (force.lengthSq()>1) app.drawLine(center,center.clone().addScaled(force,.0017),violet,false);
    for (const { point,normal } of sim.contacts[name]) {
      app.drawLine(point,point.clone().addScaled(normal,.22),yellow,false);
    }
  }
  for (const { config } of sim.links) {
    const a = sim.rotation(config.parent).transformVector(new Vec3(...config.a)).add(sim.position(config.parent));
    const b = sim.rotation(config.child).transformVector(new Vec3(...config.b)).add(sim.position(config.child));
    app.drawLine(sim.position(config.parent),a,orange,false);
    app.drawLine(b,sim.position(config.child),orange,false);
  }
  const com = sim.centerOfMass();
  for (const axis of [Vec3.RIGHT,Vec3.UP,Vec3.BACK]) {
    app.drawLine(com.clone().addScaled(axis,-.13),com.clone().addScaled(axis,.13),green,false);
  }
}
