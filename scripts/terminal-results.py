import json, os, re, subprocess, sys, base64
from pathlib import Path

home = Path.home()
def find_id(r):
    if r.get('nativeId'):
        return r['nativeId']
    if not re.fullmatch('[0-9a-f-]{36}', r['id']):
        return
    tm = home/'.local/share/agenthub/bin/tmux'
    pid = subprocess.check_output([str(tm) if tm.exists() else 'tmux','-L','ah-'+r['id'],'list-panes','-F','#{pane_pid}'], timeout=3).decode().strip()
    if not pid.isdigit():
        return
    if r['provider']=='claude':
        for f in (home/'.claude/sessions').glob('*.json'):
            try:
                row=json.loads(f.read_text())
                if str(row.get('pid'))==pid:
                    return row.get('sessionId')
            except Exception:
                pass
    for fd in Path('/proc',pid,'fd').iterdir():
        path=fd.resolve()
        if path.parent.name in ('presence','thread-writer-locks') and path.suffix=='.lock':
            return path.stem

def read(r):
    sid=find_id(r)
    if not sid or not re.fullmatch('[a-fA-F0-9-]{36}',sid):
        return
    provider=r['provider']
    if provider=='claude':
        f=next((home/'.claude/projects').glob('*/'+sid+'.jsonl'))
    elif provider=='agy':
        d=home/'.gemini/antigravity-cli/brain'/sid/'.system_generated/logs'
        f=next(d/name for name in ('transcript_full.jsonl','transcript.jsonl') if (d/name).is_file())
    elif provider=='codex':
        f=next((home/'.codex/sessions').glob('*/*/*/*'+sid+'.jsonl'))
    else:
        return
    if home not in f.resolve().parents:
        return
    answers=[]
    with f.open('rb') as h:
        h.seek(max(0,os.fstat(h.fileno()).st_size-4000000))
        for line in h:
            try:
                x=json.loads(line)
            except ValueError:
                continue
            text=None
            if provider=='agy' and x.get('type')=='PLANNER_RESPONSE' and x.get('status')=='DONE' and not x.get('tool_calls'):
                text=x.get('content')
            if provider=='claude' and x.get('type')=='assistant' and not x.get('isSidechain') and not x.get('isApiErrorMessage'):
                m=x.get('message',{})
                if m.get('stop_reason') in ('end_turn','stop_sequence','stop') and m.get('model')!='<synthetic>':
                    text='\n'.join(v['text'] for v in m.get('content',[]) if v.get('type')=='text')
            if provider=='codex' and x.get('type')=='event_msg' and x.get('payload',{}).get('type')=='task_complete':
                text=x['payload'].get('last_agent_message')
            if isinstance(text,str) and text.strip():
                answers.append(dict(text=text[:30000],time=x.get('timestamp') or x.get('created_at'),key=str(x.get('uuid') or x.get('step_index') or x.get('timestamp'))))
    return dict(sid=sid,answers=answers[-6:])
out={}
for r in json.loads(base64.urlsafe_b64decode(sys.argv[1]+'===')):
    try:
        out[r['id']]=read(r)
    except Exception:
        out[r['id']]=None
print(json.dumps(out,ensure_ascii=False))
