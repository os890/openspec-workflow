// node --test test/  (local CI on a build Mac: offload-remote.sh runs here, behind a stand-in for ssh, in a temp home)
import { test, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
exe(path.join(base, 'ssh'), `#!/bin/bash\nfor w; do :; done\nexec env HOME='${home}' SSH_ORIGINAL_COMMAND="$w" /bin/bash '${script}' serve\n`);
process.env.XDG_STATE_HOME = path.join(base, 'state');
process.env.OSD_OFFLOAD_SSH = path.join(base, 'ssh');
const offload = await import('../offload.mjs');
const { offloadRunner, stepScript } = await import('../ci.mjs');
fs.mkdirSync(offload.DIR, { recursive: true });
fs.mkdirSync(path.join(home, '.openspec-offload'), { recursive: true });
fs.writeFileSync(path.join(home, '.openspec-offload', 'config'), 'SLOTS=8\nWATCH_SEC=2\n');
const F = fs.readFileSync(new URL('../offload.mjs', import.meta.url), 'utf8');
const file = (k) => path.join(offload.DIR, F.match(new RegExp(`\\b${k}: path\\.join\\(DIR, '([^']+)'\\)`))[1]);
fs.writeFileSync(file('config'), JSON.stringify({ on: true, hosts: [{ name: 'mini', address: 'mini.local', user: 'u' }] }));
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
    const r = await go({ command: stepScript({ gate: 'test -d "$TMPDIR" && echo "tmp=$TMPDIR" && exit 3' }, { OPENSPEC_CI_RUN: '7' }) });
    assert.equal(r.code, 3, r.fallback ?? r.out);
    const tmp = r.out.match(/^tmp=(.*osd-ci-7-.*)$/m)?.[1];
    assert.ok(tmp, r.out);
    assert.ok(!fs.existsSync(tmp));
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
