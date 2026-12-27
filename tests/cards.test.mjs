import {panel} from '../scripts/cards.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
test('only owner can preview and confirm once',async()=>{
 const db={},calls=[]
 const p=panel({owner:'me',hosts:{lab:'xyz'}},db,()=>{},async()=>({hosts:[{id:'xyz'}],sessions:[]}),{handle:async t=>{calls.push(t);return 'ok'}})
 const find=kind=>Object.keys(db.actions).find(k=>db.actions[k].kind===kind)
 const click=(hub,operator_id='me')=>p.event({type:'card.action.trigger',operator_id,action_tag:'button',timestamp:Date.now(),event_id:'x',action_value:JSON.stringify({hub}),form_value:'{"task":"test"}'})
 await p.render()
 assert(!click(find('new'),'someone'))
 const newKey=find('new')
 const actual={type:'card.action.trigger',operator_id:'me',action_tag:'button',timestamp:String(Date.now()*1000),event_id:'test',action_value:JSON.stringify({hub:newKey})}
 assert.equal(p.event(actual).kind,'new')
 assert(!p.event({...actual,timestamp:String((Date.now()-400000)*1000)}))
 await p.render(click(newKey))
 await p.render(click(find('draft')))
 assert.equal(calls.length,0)
 const key=find('confirm')
 await p.render(click(key))
 assert(!click(key))
 assert.deepEqual(calls,['任务 lab test'])
})
