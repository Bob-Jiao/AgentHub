const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const count=n=>typeof n==='number'&&Number.isFinite(n)?n.toLocaleString('zh-CN'):'—';
export function windowLabel(minutes){
  if(!minutes)return '额度窗口';
  if(minutes%1440===0)return `${minutes/1440} 天`;
  if(minutes%60===0)return `${minutes/60} 小时`;
  return `${minutes} 分钟`;
}
function resetTime(seconds){if(seconds==null)return '重置时间未提供';const d=new Date(seconds*1000);return Number.isNaN(+d)?'重置时间未提供':d.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})+' 重置';}
export function usageSummary(usage){
  if(!usage)return '正在读取额度…';
  if(usage.error)return usage.buckets?.length?'额度更新失败 · 上次快照':'额度暂不可用';
  const b=usage.buckets?.find(b=>b.id==='codex')||usage.buckets?.[0];
  const windows=b?.windows?.map(w=>`${windowLabel(w.minutes)} 剩余 ${w.remainingPercent==null?'未知':w.remainingPercent+'%'}`);
  return windows?.length?windows.join(' · '):b?.credits?.unlimited?'Credits 无上限':'查看账号额度';
}
export function usageHTML(usage){
  if(!usage)return '<p>正在读取这台主机登录账号的实际额度…</p>';
  const windows=(usage.buckets||[]).map(b=>`<section class="quota-bucket"><strong>${esc(b.name)}${b.plan?' · '+esc(b.plan):''}</strong>${b.windows.map(w=>`<div class="quota-window"><div><span>${windowLabel(w.minutes)}</span><b>${w.remainingPercent==null?'额度未知':'剩余 '+w.remainingPercent+'%'}</b></div>${w.remainingPercent==null?'':`<progress max="100" value="${w.remainingPercent}" aria-label="${windowLabel(w.minutes)}剩余额度"></progress>`}<small>${esc(resetTime(w.resetsAt))}</small></div>`).join('')}${b.credits?.unlimited?'<p>Credits：无上限</p>':b.credits?.balance!=null?`<p>Credits 余额：${esc(Number(b.credits.balance).toLocaleString('zh-CN',{maximumFractionDigits:2}))}</p>`:''}${b.individualLimit?`<p>个人支出上限：${b.individualLimit.unlimited?'无上限':b.individualLimit.remainingPercent==null?'未提供':'剩余 '+b.individualLimit.remainingPercent+'%'} · ${esc(resetTime(b.individualLimit.resetsAt))}</p>`:''}${b.restricted?'<p>服务端报告当前额度或支出限制已触发。</p>':''}</section>`).join('');
  return `${usage.error?`<p class="quota-warning">${esc(usage.error)}</p>`:''}${windows}<small>${usage.scope==='thread'?'当前对话账号':'主机默认账号'}的额度，多设备使用同一账号时共享。${usage.updatedAt?' 更新于 '+esc(new Date(usage.updatedAt).toLocaleTimeString('zh-CN')):''}</small>`;
}
export function tokenSummary(usage){
  if(!usage)return 'Token 用量将在收到下一次模型统计后显示';
  const last=usage.last||{},total=usage.total||{};
  return `最近请求 ${count(last.totalTokens)} tokens · 本对话累计 ${count(total.totalTokens)}${usage.modelContextWindow!=null?' · 上下文上限 '+count(usage.modelContextWindow):''}`;
}
