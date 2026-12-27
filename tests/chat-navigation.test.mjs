import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeLimits,normalizeTokens} from '../lib/usage.mjs';
import {hostSessions,searchSessions} from '../public/chat-sessions.js';
import {windowLabel,usageSummary,usageHTML,tokenSummary} from '../public/chat-usage.js';

test('quota windows use actual duration, preserve unknown values and omit identity data',()=>{
  const buckets=normalizeLimits({accountId:'private-account',rateLimits:{limitId:'codex',primary:{usedPercent:16,windowDurationMins:10080,resetsAt:100},secondary:{usedPercent:null},credits:{unlimited:false,balance:'53.50'}}});
  assert.equal(buckets[0].windows[0].remainingPercent,84);assert.equal(buckets[0].windows[1].remainingPercent,null);
  assert.equal(windowLabel(10080),'7 天');assert.equal(windowLabel(300),'5 小时');assert.ok(!JSON.stringify(buckets).includes('private-account'));
  assert.match(usageSummary({buckets}),/7 天 剩余 84%/);assert.match(usageSummary({buckets}),/未知/);
  assert.equal(normalizeLimits({rateLimits:{primary:{usedPercent:140}}})[0].windows[0].remainingPercent,0);
  assert.equal(normalizeLimits({rateLimits:{primary:{usedPercent:-1}}})[0].windows[0].remainingPercent,null);
  assert.ok(!usageHTML({buckets:[{...buckets[0],name:'<script>bad</script>'}]}).includes('<script>'));
});
test('context capacity and per-request tokens are distinct from cumulative usage',()=>{
  const value=normalizeTokens({last:{totalTokens:250},total:{totalTokens:9000},modelContextWindow:1000});
  assert.match(tokenSummary(value),/最近请求 250/);assert.match(tokenSummary(value),/累计 9,000/);assert.match(tokenSummary(value),/上限 1,000/);
  assert.match(tokenSummary(null),/下一次/);
});
test('host switcher deduplicates native histories and preserves provider and host boundaries',()=>{
  const history=[{key:'a',hostId:'gpu',provider:'codex',sessionId:'same',title:'old',cwd:'/data'},{key:'b',hostId:'gpu',provider:'claude',sessionId:'same',title:'Claude'},{key:'c',hostId:'other',provider:'codex',sessionId:'else',title:'Private'}];
  const sessions=[{id:'chat',hostId:'gpu',provider:'codex',nativeId:'same',mode:'chat',status:'working',title:'DEMO',updatedAt:'2026-12-09T01:00:00Z'},{id:'terminal',hostId:'gpu',provider:'codex',nativeId:'same',status:'stopped'}];
  const list=hostSessions({history,sessions},'gpu');assert.equal(list.length,2);assert.equal(list[0].id,'chat');assert.equal(list[0].status,'working');assert.equal(searchSessions(list,'demo')[0].id,'chat');assert.equal(searchSessions(list,'private').length,0);
});
