import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanPath,agentArgs,quote,psQuote,validateHost,sshArgs,commandSpec,remoteCommand} from '../lib/core.mjs';
test('Windows extended paths are normalized without losing the drive',()=>{
  assert.equal(cleanPath('\\\\?\\C:\\Users\\example\\project'),'C:\\Users\\example\\project');
  assert.equal(cleanPath('//?/C:/Users/example/project'),'C:/Users/example/project');
  assert.throws(()=>cleanPath('a\nb'));
});
test('resume flags preserve each provider contract',()=>{
  assert.deepEqual(agentArgs('codex','abc-123'),['resume','abc-123']);
  assert.deepEqual(agentArgs('claude','abc-123'),['--resume','abc-123']);
  assert.deepEqual(agentArgs('kimi','abc-123'),['--session','abc-123']);
  assert.deepEqual(agentArgs('agy','abc-123'),['--conversation','abc-123']);
  assert.throws(()=>agentArgs('dsh','abc'));assert.throws(()=>agentArgs('codex','--yolo'));
});
test('SSH rejects option injection and malformed destinations',()=>{
  for(const alias of ['-oProxyCommand=evil','foo\nbar','bad;host'])assert.throws(()=>validateHost({name:'test',alias}));
  assert.throws(()=>validateHost({name:'test',hostname:'host;cmd',user:'me'}));
  const h=validateHost({name:'GPU',hostname:'10.0.0.2',user:'research',port:2222,jump:'research@jump:22'});
  assert.deepEqual(sshArgs(h).slice(-5),['-p','2222','-J','research@jump:22','research@10.0.0.2']);
  assert.ok(sshArgs(h).includes('StrictHostKeyChecking=yes'));
});
test('remote cwd and executable arguments stay shell-quoted',()=>{
  assert.equal(quote("a'b"),"'a'\"'\"'b'");assert.equal(psQuote("a'b"),"'a''b'");
  const h=validateHost({name:'test',alias:'gpu'});
  const spec=commandSpec(h,'codex',"/tmp/project; echo PWN",'abc');
  assert.equal(spec.args.at(-1),`bash -lc ${quote(`cd -- ${quote('/tmp/project; echo PWN')} || exit 72; exec 'codex' 'resume' 'abc'`)}`);
});
test('DSW configuration preserves independently scoped host keys and shell-quotes PATH',()=>{
  const h=validateHost({name:'DSW',hostname:'192.0.2.10',user:'root',category:'dsw',group:'GPU',knownHostsFile:'C:/private hub/known_hosts',binPaths:["/opt/node space/bin","/opt/$(touch nope)/bin"],workspacePaths:'/data\n/root/workspace\n/data'});
  assert.equal(h.category,'dsw');assert.deepEqual(h.workspacePaths,['/data','/root/workspace']);
  assert.ok(sshArgs(h).includes('UserKnownHostsFile="C:/private hub/known_hosts"'));
  assert.ok(remoteCommand(h,'python3 -').includes('export PATH='));
  assert.ok(commandSpec(h,'claude','/data').args.at(-1).includes('export PATH='));
  assert.throws(()=>validateHost({...h,binPaths:['relative/bin']}));
  assert.throws(()=>validateHost({...h,knownHostsFile:'bad"path'}));
});
