import http from 'node:http'
import fs from 'node:fs'
import {randomBytes,randomInt,createHash} from 'node:crypto'
import {clean} from './results.mjs'

const digest=s=>createHash('sha256').update(s).digest('hex')
const token=()=>randomBytes(32).toString('hex')
const hour=3600000
const cookieName='__Host-agenthub-mobile'
const publicFiles=new Map([
  ['/', ['index.html','text/html']],['/mobile.js',['mobile.js','text/javascript']],
  ['/mobile.css',['mobile.css','text/css']],['/marked.js',['../../public/vendor/marked.esm.js','text/javascript']]
])
const fail=(status,message)=>{throw Object.assign(new Error(message),{httpStatus:status})}
const blocked=()=>fail(403,'此操作不可用，请回桌面工作台核对。')
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const writable=(r,db)=>r.mode==='chat'&&r.provider==='codex'&&r.status==='ready'&&
  db.jobs[r.id]?.created===true&&db.jobs[r.id].host===r.hostId&&
  r.overrides?.sandboxPolicy?.type==='workspaceWrite'&&r.overrides?.approvalPolicy==='on-request'
const safe=s=>clean(String(s||''))
const normalTitle=r=>safe(r.title||r.provider).replace(/\s+/g,' ').slice(0,100)

export function mobilePortal({origin,cfg,db,api,bridge,feed,now=Date.now}){
  const url=new URL(origin)
  if(url.origin!==origin||url.protocol!=='https:'||!url.hostname.endsWith('.ts.net')||url.port!=='10000')throw Error('Invalid mobile origin')
  const sessions=new Map()
  let login=null,busy=false
  // Only the existing owner-verified Feishu message handler can issue a code.
  function issue(){
    const value=String(randomInt(1000000000)).padStart(9,'0')
    login={hash:digest(value),expires:now()+300000,tries:6}
    return value
  }
  function revoke(){sessions.clear();login=null}
  function enter(code){
    const current=login
    if(!current||current.expires<=now()||current.tries--<=0||digest(String(code).replace(/\s/g,''))!==current.hash)
      fail(401,'登录码无效或已过期，请在机器人私聊发送「手机版」。')
    login=null
    const key=token()
    sessions.set(digest(key),{expires:now()+24*hour})
    if(sessions.size>5)sessions.delete(sessions.keys().next().value)
    return key
  }
  function authorize(key){
    const user=sessions.get(digest(key))
    if(!user||user.expires<=now())fail(401,'请在飞书私聊发送「手机版」获取登录码。')
    return user
  }
  async function rows(){
    const data=await api('overview')
    const names=new Map(),hosts=[]
    for(const [name,hostId] of Object.entries(cfg.hosts)){
      const h=data.hosts.find(h=>h.id===hostId)
      if(!h)continue
      names.set(hostId,name)
      hosts.push({name,status:h.check?.status||'unchecked',checked:h.check?.checkedAt})
    }
    const entries=data.sessions.filter(r=>uuid.test(r.id)&&names.has(r.hostId)&&
      (r.mode==='chat'||(r.managed&&r.status==='running'&&['agy','claude','codex'].includes(r.provider))))
    function summary(r){
      return {id:r.id,name:names.get(r.hostId),provider:r.provider,title:normalTitle(r),
        status:r.status,updated:r.updatedAt||r.createdAt,revision:r.revision,
        terminal:r.mode!=='chat',writable:writable(r,db),watched:!!db.jobs[r.id]&&!db.jobs[r.id].muted}
    }
    return {hosts,entries,summary}
  }
  async function action(path,body,key){
    const user=authorize(key)
    if(path==='/logout'){sessions.delete(digest(key));return {ok:true}}
    if(path==='/send'){
      const draft=user.draft
      if(!draft||draft.nonce!==body.nonce||draft.expires<=now())fail(409,'预览过期或已提交，请先查看进度。')
      if(busy)fail(409,'正在提交，请稍后再试。')
      delete user.draft
      busy=true
      try{
        const {entries,hosts}=await rows()
        if(!hosts.some(h=>h.name===draft.name))blocked()
        if(draft.id&&!entries.some(r=>r.id===draft.id&&cfg.hosts[draft.name]===r.hostId&&writable(r,db)&&draft.rev===r.revision))blocked()
        if(authorize(key)!==user)blocked()
        let id
        const cmd=draft.id?'继续 '+draft.id:(draft.experiment?'实验 ':'任务 ')+draft.name
        const receipt=await bridge.handle(cmd+' '+draft.prompt,r=>{id=r.id})
        if(!id)fail(409,'未提交，请刷新会话后核对权限和状态。')
        return {id,receipt:safe(receipt)}
      }finally{busy=false}
    }
    const {hosts,entries,summary}=await rows()
    if(path==='/overview')return {hosts,sessions:entries.map(summary)}
    const row=entries.find(r=>r.id===body.id)
    if(path==='/preview'){
      const prompt=typeof body.prompt==='string'?body.prompt.trim():''
      if(!prompt||prompt.length>12000)fail(400,'请填写 1 到 12000 字的任务。')
      if(!hosts.some(h=>h.name===body.name))blocked()
      if(body.id&&(!row||row.hostId!==cfg.hosts[body.name]||!writable(row,db)))blocked()
      const draft={id:row?.id,rev:row?.revision,prompt,name:body.name,experiment:body.experiment===true,
        nonce:token(),expires:now()+300000}
      user.draft=draft
      return {nonce:draft.nonce,target:draft.name+' · '+(row?normalTitle(row):draft.experiment?'新实验':'新任务'),prompt}
    }
    if(!row)blocked()
    if(path==='/watch'&&row.mode==='chat'&&typeof body.on==='boolean'){
      await bridge.handle((body.on?'订阅 ':'退订 ')+row.id)
      return {watched:summary(row).watched}
    }
    if(path!=='/session')blocked()
    if(row.mode!=='chat'){
      const text=safe(feed.latestText(row.id))
      return {...summary(row),messages:text?[{role:'assistant',text}]:[]}
    }
    if(Number.isSafeInteger(body.revision)&&row.revision===body.revision&&body.before===undefined)return {unchanged:true}
    const r=await api('chats/'+row.id)
    if(r.id!==row.id||r.hostId!==row.hostId)blocked()
    const visible=r.messages.filter(m=>['userMessage','agentMessage'].includes(m.type)&&m.text?.trim())
    const end=Number.isSafeInteger(body.before)?Math.max(0,Math.min(visible.length,body.before)):visible.length
    const start=Math.max(0,end-24)
    return {...summary(r),model:safe(r.model),before:start,
      messages:visible.slice(start,end).map(m=>({role:m.type==='userMessage'?'user':'assistant',text:safe(m.text)})),
      plan:(r.plan||[]).map(p=>({step:safe(p.step),status:p.status}))}
  }
  const files=new Map([...publicFiles].map(([path,[file,type]])=>[path,{type,bytes:fs.readFileSync(new URL('./mobile/'+file,import.meta.url))}]))
  const apiPaths=new Set(['/login','/logout','/overview','/session','/watch','/preview','/send'])
  const server=http.createServer({maxHeaderSize:8192,requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    const json=(status,o)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(o))}
    try{
      if(req.headers.host!==url.host)return json(403,{error:'入口地址不匹配'})
      const path=req.url
      if(files.has(path)&&['GET','HEAD'].includes(req.method)){
        const file=files.get(path)
        res.writeHead(200,{'Content-Type':file.type+'; charset=utf-8'});return res.end(file.bytes)
      }
      if(!apiPaths.has(path)||req.method!=='POST')return json(404,{})
      if(req.headers.origin!==origin||req.headers['x-hub-mobile']!=='1'||req.headers['content-type']!=='application/json')blocked()
      const key=(req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(cookieName+'='))?.slice(cookieName.length+1)||''
      if(path!=='/login')authorize(key)
      const max=path==='/login'?128:64000
      let size=0,parts=[]
      for await(const chunk of req){if((size+=chunk.length)>max)fail(413,'内容过长');parts.push(chunk)}
      let body
      try{body=JSON.parse(Buffer.concat(parts).toString())}catch{fail(400,'请求格式错误')}
      if(!body||Array.isArray(body)||typeof body!=='object')fail(400,'请求格式错误')
      const cookie=(value,ttl)=>res.setHeader('Set-Cookie',cookieName+'='+value+'; Secure; HttpOnly; Path=/; SameSite=Strict; Max-Age='+ttl)
      if(path==='/login'){cookie(enter(body.code),86400);return json(200,{ok:true})}
      const value=await action(path,body,key)
      if(path==='/logout')cookie('',0)
      json(200,value)
    }catch(e){json(e.httpStatus||502,{error:e.httpStatus?e.message:'工作台暂时不可用，提交状态请先核对，勿重复派发。'})}
  })
  server.maxConnections=64
  return {server,issue,revoke,origin}
}
