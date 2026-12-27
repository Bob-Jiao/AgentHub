const number=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
const short=v=>typeof v==='string'?v.slice(0,100):null;
export function normalizeLimits(result){
  const buckets=result?.rateLimitsByLimitId&&typeof result.rateLimitsByLimitId==='object'?Object.entries(result.rateLimitsByLimitId):[];
  if(!buckets.length&&result?.rateLimits)buckets.push([result.rateLimits.limitId||'codex',result.rateLimits]);
  return buckets.slice(0,20).filter(([,b])=>b&&typeof b==='object').map(([id,b])=>({
    id:short(id),name:short(b.limitName)||short(id),model:short(b.normalModelSlug),plan:short(b.planType),
    windows:['primary','secondary'].flatMap(key=>{
      const w=b[key];if(!w)return [];
      const used=number(w.usedPercent);
      return [{key,remainingPercent:used===null?null:Math.max(0,100-Math.min(100,used)),minutes:number(w.windowDurationMins),resetsAt:number(w.resetsAt)}];
    }),
    credits:b.credits?{unlimited:b.credits.unlimited===true,balance:typeof b.credits.balance==='string'&&/^\d+(\.\d+)?$/.test(b.credits.balance)?b.credits.balance:null}:null,
    individualLimit:b.individualLimit?{unlimited:b.individualLimit.limit==='unlimited',remainingPercent:number(b.individualLimit.remainingPercent)===null?null:Math.min(100,b.individualLimit.remainingPercent),resetsAt:number(b.individualLimit.resetsAt)}:null,
    restricted:b.spendControlReached===true||!!b.rateLimitReachedType
  }));
}
export function normalizeTokens(value){
  if(!value||typeof value!=='object')return null;
  const breakdown=v=>Object.fromEntries(['inputTokens','cachedInputTokens','outputTokens','reasoningOutputTokens','totalTokens'].map(k=>[k,number(v?.[k])]));
  return {last:breakdown(value.last),total:breakdown(value.total),modelContextWindow:number(value.modelContextWindow),updatedAt:new Date().toISOString()};
}
