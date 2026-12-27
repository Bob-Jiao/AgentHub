import {quote,agentArgs,PROVIDERS,sshArgs,remoteCommand,executable} from './core.mjs';
import os from 'node:os';

export function createLinkProbe(){
  let tail='';
  return data=>{
    // ConPTY can batch the handshake and an entire screen in one read.
    const chunk=tail+data;
    const match=chunk.match(/\[AgentHub:(tmux|direct)\]/);
    tail=chunk.slice(1-'[AgentHub:direct]'.length);
    return match?.[1];
  };
}

// Each terminal owns a separate tmux server. Never use new-session -A on
// reconnect: a finished job must not be executed a second time.
export function terminalSpec(host,rec,mode='attach'){
  if(!/^[a-f0-9-]{36}$/.test(rec.id)||host.kind!=='ssh')throw Error('无效的远端终端');
  const name='ah-'+rec.id;
  const args=agentArgs(rec.provider,rec.nativeId);
  const cmd=PROVIDERS.find(p=>p.id===rec.provider).command;
  const dir=rec.cwd==='~'?'"$HOME"':quote(rec.cwd);
  const agyLock=rec.provider==='agy'&&rec.nativeId?
    `lock="$HOME/.gemini/antigravity-cli/presence/${rec.nativeId}.lock"; if [ -f "$lock" ] && ! flock -n "$lock" true; then echo 'AGY 会话已被其他进程占用，保留原任务。请从原终端继续。'; exit 73; fi; `:'';
  const setup='if [ -x "$HOME/.local/share/agenthub/bin/tmux" ]; then PATH="$HOME/.local/share/agenthub/bin:$PATH"; fi; ';
  const tm='tmux -L '+name+' -f /dev/null';
  const launch=[cmd,...args].map(quote).join(' ');
  const start=`cd -- ${dir} || exit 72; ${agyLock}command -v ${quote(cmd)} >/dev/null || { echo '缺少 ${cmd}'; exit 127; }; if ! command -v tmux >/dev/null; then echo '[AgentHub:direct]'; exec ${launch}; fi; ${tm} start-server \\; set-option -g history-limit 50000 \\; new-session -d -s hub -c "$PWD" -- bash -c ${quote('exec '+launch)} || exit 74; `;
  const scroll=String.raw`${tm} set-option -g mouse on \; set-option -t =hub mouse on \; bind-key -T copy-mode Escape send-keys -X cancel \; bind-key -T copy-mode-vi Escape send-keys -X cancel`;
  // AGY uses local scrollback. Do not let old clients put the pane in
  // copy-mode. Preserve explicit tmux copy-mode and app mouse reporting.
  const wheel=rec.provider==='agy'?['WheelUpPane','MouseDrag1Pane'].map(key=>
    `${tm} bind-key -T root ${key} if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" "send-keys -M"; `
  ).join(''):'';
  const attach=`${tm} has-session -t =hub 2>/dev/null || { echo '未找到原 tmux 终端，未重复启动任务'; exit 75; }; ${scroll}; ${wheel}echo '[AgentHub:tmux]'; exec ${tm} attach-session -d -t =hub`;
  const script=setup+(mode==='stop'?`${tm} kill-session -t =hub`:(mode==='create'?start:'')+attach);
  const options=sshArgs(host,mode!=='stop');
  options.unshift('-o','ConnectTimeout=50','-o','ServerAliveInterval=12','-o','ServerAliveCountMax=4');
  if(mode!=='create') options.unshift('-o','StrictHostKeyChecking=yes','-o','BatchMode=yes');
  return {file:executable('ssh')||'ssh',args:[...options,remoteCommand(host,script)],cwd:os.homedir()};
}

export function retryDelay(attempt){
  return Math.min(30000,2000*2**Math.min(4,attempt));
}
