import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bindLocalScroll,terminalSnapshots} from '../public/terminal-scroll.js';

test('SSH stalls keep the last snapshot and concurrent requests share a read',async()=>{
  let ms=0,calls=0;
  const a=terminalSnapshots('a',async()=>{if(++calls>1)throw Error('offline');return {text:'old'}},()=>ms);
  a.warm();await a.read();assert.equal(calls,1);
  ms=40000;a.warm();await assert.rejects(a.read(),/offline/);
  assert.equal(a.peek().text,'old');
  assert.equal(terminalSnapshots('b',()=>{},()=>ms).peek(),undefined);
  ms=1800001;assert.equal(a.peek(),undefined);
});

function mount(){
  const surface=new EventTarget(),deltas=[],forwarded=[];
  let waiting=false;
  bindLocalScroll(surface,{
    selected:()=>false,
    show:delta=>{if(!waiting)deltas.push(delta);waiting=true;},
    cancel:()=>{const old=waiting;waiting=false;return old;}
  });
  for(const type of ['wheel','keydown'])surface.addEventListener(type,e=>forwarded.push(e.key||type));
  const fire=(type,props)=>surface.dispatchEvent(Object.assign(new Event(type,{cancelable:true}),props));
  return {fire,deltas,forwarded,waiting:()=>waiting};
}
test('cold, pending, shifted and downward AGY wheel events stay local',()=>{
  const {fire,deltas,forwarded,waiting}=mount();
  for(let i=0;i<8;i++)assert.equal(fire('wheel',{deltaY:-100,shiftKey:i>2}),false);
  assert.deepEqual(deltas,[-1]);
  assert.equal(waiting(),true);
  fire('wheel',{deltaY:50});
  assert.equal(waiting(),false);
  assert.equal(fire('wheel',{deltaY:-5,ctrlKey:true}),true);
  assert.deepEqual(forwarded,[]);
});
test('escape cancels a slow read without reaching AGY, normal typing still works',()=>{
  const {fire,forwarded,waiting}=mount();
  fire('wheel',{deltaY:-1});
  assert.equal(fire('keydown',{key:'Escape'}),false);
  assert.equal(waiting(),false);
  fire('wheel',{deltaY:-1});
  fire('keydown',{key:'a'});
  assert.equal(waiting(),false);
  fire('keydown',{key:'Escape'});
  assert.deepEqual(forwarded,['a','Escape']);
});
