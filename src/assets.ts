import { type Application, type ContainerResource, Entity } from 'playcanvas';
import { parts, type Triple } from './rig';

type Model = { file: string; scale?: Triple; offset?: Triple; rotation?: Triple };
const models: Record<string, Model> = {
  playground: { file: 'playground.glb' },
  ...Object.fromEntries(Object.entries(parts).map(([name, part]) => [name,{ file: part.model+'.glb' }])),
};

async function container(app: Application, url: string, filename?: string): Promise<ContainerResource> {
  return new Promise((resolve,reject) => {
    const complete: Parameters<Application['assets']['loadFromUrl']>[2] = (error,asset) => {
      if (error || !asset?.resource) reject(new Error(error || 'Model unavailable: '+url));
      else resolve(asset.resource as ContainerResource);
    };
    if (filename) app.assets.loadFromUrlAndFilename(url,filename,'container',complete);
    else app.assets.loadFromUrl(url,'container',complete);
  });
}

export async function loadModel(app: Application, url: string): Promise<Entity> {
  return (await container(app,url)).instantiateRenderEntity({castShadows:true,receiveShadows:true});
}

export async function loadPlayground(app: Application) {
  const { BASE_URL } = import.meta.env;
  const embedded = (globalThis as typeof globalThis & { stompEmbeddedModels?: Record<string,string> }).stompEmbeddedModels;
  const registry = new Map<string,Promise<ContainerResource>>();
  const entries = await Promise.all(Object.entries(models).map(async ([name, model])=>{
    const url = embedded?.[model.file] ?? BASE_URL + 'assets/models/' + model.file;
    let pending = registry.get(url);
    if (!pending) {
      pending = container(app,url,embedded && model.file);
      registry.set(url,pending);
    }
    const node = (await pending).instantiateRenderEntity({castShadows:name!=='playground',receiveShadows:true});
    node.setLocalPosition(...model.offset ?? [0,0,0]);
    node.setLocalScale(...model.scale ?? [1,1,1]);
    node.setLocalEulerAngles(...model.rotation ?? [0,0,0]);
    // The envelope follows Bullet, so imported artist pivots remain local to their models.
    const pivot = new Entity(name);
    pivot.addChild(node);
    app.root.addChild(pivot);
    return [name,pivot] as const;
  }));
  return new Map(entries);
}
