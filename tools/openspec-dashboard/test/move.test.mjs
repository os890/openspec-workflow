// node --test test/  (moving a project to another folder; throwaway repositories and a dashboard of its own)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import * as mover from '../move.mjs';

const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
function setup(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'osd-move-'))), root = path.join(base, 'a', 'app');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'openspec'), { recursive: true }); fs.mkdirSync(path.join(base, 'b')); fs.mkdirSync(path.join(base, 'home'));
  git(root, 'init', '-q', '-b', 'main'); git(root, 'config', 'user.name', 't'); git(root, 'config', 'user.email', 't@example.invalid');
  fs.writeFileSync(path.join(root, 'openspec', 'config.yaml'), 'schema: spec-driven\nlocalCi:\n  gate: true\n');
  fs.writeFileSync(path.join(root, 'openspec', 'roadmap.md'), '# Roadmap\n\n## Milestones\n\n- **M1 "One"** (1; in progress): x\n\n| # | Change | Depends on | Area | Goal |\n|---|---|---|---|---|\n| 1 | `one` | — | core | One |\n');
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'start');
  const wt = `${root}.worktrees/m1`;
  git(root, 'worktree', 'add', '-q', '-b', 'milestone/m1', wt);
  const own = path.join(root, '.git', 'openspec-dashboard'); fs.mkdirSync(own);
  fs.writeFileSync(path.join(own, 'parallel.json'), JSON.stringify({ lines: [{ milestone: 'M1', dir: wt, branch: 'milestone/m1', others: [] }] }));
  fs.writeFileSync(path.join(own, 'ci.json'), JSON.stringify({ runs: [{ id: 1, state: 'green', rev: git(root, 'rev-parse', 'HEAD'), milestones: [], log: path.join(own, 'ci', 'run-1.log'), subject: `not a path: ${root}` }], nextId: 2, fixes: {} }));
  return { base, root, wt };
}

test('the folders move, worktrees keep working, stored paths follow', (t) => {
  const { base, root } = setup(t);
  const plan = mover.plan(root, path.join(base, 'b')), to = path.join(base, 'b', 'app');
  assert.equal(plan.to, to, 'an existing folder: into it');
  assert.deepEqual(mover.run(plan), []);
  assert.ok(!fs.existsSync(root) && !fs.existsSync(`${root}.worktrees`));
  assert.equal(git(`${to}.worktrees/m1`, 'status', '--porcelain'), '');
  assert.ok(git(to, 'worktree', 'list').includes(`${to}.worktrees/m1 `));
  const own = path.join(to, '.git', 'openspec-dashboard'), read = (f) => JSON.parse(fs.readFileSync(path.join(own, f), 'utf8'));
  assert.equal(read('parallel.json').lines[0].dir, `${to}.worktrees/m1`);
  assert.equal(read('ci.json').runs[0].log, path.join(own, 'ci', 'run-1.log'));
  assert.equal(read('ci.json').runs[0].subject, `not a path: ${root}`);
});
test('what cannot be moved says why, and nothing changes', (t) => {
  const { base, root } = setup(t), no = (to, why) => assert.throws(() => mover.plan(root, to), why);
  no('', /whole path/); no('b/app', /whole path/); no(root, /where it is already/);
  no(path.join(root, 'openspec', 'x'), /inside/); no(path.join(`${root}.worktrees`, 'x'), /inside/); no(path.join(base, 'none', 'app'), /does not exist/);
  fs.mkdirSync(path.join(base, 'b', 'app')); no(path.join(base, 'b'), /exists already/);
  fs.mkdirSync(path.join(base, 'b', 'other.worktrees')); no(path.join(base, 'b', 'other'), /other\.worktrees exists already/);
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(mover.pathAfter('/x/app2/f', [['/x/app', '/y/app']]), '/x/app2/f');
});

test('the dashboard goes on with it: same id and history, also after a restart with the old folder', async (t) => {
  const { base, root } = setup(t), state = path.join(base, 'state', 'openspec-dashboard');
  const port = await new Promise((r) => { const n = net.createServer().listen(0, '127.0.0.1', () => { const p = n.address().port; n.close(() => r(p)); }); });
  const url = `http://127.0.0.1:${port}`; let srv, token;
  const until = async (f) => { let last; for (let i = 0; i < 300; i++) { const v = await f().catch((e) => { last = e; return null; }); if (v) return v; await new Promise((r) => setTimeout(r, 150)); } throw last ?? new Error('timed out'); };
  const start = async () => {
    srv = spawn(process.execPath, [new URL('../server.mjs', import.meta.url).pathname, '--agent', `--project=${root}`, `--port=${port}`, '--no-cli', '--no-open'], { cwd: base, env: { ...process.env, HOME: path.join(base, 'home'), XDG_STATE_HOME: path.dirname(state), OPENSPEC_DASHBOARD_CLAUDE_DIR: path.join(base, 'cl') }, stdio: 'ignore' });
    token = await until(async () => (await (await fetch(`${url}/`)).text()).match(/[a-f0-9]{32,}/)?.[0]);
  };
  const stop = () => new Promise((r) => { if (srv.exitCode !== null || srv.signalCode) return r(); srv.once('exit', r); srv.kill('SIGTERM'); setTimeout(() => srv.kill('SIGKILL'), 9000).unref(); });
  const ready = () => until(async () => { const l = (await (await fetch(`${url}/api/projects`)).json()).projects; return l.length === 2 && l.every((p) => !p.loading) && l; });
  const move = async (body) => { const r = await fetch(`${url}/api/project`, { method: 'POST', headers: { 'x-osd-token': token }, body: JSON.stringify({ action: 'move', project: 'app', ...body }) }); return { status: r.status, ...(await r.json()) }; };
  // a git command of the dashboard may look like a program that uses the folder for a moment
  const moved = (body) => until(async () => { const r = await move(body); if (r.status !== 200) throw new Error(r.error); return r; });
  const histories = () => fs.readdirSync(state).filter((f) => /^app-/.test(f));
  const eventsOf = (f) => JSON.parse(fs.readFileSync(path.join(state, f), 'utf8')).events;
  try {
    await start(); await ready();
    const to = path.join(base, 'b', 'app');
    assert.equal((await move({ to: path.join(base, 'none', 'app') })).status, 409);
    const used = spawn('/bin/sh', ['-c', 'while :; do sleep 0.2; done', path.join(root, 'x')], { stdio: 'ignore' }); t.after(() => used.kill('SIGKILL'));
    await new Promise((r) => setTimeout(r, 200));
    assert.match(await until(async () => { const { error } = await move({ to, check: true }); return !/is busy/.test(error) && error; }), /A program runs from it/);
    used.kill('SIGKILL'); await new Promise((r) => used.once('exit', r));
    assert.equal((await moved({ to, check: true })).worktrees, true);
    assert.ok(fs.existsSync(root), 'check: nothing moved');
    const before = histories(), events = eventsOf(before[0]);
    const out = await moved({ to });
    assert.deepEqual([out.project, out.problems], ['app', []]);
    assert.deepEqual((await ready()).map((p) => [p.id, p.root, p.worktreeOf ?? null]), [['app', to, null], ['app--m1', `${to}.worktrees/m1`, 'app']]);
    assert.equal(histories().length, 1); assert.notEqual(histories()[0], before[0]);
    assert.deepEqual(eventsOf(histories()[0]).slice(0, events.length), events);
    await stop(); await start();
    assert.deepEqual((await ready()).map((p) => [p.id, p.root]), [['app', to], ['app--m1', `${to}.worktrees/m1`]]);
    // a new name: a new id, as after a restart
    const renamed = path.join(base, 'b', 'shop');
    assert.equal((await moved({ to: renamed })).project, 'shop');
    assert.deepEqual((await ready()).map((p) => [p.id, p.label]), [['shop', 'shop'], ['shop--m1', 'shop · M1']]);
    await stop(); await start();
    assert.deepEqual((await ready()).map((p) => p.root), [renamed, `${renamed}.worktrees/m1`]);
  } finally { await stop(); }
});
