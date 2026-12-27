import {followLatest} from './follow-latest.js';
import {markdown} from './markdown.js';
import {renderHistoryStatus} from './history-sync.js';
import {sessionTime} from './chat-sessions.js';
export {markdown} from './markdown.js';
import {enhanceChat,filteredSessions,sessionIdentity} from './chat-experience.js';
import {usageSummary,usageHTML,tokenSummary} from './chat-usage.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const busy=s=>['starting','working','awaiting_approval'].includes(s);
const labels={ready:'可以发送消息',starting:'正在连接…',working:'正在回复…',awaiting_approval:'等待你的确认',error:'需要处理',disconnected:'连接已断开',interrupted:'可以重新连接'};
function messageHTML(m){
  if(m.role==='tool')return `<details class="chat-tool"><summary><span>⌘ ${esc(m.label||'执行过程')}</span><small>${m.exitCode!=null?'退出码 '+esc(m.exitCode):m.status==='inProgress'?'执行中':'已记录'}</small></summary><pre>${esc(m.text)}${m.output?'\n\n'+esc(m.output):''}</pre></details>`;
  return `<div class="chat-role">${m.role==='user'?'你':'Codex'}</div><div class="chat-text">${m.role==='user'?`<p>${esc(m.text).replace(/\n/g,'<br>')}</p>`:markdown(m.text)||'<span class="chat-caret">▍</span>'}</div>${m.role==='assistant'&&m.text?'<button class="chat-copy" type="button" aria-label="复制回复">复制</button>':''}`;
}
export function mountChat({root,id,api,hostId,hostName,onBack,onChange,getSessions=()=>[],onSelect,onNew,getHost=()=>({}),getHosts=()=>[],onHostChange,historySync}){
  let disposed=false,timer,usageTimer,record=null,revision='',pending=false,approvalKey='',requestError='',usage=null,usagePending=false,sessionKey='',sessionLimit=80,selecting=false;
  let experience;
  const nodes=new Map();
  root.classList.add('is-chat');
  root.innerHTML=`<div class="chat-shell"><button class="session-shade" type="button" aria-label="关闭主机会话列表"></button><aside class="chat-session-panel" aria-label="当前主机的会话"><div class="chat-session-heading"><div><strong>主机会话</strong><span id="chat-session-count"></span><button class="text-button" type="button" id="chat-reset-filter" hidden>清除筛选</button></div><button type="button" class="button small" id="chat-sessions-close" aria-label="收起主机会话列表">‹</button></div><p class="chat-session-host">${esc(hostName)}</p><div class="history-sync" id="chat-sync"><span role="status"></span><button type="button" class="text-button" data-scan="${esc(hostId)}">刷新历史</button></div><button class="button small" type="button" id="chat-host-new">＋ 新建此主机对话</button><input id="chat-session-search" type="search" placeholder="搜索对话、目录、ID" aria-label="搜索当前主机会话"><div class="chat-session-list" id="chat-session-list"></div><p class="chat-session-note" id="chat-session-note">切换会话不会停止正在生成的回复</p><button type="button" class="button small" id="chat-back">全部会话中心 ↗</button></aside><section class="chat-layout"><header class="chat-header"><div class="chat-heading"><div class="chat-title-row"><button type="button" class="button small" id="chat-sessions-toggle" aria-controls="chat-session-list">☰ 主机会话</button><div class="eyebrow">CODEX / CHAT</div></div><h1 id="chat-title">正在打开对话…</h1><p id="chat-context"></p><div class="chat-model-row"><strong id="chat-model">模型读取中…</strong><span id="chat-effort"></span></div><div class="chat-usage-row"><details id="chat-quota"><summary id="chat-usage-summary">正在读取额度…</summary><div class="chat-quota-detail" id="chat-quota-detail"></div></details><button type="button" class="button small" id="chat-usage-refresh">刷新额度</button></div><p class="chat-token-summary" id="chat-token-summary"></p></div></header><div class="chat-scroll" id="chat-scroll"><div class="chat-transcript" id="chat-transcript" role="log" aria-label="对话记录"></div><div class="chat-plan" id="chat-plan"></div><div class="chat-working" id="chat-working" role="status"></div></div><div class="chat-bottom"><div id="chat-approvals"></div><div class="chat-error" id="chat-error" role="alert" hidden></div><form class="chat-composer" id="chat-composer"><textarea id="chat-input" rows="2" maxlength="30000" aria-label="消息" placeholder="发消息，开始这段工作…"></textarea><div class="chat-composer-actions"><span id="chat-status">正在连接…</span><button type="button" class="button small" id="chat-reconnect" hidden>重新连接</button><button type="button" class="button small" id="chat-stop" hidden>停止生成</button><button type="submit" class="button primary" id="chat-send">发送 ↑</button></div></form><p class="chat-footer" id="chat-footer">Codex 在所选设备和目录中运行 · 需要授权的操作会在这里询问你</p></div></section></div>`;
  const el=id=>root.querySelector('#'+id),scroll=el('chat-scroll'),input=el('chat-input'),transcript=el('chat-transcript');
  const draftKey='agenthub-draft:'+id;
  const queueKey='agenthub-queue:'+id;
  let queued=null,armed=false,canSteer=false;
  try{queued=JSON.parse(sessionStorage.getItem(queueKey)||'null');}catch{}
  const panel=document.createElement('div'),summary=document.createElement('span'),undo=document.createElement('button');
  panel.className='chat-queue';panel.hidden=true;
  undo.type='button';undo.className='button small';undo.textContent='取回编辑';
  panel.append(summary,undo);el('chat-composer').before(panel);
  const steer=document.createElement('button');
  steer.type='button';steer.className='button small';steer.hidden=true;steer.textContent='追加到当前回复';
  el('chat-send').before(steer);
  function updateQueue(){
    panel.hidden=!queued;
    if(!queued)return;
    summary.textContent=(armed?'已排队 · 本页保持打开，回复结束后发送':'排队已暂停 · 请取回后确认')+'　'+queued.prompt;
    try{sessionStorage.setItem(queueKey,JSON.stringify(queued));}catch{}
  }
  function clearQueue(){
    queued=null;armed=false;panel.hidden=true;
    try{sessionStorage.removeItem(queueKey);}catch{}
  }
  undo.onclick=()=>{
    if(!queued)return;
    input.value=queued.prompt+(input.value?'\n'+input.value:'');
    saveDraft();clearQueue();controls();input.focus();
  };
  steer.onclick=async()=>{
    const prompt=input.value.trim();
    if(!prompt||pending||record?.status!=='working'||!record.turnId)return;
    if(await act('steer',{prompt,expectedTurnId:record.turnId})&&input.value.trim()===prompt){
      input.value='';saveDraft();controls();
    }
  };
  updateQueue();
  const shell=root.querySelector('.chat-shell'),narrow=matchMedia('(max-width:1150px)'),search=el('chat-session-search');
  try{search.value=sessionStorage.getItem('agenthub-chat-search:'+hostId)||'';}catch{}
  let pins=[];try{pins=JSON.parse(localStorage.getItem('agenthub-pins:'+hostId)||'[]');if(!Array.isArray(pins))pins=[];}catch{}
  const hostPicker=document.createElement('select');hostPicker.className='chat-host-picker';hostPicker.setAttribute('aria-label','切换聊天设备');hostPicker.innerHTML=getHosts().map(h=>`<option value="${esc(h.id)}">${esc(h.name)}</option>`).join('');hostPicker.value=hostId;root.querySelector('.chat-session-host').replaceWith(hostPicker);hostPicker.onchange=()=>onHostChange?.(hostPicker.value);
  const filters=document.createElement('div');filters.className='chat-session-filters';filters.innerHTML='<select id="chat-provider-filter" aria-label="会话 Agent"><option value="all">全部 Agent</option><option value="codex">Codex</option><option value="claude">Claude</option><option value="agy">AGY</option><option value="kimi">Kimi</option><option value="dsh">DSH</option><option value="shell">终端</option></select><select id="chat-state-filter" aria-label="会话范围"><option value="all">最近会话</option><option value="active">正在运行</option><option value="pinned">已置顶</option></select>';search.after(filters);for(const select of filters.querySelectorAll('select'))select.onchange=()=>{sessionLimit=80;renderSessions();};

  function toggleSessions(open){if(narrow.matches){shell.classList.toggle('sessions-open',open??!shell.classList.contains('sessions-open'));}else{shell.classList.toggle('sessions-collapsed',open===undefined?!shell.classList.contains('sessions-collapsed'):!open);}syncToggle();}
  function syncToggle(){el('chat-sessions-toggle').setAttribute('aria-expanded',String(narrow.matches?shell.classList.contains('sessions-open'):!shell.classList.contains('sessions-collapsed')));}
  function renderSessions(){
    if(disposed)return;const all=getSessions(),matches=filteredSessions(all,{query:search.value,provider:el('chat-provider-filter').value,tab:el('chat-state-filter').value,pins}),list=matches.slice(0,sessionLimit);
    el('chat-session-count').textContent=`${matches.length} / ${all.length}`;
    el('chat-reset-filter').hidden=!(search.value||el('chat-provider-filter').value!=='all'||el('chat-state-filter').value!=='all');
    if(historySync)renderHistoryStatus(el('chat-sync'),historySync.status(hostId));
    const html=list.map(s=>{const pinned=pins.includes(sessionIdentity(s)),date=new Date(sessionTime(s)||NaN),stamp=Number.isNaN(+date)?'':date.toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'});return `<div class="session-entry"><button class="chat-session-item ${s.id===id?'selected':''}" type="button" data-chat-pick="${esc(s.listKey)}" ${s.id===id?'aria-current="page"':''} ${selecting?'disabled':''} title="${esc(s.title||s.nativeId||s.sessionId)}"><strong>${esc(s.title||s.nativeId||s.sessionId||'未命名会话')}</strong><span><i class="${busy(s.status)||s.status==='running'||s.externalTerminal?'session-busy':''}"></i>${esc(s.provider)} · ${s.externalTerminal?'终端已打开':s.id===id?'当前对话':busy(s.status)?labels[s.status]:s.source==='history'?'历史':s.mode==='chat'?'对话':'终端'} <time>${stamp}</time></span><small>${esc(s.cwd||'未记录目录')}</small></button><button type="button" class="session-pin ${pinned?'pinned':''}" data-pin="${esc(sessionIdentity(s))}" aria-label="${pinned?'取消置顶':'置顶'} ${esc(s.title||'会话')}" aria-pressed="${pinned}">${pinned?'★':'☆'}</button></div>`;}).join('')+(matches.length>list.length?'<button class="button small chat-more" type="button" id="chat-sessions-more">显示更多</button>':'')||'<p class="chat-session-note">没有匹配的会话，试试调整 Agent 或范围。</p>';
    if(html!==sessionKey){sessionKey=html;el('chat-session-list').innerHTML=html;}
  }
  search.oninput=()=>{sessionLimit=80;try{sessionStorage.setItem('agenthub-chat-search:'+hostId,search.value);}catch{}renderSessions();};
  el('chat-reset-filter').onclick=()=>{
    el('chat-provider-filter').value='all';el('chat-state-filter').value='all';search.value='';search.oninput();
  };
  el('chat-session-list').onclick=async e=>{
    const pin=e.target.closest('[data-pin]')?.dataset.pin;if(pin){pins=pins.includes(pin)?pins.filter(x=>x!==pin):[...pins,pin];try{localStorage.setItem('agenthub-pins:'+hostId,JSON.stringify(pins));}catch{}renderSessions();return;}
    if(e.target.closest('#chat-sessions-more')){sessionLimit+=80;renderSessions();return;}
    const key=e.target.closest('[data-chat-pick]')?.dataset.chatPick;if(!key||selecting)return;
    const entry=getSessions().find(s=>s.listKey===key);if(!entry)return;if(entry.id===id){if(narrow.matches)toggleSessions(false);return;}
    selecting=true;renderSessions();el('chat-session-note').textContent='正在打开所选会话…';
    try{await onSelect?.(entry);}catch(e){if(!disposed){error(e.message);el('chat-session-note').textContent=e.message;}}finally{selecting=false;if(!disposed){renderSessions();}}
  };
  el('chat-sessions-toggle').onclick=()=>toggleSessions();el('chat-sessions-close').onclick=()=>toggleSessions(false);root.querySelector('.session-shade').onclick=()=>toggleSessions(false);
  el('chat-host-new').onclick=()=>onNew?.();narrow.addEventListener('change',syncToggle);syncToggle();renderSessions();
  const escape=e=>{if(e.key==='Escape'&&shell.classList.contains('sessions-open')){toggleSessions(false);el('chat-sessions-toggle').focus();}};root.addEventListener('keydown',escape);
  async function refreshUsage(){
    if(disposed||usagePending)return;clearTimeout(usageTimer);usagePending=true;el('chat-usage-refresh').disabled=true;
    try{usage=await api(`/api/chats/${id}/usage`);}catch{usage={...usage,error:'暂时无法读取额度，请稍后刷新。'};}
    finally{usagePending=false;if(!disposed){el('chat-usage-summary').textContent=usageSummary(usage);if(el('chat-meta-summary'))el('chat-meta-summary').textContent=usageSummary(usage)+' · 详情';el('chat-quota-detail').innerHTML=usageHTML(usage);el('chat-usage-refresh').disabled=false;usageTimer=setTimeout(refreshUsage,60000);}}
  }
  el('chat-usage-refresh').onclick=refreshUsage;el('chat-quota-detail').innerHTML=usageHTML(null);void refreshUsage();
  const settingsButton=document.createElement('button');settingsButton.className='button small';settingsButton.type='button';settingsButton.id='chat-settings';settingsButton.textContent='模型 / 权限';root.querySelector('.chat-model-row').append(settingsButton);
  const permission=document.createElement('p');permission.className='chat-permission';permission.id='chat-permission';root.querySelector('.chat-heading').append(permission);
  const dialog=document.createElement('dialog');dialog.className='chat-settings-dialog';dialog.innerHTML='<form id="chat-settings-form"><h2>Codex 设置</h2><p>沿用这台主机的 CLI 配置。此处主动修改的选项仅作用于本对话，从下一条消息起生效。</p><label>模型<select id="chat-model-select" aria-label="选择模型"></select></label><label>推理强度<select id="chat-effort-select" aria-label="选择推理强度"></select></label><label>权限<select id="chat-permission-select"><option value="keep">保持当前 CLI / 会话权限</option><option value="read">只读 · 按需审批</option><option value="workspace">工作目录可写 · 网络受限 · 按需审批</option><option value="full">完整访问 · 无需审批</option></select></label><p id="chat-settings-current"></p><p id="chat-settings-warning" hidden>完整访问允许该 Agent 按当前系统账号权限修改文件、访问网络和执行命令，不再询问审批。</p><p id="chat-settings-error" role="alert"></p><div class="chat-settings-actions"><button class="button" type="button" id="chat-settings-cancel">取消</button><button class="button primary" type="submit" id="chat-settings-save">保存</button></div></form>';root.append(dialog);
  let modelOptions=[];
  function fillEfforts(value){const m=modelOptions.find(m=>m.model===el('chat-model-select').value);el('chat-effort-select').innerHTML=(m?.efforts||[]).map(e=>`<option value="${esc(e)}">${esc(e)}</option>`).join('');el('chat-effort-select').value=m?.efforts?.includes(value)?value:m?.defaultEffort||'';}
  async function openSettings(){
    el('chat-settings-error').textContent='';el('chat-settings-current').textContent='正在读取远端 CLI…';el('chat-settings-save').disabled=true;el('chat-permission-select').value='keep';el('chat-settings-warning').hidden=true;dialog.showModal();
    try{const options=await api(`/api/chats/${id}/options`);if(disposed)return;modelOptions=options.models;el('chat-model-select').innerHTML=modelOptions.map(m=>`<option value="${esc(m.model)}">${esc(m.name)} · ${esc(m.model)}</option>`).join('');el('chat-model-select').value=options.model;fillEfforts(options.effort);el('chat-settings-current').textContent=`当前权限：${options.sandbox?.type||'CLI 默认'}；审批：${typeof options.approvalPolicy==='string'?options.approvalPolicy:'自定义策略'}`;el('chat-settings-save').disabled=false;revision='';await poll(false);}catch(e){if(!disposed)el('chat-settings-error').textContent=e.message;}
  }
  settingsButton.onclick=openSettings;el('chat-settings-cancel').onclick=()=>dialog.close();el('chat-model-select').onchange=()=>fillEfforts();el('chat-permission-select').onchange=()=>{el('chat-settings-warning').hidden=el('chat-permission-select').value!=='full';};
  el('chat-settings-form').onsubmit=async e=>{e.preventDefault();el('chat-settings-save').disabled=true;try{await api(`/api/chats/${id}/settings`,{model:el('chat-model-select').value,effort:el('chat-effort-select').value,permission:el('chat-permission-select').value});if(disposed)return;dialog.close();revision='';await poll(false);}catch(e){if(!disposed)el('chat-settings-error').textContent=e.message;}finally{if(!disposed)el('chat-settings-save').disabled=false;}};
  async function slash(prompt){
    const match=prompt.match(/^\/([a-z][a-z0-9-]*)(?:\s+([^\n]*))?$/i);if(!match)return false;
    const command=match[1].toLowerCase();
    if(match[2]){error('这个命令请使用对应的界面控件选择参数；未向模型发送。');return true;}
    if(command==='status'){root.querySelector('.chat-inspector').open=true;el('chat-quota').open=true;void refreshUsage();}
    else if(['model','permissions','approvals'].includes(command))void openSettings();
    else if(command==='resume'){toggleSessions(true);search.focus();}
    else if(command==='new')onNew?.();
    else if(command==='compact')await act('compact');
    else if(command==='help')error('已接入 /model、/permissions、/status、/resume、/new、/compact。网页通过同一 Codex 会话协议交互；其他 CLI 专属命令目前请在原生 CLI 中执行。');
    else{error(`/${command} 尚未接入网页，未向模型发送；请在原生 CLI 中使用此命令。`);return true;}
    input.value='';saveDraft();controls();experience?.render();return true;
  }
  try{input.value=sessionStorage.getItem(draftKey)||'';}catch{}
  const tail=followLatest(scroll,transcript);
  function saveDraft(){try{sessionStorage.setItem(draftKey,input.value);}catch{}input.style.height='auto';input.style.height=Math.min(input.scrollHeight,180)+'px';}
  function error(message){requestError=message;el('chat-error').textContent=message;el('chat-error').hidden=!message;}
  function controls(){
    const working=record&&busy(record.status);
    steer.hidden=!(canSteer&&record?.status==='working'&&record.turnId&&!record.compacting);
    steer.disabled=pending||!input.value.trim()||input.value.trim().startsWith('/');
    el('chat-send').textContent=working?'排队发送':'发送 ↑';
    el('chat-send').disabled=!record||!!queued||pending||!input.value.trim()||working&&record.status!=='working';
    el('chat-reconnect').disabled=pending;el('chat-settings').disabled=!!working||pending;
    el('chat-stop').hidden=!working;el('chat-stop').disabled=pending||!record?.turnId;
    el('chat-reconnect').hidden=!record||!['disconnected','interrupted','error'].includes(record.status);
    el('chat-status').textContent=pending?'正在提交…':labels[record?.status]||'正在连接…';
    el('chat-working').textContent=record?.status==='working'?'● Codex 正在回复…':record?.status==='awaiting_approval'?'● 等待你的确认':'';
  }
  function render(r){
    canSteer=r.canSteer??canSteer;
    if(queued&&armed&&(!['working','ready'].includes(r.status)||r.turnId!==queued.turnId||r.nativeId!==queued.nativeId)){
      armed=false;updateQueue();
    }
    if(!disposed&&queued&&armed&&!pending&&r.status==='ready'){
      const next=queued;
      clearQueue();
      void act('send',{prompt:next.prompt}).then(ok=>{
        if(!ok){queued=next;armed=false;updateQueue();if(!disposed)controls();}
      });
    }
    const follow=tail.following||!record;
    record=r;revision=r.revision;el('chat-title').textContent=r.title;el('chat-context').textContent=`${hostName} · ${r.cwd}`;
    el('chat-model').textContent=r.model||'模型尚未返回';el('chat-effort').textContent=r.reasoningEffort?'推理强度 · '+r.reasoningEffort:'';el('chat-token-summary').textContent=tokenSummary(r.tokenUsage);
    if(r.settingsPending){el('chat-model').textContent=r.overrides?.model||r.model;el('chat-effort').textContent=(r.overrides?.effort||r.reasoningEffort||'')+' · 下一条消息生效';}
    el('chat-permission').textContent=r.sandbox?`权限 ${r.sandbox.type} · 审批 ${typeof r.approvalPolicy==='string'?r.approvalPolicy:'自定义'}${r.settingsPending?' · 有待应用设置':''}`:'权限沿用远端 CLI；连接后显示实际策略';
    if(!r.messages.length)transcript.innerHTML='<div class="chat-empty"><span>✳</span><h2>一起开始这段工作</h2><p>描述你的目标，或直接问一个问题。</p></div>';
    else{
      transcript.querySelector('.chat-empty')?.remove();const keep=new Set();
      for(const m of r.messages){keep.add(m.id);const signature=JSON.stringify(m);let node=nodes.get(m.id);
        if(!node){node=document.createElement('article');node.className='chat-message '+m.role;nodes.set(m.id,node);transcript.append(node);}
        if(node._signature!==signature){const opened=node.querySelector('details')?.open;node.innerHTML=messageHTML(m);if(opened&&node.querySelector('details'))node.querySelector('details').open=true;node._signature=signature;
          const copy=node.querySelector('.chat-copy');if(copy)copy.onclick=async()=>{try{await navigator.clipboard.writeText(m.text);copy.textContent='已复制';}catch{copy.textContent='请选择文字复制';}};
        }
      }
      for(const [key,node] of nodes)if(!keep.has(key)){node.remove();nodes.delete(key);}
    }
    el('chat-plan').innerHTML=r.plan?.length?`<details><summary>工作计划</summary>${r.plan.map(p=>`<div>${p.status==='completed'?'✓':p.status==='in_progress'?'◉':'○'} ${esc(p.step)}</div>`).join('')}</details>`:'';
    const next=JSON.stringify(r.approvals);if(next!==approvalKey){approvalKey=next;renderApprovals(r.approvals||[]);}
    el('chat-error').textContent=requestError||r.error||'';el('chat-error').hidden=!el('chat-error').textContent;controls();experience?.render();if(follow)tail.jump();
  }
  function renderApprovals(approvals){
    const area=el('chat-approvals');area.innerHTML='';
    for(const a of approvals){const card=document.createElement('div');card.className='chat-approval';
      if(a.kind==='approval'){
        card.innerHTML=`<strong>需要你的授权</strong><p>${esc(a.reason||'Codex 请求执行以下操作。')}</p>${a.command?`<pre>${esc(a.command)}</pre>`:''}<small>目录：${esc(a.cwd)}</small><div class="chat-approval-actions"></div>`;
        for(const [decision,label] of [['accept','允许一次'],['decline','拒绝'],['cancel','取消本轮']]){if(a.availableDecisions?.length&&!a.availableDecisions.includes(decision))continue;const b=document.createElement('button');b.type='button';b.className='button small';b.textContent=label;b.onclick=()=>act('respond',{requestId:a.id,decision});card.querySelector('.chat-approval-actions').append(b);}
      }else{
        const form=document.createElement('form');form.innerHTML='<strong>Codex 需要你补充信息</strong>';
        for(const q of a.questions){const label=document.createElement('label');label.textContent=q.question;const field=document.createElement('input');field.name=q.id;field.required=true;field.type=q.isSecret?'password':'text';field.maxLength=20000;
          if(q.options?.length){const opts=document.createElement('div');opts.className='chat-approval-actions';for(const o of q.options){const b=document.createElement('button');b.type='button';b.className='button small';b.textContent=o.label;b.title=o.description||'';b.onclick=()=>{field.value=o.label;};opts.append(b);}label.append(opts);}label.append(field);form.append(label);}
        const submit=document.createElement('button');submit.type='submit';submit.className='button primary small';submit.textContent='提交回答';form.append(submit);form.onsubmit=e=>{e.preventDefault();act('respond',{requestId:a.id,answers:Object.fromEntries(new FormData(form))});};card.append(form);
      }area.append(card);
    }
  }
  async function act(action,body={}){if(pending||disposed)return false;pending=true;error('');controls();try{const result=await api(`/api/chats/${id}/${action}`,body);if(disposed)return false;if(result?.id===id&&result.status)render(result);revision='';await poll(false);onChange?.();return true;}catch(e){if(!disposed)error(e.message);return false;}finally{pending=false;if(!disposed){controls();experience?.render();}}}
  async function poll(schedule=true){try{const r=await api(`/api/chats/${id}?revision=${encodeURIComponent(revision)}`);if(!disposed){if(requestError.startsWith('连接中断：'))error('');experience?.networkOK();}if(!disposed&&!r.unchanged&&(!record||r.revision>=record.revision))render(r);}catch(e){if(!disposed){error('连接中断：'+e.message);experience?.networkError(e.message);}}finally{if(schedule&&!disposed)timer=setTimeout(()=>poll(),record&&busy(record.status)?600:1800);}}
  el('chat-back').onclick=onBack;
  input.oninput=()=>{saveDraft();controls();};
  input.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&(!matchMedia('(pointer: coarse)').matches||e.ctrlKey||e.metaKey)){e.preventDefault();el('chat-composer').requestSubmit();}};
  el('chat-composer').onsubmit=async e=>{e.preventDefault();if(!record||pending||queued||!input.value.trim())return;const prompt=input.value.trim();error('');
    if(record.status==='working'){
      if(prompt.startsWith('/'))return error('请等本轮结束再执行斜杠命令');
      if(!record.turnId||record.compacting)return error('请等当前操作完成再排队');
      if(prompt.length>30000)return error('消息不能超过 30000 字');
      queued={prompt,turnId:record.turnId,nativeId:record.nativeId};armed=true;
      input.value='';saveDraft();updateQueue();controls();return;
    }
    if(busy(record.status)||await slash(prompt))return;if(disposed||pending||busy(record?.status))return;pending=true;controls();
    try{await api(`/api/chats/${id}/send`,{prompt});if(input.value.trim()===prompt){input.value='';saveDraft();}revision='';await poll(false);onChange?.();}
    catch(e){if(!disposed)error(e.message);}finally{pending=false;if(!disposed){controls();experience?.render();input.focus();}}
  };
  el('chat-stop').onclick=()=>{armed=false;updateQueue();return act('interrupt')};el('chat-reconnect').onclick=()=>act('reconnect');
  experience=enhanceChat({root,id,hostId,api,getRecord:()=>record,getHost,onChange,reconnect:()=>act('reconnect'),isPending:()=>pending});
  saveDraft();controls();void poll();
  const dispose=()=>{saveDraft();disposed=true;tail.dispose();experience?.dispose();clearTimeout(timer);clearTimeout(usageTimer);narrow.removeEventListener('change',syncToggle);root.removeEventListener('keydown',escape);root.classList.remove('is-chat');};
  dispose.refreshSessions=renderSessions;return dispose;
}
