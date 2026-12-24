// node --test test/  (▶ next to another line: the collision check)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as parallel from '../parallel.mjs';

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
