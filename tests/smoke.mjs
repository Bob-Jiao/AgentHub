import assert from 'node:assert/strict';
import {WebSocket} from 'ws';
const base=process.env.HUB_TEST_URL||'http://127.0.0.1:4317';
const home=await fetch(base);assert.equal(home.status,200);const cookie=home.headers.get('set-cookie').split(';')[0];
const headers={Cookie:cookie,Origin:base,'Content-Type':'application/json','X-AgentHub-Request':'1'};
assert.equal((await fetch(base+'/api/overview')).status,401);
assert.equal((await fetch(base+'/api/sessions',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:'{}'})).status,403);
assert.equal((await fetch(base+'/api/overview',{headers:{Cookie:cookie,Origin:'https://attacker.invalid'}})).status,403);
const overview=await (await fetch(base+'/api/overview',{headers})).json();assert.equal(overview.providers.length,5);assert.ok(overview.hosts.some(h=>h.id==='local'));
const created=await fetch(base+'/api/sessions',{method:'POST',headers,body:JSON.stringify({hostId:'local',provider:'shell',cwd:overview.defaultCwd,title:'终端连通性自检'})});
const session=await created.json();assert.equal(created.status,201,JSON.stringify(session));
const socket=new WebSocket(base.replace('http:','ws:')+'/terminal/'+session.id,{headers:{Cookie:cookie,Origin:base}});
try{
  await new Promise((resolve,reject)=>{
    let output='';const timeout=setTimeout(()=>reject(new Error('PTY output timeout: '+output.slice(-1500))),15000);
    socket.on('error',reject);socket.on('open',()=>socket.send(JSON.stringify({type:'input',data:process.platform==='win32'?"Write-Output ('HUB_' + 'PTY_OK')\r":"printf '%s%s\\n' HUB_ PTY_OK\r"})));
    socket.on('message',raw=>{const m=JSON.parse(raw);output+=m.data||'';if(output.includes('HUB_PTY_OK')){clearTimeout(timeout);resolve();}});
  });
  console.log('PASS: HTTP, session cookie, CSRF/origin rejection, five providers, ConPTY input/output.');
} finally{socket.close();await fetch(base+'/api/sessions/'+session.id+'/stop',{method:'POST',headers,body:'{}'});}
