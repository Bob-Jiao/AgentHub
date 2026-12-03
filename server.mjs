import http from 'node:http';
import {remoteSettings,accessContext,peerDevices} from './lib/access.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import * as pty from 'node-pty';
import {WebSocketServer} from 'ws';
import {PROVIDERS,quote,cleanPath,agentArgs,validateHost,sshArgs,executable,commandSpec,remoteCommand,pythonExecutable} from './lib/core.mjs';

const ROOT=path.dirname(fileURLToPath(import.meta.url)), STATE=process.env.AGENTHUB_STATE_DIR||path.join(ROOT,'state');
const PORT=Number(process.env.AGENTHUB_PORT||4317), ORIGIN=`http://127.0.0.1:${PORT}`;
const COOKIE=randomBytes(32).toString('hex');
await fsp.mkdir(STATE,{recursive:true});
const configFile=path.join(STATE,'hosts.json'), runsFile=path.join(STATE,'sessions.json');
const load=(file,fallback)=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return fallback;}};
const remoteFile=path.join(STATE,'remote-access.json');
const REMOTE=remoteSettings(fs.existsSync(remoteFile)?JSON.parse(fs.readFileSync(remoteFile,'utf8')):null);
if(REMOTE?.port===PORT)throw new Error('Remote backend must use a separate port');
let config=load(configFile,{hosts:[]}), records=load(runsFile,[]);
records=records.map(r=>({...r,status:['running','starting'].includes(r.status)?'interrupted':r.status}));
const live=new Map(), checks=new Map(), catalogs=new Map(), scanning=new Set();
function persist(){fs.writeFileSync(runsFile,JSON.stringify(records,null,2));}
persist();
const local={id:'local',name:process.platform==='win32'?'本机 Windows':process.platform==='darwin'?'本机 macOS':'本机 Linux',kind:'local',hostname:os.hostname(),defaultCwd:process.env.AGENTHUB_CWD||ROOT};
const hosts=()=>[local,...config.hosts];
function hostBy(id){const h=hosts().find(h=>h.id===id);if(!h)throw new Error('主机不存在');return h;}
function run(file,args,{input='',timeout=20000,max=20_000_000,env={}}={}) {
  return new Promise((resolve,reject)=>{
    const child=spawn(file,args,{windowsHide:true,env:{...process.env,...env},stdio:['pipe','pipe','pipe']});
    let out='',err='',size=0,done=false;
    const finish=(error,code)=>{if(done)return;done=true;clearTimeout(timer);error?reject(error):resolve({out,err,code});};
    const timer=setTimeout(()=>{child.kill();finish(new Error('操作超时，请检查 SSH、主机网络或 Agent 安装'));},timeout);
    child.stdout.on('data',d=>{size+=d.length;if(size>max){child.kill();finish(new Error('输出超出读取上限'));}else out+=d;});
    child.stderr.on('data',d=>{err=(err+d).slice(-12000);});
    child.on('error',e=>finish(e));child.on('close',c=>finish(null,c));child.stdin.on('error',()=>{});child.stdin.end(input);
  });
}
async function python(host,script,request){
  const encoded=Buffer.from(JSON.stringify(request)).toString('base64url');
  const r=host.kind==='local'
    ?await run(pythonExecutable()||'python3',['-',encoded],{input:script,timeout:90000,env:{PYTHONIOENCODING:'utf-8',AGENTHUB_CACHE_DIR:path.join(STATE,'cache')}})
    :await run(executable('ssh')||'ssh',[...sshArgs(host),remoteCommand(host,`python3 - ${quote(encoded)}`)],{input:script,timeout:90000});
  if(r.code!==0)throw new Error(r.err||`读取失败 (${r.code})`);
  try{return JSON.parse(r.out);}catch{throw new Error('主机没有返回有效 JSON；请检查 shell 启动脚本是否打印额外内容。');}
}
const historyScript=fs.readFileSync(path.join(ROOT,'lib/history-probe.py'),'utf8');
const machineScript=fs.readFileSync(path.join(ROOT,'lib/machine-probe.py'),'utf8');
const agyScript=fs.readFileSync(path.join(ROOT,'lib/agy-history.py'),'utf8');
async function checkHost(host){
  checks.set(host.id,{status:'checking',agents:{},checkedAt:new Date().toISOString()});
  try{
    let result;
    if(host.kind==='local') result={platform:process.platform,python:!!pythonExecutable(),agents:Object.fromEntries(PROVIDERS.map(p=>[p.id,{available:!!executable(p.command),path:executable(p.command)}]))};
    else {
      result=await python(host,machineScript,{});
    }
    checks.set(host.id,{...result,status:'online',checkedAt:new Date().toISOString()});
  }catch(e){checks.set(host.id,{status:'offline',error:e.message,agents:{},checkedAt:new Date().toISOString()});}
  return checks.get(host.id);
}
async function scan(host){
  if(scanning.has(host.id))return;scanning.add(host.id);
  try{
    const r=await python(host,historyScript,{operation:'scan'});
    const unique=new Map();
    for(const e of r.entries||[]){if(!e.sessionId)continue;const provider=e.provider==='antigravity'?'agy':e.provider;const item={...e,provider,hostId:host.id,cwd:cleanPath(e.cwd),key:Buffer.from(JSON.stringify([host.id,provider,e.sessionId])).toString('base64url')};unique.set(item.key,item);}
    catalogs.set(host.id,{entries:[...unique.values()],errors:r.errors||[],updatedAt:new Date().toISOString()});
  }catch(e){catalogs.set(host.id,{...(catalogs.get(host.id)||{entries:[]}),errors:[e.message],stale:true});}
  finally{scanning.delete(host.id);}
}
function overview(){return {app:'Agent Hub',version:'0.3.0',remoteUrl:REMOTE?.origin||null,providers:PROVIDERS,hosts:hosts().map(h=>({...h,check:checks.get(h.id)||{status:'unchecked',agents:{}},scanning:scanning.has(h.id),historyCount:catalogs.get(h.id)?.entries.length||0,historyError:catalogs.get(h.id)?.errors||[]})),sessions:records.slice().reverse(),history:[...catalogs.values()].flatMap(c=>c.entries.map(({path:_,...e})=>e)).sort((a,b)=>new Date(b.updatedAt)-new Date(a.updatedAt)),defaultCwd:local.defaultCwd};}
function broadcast(id,msg){for(const client of live.get(id)?.clients||[])if(client.readyState===1)client.send(JSON.stringify(msg));}
function startSession(body){
  const host=hostBy(body.hostId), provider=String(body.provider||'codex'), shell=provider==='shell';
  const cwd=cleanPath(body.cwd||host.defaultCwd),nativeId=String(body.nativeId||'');
  if(!shell)agentArgs(provider,nativeId);
  if(nativeId&&records.some(r=>r.status==='running'&&r.nativeId===nativeId&&r.provider===provider&&r.hostId===host.id))throw new Error('该原生会话已在 Agent Hub 中运行，请打开现有终端');
  if(live.size>=24)throw new Error('最多同时运行 24 个终端，请先结束不用的会话');
  const spec=commandSpec(host,provider,cwd,nativeId,shell);
  const id=randomUUID();
  const rec={id,hostId:host.id,provider,cwd,nativeId,title:String(body.title||`${shell?'SSH / Shell':PROVIDERS.find(p=>p.id===provider).name} · ${cwd.split(/[\\/]/).filter(Boolean).at(-1)||host.name}`).slice(0,150),status:'running',createdAt:new Date().toISOString()};
  const env={...process.env,TERM:'xterm-256color',COLORTERM:'truecolor'};
  // The outer Codex app's sandbox/agent identity must not leak into a child CLI.
  for(const key of Object.keys(env))if(/^(CODEX_THREAD_ID|CODEX_TURN_ID|CODEX_SANDBOX|CODEX_INTERNAL_|CLAUDECODE)/.test(key))delete env[key];
  const terminal=pty.spawn(spec.file,spec.args,{name:'xterm-256color',cols:110,rows:30,cwd:spec.cwd,env,useConpty:true});
  const active={terminal,clients:new Set(),buffer:''};live.set(id,active);records.push(rec);persist();
  terminal.onData(data=>{active.buffer=(active.buffer+data).slice(-1_000_000);broadcast(id,{type:'output',data});});
  terminal.onExit(({exitCode})=>{rec.status=rec.status==='stopping'?'stopped':exitCode===0?'completed':'failed';rec.exitCode=exitCode;rec.endedAt=new Date().toISOString();persist();broadcast(id,{type:'exit',code:exitCode,status:rec.status});for(const c of active.clients)c.close();live.delete(id);});
  return rec;
}
async function body(req){let data='';for await(const c of req){data+=c;if(data.length>65536)throw new Error('请求过大');}return data?JSON.parse(data):{};}
const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
const context=req=>accessContext(req,ORIGIN,REMOTE);
const auth=req=>(req.headers.cookie||'').split(';').some(v=>v.trim()===`${context(req).cookieName}=${COOKIE}`);
const validOrigin=req=>!req.headers.origin||req.headers.origin===context(req).origin;
const handleRequest=async(req,res)=>{
  try{
    const ctx=context(req);
    if(!ctx.allowed){json(res,403,{error:'请使用已授权的 Tailscale 账号访问，或在本机打开工作台'});return;}
    if(!validOrigin(req)||req.headers['sec-fetch-site']==='cross-site'&&req.url!=='/'){json(res,403,{error:'拒绝跨站请求'});return;}
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');
    const url=new URL(req.url,ORIGIN);
    if(url.pathname==='/api/health'){json(res,200,{ok:true,service:'agent-hub'});return;}
    if(url.pathname.startsWith('/api/')){
      if(!auth(req)){json(res,401,{error:'请先打开工作台首页'});return;}
      if(req.method!=='GET'&&(req.headers['x-agenthub-request']!=='1'||req.headers.origin&&req.headers.origin!==context(req).origin)){json(res,403,{error:'请求来源无效'});return;}
      if(url.pathname==='/api/overview'&&req.method==='GET'){json(res,200,overview());return;}
      if(url.pathname==='/api/hosts'&&req.method==='POST'){
        const b=await body(req),h=validateHost(b);
        if(h.id){const index=config.hosts.findIndex(x=>x.id===h.id);if(index<0)throw new Error('主机不存在');if(records.some(r=>r.hostId===h.id&&r.status==='running'))throw new Error('请先结束该主机在工作台中的终端，再修改连接配置');config.hosts[index]=h;checks.delete(h.id);catalogs.delete(h.id);}
        else{h.id=randomUUID();config.hosts.push(h);}
        fs.writeFileSync(configFile,JSON.stringify(config,null,2));json(res,201,h);return;
      }
      if(url.pathname==='/api/tailscale/devices'&&req.method==='GET'){
        const file=process.env.AGENTHUB_TAILSCALE||executable('tailscale')||(process.platform==='win32'?path.join(process.env.ProgramFiles||'C:/Program Files','Tailscale','tailscale.exe'):'tailscale');
        const result=await run(file,['status','--json'],{timeout:12000});
        if(result.code!==0)throw new Error('Tailscale 未运行或未登录');
        const status=JSON.parse(result.out);
        json(res,200,{running:status.BackendState==='Running',devices:peerDevices(status,config.hosts)});return;
      }
      if(url.pathname==='/api/ssh-aliases' &&req.method==='GET'){
        let aliases=[];try{const content=fs.readFileSync(path.join(os.homedir(),'.ssh','config'),'utf8');aliases=[...content.matchAll(/^\s*Host\s+(.+)$/gmi)].flatMap(m=>m[1].split(/\s+/)).filter(s=>/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s));}catch{}json(res,200,{aliases});return;
      }
      const hm=url.pathname.match(/^\/api\/hosts\/([^/]+)\/(check|scan)$/);
      if(hm&&req.method==='POST'){const h=hostBy(hm[1]);if(hm[2]==='check')json(res,200,await checkHost(h));else{void scan(h);json(res,202,{scanning:true});}return;}
      if(url.pathname==='/api/history'&&req.method==='GET'){
        const entry=[...catalogs.values()].flatMap(c=>c.entries).find(e=>e.key===url.searchParams.get('key'));if(!entry)throw new Error('会话已失效，请重新扫描');
        const result=await python(hostBy(entry.hostId),entry.provider==='agy'?agyScript:historyScript,entry.provider==='agy'?{sessionId:entry.sessionId}:{operation:'dialogue',provider:entry.provider,path:entry.path});json(res,200,{...result,entry});return;
      }
      if(url.pathname==='/api/sessions'&&req.method==='POST'){json(res,201,startSession(await body(req)));return;}
      const sm=url.pathname.match(/^\/api\/sessions\/([a-f0-9-]+)\/stop$/);
      if(sm&&req.method==='POST'){const active=live.get(sm[1]);if(!active)throw new Error('终端已结束');records.find(r=>r.id===sm[1]).status='stopping';persist();active.terminal.kill();json(res,200,{ok:true});return;}
      json(res,404,{error:'接口不存在'});return;
    }
    if(req.method!=='GET'&&req.method!=='HEAD'){json(res,405,{error:'Method not allowed'});return;}
    const relative=decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname);
    const file=path.resolve(ROOT,'public','.'+relative),publicRoot=path.join(ROOT,'public')+path.sep;
    if(!file.startsWith(publicRoot)||relative.includes('\0')){json(res,403,{error:'Forbidden'});return;}
    const stat=await fsp.stat(file).catch(()=>null);if(!stat?.isFile()){res.writeHead(404);res.end('Not found');return;}
    if(relative==='/index.html')res.setHeader('Set-Cookie',`${ctx.cookieName}=${COOKIE}; HttpOnly; SameSite=Strict; Path=/${ctx.isRemote?'; Secure':''}`);
    res.setHeader('Content-Security-Policy',`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ${ctx.origin.replace(/^http/,'ws')}; img-src 'self' data:; frame-ancestors 'none'`);
    res.setHeader('Content-Type',({'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.webmanifest':'application/manifest+json'})[path.extname(file)]||'application/octet-stream');res.setHeader('Cache-Control','no-cache');
    if(req.method==='HEAD')res.end();else fs.createReadStream(file).pipe(res);
  }catch(e){json(res,400,{error:e.message});}
};
const server=http.createServer(handleRequest);
const remoteServer=REMOTE?http.createServer(handleRequest):null;
const wss=new WebSocketServer({noServer:true,maxPayload:65536});
const handleUpgrade=(req,socket,head)=>{
  if(!context(req).allowed||!auth(req)||req.headers.origin!==context(req).origin){socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');return;}
  const match=new URL(req.url,ORIGIN).pathname.match(/^\/terminal\/([a-f0-9-]+)$/),active=match&&live.get(match[1]);
  if(!active){socket.end('HTTP/1.1 404 Not Found\r\n\r\n');return;}
  wss.handleUpgrade(req,socket,head,client=>{
    active.clients.add(client);client.send(JSON.stringify({type:'output',data:active.buffer}));
    client.on('message',raw=>{try{const m=JSON.parse(raw);if(m.type==='input'&&typeof m.data==='string')active.terminal.write(m.data);if(m.type==='resize'&&Number.isInteger(m.cols)&&Number.isInteger(m.rows))active.terminal.resize(Math.min(300,Math.max(20,m.cols)),Math.min(100,Math.max(5,m.rows)));}catch{}});
    client.on('close',()=>active.clients.delete(client));
  });
};
server.on('upgrade',handleUpgrade);
remoteServer?.on('upgrade',handleUpgrade);
remoteServer?.listen(REMOTE.port,'127.0.0.1',()=>console.log('Tailscale backend enabled at loopback port '+REMOTE.port));
server.listen(PORT,'127.0.0.1',()=>{console.log(`Agent Hub running at ${ORIGIN}`);for(const h of hosts()){void checkHost(h);void scan(h);}});
function shutdown(){for(const [id,a] of live){const rec=records.find(r=>r.id===id);rec.status='interrupted';try{a.terminal.kill();}catch{}}persist();remoteServer?.close();server.close();setTimeout(()=>process.exit(),300).unref();}
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
