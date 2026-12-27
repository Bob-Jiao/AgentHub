import {followLatest} from './follow-latest.js';
import {mountChat} from './chat.js';
import {pasteTerminal,sendInput} from './terminal-paste.js';
import {bindLocalScroll,terminalSnapshots} from './terminal-scroll.js';
import {hostSessions,searchSessions,newestFirst,sessionTime} from './chat-sessions.js';
import {createHistorySync,renderHistoryStatus} from './history-sync.js';
import {createApi} from './api.js';
let disposeChat=null,disposeTerminalEvents=null;
const $=id=>document.getElementById(id), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let data=null,view='overview',hostFilter='all',providerFilter='all',query='',sessionTab='all',selectedProvider='codex',currentSession=null,currentHistory=null,terminal=null,fit=null,ws=null,resizeObserver=null,historyRequest=0,editingHostId='',tailDevices=[];
const categoryNames={local:'本机',dsw:'DSW',cluster:'集群',server:'SSH'};
const statusNames={ready:'可对话',working:'回复中',awaiting_approval:'等待确认',error:'需要处理',disconnected:'连接断开',running:'运行中',starting:'启动中',stopped:'已停止',stopping:'正在停止',completed:'已结束',failed:'异常退出',interrupted:'服务已重启',online:'在线',degraded:'连接波动',offline:'未连接',unchecked:'待检测',checking:'检测中'};
const api=createApi();
const historySync=createHistorySync({
  api,getHosts:()=>data?.hosts||[],visible:()=>!document.hidden,refresh,
  changed:()=>{disposeChat?.refreshSessions?.();renderHistoryStatus($('session-sync'),historySync.status(hostFilter));}
});
function toast(message){$('toast').textContent=message;$('toast').classList.add('visible');clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('toast').classList.remove('visible'),5000);}
function provider(id){return data.providers.find(p=>p.id===id)||{id,name:'终端',short:'SH',color:'#aebbc6'};}
function host(id){return data.hosts.find(h=>h.id===id)||{id,name:'未知主机',check:{agents:{}}};}
function logo(id){const p=provider(id);return `<span class="agent-logo" style="color:${p.color};background:${p.color}12">${esc(p.short)}</span>`;}
function tag(status){return `<span class="tag ${['running','online'].includes(status)?'green':['failed','offline'].includes(status)?'red':''}">${esc(statusNames[status]||status)}</span>`;}
function time(value){if(!value)return '—';const date=new Date(value);if(Number.isNaN(+date))return '—';const mins=Math.max(0,Math.floor((Date.now()-date)/60000));return mins<1?'刚刚':mins<60?`${mins} 分钟前`:mins<1440?`${Math.floor(mins/60)} 小时前`:date.toLocaleDateString('zh-CN',{month:'short',day:'numeric'});}
const matchesHost=s=>hostFilter==='all'||s.hostId===hostFilter;
function filtered(list){return searchSessions(list.filter(s=>matchesHost(s)&&(providerFilter==='all'||s.provider===providerFilter)),query);}
function row(s,history=s.source==='history'){
  const preview=history||s.externalTerminal&&s.historyKey&&!(s.managed&&['running','interrupted'].includes(s.status));
  const action=preview?'history':'session',key=preview?s.historyKey||s.key:s.id;
  const state=s.managed&&s.status==='interrupted'?'<span class="tag">接回原终端</span>':s.link&&s.status==='running'?'<span class="tag">'+esc(s.link)+'</span>':s.externalTerminal?'<span class="tag green">终端已打开</span>':history?'<span class="tag">原生历史</span>':(s.mode==='chat'?'<span class="tag blue">对话</span>':'')+tag(s.status);
  return `<div class="session-row" role="button" tabindex="0" data-${action}="${esc(key)}">${logo(s.provider)}<div class="session-main"><div class="session-title">${esc(s.title||s.nativeId||s.sessionId||'未命名会话')}</div><div class="session-meta">${esc(host(s.hostId).name)} <span> / </span> ${esc(s.cwd||'未记录目录')}</div></div>${state}<span class="session-time">${time(sessionTime(s))}</span></div>`;
}
function sidebar(){
  $('nav-count').textContent=data.history.length;
  $('host-nav').innerHTML=`<button class="host-link ${hostFilter==='all'?'selected':''}" data-host-filter="all">全部设备 · ${data.hosts.length}</button>`+data.hosts.map(h=>`<button class="host-link ${hostFilter===h.id?'selected':''}" data-host-filter="${h.id}"><i class="status-dot ${h.check.status}"></i>${esc(h.name)}</button>`).join('');
  $('connection-state').textContent=location.protocol==='https:'?'Tailscale 安全连接':'本地服务已连接';$('access-badge').textContent=location.protocol==='https:'?'Tailscale 已连接':'本机工作台';
  document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
  $('page-name').textContent=({overview:'总览',sessions:'会话中心',hosts:'主机与集群',guide:'接入指南',terminal:'原生终端',chat:'对话'})[view];
}
function overview(){const running=data.sessions.filter(s=>s.status==='running'),current=host(hostFilter==='all'?'local':hostFilter),available=data.providers.filter(p=>current.check.agents?.[p.id]?.available),list=hostSessions(data,hostFilter).slice(0,5);
  return `<div class="hero"><div><div class="eyebrow">YOUR AGENTS. ONE WORKSPACE.</div><h1>把每一台机器，变成工作台。</h1><p>本地与集群上的 Agent，在这里一起工作。</p></div><div class="hero-side">WORKSPACE / PERSONAL<b>${new Date().toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric'})}</b>图形聊天 · 本地与集群</div></div>
  <div class="stats"><div class="stat"><div class="stat-label">运行中的终端<span>◌</span></div><div class="stat-value">${String(running.length).padStart(2,'0')}<em>会话</em></div></div><div class="stat"><div class="stat-label">已连接的设备<span>▦</span></div><div class="stat-value">${String(data.hosts.filter(h=>h.check.status==='online').length).padStart(2,'0')}<em>/ ${data.hosts.length} 台</em></div></div><div class="stat"><div class="stat-label">原生历史记录<span>▤</span></div><div class="stat-value">${data.history.length}<em>会话</em></div></div><div class="stat"><div class="stat-label">当前设备已发现 CLI<span>⌘</span></div><div class="stat-value">${String(available.length).padStart(2,'0')}<em>/ ${data.providers.length} Agent</em></div></div></div>
  <div class="section-heading"><h2>选择你的 Agent</h2><p>${esc(current.name)} · 安装状态不代表已登录</p></div><div class="agent-grid">${data.providers.map(p=>{const found=current.check.agents?.[p.id]?.available;return `<article class="agent-card"><div class="agent-top">${logo(p.id)}<span class="tag ${found?'green':''}">${found?'已发现 CLI':current.check.status==='online'?'未发现':'待检测'}</span></div><h3>${p.name}</h3><p>${p.description}</p><button class="${found?'':'unavailable'}" data-start-provider="${p.id}">${found?(p.id==='codex'?'打开对话':'启动终端'):'选择其他设备'}</button></article>`;}).join('')}</div>
  <div class="overview-bottom"><section class="panel"><div class="panel-heading"><h2>最近的会话</h2><button class="text-button" data-go="sessions">查看全部</button></div>${list.length?list.map(s=>row(s)).join(''):`<div class="empty"><strong>你的工作会从这里开始</strong>${data.hosts.some(h=>h.scanning)?'正在扫描原生历史…':'新建会话，或连接一台已有 Agent 的主机。'}</div>`}</section><aside class="panel machine-panel"><div class="panel-heading"><h2>设备概况</h2>${tag(current.check.status)}</div><div class="machine-card"><div class="machine-name">${esc(current.name)}<span class="muted">${current.kind==='local'?'LOCAL':'SSH'}</span></div><div class="machine-details"><div><span>环境</span><b>${esc(current.check.platform||'等待检测')}</b></div><div><span>可见 CLI</span><b>${available.length} / 5</b></div><div><span>历史会话</span><b>${current.historyCount}</b></div><div><span>连接方式</span><b>${current.kind==='local'?'本机进程':'OpenSSH'}</b></div></div><div class="mini-line">${Array(30).fill('<i></i>').join('')}</div><div class="machine-foot">${esc(current.hostname||current.alias||'本机环境')}<br>上次检测：${time(current.check.checkedAt)}</div></div><div class="connect-prompt">让集群上的 Agent 也加入工作空间。<button class="button subtle small" data-add-host>＋ 连接远程主机</button></div></aside></div>`;
}
function sessionsView(){
  const choices=[['all','全部会话'],['history','原生历史'],['managed','工作台会话']];
  return `<div class="hero"><div><div class="eyebrow">SESSIONS</div><h1>会话中心</h1><p>查找在集群终端或工作台中打开的会话。</p></div><button class="button primary" data-new>＋ 新建会话</button></div>
    <div class="filter-bar session-filters">
      <div class="segmented">${choices.map(([id,label])=>`<button data-tab="${id}" class="${sessionTab===id?'active':''}">${label} <span id="count-${id}"></span></button>`).join('')}</div>
      <select id="session-device" aria-label="选择设备"><option value="all">全部设备</option>${data.hosts.map(h=>`<option value="${esc(h.id)}" ${h.id===hostFilter?'selected':''}>${esc(h.name)}</option>`).join('')}</select>
      <select id="provider-filter" aria-label="筛选 Agent"><option value="all">全部 Agent</option>${data.providers.map(p=>`<option value="${esc(p.id)}" ${providerFilter===p.id?'selected':''}>${esc(p.name)}</option>`).join('')}</select>
      <input type="search" id="session-search" class="search" placeholder="搜索会话、目录、ID" value="${esc(query)}">
      <button type="button" class="text-button" id="clear-session-filter" hidden>清除筛选</button>
    </div>
    <div class="history-sync" id="session-sync"><span role="status"></span><button class="text-button" type="button" data-scan="${esc(hostFilter)}">刷新历史</button></div>
    <div class="panel" id="session-list"></div>
    <p class="terminal-hint">原生历史读取 Codex、Claude Code 和 AGY。Kimi 和 DSH 的工作台终端可在“工作台会话”中查看。</p>`;
}
function updateSessionList(){
  const container=$('session-list');
  if(!container||view!=='sessions')return;
  const lists={all:hostSessions(data,hostFilter),history:data.history,managed:data.sessions};
  for(const [id,items] of Object.entries(lists))$('count-'+id).textContent=items.filter(matchesHost).length;
  const selected=filtered(lists[sessionTab]).sort(newestFirst);
  $('clear-session-filter').hidden=!(query||providerFilter!=='all'||sessionTab!=='all');
  const html=selected.map(s=>row(s,sessionTab==='history'||s.source==='history')).join('')||
    '<div class="empty">没有匹配的会话。请检查筛选条件或刷新历史。</div>';
  if(container._rendered!==html){container.innerHTML=html;container._rendered=html;}
  renderHistoryStatus($('session-sync'),historySync.status(hostFilter));
}
function showDevice(id){
  hostFilter=id;query='';providerFilter='all';sessionTab='all';
  navigate('sessions',id==='all');
  if(id!=='all')void historySync.request(id);
}
function gpuPanel(h){const gpus=h.check.gpus||[];return gpus.length?`<div class="gpu-panel"><div class="gpu-heading">${gpus.length} 张 GPU <span>检测于 ${time(h.check.checkedAt)}</span></div>${gpus.map(g=>`<div class="gpu-row"><span>GPU ${esc(g.index)} · ${esc(g.name)}</span><b>${g.utilization==null?'—':g.utilization+'%'} 使用率</b><div class="gpu-track"><i style="width:${g.memoryTotalMiB?Math.min(100,100*(g.memoryUsedMiB||0)/g.memoryTotalMiB):0}%"></i></div><small>${g.memoryUsedMiB==null?'—':(g.memoryUsedMiB/1024).toFixed(1)} / ${g.memoryTotalMiB==null?'—':(g.memoryTotalMiB/1024).toFixed(0)} GiB 显存</small></div>`).join('')}</div>`:h.check.gpuError?`<p class="host-error">${esc(h.check.gpuError)}</p>`:'';}
function workspaceShortcuts(){const h=host($('session-host').value);$('workspace-shortcuts').innerHTML=[...new Set([h.defaultCwd,...(h.workspacePaths||[])])].filter(Boolean).map(p=>`<button type="button" class="button small" data-workspace="${esc(p)}">${esc(p)}</button>`).join('');}
function hostsView(){return `<div class="hero"><div><div class="eyebrow">MACHINES & CLUSTERS</div><h1>工作在哪里，Agent 就在哪里。</h1><p>管理本机、DSW 与集群入口。GPU 指标为最近一次连接检测的快照。</p></div><button class="button primary" data-add-host>＋ 连接主机</button></div><div class="host-grid">${data.hosts.map(h=>`<article class="panel host-card"><div class="machine-name"><h3>${esc(h.name)}</h3>${tag(h.check.status)}</div><p class="host-group">${esc(categoryNames[h.kind==='local'?'local':h.category||'server'])}${h.group?' · '+esc(h.group):''}</p><div class="host-address">${esc(h.kind==='local'?h.hostname:h.alias||`${h.user}@${h.hostname}:${h.port}`)}</div><div class="agents-list">${data.providers.map(p=>`<span class="tag ${h.check.agents?.[p.id]?.available?'green':''}">${p.name} · ${h.check.agents?.[p.id]?.available?'已发现':'未检测到'}</span>`).join('')}</div><p class="terminal-hint">项目目录：${esc(h.defaultCwd)}<br>历史记录：${h.historyCount} 个${h.scanning?' · 正在扫描':''}</p>${gpuPanel(h)}${h.check.error?`<p class="host-error">${esc(h.check.error)}</p>`:''}${h.historyError?.length||h.historyStale?'<p class="host-error">历史未完整同步，可重新扫描。</p>':''}<div class="host-actions"><button class="button small" data-check="${h.id}">检测连接</button><button class="button small" data-scan="${h.id}">扫描历史</button><button class="button small" data-shell="${h.id}">${h.kind==='local'?'本机终端':'SSH 终端'}</button><button class="button primary small" data-host-new="${h.id}">新会话</button>${h.kind==='ssh'?`<button class="button small" data-edit-host="${h.id}">编辑</button>`:''}</div></article>`).join('')}</div>`;}
function guideView(){return `<div class="hero"><div><div class="eyebrow">GET CONNECTED</div><h1>从一台机器，到整个工作空间。</h1><p>Agent Hub 负责连接与组织，Agent CLI 负责执行。</p></div></div><div class="guide"><article><h2>本机：安装 CLI，即可连接</h2><p>在本机终端确认 <code>codex</code>、<code>claude</code>、<code>kimi</code>、<code>dsh</code> 或 <code>agy</code> 可执行。点击“检测连接”刷新发现结果，再启动对应会话。Codex 默认打开图形聊天，沿用设备上的登录和默认模型；其他 Agent 目前保留原生终端。</p></article><article><h2>Tailscale：选择设备即可连接</h2><p>点击“连接主机”，从 Tailscale 列表选择已联网的 Linux 设备，填写登录用户名和工作目录即可。已接入设备会复用其原有配置。</p><p>手机安装 Tailscale 并登录授权账号后，打开个人 HTTPS 入口，再添加到主屏幕。运行工作台的电脑需保持开机联网。</p></article><article><h2>集群：沿用你的 SSH 配置</h2><p>添加主机时，可以填写已有的 SSH 别名，也可以填写地址、用户名、端口、密钥路径和跳板机。首次连接先打开“SSH 终端”，核对主机指纹并完成登录，再检测连接。自动扫描需要免交互登录和远端 Python 3。</p><p>新会话在目标主机的目录里运行。若 CLI 不在非交互 shell 的 PATH 中，可在主机编辑页填写“远端 CLI 所在目录”，检测与启动会使用相同的路径。Slurm 集群可在 SSH 终端内使用现有 <code>srun</code> / <code>salloc</code> 流程进入计算节点，再启动 Agent；当前不自动提交调度作业。</p></article><article><h2>五种 Agent，各自保留原生能力</h2><table><thead><tr><th>Agent</th><th>启动与交互</th><th>历史与恢复</th></tr></thead><tbody>${data.providers.map(p=>`<tr><td>${p.name}</td><td>${p.id==='codex'?'图形聊天，页面内回复与审批':'原生终端，保留登录与审批'}</td><td>${p.history?'自动发现历史，可指定 ID 恢复':p.resume?'工作台记录，可填写 ID 恢复':'工作台记录，原生 CLI 中选择历史'}</td></tr>`).join('')}</tbody></table></article><article><h2>会话在什么时候结束？</h2><p>关闭浏览器标签页不会结束工作台中的终端；重新打开“工作台会话”可以回到现场。停止终端、停止本地服务或关闭电脑会中断本机进程。远程 SSH 断线后的任务存活取决于远端程序；需要持久运行时，在 SSH 终端使用 <code>tmux</code>。</p><p>手机可通过配置好的 Tailscale HTTPS 入口访问，并添加到主屏幕。逐主机的多人权限、Slurm 状态同步尚未启用。终端滚屏只保留在服务内存中，服务重启后可恢复 Agent 原生会话，但不能恢复旧终端画面。</p></article></div>`;}
function disposeTerminal(){disposeChat?.();disposeChat=null;disposeTerminalEvents?.();disposeTerminalEvents=null;if(ws){ws.onclose=null;ws.close();ws=null;}resizeObserver?.disconnect();resizeObserver=null;terminal?.dispose();terminal=null;}
function render(){if(!data)return;sidebar();if(['terminal','chat'].includes(view))return;$('workspace').innerHTML=view==='overview'?overview():view==='sessions'?sessionsView():view==='hosts'?hostsView():guideView();if(view==='sessions')updateSessionList();}
function navigate(next,scan=true){
  disposeTerminal();view=next;currentSession=null;history.replaceState(null,'',location.pathname);render();
  if(scan)void historySync.tick(view,hostFilter);
}
async function refresh({renderPage=true}={}){
  try{
    data=await api('/api/overview');sidebar();disposeChat?.refreshSessions?.();
    if(view==='sessions')updateSessionList();
    else if(renderPage&&!['terminal','chat'].includes(view)&&!$('new-dialog').open&&!$('host-dialog').open)render();
  }catch(e){$('connection-state').textContent='本地服务未连接';toast(e.message);}
}
async function refreshVisible(){
  if(document.hidden)return;
  const editing=['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName);
  await refresh({renderPage:!editing});
  if(data)void historySync.tick(view,hostFilter);
}

function openNew(p='codex',h=hostFilter==='all'?'local':hostFilter,entry=null){if(!data)return;selectedProvider=p;$('new-form').reset();$('session-error').textContent='';$('session-host').innerHTML=data.hosts.map(x=>`<option value="${x.id}">${esc(x.name)}</option>`).join('');$('session-host').value=h;$('session-cwd').value=entry?.cwd||host(h).defaultCwd;$('session-native-id').value=entry?.sessionId||'';$('session-title').value=entry?.title||'';$('resume-details').open=!!entry;renderAgentPicker();workspaceShortcuts();$('new-dialog').showModal();}
function updateStrategies(){
  $('continue-options').hidden=selectedProvider!=='codex'||!$('session-native-id').value.trim();
}
$('session-native-id').addEventListener('input',updateStrategies);
function renderAgentPicker(){updateStrategies();$('agent-picker').innerHTML=data.providers.map(p=>`<button type="button" class="agent-option ${p.id===selectedProvider?'selected':''}" data-pick="${p.id}"><span>${p.short}</span>${p.name}</button>`).join('');const h=host($('session-host').value),found=h.check.agents?.[selectedProvider]?.available;$('agent-note').textContent=found?'已发现 CLI。登录、模型选择和工具审批将在原生终端中完成。':h.kind==='ssh'?'尚未确认远端 CLI。启动时会通过 SSH 连接；如未安装，错误会显示在终端中。':'本机尚未发现该 CLI。请先安装，或选择已安装它的远程主机。';$('launch-button').disabled=h.kind==='local'&&!found&&selectedProvider!=='codex';if(selectedProvider==='codex')$('agent-note').textContent='以聊天界面打开 Codex：直接发消息、查看回复和执行过程，授权请求会显示在页面中。沿用所选设备上的 Codex 登录。';$('launch-button').textContent=selectedProvider==='codex'?'打开对话':'启动原生终端';$('session-native-id').disabled=selectedProvider==='dsh';}
async function openHost(editId=''){editingHostId=typeof editId==='string'?editId:''; $('host-form').reset();$('connect-tailscale').classList.toggle('active',!editingHostId);$('connect-manual').classList.toggle('active',!!editingHostId); if(editingHostId){const h=host(editingHostId); for(const [field,key] of Object.entries({'host-name':'name','host-alias':'alias','host-address':'hostname','host-user':'user','host-port':'port','host-cwd':'defaultCwd','host-key':'identityFile','host-jump':'jump','host-category':'category','host-group':'group','host-knownhosts':'knownHostsFile','host-chat-path':'codexChatPath','host-chat-env':'codexEnvFile'}))$(field).value=h[key]||''; $('host-chat-proxy').checked=!!h.codexProxyStartup; $('host-workspaces').value=(h.workspacePaths||[]).join('\n'); $('host-binpaths').value=(h.binPaths||[]).join('\n');} $('host-error').textContent='';$('host-advanced').open=!!editingHostId;$('tailscale-picker').hidden=!!editingHostId;$('host-dialog').showModal();if(!editingHostId)void loadTailDevices();try{const r=await api('/api/ssh-aliases');$('ssh-aliases').innerHTML=r.aliases.map(a=>`<option value="${esc(a)}">`).join('');}catch{}}
async function loadTailDevices(){
  $('tailscale-device').innerHTML='<option value="">正在查找设备…</option>';
  try{const r=await api('/api/tailscale/devices');tailDevices=r.devices;
    $('tailscale-device').innerHTML='<option value="">选择设备</option>'+tailDevices.map(d=>`<option value="${esc(d.id)}">${esc(d.name)} · ${d.online?'在线':'离线'}${d.hostId?' · 已接入':''}</option>`).join('');
    $('tailscale-note').textContent=r.running?(tailDevices.length?'选择设备后自动填地址；已接入设备会打开现有配置。':'尚未发现 Linux 设备。先在 DSW 登录同一 Tailscale 网络，再刷新。'):'请先在运行 AgentHub 的电脑登录 Tailscale。';
  }catch(e){$('tailscale-device').innerHTML='<option value="">暂无设备</option>';$('tailscale-note').textContent='无法读取 Tailscale 设备：'+e.message+'。也可以选择手动 SSH。';}
}
$('tailscale-device').onchange=()=>{const d=tailDevices.find(x=>x.id===$('tailscale-device').value);if(!d)return;if(d.hostId){openHost(d.hostId);return;}$('host-name').value=d.name;$('host-address').value=d.address;$('host-alias').value='';$('host-port').value='22';$('host-group').value='Tailscale';$('host-user').focus();};
$('refresh-devices').onclick=loadTailDevices;
$('connect-manual').onclick=()=>{$('tailscale-picker').hidden=true;$('host-advanced').open=true;$('connect-manual').classList.add('active');$('connect-tailscale').classList.remove('active');};
$('connect-tailscale').onclick=()=>{$('tailscale-picker').hidden=false;$('host-advanced').open=false;$('connect-tailscale').classList.add('active');$('connect-manual').classList.remove('active');void loadTailDevices();};
async function selectChatEntry(entry){
  if(entry.externalTerminal)return openHistory(entry.historyKey||entry.key);
  if(entry.source==='managed')return openSession(entry.id);
  if(entry.provider!=='codex')return openHistory(entry.key);
  let r;
  try{r=await api('/api/chats',{hostId:entry.hostId,cwd:entry.cwd,nativeId:entry.sessionId,title:entry.title});}
  catch(err){if(!/active writer/i.test(err.message))throw err;openNew('codex',entry.hostId,entry);$('session-error').textContent=writerHint;return;}
  await refresh({renderPage:false});return openSession(r.id);
}
async function openSession(id){const rec=data.sessions.find(s=>s.id===id);if(!rec)return;if(rec.mode==='chat'){disposeTerminal();view='chat';currentSession=id;hostFilter=rec.hostId;history.replaceState(null,'','#chat/'+id);sessionTab='all';sidebar();disposeChat=mountChat({root:$('workspace'),id,api,hostId:rec.hostId,hostName:host(rec.hostId).name,getHost:()=>host(rec.hostId),getHosts:()=>data.hosts,onHostChange:async hostId=>{const recent=hostSessions(data,hostId).find(s=>s.mode==='chat'&&!s.externalTerminal);if(!recent)return showDevice(hostId);void historySync.request(hostId);await openSession(recent.id);},historySync,getSessions:()=>hostSessions(data,rec.hostId),onSelect:selectChatEntry,onNew:()=>openNew('codex',rec.hostId),onBack:()=>navigate('sessions'),onChange:()=>refresh({renderPage:false})});void historySync.tick(view,hostFilter);return;}if(rec.managed&&rec.status==='interrupted'){
    try{await api('/api/sessions/'+id+'/attach',{});rec.status='running';}catch(e){toast(e.message);return;}
  }
  if(rec.status!=='running'){openNew(rec.provider==='shell'?'codex':rec.provider,rec.hostId,{cwd:rec.cwd,title:rec.title,sessionId:rec.nativeId});toast('旧终端已结束。可重新启动或填写原生 Session ID 恢复。');return;}
  disposeTerminal();view='terminal';currentSession=id;history.replaceState(null,'','#terminal/'+id);sidebar();$('workspace').innerHTML=`<div class="terminal-layout"><div class="terminal-header"><div><div class="eyebrow">LIVE WORKSPACE</div><h1>${esc(rec.title)}</h1><p>${esc(host(rec.hostId).name)} / ${esc(rec.cwd)}</p></div><div class="terminal-actions"><button class="button small" data-go="sessions">会话列表</button><button class="button small" id="interrupt-terminal">Ctrl+C</button><button class="button danger small" id="stop-terminal">结束终端</button></div></div><div class="terminal-shell"><div class="terminal-bar"><span class="terminal-lights"><i></i><i></i><i></i></span>${esc(provider(rec.provider).name)}<span id="terminal-connection" class="muted">连接中…</span></div><div id="terminal"></div><div class="terminal-keys" role="toolbar" aria-label="终端快捷键"><button type="button" data-terminal-key="keyboard">键盘</button><button type="button" data-terminal-key="escape">Esc</button><button type="button" data-terminal-key="tab">Tab</button><button type="button" data-terminal-key="up" aria-label="上方向键">↑</button><button type="button" data-terminal-key="down" aria-label="下方向键">↓</button><button type="button" data-terminal-key="enter">Enter ↵</button></div></div><div class="terminal-hint"><b>原生交互已保留。</b> 直接在终端输入，使用 CLI 的登录、模型切换与审批操作。关闭页面不会停止终端。仅标有「tmux 托管」的终端支持 SSH 断线重挂载。<br>若 Agent 提示需要认证或网络不可用，请按终端错误处理；工作台不会自动绕过审批。</div></div>`;
  terminal=new Terminal({cursorBlink:true,fontFamily:'Cascadia Code, Consolas, monospace',fontSize:14,lineHeight:1.2,scrollback:5000,theme:{background:'#111519',foreground:'#dce5ee',cursor:'#c1f38b',selectionBackground:'#43533a'}});fit=new FitAddon.FitAddon();terminal.loadAddon(fit);terminal.open($('terminal'));fit.fit();
  const activeTerminal=terminal;
  const surface=$('terminal');
  let cancelScroll=()=>false,warmScroll=()=>{};
  if(rec.managed){
    const browse=document.createElement('button');
    browse.type='button';browse.className='button small';browse.textContent='跨屏选择';
    $('terminal-connection').parentElement.append(browse);
    let pending=null;
    const snapshots=terminalSnapshots(id,()=>api('/api/sessions/'+id+'/scrollback'));
    cancelScroll=()=>{
      if(!pending)return false;
      pending=null;browse.textContent='跨屏选择';return true;
    };
    if(rec.provider==='agy'){
      warmScroll=()=>{
        if(current()&&ready&&!document.hidden)snapshots.warm();
      };
      surface.addEventListener('mouseenter',warmScroll);
      bindLocalScroll(surface,{selected:()=>activeTerminal.hasSelection(),show:showScrollback,cancel:cancelScroll});
      surface.parentElement.addEventListener('focusin',e=>{
        if(!surface.contains(e.target)&&e.target!==browse)cancelScroll();
      });
    }
    async function showScrollback(direction=0){
      if(pending){
        if(!direction){
          cancelScroll();
          activeTerminal.focus();
        }
        return;
      }
      const token=pending=Symbol();
      browse.textContent='读取中 · 取消等待';
      const selected=activeTerminal.getSelection();
      try{
        // Only reuse a recent snapshot for wheel selection. Explicit clicks refresh.
        const snapshot=snapshots.peek();
        const cached=direction&&snapshot&&
          snapshot.text.includes(selected.replace(/\r\n/g,'\n'));
        if(cached)warmScroll();
        const result=cached?snapshot:await snapshots.read();
        if(pending!==token)return;
        if(!current()||!result.text||document.hidden)return;
        if(direction&&activeTerminal.getSelection()!==selected)return;
        const dialog=document.createElement('dialog');
        dialog.className='history-dialog';
        dialog.style.width='min(94vw,1500px)';
        dialog.innerHTML='<div class="dialog-heading"><b>终端快照 · 可滚动拖选，按住 Shift 点击可扩选</b><button class="button small">返回实时终端</button></div><pre tabindex="0"></pre><div class="dialog-actions"><button class="button small">回到最新</button><button class="button primary">复制选中</button></div>';
        const pre=dialog.querySelector('pre');
        if(cached)dialog.querySelector('b').textContent='本地快照 · '+new Date(result.at).toLocaleTimeString('zh-CN')+' · 返回后点「跨屏选择」刷新';
        pre.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto;overscroll-behavior:contain;height:65vh;user-select:text;line-height:1.6;padding:12px;background:#111519;color:#dce5ee';
        pre.textContent=result.text;
        const [back,end,copy]=dialog.querySelectorAll('button');
        const selection=()=>pre.contains(window.getSelection()?.anchorNode)?window.getSelection().toString():'';
        copy.onmousedown=e=>e.preventDefault();
        copy.onclick=async()=>{
          const value=selection();
          if(!value)return toast('请先选中文字');
          try{await navigator.clipboard.writeText(value);copy.textContent='已复制';}
          catch{toast('请按 Ctrl+C 复制');}
        };
        pre.oncontextmenu=e=>{if(selection()){e.preventDefault();copy.click();}};
        end.onclick=()=>{pre.scrollTop=pre.scrollHeight;};
        back.onclick=()=>dialog.close();
        dialog.onclose=()=>{dialog.remove();if(current())activeTerminal.focus();};
        surface.parentElement.append(dialog);dialog.showModal();pre.focus();end.onclick();
        const needle=selected.replace(/\r\n/g,'\n').trim();
        const index=needle?result.text.lastIndexOf(needle):-1;
        if(index>=0){
          const start=index,finish=index+needle.length;
          window.getSelection().setBaseAndExtent(pre.firstChild,direction<0?finish:start,pre.firstChild,direction<0?start:finish);
          const rect=window.getSelection().getRangeAt(0).getBoundingClientRect();
          pre.scrollTop+=rect.top-pre.getBoundingClientRect().top-pre.clientHeight/3;
        }
        if(direction)pre.scrollBy(0,direction*100);
        if(direction&&!selected){
          end.onclick=()=>dialog.close();
          pre.addEventListener('wheel',event=>{
            if(event.deltaY>0&&pre.scrollTop+pre.clientHeight>=pre.scrollHeight-1&&!selection()){
              event.preventDefault();dialog.close();
            }
          },{passive:false});
        }
      }catch(err){if(current()&&pending===token)toast(err.message);}
      finally{if(pending===token){pending=null;browse.textContent='跨屏选择';}}
    }
    browse.onclick=()=>showScrollback();
    if(rec.provider!=='agy')surface.addEventListener('wheel',e=>{
      if(e.ctrlKey||!e.deltaY||!activeTerminal.hasSelection())return;
      e.preventDefault();e.stopImmediatePropagation();
      void showScrollback(Math.sign(e.deltaY));
    },{capture:true,passive:false});
  }
  // Never let xterm translate wheel motion into Up/Down in the alternate buffer.
  activeTerminal.attachCustomWheelEventHandler(event=>{
    if(rec.provider!=='claude'||activeTerminal.buffer.active.type!=='alternate'||
       activeTerminal.modes.mouseTrackingMode!=='none'||event.ctrlKey)return true;
    event.preventDefault();
    if(event.deltaY<0&&rec.managed&&!surface.dataset.scrollHint){
      surface.dataset.scrollHint='1';
      toast('终端未开启鼠标回滚。可按 Ctrl+B，再按 [，用 PageUp 回看，Esc 返回。');
    }
    return false;
  });
  const copySelection=async()=>{
    const value=activeTerminal.getSelection();
    if(!value)return toast('请先拖选终端文字');
    try{await navigator.clipboard.writeText(value);toast('已复制选中文字');}
    catch{toast('浏览器未允许剪贴板访问，请按 Ctrl+Shift+C 或 Ctrl+C 复制');}
  };
  // xterm's Shift override keeps selection local while leaving wheel reports intact.
  surface.addEventListener('mousedown',event=>{
    if(event.button===2&&activeTerminal.hasSelection()){
      event.stopImmediatePropagation();event.preventDefault();return;
    }
    if(event.button===0&&rec.managed&&!event.shiftKey&&!event.ctrlKey&&!event.altKey){
      Object.defineProperty(event,'shiftKey',{value:true});
    }
  },true);
  surface.addEventListener('contextmenu',event=>{
    if(!activeTerminal.hasSelection())return;
    event.preventDefault();event.stopImmediatePropagation();void copySelection();
  },true);
  activeTerminal.attachCustomKeyEventHandler(event=>{
    if((event.ctrlKey||event.metaKey)&&event.code==='KeyC'&&activeTerminal.hasSelection()){
      if(event.type==='keydown'){event.preventDefault();void copySelection();}
      return false;
    }
    return true;
  });
  const historyEntry=()=>data.history.find(e=>rec.nativeId&&e.hostId===rec.hostId&&e.provider===rec.provider&&e.sessionId===rec.nativeId);
  const latest=document.createElement('button');
  latest.type='button';latest.className='button small';latest.textContent='↓ 回到最新';
  latest.style.marginLeft='auto';
  latest.onclick=()=>{
    cancelScroll();
    activeTerminal.scrollToBottom();
    activeTerminal.focus();
    surface.scrollIntoView({block:'nearest'});
    if(rec.managed&&rec.provider!=='agy')toast('若仍在 tmux 回看模式，按 Esc 返回实时画面');
  };
  $('terminal-connection').parentElement.append(latest);
  if(historyEntry()){
    const button=document.createElement('button');
    button.type='button';button.className='button small';button.textContent='对话记录';
    button.style.flexShrink='0';
    button.onclick=()=>{
      const entry=historyEntry();
      if(!entry)return toast('未找到原生记录，请刷新历史');
      void openHistory(entry.key);
      $('resume-history').hidden=true;
      $('history-dialog').addEventListener('close',()=>{$('resume-history').hidden=false;if(current())activeTerminal.focus()},{once:true});
    };
    $('terminal-connection').parentElement.append(button);
  }
  let activeWs,ended=false,attempts=0,ready=false,lastSize='',resizeTimer;
  const current=()=>terminal===activeTerminal;
  const draft=document.createElement('div');
  draft.className='terminal-draft';
  draft.innerHTML='<textarea rows="2" aria-label="本地输入" placeholder="本地输入，粘贴到终端后按 Enter 提交"></textarea><button type="button" class="button small">粘贴到终端</button>';
  const editor=draft.querySelector('textarea'),paste=draft.querySelector('button');
  const toggle=document.createElement('button');
  toggle.type='button';toggle.textContent='本地输入';
  toggle.onclick=()=>{draft.hidden=!draft.hidden;if(!draft.hidden)editor.focus();};
  draft.hidden=true;paste.disabled=true;
  const keys=$('workspace').querySelector('.terminal-keys');
  const copy=document.createElement('button');
  copy.type='button';copy.textContent='复制选中';copy.onmousedown=e=>e.preventDefault();copy.onclick=copySelection;
  keys.append(copy);
  const sync=document.createElement('button');
  sync.type='button';sync.textContent='同步画面';
  sync.title='请求终端重新绘制当前屏幕，不发送按键';
  keys.append(sync);
  let lastRedraw=0;
  function redraw(){
    if(!current()||!ready||activeWs?.readyState!==1||Date.now()-lastRedraw<1500)return;
    lastRedraw=Date.now();
    const socket=activeWs;
    const {cols,rows}=activeTerminal;
    // A same-size resize is ignored by ConPTY. Restore the actual size after
    // the first resize reaches ssh, so tmux repaints without any CLI input.
    socket.send(JSON.stringify({type:'resize',cols,rows:rows>6?rows-1:rows+1}));
    lastSize='';
    setTimeout(()=>{if(current()&&socket===activeWs)resize()},300);
  }
  sync.onclick=()=>{
    if(ended)return toast('终端已结束');
    if(!ready||activeWs?.readyState!==1)return toast('连接恢复后再同步');
    activeTerminal.scrollToBottom();redraw();activeTerminal.focus();
  };
  const visibility=new AbortController();
  disposeTerminalEvents=()=>{visibility.abort();clearTimeout(resizeTimer)};
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&current()&&rec.managed&&!activeTerminal.hasSelection()){
      if(rec.provider==='agy')warmScroll();else redraw();
    }
  },{signal:visibility.signal});
  keys.append(toggle);keys.before(draft);
  const flatten=document.createElement('button');
  flatten.type='button';flatten.className='button small';flatten.textContent='整理为单行';
  flatten.title='只修改本地草稿，将换行和 Tab 替换为空格，不会发送';
  flatten.onclick=()=>{
    editor.value=editor.value.replace(/[\r\n\t]+/g,' ');
    editor.focus();toast('已整理为单行，请检查后再粘贴');
  };
  keys.append(flatten);flatten.hidden=true;
  function pasteText(value,fromEditor){
    if(!value)return;
    flatten.hidden=true;
    const issue=!ready?'连接未就绪，文字已保留':pasteTerminal(activeTerminal,activeWs,rec,value);
    if(issue){
      flatten.hidden=!/[\r\n\t]/.test(value);
      if(!fromEditor)editor.value+=(editor.value?'\n':'')+value;
      draft.hidden=false;editor.focus();toast(issue);return;
    }
    if(fromEditor)editor.value='';
    activeTerminal.focus();
  }
  surface.addEventListener('paste',event=>{
    if(!event.clipboardData)return;
    event.preventDefault();event.stopImmediatePropagation();
    pasteText(event.clipboardData.getData('text/plain'),false);
  },true);
  paste.onclick=()=>pasteText(editor.value,true);
  function resize(){
    if(!current()||activeWs?.readyState!==1)return;
    const {cols,rows}=activeTerminal,size=cols+'x'+rows;
    if(size===lastSize)return;
    lastSize=size;activeWs.send(JSON.stringify({type:'resize',cols,rows}));
  }
  function link(label){
    if(!current())return;
    ready=/^(已连接|直连)/.test(label);paste.disabled=!ready;
    if(label.includes('tmux 托管'))setTimeout(warmScroll,1200);
    $('terminal-connection').textContent=label;
    if(label.includes('tmux 托管'))$('workspace').querySelector('.terminal-hint').textContent=rec.provider==='agy'
      ?'向上滚动打开本地快照，按 Esc 取消读取或返回实时终端。拖选后右键复制。'
      :'向上滚动查看输出，按 Esc 返回实时输入。拖选后右键复制，按住 Ctrl 拖动可交给远端。画面滞后时点「同步画面」。';
  }
  async function retry(){
    if(!current()||ended)return;
    try{
      const state=await api('/api/overview');
      if(!current())return;
      const r=state.sessions.find(s=>s.id===id);
      if(r?.managed&&r.status==='interrupted')await api('/api/sessions/'+id+'/attach',{});
      else if(r?.status!=='running'){link('终端已结束');return;}
      if(current())connect();
    }catch(e){schedule();}
  }
  function schedule(){
    if(!current()||ended)return;
    const seconds=Math.min(20,2**Math.min(5,attempts++));
    link('工作台连接中断 · '+seconds+' 秒后重试');
    setTimeout(retry,seconds*1000);
  }
  function connect(){
    const socket=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/terminal/'+id);
    ws=activeWs=socket;
    let last=Date.now(),first=true;
    const timer=setInterval(()=>{
      if(!current()||socket!==activeWs){clearInterval(timer);return;}
      if(Date.now()-last>15000){
        clearInterval(timer);socket.onclose=null;socket.onmessage=null;socket.onopen=null;
        socket.close();schedule();return;
      }
      if(socket.readyState===1)socket.send(JSON.stringify({type:'ping'}));
    },4000);
    socket.onopen=()=>{
      if(!current())return;
      lastSize='';resize();
    };
    socket.onmessage=e=>{
      if(!current()||socket!==activeWs)return;
      last=Date.now();const m=JSON.parse(e.data);
      if(m.type==='link'){attempts=0;link(m.label);}
      if(m.type==='output'){
        if(first){
          activeTerminal.reset();first=false;
          activeTerminal.write(m.data,()=>{
            if(current()&&activeWs===socket)activeTerminal.scrollToBottom();
            if(current()&&activeWs===socket&&rec.managed&&m.data.length>=1000000&&!document.hidden)redraw();
          });
        }else activeTerminal.write(m.data);
      }
      if(m.type==='exit'){
        ended=true;link(({73:'原 AGY 正在运行，未接管',75:'未找到原托管终端',255:'SSH 连接失败'})[m.code]||'终端已结束 · '+m.code);
        void refresh({renderPage:false});
      }
    };
    socket.onclose=()=>{clearInterval(timer);schedule()};
  }
  connect();
  terminal.onData(d=>sendInput(activeWs,d));
  resizeObserver=new ResizeObserver(()=>{if(!current())return;clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(current()){fit.fit();resize();}},140);});resizeObserver.observe($('terminal'));
  document.querySelectorAll('[data-terminal-key]').forEach(button=>{
    button.onpointerdown=e=>e.preventDefault();
    button.onclick=()=>{
      if(cancelScroll()&&button.dataset.terminalKey==='escape'){activeTerminal.focus();return;}
      if(button.dataset.terminalKey==='keyboard'){activeTerminal.focus();return;}
      const keys={escape:'\x1b',tab:'\t',up:'\x1b[A',down:'\x1b[B',enter:'\r'};
      if(activeWs.readyState===1)activeWs.send(JSON.stringify({type:'input',data:keys[button.dataset.terminalKey]}));
      else toast('终端尚未连接，请重新打开会话');
    };
  });
  $('interrupt-terminal').onclick=()=>{if(activeWs.readyState===1)activeWs.send(JSON.stringify({type:'input',data:'\x03'}));};
  $('stop-terminal').onclick=async()=>{if(!confirm('结束此终端及其当前进程？远程后台任务的存活由远端程序决定。'))return;try{await api(`/api/sessions/${id}/stop`,{});toast('已请求结束终端');}catch(e){toast(e.message);}};
}
let historyTail;
function jumpToLatestHistory(){
  const content=$('history-content');
  historyTail?.jump();
}
const latestHistory=document.createElement('button');
latestHistory.type='button';latestHistory.className='button small';
latestHistory.textContent='↓ 回到最新';
latestHistory.onclick=jumpToLatestHistory;
$('resume-history').before(latestHistory);
async function openHistory(key){const e=data.history.find(s=>s.key===key);if(!e)return;historyTail?.dispose();currentHistory=e;$('resume-history').textContent=e.provider==='codex'?'在聊天中继续':'在原生终端恢复';const request=++historyRequest;$('history-title').textContent=e.title||'会话记录';$('history-meta').textContent=`${provider(e.provider).name} / ${host(e.hostId).name} / ${e.cwd||'未记录目录'}`+(e.externalTerminal?' · 终端已打开，请先在原终端结束会话，避免两端同时输入。':'');$('history-content').innerHTML='<div class="loading">正在读取原生会话记录…</div>';$('history-dialog').showModal();try{const r=await api('/api/history?key='+encodeURIComponent(key));if(request!==historyRequest)return;const messages=r.messages||r.events||[];
    const content=$('history-content'),dialog=$('history-dialog');
    if(!dialog.open)return;
    const body=document.createElement('div');
    content.replaceChildren(body);
    const article=m=>`<article class="message ${m.role==='user'?'user':''}"><div class="message-role">${esc(m.role||m.type||'event')}</div><div class="message-body">${esc(m.text||m.content&&JSON.stringify(m.content)||m.summary||'（工具事件）')}</div></article>`;
    let offset=Math.max(0,messages.length-30);
    body.innerHTML=messages.slice(offset).map(article).join('')||'<div class="empty">此会话暂无可显示的文本</div>';
    const earlier=document.createElement('button');
    earlier.type='button';earlier.className='button small';earlier.textContent='↑ 查看更早记录';
    if(offset)body.prepend(earlier);
    if(r.limited)body.insertAdjacentHTML('afterbegin','<p class="terminal-hint">当前展示最近的部分消息。</p>');
    historyTail=followLatest(content,body);
    earlier.onclick=()=>{
      historyTail.pause();
      const anchor=earlier.nextElementSibling,top=anchor.getBoundingClientRect().top;
      const next=Math.max(0,offset-30);
      earlier.insertAdjacentHTML('afterend',messages.slice(next,offset).map(article).join(''));
      offset=next;if(!offset)earlier.remove();
      content.scrollTop+=anchor.getBoundingClientRect().top-top;
    };
    dialog.addEventListener('close',()=>{if(request===historyRequest)historyTail.dispose()},{once:true});
    jumpToLatestHistory();
  }catch(err){if(request!==historyRequest)return;$('history-content').innerHTML=`<div class="empty">${esc(err.message)}</div>`;}}
$('new-session').onclick=()=>openNew();$('add-host-mini').onclick=openHost;$('add-host-top').onclick=openHost;
$('refresh').onclick=async()=>{
  if(!data)return;
  const ids=hostFilter==='all'?data.hosts.map(h=>h.id):[hostFilter];
  toast('正在刷新会话和设备状态…');
  void historySync.request(hostFilter);
  await Promise.allSettled(ids.map(id=>api('/api/hosts/'+encodeURIComponent(id)+'/check',{})));
  await refresh();
};
$('session-host').onchange=()=>{$('session-cwd').value=host($('session-host').value).defaultCwd;renderAgentPicker();workspaceShortcuts();};
for(const button of $('continue-options').querySelectorAll('button')){
  button.onclick=()=>{
    if(!$('new-form').reportValidity())return;
    $('new-form').dispatchEvent(new SubmitEvent('submit',{cancelable:true,submitter:button}));
  };
}
const writerHint='这条会话已在其他 Codex 窗口打开。请选择接管原会话或复制上下文。';
$('new-form').onsubmit=async e=>{e.preventDefault();
const action=e.submitter?.name==='strategy'?e.submitter.value:'';
const buttons=$('continue-options').querySelectorAll('button');
if($('launch-button').disabled)return;
buttons.forEach(b=>b.disabled=true);
$('session-error').textContent='';
$('launch-button').disabled=true;$('launch-button').textContent='正在启动…';try{const r=await api(selectedProvider==='codex'?'/api/chats':'/api/sessions',{action,hostId:$('session-host').value,provider:selectedProvider,cwd:$('session-cwd').value,title:$('session-title').value,nativeId:selectedProvider==='dsh'?'':$('session-native-id').value.trim()});$('new-dialog').close();await refresh({renderPage:false});await openSession(r.id);}catch(err){$('session-error').textContent=/active writer/i.test(err.message)?writerHint:err.message;}finally{buttons.forEach(b=>b.disabled=false);$('launch-button').textContent='启动会话';renderAgentPicker();}};
$('host-form').onsubmit=async e=>{e.preventDefault();try{const r=await api('/api/hosts',{id:editingHostId,name:$('host-name').value,alias:$('host-alias').value,hostname:$('host-address').value,user:$('host-user').value,port:$('host-port').value,defaultCwd:$('host-cwd').value,identityFile:$('host-key').value,jump:$('host-jump').value,category:$('host-category').value,group:$('host-group').value,knownHostsFile:$('host-knownhosts').value,codexChatPath:$('host-chat-path').value,codexEnvFile:$('host-chat-env').value,codexProxyStartup:$('host-chat-proxy').checked,workspacePaths:$('host-workspaces').value,binPaths:$('host-binpaths').value});$('host-dialog').close();$('host-form').reset();await refresh({renderPage:false});navigate('hosts');toast('主机已保存，正在检测连接…');await refresh();}catch(err){$('host-error').textContent=err.message;}};
$('resume-history').onclick=()=>{if(!currentHistory)return;const e=currentHistory;$('history-dialog').close();
  const existing=data.sessions.find(r=>e.sessionId&&r.nativeId===e.sessionId&&r.hostId===e.hostId&&r.provider===e.provider&&(r.status==='running'||r.managed&&r.status==='interrupted'));
  if(existing)return openSession(existing.id);
  openNew(e.provider,e.hostId,e);};
document.addEventListener('click',async e=>{const b=e.target.closest('button,[data-history],[data-session]');if(!b)return;try{
  if(b.dataset.workspace)$('session-cwd').value=b.dataset.workspace; if(b.dataset.close)$(b.dataset.close).close();if(b.dataset.view)navigate(b.dataset.view);if(b.dataset.go)navigate(b.dataset.go);if(b.hasAttribute('data-new'))openNew();if(b.hasAttribute('data-add-host'))openHost();
  if(b.dataset.hostFilter)showDevice(b.dataset.hostFilter);
  if(b.id==='clear-session-filter'){query='';providerFilter='all';sessionTab='all';render();}if(b.dataset.startProvider)openNew(b.dataset.startProvider);if(b.dataset.pick){selectedProvider=b.dataset.pick;renderAgentPicker();}
  if(b.dataset.tab){sessionTab=b.dataset.tab;render();}if(b.dataset.session)await openSession(b.dataset.session);if(b.dataset.history)await openHistory(b.dataset.history);
  if(b.dataset.editHost)openHost(b.dataset.editHost); if(b.dataset.hostNew)openNew('codex',b.dataset.hostNew);
  if(b.dataset.check){b.disabled=true;b.textContent='检测中…';await api(`/api/hosts/${b.dataset.check}/check`,{});await refresh();}
  if(b.dataset.scan)await historySync.request(b.dataset.scan);
  if(b.dataset.shell){const h=host(b.dataset.shell);const r=await api('/api/sessions',{hostId:h.id,provider:'shell',cwd:h.defaultCwd,title:`${h.name} · 终端`});await refresh({renderPage:false});await openSession(r.id);}
}catch(err){toast(err.message);}});
document.addEventListener('input',e=>{if(e.target.id==='session-search'){query=e.target.value;updateSessionList();}});
document.addEventListener('change',e=>{
  if(e.target.id==='provider-filter'){providerFilter=e.target.value;updateSessionList();}
  if(e.target.id==='session-device')showDevice(e.target.value);
});
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.matches('[data-history],[data-session]'))e.target.click();if(e.key==='n'&&!e.ctrlKey&&!e.metaKey&&!['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName)&&!document.querySelector('dialog[open]')&&view!=='terminal'){e.preventDefault();openNew();}});
await refresh();
const savedChat=location.hash.match(/^#(?:chat|terminal)\/([a-f0-9-]+)$/);
if(savedChat&&data)await openSession(savedChat[1]);
else if(data)void historySync.tick(view,hostFilter);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refreshVisible();});
setInterval(refreshVisible,10000);
