import test from 'node:test';
import assert from 'node:assert/strict';
import {remoteSettings,accessContext,peerDevices} from '../lib/access.mjs';
const remote=remoteSettings({origin:'https://device.example.ts.net:8443',users:['Owner@example.com'],port:4320});
const local='http://127.0.0.1:4317';
const req=(port,host,user,address='127.0.0.1')=>({socket:{localPort:port,remoteAddress:address},headers:{host,'tailscale-user-login':user}});
test('remote backend requires owner identity even with a local Host or cookie',()=>{
  assert.equal(accessContext(req(4320,remote.host,'owner@example.com'),local,remote).allowed,true);
  for(const r of [req(4320,remote.host,''),req(4320,remote.host,'guest@example.com'),req(4320,'127.0.0.1:4317',''),req(4320,remote.host,'owner@example.com','100.64.0.1')])assert.equal(accessContext(r,local,remote).allowed,false);
  assert.equal(accessContext(req(4317,'127.0.0.1:4317',''),local,remote).allowed,true);
  assert.equal(accessContext(req(4320,remote.host,'owner@example.com'),local,remote).cookieName,'__Host-agenthub');
});
test('remote settings fail closed without exact HTTPS origin and explicit users',()=>{
  for(const v of [{origin:'http://device.example.ts.net',users:['owner']},{origin:'https://example.com',users:['owner']},{origin:'https://device.example.ts.net',users:[]},{origin:'https://device.example.ts.net/path',users:['owner']}])assert.throws(()=>remoteSettings(v));
});
test('discovery returns Linux devices and matches existing hosts without exposing raw network map',()=>{
  const d=peerDevices({Peer:{a:{ID:'a',HostName:'gpu',OS:'linux',TailscaleIPs:['100.64.0.2'],Online:true,UserID:99},b:{OS:'linux',ShareeNode:true,TailscaleIPs:['100.64.0.3']},c:{OS:'android',TailscaleIPs:['100.64.0.4']}}},[{id:'saved',hostname:'100.64.0.2'}]);
  assert.equal(d.length,1);assert.equal(d[0].hostId,'saved');assert.equal(d[0].UserID,undefined);
});

test('device allowlist rejects remote source spoofing and missing identity',()=>{
  const restricted=remoteSettings({origin:remote.origin,users:['owner@example.com'],clientIPs:['100.64.0.1']});
  for(const [xff,expected] of [['100.64.0.1',true],['100.64.0.2',false],['100.64.0.1, 100.64.0.2',false],['',false]]){
    const r=req(4320,remote.host,'owner@example.com');r.headers['x-forwarded-for']=xff;
    assert.equal(accessContext(r,local,restricted).allowed,expected);
  }
  assert.throws(()=>remoteSettings({origin:remote.origin,users:['owner'],clientIPs:[]}));
});
