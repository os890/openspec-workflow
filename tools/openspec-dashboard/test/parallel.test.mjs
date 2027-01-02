// node --test test/  (▶ next to another line: the collision check)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as parallel from '../parallel.mjs';
import * as review from '../review.mjs';

const bases = [];
after(() => { for (const b of bases) fs.rmSync(b, { recursive: true, force: true }); });
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const put = (dir, file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); git(dir, 'add', file); git(dir, 'commit', '-q', '-m', file); };
const row = (name, milestone, status, order) => ({ name, milestone, status, order, location: status === 'archived' ? 'archive' : 'backlog', context: name, dependsOn: [], softDependsOn: [] });
// M5 is approved into local-ci (it changed copy.rs, main does not have it), M5.1 fixes its gate in a worktree, M6 is
// planned on staging and will change copy.rs
async function setup() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'osd-par-'))); bases.push(base);
  const dir = path.join(base, 'app');
  fs.mkdirSync(dir); git(dir, 'init', '-q'); git(dir, 'config', 'user.name', 't'); git(dir, 'config', 'user.email', 't@example.invalid'); put(dir, 'src/copy.rs', '1'); put(dir, 'openspec/roadmap.md', '`old`');
  git(dir, 'checkout', '-q', '-b', 'staging'); put(dir, 'src/copy.rs', 'M5'); git(dir, 'branch', 'local-ci');
  const wt = (await parallel.create(dir, {}, { milestone: 'M5.1', from: 'local-ci' })).dir; // as 🛠 does
  put(dir, 'openspec/roadmap.md', '`old` `compare`'); put(dir, 'openspec/backlog/compare.md', 'Changes `src/copy.rs`.');
  return { dir, wt, state: { milestones: [{ id: 'M5', title: 'Five' }, { id: 'M6', title: 'Six' }], changes: [row('old', 'M5', 'archived', '1'), row('compare', 'M6', 'proposed', '2')] } };
}
const kinds = (r) => r.causes.map((c) => c.kind);

test('the main folder is free: what is planned there can start, and M5 does not count as a change of M5.1', async () => {
  const { dir, wt, state } = await setup();
  put(wt, 'smoke.mts', 'fix');
  const r = await parallel.check(dir, state, 'M6', { from: 'local-ci' });
  assert.deepEqual([r.running.map((x) => x.milestone), r.mainBusy, kinds(r), r.level, r.from], [['M5.1'], false, [], 'none', 'local-ci']);
});
test('a real collision with the worktree still warns', async () => {
  const { dir, wt, state } = await setup();
  put(wt, 'src/copy.rs', 'fix');
  assert.deepEqual(kinds(await parallel.check(dir, state, 'M6', { from: 'local-ci' })), ['files']);
});
test('a draft that names a Blood-Lang file collides, too', async () => {
  const { dir, wt, state } = await setup();
  put(wt, 'src/turn.blood', 'fix'); put(dir, 'src/turn.blood', '1'); put(dir, 'openspec/backlog/compare.md', 'Changes `turn.blood`.');
  assert.deepEqual(kinds(await parallel.check(dir, state, 'M6', { from: 'local-ci' })), ['files']);
});
test('a line approved into local-ci is not in progress any more, unless its folder has new changes', async () => {
  const { dir, wt, state } = await setup();
  put(wt, 'src/copy.rs', 'fix'); git(dir, 'branch', '-f', 'local-ci', 'milestone/m5.1');
  assert.deepEqual((await parallel.check(dir, state, 'M6', { from: 'local-ci' })).running, []);
  fs.writeFileSync(path.join(wt, 'src/copy.rs'), 'more');
  assert.deepEqual((await parallel.check(dir, state, 'M6', { from: 'local-ci' })).running.map((x) => x.milestone), ['M5.1']);
});
test('the main folder is busy: a worktree needs the planning on the branch it starts from', async () => {
  const { dir, state } = await setup();
  state.changes[0] = { ...row('old', 'M5', 'in-progress', '1'), location: 'backlog' };
  const base = async (from) => (await parallel.check(dir, state, 'M6', { from })).causes.find((c) => c.kind === 'base')?.text ?? null;
  assert.match(await base('local-ci'), /not on local-ci yet.*approve the planning into local-ci first/);
  assert.match(await base(null), /not on main yet.*commit the planning to main first/);
  git(dir, 'branch', '-f', 'local-ci', 'staging');
  assert.equal(await base('local-ci'), null);
});
test('the fix of a red fix goes on in the same worktree, with a branch and a line of its own', async () => {
  const { dir, wt } = await setup();
  put(wt, 'fix.txt', 'fix'); git(wt, 'branch', 'staging-m5.1');
  const next = (o = {}) => parallel.next(dir, { after: 'M5.1', milestone: 'M5.2', from: 'local-ci', ...o });
  assert.equal(await next(), null, 'not approved into local-ci yet');
  git(dir, 'checkout', '-q', 'local-ci'); git(dir, 'merge', '-q', '--no-ff', '-m', 'approve', 'milestone/m5.1'); git(dir, 'checkout', '-q', 'staging');
  fs.writeFileSync(path.join(wt, 'fix.txt'), 'more');
  assert.equal(await next(), null, 'not committed');
  git(wt, 'checkout', 'fix.txt');
  assert.equal(await next({ after: 'M9.1' }), null, 'no such worktree');
  const r = await next();
  assert.deepEqual([r.dir, r.branch, r.line.milestone, r.line.target, r.line.earlier], [wt, 'milestone/m5.2', 'M5.2', 'staging-m5.2', ['M5.1']]);
  assert.equal(git(wt, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', 'local-ci'));
  assert.equal((await parallel.lineOf(wt)).milestone, 'M5.2');
  assert.deepEqual((await parallel.worktrees(dir)).map((w) => [w.milestone, w.branch]), [['M5.2', 'milestone/m5.2']]);
  // in main: the worktree goes, and the branches of both fixes
  put(wt, 'fix2.txt', 'fix'); git(dir, 'branch', '-f', 'main', 'milestone/m5.2');
  await parallel.remove(dir, 'M5.2');
  assert.equal(git(dir, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/milestone/', 'refs/heads/staging-*'), '');
});

test('a worktree without a branch (the copy a review reads) is no parallel milestone, a recorded one stays', async () => {
  const { dir, wt } = await setup();
  git(dir, 'worktree', 'add', '-q', '--detach', path.join(path.dirname(wt), 'review-compare'), 'HEAD');
  git(wt, 'checkout', '-q', '--detach');
  assert.deepEqual((await parallel.worktrees(dir)).map((w) => [w.path, w.milestone]), [[wt, 'M5.1']]);
});
test('a worktree made by hand counts as merged here once its milestone was approved, not with work after that', async () => {
  const { dir } = await setup();
  const wt = path.join(path.dirname(dir), 'by-hand');
  git(dir, 'branch', '-f', 'main', 'staging'); // M5 and the plans are there
  git(dir, 'worktree', 'add', '-q', '-b', 'milestone/m6', wt, 'main');
  const w = async () => (await parallel.worktrees(dir)).find((x) => x.milestone === 'M6');
  assert.equal(await review.mergedHere(dir, await w()), false, 'nothing done, nothing approved');
  put(wt, 'src/copy.rs', 'M6'); git(dir, 'branch', 'staging-m6', 'milestone/m6');
  assert.equal(await review.mergedHere(dir, await w()), false, 'waits for its review');
  await review.decide(dir, { branch: 'staging-m6', head: git(dir, 'rev-parse', 'staging-m6'), decision: 'approve', by: 't', milestones: ['M6'] });
  assert.equal(await review.mergedHere(dir, await w()), true);
  assert.equal(await parallel.isDone(dir, await w(), 'main'), true);
  assert.equal(await review.mergedHere(dir, { ...(await w()), milestone: 'M7' }), false, 'another milestone');
  put(wt, 'src/copy.rs', 'more');
  assert.equal(await review.mergedHere(dir, await w()), false, 'work after the approval');
});
