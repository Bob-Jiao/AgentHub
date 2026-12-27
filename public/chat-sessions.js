// Remote JSONL files use epoch milliseconds, while workbench dates are ISO strings.
export function sessionTime(s){
  const value=s.updatedAt||s.createdAt;
  return typeof value==='number'||/^\d{13}$/.test(value)?Number(value)||0:Date.parse(value)||0;
}
export const newestFirst=(a,b)=>sessionTime(b)-sessionTime(a);
function priority(s){
  if(s.status==='running')return 4;
  if(s.managed&&s.status==='interrupted')return 3;
  if(s.mode==='chat')return 3;
  return s.source==='history'?2:1;
}
export function hostSessions(data,hostId='all'){
  const entries=new Map();
  function add(s,source,listKey){
    if(hostId!=='all'&&s.hostId!==hostId)return;
    const key=JSON.stringify([s.hostId,s.provider,s.nativeId||s.sessionId||s.id]);
    const current={...s,source,listKey},old=entries.get(key);
    if(!old){entries.set(key,current);return;}
    // Keep the correct action target even when the terminal has written newer history.
    const preferCurrent=priority(current)>priority(old)||(priority(current)===priority(old)&&sessionTime(current)>sessionTime(old));
    const winner=preferCurrent?current:old,other=preferCurrent?old:current;
    const recent=sessionTime(other)>sessionTime(winner)?other:winner;
    entries.set(key,{...winner,updatedAt:recent.updatedAt||recent.createdAt,title:winner.title||other.title,
      historyKey:old.historyKey||(old.source==='history'?old.key:undefined),externalTerminal:!!(old.externalTerminal||s.externalTerminal),
      nativeTitle:old.nativeTitle||(old.source==='history'?old.title:source==='history'?s.title:''),cwd:winner.cwd||other.cwd});
  }
  for(const s of data.history||[])add(s,'history','history:'+s.key);
  for(const s of data.sessions||[])add(s,'managed','managed:'+s.id);
  return [...entries.values()].sort(newestFirst);
}
export function searchSessions(entries,query){
  const needle=query.trim().toLocaleLowerCase();
  return entries.filter(s=>!needle||[s.title,s.nativeTitle,s.cwd,s.nativeId,s.sessionId,s.id,s.provider].join(' ').toLocaleLowerCase().includes(needle));
}
