import {randomBytes} from 'node:crypto'
import {clean} from './results.mjs'

const plain=content=>({tag:'plain_text',content})
const line=s=>({tag:'div',text:plain(s)})
const hr={tag:'hr'}
const title=r=>Array.from(clean(r.title||r.provider).replace(/\s+/g,' ')).slice(0,38).join('')
const status={ready:'本轮结束',working:'执行中',awaiting_approval:'等待审批',starting:'启动中',running:'终端运行中',error:'请求失败',disconnected:'已断开',interrupted:'已中断'}
const active=r=>['working','awaiting_approval','starting','running'].includes(r.status)
const row=(...buttons)=>({tag:'column_set',horizontal_spacing:'small',columns:buttons.map(b=>({tag:'column',width:'weighted',weight:1,elements:[b]}))})
function card(name,elements){
  return {schema:'2.0',config:{update_multi:true},header:{template:'turquoise',title:plain('AgentHub  /  '+name)},body:{elements}}
}
export function panel(cfg,db,save,api,b,feed){
  const actions=db.actions??={}
  const button=(label,op,primary=false)=>{
    const key=randomBytes(16).toString('hex')
    actions[key]={...op,expires:Date.now()+(op.kind==='confirm'?600000:86400000)}
    return {tag:'button',text:plain(label),type:primary?'primary':'default',width:'fill',behaviors:[{type:'callback',value:{hub:key}}]}
  }
  const home=()=>button('工作台',{kind:'home'})
  const listing=name=>button('查看会话',{kind:'list',name})
  const create=name=>button('新任务',{kind:'new',name},true)
  function event(e){
    if(e?.type!=='card.action.trigger'||e.operator_id!==cfg.owner||e.action_tag!=='button'||!e.event_id)return
    const ms=Number(e.timestamp)
    const time=ms>=1e15?ms/1000:ms<1e11?ms*1000:ms
    if(!(Math.abs(Date.now()-time)<300000))return
    let key
    try{key=(typeof e.action_value==='string'?JSON.parse(e.action_value):e.action_value).hub}catch{return}
    if(!/^[0-9a-f]{32}$/.test(key)||!Object.hasOwn(actions,key))return
    const op=actions[key]
    if(op.expires<Date.now())return {kind:'expired'}
    if(op.kind==='confirm'){delete actions[key];save()}
    if(op.kind==='draft'){
      let prompt
      try{prompt=JSON.parse(e.form_value).task.trim()}catch{return {kind:'invalid'}}
      if(!prompt||prompt.length>2000)return {kind:'invalid'}
      return {...op,prompt}
    }
    return op
  }
  async function render(op={kind:'home'}){
    for(const [key,x] of Object.entries(actions))if(x.expires<Date.now())delete actions[key]
    const {kind,name,id,page=0}=op
    if(kind==='expired'||kind==='invalid')return card('请重试',[line(kind==='expired'?'卡片已过期，请重新打开。':'请填写 1 到 2000 字的任务说明。'),home()])
    const {hosts,sessions}=await api('overview')
    const all=sessions.filter(r=>r.mode==='chat'||(['running','starting'].includes(r.status)&&['claude','agy','codex'].includes(r.provider)))
    if(kind==='home'){
      const els=[line('个人工作台   ·   '+new Date().toLocaleTimeString('zh-CN')+' 更新')]
      for(const [n,hid] of Object.entries(cfg.hosts)){
        const h=hosts.find(h=>h.id===hid)
        if(!h)continue
        const count=all.filter(r=>r.hostId===hid&&active(r)).length
        const state={online:'🟢 在线',offline:'🔴 离线',degraded:'🟠 连接不稳'}[h.check?.status]||'⚪ 未检测'
        els.push(hr,line(n+'     '+state+'    ·    '+count+' 进行中'),row(listing(n),create(n)))
      }
      return card('设备',els.concat([hr,button('刷新状态',{kind:'home'})]))
    }
    if(!Object.hasOwn(cfg.hosts,name))throw Error()
    const rows=all.filter(r=>r.hostId===cfg.hosts[name]).sort((a,b)=>Number(active(b))-Number(active(a)))
    const r=rows.find(s=>s.id===id)
    if(kind==='list'){
      const els=[line(name+'  ·  '+rows.length+' 条工作台会话，运行中优先'),row(home(),create(name))]
      for(const s of rows.slice(page*5,page*5+5)){
        els.push(hr,line(title(s)+'\n'+s.provider+'  ·  '+(status[s.status]||s.status)),button('查看进度与结果',{kind:'view',name,id:s.id}))
      }
      const nav=[]
      if(page)nav.push(button('上一页',{kind,name,page:page-1}))
      if(rows.length>(page+1)*5)nav.push(button('下一页',{kind,name,page:page+1}))
      if(nav.length)els.push(row(...nav))
      return card(name+' · 会话',els)
    }
    if(id&&!r)return card('会话不可用',[line('请刷新会话列表。'),home()])
    const canContinue=r&&db.jobs[id]?.created&&r.status==='ready'&&r.mode==='chat'
    if(kind==='view'){
      const info=r.mode==='chat'?await b.handle('进度 '+id):status[r.status]
      const result=feed.lookup(id)
      const els=[line(clean(info)),hr,line('最近采集的答复\n\n'+result.slice(0,1800)),row(home(),listing(name),button('刷新',op))]
      if(canContinue)els.push(button('继续任务',{kind:'new',name,id},true))
      return card(name+' · '+title(r).slice(0,18),els)
    }
    if(id&&!canContinue)return card('无法追加',[line('请确认该任务由飞书创建，且已结束当前回合。'),home()])
    const target=name+'  ·  '+(id?title(r):'新建 Codex 会话')
    if(kind==='new'){
      const submit=button('预览任务',{kind:'draft',name,id},true)
      return card('填写任务',[line(target),{tag:'form',name:'task_form',elements:[
        {tag:'input',name:'task',input_type:'multiline_text',placeholder:plain('描述任务目标、目录和限制…'),required:true},
        {...submit,name:'preview',form_action_type:'submit'}
      ]},home()])
    }
    if(kind==='draft')return card('待确认',[line(target),line(op.prompt),line('10 分钟内有效，确认后执行一次。'),row(home(),button('确认派发',{kind:'confirm',name,id,prompt:op.prompt},true))])
    if(kind==='confirm'){
      const result=await b.handle((id?'继续 '+id:'任务 '+name)+' '+op.prompt)
      return card('派发回执',[line(result),row(home(),listing(name))])
    }
    throw Error()
  }
  return {event,render}
}
