import {mkdtemp,mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const temp=await mkdtemp(path.join(os.tmpdir(),'agenthub-test-'));
const home=path.join(temp,'home');await mkdir(home);
const reservation=net.createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));
const base=`http://127.0.0.1:${port}`;
const env={...process.env,HOME:home,USERPROFILE:home,CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),AGENTHUB_STATE_DIR:path.join(temp,'state'),AGENTHUB_PORT:String(port),AGENTHUB_CWD:home};
const server=spawn(process.execPath,['server.mjs'],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
let logs='';server.stdout.on('data',d=>logs+=d);server.stderr.on('data',d=>logs+=d);
try {
  let ready=false;
  for(let i=0;i<60;i++){
    if(server.exitCode!==null)throw new Error('Test server exited: '+logs);
    try {if((await fetch(base+'/api/health')).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  if(!ready)throw new Error('Test server did not start: '+logs);
  const smoke=spawn(process.execPath,['tests/smoke.mjs'],{cwd:root,env:{...env,HUB_TEST_URL:base},windowsHide:true,stdio:'inherit'});
  const [code]=await once(smoke,'exit');if(code!==0)throw new Error('Integration checks failed');
} finally {
  if(server.exitCode===null){const stopped=once(server,'exit');server.kill();await stopped;}
}
