import test from 'node:test';
import assert from 'node:assert/strict';
import {followLatest} from '../public/follow-latest.js';
test('long transcript pins after layout and respects manual review',()=>{
 let resize,frame;
 globalThis.ResizeObserver=class {constructor(fn){resize=fn}observe(){}disconnect(){}};
 globalThis.requestAnimationFrame=fn=>{frame=fn;return 1};
 globalThis.cancelAnimationFrame=()=>{};
 const view=Object.assign(new EventTarget(),{scrollHeight:50000,clientHeight:500,top:0});
 Object.defineProperty(view,'scrollTop',{get(){return this.top},set(y){this.top=Math.min(y,this.scrollHeight-this.clientHeight)}});
 const tail=followLatest(view,{});
 tail.jump();assert.equal(view.top,49500);
 view.scrollHeight=80000;frame();assert.equal(view.top,79500);
 view.clientHeight=400;resize();assert.equal(view.top,79600);
 view.scrollTop=4200;view.dispatchEvent(new Event('scroll'));
 view.scrollHeight=91000;resize();frame();assert.equal(view.top,4200);
 tail.jump();assert.equal(view.top,90600);
 tail.dispose();view.scrollHeight=100000;resize();assert.equal(view.top,90600);
});
