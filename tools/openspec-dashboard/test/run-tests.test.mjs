// node --test test/  (the proxy that runs a project's test script, and what the dashboard makes of it)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ci from '../ci.mjs';
import { testMarks } from '../testruns.mjs';

const PROXY = new URL('../../../skills/openspec-ticket-workflow/references/run-tests.sh', import.meta.url).pathname;
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-rt-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));
const tmp = path.join(base, 'tmp'); fs.mkdirSync(tmp);
const env = { ...process.env, TMPDIR: tmp, RUN_TESTS_QUIET: '1' }; delete env.OPENSPEC_LOCAL_CI;
const run = (args, opts = {}) => spawnSync(PROXY, args, { encoding: 'utf8', cwd: base, env, ...opts });

test('output, arguments and exit code are those of the test script, with the times around it', () => {
  fs.writeFileSync(path.join(base, 't.sh'), '#!/bin/sh\necho "got $1|$2"; echo err >&2; sleep 2.5; printf last; exit $2\n', { mode: 0o755 });
  for (const code of [0, 7]) {
    const t0 = Date.now(), r = run(['--prepare', 'echo building; sleep 1.2', '--', './t.sh', 'a b', String(code)]);
    assert.equal(r.status, code, r.stderr);
    const z = '\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ';
    assert.match(r.stdout, new RegExp(`^building\n## tests start (${z})\ngot a b\\|${code}\nerr\n(?:## tests quiet \\ds\n)+last\n## tests end ${z} \\(started \\1\\)\n## tests result exit ${code}: \\./t\\.sh a b ${code}\n$`));
    const [[a, b], ...more] = testMarks(r.stdout, t0, Date.now());
    assert.equal(more.length, 0);
    assert.ok(b - a >= 1500 && a - t0 >= 200, 'the building before is no test time');
  }
});
test('what goes wrong before or beside the tests: the exit code says so, and nothing hangs or stays', () => {
  const p = run(['--prepare', 'exit 3', '--', './t.sh']);
  assert.equal(p.status, 3); assert.doesNotMatch(p.stdout, /tests start/);
  assert.equal(run(['--', './nope.sh']).status, 127);
  for (const args of [[], ['./t.sh'], ['--prepare'], ['--']]) assert.equal(run(args).status, 2);
  const t0 = Date.now();
  assert.equal(run(['--', 'sh', '-c', 'sleep 25 & exit 0']).status, 0); // left running in the background
  assert.ok(Date.now() - t0 < 20000);
  assert.equal(run(['--', 'seq', '1', '100000']).stdout.split('\n').filter((l) => /^\d+$/.test(l)).length, 100000);
  assert.deepEqual(fs.readdirSync(tmp), []);
});
test('stopped with its process group, like a gate: the end is still printed', async () => {
  const p = spawn(PROXY, ['--', 'sh', '-c', 'echo up; sleep 25'], { cwd: base, env, detached: true });
  let out = '';
  await new Promise((r) => p.stdout.on('data', (d) => { out += d; if (/up\n/.test(out)) r(); }));
  process.kill(-p.pid, 'SIGTERM');
  assert.equal(await new Promise((r) => p.on('close', r)), 143);
  assert.match(out, /## tests end .*\n## tests result exit 143/);
});
test('a revision that changes the script of the gate: unproven until that version ran green with the gate\'s command', async () => {
  const dir = path.join(base, 'proj'), git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text, { mode: 0o755 }); };
  const commit = () => { git('add', '-A'); git('commit', '-q', '-m', 'x'); return git('rev-parse', 'HEAD'); };
  const conf = (gate) => put('openspec/config.yaml', `localCi:\n  gate: ${gate}\n`);
  fs.mkdirSync(dir); git('init', '-q', '-b', 'main');
  conf('./test.sh'); put('test.sh', '#!/bin/sh\nexit 0\n');
  const plain = commit();
  assert.equal(await ci.gateScript(dir, plain), null); // without the proxy
  conf("./tools/run-tests.sh --prepare './test.sh --build' -- ./test.sh"); fs.mkdirSync(path.join(dir, 'tools')); fs.copyFileSync(PROXY, path.join(dir, 'tools/run-tests.sh'));
  assert.deepEqual(await ci.gateScript(dir, commit()), { file: 'test.sh', unproven: false, outdated: false }); // as on main
  git('switch', '-q', '-c', 'staging'); put('test.sh', '#!/bin/sh\n[ -z "$1" ] || exit 0\nexit ${BAD:-0}\n');
  put('tools/run-tests.sh', fs.readFileSync(PROXY, 'utf8').replace(/^# run-tests \d+/m, '# run-tests 0.5'));
  const rev = commit(), unproven = async () => (await ci.gateScript(dir, rev)).unproven;
  assert.equal(await unproven(), true);
  fs.mkdirSync(path.join(dir, '.git/openspec-dashboard'), { recursive: true });
  const go = (args, e = {}) => run(['--', ...args], { cwd: dir, env: { ...env, ...e } });
  go(['./test.sh', '--part']); go(['./test.sh'], { BAD: '1' }); go(['./test.sh'], { OPENSPEC_LOCAL_CI: '1' });
  assert.equal(await unproven(), true, 'a part, a red run and the dashboard\'s own do not count');
  go(['./test.sh']);
  assert.equal(await unproven(), false);
  put('test.sh', '#!/bin/sh\nexit 0 # again\n');
  assert.equal((await ci.gateScript(dir, commit())).unproven, true, 'another version');
});
test('how long a gate printed nothing, and lines that name no failure', () => {
  const now = 1e12;
  assert.equal(ci.quietOf('a\n', now - 59e3, now), 0);
  assert.equal(ci.quietOf('a\n', now - 90e3, now), 90);
  assert.equal(ci.quietOf('a\n## tests quiet 120s\n', now - 10e3, now), 130);
  assert.equal(ci.quietOf('## tests quiet 120s\nb\n', now, now), 0);
  for (const l of ['UI REGRESSION TESTS FAILED', 'FAILED']) assert.equal(ci.isSpecific(ci.normalise(l)), false, l);
  for (const l of ['FAILED: the voice clone was not saved', 'test a::b ... FAILED']) assert.ok(ci.isFailLine(l) && ci.isSpecific(ci.normalise(l)), l);
});
