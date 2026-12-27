export function pasteIssue(text, bracketed) {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) return '含终端控制字符，请检查后再粘贴'
  if (/[\r\n\t]/.test(text) && !bracketed) return '此终端没有报告多行粘贴支持，已保留原文，未发送。'
  return ''
}

// A replayed tmux screen may have lost the initial DECSET 2004.
// AgentHub launches these TUIs with exec: there is no fallback login shell.
export function pasteTerminal(term,socket,rec,text) {
  const fallback=rec.managed===true && ['agy','claude'].includes(rec.provider)
    && !term.modes.bracketedPasteMode && /[\r\n\t]/.test(text)
  const issue=pasteIssue(text,term.modes.bracketedPasteMode||fallback)
  if(issue)return issue
  if(socket?.readyState!==1)return '连接未就绪，文字已保留'
  if(fallback){
    sendInput(socket,'\x1b[200~'+text.replace(/\r\n?/g,'\n')+'\x1b[201~')
  }else term.paste(text.replace(/\r\n?/g,'\n'))
  return ''
}

// At most six JSON bytes per UTF-16 unit. Keep surrogate pairs intact.
export function sendInput(socket, data) {
  if (socket?.readyState !== 1) return false
  for (let start = 0; start < data.length;) {
    let end = Math.min(data.length, start + 4096)
    if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--
    socket.send(JSON.stringify({type:'input', data:data.slice(start,end)}))
    start = end
  }
  return true
}
