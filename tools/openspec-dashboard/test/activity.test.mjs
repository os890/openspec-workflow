// node --test test/  (the last activity of a project: its sessions and their sub-agents; a real server on made-up records)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

test('sub-agents count as activity, a touched transcript does not', { timeout: 40000 }, async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'osd-act-')));
  const put = (f, text, at) => { const p = path.join(base, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); if (at) fs.utimesSync(p, at / 1e3, at / 1e3); };
  const now = Date.now(), min = (m) => now - m * 60e3, line = (at, x) => `${JSON.stringify({ timestamp: new Date(at).toISOString(), ...x })}\n`;
  const root = path.join(base, 'app'), sid = '11111111-2222-4333-8444-555555555555', conv = `claude/projects/${root.replace(/[^a-zA-Z0-9]/g, '-')}/${sid}`;
  put('app/openspec/config.yaml', 'schema: spec-driven\n', min(9000));
  put(`${conv}.jsonl`, line(min(600), { type: 'user', message: { role: 'user', content: 'do it' } })); // 10 h old, touched now
  const agent = (at, reason) => {
    put(`${conv}/subagents/agent-abc123.meta.json`, '{"description":"look"}');
    put(`${conv}/subagents/agent-abc123.jsonl`, line(at, { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: 'x' }], stop_reason: reason } }), at);
  };
  put('claude/sessions/1.json', JSON.stringify({ sessionId: sid, pid: process.pid, cwd: root, kind: 'interactive', status: 'idle', statusUpdatedAt: min(590), updatedAt: min(590) }));
  const env = { ...process.env, HOME: path.join(base, 'home'), XDG_STATE_HOME: path.join(base, 'state'), OPENSPEC_DASHBOARD_CLAUDE_DIR: path.join(base, 'claude') };
  fs.mkdirSync(env.HOME);
  const port = await new Promise((r) => { const n = net.createServer().listen(0, '127.0.0.1', () => { const p = n.address().port; n.close(() => r(p)); }); });
  const srv = spawn(process.execPath, [new URL('../server.mjs', import.meta.url).pathname, '--agent', `--project=${root}`, `--port=${port}`, '--no-cli', '--no-open'], { cwd: root, env, stdio: 'ignore' });
  t.after(async () => { srv.kill('SIGTERM'); await new Promise((r) => { srv.once('exit', r); setTimeout(() => { srv.kill('SIGKILL'); r(); }, 9000).unref(); }); fs.rmSync(base, { recursive: true, force: true }); });
  const until = async (f, what) => { for (let i = 0; i < 150; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`timed out: ${what}`); };
  const get = async (p) => (await fetch(`http://127.0.0.1:${port}${p}`)).json();
  const last = async () => (await get('/api/projects')).projects[0].lastActivity;
  const session = async () => (await get('/api/agent')).sessions.find((x) => x.sessionId === sid);

  const x = await until(() => session().catch(() => null), 'the session');
  assert.deepEqual([x.waiting, x.since, x.active, x.agentsWorking], [true, min(590), min(600), 0]);
  agent(min(3), 'tool_use'); // a sub-agent in the background, still at it
  const y = await until(async () => { const v = await session(); return v.agentsWorking ? v : null; }, 'the sub-agent');
  assert.deepEqual([y.agentsWorking, Math.round((now - y.active) / 60e3)], [1, 3]);
  await until(async () => Math.round((now - (await last())) / 60e3) <= 3, 'the project\'s last activity');
  agent(min(2), 'end_turn'); // through
  await until(async () => { const v = await session(); return v.agentsWorking === 0 && Math.round((now - v.active) / 60e3) === 2; }, 'the end of the sub-agent');
});
