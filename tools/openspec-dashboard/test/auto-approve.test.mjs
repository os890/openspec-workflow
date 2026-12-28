// node --test test/  (a staging branch with only .md files in openspec/ needs no review by hand; throwaway repositories)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as review from '../review.mjs';

const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-auto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'config', 'user.name', 't'); git(dir, 'config', 'user.email', 't@example.invalid');
  put(dir, { 'code.js': '1', 'openspec/roadmap.md': 'a' });
  git(dir, 'switch', '-q', '-c', 'staging');
  return dir;
}
function put(dir, files) {
  for (const [f, text] of Object.entries(files)) {
    if (text === null) { fs.rmSync(path.join(dir, f)); continue; }
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text);
  }
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'x');
}
const auto = async (dir) => { const b = (await review.status(dir)).branches.find((x) => x.name === 'staging'); return review.autoApprove(dir, b); };

test('plans, decisions and specs are approved and merged by themselves', async (t) => {
  const dir = repo(t);
  put(dir, { 'openspec/roadmap.md': 'b', 'openspec/decisions/M1.md': 'x' });
  const out = await auto(dir);
  assert.equal(git(dir, 'rev-parse', 'main'), out.merge);
  assert.match(git(dir, 'show', 'main:openspec/reviews/staging.md'), /only \.md files in openspec\//);
  assert.equal(await auto(dir), null, 'nothing left to approve');
});

test('anything else waits for the review', async (t) => {
  for (const files of [{ 'code.js': '2', 'openspec/roadmap.md': 'b' }, { 'README.md': 'x' }, { 'openspec/config.yaml': 'x' }, { 'code.js': null, 'openspec/code.md': '1' }]) {
    const dir = repo(t), main = git(dir, 'rev-parse', 'main');
    put(dir, files);
    assert.equal(await auto(dir), null, JSON.stringify(files));
    put(dir, { 'openspec/roadmap.md': 'c' }); // a later commit with only .md files does not take the others along
    assert.equal(await auto(dir), null, JSON.stringify(files));
    assert.equal(git(dir, 'rev-parse', 'main'), main);
  }
});

test('what the user sent back stays with the user', async (t) => {
  const dir = repo(t);
  put(dir, { 'openspec/roadmap.md': 'b' });
  await review.decide(dir, { branch: 'staging', head: git(dir, 'rev-parse', 'staging'), decision: 'reject', reason: 'no', by: 't' });
  assert.equal(await auto(dir), null);
  put(dir, { 'openspec/roadmap.md': 'c' });
  assert.equal(await auto(dir), null, 'its rework, too');
});
