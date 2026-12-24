// node --test test/  (the git history: main's line in the graph, and the log of a real repository)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const html = read('../index.html'), server = read('../server.mjs');
const { ghLanes, ghSvg } = new Function(`${html.slice(html.indexOf('const GH_COLORS'), html.indexOf('const ghDate ='))}; return { ghLanes, ghSvg };`)();
const gitLog = new Function('spawn', 'path', 'process', `${server.slice(server.indexOf('const GIT_SAFE ='), server.indexOf('async function gitShow('))}; return gitLog;`)(spawn, path, process);

const c = (h, p, main = false, mainUp = main && !!p) => ({ h, p: p ? p.split(' ') : [], main, mainUp });
const cols = (cs, main = true) => ghLanes(cs, [], main).rows.map((r) => r.col);

test('main keeps the left column when a newer branch stands above it', () => {
  const cs = [c('f2', 'f1'), c('f1', 'm1'), c('m2', 'm1', true), c('m1', '', true)];
  assert.deepEqual(cols(cs), [1, 1, 0, 0]);
  assert.deepEqual(cols(cs, false), [0, 0, 1, 0]); // without a main: first come, first served
  const [top, , tip] = ghLanes(cs, [], true).rows;
  assert.ok(!ghSvg(top, 2, true).includes('#4f6bed')); // no line of main above its last commit
  assert.equal(tip.incoming, false);
});
test('a commit without a line never lands in the left column', () => {
  assert.deepEqual(cols([c('m1', '', true), c('x', '')]), [0, 1]);
});
test('main goes on over commits that are left out, and over pages', () => {
  const cs = [c('m9', 't8', true, false), c('t8', 't7'), c('m5', 't4', true, false)];
  const { rows, lanes } = ghLanes(cs.slice(0, 2), [], true);
  assert.deepEqual(rows.map((r) => r.col), [0, 1]);
  const next = ghLanes(cs.slice(2), lanes, true).rows[0];
  assert.deepEqual([next.col, next.incoming], [0, true]);
});

test('the log names the commits of main and shows only the lines asked for', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-history-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let time = 1700000000;
  const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a],
    { stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_DATE: `${++time} +0000`, GIT_COMMITTER_DATE: `${time} +0000` } });
  const commit = (s) => git('commit', '-q', '--allow-empty', '-m', s);
  git('init', '-q', '-b', 'main');
  commit('m1'); git('checkout', '-q', '-b', 'topic'); commit('t1');
  git('checkout', '-q', 'main'); commit('m2'); git('merge', '-q', '--no-ff', '-m', 'm3', 'topic');
  git('checkout', '-q', '-b', 'work'); commit('w1'); git('branch', 'other', 'topic'); git('checkout', '-q', 'other'); commit('o1'); git('checkout', '-q', 'work');
  const log = async (q) => { const r = await gitLog(dir, q); return r.commits.map((x) => x.s + (x.main ? '*' : '')).join(' '); };
  assert.equal(await log({}), 'o1 w1 m3* m2* t1 m1*');
  assert.equal(await log({ main: true }), 'm3* m2* m1*');
  assert.equal(await log({ cur: true }), 'w1 m3* m2* m1*');
  git('checkout', '-q', 'other');
  assert.equal(await log({ cur: true }), 'o1 t1 m1*');
  assert.equal(await log({ main: true, cur: true }), 'o1 m3* m2* t1 m1*');
  assert.equal((await gitLog(dir)).main, 'main');
  git('branch', '-m', 'main', 'trunk');
  const none = await gitLog(dir, { main: true }); // no main: everything, nothing marked
  assert.equal(none.main, null);
  assert.ok(none.commits.length === 6 && none.commits.every((x) => !x.main));
});
