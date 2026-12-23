// node --test test/  (local CI: throwaway repositories with a made-up gate; nothing leaves the temp folder)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ci from '../ci.mjs';
import * as review from '../review.mjs';

const G = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main'];
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...G, ...a], { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// a repository whose gate reads the file "result": "ok", "fail <test>" (prints a failure, exits 1) or "slow-fail <test>"
// (prints the failure after a second, then waits long)
const bases = [];
after(() => { for (const b of bases) fs.rmSync(b, { recursive: true, force: true }); });
function repo(extra = '') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-ci-'));
  bases.push(base);
  const dir = path.join(base, 'proj');
  fs.mkdirSync(path.join(dir, 'openspec'), { recursive: true });
  git(base, 'init', '-q', dir);
  git(dir, 'config', 'user.name', 't'); git(dir, 'config', 'user.email', 't@example.invalid');
  fs.writeFileSync(path.join(dir, 'gate.sh'), [
    'r=$(cat result)',
    'case "$r" in',
    '  ok) echo "all green"; exit 0 ;;',
    '  fail\\ *) echo "test ${r#fail } ... FAILED"; echo "test result: FAILED. 1 failed"; exit 1 ;;',
    '  slow-fail\\ *) sleep 1; echo "test ${r#slow-fail } ... FAILED"; sleep 20; exit 1 ;;',
    'esac',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'openspec', 'config.yaml'), `schema: spec-driven\nlocalCi:\n  precheck: test -f gate.sh\n  gate: sh gate.sh   # the full gate\n${extra}`);
  return { base, dir };
}
function commit(dir, result, msg) {
  fs.writeFileSync(path.join(dir, 'result'), result);
  fs.writeFileSync(path.join(dir, 'msg'), msg);
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', msg);
  return git(dir, 'rev-parse', 'HEAD');
}
// a commit on local-ci (what an approval makes), without a checkout of it
function onLocalCi(dir, result, msg) {
  git(dir, 'checkout', '-q', 'local-ci');
  const h = commit(dir, result, msg);
  git(dir, 'checkout', '-q', 'main');
  return h;
}
async function until(c, pred, ms = 15000) {
  const t0 = Date.now();
  for (;;) {
    const s = await c.status();
    if (pred(s)) return s;
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${JSON.stringify(s.runs.map((r) => [r.id, r.state, r.heldBy]))}`);
    await sleep(100);
  }
}
const runOf = (s, id) => s.runs.find((r) => r.id === id);

test('the localCi block of openspec/config.yaml', () => {
  const { dir } = repo('  requires: cargo, pnpm podman\n  parallel: yes\n  timeoutMin: 30\nrules:\n  x: y\n');
  assert.deepEqual(ci.config(dir), { gate: 'sh gate.sh', precheck: 'test -f gate.sh', requires: ['cargo', 'pnpm', 'podman'], parallel: true, timeoutMin: 30 });
  fs.writeFileSync(path.join(dir, 'openspec', 'config.yaml'), 'schema: spec-driven\nrules:\n  gate: no\n');
  assert.equal(ci.config(dir), null);
});

test('failure lines and their signature leave out what changes from run to run', () => {
  assert.ok(ci.isFailLine('test files::copies_a_link ... FAILED'));
  assert.ok(ci.isFailLine("thread 'main' panicked at src/lib.rs:12:5:"));
  assert.ok(ci.isFailLine('  ✘  3 [chromium] › e2e/files.e2e.ts:41:3 › copies (2.1s)'));
  assert.ok(!ci.isFailLine('test files::copies_a_link ... ok'));
  assert.equal(ci.normalise("thread 'main' panicked at src/lib.rs:12:5: left 3"), ci.normalise("thread 'main' panicked at src/lib.rs:14:9: left 3"));
  assert.equal(ci.normalise('✘ e2e/a.e2e.ts:4:1 › x (2.1s) /private/tmp/abc123/f'), ci.normalise('✘ e2e/a.e2e.ts:4:1 › x (3.9s) /tmp/zz9/f'));
  assert.ok(!ci.isSpecific(ci.normalise('test result: FAILED. 1 passed; 2 failed')));
  assert.ok(ci.isSpecific(ci.normalise('test a::b ... FAILED')));
});

test('a green run moves exactly its revision into main; the next revision gets its own run', async () => {
  const { dir } = repo();
  commit(dir, 'ok', 'start');
  await ci.ensureBranch(dir);
  const c = ci.create(dir);
  try {
    const a = onLocalCi(dir, 'ok', 'M1');
    const b = onLocalCi(dir, 'ok', 'M2');
    await c.enqueue({ rev: a, milestones: ['M1'] });
    await c.enqueue({ rev: b, milestones: ['M2'] });
    const s = await until(c, (x) => x.runs.length === 2 && x.runs.every((r) => r.state === 'green' && r.merged));
    assert.deepEqual(s.runs.map((r) => r.merged.commit).reverse(), [a, b]);
    assert.equal(git(dir, 'rev-parse', 'main'), b);
    assert.ok(fs.existsSync(ci.worktreeDir(dir, 'local')), 'the run had a worktree of its own');
    assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'the checkout stayed where it was');
  } finally { c.close(); }
});

test('red: what comes after waits; the fix milestone brings everything into one run, and into main', async () => {
  const { dir } = repo();
  commit(dir, 'ok', 'start');
  await ci.ensureBranch(dir);
  const c = ci.create(dir);
  try {
    const m2 = onLocalCi(dir, 'fail a::b', 'M2');
    await c.enqueue({ rev: m2, milestones: ['M2'] });
    let s = await until(c, (x) => runOf(x, 1)?.state === 'red');
    assert.equal(git(dir, 'rev-parse', 'main') === m2, false, 'a red revision stays out of main');
    const report = fs.readFileSync(runOf(s, 1).report, 'utf8');
    assert.match(report, /test a::b \.\.\. FAILED/);
    const m3 = onLocalCi(dir, 'fail a::b', 'M3');
    await c.enqueue({ rev: m3, milestones: ['M3'] });
    s = await until(c, (x) => runOf(x, 2)?.state === 'held');
    assert.equal(runOf(s, 2).heldBy, 1);
    await c.action({ action: 'fix', id: 1, fix: 'M2.1' });
    const fix = onLocalCi(dir, 'ok', 'M2.1');
    // a merge into staging-m2.1 without the skill's message: the branch still names the fix milestone
    await c.enqueue({ rev: fix, milestones: [], branch: 'staging-m2.1' });
    s = await until(c, (x) => runOf(x, 3)?.state === 'green' && runOf(x, 3).merged);
    assert.equal(runOf(s, 3).kind, 'fix');
    assert.equal(runOf(s, 2).state, 'superseded', 'the held revision runs in the fix run');
    assert.equal(git(dir, 'rev-parse', 'main'), fix);
  } finally { c.close(); }
});

test('the same failure again is linked to the open follow-up, not a second one', async () => {
  const { dir } = repo();
  commit(dir, 'ok', 'start');
  await ci.ensureBranch(dir);
  const c = ci.create(dir);
  try {
    await c.enqueue({ rev: onLocalCi(dir, 'fail a::b', 'M2'), milestones: ['M2'] });
    await until(c, (x) => runOf(x, 1)?.state === 'red');
    await c.enqueue({ rev: onLocalCi(dir, 'fail a::b', 'M3'), milestones: ['M3'] });
    await until(c, (x) => runOf(x, 2)?.state === 'held');
    // started on purpose (run anyway), it fails the same way: no own follow-up
    await c.action({ action: 'run-anyway', id: 2 });
    const s = await until(c, (x) => runOf(x, 2)?.state === 'red');
    assert.equal(runOf(s, 2).duplicateOf, 1);
  } finally { c.close(); }
});

test('in parallel, a run that shows the failure of a red revision it contains is stopped early and waits', async () => {
  const { dir } = repo('  parallel: true\n');
  commit(dir, 'ok', 'start');
  await ci.ensureBranch(dir);
  // a second runner (stands in for a build Mac): the same shell, in a worktree of its own
  const remote = async ({ root, run, cfg, write, entry }) => {
    const wd = await ci.worktree(root, 'remote', run.rev, write);
    const code = await ci.shell(cfg.gate, wd, write, entry, 60000);
    return { code, runner: 'remote', host: 'stand-in', ...(code ? { failedPhase: 'gate' } : {}) };
  };
  const c = ci.create(dir, { remote });
  try {
    await c.action({ action: 'remote', on: true });
    const m2 = onLocalCi(dir, 'fail a::b', 'M2');
    const m3 = onLocalCi(dir, 'slow-fail a::b', 'M3');
    await c.enqueue({ rev: m2, milestones: ['M2'] });
    await c.enqueue({ rev: m3, milestones: ['M3'] });
    await until(c, (x) => x.runs.filter((r) => r.state === 'running').length === 2, 5000);
    const t0 = Date.now();
    const s = await until(c, (x) => runOf(x, 1)?.state === 'red' && runOf(x, 2)?.state === 'held', 12000);
    assert.ok(Date.now() - t0 < 10000, 'stopped long before its 20 s');
    assert.equal(runOf(s, 2).heldBy, 1);
    assert.match(runOf(s, 2).stopReason, /known failure of run #1/);
  } finally { c.close(); }
});

test('remote on without a build Mac: the run falls back to this computer and the board warns', async () => {
  const { dir } = repo();
  commit(dir, 'ok', 'start');
  await ci.ensureBranch(dir);
  const c = ci.create(dir, { remote: async () => ({ fallback: 'no build Mac is reachable' }) });
  try {
    await c.action({ action: 'remote', on: true });
    await c.enqueue({ rev: onLocalCi(dir, 'ok', 'M1'), milestones: ['M1'] });
    const s = await until(c, (x) => runOf(x, 1)?.state === 'green');
    assert.equal(runOf(s, 1).runner, 'local');
    assert.equal(runOf(s, 1).fallback, 'no build Mac is reachable');
    assert.equal(s.remoteWarn.why, 'no build Mac is reachable');
  } finally { c.close(); }
});

test('with local CI, an approval merges the reviewed staging into local-ci and main stays', async () => {
  const { dir } = repo();
  const start = commit(dir, 'ok', 'start');
  await ci.ensureBranch(dir);
  git(dir, 'checkout', '-q', '-b', 'milestone/m1');
  commit(dir, 'ok', 'a ticket');
  git(dir, 'checkout', '-q', '-b', 'staging', 'main');
  git(dir, 'merge', '-q', '--no-ff', 'milestone/m1', '-m', 'Milestone M1 "One" → staging');
  git(dir, 'checkout', '-q', 'main');
  const st = await review.status(dir, { target: ci.BRANCH });
  assert.deepEqual(st.branches.map((b) => [b.name, b.milestones, b.state]), [['staging', ['M1'], 'in-review']]);
  const v = await review.view(dir, 'staging', { target: ci.BRANCH });
  assert.equal(v.main, 'local-ci');
  const out = await review.decide(dir, { branch: 'staging', head: v.head, decision: 'approve', by: 'r', target: ci.BRANCH });
  assert.deepEqual(out.milestones, ['M1']);
  assert.equal(git(dir, 'rev-parse', 'local-ci'), out.merge);
  assert.equal(git(dir, 'rev-parse', 'main'), start, 'main waits for the full gate');
  assert.match(git(dir, 'log', '-1', '--format=%s', 'local-ci'), /merge staging into local-ci/);
});

test('every run has a temp folder of its own and says which run and runner it is', async () => {
  const { dir } = repo();
  fs.writeFileSync(path.join(dir, 'openspec', 'config.yaml'), 'localCi:\n  gate: test -d "$TMPDIR" && test "$OPENSPEC_CI_SLOT" = local && test "$OPENSPEC_CI_RUN" = 1 && echo "$TMPDIR" > "$TMPDIR/../seen-$OPENSPEC_CI_RUN"\n');
  commit(dir, 'ok', 'start');
  await ci.ensureBranch(dir);
  const c = ci.create(dir);
  try {
    await c.enqueue({ rev: onLocalCi(dir, 'ok', 'M1'), milestones: ['M1'] });
    const s = await until(c, (x) => ['green', 'red'].includes(runOf(x, 1)?.state));
    assert.equal(runOf(s, 1).state, 'green');
    const seen = fs.readFileSync(path.join(os.tmpdir(), 'seen-1'), 'utf8').trim();
    assert.ok(!fs.existsSync(seen), 'the temp folder is gone after the run');
    fs.rmSync(path.join(os.tmpdir(), 'seen-1'), { force: true });
  } finally { c.close(); }
});
