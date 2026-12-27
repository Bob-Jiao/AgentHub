import {writerTransport} from './writer.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {cleanPath,executable,remoteCommand,remoteEnvironment,sshArgs,psQuote,quote} from './core.mjs';
import {normalizeLimits,normalizeTokens} from './usage.mjs';
import {connectionFailure} from './connection-health.mjs';

const busy=s=>['working','starting','awaiting_approval'].includes(s);
const text=v=>typeof v==='string'?v:'';
const trim=v=>text(v).slice(-120000);
export function appServerSpec(host){
  if(host.kind==='ssh'){
    const command='exec '+quote(host.codexChatPath||'codex')+' app-server --listen stdio://';
    if(host.codexEnvFile){
      const script='bash -c '+quote(remoteEnvironment(host)+'source '+quote(host.codexEnvFile)+' >/dev/null 2>&1 || exit 78; '+command);
      return {file:executable('ssh')||'ssh',args:[...sshArgs(host),script],cwd:os.homedir()};
    }
    // Interactive startup scripts may read stdin. Preserve the JSON-RPC pipe on
    // fd 3 and expose it only after the existing proxy helper has completed.
    const inner=remoteEnvironment(host)+'proxy_gpt_on >/dev/null 2>&1 || exit 78; '+command+' <&3';
    const script=host.codexProxyStartup?'bash -c '+quote('exec 3<&0; exec bash -ic '+quote(inner)+' </dev/null'):remoteCommand(host,command);
    return {file:executable('ssh')||'ssh',args:[...sshArgs(host),script],cwd:os.homedir()};
  }
  const bundled=new URL('../runtime/codex/codex-x86_64-pc-windows-msvc.exe',import.meta.url);
  const file=process.env.AGENTHUB_CODEX_EXE||(fs.existsSync(bundled)?fileURLToPath(bundled):executable('codex'));
  if(!file)throw new Error('本机未安装 Codex');
  if(typeof file==='string'&&/\.(cmd|bat)$/i.test(file))return {file:'powershell.exe',args:['-NoLogo','-NoProfile','-Command',`& ${psQuote(file)} app-server --listen stdio://`],cwd:os.homedir()};
  return {file,args:['app-server','--listen','stdio://'],cwd:os.homedir()};
}
export class Rpc extends EventEmitter {
  constructor(child){super();this.child=child;this.pending=new Map();this.seq=0;this.closed=false;this.stderr='';
    const lines=createInterface({input:child.stdout});lines.on('line',line=>{
      let msg;try{msg=JSON.parse(line);}catch{return;}
      if(msg.method){this.emit('message',msg);return;}
      const p=this.pending.get(msg.id);if(!p)return;this.pending.delete(msg.id);clearTimeout(p.timer);
      msg.error?p.reject(new Error(msg.error.message||'Codex 请求失败')):p.resolve(msg.result);
    });
    child.stderr?.on('data',d=>{this.stderr=(this.stderr+d).slice(-2000);});
    child.stdin.on('error',e=>this.fail(e));child.on('error',e=>this.fail(e));
    child.on('close',code=>{const failure=connectionFailure(this.stderr,code);this.fail(Object.assign(new Error(failure.message),{kind:failure.kind,exitCode:Number.isInteger(code)?code:null}));});
  }
  send(value){if(this.closed)throw new Error('Codex 连接已断开');this.child.stdin.write(JSON.stringify(value)+'\n');}
  request(method,params,timeout=60000){return new Promise((resolve,reject)=>{
    const id=++this.seq;const timer=setTimeout(()=>{this.pending.delete(id);reject(Object.assign(new Error(`${method} 超时；请检查连接状态，勿重复提交同一消息。`),{code:'RPC_REQUEST_TIMEOUT',kind:'rpc_timeout',method}));},timeout);
    this.pending.set(id,{resolve,reject,timer});try{this.send({id,method,params});}catch(e){clearTimeout(timer);this.pending.delete(id);reject(e);}
  });}
  fail(error){if(this.closed)return;this.closed=true;this.lastDisconnectAt=new Date().toISOString();this.failure={kind:error.kind||'connection',exitCode:Number.isInteger(error.exitCode)?error.exitCode:null};for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error);}this.pending.clear();this.emit('disconnect',error);}
  close(error=new Error('会话连接已关闭')){this.fail(error);this.child.kill();}
}
export function normalizedItem(item,turnId=''){
  const base={id:item.id||randomUUID(),turnId,type:item.type,status:item.status||'completed'};
  if(item.type==='userMessage')return {...base,role:'user',text:(item.content||[]).map(c=>c.type==='text'?c.text:c.type==='image'?'[图片]':'').join('\n')};
  if(item.type==='agentMessage')return {...base,role:'assistant',text:text(item.text)};
  if(item.type==='reasoning')return null;
  if(item.type==='commandExecution')return {...base,role:'tool',label:'执行命令',text:text(item.command),output:trim(item.aggregatedOutput),exitCode:item.exitCode};
  if(item.type==='fileChange')return {...base,role:'tool',label:'修改文件',text:(item.changes||[]).map(c=>c.path).join('\n'),output:trim((item.changes||[]).map(c=>c.diff||'').join('\n'))};
  if(item.type==='mcpToolCall')return {...base,role:'tool',label:'调用工具',text:[item.server,item.tool].filter(Boolean).join(' / '),output:trim(JSON.stringify(item.result??item.error??''))};
  if(item.type==='webSearch')return {...base,role:'tool',label:'搜索',text:text(item.query)};
  return {...base,role:'tool',label:item.type||'执行过程',text:text(item.text)||text(item.message)};
}
export class ChatManager {
  constructor({state,hostBy,spawnProcess=spawn,terminalBusy=()=>false}){
    this.usageCache=new Map();this.usagePending=new Map();this.resuming=new WeakMap();
    this.state=path.join(state,'chats');fs.mkdirSync(this.state,{recursive:true});this.hostBy=hostBy;this.spawnProcess=spawnProcess;this.terminalBusy=terminalBusy;this.connections=new Map();this.connecting=new Map();this.loaded=new Map();this.records=new Map();this.timers=new Map();this.locks=new Set();
    for(const file of fs.readdirSync(this.state).filter(f=>/^[a-f0-9-]+\.json$/.test(f))){try{const r=JSON.parse(fs.readFileSync(path.join(this.state,file),'utf8'));r.approvals=[];if(busy(r.status)){r.status='interrupted';r.error='服务已重启，可重新连接并检查上次回复。';}this.records.set(r.id,r);}catch{}}
  }
  persist(r,attempt=0){
    const file=path.join(this.state,r.id+'.json'),temp=file+'.tmp';
    clearTimeout(this.timers.get(r.id));
    this.timers.delete(r.id);
    try{fs.writeFileSync(temp,JSON.stringify(r));fs.renameSync(temp,file);}
    catch(error){
      if(!attempt||attempt===6)console.error('Chat save failed, retrying',r.id,error.code);
      this.timers.set(r.id,setTimeout(()=>this.persist(r,attempt+1),Math.min(30000,100*2**attempt)).unref());
    }
  }
  change(r,immediate=false){r.revision=(r.revision||0)+1;r.updatedAt=new Date().toISOString();clearTimeout(this.timers.get(r.id));if(immediate)this.persist(r);else this.timers.set(r.id,setTimeout(()=>this.persist(r),250));}
  get(id){const r=this.records.get(id);if(!r)throw new Error('聊天不存在');return r;}
  list(){return [...this.records.values()].map(({messages,approvals,...r})=>({...r,messageCount:messages.length,approvalCount:approvals.length}));}
  disconnectHost(id){if([...this.records.values()].some(r=>r.hostId===id&&busy(r.status)))throw new Error('请先停止该主机正在生成的对话');for(const [key,rpc] of this.connections)if(key===id||key.startsWith(id+'#'))rpc.close();}
  canRetireResumeRpc(hostId,rpc){return !rpc.pending.size&&![...this.records.values()].some(r=>this.route(r)===hostId&&this.loaded.get(hostId)?.has(r.nativeId)&&busy(r.status));}
  route(r){return r.attached?r.hostId+'#'+r.nativeId:r.hostId;}
  async connect(hostId){
    const existing=this.connections.get(hostId);
    if(existing&&!existing.closed){if(existing.resumeFailure&&this.canRetireResumeRpc(hostId,existing))existing.close(existing.resumeFailure);else return existing;}
    if(existing){this.connections.delete(hostId);this.loaded.delete(hostId);}
    if(this.connecting.has(hostId))return this.connecting.get(hostId);
    const task=(async()=>{
      const [machine,writerId]=hostId.split('#'),host=this.hostBy(machine);
      const spec=appServerSpec(host);const env={...process.env};for(const k of Object.keys(env))if(/^(CODEX_THREAD_ID|CODEX_TURN_ID|CODEX_SANDBOX|CODEX_INTERNAL_|CLAUDECODE)/.test(k))delete env[k];
      const rpc=new Rpc(writerId?writerTransport(host,writerId,this.spawnProcess,env):this.spawnProcess(spec.file,spec.args,{cwd:spec.cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe']}));let established=false;
      rpc.on('message',msg=>this.event(hostId,rpc,msg));rpc.on('disconnect',e=>{
        if(!established||this.connections.get(hostId)!==rpc)return;
        const loaded=this.loaded.get(hostId)||new Set();this.connections.delete(hostId);
        this.loaded.delete(hostId);
        for(const r of this.records.values())if(this.route(r)===hostId&&loaded.has(r.nativeId)){r.status='disconnected';r.error=e.message;r.connectionFailure=e.kind||'connection';r.lastDisconnectAt=rpc.lastDisconnectAt;r.connectionExitCode=rpc.failure?.exitCode??null;r.approvals=[];this.change(r,true);}
      });
      try{await rpc.request('initialize',{clientInfo:{name:'agenthub',title:'AgentHub',version:'0.4.0'},capabilities:{experimentalApi:true,requestAttestation:false}});rpc.send({method:'initialized'});this.connections.set(hostId,rpc);this.loaded.set(hostId,new Set());established=true;return rpc;}catch(e){rpc.close();throw e;}
    })();this.connecting.set(hostId,task);try{return await task;}finally{this.connecting.delete(hostId);}
  }
  hydrate(r,result){
    r.nativeId=result.thread.id;r.cwd=result.cwd||result.thread.cwd||r.cwd;r.model=result.model||r.model||'';
    r.reasoningEffort=result.reasoningEffort??r.reasoningEffort??null;r.modelProvider=result.modelProvider||r.modelProvider||'';
    r.approvalPolicy=result.approvalPolicy??null;r.sandbox=result.sandbox??null;
    if(result.thread.turns?.length){r.messages=[];for(const turn of result.thread.turns)for(const item of turn.items||[]){const m=normalizedItem(item,turn.id);if(m)r.messages.push(m);}}
    const latestTurn=result.thread.turns?.at(-1),systemError=result.thread.status?.type==='systemError';
    const activeTurn=!systemError&&latestTurn?.status==='inProgress'?latestTurn:null;
    const active=!systemError&&(result.thread.status?.type==='active'||!!activeTurn);
    r.turnId=activeTurn?.id||(active?r.turnId||null:null);
    r.status=systemError?'error':active?(r.approvals?.length?'awaiting_approval':'working'):'ready';
    r.error=r.status==='error'?'远端会话报告系统错误，请检查远端运行状态。':'';if(!active)r.approvals=[];else r.approvals??=[];
    delete r.connectionFailure;this.loaded.get(this.route(r))?.add(r.nativeId);this.change(r,true);
  }
  async create(body){
    const host=this.hostBy(body.hostId);let cwd=cleanPath(body.cwd||host.defaultCwd);if(!cwd)throw new Error('请选择工作目录');
    if(host.kind==='ssh'){if(cwd==='~')cwd=undefined;else if(!cwd.startsWith('/'))throw new Error('远端工作目录请填写绝对路径，或 ~');}
    else if(!path.isAbsolute(cwd)||!fs.existsSync(cwd)||!fs.statSync(cwd).isDirectory())throw new Error('本机工作目录不存在，请选择有效目录');
    const nativeId=text(body.nativeId);if(nativeId&&!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(nativeId))throw new Error('无效的会话 ID');
    const fork=body.action==='fork',attach=body.action==='takeover';
    if((fork||attach)&&!nativeId)throw new Error('请选择已有会话');
    if(!fork&&this.terminalBusy(host.id,nativeId))throw new Error('该会话正在原生终端运行，请先在那里结束会话后再恢复为聊天。');
    const previous=!fork&&nativeId&&[...this.records.values()].find(r=>r.hostId===host.id&&r.nativeId===nativeId);if(previous&&(!attach||busy(previous.status)||this.loaded.get(this.route(previous))?.has(nativeId))){await this.ensure(previous);return previous;}
    const lock=host.id+':'+(nativeId||'new');if(this.locks.has(lock))throw new Error('该设备正在打开会话，请稍候');this.locks.add(lock);
    try{
      let result,attached=false;
      try{
        const rpc=await this.connect(host.id);
        result=await rpc.request(fork?'thread/fork':nativeId?'thread/resume':'thread/start',{
          ...(nativeId?{threadId:nativeId}:{}),cwd,...(text(body.model)?{model:body.model}:{}),...(!nativeId||fork?{ephemeral:false}:{}),...(fork?{excludeTurns:true}:{})
        });
      }catch(e){
        if(!attach||!/already has an active writer/i.test(e.message))throw e;
        const route=host.id+'#'+nativeId;
        const rpc=await this.connect(route);
        try{result=await this.attachWriter(rpc,nativeId);attached=true;}
        catch(err){rpc.close();throw err;}
      }
      if(!result.thread?.id||fork&&result.thread.id===nativeId||!fork&&nativeId&&nativeId!==result.thread.id)throw new Error('Codex 返回的会话 ID 不符合预期');
      if(attached||fork)await this.preview(host.id,nativeId,result);
      const r=previous||{id:randomUUID(),mode:'chat',provider:'codex',hostId:host.id,nativeId:'',cwd,title:text(body.title).slice(0,150)||'新对话',createdAt:new Date().toISOString(),messages:[],approvals:[],revision:0};
      r.attached=attached;
      if(fork){r.forkedFrom=nativeId;r.title='副本 · '+r.title;}
      this.records.set(r.id,r);this.hydrate(r,result);return r;
    }finally{this.locks.delete(lock);}
  }
  async attachWriter(rpc,id){
    const {thread}=await rpc.request('thread/read',{threadId:id,includeTurns:false});
    if(thread?.id!==id||thread.status?.type!=='idle')throw new Error('原会话不处于空闲状态，请等任务结束或复制上下文。');
    const result=await rpc.request('thread/resume',{threadId:id,excludeTurns:true});
    if(result.thread?.id!==id)throw new Error('未能接入指定会话');
    return result;
  }
  async preview(hostId,id,result){
    if(!this.readPreview||result.thread.turns?.length)return;
    try{
      const rows=await this.readPreview(hostId,id);
      result.thread.turns=[{id:'history',status:'completed',items:rows.map(({role,text})=>role==='user'?{type:'userMessage',content:[{type:'text',text}]}:{type:'agentMessage',text})}];
    }catch{ /* live thread remains available if preview cannot be read */ }
  }
  async ensure(r){
    let route=this.route(r),rpc;
    try{rpc=await this.connect(route);}
    catch(error){
      // A former daemon may have released the thread. Normal resume still
      // enforces Codex's writer lock. Keep the saved route until it succeeds.
      if(!r.attached||!error.message.includes('无法安全连接持有该会话'))throw error;
      route=r.hostId;
      rpc=await this.connect(route);
    }
    if(route===this.route(r)&&this.loaded.get(route)?.has(r.nativeId))return rpc;
    if(this.terminalBusy(r.hostId,r.nativeId))throw new Error('该会话正在终端运行，请先结束终端');
    let resumes=this.resuming.get(rpc);if(!resumes){resumes=new Map();this.resuming.set(rpc,resumes);}
    if(resumes.has(r.nativeId))return resumes.get(r.nativeId);
    const task=(async()=>{
      try{
        const attached=route!==r.hostId;
        const result=attached?await this.attachWriter(rpc,r.nativeId):await rpc.request('thread/resume',{threadId:r.nativeId,cwd:r.cwd});
        if(attached&&!r.messages.length)await this.preview(r.hostId,r.nativeId,result);
        if(rpc.closed||this.connections.get(route)!==rpc||result.thread?.id!==r.nativeId)throw new Error('恢复时连接已更换，请重新连接原会话。');
        r.attached=attached;
        this.hydrate(r,result);return rpc;
      }catch(e){
        if(e.code==='RPC_REQUEST_TIMEOUT'&&e.method==='thread/resume'&&this.connections.get(this.route(r))===rpc){
          // Resume has no prompt to replay. Retire a stalled, idle transport, but
          // never interrupt another loaded conversation or an outstanding request.
          rpc.resumeFailure=e;if(this.canRetireResumeRpc(this.route(r),rpc))rpc.close(e);
          r.status='disconnected';r.error=e.message;r.connectionFailure=e.kind;r.lastResumeErrorAt=new Date().toISOString();this.change(r,true);
        }
        throw e;
      }
    })();resumes.set(r.nativeId,task);try{return await task;}finally{if(resumes.get(r.nativeId)===task)resumes.delete(r.nativeId);}
  }
  async steer(id,prompt,expectedTurnId){
    const r=this.get(id),rpc=this.connections.get(this.route(r));
    prompt=text(prompt).trim();
    if(!prompt||prompt.length>30000)throw Error('请输入 1–30000 字的消息');
    if(!rpc||rpc.closed||r.status!=='working'||!r.turnId||r.turnId!==expectedTurnId||r.compacting)
      throw Error('原回复已变化，未追加指令。请检查后再发送。');
    const key='steer:'+id;
    if(this.locks.has(key))throw Error('上一条追加指令还在提交');
    this.locks.add(key);
    try{
      await rpc.request('turn/steer',{threadId:r.nativeId,expectedTurnId,input:[{type:'text',text:prompt}]});
      return {ok:true};
    }finally{this.locks.delete(key);}
  }
  async send(id,prompt){
    const r=this.get(id);prompt=text(prompt).trim();if(!prompt||prompt.length>30000)throw new Error('请输入 1–30000 字的消息');if(busy(r.status))throw new Error('请等当前回复完成或先停止生成');
    r.status='starting';r.error='';this.change(r,true);
    let restoredActive=false;
    try{
      const rpc=await this.ensure(r);
      if(['working','awaiting_approval'].includes(r.status)){restoredActive=true;throw new Error('远端原回合仍在运行，已恢复其状态；本次消息未发送，请等待完成。');}
      if(r.status==='error')throw new Error(r.error||'远端会话状态异常，本次消息未发送。');
      r.status='working';r.error='';r.plan=[];if(r.title==='新对话')r.title=prompt.slice(0,50);
      const pendingId=randomUUID();r.messages.push({id:pendingId,type:'userMessage',role:'user',text:prompt,status:'pending'});this.change(r,true);
      const result=await rpc.request('turn/start',{threadId:r.nativeId,input:[{type:'text',text:prompt}],cwd:r.cwd,...(r.overrides||{})});
      if(r.overrides?.model)r.model=r.overrides.model;if(r.overrides?.effort)r.reasoningEffort=r.overrides.effort;
      if(r.overrides?.approvalPolicy)r.approvalPolicy=r.overrides.approvalPolicy;if(r.overrides?.sandboxPolicy)r.sandbox=r.overrides.sandboxPolicy;r.settingsPending=false;
      r.turnId=result.turn.id;this.change(r,true);return r;
    }catch(e){if(!restoredActive){r.status=e.code==='RPC_REQUEST_TIMEOUT'&&e.method==='thread/resume'?'disconnected':'error';r.error=e.message;this.change(r,true);}throw e;}
  }
  async interrupt(id){const r=this.get(id);const rpc=this.connections.get(this.route(r));if(!rpc||!r.turnId)throw new Error('当前没有可中断的生成');await rpc.request('turn/interrupt',{threadId:r.nativeId,turnId:r.turnId});return {ok:true};}
  async reconnect(id){const r=this.get(id);if(busy(r.status))throw new Error('会话仍在运行');const before=r.revision;await this.ensure(r);if(!busy(r.status)&&!(r.revision!==before&&r.status==='error')){r.status='ready';r.error='';this.change(r,true);}return r;}
  async options(id){
    const r=this.get(id),rpc=await this.ensure(r),models=[];let cursor=null;
    for(let page=0;page<10;page++){
      const result=await rpc.request('model/list',{cursor,limit:100},15000);
      for(const m of result.data||[])if(!m.hidden)models.push({model:m.model,name:m.displayName,defaultEffort:m.defaultReasoningEffort,efforts:(m.supportedReasoningEfforts||[]).map(e=>e.reasoningEffort)});
      cursor=result.nextCursor;if(!cursor)break;
    }
    return {models,model:r.overrides?.model||r.model,effort:r.overrides?.effort||r.reasoningEffort,approvalPolicy:r.overrides?.approvalPolicy||r.approvalPolicy,sandbox:r.overrides?.sandboxPolicy||r.sandbox};
  }
  async settings(id,body){
    const r=this.get(id);if(busy(r.status))throw new Error('请等当前回复完成后再修改设置');
    const options=await this.options(id),overrides={...(r.overrides||{})};
    if(busy(r.status))throw new Error('请等当前回复完成后再修改设置');
    if(body.model){const m=options.models.find(m=>m.model===body.model);if(!m)throw new Error('该主机未提供所选模型');if(body.effort&&!m.efforts.includes(body.effort))throw new Error('该模型不支持所选推理强度');overrides.model=m.model;overrides.effort=body.effort||m.defaultEffort;}
    if(body.permission&&body.permission!=='keep'){
      const policies={read:{approvalPolicy:'on-request',sandboxPolicy:{type:'readOnly'}},workspace:{approvalPolicy:'on-request',sandboxPolicy:{type:'workspaceWrite',writableRoots:[r.cwd],networkAccess:false}},full:{approvalPolicy:'never',sandboxPolicy:{type:'dangerFullAccess'}}};
      if(!policies[body.permission])throw new Error('无效的权限设置');Object.assign(overrides,policies[body.permission]);
    }
    r.overrides=overrides;r.settingsPending=true;this.change(r,true);return r;
  }
  async compact(id){const r=this.get(id);if(busy(r.status))throw new Error('请先等当前回复完成');r.status='starting';this.change(r,true);try{const rpc=await this.ensure(r);r.status='working';r.compacting=true;this.change(r,true);await rpc.request('thread/compact/start',{threadId:r.nativeId});return {ok:true};}catch(e){r.compacting=false;r.status='error';r.error=e.message;this.change(r,true);throw e;}}
  async usage(id){
    const r=this.get(id),loaded=this.loaded.get(this.route(r))?.has(r.nativeId),key=r.hostId+':'+(loaded?r.modelProvider||'default':'default');
    const cached=this.usageCache.get(key);
    if(cached&&Date.now()-cached.fetchedAt<30000)return cached;
    if(this.usagePending.has(key))return this.usagePending.get(key);
    const task=(async()=>{
      try{
        // Reading quota must not resume a thread or change an active conversation.
        if(!loaded&&r.modelProvider&&r.modelProvider!=='openai')throw new Error('provider unavailable');
        const rpc=await this.connect(this.route(r));
        const result=await rpc.request('account/rateLimits/read',{excludeResetCreditDetails:true,...(loaded?{threadId:r.nativeId}:{})},15000);
        const buckets=normalizeLimits(result),value={buckets,scope:loaded?'thread':'default',updatedAt:new Date().toISOString(),fetchedAt:Date.now(),error:buckets.some(b=>b.windows.length||b.credits||b.individualLimit)?'':'当前登录方式未提供额度信息'};
        this.usageCache.set(key,value);return value;
      }catch{
        const value={buckets:cached?.buckets||[],scope:cached?.scope||'default',updatedAt:cached?.updatedAt||null,fetchedAt:Date.now(),error:'暂时无法读取账号额度，请稍后刷新；这不影响已连接的对话。'};
        this.usageCache.set(key,value);return value;
      }
    })();this.usagePending.set(key,task);try{return await task;}finally{this.usagePending.delete(key);}
  }
  async decide(id,body){
    const r=this.get(id);const a=r.approvals.find(a=>String(a.id)===String(body.requestId));if(!a)throw new Error('请求已失效');const rpc=this.connections.get(this.route(r));if(!rpc)throw new Error('连接已断开');let result;
    if(a.kind==='approval'){if(!['accept','decline','cancel'].includes(body.decision))throw new Error('无效的审批决定');if(a.availableDecisions?.length&&!a.availableDecisions.includes(body.decision))throw new Error('此操作不支持该审批决定');result={decision:body.decision};}
    else if(a.kind==='input'){const answers={};for(const q of a.questions||[]){const v=body.answers?.[q.id];if(typeof v!=='string'||v.length>20000)throw new Error('请填写所有问题');answers[q.id]={answers:[v]};}result={answers};}
    else throw new Error('不支持的交互请求');
    rpc.send({id:a.id,result});r.approvals=r.approvals.filter(x=>x!==a);r.status=r.approvals.length?'awaiting_approval':'working';this.change(r,true);return {ok:true};
  }
  event(hostId,rpc,msg){
    if(rpc.closed||this.connections.get(hostId)!==rpc)return;
    if(msg.method==='account/rateLimits/updated'){for(const key of this.usageCache.keys())if(key.startsWith(hostId+':'))this.usageCache.delete(key);return;}
    const p=msg.params||{};const threadId=p.threadId||p.thread?.id||p.conversationId;
    const r=[...this.records.values()].find(r=>this.route(r)===hostId&&r.nativeId===threadId);
    if(msg.id!==undefined){
      if(!r&&hostId.includes('#'))return;
      if(!r){rpc.send({id:msg.id,error:{code:-32601,message:'Request is not supported by AgentHub'}});return;}
      if(['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(msg.method)){
        r.approvals.push({id:msg.id,kind:'approval',method:msg.method,reason:text(p.reason),command:text(p.command),cwd:p.cwd||r.cwd,availableDecisions:p.availableDecisions?.filter(x=>typeof x==='string')});
      }else if(msg.method==='item/tool/requestUserInput')r.approvals.push({id:msg.id,kind:'input',questions:p.questions||[]});
      else {rpc.send({id:msg.id,error:{code:-32601,message:'此交互尚未支持，请在原生客户端处理。'}});r.error='模型请求了暂未支持的交互：'+msg.method;this.change(r,true);return;}
      r.status='awaiting_approval';this.change(r,true);return;
    }
    if(!r)return;
    if(msg.method==='thread/tokenUsage/updated'){r.tokenUsage=normalizeTokens(p.tokenUsage);}
    else if(msg.method==='turn/started'){r.turnId=p.turn.id;r.status='working';}
    else if(msg.method==='turn/completed'){r.compacting=false;r.status=p.turn.status==='failed'?'error':'ready';r.error=p.turn.error?.message||'';r.approvals=[];}
    else if(msg.method==='thread/compacted'){if(r.compacting){r.compacting=false;r.status='ready';}else return;}
    else if(msg.method==='error'){r.error=[p.error?.message||p.message||'模型请求失败',p.error?.additionalDetails].filter(Boolean).join('\n');if(!p.willRetry)r.status='error';}
    else if(msg.method==='item/started'||msg.method==='item/completed'){
      const m=normalizedItem(p.item,p.turnId);if(!m)return;
      if(m.role==='user'){const pending=r.messages.find(x=>x.role==='user'&&x.status==='pending'&&x.text===m.text);if(pending)r.messages.splice(r.messages.indexOf(pending),1);}
      const old=r.messages.find(x=>x.id===m.id);if(old)Object.assign(old,m);else r.messages.push(m);
    }else if(msg.method==='item/agentMessage/delta'){
      let m=r.messages.find(x=>x.id===p.itemId);if(!m){m={id:p.itemId,role:'assistant',type:'agentMessage',text:'',status:'inProgress'};r.messages.push(m);}m.text+=text(p.delta);
    }else if(msg.method==='item/commandExecution/outputDelta'){
      const m=r.messages.find(x=>x.id===p.itemId);if(m)m.output=trim((m.output||'')+text(p.delta));
    }else if(msg.method==='turn/plan/updated')r.plan=(p.plan||[]).map(x=>({step:x.step,status:x.status}));
    else return;
    this.change(r,msg.method==='turn/completed');
  }
  close(){for(const rpc of this.connections.values())rpc.close();for(const timer of this.timers.values())clearTimeout(timer);for(const r of this.records.values())this.persist(r);}
}
