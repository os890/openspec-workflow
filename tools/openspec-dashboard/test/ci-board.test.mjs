// node --test test/  (the Local CI box of the board: the function of index.html, without a browser)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const src = html.slice(html.indexOf('const CI_ST = {'), html.indexOf('const ciPost ='));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const draw = (runs, { ui = {}, view = null, review = null, ...ci } = {}) => new Function('esc', 'dur', 'ago', 'AGENT_TOKEN', 'ui', 'ag', 'hrefFor', 'location', `${src}; return ciBanner;`)(esc, (ms) => `${ms} ms`, () => 'now', 't', ui, { view }, (id) => `/?project=${id}`, { href: 'http://localhost/' })({ projectId: 'app', review, ci: { branch: 'local-ci', main: 'main', ahead: 1, remote: false, runs, ...ci } });
const run = (id, state, more = {}) => ({ id, state, rev: 'a'.repeat(40), milestones: [`M${id}`], ...more });

test('every state of a run can be drawn, alone and with the others', () => {
  const all = ['queued', 'running', 'green', 'red', 'held', 'superseded', 'stopped'].map((s, i) => run(i + 1, s)).reverse();
  for (const r of all) assert.ok(draw([r]).includes('Local CI'), r.state);
  assert.ok(draw(all).includes('Local CI'));
});

test('waiting runs are listed with their milestones, the oldest first', () => {
  assert.match(draw([run(3, 'queued'), run(2, 'queued'), run(1, 'running')]), /2 waiting: <b>M2<\/b>, <b>M3<\/b>/);
});

test('a revision with only .md files says why no gate ran', () => {
  assert.match(draw([run(1, 'green', { skipped: 'docs', merged: { to: 'main', at: 1 } })]), /<b>M1<\/b> is in main <span class="muted">· no full gate: only \.md or OpenSpec yaml files changed · now/);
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
  for (const s of ['stopped', 'held']) assert.deepEqual(loud(drawn(fix(s), red)), [true, true, true, true, true], s);
  assert.deepEqual(loud(drawn(run(2, 'running', { fixFor: [1] }), red)), [true, true, true, true, true]); // "Run anyway" of another milestone, not its fix
});

test('a red fix has the buttons, not the run it was for', () => {
  const h = draw([run(2, 'red', { milestones: ['M1.1'] }), run(1, 'red', { fix: 'M1.1' })], { fixes: { 'M1.1': 1 } });
  assert.match(h, /its fix was red too, as #2/);
  assert.deepEqual([...h.matchAll(/data-ci-(?:fix|act)="\w+"/g)].map((m) => m[0]), ['data-ci-fix="2"', 'data-ci-act="rerun"', 'data-ci-act="dismiss"']);
  assert.ok(h.includes('ci-banner red'));
  // the same failure again gets no fix of its own: the first one keeps its buttons
  assert.ok(draw([run(2, 'red', { milestones: ['M1.1'], duplicateOf: 1 }), run(1, 'red', { fix: 'M1.1' })], { fixes: { 'M1.1': 1 } }).includes('data-ci-fix="1"'));
});

test('no buttons while a session works on the fix, or the fix waits for its review', () => {
  const red = run(1, 'red', { fix: 'M1.1', t1: 100 }), fixes = { 'M1.1': 1 };
  const buttons = (x) => /data-ci-(fix|act)/.test(draw([red], { fixes, ...x }));
  const view = (x) => ({ view: { gateFixes: [{ milestone: 'M1.1', project: 'app--m1-1' }], sessions: [], elsewhere: [{ sessionId: 's1', pid: 1, projectId: 'app--m1-1', since: 50, ...x }] } });
  const h = draw([red], { fixes, ...view({}) });
  assert.match(h, /a session works on its fix M1\.1/);
  assert.match(h, /href="\/\?project=app--m1-1&amp;panel=chat&amp;term=s1">Open the session/);
  assert.ok(!h.includes('ci-banner red'));
  assert.deepEqual([view({}), view({ asking: true }), view({ waiting: true, since: 200 })].map(buttons), [false, false, false]);
  // there from the fix before and not told anything yet; ended; another project's; none
  assert.deepEqual([view({ waiting: true }), view({ ended: true }), view({ projectId: 'app' }), {}].map(buttons), [true, true, true, true]);
  const review = (state) => ({ review: { branches: [{ name: 'staging-m1.1', state, milestones: ['M1.1'] }] } });
  assert.match(draw([red], { fixes, ...review('in-review') }), /its fix M1\.1 waits for your review/);
  assert.deepEqual([review('in-review'), review('changes-requested')].map(buttons), [false, true]);
});

test('with remote on, the board says that no build Mac answers, or what one lacks', () => {
  assert.match(draw([], { remote: true, ui: { ciHosts: [{ name: 'mini', ok: false }] } }), /No build Mac answers/);
  assert.match(draw([], { remote: true, ui: { ciHosts: [{ name: 'mini', ok: true, missing: ['cargo'] }] } }), /mini lacks cargo[\s\S]*data-ci-node="mini"/);
  assert.ok(!draw([], { remote: true, ui: { ciHosts: [{ name: 'mini', ok: true, missing: [] }] } }).includes('ci-warn'));
});

test('"Fixed in…" lists the milestones that may be the fix; the one picked is waited for, and can be changed', () => {
  const red = (more) => run(1, 'red', { fixChoices: ['M1.2'], failures: ['test a ... FAILED'], ...more });
  assert.ok(!draw([red({ fixChoices: [] })]).includes('Fixed in…'));
  const h = draw([red()]);
  assert.ok(h.includes('data-ci-pick="1"') && h.includes('data-ci-fix="1"') && !h.includes('data-ci-link'));
  assert.match(draw([red()], { ui: { ciPick: 1 } }), /data-ci-link="1" data-ci-ms="M1\.2"/);
  const picked = { fixes: { 'M1.2': 1 }, linked: [{ milestone: 'M1.2', dir: '/app' }] }, fixed = red({ fix: 'M1.2', fixChoices: [] });
  const p = draw([fixed], picked);
  assert.match(p, /its fix M1\.2 is in progress/);
  assert.ok(p.includes('Change…') && !p.includes('data-ci-fix') && !p.includes('data-ci-act="dismiss"') && !p.includes('ci-banner red'));
  assert.match(draw([fixed], { ...picked, ui: { ciPick: 1 } }), /data-ci-link="1" data-ci-ms="" ?>Not in M1\.2/);
  // in the gate: nothing to change any more; red or stopped there: the buttons are back
  assert.ok(!draw([run(2, 'running', { milestones: ['M1.2'] }), fixed], picked).includes('Change…'));
  assert.ok(draw([run(2, 'red', { milestones: ['M1.2'] }), fixed], picked).includes('data-ci-fix="2"'));
  assert.ok(draw([run(2, 'stopped', { milestones: ['M1.2'] }), fixed], picked).includes('data-ci-fix="1"'));
});
