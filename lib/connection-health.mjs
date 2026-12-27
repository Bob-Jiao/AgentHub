export function connectionFailure(stderr='',code=null){
  const s=String(stderr);
  if(/timed out|超时|no route to host|network is unreachable/i.test(s))return {kind:'network',message:'SSH 网络连接超时。请检测主机网络；原会话和草稿已保留。'};
  if(/connection refused/i.test(s))return {kind:'ssh_service',message:'主机拒绝 SSH 连接，请检查远端 SSH 服务和端口。'};
  if(/permission denied|authentication failed/i.test(s))return {kind:'ssh_auth',message:'SSH 授权失败，请检查这台主机的登录用户和公钥授权。'};
  if(/host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(s))return {kind:'host_key',message:'SSH 主机指纹验证失败，请核实主机身份后更新配置。'};
  if(/could not resolve hostname/i.test(s))return {kind:'dns',message:'无法解析 SSH 主机地址，请检查主机名或 SSH 别名。'};
  if(code===78)return {kind:'environment',message:'远端聊天环境文件加载失败，请检查该主机的环境文件路径。'};
  if(/not found|no such file/i.test(s)||code===127)return {kind:'runtime',message:'远端 Codex 运行时未找到，请检查完整运行时路径。'};
  return {kind:'connection',message:'会话连接已断开，历史和草稿已保留。检测连接后可恢复原会话。'};
}
export function diagnosticHostState(result){
  if(['ok','local'].includes(result.ssh.state))return 'online';
  if(result.agentConnected||result.network.state==='online')return 'degraded';
  return 'offline';
}
export async function diagnoseConnection(host,{run,sshArgs,tailscaleFile,agentConnected=false}){
  const now=()=>new Date().toISOString();
  if(host.kind==='local')return {checkedAt:now(),gateway:'ok',network:{state:'local',message:'本机设备'},ssh:{state:'local',message:'无需 SSH'},agentConnected,canReconnect:true};
  const [tail,ssh]=await Promise.allSettled([
    run(tailscaleFile,['status','--json'],{timeout:5000}),
    run('ssh',[...sshArgs(host),"printf 'AGENTHUB_SSH_OK\\n'"],{timeout:30000,max:4096})
  ]);
  let network={state:'unknown',message:'未取得此设备的 Tailscale 状态'};
  if(tail.status==='fulfilled'&&tail.value.code===0){try{const s=JSON.parse(tail.value.out),p=Object.values(s.Peer||{}).find(p=>(p.TailscaleIPs||[]).includes(host.hostname)||p.HostName===host.hostname||p.DNSName?.replace(/\.$/,'')===host.hostname);
    if(s.BackendState!=='Running')network={state:'offline',message:'这台 Windows 的 Tailscale 未连接'};
    else if(p)network={state:p.Online?'online':'offline',message:p.Online?'Tailscale 节点在线；实际可达性以 SSH 检测为准':'Tailscale 节点离线，需要在远端控制台恢复'};
  }catch{}}
  const ok=ssh.status==='fulfilled'&&ssh.value.code===0&&ssh.value.out.includes('AGENTHUB_SSH_OK');
  const failure=ok?null:connectionFailure(ssh.status==='fulfilled'?ssh.value.err:String(ssh.reason));
  return {checkedAt:now(),gateway:'ok',network,ssh:{state:ok?'ok':'error',message:ok?'SSH 登录成功':failure.message,kind:failure?.kind},agentConnected,canReconnect:ok};
}
