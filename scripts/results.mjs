import fs from 'node:fs'
import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {sshArgs,executable} from '../lib/core.mjs'

const read=f=>JSON.parse(fs.readFileSync('state/'+f+'.json','utf8').replace(/^\uFEFF/,''))
const hash=s=>createHash('sha256').update(s).digest('hex').slice(0,32)
export function clean(s){
  return String(s).replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,'[密钥已隐藏]')
    .replace(/(?:https?|socks5):\/\/[^\s/]+@|https?:\/\/\S*[?&](?:scope_login|token|key|signature|code)=\S+|(?:sk-|tskey-)[\w-]{12,}/gi,'[凭据已隐藏]')
    .replace(/^.*(?:bearer\s+|authorization:|cookie:|(?:token|secret|password|api[_-]?key|密码|密钥)\s*[:=：]).*$/gim,'[敏感行已隐藏]')
}
export async function probe(host,rows){
  const payload=Buffer.from(JSON.stringify(rows.map(({id,provider,nativeId})=>({id,provider,nativeId})))).toString('base64url')
  return new Promise((resolve,reject)=>{
    const p=execFile(executable('ssh')||'ssh',[...sshArgs(host),'python3 - '+payload],{windowsHide:true,timeout:35000,maxBuffer:4000000},(err,s)=>{
      if(err)return reject(err)
      try{resolve(JSON.parse(s))}catch(e){reject(e)}
    })
    p.stdin.on('error',()=>{})
    p.stdin.end(fs.readFileSync('scripts/terminal-results.py'))
  })
}
export function chatAnswers(r){
  const turns=new Map()
  for(const m of r.messages||[]){
    if(m.type==='agentMessage'&&m.status==='completed'&&m.turnId&&m.turnId!=='history'&&m.text?.trim())
      turns.set(m.turnId,{key:m.turnId,text:m.text})
  }
  return [...turns.values()]
}
export function results(cfg,db,save,log){
  const alias=r=>Object.keys(cfg.hosts).find(k=>cfg.hosts[k]===r.hostId)
  const latest=new Map(), stamps=new Map()
  db.results??={since:Date.now(),seen:{}}
  const {since,seen}=db.results
  function record(r,answers,terminal=false){
    const a=alias(r)
    if(!a||!answers.length)return
    const key=r.hostId+'/'+r.provider+'/'+(r.nativeId||r.id)
    const last=answers.at(-1)
    const header=a+' · '+r.provider+' · '+clean(r.title||'未命名').replace(/\s+/g,' ').slice(0,40)+'\n'
    latest.set(key,{r,a,text:header+'\n'+clean(last.text),time:Date.parse(last.time||r.updatedAt)||0})
    const i=answers.findLastIndex(x=>x.key===seen[key])
    const fresh=i>=0?answers.slice(i+1):answers.slice(-1)
    if(!fresh.length)return
    for(const item of fresh){
      if(db.jobs[r.id]?.muted)continue
      if(terminal?!(Date.parse(item.time)>=since):i<0&&!(Date.parse(r.createdAt)>=since||db.results.active?.[r.id]===item.key||seen[key]==='empty'))continue
      const body=Array.from(clean(item.text))
      for(let n=0;n<body.length;n+=2400){
        const chunk=body.slice(n,n+2400).join('')
        const page=body.length>2400?' ('+(1+n/2400)+'/'+Math.ceil(body.length/2400)+')':''
        db.out[hash(key+'/'+item.key+'/'+n)]='📬 '+header+'本轮结果'+page+'\n\n'+chunk
      }
    }
    seen[key]=last.key
    save()
  }
  function chats(){
    db.results.active??={}
    for(const f of fs.readdirSync('state/chats').filter(x=>/^[a-f0-9-]+\.json$/.test(x))){
      const path='state/chats/'+f
      try{
        const stamp=fs.statSync(path).mtimeMs
        if(stamps.get(f)===stamp)continue
        const r=read('chats/'+f.slice(0,-5))
        const key=r.hostId+'/'+r.provider+'/'+(r.nativeId||r.id)
        if(['working','starting','awaiting_approval'].includes(r.status)){
          db.results.active[r.id]=r.turnId;save()
        }else if(r.status==='ready'||r.status==='disconnected'){
          const answers=chatAnswers(r)
          if(r.status==='ready'&&r.turnId&&answers.at(-1)?.key===r.turnId)record(r,answers)
          else if(!seen[key]){
            seen[key]=answers.at(-1)?.key||'empty'
            save()
          }
        }
        stamps.set(f,stamp)
      }catch{log('chat result read failed')}
    }
  }
  async function terminals(){
    const runs=read('sessions')
    await Promise.all(read('hosts').hosts.map(async h=>{
      const rows=runs.filter(r=>alias(r)&&r.hostId===h.id&&['agy','claude','codex'].includes(r.provider)&&
        (r.status==='running'||(r.nativeId&&Date.parse(r.endedAt)>Date.now()-120000)))
      if(!rows.length)return
      try{
        const data=await probe(h,rows)
        for(const r of rows){
          const x=data[r.id]
          if(x)record({...r,nativeId:x.sid},x.answers,true)
          else log('no transcript '+r.id.slice(0,8))
        }
      }catch{log('terminal result read failed')}
    }))
  }
  function lookup(q){
    const terms=q.toLowerCase().split(/\s+/).filter(Boolean)
    const x=[...latest.values()].filter(({r,a})=>terms.every(t=>[a,r.provider,r.id,r.title].some(v=>v?.toLowerCase().includes(t)))).sort((a,b)=>b.time-a.time)[0]
    return x?x.text.slice(0,3200):'暂无匹配的已完成答复。可发「结果 主机简称 agy」或「结果 任务编号」。'
  }
  save()
  function latestText(id){return [...latest.values()].find(item=>item.r.id===id)?.text||''}
  return {chats,terminals,lookup,latestText}
}
