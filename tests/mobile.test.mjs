import {test} from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {once} from 'node:events'
import {mobilePortal} from '../scripts/mobile.mjs'
import {bridge} from '../scripts/feishu.mjs'
const origin='https://test.example.ts.net:10000'
const id='ad567890-1234-4321-8765-1234567890ab'
async function setup(t){
  let clock=Date.now()
  const db={jobs:{},seen:{},out:{}},cfg={hosts:{lab:'example'}}
  const r={id,provider:'codex',mode:'chat',hostId:'example',title:'复现实验',status:'ready',revision:3,
    messages:[{type:'userMessage',text:'查看结果'},{type:'commandExecution',text:'secret-command'},{type:'agentMessage',text:'done\npassword=hidden'}]}
  const calls=[]
  const api=async(path,data)=>{
    if(data)calls.push(path)
    if(path==='overview')return {hosts:[{id:'example',hostname:'not-public',check:{status:'online'}}],sessions:[r,{...r,hostId:'other',id:'00000000-1234-4321-8765-1234567890ab',title:'other private'}]}
    if(path.endsWith('/settings'))r.overrides={approvalPolicy:'on-request',sandboxPolicy:{type:'workspaceWrite'}}
    return r
  }
  const p=mobilePortal({origin,cfg,db,api,bridge:bridge(cfg,db,()=>{},api),feed:{},now:()=>clock})
  p.server.listen(0,'127.0.0.1');await once(p.server,'listening')
  t.after(()=>p.server.close())
  const request=(path,data={},cookie='',headers={})=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:p.server.address().port,path,method:'POST',headers:{
      host:new URL(origin).host,origin,'content-type':'application/json','x-hub-mobile':'1',cookie,...headers
    }},res=>{
      let s='';res.on('data',v=>s+=v);res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(s),cookie:res.headers['set-cookie']?.[0]}))
    })
    req.on('error',reject);req.end(JSON.stringify(data))
  })
  const auth=async()=>{
    const reply=await request('/login',{code:p.issue()})
    assert.match(reply.cookie,/Secure; HttpOnly; Path=\/; SameSite=Strict/)
    return reply.cookie.split(';')[0]
  }
  return {p,auth,request,calls,r,tick:ms=>clock+=ms}
}
test('mobile closed by default, no generic proxy, wrong origin and replay denied',async t=>{
  const {p,auth,request,tick}=await setup(t)
  assert.equal((await request('/overview')).status,401)
  assert.equal((await request('/api/hosts')).status,404)
  assert.equal((await request('/login',{},'',{origin:'https://other.test'})).status,403)
  assert.equal((await request('/login',{},'',{host:'localhost'})).status,403)
  let code=p.issue();tick(301000)
  assert.equal((await request('/login',{code})).status,401)
  code=p.issue()
  assert.equal((await request('/login',{code})).status,200)
  assert.equal((await request('/login',{code})).status,401)
  const c=await auth()
  assert.equal((await request('/overview',{},c)).status,200)
  p.revoke()
  assert.equal((await request('/overview',{},c)).status,401)
  const c2=await auth();tick(86400001)
  assert.equal((await request('/overview',{},c2)).status,401)
})
test('only mapped hosts, no commands, token lines or desktop control operations',async t=>{
  const {auth,request,calls}=await setup(t),cookie=await auth()
  const overview=await request('/overview',{},cookie)
  assert.equal(overview.data.sessions.length,1)
  assert.doesNotMatch(JSON.stringify(overview),/not-public|other private/)
  const detail=await request('/session',{id},cookie)
  assert.equal(detail.data.messages.length,2)
  assert.doesNotMatch(JSON.stringify(detail),/secret-command|password=hidden/)
  assert.equal((await request('/preview',{id,name:'lab',prompt:'continue'},cookie)).status,403)
  assert.equal((await request('/preview',{name:'other',prompt:'check'},cookie)).status,403)
  assert.equal((await request('/session',{id:'../../hosts'},cookie)).status,403)
  assert.equal(calls.length,0)
})
test('preview binds to one login, dispatch only once, check settings before follow-up',async t=>{
  const {auth,request,calls,r}=await setup(t),cookie=await auth(),other=await auth()
  const plan=(await request('/preview',{name:'lab',prompt:'hello\nworld'},cookie)).data
  assert.equal(calls.length,0)
  assert.equal((await request('/send',plan,other)).status,409)
  const res=await Promise.all([request('/send',plan,cookie),request('/send',plan,cookie)])
  assert.deepEqual(res.map(r=>r.status).sort(),[200,409])
  assert.deepEqual(calls,['chats','chats/'+id+'/settings','chats/'+id+'/send'])
  const next=(await request('/preview',{id,name:'lab',prompt:'hi'},cookie)).data
  r.overrides.sandboxPolicy.type='dangerFullAccess'
  assert.equal((await request('/send',next,cookie)).status,403)
  assert.equal(calls.length,3)
})
