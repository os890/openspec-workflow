// node --test test/  (a review branch that conflicts with what it is approved into)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as review from '../review.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-conf-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const put = (file, text, msg) => { fs.writeFileSync(path.join(dir, file), text); git('add', file); git('commit', '-q', '-m', msg); };

test('the board and the review name the files in conflict, until they are resolved', async () => {
  git('init', '-q'); git('config', 'user.name', 't'); git('config', 'user.email', 't@example.invalid');
  put('plan ü.md', 'old\n', 'start'); git('branch', 'local-ci');
  git('checkout', '-q', '-b', 'milestone/m5.1'); put('plan ü.md', 'fix\n', 'the fix'); put('code', 'x\n', 'code');
  git('checkout', '-q', '-b', 'staging-m5.1', 'main'); git('merge', '-q', '--no-ff', 'milestone/m5.1', '-m', 'Milestone M5.1 "Fix" → staging-m5.1');
  const opt = { target: 'local-ci' }, conflicts = async () => (await review.status(dir, opt)).branches.map((b) => b.conflicts);
  assert.deepEqual(await conflicts(), [[]]);
  git('checkout', '-q', 'local-ci'); put('plan ü.md', 'new plan\n', 'the plan'); git('checkout', '-q', 'staging-m5.1');
  const tips = git('for-each-ref');
  assert.deepEqual(await conflicts(), [['plan ü.md']]);
  const v = await review.view(dir, 'staging-m5.1', opt);
  assert.deepEqual(v.conflicts, ['plan ü.md']);
  await assert.rejects(review.decide(dir, { branch: 'staging-m5.1', head: v.head, decision: 'approve', by: 'r', ...opt }), /does not merge cleanly/);
  assert.equal(git('for-each-ref'), tips, 'looking changes no branch');
  try { git('merge', '-q', 'local-ci'); } catch { /* the conflict */ }
  fs.writeFileSync(path.join(dir, 'plan ü.md'), 'new plan\nfix\n'); git('add', '.'); git('commit', '-q', '-m', 'Merge local-ci into staging-m5.1');
  const s = (await review.status(dir, opt)).branches[0];
  assert.deepEqual([s.conflicts, s.milestones], [[], ['M5.1']]);
  const out = await review.decide(dir, { branch: 'staging-m5.1', head: s.head, decision: 'approve', by: 'r', ...opt });
  assert.deepEqual([out.milestones, git('rev-parse', 'local-ci')], [['M5.1'], out.merge]);
});

// the page: the functions of index.html, without a browser
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const cut = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const { rvBanner, rvResolveSpec } = new Function('esc', 'AGENT_TOKEN', `${cut('const rvFilesText', 'function rvResolve(')}${cut('function rvBanner', "document.addEventListener('click'")}; return { rvBanner, rvResolveSpec };`)(esc, 't');
const state = (conflicts, more = {}) => ({ milestones: [{ id: 'M5.1', title: 'Gate fix' }], review: { main: 'local-ci', branches: [{ name: 'staging-m5.1', state: 'in-review', milestones: ['M5.1'], ahead: 3, conflicts, project: 'app--m5-1', ...more }] } });

test('the board offers to resolve a conflict before the review', () => {
  assert.ok(!rvBanner(state([])).includes('data-rv-resolve'));
  const h = rvBanner(state(['roadmap.md']));
  assert.match(h, /conflicts with local-ci in 1 file:/);
  assert.match(h, /class="btn primary" type="button" data-rv-resolve="staging-m5.1"/);
});
test('the request goes to the folder the branch is worked on in, with the milestone and the files', () => {
  assert.equal(rvResolveSpec(state([]), 'staging-m5.1'), null);
  assert.deepEqual(rvResolveSpec(state(['a', 'b', 'c', 'd', 'e', 'f', 'g']), 'staging-m5.1'), { project: 'app--m5-1', id: 'M5.1', extra: { branch: 'staging-m5.1', into: 'local-ci', files: 'a, b, c, d, e and 2 more', what: ' of milestone M5.1 "Gate fix"' } });
  assert.deepEqual(rvResolveSpec(state(['a'], { milestones: [] }), 'staging-m5.1').extra.what, '');
});
