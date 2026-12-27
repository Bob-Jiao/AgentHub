import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import {pasteIssue,sendInput,pasteTerminal} from '../public/terminal-paste.js'
test('tmux replay without 2004: preserve one paste without submitting',()=>{
  const term={modes:{bracketedPasteMode:false}}
  const frames=[]
  const ws={readyState:1,send:s=>frames.push(JSON.parse(s).data)}
  const text='第一行\r\n第二行\t🚀\n'.repeat(6000)
  for(const provider of ['agy','claude']){
    const rec={managed:true,provider}
    assert.equal(pasteTerminal(term,ws,rec,text),'')
    assert.ok(frames.splice(0).join('')==='\x1b[200~'+text.replaceAll('\r\n','\n')+'\x1b[201~')
    assert.ok(pasteTerminal(term,ws,rec,'x\x1b[201~\n'))
    assert.ok(pasteTerminal(term,ws,{...rec,managed:false},text))
  }
  assert.ok(pasteTerminal(term,ws,{managed:true,provider:'shell'},text))
  assert.equal(frames.length,0)
})

test('unsafe controls and unbracketed newlines stay local',()=>{
  assert.ok(pasteIssue('a\nb',false))
  assert.ok(pasteIssue('\x1b[201~',true))
  assert.equal(pasteIssue('a\r\nb\tc',true),'')
})
test('xterm brackets a large multiline paste once across bounded JSON frames',async()=>{
  const ctx={module:{exports:{}},exports:{},console,setTimeout,clearTimeout,setInterval,clearInterval,queueMicrotask}
  ctx.self=ctx
  ctx.navigator={platform:'Win32',userAgent:'Chrome'}
  ctx.window=ctx
  ctx.performance=performance
  vm.runInNewContext(fs.readFileSync('public/vendor/xterm.js','utf8'),ctx)
  const term=new ctx.module.exports.Terminal()
  term._core.textarea={value:''}
  const frames=[]
  term.onData(data=>sendInput({readyState:1,send:s=>frames.push(s)},data))
  await new Promise(done=>term.write('\x1b[?2004h',done))
  assert.equal(term.modes.bracketedPasteMode,true)
  const input='a'.repeat(4089)+'🚀\n中文\r\n\tfoo\n\n'.repeat(10000)+'END'
  term.paste(input)
  assert.ok(frames.length>1)
  assert.ok(frames.every(s=>Buffer.byteLength(s)<65536&&JSON.parse(s).data.isWellFormed()))
  assert.equal(frames.map(s=>JSON.parse(s).data).join('')==='\x1b[200~'+input.replace(/\r?\n/g,'\r')+'\x1b[201~',true)
  term.dispose()
})
