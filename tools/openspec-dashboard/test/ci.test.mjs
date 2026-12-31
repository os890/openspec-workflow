// node --test test/  (local CI: throwaway repositories with a made-up gate; nothing leaves the temp folder)
import { test, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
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
    'echo start >> ../../starts',
    'r=$(cat result)',
    'case "$r" in',
    '  ok) echo "all green"; exit 0 ;;',
    '  fail\\ *) echo "test ${r#fail } ... FAILED"; echo "test result: FAILED. 1 failed"; exit 1 ;;',
    '  slow-fail\\ *) sleep 1; echo "test ${r#slow-fail } ... FAILED"; sleep 20; exit 1 ;;',
    '  quiet*) echo "$r"; exit 1 ;;',
    '  slow-ok) sleep 5; echo "all green"; echo done >> ../../done; exit 0 ;;',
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
  } finally { await c.close(); }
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
  } finally { await c.close(); }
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
  } finally { await c.close(); }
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
    await until(c, (x) => x.runs.length === 2 && x.runs.every((r) => r.t0), 5000); // both started (they overlap only briefly)
    const t0 = Date.now();
    const s = await until(c, (x) => runOf(x, 1)?.state === 'red' && runOf(x, 2)?.state === 'held', 12000);
    assert.ok(Date.now() - t0 < 10000, 'stopped long before its 20 s');
    assert.equal(runOf(s, 2).heldBy, 1);
    assert.match(runOf(s, 2).stopReason, /known failure of run #1/);
  } finally { await c.close(); }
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
  } finally { await c.close(); }
});

test('a run uses the gate of its revision, not the one the main folder has just then', async () => {
  const { dir } = repo();
  commit(dir, 'ok', 'start');
  await ci.ensureBranch(dir);
  const f = path.join(dir, 'openspec', 'config.yaml'), was = fs.readFileSync(f, 'utf8');
  git(dir, 'checkout', '-q', 'local-ci');
  fs.writeFileSync(f, was.replace('gate: sh gate.sh', 'gate: echo of-the-revision'));
  const rev = commit(dir, 'fail a::b', 'M1 with another gate');
  git(dir, 'checkout', '-q', 'main');
  assert.equal(fs.readFileSync(f, 'utf8'), was);
  const c = ci.create(dir, { pollMs: 200 });
  try {
    await c.enqueue({ rev, milestones: ['M1'] });
    const r = runOf(await until(c, (x) => ['green', 'red'].includes(runOf(x, 1)?.state)), 1);
    assert.equal(r.state, 'green');
    assert.match(fs.readFileSync(r.log, 'utf8'), /^of-the-revision$/m);
  } finally { await c.close(); }
});
test('a running gate says where it runs: waiting for a build Mac, on it, or here after all', async () => {
  const { dir } = repo();
  commit(dir, 'ok', 'start');
  await ci.ensureBranch(dir);
  let took, lost;
  const c = ci.create(dir, { remote: async ({ entry }) => { await new Promise((r) => { took = r; }); entry.onHost('mini'); await new Promise((r) => { lost = r; }); return { fallback: 'lost mini during the run' }; } });
  try {
    await c.action({ action: 'remote', on: true });
    await c.enqueue({ rev: onLocalCi(dir, 'slow-ok', 'M1'), milestones: ['M1'] });
    const where = (runner, host) => until(c, (x) => ci.gatesRunning(x).some((r) => r.runner === runner && r.host === host));
    await where('remote', null); await until(c, () => took); took();
    await where('remote', 'mini'); lost();
    await where('local', null);
  } finally { await c.close(); }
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
  } finally { await c.close(); }
});

// ---- regressions; each has a repository of its own, so they run at once
const linesOf = (dir, f) => { try { return fs.readFileSync(path.join(dir, '..', f), 'utf8').trim().split('\n').length; } catch { return 0; } };
const stateOf = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, '.git', 'openspec-dashboard', 'ci.json'), 'utf8')); } catch { return { runs: [] }; } };
async function wait(pred, what, ms = 20000) {
  for (const t0 = Date.now(); !(await pred());) { if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`); await sleep(50); }
}
const ended = (r) => ['green', 'red'].includes(r?.state);
async function setup(opts) {
  const { dir } = repo();
  commit(dir, 'ok', 'start');
  await ci.ensureBranch(dir);
  return { dir, c: ci.create(dir, opts) };
}
// a dashboard's scheduler in a process of its own
const CI_URL = new URL('../ci.mjs', import.meta.url).href;
const other = (dir) => spawn(process.execPath, ['--input-type=module', '-e', `const ci = await import(${JSON.stringify(CI_URL)}); ci.create(${JSON.stringify(dir)}, { pollMs: 200 }); setInterval(() => {}, 1000);`], { stdio: 'ignore' });

describe('regressions', { concurrency: 4 }, () => {
  test('a quoted command may have a comment after it', () => {
    const { dir } = repo();
    const gate = (v) => { fs.writeFileSync(path.join(dir, 'openspec', 'config.yaml'), `localCi:\n  gate: ${v}\n`); return ci.config(dir)?.gate; };
    assert.equal(gate('"sh gate.sh --full"   # all of it'), 'sh gate.sh --full');
    assert.equal(gate("'it''s' # x"), "it's");
    assert.equal(gate('"echo \\"a # b\\""'), 'echo "a # b"');
    assert.equal(gate('"a b" && "c d"  # two'), '"a b" && "c d"');
    assert.equal(gate('sh gate.sh # x'), 'sh gate.sh');
  });

  test('a second fix that shows the first failure again is red once, not started over and over', async () => {
    const { dir, c } = await setup({ pollMs: 200 });
    try {
      await c.enqueue({ rev: onLocalCi(dir, 'fail a::b', 'M2'), milestones: ['M2'] });
      await until(c, (x) => runOf(x, 1)?.state === 'red');
      await c.action({ action: 'fix', id: 1, fix: 'M2.1' });
      await c.enqueue({ rev: onLocalCi(dir, 'fail c::d', 'M2.1'), milestones: ['M2.1'] });
      await until(c, (x) => runOf(x, 2)?.state === 'red');
      await c.action({ action: 'fix', id: 2, fix: 'M2.2' });
      await c.enqueue({ rev: onLocalCi(dir, 'fail a::b', 'M2.2'), milestones: ['M2.2'] });
      await until(c, (x) => runOf(x, 3)?.state === 'red');
      await sleep(800);
      assert.equal(linesOf(dir, 'starts'), 3, 'one gate per run');
    } finally { await c.close(); }
  });

  test('green while main has uncommitted changes: it goes into main once main is clean, without any other event', async () => {
    const { dir, c } = await setup({ pollMs: 200 });
    try {
      const rev = onLocalCi(dir, 'ok', 'M1');
      fs.appendFileSync(path.join(dir, 'gate.sh'), '\n# edit\n');
      await c.enqueue({ rev, milestones: ['M1'] });
      await until(c, (x) => runOf(x, 1)?.mergeWait);
      await sleep(600);
      assert.equal((await c.status()).runs[0].merged, undefined);
      git(dir, 'checkout', '--', 'gate.sh');
      await until(c, (x) => runOf(x, 1)?.merged);
      assert.equal(git(dir, 'rev-parse', 'main'), rev);
    } finally { await c.close(); }
  });

  test('run again on a red run: what waits for it waits for the new run, and there is one open red', async () => {
    const { dir, c } = await setup();
    try {
      await c.enqueue({ rev: onLocalCi(dir, 'fail a::b', 'M2'), milestones: ['M2'] });
      await until(c, (x) => runOf(x, 1)?.state === 'red');
      await c.action({ action: 'fix', id: 1, fix: 'M2.1' });
      await c.enqueue({ rev: onLocalCi(dir, 'fail a::b', 'M3'), milestones: ['M3'] });
      await until(c, (x) => runOf(x, 2)?.state === 'held');
      await c.action({ action: 'rerun', id: 1 });
      await until(c, (x) => ended(runOf(x, 3)));
      await sleep(500);
      const s = await c.status();
      assert.equal(runOf(s, 3).state, 'red', 'its own known failure does not stop it early');
      assert.deepEqual([runOf(s, 2).state, runOf(s, 2).heldBy], ['held', 3]);
      assert.equal(linesOf(dir, 'starts'), 2, 'M3 did not run');
      assert.equal(s.runs.filter((r) => r.state === 'red' && !r.dismissed).length, 1);
      assert.equal(s.fixes['M2.1'], 3, 'the fix milestone belongs to the new run');
      await c.enqueue({ rev: onLocalCi(dir, 'ok', 'M2.1'), milestones: ['M2.1'] });
      await until(c, (x) => runOf(x, 4)?.merged);
    } finally { await c.close(); }
  });

  test('run again on a flaky red run: green lets what waits go on', async () => {
    const { dir, c } = await setup();
    try {
      // red the first time, green afterwards
      fs.writeFileSync(path.join(dir, 'openspec', 'config.yaml'), 'localCi:\n  gate: test -f ../../once || { touch ../../once; echo "test a::b ... FAILED"; exit 1; }\n');
      git(dir, 'commit', '-qam', 'gate'); await ci.ensureBranch(dir);
      await c.enqueue({ rev: onLocalCi(dir, 'one', 'M2'), milestones: ['M2'] });
      await until(c, (x) => runOf(x, 1)?.state === 'red');
      const m3 = onLocalCi(dir, 'two', 'M3');
      await c.enqueue({ rev: m3, milestones: ['M3'] });
      await until(c, (x) => runOf(x, 2)?.state === 'held');
      await c.action({ action: 'rerun', id: 1 });
      const s = await until(c, (x) => runOf(x, 2)?.merged);
      assert.equal(runOf(s, 1).resolvedBy, 3);
      assert.ok(runOf(s, 3).t0 < runOf(s, 2).t0, 'the new run came first');
      assert.equal(git(dir, 'rev-parse', 'main'), m3);
    } finally { await c.close(); }
  });

  test('a stopped run can run again', async () => {
    const { dir, c } = await setup();
    try {
      const rev = onLocalCi(dir, 'slow-ok', 'M1');
      await c.enqueue({ rev, milestones: ['M1'] });
      await wait(() => linesOf(dir, 'starts') === 1, 'the gate starts');
      await c.action({ action: 'stop', id: 1 });
      await until(c, (x) => runOf(x, 1)?.state === 'stopped');
      await c.action({ action: 'rerun', id: 1 });
      await assert.rejects(c.action({ action: 'rerun', id: 1 }), { status: 409 });
      await until(c, (x) => runOf(x, 2)?.merged);
      assert.equal(git(dir, 'rev-parse', 'main'), rev);
    } finally { await c.close(); }
  });

  test('two failures without a line that says what failed are not the same one', async () => {
    const { dir, c } = await setup();
    try {
      await c.enqueue({ rev: onLocalCi(dir, 'quiet one', 'M2'), milestones: ['M2'] });
      await until(c, (x) => runOf(x, 1)?.state === 'red');
      await c.action({ action: 'fix', id: 1, fix: 'M2.1' });
      await c.enqueue({ rev: onLocalCi(dir, 'quiet two', 'M2.1'), milestones: ['M2.1'] });
      const s = await until(c, (x) => runOf(x, 2)?.state === 'red');
      assert.equal(runOf(s, 2).duplicateOf, undefined);
    } finally { await c.close(); }
  });

  test('a red run is linked to a milestone that is there already: its run brings the fix', async () => {
    const { dir, c } = await setup();
    try {
      git(dir, 'branch', 'milestone/m9', 'main'); // does not contain the red revision
      const red = onLocalCi(dir, 'fail a::b', 'M2');
      await c.enqueue({ rev: red, milestones: ['M2'] });
      await until(c, (x) => runOf(x, 1)?.state === 'red');
      git(dir, 'branch', 'milestone/m2.2', red);
      assert.deepEqual(runOf(await c.status(), 1).fixChoices, ['M2.2']);
      await assert.rejects(c.action({ action: 'link', id: 1, fix: 'M9' }), /cannot be the fix/);
      await c.action({ action: 'link', id: 1, fix: 'M2.2' });
      let s = await c.status();
      assert.deepEqual([s.fixes, s.linked, runOf(s, 1).fix], [{ 'M2.2': 1 }, [{ milestone: 'M2.2', dir: null }], 'M2.2']);
      git(dir, 'checkout', '-q', 'milestone/m2.2');
      assert.equal(fs.realpathSync((await c.status()).linked[0].dir), fs.realpathSync(dir), 'the main checkout is found, too');
      git(dir, 'checkout', '-q', 'main');
      await c.action({ action: 'link', id: 1, fix: null }); // taken back
      s = await c.status();
      assert.deepEqual([s.fixes, s.linked, runOf(s, 1).fix], [{}, [], null]);
      const fix = onLocalCi(dir, 'ok', 'M2.2');
      await c.enqueue({ rev: fix, milestones: ['M2.2'] });
      await until(c, (x) => runOf(x, 2)?.state === 'held');
      await c.action({ action: 'link', id: 1, fix: 'M2.2' }); // approved already: it need not wait any more
      s = await until(c, (x) => runOf(x, 2)?.merged);
      assert.deepEqual([runOf(s, 2).kind, runOf(s, 1).resolvedBy, git(dir, 'rev-parse', 'main')], ['fix', 2, fix]);
      await assert.rejects(c.action({ action: 'link', id: 1, fix: null }), /not fixed yet/);
    } finally { await c.close(); }
  });
  test('a green fix also settles the runs that were linked to the red one', async () => {
    const { dir, c } = await setup();
    try {
      await c.enqueue({ rev: onLocalCi(dir, 'fail a::b', 'M2'), milestones: ['M2'] });
      await until(c, (x) => runOf(x, 1)?.state === 'red');
      await c.action({ action: 'fix', id: 1, fix: 'M2.1' });
      await c.enqueue({ rev: onLocalCi(dir, 'fail a::b', 'M2.1 first try'), milestones: ['M2.1'] });
      assert.equal(ci.fixOpen(await until(c, (x) => runOf(x, 2)?.duplicateOf === 1), 'M2.1'), true, 'the fix goes on after its own red run');
      await c.enqueue({ rev: onLocalCi(dir, 'ok', 'M2.1 second try'), milestones: ['M2.1'] });
      const s = await until(c, (x) => runOf(x, 3)?.merged);
      assert.deepEqual([ci.fixOpen(s, 'M2.1'), ci.fixOpen(s, 'M2'), ci.fixOpen(null, 'M2.1')], [false, false, false], 'green: no fix is open any more');
      assert.deepEqual([runOf(s, 1).resolvedBy, runOf(s, 2).resolvedBy], [3, 3]);
    } finally { await c.close(); }
  });

  test('a running gate says how far it is against the last green one, and the board hears of it', async () => {
    const { dir } = repo();
    commit(dir, 'ok', 'start');
    await ci.ensureBranch(dir);
    let changes = 0;
    const c = ci.create(dir, { pollMs: 200, onChange: () => { changes++; } });
    try {
      await c.enqueue({ rev: onLocalCi(dir, 'ok', 'M1'), milestones: ['M1'] });
      const g = runOf(await until(c, (x) => runOf(x, 1)?.merged), 1);
      assert.equal(g.progress, undefined);
      await c.enqueue({ rev: onLocalCi(dir, 'slow-ok', 'M2'), milestones: ['M2'] });
      const r = runOf(await until(c, (x) => runOf(x, 2)?.state === 'running' && runOf(x, 2).phase === 'gate'), 2);
      assert.deepEqual([r.progress, r.lastMs], [0, g.t1 - g.t0]);
      const before = changes;
      fs.appendFileSync(r.log, 'all green\n'); // what the green run printed
      await until(c, (x) => runOf(x, 2).progress === 99);
      await wait(() => changes > before, 'the board hears of the progress');
    } finally { await c.close(); }
  });

  test('a second dashboard leaves the running gate alone, can stop it, and takes over when the first one is gone', async () => {
    const { dir } = repo();
    commit(dir, 'ok', 'start');
    await ci.ensureBranch(dir);
    const a = other(dir);
    let b = null;
    try {
      await wait(() => fs.existsSync(path.join(dir, '.git', 'openspec-dashboard', 'ci.owner')), 'the first one owns it');
      b = ci.create(dir, { pollMs: 200 });
      await b.enqueue({ rev: onLocalCi(dir, 'slow-ok', 'M1'), milestones: ['M1'] }); // handed over through the state
      await wait(() => linesOf(dir, 'starts') === 1, 'the gate starts');
      await sleep(1500);
      assert.equal(linesOf(dir, 'starts'), 1);
      assert.equal(stateOf(dir).runs[0].restarts, undefined);
      assert.equal(runOf(await b.status(), 1).live, false, 'it runs in the first one');
      await b.action({ action: 'stop', id: 1 });
      await wait(() => stateOf(dir).runs[0].state === 'stopped', 'stopped by the first one');
      await b.action({ action: 'rerun', id: 1 });
      await wait(() => linesOf(dir, 'starts') === 2, 'it runs again');
      a.kill('SIGKILL'); // a crash: its gate is left behind
      await wait(() => stateOf(dir).runs[1].merged, 'the second one takes over');
      assert.equal(stateOf(dir).runs[1].restarts, 1);
      assert.equal(linesOf(dir, 'done'), 1, 'the gate left behind was ended');
    } finally { a.kill('SIGKILL'); await b?.close(); }
  });

  test('a recorded pid that belongs to another process now is left alone', async () => {
    const { dir } = repo();
    commit(dir, 'ok', 'start');
    await ci.ensureBranch(dir);
    const rev = onLocalCi(dir, 'ok', 'M1');
    const bystander = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    const d = path.join(dir, '.git', 'openspec-dashboard');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'ci.json'), JSON.stringify({ nextId: 2, fixes: {}, runs: [{ id: 1, rev, subject: '', milestones: ['M1'], state: 'running', pid: bystander.pid, pidStart: 'Thu Jan  1 00:00:00 1970' }] }));
    const c = ci.create(dir);
    try {
      await until(c, (x) => runOf(x, 1)?.merged);
      assert.equal(bystander.exitCode ?? bystander.signalCode, null);
    } finally { bystander.kill('SIGKILL'); await c.close(); }
  });

  test('the dashboard ends its gate when it stops, and the next one runs it again', async () => {
    const { dir } = repo();
    commit(dir, 'ok', 'start');
    await ci.ensureBranch(dir);
    const state = path.join(dir, '..', 'state');
    const run = () => spawn(process.execPath, [new URL('../server.mjs', import.meta.url).pathname, dir, '--port=0', '--no-cli', '--no-open'], { cwd: dir, stdio: 'ignore', env: { ...process.env, XDG_STATE_HOME: state } });
    const seed = ci.create(dir); await seed.enqueue({ rev: onLocalCi(dir, 'slow-ok', 'M1'), milestones: ['M1'] }); await seed.close();
    const before = linesOf(dir, 'starts');
    const s = run();
    try {
      await wait(() => linesOf(dir, 'starts') === before + 1, 'the server runs the gate');
      s.kill('SIGTERM');
      await wait(() => s.exitCode !== null || s.signalCode, 'the server ends', 10000);
      assert.equal(s.exitCode, 0);
      assert.equal(stateOf(dir).runs[0].state, 'queued');
      await sleep(5500);
      assert.equal(linesOf(dir, 'done'), 0, 'the gate did not go on');
      const c = ci.create(dir);
      try { await until(c, (x) => runOf(x, 1)?.merged); } finally { await c.close(); }
    } finally { s.kill('SIGKILL'); }
  });
});

test('a gate may have several lines', async () => {
  const { dir } = repo();
  const gate = (v) => { fs.writeFileSync(path.join(dir, 'openspec', 'config.yaml'), `localCi:\n  gate: ${v}\n  requires:\n    - git\n    - cargo\nother: 1\n`); return ci.config(dir); };
  assert.equal(gate('>-\n    mvn verify\n    -Pfull').gate, 'mvn verify -Pfull');
  assert.equal(gate('mvn verify # all\n    -Pfull').gate, 'mvn verify -Pfull');
  assert.equal(gate('|\n    a # b\n\n      c').gate, 'set -e\na # b\n\n  c');
  assert.equal(gate('| # x\n    one line').gate, 'one line');
  assert.deepEqual(gate('x').requires, ['git', 'cargo']);
  const run = (cmd) => new Promise((resolve) => execFile('/bin/zsh', ['-c', ci.stepScript({ gate: cmd })], (e) => resolve(e?.code ?? 0)));
  assert.equal(await run(gate('|\n    false\n    true').gate), 1, 'the first line that fails');
  assert.equal(await run('true # ok'), 0);
});

test('a gate that ends well after its timeout is red', async () => {
  let out = '';
  assert.equal(await ci.shell("trap 'exit 0' TERM; while :; do sleep 0.2; done", os.tmpdir(), (d) => { out += d; }, {}, 1500), 124);
  assert.match(out, /timed out/);
});

test('the main checkout decides whether local CI is on, also for a worktree', async () => {
  const src = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8'), at = src.indexOf('async function ciFor(');
  const on = { '/r/app': true, '/r/app.worktrees/m1': false }, ciStub = { config: (r) => (on[r] ? {} : null), create: (main) => ({ main }), ensureBranch: async () => {} };
  const ciFor = new Function('ci', 'commonOf', 'ciByRepo', 'path', 'projects', 'process', 'offload', `${src.slice(at, src.indexOf('\n}\n', at) + 2)}\nreturn ciFor;`)(ciStub, async () => '/r/app/.git', new Map(), path, [], { platform: 'linux' }, null);
  assert.equal((await ciFor('/r/app.worktrees/m1')).main, '/r/app');
  Object.assign(on, { '/r/app': false, '/r/app.worktrees/m1': true });
  assert.equal(await ciFor('/r/app.worktrees/m1'), null);
});

test('a fix that was red and has a fix of its own is over', () => {
  const runs = (fix) => ({ fixes: { 'M2.1': 3, 'M2.2': 4 }, runs: [{ id: 4, state: 'red', milestones: ['M2.1'], fix }, { id: 3, state: 'red', milestones: ['M2'], fix: 'M2.1' }] });
  assert.deepEqual([ci.fixOver(runs('M2.2'), 'M2.1'), ci.fixOver(runs('M2.2'), 'M2.2'), ci.fixOver(runs(null), 'M2.1'), ci.fixOver(null, 'M2.1')], [true, false, false, false]);
});

describe('a revision that brings only .md files to main', { concurrency: 3 }, () => {
  const starts = (base) => { try { return fs.readFileSync(path.join(base, 'starts'), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
  const setup = async () => { const r = repo(); commit(r.dir, 'ok', 'start'); git(r.dir, 'branch', 'local-ci'); return { ...r, c: ci.create(r.dir) }; };
  // files: path -> text (null: deleted), committed on local-ci
  const change = (dir, files, msg) => {
    git(dir, 'checkout', '-q', 'local-ci');
    for (const [f, text] of Object.entries(files)) { const p = path.join(dir, f); if (text === null) fs.rmSync(p); else { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); } }
    git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', msg); const h = git(dir, 'rev-parse', 'HEAD'); git(dir, 'checkout', '-q', 'main'); return h;
  };
  test('goes there without a gate', async () => {
    const { base, dir, c } = await setup();
    try {
      const rev = change(dir, { 'openspec/decisions/M1.md': 'accepted', 'README.MD': 'x' }, 'decisions');
      await c.enqueue({ rev, milestones: ['M1b'] });
      const r = (await until(c, (s) => s.runs[0]?.merged)).runs[0];
      assert.deepEqual([r.state, r.skipped, starts(base), git(dir, 'rev-parse', 'main')], ['green', 'docs', 0, rev]);
    } finally { await c.close?.(); }
  });
  test('OpenSpec yaml files need no gate either, but another gate and yaml files elsewhere do', async () => {
    const { base, dir, c } = await setup();
    const cfg = fs.readFileSync(path.join(dir, 'openspec/config.yaml'), 'utf8');
    try {
      const steps = [
        [{ 'openspec/config.yaml': `${cfg}rules:\n  - a rule\n`, 'openspec/changes/one/.openspec.yaml': 'schema: spec-driven\n', 'a.md': '1' }, 'docs', 0],
        [{ 'openspec/config.yaml': cfg.replace('gate: sh gate.sh', 'gate: sh ./gate.sh') }, null, 1],
        [{ 'app/openspec.yaml': 'a: 1\n' }, null, 2],
      ];
      for (const [i, [files, skipped, n]] of steps.entries()) {
        await c.enqueue({ rev: change(dir, files, `step ${i}`) });
        const r = (await until(c, (s) => s.runs.some((x) => x.id === i + 1 && x.merged))).runs.find((x) => x.id === i + 1);
        assert.deepEqual([r.skipped ?? null, starts(base)], [skipped, n], `step ${i}`);
      }
    } finally { await c.close?.(); }
  });
  test('any other file, also one renamed to .md, needs the gate', async () => {
    const { base, dir, c } = await setup();
    try {
      await c.enqueue({ rev: change(dir, { 'a.md': '1', 'a.txt': '1' }, 'both') });
      await until(c, (s) => s.runs[0]?.merged);
      await c.enqueue({ rev: change(dir, { 'a.txt': null, 'b.md': '1' }, 'renamed') });
      const s = await until(c, (x) => x.runs.length === 2 && x.runs.every((r) => r.merged));
      assert.deepEqual([s.runs.map((r) => r.skipped ?? null), starts(base)], [[null, null], 2]);
    } finally { await c.close?.(); }
  });
  test('behind a revision that is red it waits; behind a green one it needs no gate of its own', async () => {
    const { base, dir, c } = await setup();
    try {
      await c.enqueue({ rev: onLocalCi(dir, 'fail one', 'code'), milestones: ['M2'] });
      await c.enqueue({ rev: change(dir, { 'a.md': '1' }, 'docs'), milestones: ['M2b'] });
      await until(c, (s) => s.runs.some((r) => r.id === 1 && r.state === 'red') && s.runs.some((r) => r.id === 2 && r.state === 'held'));
      assert.notEqual(git(dir, 'rev-parse', 'main'), git(dir, 'rev-parse', 'local-ci'));
      await c.enqueue({ rev: onLocalCi(dir, 'ok', 'fixed'), milestones: ['M2.1'], kind: 'fix' });
      await c.action({ action: 'dismiss', id: 1 });
      await until(c, (s) => s.runs.some((r) => r.id === 3 && r.merged));
      const n = starts(base);
      await c.enqueue({ rev: change(dir, { 'b.md': '1' }, 'more docs') });
      const s = await until(c, (x) => x.runs.some((r) => r.id === 4 && r.merged));
      assert.deepEqual([s.runs.find((r) => r.id === 4).skipped, starts(base)], ['docs', n]);
    } finally { await c.close?.(); }
  });
});

test("the project's cleanup runs in the run's worktree and changes no result", async () => {
  const { dir } = repo('cleanup:\n  run: echo "$OPENSPEC_CLEANUP $PWD" >> ../../cleaned; echo "test x ... FAILED"; exit 3   # any code\n');
  assert.deepEqual(ci.cleanupConfig(dir), { run: 'echo "$OPENSPEC_CLEANUP $PWD" >> ../../cleaned; echo "test x ... FAILED"; exit 3', timeoutMin: 10 });
  assert.equal(ci.config(dir).gate, 'sh gate.sh');
  commit(dir, 'ok', 'start');
  await ci.ensureBranch(dir);
  const c = ci.create(dir);
  try {
    await c.enqueue({ rev: onLocalCi(dir, 'ok', 'M1'), milestones: ['M1'] });
    await c.enqueue({ rev: onLocalCi(dir, 'fail a::b', 'M2'), milestones: ['M2'] });
    const s = await until(c, (x) => runOf(x, 1)?.merged && runOf(x, 2)?.state === 'red');
    assert.ok(runOf(s, 2).failures.every((l) => !l.includes('test x')), 'its output is no failure of the gate');
    const cleaned = fs.readFileSync(path.join(dir, '..', 'cleaned'), 'utf8').trim().split('\n');
    assert.deepEqual(cleaned.map((l) => l.replace(/ .*\//, ' ')), ['local-ci local-ci', 'local-ci local-ci']);
    assert.match(fs.readFileSync(runOf(s, 1).log, 'utf8'), /cleanup exit 3 · [\d.]+ GB freed/);
  } finally { await c.close(); }
  assert.equal(ci.cleanupConfig(repo().dir), null);
});
