import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const output = process.argv[2];
if (!output) throw new Error('Pass an output filename for the standalone HTML.');
const dist = new URL('../dist/',import.meta.url);
const read = (path) => readFileSync(new URL(path,dist),'utf8');
const assets = readdirSync(new URL('assets/',dist));
const main = assets.find(name=>/^index-.+\.js$/.test(name));
const style = assets.find(name=>/^index-.+\.css$/.test(name));
const bullet = assets.filter(name=>name.startsWith('ammo.wasm-'));
if (!main || !style || bullet.length !== 2) throw new Error('Run the production build first.');

function blob(path,type) {
  const payload = readFileSync(new URL(path,dist)).toString('base64');
  return `URL.createObjectURL(new Blob([Uint8Array.from(atob(${JSON.stringify(payload)}), c => c.charCodeAt(0))], { type: ${JSON.stringify(type)} }))`;
}
let code = read('assets/'+main);
for (const file of bullet) {
  const reference = ['"', "'", String.fromCharCode(96)].map(q=>q+'/assets/'+file+q).find(q=>code.includes(q));
  if (!reference) throw new Error('Could not find '+file+' in the game bundle.');
  code = code.replace(reference,()=>blob('assets/'+file,file.endsWith('.js')?'text/javascript':'application/wasm'));
}
const models = readdirSync(new URL('assets/models/',dist)).filter(file=>file.endsWith('.glb'));
const modelDefinitions = models.map(file=>
  JSON.stringify(file)+':'+blob('assets/models/'+file,'model/gltf-binary')).join(',\n');
const notice = ['playcanvas','ammojs3'].map(name=>
  name+'\n'+readFileSync(new URL('../node_modules/'+name+'/LICENSE',import.meta.url),'utf8')).join('\n\n');
const html = read('index.html')
  .replace('<head>',()=>'<head>\n<!-- Third-party notices\n'+notice.replaceAll('-->','--&gt;')+'\n-->')
  .replace(/<link rel="stylesheet"[^>]*>/,()=>'<style>'+read('assets/'+style)+'</style>')
  .replace(/<script type="module"[^>]*><\/script>/,()=>
    '<script type="module">\nglobalThis.stompEmbeddedModels = {\n'+modelDefinitions+'\n};\n'+
    code.replace(/<\/script/gi,'<\\/script')+'</script>');
if (/<(link|script)\b[^>]*(href|src)="\/assets\//.test(html)) throw new Error('Unbundled game dependency.');
writeFileSync(output,html);
