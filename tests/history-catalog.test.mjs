import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {HistoryCatalog} from '../lib/history-catalog.mjs';

const host={id:'gpu1',kind:'ssh',user:'alice',hostname:'gpu1'};
const row={sessionId:'thread',provider:'codex',updatedAt:10,externalTerminal:true,path:'/home/alice/.codex/sessions/rollout.jsonl',cwd:'/data'};
const flushed=()=>new Promise(resolve=>setImmediate(resolve));

test('when SSH fails, a restart keeps the most recent catalog but never stale terminal activity or other host data',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'agenthub-catalog-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const first=new HistoryCatalog({directory,read:async()=>({entries:[row]})});
  first.scan(host);await flushed();
  const success=first.status(host);
  assert.equal(success.historyCount,1);
  const second=new HistoryCatalog({directory,read:async()=>{throw new Error('ssh: timed out PRIVATE');}});
  assert.equal(second.status(host).historyStale,true);
  assert.equal(second.slot(host).entries[0].externalTerminal,undefined);
  second.scan(host);await flushed();
  assert.equal(second.status(host).historyUpdatedAt,success.historyUpdatedAt);
  assert.equal(second.status(host).historyCount,1);
  assert.doesNotMatch(JSON.stringify(second.status(host)),/PRIVATE/);
  const changed={...host,user:'bob'};
  assert.equal(second.status(changed).historyCount,0);
});

test('concurrent scans share work, automatic retries are bounded, manual refresh can discover new sessions immediately',async()=>{
  let calls=0,now=100000;
  const catalog=new HistoryCatalog({now:()=>now,read:async()=>({entries:[{...row,sessionId:String(++calls)}]})});
  catalog.scan(host);catalog.scan(host);catalog.scan(host,{auto:true});await flushed();
  assert.equal(calls,1);assert.equal(catalog.scan(host,{auto:true}),false);
  catalog.scan(host);await flushed();
  assert.equal(catalog.slot(host).entries[0].sessionId,'2');
  now+=30000;
  assert.equal(catalog.scan(host,{auto:true}),true);await flushed();
  assert.equal(calls,3);
});

test('a late result from an old host configuration cannot replace a new catalog',async()=>{
  const replacement={...host,hostname:'gpu2'};
  let deliver;
  const catalog=new HistoryCatalog({read:h=>h===host?new Promise(resolve=>{deliver=resolve;}):Promise.resolve({entries:[{...row,sessionId:'new'}]})});
  catalog.scan(host);catalog.scan(replacement);await flushed();
  deliver({entries:[row]});await flushed();
  assert.equal(catalog.slot(replacement).entries[0].sessionId,'new');
});

test('a partial scan retains missing sessions, merges by native ID and preserves the successful timestamp',async()=>{
  let now=1000;
  const catalog=new HistoryCatalog({now:()=>now,read:async()=>now===1000?{entries:[row]}:{entries:[{...row,sessionId:'other'}],errors:['bad provider']}});
  catalog.scan(host);await flushed();now=2000;catalog.scan(host);await flushed();
  const status=catalog.status(host);
  assert.equal(status.historyCount,2);
  assert.equal(status.historyUpdatedAt,new Date(1000).toISOString());
  assert.equal(status.historyStale,true);
  assert.equal(catalog.slot(host).entries.find(e=>e.sessionId===row.sessionId).externalTerminal,undefined);
});
