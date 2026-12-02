import json, os, platform, shutil, subprocess, csv, io
agents = {}
for name in ['codex', 'claude', 'kimi', 'dsh', 'agy']:
    executable = shutil.which(name)
    agents[name] = {'available': bool(executable), 'path': executable}
result = {'platform': platform.system(), 'hostname': platform.node(), 'python': True,
          'cpuCount': os.cpu_count(), 'agents': agents, 'gpus': [], 'gpuError': None}
if shutil.which('nvidia-smi'):
    try:
        output = subprocess.run(['nvidia-smi', '--query-gpu=index,name,memory.total,memory.used,utilization.gpu',
                                 '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=8, check=True)
        for row in csv.reader(io.StringIO(output.stdout)):
            idx, name, total, used, util = [x.strip() for x in row]
            number = lambda s: float(s) if s.replace('.', '', 1).isdigit() else None
            result['gpus'].append({'index': idx, 'name': name, 'memoryTotalMiB': number(total),
                                   'memoryUsedMiB': number(used), 'utilization': number(util)})
    except Exception:
        result['gpuError'] = 'GPU 指标暂时不可用；SSH 与 Agent 检测仍可使用'
print(json.dumps(result))
