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

test('with remote on, the board says that no build Mac answers, or what one lacks', () => {
  assert.match(draw([], { remote: true, ui: { ciHosts: [{ name: 'mini', ok: false }] } }), /No build Mac answers/);
  assert.match(draw([], { remote: true, ui: { ciHosts: [{ name: 'mini', ok: true, missing: ['cargo'] }] } }), /mini lacks cargo/);
  assert.ok(!draw([], { remote: true, ui: { ciHosts: [{ name: 'mini', ok: true, missing: [] }] } }).includes('ci-warn'));
});
