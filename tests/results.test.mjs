import test from 'node:test'
import assert from 'node:assert/strict'
import {results,clean} from '../scripts/results.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
test('baseline, pending, completion, restart, next round, mute',()=>{
 const cwd=process.cwd(),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hub-results-'))
 try{
  process.chdir(tmp);fs.mkdirSync('state/chats',{recursive:true})
  const cfg={hosts:{win:'local'}},db={out:{},jobs:{}}
  const feed=()=>results(cfg,db,()=>{},()=>{})
  const r={id:'abcd',nativeId:'abcdef',hostId:'local',provider:'codex',createdAt:'2020-01-01',messages:[]}
  function step(id,status){
    r.turnId=id;r.status=status;r.messages.push({type:'agentMessage',turnId:id,status:'completed',text:'only-'+id})
    fs.writeFileSync('state/chats/abcd.json',JSON.stringify(r));feed().chats()
  }
  step('old','ready');step('current','working');assert.equal(Object.keys(db.out).length,0)
  step('current','ready');assert.equal(Object.keys(db.out).length,1)
  assert.match(Object.values(db.out)[0],/only-current/)
  db.out={};feed().chats();assert.equal(Object.keys(db.out).length,0)
  step('next','ready');assert.equal(Object.keys(db.out).length,1)
  db.jobs.abcd={muted:true};step('other','ready');assert.equal(Object.keys(db.out).length,1)
  assert(!clean('https://foo:bar@example.com').includes('bar'))
 }finally{process.chdir(cwd);fs.rmSync(tmp,{recursive:true,force:true})}
})
