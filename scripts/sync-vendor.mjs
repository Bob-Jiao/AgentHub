import {copyFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const root=new URL('../',import.meta.url);
await mkdir(new URL('public/vendor/',root),{recursive:true});
await mkdir(new URL('licenses/',root),{recursive:true});
for(const [from,to] of [
  ['marked/lib/marked.esm.js','public/vendor/marked.esm.js'],
  ['marked/LICENSE','licenses/marked-MIT.txt'],
  ['@xterm/xterm/lib/xterm.js','public/vendor/xterm.js'],
  ['@xterm/xterm/css/xterm.css','public/vendor/xterm.css'],
  ['@xterm/addon-fit/lib/addon-fit.js','public/vendor/addon-fit.js'],
  ['@xterm/xterm/LICENSE','licenses/xterm-MIT.txt'],
  ['@xterm/addon-fit/LICENSE','licenses/xterm-addon-fit-MIT.txt'],
]) await copyFile(fileURLToPath(new URL('node_modules/'+from,root)),fileURLToPath(new URL(to,root)));
console.log('Browser bundles and licenses synchronized.');
