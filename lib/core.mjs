import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PROVIDERS = [
  {id:'codex',name:'Codex',short:'CX',color:'#a5b4fc',command:'codex',history:true,resume:true,description:'OpenAI · 图形聊天'},
  {id:'claude',name:'Claude Code',short:'CL',color:'#d8a17f',command:'claude',history:true,resume:true,description:'Anthropic · 原生终端'},
  {id:'kimi',name:'Kimi',short:'KM',color:'#a4c9fa',command:'kimi',history:false,resume:true,description:'Moonshot · 原生终端'},
  {id:'dsh',name:'DSH',short:'DS',color:'#80a8ff',command:'dsh',history:false,resume:false,description:'DeepSeek Harness · 原生终端'},
  {id:'agy',name:'AGY',short:'AG',color:'#a0d9b5',command:'agy',history:true,resume:true,description:'Antigravity · 原生终端'},
];
export const quote = s => `'${String(s).replaceAll("'", "'\"'\"'")}'`;
export const psQuote = s => `'${String(s).replaceAll("'", "''")}'`;
export function cleanPath(value) {
  let s=String(value||'').trim();
  if(s.startsWith('\\\\?\\')) s=s.slice(4);
  if(s.startsWith('//?/')) s=s.slice(4);
  if(/[\0\r\n]/.test(s)) throw new Error('目录不能包含换行或控制字符');
  return s;
}
export function agentArgs(provider,sessionId='') {
  if(!PROVIDERS.some(p=>p.id===provider)) throw new Error('未知 Agent');
  if(!sessionId) return [];
  if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(sessionId)) throw new Error('无效的原生会话 ID');
  if(provider==='codex') return ['resume',sessionId];
  if(provider==='claude') return ['--resume',sessionId];
  if(provider==='kimi') return ['--session',sessionId];
  if(provider==='agy') return ['--conversation',sessionId];
  throw new Error('DSH 请在原生终端中选择会话；当前未实现指定 ID 恢复');
}
export function validateHost(b) {
  const result={id:b.id||'',name:String(b.name||b.alias||b.hostname||'').trim(),kind:'ssh',alias:String(b.alias||'').trim(),hostname:String(b.hostname||'').trim(),user:String(b.user||'').trim(),port:Number(b.port||22),identityFile:cleanPath(b.identityFile),jump:String(b.jump||'').trim(),defaultCwd:cleanPath(b.defaultCwd||'~')};
  if(!result.name||result.name.length>80) throw new Error('请输入主机名称（最多 80 字）');
  if(result.alias) { if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(result.alias)) throw new Error('SSH 别名格式无效'); }
  else if(!/^[A-Za-z0-9][A-Za-z0-9.:-]{0,253}$/.test(result.hostname)||!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(result.user)) throw new Error('请填写有效的主机地址和用户名');
  if(!Number.isInteger(result.port)||result.port<1||result.port>65535) throw new Error('端口必须为 1–65535');
  if(result.jump&&!/^[A-Za-z0-9_][A-Za-z0-9_.@:,\[\]-]{0,253}$/.test(result.jump)) throw new Error('跳板机格式无效');
  result.category=['dsw','cluster','server'].includes(b.category)?b.category:'server';
  result.group=String(b.group||'').trim().slice(0,80);
  const paths=value=>[...new Set((Array.isArray(value)?value:String(value||'').split(/\r?\n/)).map(cleanPath).filter(Boolean))];
  result.binPaths=paths(b.binPaths);
  result.workspacePaths=paths(b.workspacePaths);
  if([...result.binPaths,...result.workspacePaths].some(p=>!p.startsWith('/')||p.length>4000))throw new Error('远端 CLI 与常用目录必须填写 Linux 绝对路径，每行一个');
  result.knownHostsFile=cleanPath(b.knownHostsFile);
  result.codexChatPath=cleanPath(b.codexChatPath);
  result.codexProxyStartup=b.codexProxyStartup===true;
  result.codexEnvFile=cleanPath(b.codexEnvFile);
  if(result.codexEnvFile&&!result.codexEnvFile.startsWith('/'))throw new Error('远端环境文件必须填写绝对路径');
  if(result.codexChatPath&&!result.codexChatPath.startsWith('/'))throw new Error('Codex 聊天运行时必须是远端绝对路径');
  if(result.knownHostsFile.includes('"'))throw new Error('主机指纹文件路径不能包含双引号');
  return result;
}
export function remoteEnvironment(host){return host.binPaths?.length?`export PATH=${host.binPaths.map(quote).join(':')}:"$PATH"; `:'';}
export function remoteCommand(host,command){return `bash -lc ${quote(remoteEnvironment(host)+command)}`;}
export function sshArgs(host,interactive=false) {
  const args=[interactive?'-tt':'-T','-o',`BatchMode=${interactive?'no':'yes'}`,'-o',`StrictHostKeyChecking=${interactive?'ask':'yes'}`,'-o','ConnectTimeout=20','-o','ServerAliveInterval=20','-o','ServerAliveCountMax=6'];
  if(!host.alias) args.push('-p',String(host.port));
  if(host.identityFile) args.push('-i',host.identityFile);
  if(host.jump) args.push('-J',host.jump);
  if(host.knownHostsFile)args.push('-o',`UserKnownHostsFile="${host.knownHostsFile}"`);
  args.push(host.alias||`${host.user}@${host.hostname}`);
  return args;
}
export function executable(name) {
  const dirs=(process.env.PATH||process.env.Path||'').split(path.delimiter);
  dirs.push(path.join(os.homedir(),'.local','bin'),path.join(os.homedir(),'.cargo','bin'));
  if(process.platform==='win32') dirs.push(path.join(os.homedir(),'AppData','Roaming','npm'),path.join(os.homedir(),'AppData','Local','Programs','OpenAI','Codex','bin'));
  for(const dir of dirs) for(const ext of process.platform==='win32'?['.exe','.cmd','.bat','']:['']) {
    const candidate=path.join(dir,name+ext);
    try {if(fs.statSync(candidate).isFile()) return candidate;} catch {}
  }
  return null;
}
export function commandSpec(host,provider,cwd,sessionId='',shell=false) {
  const args=shell?[]:agentArgs(provider,sessionId);
  if(host.kind==='ssh') {
    if(shell) return {file:executable('ssh')||'ssh',args:sshArgs(host,true),cwd:os.homedir()};
    const command=PROVIDERS.find(p=>p.id===provider).command;
    const dir=cwd==='~'?'"$HOME"':quote(cwd);
    const script=`cd -- ${dir} || exit 72; exec ${quote(command)} ${args.map(quote).join(' ')}`;
    return {file:executable('ssh')||'ssh',args:[...sshArgs(host,true),remoteCommand(host,script)],cwd:os.homedir()};
  }
  if(!path.isAbsolute(cwd)||!fs.existsSync(cwd)||!fs.statSync(cwd).isDirectory()) throw new Error('本机工作目录不存在，请选择有效目录');
  if(shell) return {file:process.platform==='win32'?'powershell.exe':(process.env.SHELL||'/bin/bash'),args:process.platform==='win32'?['-NoLogo','-NoProfile']:[],cwd};
  const file=executable(PROVIDERS.find(p=>p.id===provider).command);
  if(!file) throw new Error(`${provider} 未安装或不在 PATH 中。请在该设备安装并登录后重新检测。`);
  if(process.platform==='win32'&&/\.(cmd|bat)$/i.test(file)) return {file:'powershell.exe',args:['-NoLogo','-NoProfile','-Command',`& ${psQuote(file)} ${args.map(psQuote).join(' ')}`],cwd};
  return {file,args,cwd};
}
export function pythonExecutable() {
  if(process.env.AGENTHUB_PYTHON) return process.env.AGENTHUB_PYTHON;
  for(const name of process.platform==='win32'?['python','python3']:['python3','python']) {
    const candidate=executable(name);
    if(candidate&&!candidate.toLowerCase().includes('windowsapps')) return candidate;
  }
  if(process.platform==='win32') {
    const base=path.join(os.homedir(),'AppData','Local','Programs','Python');
    try {for(const dir of fs.readdirSync(base).sort().reverse()) {
      const candidate=path.join(base,dir,'python.exe');
      if(fs.existsSync(candidate)) return candidate;
    }} catch {}
  }
  return null;
}
