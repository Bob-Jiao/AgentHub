import test from 'node:test';
import assert from 'node:assert/strict';
import {createReconnectScheduler} from '../public/chat-recovery.js';

function clock(){
  let sequence=0;const timers=new Map(),delays=[];
  return {timers,delays,setTimer(fn,delay){const id=++sequence;timers.set(id,{fn,delay});delays.push(delay);return id;},clearTimer(id){timers.delete(id);},fire(){const [id,entry]=timers.entries().next().value||[];assert.ok(entry,'a retry should be scheduled');timers.delete(id);return entry.fn();}};
}
function setup(options={}){
  const c=clock(),state={status:'disconnected',pending:false,checks:0,reconnects:0};
  const scheduler=createReconnectScheduler({getStatus:()=>state.status,isPending:()=>state.pending,check:async()=>{state.checks++;return {canReconnect:false};},reconnect:async()=>{state.reconnects++;},...options,setTimer:c.setTimer,clearTimer:c.clearTimer});
  return {c,state,scheduler};
}

test('each disconnect episode checks after 2s/5s/15s and exhausts after three failures',async()=>{
  const {c,state,scheduler}=setup();scheduler.sync();
  for(let i=0;i<3;i++)await c.fire();
  assert.deepEqual(c.delays,[2000,5000,15000]);assert.equal(state.checks,3);assert.equal(state.reconnects,0);
  assert.equal(scheduler.snapshot().phase,'exhausted');scheduler.sync();assert.equal(c.timers.size,0);
  state.status='ready';scheduler.sync();state.status='disconnected';scheduler.sync();
  assert.equal(c.delays.at(-1),2000);assert.equal(scheduler.snapshot().attempts,0);
  scheduler.dispose();
});

test('only a successful diagnosis permits reconnect and failed reconnects remain bounded',async()=>{
  let attempts=0,reconnects=0;
  const {c,scheduler}=setup({check:async()=>({canReconnect:++attempts>1}),reconnect:async()=>{reconnects++;throw new Error('network lost');}});
  scheduler.sync();for(let i=0;i<3;i++)await c.fire();
  assert.equal(attempts,3);assert.equal(reconnects,2);assert.equal(c.timers.size,0);assert.equal(scheduler.snapshot().phase,'exhausted');
});

test('pending submission postpones recovery without using an attempt',async()=>{
  const {c,state,scheduler}=setup();state.pending=true;scheduler.sync();await c.fire();
  assert.equal(state.checks,0);assert.equal(scheduler.snapshot().attempts,0);assert.equal(scheduler.snapshot().phase,'waiting_submission');
  state.pending=false;await c.fire();assert.equal(state.checks,1);assert.equal(scheduler.snapshot().attempts,1);scheduler.dispose();
});

test('a submission started during diagnostics prevents a competing reconnect',async()=>{
  let finish,reconnects=0;
  const {c,state,scheduler}=setup({check:()=>new Promise(resolve=>{finish=resolve;}),reconnect:async()=>{reconnects++;}});
  scheduler.sync();const running=c.fire();state.pending=true;finish({canReconnect:true});await running;
  assert.equal(reconnects,0);assert.equal(scheduler.snapshot().attempts,0);assert.equal(scheduler.snapshot().phase,'waiting_submission');
  state.status='working';scheduler.sync();assert.equal(c.timers.size,0);
});

test('ready or working stops retries, and a later disconnect starts a fresh budget',async()=>{
  let state;
  const setupResult=setup({check:async()=>({canReconnect:true}),reconnect:async()=>{state.status='ready';state.reconnects++;}});
  ({state}=setupResult);const {c,scheduler}=setupResult;
  scheduler.sync();await c.fire();assert.equal(state.reconnects,1);assert.equal(scheduler.snapshot().phase,'idle');assert.equal(c.timers.size,0);
  state.status='disconnected';scheduler.sync();assert.equal(c.timers.size,1);
  state.status='working';scheduler.sync();assert.equal(c.timers.size,0);assert.equal(scheduler.snapshot().attempts,0);
});

test('model errors do not trigger recovery and cancel an outstanding disconnect retry',()=>{
  const {c,state,scheduler}=setup();state.status='error';scheduler.sync();assert.equal(c.timers.size,0);
  state.status='interrupted';scheduler.sync();assert.equal(c.timers.size,1);
  state.status='error';scheduler.sync();assert.equal(c.timers.size,0);
});

test('dispose cancels timers and ignores an in-flight diagnosis result',async()=>{
  let finish,reconnects=0;
  const {c,scheduler}=setup({check:()=>new Promise(resolve=>{finish=resolve;}),reconnect:async()=>{reconnects++;}});
  scheduler.sync();const running=c.fire();scheduler.dispose();finish({canReconnect:true});await running;
  assert.equal(reconnects,0);assert.equal(c.timers.size,0);scheduler.sync();assert.equal(c.timers.size,0);
});

test('a late diagnosis from a previous disconnect cannot affect the next episode',async()=>{
  let finish,reconnects=0;
  const {c,state,scheduler}=setup({check:()=>new Promise(resolve=>{finish=resolve;}),reconnect:async()=>{reconnects++;}});
  scheduler.sync();const oldRun=c.fire();state.status='ready';scheduler.sync();state.status='disconnected';scheduler.sync();
  finish({canReconnect:true});await oldRun;assert.equal(reconnects,0);assert.equal(c.timers.size,1);assert.equal(scheduler.snapshot().attempts,0);scheduler.dispose();
});
