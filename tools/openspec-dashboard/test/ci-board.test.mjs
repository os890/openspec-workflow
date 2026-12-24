// node --test test/  (the Local CI box of the board: the function of index.html, without a browser)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const src = html.slice(html.indexOf('const CI_ST = {'), html.indexOf('const ciPost ='));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const draw = (runs, { ui = {}, ...ci } = {}) => new Function('esc', 'dur', 'ago', 'AGENT_TOKEN', 'ui', `${src}; return ciBanner;`)(esc, (ms) => `${ms} ms`, () => 'now', 't', ui)({ ci: { branch: 'local-ci', main: 'main', ahead: 1, remote: false, runs, ...ci } });
const run = (id, state, more = {}) => ({ id, state, rev: 'a'.repeat(40), milestones: [`M${id}`], ...more });

test('every state of a run can be drawn, alone and with the others', () => {
  const all = ['queued', 'running', 'green', 'red', 'held', 'superseded', 'stopped'].map((s, i) => run(i + 1, s)).reverse();
  for (const r of all) assert.ok(draw([r]).includes('Local CI'), r.state);
  assert.ok(draw(all).includes('Local CI'));
});

test('waiting runs are listed with their milestones, the oldest first', () => {
  assert.match(draw([run(3, 'queued'), run(2, 'queued'), run(1, 'running')]), /2 waiting: <b>M2<\/b>, <b>M3<\/b>/);
});

test('a stopped run offers Run again until something brought it', () => {
  const again = 'data-ci-act="rerun" data-ci-id="1"';
  assert.ok(draw([run(1, 'stopped')]).includes(again));
  assert.ok(!draw([run(2, 'queued', { rerunOf: 1 }), run(1, 'stopped')]).includes(again));
  assert.ok(!draw([run(2, 'green'), run(1, 'stopped')]).includes(again));
});

test('a red run that runs again offers neither a fix nor another run meanwhile', () => {
  const h = draw([run(2, 'queued', { rerunOf: 1 }), run(1, 'red')]);
  assert.match(h, /runs again as #2/);
  assert.ok(!h.includes('data-ci-fix') && !h.includes('data-ci-act="rerun"'));
});

test('a red run whose fix is in the gate has no buttons and is not red, until that fails too', () => {
  const red = run(1, 'red', { fix: 'M1.1', failures: ['test a ... FAILED'] }), fix = (state) => run(2, state, { milestones: ['M1.1'] });
  const drawn = (...runs) => draw(runs, { fixes: { 'M1.1': 1 } });
  const loud = (h) => ['data-ci-fix="1"', 'data-ci-act="rerun" data-ci-id="1"', 'data-ci-act="dismiss" data-ci-id="1"', 'test a ... FAILED', 'ci-banner red'].map((x) => h.includes(x));
  assert.match(drawn(fix('running'), red), /its fix runs as #2/);
  assert.match(drawn(fix('queued'), red), /its fix waits to run as #2/);
  for (const s of ['running', 'queued']) assert.deepEqual(loud(drawn(fix(s), red)), [false, false, false, false, false]);
  for (const s of ['red', 'stopped', 'held']) assert.deepEqual(loud(drawn(fix(s), red)), [true, true, true, true, true], s);
  assert.deepEqual(loud(drawn(run(2, 'running', { fixFor: [1] }), red)), [true, true, true, true, true]); // "Run anyway" of another milestone, not its fix
});

test('with remote on, the board says that no build Mac answers, or what one lacks', () => {
  assert.match(draw([], { remote: true, ui: { ciHosts: [{ name: 'mini', ok: false }] } }), /No build Mac answers/);
  assert.match(draw([], { remote: true, ui: { ciHosts: [{ name: 'mini', ok: true, missing: ['cargo'] }] } }), /mini lacks cargo/);
  assert.ok(!draw([], { remote: true, ui: { ciHosts: [{ name: 'mini', ok: true, missing: [] }] } }).includes('ci-warn'));
});
