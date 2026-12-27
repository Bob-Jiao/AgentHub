import {marked} from '/marked.js'
const $=id=>document.getElementById(id)
const el=(tag,cls='',text='')=>{const n=document.createElement(tag);n.className=cls;n.textContent=text;return n}
const btn=(text,cb,cls='')=>{const b=el('button',cls,text);b.onclick=cb;return b}
const active=r=>['starting','working','running','awaiting_approval'].includes(r.status)
const labels={working:'执行中',starting:'启动中',ready:'本轮结束',awaiting_approval:'等待审批',disconnected:'已断开',interrupted:'已中断',error:'请求失败',running:'终端运行中',online:'在线',offline:'离线',checking:'检测中',degraded:'连接不稳'}
const state=s=>labels[s]||'待核实'
const time=t=>{const d=new Date(t);return isNaN(d)?'':d.toDateString()===new Date().toDateString()?d.toTimeString().slice(0,5):(d.getMonth()+1)+'/'+d.getDate()}
let page='loading',host='',tab='all',data={sessions:[],hosts:[]},current,revision,before,nonce,epoch=0,seq=0,loading=false,timer,dispatching=false
const drafts=new Map()
function note(text){$('notice').textContent=text;$('notice').hidden=false;clearTimeout(timer);timer=setTimeout(()=>$('notice').hidden=true,4200)}
function view(name){
  page=name;epoch++;loading=false
  for(const id of ['login','home','detail','loading'])$(id).hidden=name!==id
}
function clear(){
  $('confirm').close();drafts.clear();current=undefined;data={sessions:[],hosts:[]};host='';tab='all';nonce=null
  for(const id of ['messages','review','rows','hosts','plan','title','target','meta','readonly','stats'])$(id).replaceChildren()
  for(const id of ['prompt','code','search'])$(id).value=''
  view('login')
}
async function api(path,body={}){
  const ctrl=new AbortController(),timeout=setTimeout(()=>ctrl.abort(),path==='send'?120000:20000)
  try{
    const res=await fetch('/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Hub-Mobile':'1'},body:JSON.stringify(body),signal:ctrl.signal,redirect:'error'})
    const value=await res.json()
    if(res.status===401)clear()
    if(!res.ok)throw Error(value.error||'读取失败')
    return value
  }catch(e){
    if(e.name==='AbortError'||e instanceof TypeError)throw Error(path==='send'?'派发状态未知，请先查会话，勿重复派发。':'网络暂时不可用，请稍后刷新。')
    throw e
  }finally{clearTimeout(timeout)}
}
// Build display-only nodes. Transcript HTML, images, links and scripts never become active.
function rich(root,text){
  function render(parent,tokens,depth=0){
    if(depth>18)return
    for(const t of tokens||[]){
      const append=(p,a)=>render(p,a,depth+1)
      if(t.type==='space')continue
      if(t.type==='br'||t.type==='hr'){parent.append(el(t.type));continue}
      if(t.type==='code'){const p=el('pre');p.append(el('code','',t.text));parent.append(p);continue}
      if(t.type==='list'){
        const list=el(t.ordered?'ol':'ul')
        for(const item of t.items){const li=el('li');append(li,item.tokens);list.append(li)}
        parent.append(list);continue
      }
      if(t.type==='table'){
        const box=el('div','table'),table=el('table')
        for(const row of [t.header,...t.rows]){
          const tr=el('tr')
          for(const cell of row){const td=el(cell.header?'th':'td');append(td,cell.tokens);tr.append(td)}
          table.append(tr)
        }
        box.append(table);parent.append(box);continue
      }
      const tag={heading:'h3',paragraph:'p',strong:'b',em:'em',codespan:'code',blockquote:'blockquote',del:'del'}[t.type]
      const n=tag?el(tag):parent
      if(tag)parent.append(n)
      if(t.tokens?.length)append(n,t.tokens)
      else n.append(document.createTextNode(t.text??t.raw??''))
    }
  }
  try{render(root,marked.lexer(text,{gfm:true,breaks:true}))}catch{root.textContent=text}
}
function render(){
  const list=data.sessions.filter(s=>!host||s.name===host)
  const live=list.filter(active).length,online=data.hosts.filter(h=>h.status==='online').length
  $('stats').textContent=online+'/'+data.hosts.length+' 设备在线 · '+live+' 进行中'
  for(const item of $('tabs').children)item.classList.toggle('on',item.dataset.tab===tab)
  const q=$('search').value.trim().toLowerCase()
  const filtered=list.filter(s=>(tab==='all'||(tab==='live'?active(s):s.watched))&&[s.title,s.name,s.provider].some(x=>x.toLowerCase().includes(q)))
  const box=$('rows')
  box.replaceChildren()
  for(const r of filtered){
    const b=btn('',()=>openSession(r),'row'),info=el('div','grow')
    info.append(el('strong','',r.title),el('small',active(r)?'live':'',r.name+' · '+state(r.status)+(r.watched?'  ★':'')))
    b.append(el('span','monogram '+r.provider,({codex:'CX',agy:'AG',claude:'CL'})[r.provider]||'AI'),info,el('time','',time(r.updated)))
    box.append(b)
  }
  if(!filtered.length)box.append(el('div','empty','这里还没有会话'))
}
async function home(silent=false){
  const serial=++seq,gen=epoch
  if(!silent)$('reload').disabled=true
  try{
    const o=await api('overview')
    if(gen!==epoch||serial!==seq)return
    data=o;if(page!=='home')view('home')
    const box=$('hosts'),left=box.scrollLeft
    box.replaceChildren()
    for(const h of [{name:''},...o.hosts]){
      const b=btn(h.name||'全部',()=>{host=h.name;for(const n of box.children)n.classList.toggle('on',n===b);render()},host===h.name?'on':'')
      if(h.name){b.prepend(el('i','dot '+h.status));b.title=state(h.status);b.setAttribute('aria-label',h.name+' '+state(h.status))}
      box.append(b)
    }
    box.scrollLeft=left;render()
  }catch(e){if(page==='loading')view('login');if(!silent)note(e.message)}
  finally{$('reload').disabled=false}
}
function save(){if(current)drafts.set(current.id||'new', $('prompt').value)}
function start(r){
  current=r;revision=undefined;before=0;view('detail')
  $('title').textContent=r.title;$('meta').textContent=r.name||'Codex'
  $('messages').replaceChildren();$('plan').replaceChildren()
  $('prompt').value=drafts.get(r.id||'new')||''
  $('jump').hidden=$('earlier').hidden=$('watch').hidden=$('readonly').hidden=$('compose').hidden=true
}
function create(name){
  if(!data.hosts.length)return note('暂无授权设备')
  start({name:name||'',title:'新任务'})
  const box=el('div','note'),select=el('select')
  select.id='machine';select.setAttribute('aria-label','执行设备')
  const choose=el('option','','请选择设备');choose.value='';select.append(choose)
  for(const h of data.hosts){
    const o=el('option','',h.name+' · '+state(h.status));o.value=h.name;select.append(o)
  }
  select.value=name||'';select.onchange=()=>{current.name=select.value;$('meta').textContent=select.value||'Codex'}
  const exp=el('input');exp.type='checkbox';exp.id='experiment'
  const label=el('label');label.append(exp,' 实验任务 · 跟踪到结束并报告结果')
  box.append('执行设备',select,label)
  $('messages').append(box,el('small','','新建 Codex 工作区会话。每项任务只派发一次，审批在桌面处理。'))
  $('compose').hidden=false
}
function openSession(r){start(r);$('messages').textContent='正在读取…';void update()}
function follow(){const t=$('timeline');t.scrollTop=t.scrollHeight;$('jump').hidden=true}
function draw(msgs){
  const list=document.createDocumentFragment()
  for(const m of msgs){
    const n=el('article','msg '+m.role)
    if(m.role==='user')n.textContent=m.text
    else{n.append(el('small','accent',current.provider.toUpperCase()));rich(n,m.text)}
    list.append(n)
  }
  return list
}
async function update(older=false){
  if(!current?.id||loading)return
  const gen=epoch,first=revision===undefined
  loading=true
  try{
    const r=await api('session',{id:current.id,...(older?{before}:{revision})})
    if(gen!==epoch||r.unchanged)return
    const t=$('timeline'),box=$('messages'),height=t.scrollHeight,top=t.scrollTop,near=height-top-t.clientHeight<90
    before=r.before||0;$('earlier').hidden=!before
    if(older){box.prepend(draw(r.messages));t.scrollTop=top+t.scrollHeight-height;return}
    if(!first&&!near&&!r.terminal){$('jump').hidden=false;return}
    current=r;revision=r.revision
    $('title').textContent=r.title
    $('meta').textContent=[r.name,state(r.status),r.model||r.provider].join(' · ')
    $('watch').hidden=r.terminal
    $('watch').textContent=r.watched?'★ 已订阅':'☆ 订阅'
    $('watch').classList.toggle('on',r.watched)
    box.replaceChildren(draw(r.messages))
    if(!r.messages.length)box.append(el('div','empty',r.terminal?'暂未采集到终端最终答复':'还没有消息'))
    $('plan').replaceChildren(...(r.plan||[]).map(p=>el('div','',(p.status==='completed'?'✓ ':'· ')+p.step)))
    $('compose').hidden=!r.writable;$('readonly').hidden=r.writable
    if(!r.writable){
      $('readonly').textContent=r.terminal?'终端仅展示最近采集的答复。':r.status==='awaiting_approval'?'请回桌面处理审批。':active(r)?'正在执行，结果会自动刷新。':'此会话仅供查看，可继续由飞书创建的工作区任务。'
      if(!active(r)||r.terminal)$('readonly').append(btn('在 '+r.name+' 新建任务',()=>create(r.name)))
    }
    if(first||near)follow()
  }catch(e){if(page==='detail'&&gen===epoch){note(e.message);if(first)$('messages').textContent='读取失败，稍后自动重试。'}}
  finally{if(gen===epoch)loading=false}
}
$('auth').onsubmit=async e=>{
  e.preventDefault();const b=e.target.querySelector('button');b.disabled=true
  try{await api('login',{code:$('code').value});$('code').value='';await home()}catch(e){note(e.message)}finally{b.disabled=false}
}
$('logout').onclick=async()=>{try{await api('logout');clear()}catch(e){note(e.message)}}
$('reload').onclick=()=>home()
$('tabs').onclick=e=>{if(e.target.dataset.tab){tab=e.target.dataset.tab;render()}}
$('search').oninput=render
$('create').onclick=()=>create(host)
$('back').onclick=()=>{save();current=null;view('home');render();void home()}
$('prompt').oninput=save
$('earlier').onclick=()=>update(true)
$('timeline').onscroll=()=>{const t=$('timeline');$('jump').hidden=t.scrollHeight-t.scrollTop-t.clientHeight<100}
$('jump').onclick=()=>{follow();void update()}
$('watch').onclick=async()=>{
  const r=current;$('watch').disabled=true
  try{const x=await api('watch',{id:r.id,on:!r.watched});if(current?.id===r.id){revision=undefined;note(x.watched?'已订阅进度':'已取消订阅');await update()}}
  catch(e){note(e.message)}finally{$('watch').disabled=false}
}
$('preview').onclick=async()=>{
  const gen=epoch
  if(!current.name)return note('请选择执行设备')
  if(!$('prompt').value.trim())return note('请输入任务说明')
  $('preview').disabled=true
  try{
    const draft=await api('preview',{name:current.name,id:current.id,prompt:$('prompt').value,experiment:!!$('experiment')?.checked})
    if(gen!==epoch)return
    nonce=draft.nonce;$('target').textContent=draft.target;$('review').textContent=draft.prompt;$('confirm').showModal()
  }catch(e){note(e.message)}finally{$('preview').disabled=false}
}
$('edit').onclick=()=>$('confirm').close()
$('confirm').oncancel=e=>{if(dispatching)e.preventDefault()}
$('send').onclick=async()=>{
  if(dispatching||!nonce)return
  dispatching=true;$('send').disabled=$('edit').disabled=true;$('send').textContent='提交中…'
  const once=nonce;nonce=null
  try{
    const result=await api('send',{nonce:once})
    drafts.delete(current.id||'new');$('confirm').close()
    openSession({id:result.id,title:current.title,name:current.name,provider:'codex'})
    note('已派发到 '+current.name)
  }catch(e){$('confirm').close();note(e.message)}
  finally{dispatching=false;$('send').disabled=$('edit').disabled=false;$('send').textContent='确认派发'}
}
function refresh(){
  if(document.hidden||dispatching||$('confirm').open)return
  if(page==='home')void home(true)
  else if(page==='detail'&&current?.id&&!current.terminal)void update()
}
setInterval(refresh,8000)
document.addEventListener('visibilitychange',refresh)
void home(true)
