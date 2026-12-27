import test from 'node:test';
import assert from 'node:assert/strict';
import {createHistorySync} from '../public/history-sync.js';
import {hostSessions,searchSessions} from '../public/chat-sessions.js';
import {filteredSessions} from '../public/chat-experience.js';

test('recent CLI records sort ahead of the first 80 GUI entries, including unnamed records',()=>{
  const sessions=Array.from({length:100},(_,i)=>({hostId:'a',id:'managed'+i,mode:'chat',provider:'codex',updatedAt:'2026-12-09T00:00:00Z'}));
  const history=[{key:'entry',hostId:'a',provider:'codex',sessionId:'new-native',updatedAt:Date.parse('2026-12-12T00:00:00Z')}];
  const entries=hostSessions({history,sessions},'a');
  assert.equal(entries[0].listKey,'history:entry');
  assert.equal(searchSessions(entries,'new-native').length,1);
});

test('newer native timestamps and terminal flags survive merging without mixing same IDs across devices',()=>{
  const recent=Date.parse('2026-12-12T00:00:00Z');
  const a={hostId:'a',provider:'codex',sessionId:'same',key:'native',title:'In DSW',updatedAt:recent,externalTerminal:true};
  const b={...a,hostId:'b',key:'other',updatedAt:recent-1,externalTerminal:false};
  const chat={hostId:'a',id:'managed',mode:'chat',provider:'codex',nativeId:'same',title:'Research',updatedAt:'2026-12-09T00:00:00Z'};
  const entries=hostSessions({history:[a,b],sessions:[chat]});
  assert.equal(entries.length,2);
  assert.equal(entries[0].id,'managed');assert.equal(entries[0].updatedAt,recent);
  assert.equal(entries[0].historyKey,'native');assert.equal(entries[1].hostId,'b');
  assert.deepEqual(filteredSessions(entries,{tab:'active',query:'DSW'}),[entries[0]]);
  assert.equal(searchSessions(entries,'Research').length,1);
  assert.equal(chat.updatedAt,'2026-12-09T00:00:00Z');
});

function setup(){
  const hosts=[{id:'a'},{id:'b'}],calls=[],queued=[];
  const state={time:Date.parse('2026-12-12T00:00:00Z'),visible:true,refreshes:0,result:{scanning:false}};
  const sync=createHistorySync({getHosts:()=>hosts,visible:()=>state.visible,now:()=>state.time,
    changed:()=>{},schedule:cb=>queued.push(cb),refresh:()=>state.refreshes++,
    api:async(path,body)=>{calls.push([path,body]);if(state.fail)throw new Error('private stderr');return state.result;}});
  return {hosts,calls,state,sync,queued};
}

test('automatic scans only cover a visible stale list, one host per tick with a per-host cooldown',async()=>{
  const {state,hosts,calls,sync}=setup();
  state.visible=false;await sync.tick('chat','a');state.visible=true;
  await sync.tick('terminal','a');await sync.tick('guide','all');
  hosts[0].historyUpdatedAt=new Date(state.time).toISOString();
  await sync.tick('chat','a');assert.equal(calls.length,0);
  await sync.tick('sessions','all');assert.deepEqual(calls,[['/api/hosts/b/scan',{auto:true}]]);
  state.time+=10000;await sync.tick('sessions','all');assert.equal(calls.length,1);
  state.time+=20000;await sync.tick('chat','a');assert.deepEqual(calls[1],['/api/hosts/a/scan',{auto:true}]);
  await sync.request('a');assert.deepEqual(calls[2],['/api/hosts/a/scan',{}]);
});

test('manual scans coalesce through 202 and do not refresh a hidden page',async()=>{
  const {state,hosts,calls,queued,sync}=setup();state.result={scanning:true};
  await Promise.all([sync.request('a'),sync.request('a')]);await sync.request('a');
  assert.equal(calls.length,1);assert.equal(sync.status('a').loading,true);
  assert.equal(queued.length,1);state.visible=false;queued.shift()();assert.equal(state.refreshes,0);
  hosts[0].scanning=false;state.visible=true;await sync.request('a');queued.shift()();
  assert.equal(state.refreshes,1);
});

test('failed scan keeps last sync time without disclosing errors, and can be retried immediately',async()=>{
  const {hosts,state,sync,calls}=setup();
  hosts[0].historyUpdatedAt=new Date(state.time).toISOString();
  state.fail=true;await sync.request('a');
  assert.equal(sync.status('a').failed,true);assert.match(sync.status('a').text,/上次同步/);
  assert.doesNotMatch(sync.status('a').text,/private/);
  state.fail=false;await sync.request('a');assert.equal(calls.length,2);assert.equal(sync.status('a').failed,false);
  hosts[0].historyError=['sensitive'];hosts[0].historyStale=true;
  assert.equal(sync.status('a').action,'重试');assert.doesNotMatch(sync.status('a').text,/sensitive/);
});
