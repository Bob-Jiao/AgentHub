import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough,Writable} from 'node:stream';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ChatManager,appServerSpec} from '../lib/chat.mjs';
import {validateHost} from '../lib/core.mjs';
import {markdown} from '../public/chat.js';

function setup(t){
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'hub-chat-test-')),sent=[];
  const thread='test-thread',turn='turn-1',control={failInitialize:false,resumeResult:null,hold:new Set(),held:[]};
  const factory=()=>{const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new Writable({write(data,enc,cb){const q=JSON.parse(data);sent.push(q);if(q.method&&q.id){if(q.method==='initialize'&&control.failInitialize){queueMicrotask(()=>{child.stderr.write('Connection timed out: http://user:secret@example.invalid');child.emit('close',255);});cb();return;}if(control.hold.has(q.method)){control.held.push({child,q});cb();return;}let result={};if(['thread/start','thread/resume'].includes(q.method))result=q.method==='thread/resume'&&control.resumeResult||{thread:{id:thread,turns:[]},cwd:state,model:'test-model'};if(q.method==='turn/start')result={turn:{id:turn,status:'inProgress'}};queueMicrotask(()=>child.stdout.write(JSON.stringify({id:q.id,result})+'\n'));}cb();}});child.kill=()=>child.emit('close');return child;};
  const mgr=new ChatManager({state,hostBy:id=>({id,kind:'ssh',hostname:'test.example',user:'test',port:22,defaultCwd:'/data'}),spawnProcess:factory});
  t.after(()=>{mgr.close();fs.rmSync(state,{recursive:true,force:true});});
  return {mgr,state,sent,control,event:(method,params,id)=>mgr.event('gpu',mgr.connections.get('gpu'),{method,params:{threadId:thread,...params},...(id===undefined?{}:{id})})};
}
test('steering is scoped to one active turn and never submits another turn',async t=>{
  const {mgr,sent,event}=setup(t),r=await mgr.create({hostId:'gpu'});
  await mgr.send(r.id,'start');
  await assert.rejects(mgr.steer(r.id,'extra','stale'));
  await mgr.steer(r.id,'extra','turn-1');
  const calls=sent.filter(x=>x.method==='turn/steer');
  assert.equal(calls.length,1);
  assert.equal(calls[0].params.expectedTurnId,'turn-1');
  assert.equal(calls[0].params.threadId,r.nativeId);
  event('turn/completed',{turn:{id:'turn-1',status:'completed'}});
  await assert.rejects(mgr.steer(r.id,'again','turn-1'));
  assert.equal(sent.filter(x=>x.method==='turn/start').length,1);
});
test('fork makes a new record without changing the original',async t=>{
  const {mgr}=setup(t),source=await mgr.create({hostId:'gpu'});
  const rpc=mgr.connections.get('gpu');
  rpc.request=async(method,params)=>{
    assert.equal(method,'thread/fork');assert.equal(params.threadId,source.nativeId);
    return {thread:{id:'new-thread',turns:[]}};
  };
  const copy=await mgr.create({hostId:'gpu',nativeId:source.nativeId,action:'fork'});
  assert.notEqual(copy.id,source.id);assert.equal(copy.forkedFrom,source.nativeId);
  assert.equal(source.nativeId,'test-thread');assert.equal(copy.nativeId,'new-thread');
});
test('takeover rejects a busy writer and leaves unrelated sessions intact',async t=>{
  const {mgr}=setup(t),source=await mgr.create({hostId:'gpu'});
  const rpc=mgr.connections.get('gpu'),calls=[];
  rpc.request=async(method)=>{calls.push(method);return {thread:{id:'test-thread',status:{type:'active'}}};};
  await assert.rejects(mgr.attachWriter(rpc,source.nativeId),/空闲/);
  assert.deepEqual(calls,['thread/read']);assert.equal(rpc.closed,false);
  assert.equal(mgr.get(source.id).status,'ready');
});
test('streamed reply, duplicate-send protection, tool output and completion',async t=>{
  const {mgr,event}=setup(t),r=await mgr.create({hostId:'gpu'});await mgr.send(r.id,'hello');await assert.rejects(mgr.send(r.id,'duplicate'),/当前回复/);
  event('item/started',{item:{id:'u1',type:'userMessage',content:[{type:'text',text:'hello'}]}});
  event('item/started',{item:{id:'a1',type:'agentMessage',text:''}});event('item/agentMessage/delta',{itemId:'a1',delta:'你好'});
  event('item/started',{item:{id:'c1',type:'commandExecution',command:'pwd',status:'inProgress'}});event('item/commandExecution/outputDelta',{itemId:'c1',delta:'/data'});
  event('item/completed',{item:{id:'a1',type:'agentMessage',text:'你好！'}});event('turn/completed',{turn:{id:'turn-1',status:'completed'}});
  assert.equal(r.status,'ready');assert.equal(r.messages.filter(m=>m.role==='user').length,1);assert.equal(r.messages.find(m=>m.id==='a1').text,'你好！');assert.equal(r.messages.find(m=>m.id==='c1').output,'/data');
});
test('approval stays pending until explicit decision and rejects stale requests',async t=>{
  const {mgr,event,sent}=setup(t),r=await mgr.create({hostId:'gpu'});await mgr.send(r.id,'test');
  event('item/commandExecution/requestApproval',{command:'example',availableDecisions:['accept','decline']},101);assert.equal(r.status,'awaiting_approval');assert.ok(!sent.some(m=>m.id===101));
  await assert.rejects(mgr.decide(r.id,{requestId:101,decision:'acceptForSession'}),/无效/);
  await mgr.decide(r.id,{requestId:101,decision:'decline'});assert.deepEqual(sent.find(m=>m.id===101).result,{decision:'decline'});await assert.rejects(mgr.decide(r.id,{requestId:101,decision:'accept'}),/失效/);
});
test('unknown server requests fail closed, disconnect preserves messages',async t=>{
  const {mgr,event,sent,state}=setup(t),r=await mgr.create({hostId:'gpu'});await mgr.send(r.id,'keep this');event('unsupported/request',{},202);assert.equal(sent.find(m=>m.id===202).error.code,-32601);
  mgr.connections.get('gpu').fail(new Error('lost SSH'));assert.equal(r.status,'disconnected');assert.equal(r.messages[0].text,'keep this');assert.equal(JSON.parse(fs.readFileSync(path.join(state,'chats',r.id+'.json'))).status,'disconnected');
});
test('user-input response, host isolation and resume reuse',async t=>{
  const {mgr,event,sent}=setup(t),r=await mgr.create({hostId:'gpu'});event('item/tool/requestUserInput',{questions:[{id:'q',question:'Which?'}]},303);await mgr.decide(r.id,{requestId:303,answers:{q:'A'}});assert.deepEqual(sent.find(m=>m.id===303).result,{answers:{q:{answers:['A']}}});
  event('turn/completed',{turn:{id:'turn-1',status:'completed'}});const again=await mgr.create({hostId:'gpu',nativeId:r.nativeId});assert.equal(again.id,r.id);
  mgr.event('other-host',mgr.connections.get('gpu'),{method:'item/agentMessage/delta',params:{threadId:r.nativeId,itemId:'intruder',delta:'wrong'}});assert.ok(!r.messages.find(m=>m.id==='intruder'));
});
test('Markdown escapes HTML, scripts and code fences',()=>{
  const html=markdown('<img src=x onerror=alert(1)>\n\n```html\n<script>bad()</script>\n```\n\n**bold**');assert.ok(!html.includes('<script>'));assert.ok(!html.includes('<img'));assert.match(html,/&lt;script&gt;/);assert.match(html,/<strong>bold<\/strong>/);
});
test('explicit remote environment persists and takes precedence over interactive proxy startup',()=>{
  const host=validateHost({name:'GPU',hostname:'gpu.example',user:'researcher',port:22,codexEnvFile:'/home/researcher/agent env.sh',codexProxyStartup:true});
  assert.equal(host.codexEnvFile,'/home/researcher/agent env.sh');
  const command=appServerSpec(host).args.at(-1);
  assert.ok(command.includes('agent env.sh'));assert.ok(command.includes('source '));
  assert.ok(!command.includes('proxy_gpt_on'));assert.ok(!command.includes('bash -ic'));
  assert.throws(()=>validateHost({...host,codexEnvFile:'relative/env.sh'}),/绝对路径/);
});
test('GUI leaves CLI approval, network, model and instructions unchanged by default',async t=>{
  const {mgr,sent}=setup(t),r=await mgr.create({hostId:'gpu'});await mgr.send(r.id,'hello');
  for(const request of sent.filter(q=>['thread/start','thread/resume','turn/start'].includes(q.method))){for(const key of ['approvalPolicy','sandbox','sandboxPolicy','model','effort','baseInstructions','developerInstructions'])assert.ok(!(key in request.params),`${request.method} should inherit ${key}`);}
});
test('quota reads are cached, do not resume history, and notifications stay host-scoped',async t=>{
  const {mgr,sent,event}=setup(t),r=await mgr.create({hostId:'gpu'});mgr.loaded.get('gpu').clear();const before=r.revision,starts=sent.filter(q=>q.method==='thread/resume').length;
  const [a,b]=await Promise.all([mgr.usage(r.id),mgr.usage(r.id)]);assert.deepEqual(a,b);assert.equal(sent.filter(q=>q.method==='account/rateLimits/read').length,1);assert.equal(sent.filter(q=>q.method==='thread/resume').length,starts);assert.equal(r.revision,before);
  mgr.event('other',mgr.connections.get('gpu'),{method:'thread/tokenUsage/updated',params:{threadId:r.nativeId,tokenUsage:{last:{totalTokens:1}}}});assert.equal(r.tokenUsage,undefined);
  event('thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:15},total:{totalTokens:40},modelContextWindow:100}});assert.equal(r.tokenUsage.last.totalTokens,15);
  event('account/rateLimits/updated',{});await mgr.usage(r.id);assert.equal(sent.filter(q=>q.method==='account/rateLimits/read').length,2);
});
test('explicit model and permission changes only apply to the selected thread',async t=>{
  const {mgr,sent}=setup(t),r=await mgr.create({hostId:'gpu'});mgr.options=async()=>({models:[{model:'chosen',defaultEffort:'medium',efforts:['medium','high']}]});
  await assert.rejects(mgr.settings(r.id,{model:'missing'}),/未提供/);await assert.rejects(mgr.settings(r.id,{model:'chosen',effort:'bad'}),/不支持/);
  await mgr.settings(r.id,{model:'chosen',effort:'high',permission:'keep'});assert.equal(r.settingsPending,true);await mgr.send(r.id,'apply');
  const turn=sent.find(q=>q.method==='turn/start');assert.equal(turn.params.model,'chosen');assert.equal(turn.params.effort,'high');assert.ok(!('sandboxPolicy' in turn.params));assert.equal(r.settingsPending,false);
});
test('manual compaction completes without leaving the composer permanently busy',async t=>{
  const {mgr,event}=setup(t),r=await mgr.create({hostId:'gpu'});await mgr.compact(r.id);assert.equal(r.status,'working');event('thread/compacted',{});assert.equal(r.status,'ready');assert.equal(r.compacting,false);
});

test('failed quota initialization cannot mark unloaded history as disconnected',async t=>{
  const {mgr,control}=setup(t),r=await mgr.create({hostId:'gpu'});mgr.connections.get('gpu').close();
  r.status='ready';r.error='';const revision=r.revision;control.failInitialize=true;
  const result=await mgr.usage(r.id);
  assert.ok(result.error);assert.equal(r.status,'ready');assert.equal(r.error,'');assert.equal(r.revision,revision);assert.equal(mgr.connections.size,0);
});

test('an established disconnect only affects loaded threads and records safe cause metadata',async t=>{
  const {mgr}=setup(t),r=await mgr.create({hostId:'gpu'}),history={...r,id:'unloaded-record',nativeId:'other-native',messages:[],approvals:[]};mgr.records.set(history.id,history);
  const rpc=mgr.connections.get('gpu');rpc.child.stderr.write('Connection timed out http://user:secret@example.invalid');rpc.child.emit('close',255);
  assert.equal(r.status,'disconnected');assert.equal(r.connectionFailure,'network');assert.equal(r.connectionExitCode,255);assert.ok(r.lastDisconnectAt);assert.ok(!r.error.includes('secret'));assert.equal(history.status,'ready');assert.equal(mgr.connections.size,0);
});

test('late events and disconnect from an old RPC cannot damage its replacement',async t=>{
  const {mgr}=setup(t),r=await mgr.create({hostId:'gpu'}),old=mgr.connections.get('gpu');mgr.connections.delete('gpu');mgr.loaded.delete('gpu');
  const replacement=await mgr.connect('gpu');await mgr.ensure(r);r.status='working';const revision=r.revision;
  old.emit('message',{method:'turn/completed',params:{threadId:r.nativeId,turn:{id:'old',status:'completed'}}});old.emit('disconnect',new Error('old transport'));
  assert.equal(mgr.connections.get('gpu'),replacement);assert.equal(r.status,'working');assert.equal(r.revision,revision);assert.ok(mgr.loaded.get('gpu').has(r.nativeId));old.close();
});

test('a closed cached RPC is replaced before any requests use it',async t=>{
  const {mgr}=setup(t),r=await mgr.create({hostId:'gpu'}),old=mgr.connections.get('gpu');old.close();mgr.connections.set('gpu',old);
  const fresh=await mgr.connect('gpu');assert.notEqual(fresh,old);assert.equal(fresh.closed,false);assert.equal(mgr.loaded.get('gpu').size,0);assert.equal(r.status,'disconnected');
});

test('reconnect preserves the active remote turn instead of marking it ready',async t=>{
  const {mgr,control,sent}=setup(t),r=await mgr.create({hostId:'gpu'});mgr.connections.get('gpu').close();
  control.resumeResult={thread:{id:r.nativeId,status:{type:'active',activeFlags:[]},turns:[{id:'remote-active-turn',status:'inProgress',items:[]}]},cwd:'/data'};
  await mgr.reconnect(r.id);assert.equal(r.status,'working');assert.equal(r.turnId,'remote-active-turn');assert.equal(sent.filter(q=>q.method==='turn/start').length,0);
});

test('send discovering an active remote turn preserves it and never sends the new prompt',async t=>{
  const {mgr,control,sent}=setup(t),r=await mgr.create({hostId:'gpu'});mgr.connections.get('gpu').close();
  control.resumeResult={thread:{id:r.nativeId,turns:[{id:'remote-turn',status:'inProgress',items:[]}]},cwd:'/data'};
  await assert.rejects(mgr.send(r.id,'must not be sent'),/原回合仍在运行/);
  assert.equal(r.status,'working');assert.equal(r.turnId,'remote-turn');assert.equal(sent.filter(q=>q.method==='turn/start').length,0);assert.ok(!r.messages.some(m=>m.text==='must not be sent'));assert.equal(r.error,'');
});

test('an old unfinished history turn cannot make a completed latest turn busy',async t=>{
  const {mgr,control}=setup(t),r=await mgr.create({hostId:'gpu'});mgr.connections.get('gpu').close();
  control.resumeResult={thread:{id:r.nativeId,status:{type:'idle'},turns:[{id:'old-incomplete',status:'inProgress',items:[]},{id:'latest-finished',status:'completed',items:[]}]},cwd:'/data'};
  await mgr.reconnect(r.id);assert.equal(r.status,'ready');assert.equal(r.turnId,null);
});

test('a remote system error takes precedence over an unfinished latest turn on recovery',async t=>{
  const {mgr,control,sent}=setup(t),r=await mgr.create({hostId:'gpu'});mgr.connections.get('gpu').close();
  control.resumeResult={thread:{id:r.nativeId,status:{type:'systemError'},turns:[{id:'unfinished',status:'inProgress',items:[]}]},cwd:'/data'};
  await mgr.reconnect(r.id);assert.equal(r.status,'error');assert.equal(r.turnId,null);assert.match(r.error,/系统错误/);
  mgr.loaded.get('gpu').clear();await assert.rejects(mgr.send(r.id,'must not start'),/系统错误/);assert.equal(sent.filter(q=>q.method==='turn/start').length,0);assert.equal(r.status,'error');
});

test('a timed out resume retires the idle RPC and the next reconnect uses a fresh transport',async t=>{
  const {mgr,control,sent}=setup(t),r=await mgr.create({hostId:'gpu'});r.messages.push({id:'saved',role:'assistant',text:'keep history'});mgr.connections.get('gpu').close();
  const stale=await mgr.connect('gpu'),request=stale.request.bind(stale);stale.request=(method,params,timeout)=>request(method,params,method==='thread/resume'?5:timeout);control.hold.add('thread/resume');
  await assert.rejects(mgr.reconnect(r.id),e=>e.code==='RPC_REQUEST_TIMEOUT'&&e.method==='thread/resume');
  assert.equal(stale.closed,true);assert.equal(mgr.connections.has('gpu'),false);assert.equal(r.status,'disconnected');assert.match(r.error,/thread\/resume 超时/);assert.equal(r.messages[0].text,'keep history');
  control.hold.clear();await mgr.reconnect(r.id);const fresh=mgr.connections.get('gpu'),revision=r.revision;
  assert.notEqual(fresh,stale);assert.equal(r.status,'ready');assert.equal(sent.filter(q=>q.method==='turn/start').length,0);
  const late=control.held[0];late.child.stdout.write(JSON.stringify({id:late.q.id,result:{thread:{id:'wrong-late-thread',turns:[]}}})+'\n');
  assert.equal(r.nativeId,'test-thread');assert.equal(r.revision,revision);assert.equal(mgr.connections.get('gpu'),fresh);
});

test('concurrent reconnects share one resume and hydrate only its current transport',async t=>{
  const {mgr,control,sent}=setup(t),r=await mgr.create({hostId:'gpu'});mgr.connections.get('gpu').close();control.hold.add('thread/resume');
  const first=mgr.reconnect(r.id),second=mgr.reconnect(r.id);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(control.held.length,1);assert.equal(sent.filter(q=>q.method==='thread/resume').length,1);
  const {child,q}=control.held[0];child.stdout.write(JSON.stringify({id:q.id,result:{thread:{id:r.nativeId,status:{type:'active'},turns:[{id:'restored-turn',status:'inProgress',items:[]}]}}})+'\n');
  await Promise.all([first,second]);assert.equal(r.status,'working');assert.equal(r.turnId,'restored-turn');assert.equal(sent.filter(q=>q.method==='turn/start').length,0);
});

test('resume timeout preserves another active conversation, then retires the RPC when it becomes idle',async t=>{
  const {mgr,control,event,sent}=setup(t),active=await mgr.create({hostId:'gpu'});await mgr.send(active.id,'running');
  const r={...active,id:'recover-history',nativeId:'recover-thread',status:'disconnected',messages:[],approvals:[],turnId:null};mgr.records.set(r.id,r);
  const rpc=mgr.connections.get('gpu'),request=rpc.request.bind(rpc);rpc.request=(method,params,timeout)=>request(method,params,method==='thread/resume'?5:timeout);control.hold.add('thread/resume');
  await assert.rejects(mgr.reconnect(r.id),/thread\/resume 超时/);
  assert.equal(rpc.closed,false);assert.equal(mgr.connections.get('gpu'),rpc);assert.equal(active.status,'working');assert.equal(r.status,'disconnected');
  event('turn/completed',{turn:{id:'turn-1',status:'completed'}});control.hold.clear();control.resumeResult={thread:{id:r.nativeId,turns:[]}};
  await mgr.reconnect(r.id);assert.equal(rpc.closed,true);assert.notEqual(mgr.connections.get('gpu'),rpc);assert.equal(r.status,'ready');assert.equal(sent.filter(q=>q.method==='turn/start').length,1);
});

test('send resume timeout can retire its own starting state without submitting the draft',async t=>{
  const {mgr,control,sent}=setup(t),r=await mgr.create({hostId:'gpu'});mgr.connections.get('gpu').close();const rpc=await mgr.connect('gpu'),request=rpc.request.bind(rpc);
  rpc.request=(method,params,timeout)=>request(method,params,method==='thread/resume'?5:timeout);control.hold.add('thread/resume');
  await assert.rejects(mgr.send(r.id,'unsent draft'),/thread\/resume 超时/);assert.equal(rpc.closed,true);assert.equal(r.status,'disconnected');assert.equal(r.messages.length,0);assert.equal(sent.filter(q=>q.method==='turn/start').length,0);
});

test('a non-resume request timeout does not retire a healthy shared RPC',async t=>{
  const {mgr,control}=setup(t),r=await mgr.create({hostId:'gpu'}),rpc=mgr.connections.get('gpu');control.hold.add('account/rateLimits/read');
  await assert.rejects(rpc.request('account/rateLimits/read',{},5),e=>e.code==='RPC_REQUEST_TIMEOUT');
  assert.equal(rpc.closed,false);assert.equal(mgr.connections.get('gpu'),rpc);assert.equal(r.status,'ready');assert.equal(rpc.resumeFailure,undefined);
});
test('locked chat destination retries with latest revision',async t=>{
 const {mgr}=setup(t),r={id:'abc',revision:1};
 const rename=fs.renameSync;
 try{
 fs.renameSync=()=>{throw Object.assign(new Error('locked'),{code:'EPERM'})};
 mgr.persist(r);
 }finally{fs.renameSync=rename}
 r.revision=2;
 await new Promise(resolve=>setTimeout(resolve,220));
 assert.equal(JSON.parse(fs.readFileSync(path.join(mgr.state,'abc.json'))).revision,2);
});
test('released daemon resumes same thread without sending another prompt',async t=>{
 const {mgr,sent}=setup(t),r=await mgr.create({hostId:'gpu'});
 mgr.loaded.get('gpu').clear();
 r.attached=true;
 const connect=mgr.connect.bind(mgr);
 mgr.connect=async route=>{if(route.includes('#'))throw Error('无法安全连接持有该会话');return connect(route)};
 await mgr.reconnect(r.id);
 assert.equal(r.attached,false);
 assert.equal(sent.find(x=>x.method==='thread/resume').params.threadId,'test-thread');
 assert.equal(sent.some(x=>x.method==='turn/start'),false);
});
