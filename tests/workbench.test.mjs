import test from 'node:test';import assert from 'node:assert/strict';
import {connectionFailure,diagnoseConnection,diagnosticHostState} from '../lib/connection-health.mjs';
import {markdown} from '../public/markdown.js';
import {filteredSessions,sessionIdentity} from '../public/chat-experience.js';
test('Markdown supports GFM and links without allowing active HTML or remote image loads',()=>{
 const html=markdown('| A | B |\n|---|---|\n| 1 | 2 |\n\n[doc](https://example.com/docs)\n\n```js\n<bad>&\n```\n\n> quote');assert.match(html,/<table>/);assert.match(html,/<td>1<\/td>/);assert.match(html,/rel="noopener noreferrer"/);assert.match(html,/&lt;bad&gt;&amp;/);assert.match(html,/<blockquote>/);
 for(const value of ['<script>alert(1)</script>','<iframe src=x></iframe>','[x](javascript:alert%281%29)','[x](data:text/html,evil)','[x](javascript&#58;alert%281%29)','![x](https://example.com/track)','<img src=x onerror=bad()>']){const safe=markdown(value);assert.doesNotMatch(safe,/<(script|iframe|img)\b/i);assert.doesNotMatch(safe,/href="(?:javascript|data):/i);}
});
test('SSH errors are actionable and never echo credentials from stderr',()=>{
 const error=connectionFailure('http://user:secret@example.com ssh: connect timed out',255);assert.equal(error.kind,'network');assert.ok(!error.message.includes('secret'));assert.equal(connectionFailure('Permission denied (publickey)',255).kind,'ssh_auth');assert.equal(connectionFailure('',78).kind,'environment');assert.equal(connectionFailure('Operation 超时').kind,'network');
});
test('network diagnosis distinguishes control-plane offline from successful SSH authentication',async()=>{
 const host={kind:'ssh',hostname:'100.1.2.3'},run=async(file)=>file==='tailscale'?{code:0,out:JSON.stringify({BackendState:'Running',Peer:{p:{TailscaleIPs:['100.1.2.3'],Online:false}}})}:{code:255,out:'',err:'Connection timed out'};
 const r=await diagnoseConnection(host,{run,sshArgs:()=>[],tailscaleFile:'tailscale'});assert.equal(r.network.state,'offline');assert.equal(r.ssh.state,'error');assert.equal(r.canReconnect,false);
 const ok=await diagnoseConnection(host,{run:async file=>file==='tailscale'?{code:1,out:''}:{code:0,out:'AGENTHUB_SSH_OK\n'},sshArgs:()=>[],tailscaleFile:'tailscale',agentConnected:false});assert.equal(ok.network.state,'unknown');assert.equal(ok.canReconnect,true);assert.equal(ok.agentConnected,false);
});
test('pinned sessions survive history-to-chat conversion and combine with filters',()=>{
 const old={provider:'codex',sessionId:'native',source:'history'},current={provider:'codex',nativeId:'native',title:'DEMO',status:'working'},other={provider:'claude',nativeId:'else',status:'ready'};assert.equal(sessionIdentity(old),sessionIdentity(current));
 assert.deepEqual(filteredSessions([other,current],{pins:[sessionIdentity(old)],tab:'pinned',provider:'codex',query:'demo'}),[current]);assert.deepEqual(filteredSessions([other,current],{tab:'active'}),[current]);
});

test('one failed SSH probe does not label a reachable device or live session offline',()=>{
 const failed={ssh:{state:'error'},network:{state:'online'},agentConnected:false};
 assert.equal(diagnosticHostState(failed),'degraded');
 assert.equal(diagnosticHostState({...failed,network:{state:'offline'},agentConnected:true}),'degraded');
 assert.equal(diagnosticHostState({...failed,network:{state:'offline'}}),'offline');
 assert.equal(diagnosticHostState({...failed,ssh:{state:'ok'}}),'online');
});
