// node --test test/  (what the server takes from its clients and from Claude Code; a real server on made-up records)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'osd-srv-')));
const root = path.join(base, 'app'), roadmap = path.join(root, 'openspec', 'roadmap.md');
const put = (f, text, mode) => { const p = path.join(base, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, { mode }); };
const ROADMAP = '# Roadmap\n\n## Milestones\n\n- **M1 "First"** (1–9): the start\n\n| # | Change | Depends on | Area | Goal |\n|---|---|---|---|---|\n| 1 | `one` | — | core | One |\n| 2 | `two` | — | core | Two |\n';
let srv, port, token;
const until = async (f, what) => { for (let i = 0; i < 150; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`timed out: ${what}`); };
const get = async (p) => (await fetch(`http://127.0.0.1:${port}${p}`)).json();
const post = async (p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'x-osd-token': token }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };

before(async () => {
  put('app/openspec/config.yaml', 'schema: spec-driven\n');
  put('app/openspec/roadmap.md', ROADMAP);
  // a stand-in for Claude Code: answers each message in two pieces cut within a character; after its input has ended it needs a moment
  put('claude', `#!${process.execPath}
const sid = process.argv[process.argv.indexOf('--session-id') + 1];
const line = (o) => Buffer.from(JSON.stringify(o) + '\\n');
process.stdin.on('data', () => {
  const b = line({ type: 'assistant', session_id: sid, message: { role: 'assistant', content: [{ type: 'text', text: 'grün' }] } }), at = b.indexOf(0xc3) + 1;
  process.stdout.write(b.subarray(0, at));
  setTimeout(() => { process.stdout.write(b.subarray(at)); process.stdout.write(line({ type: 'result', subtype: 'success', session_id: sid, result: 'grün' })); }, 150);
}).on('end', () => setTimeout(() => process.exit(0), 2500));
`, 0o755);
  // two records with the pid of this test: one says when this process started, one is of an earlier process with that number
  const start = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).trim();
  const rec = (sessionId, procStart) => put(`claude-dir/sessions/${sessionId}.json`, JSON.stringify({ pid: process.pid, sessionId, cwd: root, startedAt: Date.now(), procStart, kind: 'interactive', status: 'idle' }));
  rec('11111111-2222-4333-8444-000000000001', start);
  rec('11111111-2222-4333-8444-000000000002', 'Thu Jan  1 00:00:10 2026');
  rec('11111111-2222-4333-8444-000000000003', undefined); // an older Claude Code
  port = await new Promise((r) => { const n = net.createServer().listen(0, '127.0.0.1', () => { const p = n.address().port; n.close(() => r(p)); }); });
  srv = spawn(process.execPath, [new URL('../server.mjs', import.meta.url).pathname, '--agent', `--project=${root}`, `--port=${port}`, `--claude=${path.join(base, 'claude')}`, '--no-cli', '--no-open'],
    { cwd: root, env: { ...process.env, HOME: path.join(base, 'home'), XDG_STATE_HOME: path.join(base, 'state'), OPENSPEC_DASHBOARD_CLAUDE_DIR: path.join(base, 'claude-dir') }, stdio: 'ignore' });
  await until(() => get('/api/projects').then((o) => o.projects[0]).catch(() => null), 'the server');
  token = (await (await fetch(`http://127.0.0.1:${port}/`)).text()).match(/[a-f0-9]{32,}/)[0];
  await until(async () => (await get('/api/state')).changes?.length, 'the first scan');
});
after(async () => {
  srv.kill('SIGTERM');
  await new Promise((r) => { srv.once('exit', r); setTimeout(() => { srv.kill('SIGKILL'); r(); }, 9000).unref(); });
  fs.rmSync(base, { recursive: true, force: true });
});

test('a request with an unusable address is refused, the server goes on', async () => {
  const status = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '//' }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject));
  assert.equal(status, 400);
  assert.equal((await get('/api/projects')).projects.length, 1);
});

test('a request body may be cut anywhere, also within a character', async () => {
  const body = Buffer.from(JSON.stringify({ name: 'gruen', mode: 'idea', goal: 'grün', body: '# Proposal\n\n## Why\n\ngrün\n' }));
  await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/api/backlog/add', method: 'POST', headers: { 'x-osd-token': token, 'content-length': body.length } }, (x) => { x.resume(); x.on('end', resolve); }).on('error', reject);
    const at = body.indexOf(0xc3) + 1;
    r.write(body.subarray(0, at)); setTimeout(() => r.end(body.subarray(at)), 150);
  });
  const text = fs.readFileSync(path.join(root, 'openspec', 'backlog', 'gruen.md'), 'utf8');
  assert.ok(text.includes('grün') && !text.includes('\ufffd'), text);
});

test('tickets saved at the same time all get their row', async () => {
  const names = ['at-once-a', 'at-once-b', 'at-once-c', 'at-once-d'];
  const all = await Promise.all(names.map((name) => post('/api/backlog/add', { name, mode: 'roadmap', goal: name, area: 'core', milestone: 'M1' })));
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200], JSON.stringify(all));
  const md = fs.readFileSync(roadmap, 'utf8');
  for (const n of names) assert.ok(md.includes(`\`${n}\``), md);
  assert.equal(new Set(all.map((r) => r.order)).size, 4);
  assert.deepEqual(fs.readdirSync(path.dirname(roadmap)).filter((f) => f.endsWith('.tmp')), []);
  assert.equal((await post('/api/backlog/add', { name: names[0], mode: 'roadmap', goal: 'again', milestone: 'M1' })).status, 409, 'saved a moment ago');
});

test('a move that does not say where to changes nothing', async () => {
  const was = fs.readFileSync(roadmap, 'utf8');
  assert.equal((await post('/api/roadmap/move', { change: 'one' })).status, 400);
  assert.equal(fs.readFileSync(roadmap, 'utf8'), was);
});

test('a session record of an earlier process with the same number is no running session', async () => {
  const ids = (await get('/api/agent')).sessions.map((x) => x.sessionId.slice(-1)).sort();
  assert.deepEqual(ids, ['1', '3']);
});

test('what Claude says arrives whole, and a session that is ending refuses a message instead of losing it', async () => {
  const { id: job } = await post('/api/agent/start', { change: 'one', force: true });
  assert.ok(job, 'started');
  const view = async () => (await get('/api/agent')).jobs.find((j) => j.id === job);
  const text = await until(async () => (await view())?.log.find((l) => l.kind === 'text')?.text, 'the answer');
  assert.equal(text, 'grün');
  await until(async () => (await view()).status === 'idle', 'its end of turn');
  await post('/api/agent/control', { job, action: 'end' });
  const r = await post('/api/agent/message', { job, text: 'one more thing' });
  assert.equal(r.status, 409);
  assert.match(r.error, /ending/);
});

test('a ticket is in progress from its Started line on, before a task is ticked, and its history has every step', async () => {
  const step = async (text, status) => {
    put('app/openspec/changes/one/tasks.md', text);
    await until(async () => (await get('/api/state')).changes.find((c) => c.name === 'one')?.status === status, status);
  };
  put('app/openspec/changes/one/proposal.md', '## Why\n\nOne.\n');
  await step('# Tasks\n\n- [ ] 1.1 Only task\n', 'specified');
  await step('# Tasks\n\nStarted:\n\n- [ ] 1.1 Only task, not started: no time\n', 'specified');
  await step('# Tasks\n\nStarted: 2026-12-24 17:45\n\n- [ ] 1.1 Only task\n', 'in-progress');
  await step('# Tasks\n\nStarted: 2026-12-24 17:45\n\n- [x] 1.1 Only task\n', 'complete');
  const steps = (await get('/api/timeline')).transitions.filter((x) => x.change === 'one').map((x) => x.to);
  assert.deepEqual(steps.slice(-3), ['specified', 'in-progress', 'complete']);
});

test('a ticket done in a worktree has every step in the project too, but none it has not reached there', async () => {
  const { createHash } = await import('node:crypto');
  const ev = (change, ...to) => to.map((x, i) => ({ t: Date.UTC(2026, 11, 1, 10, i), change, kind: 'status', to: x }));
  const file = (wt) => `state/openspec-dashboard/m1-${createHash('sha256').update(wt).digest('hex').slice(0, 8)}.json`;
  put(file(path.join(`${root}.worktrees`, 'm1')), JSON.stringify({ events: [...ev('there', 'specified', 'in-progress', 'complete', 'archived'), ...ev('two', 'specified', 'in-progress')] }));
  put(file('/another/app.worktrees/m1'), JSON.stringify({ events: ev('there', 'proposed') }));
  put('app/openspec/changes/archive/2026-12-01-there/tasks.md', '- [x] 1.1 A\n');
  await until(async () => (await get('/api/state')).changes.find((c) => c.name === 'there')?.status === 'archived', 'archived');
  const steps = async (name) => (await get('/api/timeline')).transitions.filter((x) => x.change === name).map((x) => x.to);
  assert.deepEqual(await steps('there'), ['specified', 'in-progress', 'complete', 'archived']);
  assert.ok(!(await steps('two')).some((x) => x !== 'proposed'));
});

test('a session tagged for a job beside the main one says so in the session list', async () => {
  const session = '11111111-2222-4333-8444-000000000001', of = async () => (await get('/api/agent')).sessions.find((x) => x.sessionId === session);
  assert.equal((await post('/api/agent/tag', { session })).status, 400);
  assert.equal((await post('/api/agent/tag', { session, side: 'Set up mini' })).status, 200);
  const x = await of(); assert.equal(x.side, 'Set up mini'); assert.equal(x.milestone, undefined);
  assert.equal((await post('/api/agent/tag', { session, milestone: 'M1', title: 'First' })).status, 200);
  const y = await of(); assert.equal(y.side, undefined); assert.equal(y.milestone, 'M1');
});

test('what the sessions did is read from the session records, also those of a worktree', async () => {
  const from = Date.now() - 3600e3, at = (s) => new Date(from + s * 1000).toISOString();
  const rec = [{ type: 'assistant', timestamp: at(0), message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'cargo test' } }] } }, { type: 'user', timestamp: at(60), message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'test result: ok. finished in 60.00s' }] } }];
  put(`claude-dir/projects/${`${root}.worktrees/m1.1`.replace(/[^a-zA-Z0-9]/g, '-')}/11111111-2222-4333-8444-00000000000a.jsonl`, rec.map((x) => `${JSON.stringify(x)}\n`).join(''));
  execFileSync('git', ['init', '-q', root]);
  const got = await until(() => get('/api/tests').then((o) => (o.reading ? null : o)), 'the reader');
  // asked again: the git folder is known by now
  assert.deepEqual((await get('/api/tests')).runs, got.runs);
  assert.equal(got.error, null);
  assert.deepEqual(got.runs.map((r) => [r.cmd, r.t1 - r.t0, r.wt]), [['cargo test', 60000, 'm1-1']]);
  assert.deepEqual(got.parts.map((p) => [p.k, p.wt]), [['test', 'm1-1']]);
});

test('the code statistics know Blood-Lang and its test files', async () => {
  execFileSync('git', ['-C', root, 'init', '-q']);
  put('app/src/core/color.blood', 'pub fn one() -> i32 { 1 }\n\nfn two() -> i32 { 2 }\n');
  put('app/src/core/color_tests.blood', 'test "one" { assert one() == 1 }\n');
  const r = await get('/api/code');
  assert.deepEqual([r.langs, r.kinds.code, r.kinds.tests, r.largest], [{ 'Blood (Lang)': 3 }, 2, 1, [{ file: 'src/core/color.blood', lines: 2 }]]);
});

test('the fonts come from the dashboard itself, and only they from that folder', async () => {
  const of = async (p) => { const r = await fetch(`http://127.0.0.1:${port}${p}`); await r.arrayBuffer(); return [r.status, r.headers.get('content-type')]; };
  assert.deepEqual(await of('/fonts/fonts.css'), [200, 'text/css; charset=utf-8']);
  assert.deepEqual(await of('/fonts/VT323-latin.woff2'), [200, 'font/woff2']);
  assert.equal((await of('/fonts/none.woff2'))[0], 404);
  for (const p of ['/fonts/..%2fserver.mjs', '/fonts/LICENSES.txt']) assert.notEqual((await of(p))[1], 'font/woff2', p);
});
