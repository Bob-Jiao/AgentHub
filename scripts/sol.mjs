import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {existsSync,mkdirSync} from 'node:fs'
import {resolve} from 'node:path'
import {executable} from '../lib/core.mjs'

export async function sol(input){
  const cwd=resolve('state/sol-empty')
  mkdirSync(cwd,{recursive:true})
  const args=['exec','--ephemeral','--ignore-user-config','--no-subagents','--disable','apps','--disable','shell_tool',
    '--skip-git-repo-check','--sandbox','read-only','-c','web_search="disabled"','-c','model_reasoning_effort="low"',
    '-m',process.env.AGENTHUB_SOL_MODEL||'gpt-6.2-sol','--output-schema',resolve('scripts/sol.schema.json'),'-']
  const instruction=`你是飞书里的 AgentHub 调度助手 Sol。简短中文，分段易读。只对话、拟方案，禁止调用任何工具、读取环境或执行操作。
用户可以讨论方案或提问，此时 action=chat，reply 给出具体答复。查询工作台进度选 progress，可指定 host。列机器选 hosts。
只有用户明确要求派任务且目标机器和要求明确时才选 task 或 experiment（需跟踪实验），host 必须是给定英文简称，prompt 为给执行者的完整中文要求，保留用户限制。缺信息先追问。修改待派任务时给出完整新方案。不可声称已操作，派发由程序另行确认。无需字段填空字符串。机器状态和指令以程序为准。`
  const raw=await new Promise((ok,fail)=>{
    const bundled=resolve('runtime/codex/codex-x86_64-pc-windows-msvc.exe')
    const file=process.env.AGENTHUB_CODEX_EXE||(existsSync(bundled)?bundled:executable('codex'))
    if(!file||/\.(cmd|bat)$/i.test(file))throw Error('Set AGENTHUB_CODEX_EXE to a native Codex executable')
    const p=spawn(file,args,{cwd,windowsHide:true,timeout:60000})
    let out='',err=''
    p.stdout.setEncoding('utf8').on('data',s=>out+=s)
    p.stderr.setEncoding('utf8').on('data',s=>err=(err+s).slice(-4000))
    p.on('error',fail)
    p.on('close',code=>code===0?ok(out):fail(Error('Sol '+code+' '+(err.match(/(?:unexpected argument|invalid value|error:|ERROR)[^\n]{0,100}/i)?.[0]||''))))
    p.stdin.on('error',()=>{})
    p.stdin.end(instruction+'\n'+JSON.stringify(input))
  })
  return JSON.parse(raw)
}

export function planner(think=sol){
  let history=[],pending,until=0
  return async (text,hosts,handle)=>{
    if(Date.now()>until){pending=null;history=[]}
    if(text==='清空对话'||text==='取消'){pending=null;history=[];return '已清空调度对话和待确认方案。运行中的任务不受影响。'}
    if(/^确认(?:派发)?(?:\s+[a-f0-9]{6})?$/i.test(text)){
      if(!pending||text!=='确认 '+pending.code)return pending?'请使用最新方案下方的完整确认口令。':'没有待派任务，方案可能已过期。'
      const plan=pending
      pending=null;history=[]
      return handle(plan.command)
    }
    pending=null
    if(text.length>6000)return '请把需求缩短至 6000 字以内。'
    let r
    try{r=await think({hosts,history,text})}catch{return 'Sol 暂时不可用，没有派发。可直接发「主机」「进度」或「任务 主机简称 要求」。'}
    const name=String(r.host||'').toLowerCase()
    if(r.action==='hosts')return handle('主机')
    if(r.action==='progress')return handle('进度'+(hosts.includes(name)?' '+name:''))
    let reply=String(r.reply||'请补充任务要求。').slice(0,1200)
    if(['task','experiment'].includes(r.action)){
      if(!hosts.includes(name)||!r.prompt?.trim()||r.prompt.length>3000)return '请指定一台机器，并简要说明任务。可选 '+hosts.join(' / ')
      const code=randomBytes(3).toString('hex')
      const kind=r.action==='task'?'任务':'实验'
      pending={command:kind+' '+name+' '+r.prompt.trim(),code}
      reply='待确认 · '+name+' · '+kind+'\n\n'+r.prompt.trim()
    }
    history=[...history,{user:text,assistant:reply}].slice(-5)
    until=Date.now()+600000
    return reply+(pending?'\n\n10 分钟内回复「确认 '+pending.code+'」派发，或直接说修改要求。':'')
  }
}
