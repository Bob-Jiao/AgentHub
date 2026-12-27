import test from 'node:test';
import assert from 'node:assert/strict';
import {createApi} from '../public/api.js';

const response=(status,value={})=>({status,ok:status>=200&&status<300,json:async()=>value});
const stalled=(calls)=>(url,options)=>{calls.push({url,...options});return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));};

test('a stalled GET aborts and releases the caller instead of waiting forever',async()=>{
  const calls=[],api=createApi({fetchImpl:stalled(calls),timeouts:{get:10}});
  await assert.rejects(api('/api/overview'),e=>e.code==='REQUEST_TIMEOUT'&&e.resultUnknown===false);
  assert.equal(calls.length,1);assert.equal(calls[0].signal.aborted,true);
});

test('a POST timeout reports an unknown result and never replays the submission',async()=>{
  const calls=[],api=createApi({fetchImpl:stalled(calls),timeouts:{post:10}});
  await assert.rejects(api('/api/chats/test/send',{prompt:'one message'}),e=>e.code==='REQUEST_TIMEOUT'&&e.resultUnknown===true&&/草稿.*勿重复提交/.test(e.message));
  assert.equal(calls.length,1);assert.equal(calls[0].method,'POST');assert.equal(calls[0].signal.aborted,true);
  assert.equal(calls[0].headers['X-AgentHub-Request'],'1');assert.deepEqual(JSON.parse(calls[0].body),{prompt:'one message'});
});

test('GET renews the home cookie after 401 and retries the read only once',async()=>{
  const calls=[],responses=[response(401),response(200),response(200,{ready:true})];
  const api=createApi({fetchImpl:async(url,options)=>{calls.push({url,...options});return responses.shift();}});
  assert.deepEqual(await api('/api/overview'),{ready:true});
  assert.deepEqual(calls.map(c=>c.url),['/api/overview','/','/api/overview']);
  assert.equal(calls[1].cache,'no-store');assert.ok(calls.every(c=>c.method!=='POST'));
});

test('POST 401 renews the cookie but requires explicit user resubmission',async()=>{
  const calls=[],responses=[response(401),response(200)];
  const api=createApi({fetchImpl:async(url,options)=>{calls.push({url,...options});return responses.shift();}});
  await assert.rejects(api('/api/chats/test/send',{prompt:'one message'}),/请再次提交.*草稿仍保留/);
  assert.deepEqual(calls.map(c=>c.url),['/api/chats/test/send','/']);
  assert.equal(calls.filter(c=>c.method==='POST').length,1);
});

test('the deadline covers a response whose body never finishes',async()=>{
  let signal;
  const api=createApi({fetchImpl:async(_,options)=>{signal=options.signal;return {...response(200),json:()=>new Promise(()=>{})};},timeouts:{get:10}});
  await assert.rejects(api('/api/overview'),e=>e.code==='REQUEST_TIMEOUT');assert.equal(signal.aborted,true);
});

test('diagnostics get the longer budget and completed requests clear their timer',async()=>{
  let signal;
  const api=createApi({fetchImpl:async(_,options)=>{signal=options.signal;await new Promise(r=>setTimeout(r,20));return response(200,{ssh:'ok'});},timeouts:{get:5,diagnostics:60}});
  assert.deepEqual(await api('/api/hosts/test/diagnostics'),{ssh:'ok'});
  await new Promise(r=>setTimeout(r,70));assert.equal(signal.aborted,false);
});
test('empty and truncated chat reads recover within one deadline',async()=>{
  let calls=0;
  const api=createApi({fetchImpl:async()=>new Response(['','{','{"messages":[1]}'][calls++])});
  assert.deepEqual(await api('/api/chats/example'),{messages:[1]});
  assert.equal(calls,3);
});
test('invalid submission response never replays input',async()=>{
  let calls=0;
  const api=createApi({fetchImpl:async()=>{calls++;return new Response('')}});
  await assert.rejects(api('/api/chats/example',{}),{resultUnknown:true,code:'INVALID_RESPONSE'});
  assert.equal(calls,1);
});
