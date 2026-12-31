// node --test test/  (local CI on a build Mac: offload-remote.sh runs here, behind a stand-in for ssh, in a temp home)
import { test, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'osd-remote-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));
const home = path.join(base, 'home'), bin = path.join(home, '.local', 'bin'), script = new URL('../offload-remote.sh', import.meta.url).pathname;
fs.mkdirSync(bin, { recursive: true });
const exe = (f, text) => fs.writeFileSync(f, text, { mode: 0o755 });
exe(path.join(bin, 'osd-test-tool'), '#!/bin/sh\n');
exe(path.join(bin, 'podman'), '#!/bin/sh\nexit 1\n'); // never the real one
// ssh … user@host "<words>": the forced command of the build Mac
exe(path.join(base, 'ssh'), `#!/bin/bash\nfor w; do :; done\nfor d in '${base}'/down-*; do case "$w" in *"\${d##*/down-}"*) exit 255 ;; esac; done\necho "$$ $w" >> '${base}/calls'\nexec env HOME='${home}' SSH_ORIGINAL_COMMAND="$w" /bin/bash '${script}' serve\n`);
process.env.XDG_STATE_HOME = path.join(base, 'state');
process.env.OSD_OFFLOAD_SSH = path.join(base, 'ssh');
process.env.OSD_OFFLOAD_RETRY_MS = '300';
process.env.OSD_OFFLOAD_LOST_MS = '6000';
const offload = await import('../offload.mjs');
const ci = await import('../ci.mjs'), { offloadRunner, stepScript } = ci;
fs.mkdirSync(offload.DIR, { recursive: true });
fs.mkdirSync(path.join(home, '.openspec-offload'), { recursive: true });
fs.writeFileSync(path.join(home, '.openspec-offload', 'config'), 'SLOTS=8\nWATCH_SEC=2\n');
const F = fs.readFileSync(new URL('../offload.mjs', import.meta.url), 'utf8');
const file = (k) => path.join(offload.DIR, F.match(new RegExp(`\\b${k}: path\\.join\\(DIR, '([^']+)'\\)`))[1]);
fs.writeFileSync(file('config'), JSON.stringify({ on: true, buildMemGB: 0, hosts: [{ name: 'mini', address: 'mini.local', user: 'u' }] }));
fs.writeFileSync(file('key'), '');

let n = 0;
function project() {
  const dir = path.join(base, `p${++n}`);
  execFileSync('git', ['init', '-q', dir]);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'add', '.']);
  return dir;
}
const go = async (o) => { let out = ''; const r = await offload.runCommand({ root: project(), onData: (d) => { out += d; }, ...o }); return { ...r, out }; };

describe('local CI on a build Mac', { concurrency: 3, skip: process.platform !== 'darwin' }, () => {
  test('a run has a temp folder of its own there, gone afterwards, and its exit code comes back', async () => {
    const on = [];
    const r = await go({ entry: { onHost: (h) => on.push(h) }, command: stepScript({ gate: 'test -d "$TMPDIR" && echo "tmp=$TMPDIR" && exit 3' }, { OPENSPEC_CI_RUN: '7' }) });
    assert.equal(r.code, 3, r.fallback ?? r.out);
    assert.deepEqual(on, ['mini']);
    const tmp = r.out.match(/^tmp=(.*osd-ci-7-.*)$/m)?.[1];
    assert.ok(tmp, r.out);
    assert.ok(!fs.existsSync(tmp));
  });

  test('a run there has the usual permissions, enough open files and a temp path without a double slash', async () => {
    const r = await go({ command: `ulimit -Sn 256; export TMPDIR='${base}/'; ` + stepScript({ gate: 'echo "$(umask) $(ulimit -n) $TMPDIR"' }) });
    assert.equal(r.code, 0, r.fallback ?? r.out);
    assert.match(r.out, new RegExp(`^0?22 65536 ${base}/osd-ci-0-\\w+$`, 'm'));
  });

  test('timeoutMin ends a run there: red, not "lost"', async () => {
    const mark = path.join(base, 'went-on');
    const r = await go({ command: `echo up; sleep 8; touch '${mark}'`, timeoutMin: 0.05 });
    assert.equal(r.fallback, undefined);
    assert.equal(r.code, 124);
    assert.match(r.out, /timed out/);
    await new Promise((x) => setTimeout(x, 7000));
    assert.ok(!fs.existsSync(mark), 'the command there ended too');
  });

  // the connection of a run ends, and there is none until up(): what a sleeping Mac sees when it wakes up
  const cut = (job) => {
    const f = path.join(base, `down-${job}`); fs.writeFileSync(f, '');
    for (const l of fs.readFileSync(path.join(base, 'calls'), 'utf8').split('\n')) if (l.includes(job) && / (run|follow) /.test(l)) try { process.kill(Number(l.split(' ')[0]), 'SIGKILL'); } catch { /* over */ }
    return () => fs.unlinkSync(f);
  };
  const till = async (ok, ms = 20000) => { for (const t0 = Date.now(); !ok(); await new Promise((r) => setTimeout(r, 50))) if (Date.now() - t0 > ms) throw new Error('timed out'); };
  const LINES = 'for i in 1 2 3 4 5 6; do echo "line $i ü"; sleep 0.5; done; echo err >&2; exit 3';

  test('the connection breaks and the run ends there meanwhile: the rest of the output and the result come later', async () => {
    let out = '', job;
    const p = offload.runCommand({ root: project(), command: LINES, onData: (d) => { out += d; }, entry: { onJob: (j) => { job = j; } } });
    await till(() => out.includes('line 2'));
    const up = cut(job.job);
    const code = path.join(home, '.openspec-offload', 'runs', job.job, 'code');
    await till(() => fs.existsSync(code));
    await new Promise((r) => setTimeout(r, 2500));
    assert.doesNotMatch(out, /line 6/);
    up();
    const r = await p;
    assert.deepEqual([r.code, r.host, r.fallback], [3, 'mini', undefined], out);
    assert.ok(Date.now() - r.t1 > 1500, 'the time it ended there, not the one it was asked');
    assert.equal(out.split('\n').filter((l) => l && !l.startsWith('# remote')).join('|'), 'line 1 ü|line 2 ü|line 3 ü|line 4 ü|line 5 ü|line 6 ü|err');
    assert.match(out, /# remote: no connection to mini; the tests go on there[^\n]*\n(?:.*\n)*# remote: connected to mini again/);
  });

  test('the dashboard is restarted: the gate goes on there, and the next one shows its whole output and its result', async () => {
    const root = project(), git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
    fs.mkdirSync(path.join(root, 'openspec')); fs.writeFileSync(path.join(root, 'openspec', 'config.yaml'), `localCi:\n  gate: 'echo x >> ../starts-${path.basename(root)}; ${LINES.replace('exit 3', 'echo "FAI""LED: b"; exit 3')}'\n`);
    git('checkout', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'x');
    await ci.ensureBranch(root);
    git('checkout', '-q', 'local-ci'); fs.writeFileSync(path.join(root, 'b.txt'), 'b'); git('add', '.'); git('commit', '-qm', 'y');
    const rev = git('rev-parse', 'HEAD'); git('checkout', '-q', 'main');
    const make = () => ci.create(root, { pollMs: 200, remote: offloadRunner(offload) });
    let c = make(), s;
    const status = async (ok) => { for (const t0 = Date.now(); ; await new Promise((r) => setTimeout(r, 100))) { s = (await c.status()).runs[0]; if (s && ok(s)) return s; if (Date.now() - t0 > 25000) throw new Error(JSON.stringify(s)); } };
    await c.action({ action: 'remote', on: true });
    await c.enqueue({ rev, milestones: ['M1'] });
    const first = await status((r) => r.resume && r.log && fs.readFileSync(r.log, 'utf8').includes('line 2'));
    await c.close();
    const code = path.join(home, '.openspec-offload', 'runs', first.resume.job, 'code');
    await till(() => fs.existsSync(code));
    await new Promise((r) => setTimeout(r, 1500));
    c = make();
    try {
      await status((r) => r.state === 'red');
      const log = fs.readFileSync(s.log, 'utf8');
      assert.deepEqual([s.runner, s.host, s.code, s.failedPhase, s.failures, s.resume], ['remote', 'mini', 3, 'gate', ['FAILED: b'], null], log);
      assert.equal(log.match(/line \d ü/g).join(), [1, 2, 3, 4, 5, 6].map((i) => `line ${i} ü`).join(), 'once, from the start');
      assert.ok(s.t0 <= first.resume.t0 && s.t1 - s.t0 < 9000 && Date.now() - s.t1 > 1000, 'the times are those of the run there');
      const starts = path.join(home, '.openspec-offload', 'work', `starts-${path.basename(root)}`);
      assert.equal(fs.readFileSync(starts, 'utf8'), 'x\n', 'it ran once');
    } finally { await c.close(); }
  });

  test('stopped here: it ends there too, also when the connection is gone just then; an unknown id is gone', async () => {
    const mark = path.join(base, 'not-stopped'), entry = {}; let job, out = '';
    entry.onJob = (j) => { job = j; };
    const p = offload.runCommand({ root: project(), command: `echo up; sleep 9; touch '${mark}'`, onData: (d) => { out += d; }, entry });
    await till(() => /^up$/m.test(out));
    const up = cut(job.job);
    entry.stopped = { reason: 'x' }; entry.stop();
    assert.equal((await p).code, 130);
    await new Promise((r) => setTimeout(r, 1000)); up();
    await till(() => fs.existsSync(path.join(home, '.openspec-offload', 'runs', job.job, 'code')), 6000);
    assert.ok(!fs.existsSync(mark));
    assert.equal((await go({ command: 'true', resume: { host: 'mini', job: 'abcdefabcdef', t0: 1 } })).gone, true);
  });

  test('a build Mac that stays away is given up, and the run is ended there once it is back; it stays awake during a run', async () => {
    let out = '', job;
    const p = offload.runCommand({ root: project(), command: 'echo up; sleep 25', onData: (d) => { out += d; }, entry: { onJob: (j) => { job = j; } } });
    await till(() => /^up$/m.test(out));
    const dir = path.join(home, '.openspec-offload', 'runs', job.job), pid = fs.readFileSync(path.join(dir, 'pid'), 'utf8').trim();
    assert.match(execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' }), new RegExp(`caffeinate -i -s -w ${pid}\\b`));
    const up = cut(job.job), t0 = Date.now();
    assert.equal((await p).fallback, 'lost mini during the run');
    assert.ok(Date.now() - t0 >= 5500);
    up();
    await till(() => fs.existsSync(path.join(dir, 'code')), 8000);
    assert.match(fs.readFileSync(path.join(dir, 'code'), 'utf8'), /^143 /);
  });

  test('while a run goes on in a folder there, nothing else is sent into it', async () => {
    const root = project(), entry = {}; let out = '';
    const p = offload.runCommand({ root, command: 'echo up; sleep 3', onData: (d) => { out += d; }, entry });
    await till(() => /^up$/m.test(out));
    entry.stopped = { shutdown: true }; entry.stop(); await p;
    assert.match((await go({ root, command: 'true' })).fallback, /busy/);
  });

  test('a command that takes longer than one look at the connection goes on', async () => {
    const r = await go({ command: 'sleep 7; echo through' });
    assert.deepEqual([r.code, r.fallback], [0, undefined]);
    assert.match(r.out, /^through$/m);
  });

  test('a run starts from the revision: what an earlier one changed or left there is gone, ignored caches stay', async () => {
    const root = project();
    fs.mkdirSync(path.join(root, 'src')); fs.writeFileSync(path.join(root, 'src', 'ü b.txt'), 'b');
    fs.writeFileSync(path.join(root, '.gitignore'), 'target/\n');
    execFileSync('git', ['-C', root, 'add', '.']);
    const first = await go({ root, command: 'echo changed > a.txt; rm "src/ü b.txt"; mkdir -p target new/deep; echo c > target/cache; echo x > "new/deep/lëft.txt"; echo y > src/more' });
    assert.equal(first.code, 0, first.fallback ?? first.out);
    const r = await go({ root, command: 'cat a.txt "src/ü b.txt" target/cache; find . -type f | sort; test ! -e new' });
    assert.equal(r.code, 0, r.fallback ?? r.out);
    assert.match(r.out, /^abc$/m);
    assert.deepEqual(r.out.split('\n').filter((l) => l.startsWith('./')).map((l) => l.normalize()), ['./.gitignore', './a.txt', './src/ü b.txt', './target/cache']);
  });

  test("the project's cleanup runs there after a green and a red gate, and changes neither the result nor the failures", async () => {
    const root = project();
    fs.mkdirSync(path.join(root, 'openspec'));
    fs.writeFileSync(path.join(root, '.gitignore'), 'target/\n');
    fs.writeFileSync(path.join(root, 'openspec', 'config.yaml'), "cleanup:\n  run: 'rm -rf target; echo \"FAIL no, it is the cleanup in $OPENSPEC_CLEANUP $OPENSPEC_CI_SLOT\"; exit 4'\n");
    execFileSync('git', ['-C', root, 'add', '.']);
    execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x']);
    const rev = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    for (const [gate, code] of [['mkdir -p target; echo ok', 0], ['mkdir -p target; echo bad; exit 3', 3]]) {
      let gateLog = '', note = ''; const phases = [];
      const r = await offloadRunner(offload)({ root, run: { id: 9, rev }, cfg: { gate, timeoutMin: 5, requires: [] }, write: (d) => { gateLog += d; }, note: (d) => { note += d; }, phase: (p) => phases.push(p), entry: {} });
      assert.deepEqual([r.code, r.failedPhase], [code, code ? 'gate' : undefined], r.fallback ?? gateLog + note);
      assert.deepEqual(phases, ['upload', 'gate', 'cleanup']);
      assert.match(gateLog, new RegExp(`gate exit ${code}`));
      assert.doesNotMatch(gateLog, /cleanup/);
      assert.match(note, /FAIL no, it is the cleanup in local-ci remote\n# ── cleanup exit 4 · -?\d+ GB freed/);
      const work = path.join(home, '.openspec-offload', 'work');
      const [dir] = fs.readdirSync(work).filter((d) => fs.existsSync(path.join(work, d, 'openspec', 'config.yaml')));
      assert.ok(dir && !fs.existsSync(path.join(work, dir, 'target')), 'the build output is gone there');
    }
  });

  test('images that lost their tag in the run go, those from before stay, and the VM is trimmed', () => {
    const run = (podman) => {
      const h = fs.mkdtempSync(path.join(base, 'img-')), log = path.join(h, 'log');
      fs.writeFileSync(path.join(h, 'untagged'), 'other\n'); fs.writeFileSync(log, '');
      exe(path.join(h, 'podman'), `#!/bin/sh\n${podman}\ncase "$1" in images) cat '${h}/untagged' ;; *) echo "$*" >> '${log}' ;; esac\n`);
      const cmd = stepScript({ gate: `printf 'new2\\nother\\nnew1\\n' > '${h}/untagged'` }, {}, { run: `echo "limit $LIMIT_GB" >> '${log}'`, timeoutMin: 1 });
      execFileSync('/bin/zsh', ['-c', cmd], { env: { HOME: h, PATH: `${h}:/usr/bin:/bin`, TMPDIR: h }, stdio: 'pipe' });
      return fs.readFileSync(log, 'utf8').trim().split('\n');
    };
    assert.deepEqual(run(''), ['limit 1', 'rmi new1 new2', 'machine ssh sudo fstrim -av']);
    assert.deepEqual(run(`[ -f "$0.up" ] || { touch "$0.up"; exit 1; }`), ['limit 1'], 'not known what was there before: nothing is removed');
  });

  test('a cleanup that hangs is ended, a stopped run does none', async () => {
    const hang = await go({ command: stepScript({ gate: 'true' }, {}, { run: 'sleep 60; echo late', timeoutMin: 0.03 }) });
    assert.equal(hang.code, 0, hang.fallback ?? hang.out);
    assert.match(hang.out, /cleanup exit 142/);
    const mark = path.join(base, 'cleaned');
    const r = await go({ command: stepScript({ gate: 'echo up; sleep 20' }, {}, { run: `touch '${mark}'`, timeoutMin: 1 }), timeoutMin: 0.05 });
    assert.equal(r.code, 124);
    await new Promise((x) => setTimeout(x, 3000));
    assert.ok(!fs.existsSync(mark));
  });

  test('stopped before the command starts: it never starts', async () => {
    const mark = path.join(base, 'started'), entry = {};
    const p = go({ command: `touch '${mark}'`, entry });
    entry.stopped = { reason: 'x' };
    assert.equal((await p).code, 130);
    const dir = project();
    let asked = false;
    const runner = offloadRunner({ runCommand: async () => { asked = true; return { code: 0 }; } });
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x']);
    const rev = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const r = await runner({ root: dir, run: { id: 1, rev }, cfg: { gate: 'true', timeoutMin: 5, requires: [] }, write: () => {}, phase: () => {}, entry });
    assert.deepEqual([r.code, asked, fs.existsSync(mark)], [130, false, false]);
  });

  test('a tool that ping does not list is asked for by name', async () => {
    assert.equal((await go({ command: 'true', requires: ['git', 'osd-test-tool'] })).code, 0);
    assert.match((await go({ command: 'true', requires: ['osd-no-such-tool'] })).fallback, /lacks osd-no-such-tool/);
  });

  test('a build Mac of an older version is not said to lack what it cannot tell', () => {
    assert.deepEqual(offload.missingTools({ v: 3, tools: ['git'] }, ['git', 'bun', 'cargo']), ['cargo']);
    assert.deepEqual(offload.missingTools({ v: 2 }, ['cargo']), []);
  });
});

test('full gates and other builds run side by side while slots and memory last, and nothing waits for a gate', { skip: process.platform !== 'darwin' }, async () => {
  const cfg = JSON.parse(fs.readFileSync(file('config'))), slots = (n) => fs.writeFileSync(path.join(home, '.openspec-offload', 'config'), `SLOTS=${n}\nWATCH_SEC=2\n`);
  const mem = (buildMemGB) => fs.writeFileSync(file('config'), JSON.stringify({ ...cfg, buildMemGB }));
  const stop = path.join(base, 'gate-stop'), dir = project(), up = Promise.withResolvers();
  fs.writeFileSync(path.join(dir, 'pom.xml'), '<project/>');
  // a build of a session, as the hook starts it: a process of its own
  const mvn = path.join(bin, 'mvn'); exe(mvn, '#!/bin/sh\necho "built by $HOME"\n');
  const build = () => { const t0 = Date.now(), r = spawnSync(process.execPath, [new URL('../offload.mjs', import.meta.url).pathname, 'run', '--', 'mvn -B test'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SHELL: '/bin/sh' } }); return { ms: Date.now() - t0, there: r.stdout.includes(`built by ${home}`), err: r.stderr, code: r.status }; };
  slots(2);
  const gate = go({ command: `echo started; while [ ! -f '${stop}' ]; do sleep 0.1; done`, onData: (d) => { if (String(d).includes('started')) up.resolve(); }, timeoutMin: 1 });
  try {
    await up.promise;
    const b = build(); assert.deepEqual([b.code, b.there], [0, true], b.err);
    const second = await go({ command: 'true' }); assert.deepEqual([second.fallback, second.code], [undefined, 0]);
    mem(9999); // not enough for one more
    const third = await go({ command: 'true' }); assert.match(third.fallback, /mini: a full gate is running there and the memory is not enough for one more build/);
    mem(0);
    slots(1); // the gate has the only one
    const c = build(); assert.deepEqual([c.code, c.there], [0, false], c.err); assert.match(c.err, /a full gate is running there — running it here/); assert.ok(c.ms < 5000, `${c.ms} ms`);
  } finally { fs.writeFileSync(stop, ''); assert.equal((await gate).code, 0); }
  mem(9999); assert.equal((await go({ command: 'true' })).code, 0); // alone it always may
  assert.equal(offload.memFree({ memGB: 16, memUsedGB: 10, vmMemMB: 8192, vmUsedGB: 6 }), 4);
  fs.writeFileSync(file('config'), JSON.stringify(cfg));
});
