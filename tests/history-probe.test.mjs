import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {pythonExecutable} from '../lib/core.mjs';

const probe = fileURLToPath(new URL('../lib/history-probe.py', import.meta.url));
const python = pythonExecutable();
const id = '019ab123-4567-7abc-82ef-111122223333';
const otherId = '019ab123-4567-7abc-82ef-999988887777';
const rollout = 'rollout-2026-12-12T01-02-03-' + id + '.jsonl';
const request = Buffer.from(JSON.stringify({operation:'scan'})).toString('base64url');

function fixture(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agenthub-discovery-'));
  t.after(() => rmSync(home, {recursive:true, force:true}));
  const root = path.join(home, 'custom codex');
  const folder = path.join(root, 'sessions', '2026', '12', '12');
  mkdirSync(folder, {recursive:true});
  const file = path.join(folder, rollout);
  const env = {...process.env, HOME:home, USERPROFILE:home, CODEX_HOME:root,
    AGENTHUB_CACHE_DIR:home, CLAUDE_CONFIG_DIR:path.join(home,'.claude'),
    SCOPE_ANTIGRAVITY_APP_DATA_DIR:path.join(home,'agy'), PYTHONUTF8:'1'};
  const run = (...args) => execFileSync(python, ['-B', ...args], {env, encoding:'utf8', windowsHide:true});
  const scan = () => {
    const {entries, errors} = JSON.parse(run(probe, request));
    assert.deepEqual(errors, []);
    const codex = entries.filter(e => e.provider === 'codex');
    assert.equal(codex.length, 1);
    return codex[0];
  };
  return {home, root, file, run, scan};
}

test('a long Codex header overrides the filename and refreshes old cached IDs', t => {
  const {file, run, scan} = fixture(t);
  const rows = [
    {type:'session_meta', payload:{id:otherId, cwd:'/data/研究 A', base_instructions:{text:'x'.repeat(85_000)}}},
    {type:'response_item', payload:{role:'user', content:[{type:'input_text', text:'first research question'}]}},
    {type:'turn_context', payload:{model:'test-model', cwd:'/other'}},
    {type:'event_msg', payload:{message:'y'.repeat(90_000)}},
  ];
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  run('-c', `
import json, os, pathlib, sys
p = pathlib.Path(sys.argv[1])
stat = p.stat()
old = {'provider':'codex','sessionId':p.stem,'cwd':'','model':'','title':'codex · rollout-'}
cache = {str(p):{'stamp':[stat.st_mtime_ns, stat.st_size], 'item':old}}
(pathlib.Path(os.environ['AGENTHUB_CACHE_DIR'])/'session-catalog-v1.json').write_text(json.dumps(cache))
`, file);
  const entry = scan();
  assert.equal(entry.sessionId, otherId);
  assert.equal(entry.cwd, '/data/研究 A');
  assert.equal(entry.title, 'first research question');
  assert.equal(entry.model, 'test-model');
  assert.deepEqual(scan(), entry);
});

test('a rollout larger than the header budget still matches the read-only index by UUID', t => {
  const {file, root, run, scan} = fixture(t);
  const database = path.join(root, 'state_5.sqlite');
  run('-c', `
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute('CREATE TABLE threads (id text PRIMARY KEY, title text, cwd text, model text)')
db.execute('INSERT INTO threads VALUES (?, ?, ?, ?)', (sys.argv[2], 'from sqlite', '/data', 'fixture-model'))
db.execute('INSERT INTO threads VALUES (?, ?, ?, ?)', (sys.argv[3], 'index only', '/unused', 'other'))
db.commit()
db.close()
`, database, id, otherId);
  const original = readFileSync(database);
  writeFileSync(file, JSON.stringify({type:'session_meta', payload:{base_instructions:{text:'x'.repeat(1_200_000)},id}}) + '\n');
  const entry = scan();
  assert.equal(entry.sessionId, id);
  assert.equal(entry.title, 'from sqlite');
  assert.equal(entry.cwd, '/data');
  assert.equal(entry.model, 'fixture-model');
  writeFileSync(path.join(root,'session_index.jsonl'), JSON.stringify({id, thread_name:'renamed in CLI'}) + '\n');
  assert.equal(scan().title, 'renamed in CLI');
  assert.deepEqual(readFileSync(database), original);
});

test('a partially written rollout can be rediscovered under the same ID as it grows', t => {
  const {file, scan} = fixture(t);
  writeFileSync(file, '{"type":"session_meta","payload":');
  assert.equal(scan().sessionId, id);
  writeFileSync(file, JSON.stringify({type:'session_meta', payload:{id,cwd:'/data/project'}}) + '\n');
  const entry = scan();
  assert.equal(entry.sessionId, id);
  assert.equal(entry.cwd, '/data/project');
});

test('interactive Codex marks only its open rollouts and the marker disappears on the next scan', t => {
  const {home, file, run} = fixture(t);
  const idle = file.replace(id, otherId);
  writeFileSync(file, JSON.stringify({type:'session_meta', payload:{id}}));
  writeFileSync(idle, JSON.stringify({type:'session_meta', payload:{id:otherId}}));
  // Simulate Linux /proc descriptors without requiring real terminals or symlink
  // privileges, while scanning actual rollouts and exercising the on-disk cache.
  const withProc = run('-c', `
import os, pathlib, runpy, sys, types
from unittest.mock import patch
Path = pathlib.Path
probe, request, active, idle = sys.argv[1:]
sys.argv = [probe, request]
proc = Path('/proc')
iters, stat, readlink, read_bytes = Path.iterdir, Path.stat, os.readlink, Path.read_bytes
def iterdir(p):
    if p == proc:
        return iter(proc / str(i) for i in range(1, 6))
    if p.parent.parent == proc and p.name == 'fd':
        return iter([p / '0', p / '7', p / '8'])
    return iters(p)
def file_stat(p, *args, **kwargs):
    if p.parent == proc and p.name.isdigit():
        return types.SimpleNamespace(st_uid=2 if p.name == '2' else 1)
    if p.parent.name == 'fd' and p.parent.parent.parent == proc:
        return stat(Path(active if p.parent.parent.name == '1' else idle))
    return stat(p, *args, **kwargs)
def comm(p):
    if p.name == 'comm' and p.parent.parent == proc:
        if p.parent.name == '3':
            raise PermissionError()
        return b'other' if p.parent.name == '4' else b'codex'
    return read_bytes(p)
def link(p, *args, **kwargs):
    fd = Path(p)
    if fd.parent.name != 'fd' or fd.parent.parent.parent != proc:
        return readlink(p, *args, **kwargs)
    pid = fd.parent.parent.name
    if fd.name == '0':
        return 'pipe:[123]' if pid == '5' else '/dev/pts/2'
    if fd.name == '7':
        raise FileNotFoundError()
    return active if pid == '1' else idle
with patch.object(os, 'getuid', lambda:1, create=True), patch.object(Path, 'iterdir', iterdir), patch.object(Path, 'stat', file_stat), patch.object(Path, 'read_bytes', comm), patch.object(os, 'readlink', link):
    runpy.run_path(probe)
`, probe, request, file, idle);
  const {entries} = JSON.parse(withProc);
  assert.equal(entries.find(e => e.sessionId === id).externalTerminal, true);
  assert.equal(entries.find(e => e.sessionId === otherId).externalTerminal, undefined);
  const cache = path.join(home, 'session-catalog-v1.json');
  assert.doesNotMatch(readFileSync(cache, 'utf8'), /externalTerminal/);
  const after = JSON.parse(run(probe, request)).entries;
  assert.equal(after.find(e => e.sessionId === id).externalTerminal, undefined);
});
