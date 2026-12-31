// node --test test/  (a git that is stopped, or says nothing, is no answer: nothing is taken for true, nothing is written
// to the wrong place). A fake git comes first on the PATH; it does what the file "mode" says for the commands it names
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'osd-git-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));
const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const mode = path.join(base, 'mode'), bin = path.join(base, 'bin');
fs.mkdirSync(bin);
// mode: "<kill|empty> <part of the command line>"
fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
if [ -f '${mode}' ]; then
  read -r how what < '${mode}'
  case "$*" in *"$what"*) echo x >> '${base}/hits'; [ "$how" = kill ] && kill -9 $$; exit 0 ;; esac
fi
exec '${real}' "$@"
`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`; // before the modules read it
const ci = await import('../ci.mjs'), review = await import('../review.mjs'), parallel = await import('../parallel.mjs');

const broken = async (how, what, fn) => {
  fs.rmSync(path.join(base, 'hits'), { force: true }); fs.writeFileSync(mode, `${how} ${what}\n`);
  try { return await fn(); } finally { fs.rmSync(mode); assert.ok(fs.existsSync(path.join(base, 'hits')), `the fake git was asked: ${what}`); }
};
const git = (dir, ...a) => execFileSync(real, ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const put = (dir, file, text, msg = file) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); git(dir, 'add', file); git(dir, 'commit', '-q', '-m', msg); return git(dir, 'rev-parse', 'HEAD'); };
let n = 0;
function repo() {
  const dir = path.join(base, `r${++n}`, 'app');
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q'); git(dir, 'config', 'user.name', 't'); git(dir, 'config', 'user.email', 't@example.invalid');
  put(dir, 'openspec/config.yaml', 'localCi:\n  gate: test "$(cat result)" = ok\n'); put(dir, 'result', 'ok');
  return dir;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (c, pred, ms = 20000) => { for (const t0 = Date.now(); ;) { const s = await c.status(); if (pred(s)) return s; if (Date.now() - t0 > ms) throw new Error(JSON.stringify(s.runs)); await sleep(50); } };
const strays = (dir) => git(dir, 'status', '--porcelain');
const onLocalCi = (dir, file, text) => { git(dir, 'checkout', '-q', 'local-ci'); const h = put(dir, file, text); git(dir, 'checkout', '-q', 'main'); return h; };

for (const how of ['kill', 'empty']) test(`the state is not looked for in the project's folder (${how}), and the next round goes on`, async () => {
  const dir = repo(); await ci.ensureBranch(dir);
  const rev = onLocalCi(dir, 'code', 'x'), logs = [];
  await broken(how, '--git-common-dir', async () => {
    await assert.rejects(ci.loadState(dir), /did not answer/);
    await assert.rejects(review.comment(dir, { branch: 'staging', op: 'add', path: 'a', text: 'b' }), how === 'kill' ? /was stopped \(SIGKILL\)/ : /did not answer/);
    await assert.rejects(parallel.create(dir, {}, { milestone: 'M1' }), /did not answer/);
  });
  assert.ok(!fs.existsSync(parallel.dirFor(dir, 'M1')), 'no worktree without a record');
  const c = ci.create(dir, { log: (m) => logs.push(m), pollMs: 100 });
  try {
    await broken(how, '--git-common-dir', async () => { while (logs.length < 2) await sleep(20); });
    assert.match(logs[0], /did not answer/);
    assert.equal(strays(dir), ''); assert.ok(!fs.existsSync(path.join(dir, 'openspec-dashboard')));
    await c.enqueue({ rev, milestones: ['M1'] });
    await until(c, (s) => s.runs[0]?.merged);
    assert.equal(git(dir, 'rev-parse', 'main'), rev);
    // a state that could not be read is not written over with an empty one
    const file = path.join(dir, '.git', 'openspec-dashboard', 'ci.json'), was = fs.readFileSync(file, 'utf8');
    await broken(how, '--git-common-dir', () => assert.rejects(c.action({ action: 'remote', on: true })));
    assert.equal(fs.readFileSync(file, 'utf8'), was);
  } finally { await c.close(); }
  assert.ok(!fs.existsSync(path.join(dir, '.git', 'openspec-dashboard', 'ci.owner')));
});

test('a checkout that was stopped makes no run red, and no other revision is tested in its place', async () => {
  const dir = repo(); await ci.ensureBranch(dir);
  const c = ci.create(dir, { pollMs: 100 });
  try {
    await c.enqueue({ rev: onLocalCi(dir, 'one', '1') });
    await until(c, (s) => s.runs[0]?.merged);
    const bad = onLocalCi(dir, 'result', 'bad'), lock = path.join(git(ci.worktreeDir(dir, 'local'), 'rev-parse', '--git-dir'), 'index.lock');
    await broken('kill', 'checkout --detach', async () => {
      fs.writeFileSync(lock, ''); // what a stopped git leaves
      await c.enqueue({ rev: bad });
      const s = await until(c, (x) => x.runs[0].restarts > 0);
      assert.ok(['queued', 'running'].includes(s.runs[0].state));
    });
    const s = await until(c, (x) => ['red', 'green'].includes(x.runs[0].state));
    assert.deepEqual([s.runs[0].state, s.runs[0].failedPhase], ['red', 'gate'], 'its own gate decided');
  } finally { await c.close(); }
});

test('a git that is stopped does not make a revision "gone"', async () => {
  const dir = repo(); await ci.ensureBranch(dir);
  const c = ci.create(dir, { pollMs: 100 });
  try {
    const rev = onLocalCi(dir, 'one', '1');
    await broken('kill', `${rev}^{commit}`, async () => { await c.enqueue({ rev }); await sleep(600); });
    const s = await until(c, (x) => x.runs[0]?.merged);
    assert.equal(s.runs[0].state, 'green');
  } finally { await c.close(); }
});

test('a conflict check that got no answer is not "no conflicts", and is asked again', async () => {
  const dir = repo();
  git(dir, 'checkout', '-q', '-b', 'staging'); put(dir, 'openspec/plan.md', 'a');
  git(dir, 'checkout', '-q', 'main'); put(dir, 'openspec/plan.md', 'b'); git(dir, 'checkout', '-q', 'staging');
  const branch = async () => (await review.status(dir)).branches[0];
  for (const how of ['kill', 'empty']) await broken(how, 'merge-tree', async () => {
    const b = await branch();
    assert.equal(b.conflicts, null);
    assert.equal((await review.view(dir, 'staging')).conflicts, null);
    assert.equal(await review.autoApprove(dir, b), null, 'and nothing is approved by itself');
  });
  await broken('kill', 'merge-tree', async () => assert.rejects(review.decide(dir, { branch: 'staging', head: git(dir, 'rev-parse', 'staging'), decision: 'approve', by: 'r' }), /git merge-tree: git was stopped/));
  assert.deepEqual((await branch()).conflicts, ['openspec/plan.md']);
});

test('the collision check fails without the list of files, instead of finding nothing', async () => {
  const dir = repo(), state = { milestones: [{ id: 'M1', title: 'One' }], changes: [] };
  await broken('kill', 'ls-files', () => assert.rejects(parallel.check(dir, state, 'M1'), /did not answer/));
  await broken('kill', 'worktree list', () => assert.rejects(parallel.check(dir, state, 'M1'), /did not answer/));
  assert.equal((await parallel.check(dir, state, 'M1')).level, 'none');
});
