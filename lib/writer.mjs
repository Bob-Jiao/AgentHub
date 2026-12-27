import {Duplex,PassThrough,Writable} from 'node:stream';
import {EventEmitter} from 'node:events';
import WebSocket from 'ws';
import {executable,sshArgs,quote} from './core.mjs';

// Find the Codex daemon holding this exact lock. Never accept a socket path
// from the HTTP client. Only use same-user, listening Codex Unix sockets.
const relay=String.raw`
import os,sys,socket,stat,threading
from pathlib import Path
uid=os.getuid()
target=sys.argv[1]+'.lock'
listeners={}
for line in Path('/proc/net/unix').read_text().splitlines():
    row=line.split()
    if len(row)==8 and row[3]=='00010000' and row[5]=='01':
        listeners['socket:['+row[6]+']']=Path(row[7])
paths=set()
for proc in Path('/proc').glob('[0-9]*'):
    try:
        if proc.stat().st_uid!=uid or (proc/'comm').read_text().strip()!='codex':continue
        if b'app-server' not in (proc/'cmdline').read_bytes().split(b'\0'):continue
        links=set()
        for fd in (proc/'fd').iterdir():
            try:links.add(os.readlink(fd))
            except OSError:pass
        if not any(v.endswith('/thread-writer-locks/'+target) for v in links):continue
        for v in links & listeners.keys():
            path=listeners[v]
            if path.parent!=Path('/tmp/codex-daemon-'+str(uid)):continue
            info=path.lstat()
            if info.st_uid==uid and stat.S_ISSOCK(info.st_mode):paths.add(path)
    except OSError:continue
if len(paths)!=1:sys.exit(76)
s=socket.socket(socket.AF_UNIX)
s.connect(str(paths.pop()))
def upload():
    while True:
        data=os.read(0,65536)
        if not data:break
        s.sendall(data)
    s.shutdown(socket.SHUT_WR)
threading.Thread(target=upload,daemon=True).start()
while True:
    data=s.recv(65536)
    if not data:break
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()
`;

export function writerTransport(host,id,spawn,env){
  if(host.kind!=='ssh'||!/^[a-f0-9-]{36}$/i.test(id))throw new Error('仅支持接入远端 Linux 的 Codex 守护进程。可选择复制上下文继续。');
  const ssh=spawn(executable('ssh')||'ssh',['-C',...sshArgs(host),'python3 -c '+quote(relay)+' '+quote(id)],{env,windowsHide:true,stdio:'pipe'});
  const stream=Duplex.from({readable:ssh.stdout,writable:ssh.stdin});
  const ws=new WebSocket('ws://localhost/',{createConnection:()=>stream,handshakeTimeout:18000,perMessageDeflate:false});
  const child=new EventEmitter();
  child.stdout=new PassThrough();child.stderr=ssh.stderr;
  child.stdin=new Writable({write(data,_,done){
    const send=()=>ws.send(data.toString().trim(),done);
    if(ws.readyState===WebSocket.CONNECTING)ws.once('open',send);else send();
  }});
  child.kill=()=>{ws.terminate();ssh.kill();};
  ws.on('message',data=>child.stdout.write(data.toString()+'\n'));
  ws.on('error',()=>{child.emit('error',new Error('无法安全连接持有该会话的 Codex 服务。请在原终端退出该会话，或复制上下文继续。'));ssh.kill();});
  ws.on('close',()=>{ssh.kill();child.emit('close',1);});
  ssh.on('error',e=>child.emit('error',e));
  ssh.on('close',()=>ws.terminate());
  return child;
}
