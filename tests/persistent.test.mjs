import {test} from 'node:test';
import assert from 'node:assert/strict';
import {terminalSpec,retryDelay,createLinkProbe} from '../lib/persistent.mjs';
test('link marker survives split reads and a large initial screen',()=>{
  for(const mode of ['tmux','direct']){
    const marker='[AgentHub:'+mode+']';
    for(let i=0;i<marker.length;i++){
      const probe=createLinkProbe();
      assert.equal(probe('banner'+marker.slice(0,i)),undefined);
      assert.equal(probe(marker.slice(i)+'x'.repeat(65536)),mode);
    }
  }
});
import {hostSessions} from '../public/chat-sessions.js';
const h={kind:'ssh',user:'root',hostname:'test',port:22};
const r={id:'00000000-0000-4000-8000-000000000000',provider:'agy',cwd:"/data/a b'c",nativeId:'demo-123'};
test('only initial launch starts an agent, checks AGY lock and reports fallback',()=>{
  const script=terminalSpec(h,r,'create').args.at(-1);
  assert.ok(script.indexOf('flock -n')>=0&&script.indexOf('flock -n')<script.indexOf('new-session'));
  assert.match(script,/AgentHub:direct/);
  assert.match(script,/--conversation/);
});
test('AGY scroll and drag cannot enter tmux copy-mode on launch or reconnect',()=>{
  for(const mode of ['create','attach']){
    const script=terminalSpec(h,r,mode).args.at(-1);
    for(const key of ['WheelUpPane','MouseDrag1Pane']){
      assert.ok(script.includes('bind-key -T root '+key+' if-shell -F'));
    }
    assert.doesNotMatch(script,/copy-mode -(?:e|M)/);
    assert.match(script,/copy-mode Escape send-keys -X cancel/);
    assert.doesNotMatch(terminalSpec(h,{...r,provider:'claude'},mode).args.at(-1),/WheelUpPane|MouseDrag1Pane/);
  }
});
test('attach never recreates a process and stop targets just one private server',()=>{
  for(const mode of ['attach','stop']){
    const args=terminalSpec(h,r,mode).args;
    assert.ok(args.includes('StrictHostKeyChecking=yes'));
    assert.ok(args.at(-1).includes('ah-'+r.id));
    assert.doesNotMatch(args.at(-1),/new-session|--conversation|kill-server/);
    assert.match(args.at(-1),mode==='stop'?/kill-session -t =hub/:/attach-session -d -t =hub/);
  }
  assert.throws(()=>terminalSpec(h,{...r,id:';exit'}));
  assert.throws(()=>terminalSpec(h,{...r,nativeId:'$(id)'}));
});
test('retry delay is bounded and restart keeps the terminal over a newer history row',()=>{
  assert.deepEqual([0,1,2,20].map(retryDelay),[2000,4000,8000,30000]);
  const row=hostSessions({sessions:[{...r,managed:true,status:'interrupted'}],history:[{provider:r.provider,sessionId:r.nativeId,key:'h',updatedAt:1234567890123}]});
  assert.equal(row.length,1);
  assert.equal(row[0].id,r.id);
});
