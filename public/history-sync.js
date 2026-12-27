const scanInterval=30000;

// A visible all-hosts list refreshes one stale catalogue per tick. An explicit
// refresh can still request any host immediately, including a failed host.
export function createHistorySync({api,getHosts,visible,changed,refresh,now=Date.now,schedule=setTimeout}){
  const attempts=new Map(),pending=new Set(),failed=new Map();
  let refreshQueued=false;
  function queueOverview(){
    if(refreshQueued)return;
    refreshQueued=true;
    schedule(()=>{refreshQueued=false;if(visible())void refresh();},1500);
  }
  function hosts(id){return getHosts().filter(h=>id==='all'||h.id===id);}
  const lastSuccess=h=>Date.parse(h.historyUpdatedAt)||0;
  const scanning=h=>h.scanning||pending.has(h.id);
  const error=h=>h.historyStale||h.historyError?.length||failed.has(h.id)&&lastSuccess(h)<=failed.get(h.id);
  function status(id){
    const selected=hosts(id);
    const loading=selected.filter(scanning).length,errors=selected.filter(error).length;
    const latest=Math.max(0,...selected.map(lastSuccess));
    const stamp=latest?new Date(latest).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'}):'';
    const last=stamp?(id==='all'?'最近同步 ':'上次同步 ')+stamp:'尚未同步';
    let text=last;
    if(loading)text='扫描中 · '+last;
    else if(errors)text=(id==='all'?errors+' 台未完整同步':'未完整同步')+(stamp?' · '+last:'');
    return {text,loading:!!loading,failed:!!errors,action:errors?'重试':'刷新历史'};
  }
  async function request(id,auto=false){
    const selected=hosts(id).filter(h=>!scanning(h));
    if(!selected.length)return;
    for(const h of selected){attempts.set(h.id,now());pending.add(h.id);}
    changed();
    await Promise.all(selected.map(async h=>{
      try{
        const result=await api('/api/hosts/'+encodeURIComponent(h.id)+'/scan',auto?{auto:true}:{});
        failed.delete(h.id);
        const current=hosts(h.id)[0];
        if(current&&result?.scanning)current.scanning=true;
      }catch{failed.set(h.id,lastSuccess(h));}
      finally{pending.delete(h.id);}
    }));
    if(visible()){changed();queueOverview();}
  }
  function tick(view,id){
    if(!visible()||!['chat','sessions','overview'].includes(view))return;
    const age=h=>Math.max(attempts.get(h.id)||0,lastSuccess(h));
    const target=hosts(id).filter(h=>!scanning(h)&&now()-age(h)>=scanInterval).sort((a,b)=>age(a)-age(b))[0];
    if(target)return request(target.id,true);
  }
  return {status,request,tick};
}

export function renderHistoryStatus(container,status){
  if(!container)return;
  const text=container.querySelector('[role=status]'),button=container.querySelector('button');
  if(text.textContent!==status.text)text.textContent=status.text;
  container.classList.toggle('is-stale',status.failed&&!status.loading);
  button.disabled=status.loading;
  button.textContent=status.loading?'扫描中…':status.action;
}
