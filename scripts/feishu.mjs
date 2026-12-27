import fs from 'node:fs'
import {spawn,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createHash} from 'node:crypto'
import {createInterface} from 'node:readline'
import {pathToFileURL} from 'node:url'
import net from 'node:net'
import {planner} from './sol.mjs'
import {results} from './results.mjs'
import {panel} from './cards.mjs'
import {mobilePortal} from './mobile.mjs'

const help = name=>`AgentHub · Sol

💬 直接说需求，确认后派发
「帮我在 ${name} 上检查磁盘空间」

📋 查状态
结果 ${name} agy ｜ 结果 任务编号
主机 ｜ 进度 ｜ 进度 ${name}
进度 编号 ｜ 订阅 编号 ｜ 退订 编号

⚡ 快捷指令直接执行
任务 ${name} 检查实验进度
实验 ${name} 运行最小测试
继续 编号 补充要求

继续仅限飞书任务。审批请回工作台。`
const title=s=>{
  const t=String(s||'').replace(/\s+/g,' ').trim()
  if(!t||/https?:|token|secret|密码|密钥|[a-z0-9_-]{28}/i.test(t))return '工作台会话'
  return Array.from(t).slice(0,25).join('')+(Array.from(t).length>25?'…':'')
}
const icons={working:'🟢',starting:'🟢',awaiting_approval:'🟠',ready:'⚪',error:'🔴',interrupted:'🟡',disconnected:'🟡'}
const summary=(r,a)=> (icons[r.status]||'•')+' '+a+' · '+title(r.title)+'\n'+(labels[r.status]||'待核实')+'  ·  '+r.id.slice(0,8)
const labels={starting:'启动中',working:'执行中',awaiting_approval:'等待你在工作台处理',ready:'本轮已结束',error:'请求失败',interrupted:'已中断',disconnected:'连接断开，执行结果待核实'}
const hash=s=>createHash('sha256').update(s).digest('hex').slice(0,32)
export function accept(e,owner,now=Date.now()){
  return /^ou_\w+$/.test(owner)&&e?.sender_id===owner&&e.sender_type==='user'&&e.chat_type==='p2p'&&
    e.type==='im.message.receive_v1'&&e.message_type==='text'&&/^om_[\w-]+$/.test(e.message_id)&&
    Math.abs(now-Number(e.create_time))<300000&&typeof e.content==='string'&&e.content.length<=20000
}
export function describe(r,alias,experiment=false){
  const m=(r.messages||[]).filter(x=>x.turnId===r.turnId)
  const commands=m.filter(x=>x.type==='commandExecution')
  const plan=r.plan||[]
  const last=m.filter(x=>x.type==='agentMessage').at(-1)?.text?.trim()||''
  const result=last.endsWith('[实验成功]')?'Agent 报告实验成功':last.endsWith('[实验失败]')?'Agent 报告实验失败':'实验结果待核实'
  return [summary(r,alias),
    plan.length?'计划已完成 '+plan.filter(x=>x.status==='completed').length+'/'+plan.length:'',
    commands.length?'命令 '+commands.length+' 条，失败 '+commands.filter(x=>x.status==='failed').length+' 条':'',
    r.status==='ready'?(experiment?result:'请在工作台核对实验结果，后台作业可能仍在运行。'):''
  ].filter(Boolean).join('\n')
}
export function bridge(cfg,db,save,api,think){
  const chat=planner(think)
  const example=Object.keys(cfg.hosts)[0]||'主机简称'
  const alias=r=>Object.keys(cfg.hosts).find(k=>cfg.hosts[k]===r.hostId)
  const watch=(r,created,experiment=db.jobs[r.id]?.experiment)=>{db.jobs[r.id]={host:r.hostId,created,experiment,last:r.status,turn:r.turnId};save()}
  async function handle(text,onSubmitted){
    const [,cmd,arg='',prompt='']=text.trim().match(/^(\S+)(?:\s+(\S+))?(?:\s+([\s\S]+))?$/)||[]
    if(['帮助','help','/help'].includes(cmd))return help(example)
    if(!['主机','任务','实验','继续','进度','订阅','退订'].includes(cmd))return chat(text.trim(),Object.keys(cfg.hosts),handle)
    const o=await api('overview')
    if(cmd==='主机')return o.hosts.filter(h=>alias({hostId:h.id})).map(h=>alias({hostId:h.id})+' · '+({online:'🟢 在线',degraded:'🟡 连接不稳',offline:'🔴 离线',unchecked:'尚未检测',error:'🔴 连接异常'}[h.check?.status]||'待核实')).join('\n')||'未配置主机'
    const sessions=o.sessions.filter(r=>r.mode==='chat'&&alias(r))
    if(cmd==='进度'&&(!arg||Object.hasOwn(cfg.hosts,arg.toLowerCase()))){
      const rows=sessions.filter(r=>!arg||alias(r)===arg.toLowerCase())
      const active=rows.filter(r=>['starting','working','awaiting_approval'].includes(r.status))
      const recent=rows.filter(r=>!active.includes(r))
      const list=rs=>rs.map(r=>summary(r,alias(r))+(db.jobs[r.id]&&!db.jobs[r.id].muted?'  ★':'')).join('\n\n')
      return rows.length?['进行中 '+active.length+'  ·  共 '+rows.length+' 条',list(active.slice(0,10)),recent.length?'最近更新\n'+list(recent.slice(0,5)):'','按机器筛选可发「进度 '+example+'」'].filter(Boolean).join('\n\n'):'没有工作台对话'
    }
    let r
    if(cmd==='任务'||cmd==='实验'){
      const name=arg.toLowerCase()
      if(!Object.hasOwn(cfg.hosts,name)||!prompt.trim())return '格式为「任务 主机简称 任务说明」。发送「主机」查看可选设备。'
      const hostId=cfg.hosts[name]
      if(!o.hosts.some(h=>h.id===hostId))return '主机未找到'
      r=await api('chats',{hostId,title:title(prompt)})
      if(r.hostId!==hostId||!r.id)throw Error()
      await api('chats/'+r.id+'/settings',{permission:'workspace'})
    }else{
      const matches=sessions.filter(s=>/^[a-f0-9-]{8,36}$/.test(arg)&&s.id.startsWith(arg))
      if(matches.length!==1)return '请提供唯一会话编号，发送「进度」查看最近会话。'
      r=await api('chats/'+matches[0].id)
      if(r.id!==matches[0].id||!alias(r))throw Error()
      if(cmd==='进度')return describe(r,alias(r),db.jobs[r.id]?.experiment)
      if(cmd==='退订'){if(db.jobs[r.id])db.jobs[r.id].muted=true;save();return '已退订 '+arg}
      if(cmd==='订阅'){watch(r,!!db.jobs[r.id]?.created);return '已订阅 '+arg+'\n'+describe(r,alias(r))}
      if(!db.jobs[r.id]?.created||db.jobs[r.id].host!==r.hostId||!prompt.trim())return '只能继续由飞书创建的任务，请附上补充要求。'
      if(r.status!=='ready')return describe(r,alias(r))+'\n未追加，请等会话就绪。'
      if(r.overrides?.sandboxPolicy?.type!=='workspaceWrite'||r.overrides?.approvalPolicy!=='on-request')return '权限已变更，请回工作台操作。'
    }
    const experiment=cmd==='实验'||!!db.jobs[r.id]?.experiment
    const instruction='\n\n请跟踪本次实验直到结束，核对退出码和结果文件。最后单独写一行 [实验成功] 或 [实验失败]。仅提交、仍在运行或无法核验时写 [待核实]，不要猜测。'
    const result=await api('chats/'+r.id+'/send',{prompt:experiment?prompt+instruction:prompt})
    watch(result,true,experiment)
    if(typeof onSubmitted==='function')onSubmitted(result)
    return '已提交 '+describe(result,alias(result))
  }
  function ingest(e){
    if(!accept(e,cfg.owner))return false
    const id=hash(e.message_id)
    if(db.seen[id])return false
    db.seen[id]=Date.now()
    for(const k in db.seen)if(db.seen[k]<Date.now()-86400000)delete db.seen[k]
    save()
    return id
  }
  async function poll(){
    for(const [id,j] of Object.entries(db.jobs)){
      if(j.muted||!Object.values(cfg.hosts).includes(j.host))continue
      const r=await api('chats/'+id+'?revision='+j.rev)
      if(r.unchanged||r.id!==id||r.hostId!==j.host||db.jobs[id]!==j)continue
      if((r.status!==j.last||r.turnId!==j.turn)&&['awaiting_approval','ready','error','interrupted','disconnected'].includes(r.status)&&!(r.status==='ready'&&db.results&&r.messages?.some(m=>m.turnId===r.turnId&&m.type==='agentMessage'&&m.status==='completed'))){
        db.out[hash(id+'-'+r.turnId+'-'+r.status+'-'+r.revision)]=describe(r,alias(r),j.experiment)
      }
      Object.assign(j,{last:r.status,turn:r.turnId,rev:r.revision});save()
    }
  }
  return {handle,ingest,poll}
}
async function main(){
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''))
  const cfg=read('state/feishu.json')
  const file='state/feishu-jobs.json'
  const log=msg=>fs.appendFileSync('logs/feishu.log',new Date().toISOString()+' '+msg+'\n')
  const lock=net.createServer(s=>s.destroy())
  lock.on('error',()=>process.exit(1))
  await new Promise(resolve=>lock.listen('\\\\.\\pipe\\agenthub-feishu-'+hash(process.cwd()),resolve))
  const binding=hash(cfg.app+':'+cfg.owner)
  const db=fs.existsSync(file)?read(file):{binding,seen:{},jobs:{},out:{}}
  if(db.binding!==binding||!/^ou_\w+$/.test(cfg.owner))throw Error()
  const save=()=>{fs.writeFileSync(file+'.tmp',JSON.stringify(db));fs.renameSync(file+'.tmp',file)}
  const run=async args=>(await promisify(execFile)(cfg.cli,args,{windowsHide:true,timeout:30000})).stdout
  const check=async()=>{
    const auth=JSON.parse(await run(['auth','status','--json']))
    if(auth.appId!==cfg.app||auth.identities?.user?.openId!==cfg.owner)throw Error()
  }
  const url='http://127.0.0.1:4317/'
  let cookie
  async function api(path,data){
    if(!cookie)cookie=(await fetch(url,{redirect:'error',signal:AbortSignal.timeout(5000)})).headers.get('set-cookie').split(';')[0]
    const r=await fetch(url+'api/'+path,{redirect:'error',signal:AbortSignal.timeout(100000),method:data?'POST':'GET',
      headers:{cookie,'X-AgentHub-Request':'1','Content-Type':'application/json'},body:JSON.stringify(data)})
    if(!r.ok){cookie=null;throw Error()}
    return r.json()
  }
  const b=bridge(cfg,db,save,api)
  const feed=results(cfg,db,save,log)
  const cards=panel(cfg,db,save,api,b,feed)
  let mobile
  if(fs.existsSync('state/feishu-mobile.json')){
    try{
      await check()
      const portal=mobilePortal({origin:read('state/feishu-mobile.json').origin,cfg,db,api,bridge:b,feed})
      portal.server.on('error',()=>{mobile=null;log('mobile unavailable')})
      portal.server.listen(4332,'127.0.0.1',()=>{mobile=portal;log('mobile ready')})
    }catch{log('mobile initialization failed')}
  }
  async function reply(text){
    const q=text.trim()
    if(q==='退出手机版'){mobile?.revoke();return '已注销所有移动登录。'}
    if(q==='手机版'||q==='移动工作台')return mobile?{mobileEntry:true}:'移动入口未启用。'
    if(mobile&&['帮助','/help','help'].includes(q))return '发送「手机版」获取登录码和入口，发送「退出手机版」注销所有设备。\n\n'+await b.handle(q)
    if(/^(工作台|面板|agenthub)$/i.test(q))return cards.render()
    if(/^结果(?:\s|$)/.test(q))return feed.lookup(q.slice(2).trim())
    if(/最新(?:的)?(?:结果|输出|回复)/.test(q)&&!/^任务 |^实验 |^继续 /.test(q)){
      const keys=[...Object.keys(cfg.hosts),'agy','claude','codex'].filter(k=>q.toLowerCase().includes(k))
      keys.push(...(q.match(/[a-z0-9]+(?:-[a-z0-9]+)+/ig)||[]))
      if(keys.length)return feed.lookup(keys.join(' '))
    }
    return b.handle(text)
  }
  let sending=false
  async function flush(){
    if(sending)return
    sending=true
    try{
      for(const [key,text] of Object.entries(db.out)){
        await check()
        const payload=text?.mobileEntry===true&&mobile
          ?['--text','AgentHub 移动工作台\n'+mobile.origin+'/\n\n一次性登录码  '+mobile.issue()+'\n5 分钟内有效，仅限本人使用。请勿转发。']
          :typeof text==='string'?['--text',text]:['--msg-type','interactive','--content',JSON.stringify(text)]
        try{await run(['im','+messages-send','--as','bot','--user-id',cfg.owner,'--idempotency-key',key,...payload])}
        catch(e){log('send error '+(e.stderr?.match(/"code":\s*\d+/)?.[0]||e.code));if(typeof text==='object')db.out[key]='卡片发送失败，请发「工作台」重试。';continue}
        delete db.out[key];save();log('delivered')
      }
    }catch{log('delivery pending')}finally{sending=false}
  }
  let queue=Promise.resolve()
  function listen(channel){
    const child=spawn(cfg.cli,['event','consume',channel,'--as','bot'],{windowsHide:true,stdio:['pipe','pipe','pipe']})
    child.stderr.on('data',d=>{if(/feishu-websocket: connected|ready event_key/.test(d))log('listener ready')})
    child.on('error',()=>log('listener unavailable'))
    child.on('close',()=>{log('listener closed '+channel);setTimeout(()=>connect(channel),30000)})
    createInterface({input:child.stdout}).on('line',line=>{
      let e
      try{e=JSON.parse(line)}catch{return}
      const click=channel==='card.action.trigger'
      const key=click?hash('card:'+e.event_id):b.ingest(e)
      if(!key)return
      if(click&&db.seen[key])return
      const op=click?cards.event(e):null
      if(click&&!op){log('ignored fields '+Object.keys(e).join(',')+' owner='+String(e.operator_id===cfg.owner)+' tag='+String(e.action_tag==='button')+' type='+String(e.type===channel)+' age='+String(Date.now()-Number(e.timestamp))+' id='+Boolean(e.event_id)+' value='+typeof e.action_value);return}
      if(click){db.seen[key]=Date.now();save();log('card '+op.kind)}
      log('owner command')
      queue=queue.then(async()=>{
        try{db.out[key]=click?await cards.render(op):await reply(e.content)}
        catch{db.out[key]='操作未确认，请先查「进度」并核对工作台，避免重复下发。'}
        save();void flush()
      })
    })
  }
  async function connect(channel){
    try{await check();listen(channel)}catch{log('binding check failed');setTimeout(()=>connect(channel),60000)}
  }
  async function tick(){
    try{await b.poll()}catch{log('poll failed')}
    void flush();setTimeout(tick,12000)
  }
  async function collect(){
    try{await feed.terminals();void flush()}catch{log('terminal collection failed')}
    setTimeout(collect,35000)
  }
  function scan(){
    try{feed.chats();void flush()}catch{log('chat collection failed')}
  }
  save();log('started '+process.pid);scan();setInterval(scan,5000);void collect();await connect('im.message.receive_v1');await connect('card.action.trigger');void tick()
  if(process.argv.includes('--send-panel')){
    db.out[hash('panel-'+Date.now())]=await cards.render()
    save();void flush()
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{console.error('Feishu startup failed');process.exit(1)})
