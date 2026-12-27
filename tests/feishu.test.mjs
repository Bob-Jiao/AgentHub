import test from 'node:test'
import assert from 'node:assert/strict'
import {bridge,accept,describe} from '../scripts/feishu.mjs'
test('do not report previous experiments as completed',()=>{
  const r={id:'12345678',turnId:'current',status:'ready',messages:[{turnId:'old',type:'agentMessage',text:'[实验成功]'}]}
  assert.match(describe(r,'gpu',true),/待核实/)
  r.messages.push({turnId:'current',type:'agentMessage',text:'[实验失败]'})
  assert.match(describe(r,'gpu',true),/报告实验失败/)
})
const cfg={owner:'ou_test',hosts:{gpu:'test'}}
const e={sender_id:cfg.owner,sender_type:'user',chat_type:'p2p',type:'im.message.receive_v1',message_type:'text',message_id:'om_1',content:'任务 gpu test',create_time:String(Date.now())}
const db=()=>({jobs:{},seen:{},out:{}})
test('Sol draft, revision, confirmation and replay',async()=>{
  const calls=[]
  const api=async(p,d)=>{
    calls.push([p,d])
    return p==='overview'?{hosts:[{id:'test'}],sessions:[]}:{hostId:'test',id:'12345678',status:'working'}
  }
  const b=bridge(cfg,db(),()=>{},api,async ({text})=>({action:'task',host:'gpu',prompt:text}))
  const code=s=>s.match(/确认 [a-f0-9]{6}/)[0]
  const a=code(await b.handle('查一下磁盘'))
  const c=code(await b.handle('只查数据盘'))
  await b.handle(a)
  assert.equal(calls.length,0)
  await b.handle(c);await b.handle(c)
  assert.equal(calls.filter(([p])=>p.endsWith('/send')).length,1)
  assert.equal(calls.at(-1)[1].prompt,'只查数据盘')
})
test('host aliases, filtered status, working first',async()=>{
  const b=bridge(cfg,db(),()=>{},async()=>({hosts:[{id:'test',name:'long-host',check:{status:'online'}}],
    sessions:['ready','working'].map(status=>({mode:'chat',hostId:'test',id:'1234abcd',title:'查进度',status}))}))
  assert.equal(await b.handle('主机'),'gpu · 🟢 在线')
  assert.match(await b.handle('帮助'),/任务 gpu 检查实验进度/)
  const s=await b.handle('进度 gpu')
  assert.match(s,/gpu · 查进度/)
  assert.match(s,/进度 gpu/)
  assert(s.indexOf('执行中')<s.indexOf('本轮已结束'))
})
test('only fresh private user commands and no duplicates',()=>{
  for(const change of [{sender_id:'ou_other'},{chat_type:'group'},{sender_type:'bot'},{create_time:1},{message_type:'image'}])assert(!accept({...e,...change},cfg.owner))
  const data=db()
  assert(bridge(cfg,data,()=>{}).ingest(e))
  assert(!bridge(cfg,data,()=>{}).ingest(e))
})
test('workspace only, status and completion, no disclosure of output',async()=>{
  const data=db(),calls=[]
  const row={hostId:'test',id:'1234abcd-1234',mode:'chat',status:'ready',messages:[]}
  const api=async(p,d)=>{
    calls.push([p,d])
    if(p==='overview')return {hosts:[{id:'test'}],sessions:[row]}
    if(p.endsWith('/send'))return {...row,status:'working',turnId:'t'}
    return row
  }
  const b=bridge(cfg,data,()=>{},api)
  assert.match(await b.handle('继续 1234abcd hello'),/只能/)
  assert.match(await b.handle('任务 gpu one\ntwo'),/已提交/)
  assert.deepEqual(calls.at(-2)[1],{permission:'workspace'})
  assert.deepEqual(calls.at(-1)[1],{prompt:'one\ntwo'})
  row.turnId='t';row.messages=[{turnId:'t',type:'commandExecution',text:'secret',status:'completed'}]
  assert.match(await b.handle('进度 1234abcd'),/命令 1/)
  await b.poll();await b.poll()
  assert.equal(Object.keys(data.out).length,1)
  assert(!JSON.stringify(data.out).includes('secret'))
  await b.handle('退订 1234abcd')
  row.status='error';await b.poll()
  assert.equal(Object.keys(data.out).length,1)
})
