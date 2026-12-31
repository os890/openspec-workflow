// node --test test/  (the sessions on the project cards: the function of index.html, without a browser)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gatesRunning, progressOf } from '../ci.mjs';
import { reviewsPending } from '../review.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const src = html.slice(html.indexOf('function ovSessHtml('), html.indexOf('async function openTermOverview('));
const render = new Function('ago', `${src}; return ovSessHtml;`)((t) => `t${t}`);
const shown = (...list) => [...render(list).matchAll(/class="ov-sess (\w+)"[^>]*><span class="dot"><\/span>([^<]*)/g)].map((m) => `${m[1]}: ${m[2]}`);
const s = (x) => ({ pid: 1, prompt: 'do it', t: 5, ...x });

test('a question or an error is blocked, a done turn finished, else working', () => {
  assert.deepEqual(shown(s({ asking: true })), ['blocked: session blocked: needs your answer · t5']);
  assert.deepEqual(shown(s({ waiting: true, error: true })), ['blocked: session blocked: ended with an error · t5']);
  assert.deepEqual(shown(s({ waiting: true })), ['finished: session finished · t5']);
  assert.deepEqual(shown(s({ waiting: true, prompt: null, ctx: { used: 9 } })), ['finished: session finished · t5']); // /goal
  assert.deepEqual(shown(s({ listening: true, waiting: false })), ['finished: session finished · t5']);
  assert.deepEqual(shown(s({})), ['working: session working']);
});
test('several sessions: one entry per state, the blocked ones first, the latest time', () => {
  assert.deepEqual(shown(s({}), s({ waiting: true }), s({ waiting: true, t: 9 }), s({ asking: true })),
    ['blocked: session blocked: needs your answer · t5', 'finished: 2 sessions finished · t9', 'working: session working']);
});
test('the time is that of the state, not of the file; with sub-agents at work it is not finished', () => {
  assert.deepEqual(shown(s({ waiting: true, since: 2 })), ['finished: session finished · t2']);
  assert.deepEqual(shown(s({ waiting: true, agentsWorking: 2 })), ['working: session working']);
  assert.deepEqual(shown(s({ asking: true, agentsWorking: 2 })), ['blocked: session blocked: needs your answer · t5']);
});
test('a done turn is not finished while a command it started still runs', () => {
  assert.deepEqual(shown(s({ waiting: true, shell: true })), ['working: session still running in the background']);
  assert.deepEqual(shown(s({ asking: true, shell: true })), ['blocked: session blocked: needs your answer · t5']);
});
test('the last activity counts sessions and their sub-agents; active projects keep their places', () => {
  const at = new Function('ovSessOf', `${['ovSessAll', 'ovActive'].map((n) => html.match(new RegExp(`const ${n} = .*`))[0]).join('\n')}; return ovActive;`)((id) => (id === 'a' ? [{ active: 9 }, {}] : []));
  assert.deepEqual([at({ id: 'a', lastActivity: 5 }), at({ id: 'b', lastActivity: 5 }), at({ id: 'c' })], [9, 5, null]);
  const sort = new Function(`${html.slice(html.indexOf('function ovSort('), html.indexOf('// one entry per state'))}; return ovSort;`)();
  const now = 100 * 60e3, min = (m) => now - m * 60e3;
  assert.deepEqual(sort([['old', min(50)], ['x', min(3)], ['y', min(0)], ['mid', min(20)], ['none', null]], (p) => p[1], now).map((p) => p[0]), ['x', 'y', 'mid', 'old', 'none']);
});
test('not shown: ended, without a process, the dashboard\'s own, never given anything to do', () => {
  assert.deepEqual(shown(s({ ended: true }), s({ pid: undefined }), s({ dashboardJob: 'j' }), s({ waiting: true, prompt: null })), []);
});
test('a card shows only the sessions of its own project', () => {
  const line = html.match(/const ovSessOf = .*/)[0];
  const elsewhere = [s({ sessionId: 'a', projectId: 'app', asking: true }), s({ sessionId: 'b', projectId: 'app--m5-1', waiting: true }), s({ sessionId: 'c', projectId: null })];
  const of = new Function('ag', 'ovErrs', `${line}; return ovSessOf;`)({ view: { elsewhere } }, new Map([['b', { t: 5, error: true }]]));
  assert.deepEqual(['app', 'app--m5-1', 'blog'].map((id) => of(id).map((x) => [x.sessionId, x.error])), [[['a', false]], [['b', true]], []]);
});
test('one card per project, with the sessions and the activity of its worktrees', () => {
  const lines = ['ovCards', 'ovSessAll', 'ovActive'].map((n) => html.match(new RegExp(`const ${n} = .*`))[0]).join('\n');
  const { ovCards, ovSessAll, ovActive } = new Function('ovSessOf', `${lines}; return { ovCards, ovSessAll, ovActive };`)((id) => [{ id, active: id === 'app--m2' ? 7 : 1 }]);
  const cards = ovCards([{ id: 'app' }, { id: 'app--m1', worktreeOf: 'app', lastActivity: 5 }, { id: 'app--m2', worktreeOf: 'app' }, { id: 'blog' }, { id: 'gone--m1', worktreeOf: 'gone' }]);
  assert.deepEqual(cards.map((p) => [p.id, ovSessAll(p).map((x) => x.id), ovActive(p)]), [['app', ['app', 'app--m1', 'app--m2'], 7], ['blog', ['blog'], 1], ['gone--m1', ['gone--m1'], 1]]);
});
test('the line on a card: blocked sessions and pending reviews, not finished or working ones', () => {
  const needs = new Function(`${src}; return { ovNeeds, ovMarked, ovSeen };`)();
  const of = (list, reviews) => needs.ovNeeds(list.map((x, i) => s({ sessionId: `s${i}`, ...x })), reviews);
  assert.deepEqual(of([{ asking: true }, { waiting: true, error: true, since: 2 }], [{ branch: 'staging', ahead: 3 }]), ['asking:s0:5', 'error:s1:2', 'review:staging:3']);
  assert.deepEqual(of([{ waiting: true }, {}, { waiting: true, shell: true }, { asking: true, ended: true }, { error: true, waiting: true, agentsWorking: 1 }]), []);
  // clicked: gone for what was needed then, back for something new or once it is forgotten (back on the overview)
  const asks = of([{ asking: true }]);
  assert.equal(needs.ovMarked('app', asks), true);
  needs.ovSeen.set('app', asks);
  assert.deepEqual([needs.ovMarked('app', asks), needs.ovMarked('app', of([{ asking: true, t: 9 }])), needs.ovMarked('blog', asks), needs.ovMarked('app', [])], [false, true, true, false]);
  needs.ovSeen.clear();
  assert.equal(needs.ovMarked('app', asks), true);
});
test('a running full gate is shown with its progress, not a queued or finished one', () => {
  const lines = ['gateFar', 'ciWhere', 'ovGateHtml'].map((n) => html.match(new RegExp(`const ${n} = .*`))[0]).join('\n');
  const gate = new Function('dur', 'esc', 'Date', `${lines}; return ovGateHtml;`)((ms) => `${ms} ms`, String, { now: () => 10 });
  const run = { id: 3, state: 'running', phase: 'gate', milestones: ['M6'], t0: 7 }, others = [{ id: 4, state: 'queued' }, { id: 2, state: 'green' }];
  const text = (...runs) => gate(gatesRunning({ runs })).replace(/<[^>]*>/g, '');
  assert.equal(text(others[0], { ...run, progress: 0, lastMs: 9 }, others[1]), 'full gate running for M6 · 0 % · 3 ms (last time 9 ms)');
  assert.equal(text(run), 'full gate running for M6 · 3 ms'); // no green run yet
  // where: here, on a build Mac, or not yet on one
  assert.deepEqual([{ runner: 'local' }, { runner: 'remote', host: 'mini' }, { runner: 'remote' }].map((x) => text({ ...run, ...x })), ['here', 'on mini', 'on a build Mac, once one is free'].map((w) => `full gate running ${w} for M6 · 3 ms`));
  assert.deepEqual([text(...others), gate(gatesRunning(null)), gate(undefined)], ['', '', '']);
});
test('the progress: the share of the last green output, whatever the order and the numbers', () => {
  const green = '# run 1\n✓ 1 copies (3ms)\n✓ 2 moves (4ms)\n✓ 3 deletes\nok in 12 s\n';
  assert.equal(progressOf('# run 2\n✓ 1 new test\n✓ 2 moves (9ms)\n✓ 3 copies (1ms)\n', green), 50);
  assert.deepEqual([progressOf('', green), progressOf(green, green), progressOf(green, '')], [0, 99, null]);
});
test('a review that waits is shown, not one that was sent back or is approved', () => {
  const card = new Function('esc', `${html.match(/const ovReviewHtml = .*/)[0]}; return ovReviewHtml;`)(String);
  const b = (name, state, x = {}) => ({ name, state, milestones: [], ahead: 1, conflicts: [], ...x });
  const text = (...branches) => [...card(reviewsPending({ branches })).matchAll(/<\/span>([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(text(b('staging', 'in-review', { milestones: ['M6', 'M7'] }), b('staging-m5.1', 'in-review', { conflicts: ['a.rs'] }), b('x', 'changes-requested'), b('y', 'none')),
    ['review pending: M6, M7', 'review pending: 1 commit (has conflicts)']);
  assert.deepEqual([card(reviewsPending(null)), card(undefined)], ['', '']);
});

test('a read-only device gets neither the chats nor what Claude does', () => {
  const s = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8'), at = s.indexOf('const overview = (ro');
  const overview = new Function('projects', 'parkedList', 'parkedState', 'AGENT', 'discoveryView', `${s.slice(at, s.indexOf('\n', at))}\nreturn overview;`)([{ summary: () => ({ name: 'a', agent: { session: 'x' } }) }], () => [], {}, true, () => ({ chat: 1 }));
  assert.deepEqual([overview().projects[0].agent, overview().discovery], [{ session: 'x' }, { chat: 1 }]);
  assert.deepEqual([overview(true).projects[0], overview(true).discovery], [{ name: 'a', agent: null }, null]);
});

test('the project picker leaves out worktrees, but not one whose project is not followed', () => {
  const pickable = new Function(`${html.slice(html.indexOf('const pickable ='), html.indexOf('const ovCards ='))}; return pickable;`)();
  assert.deepEqual(pickable([{ id: 'app' }, { id: 'app--m4', worktreeOf: 'app' }, { id: 'x--m1', worktreeOf: 'x' }]).map((p) => p.id), ['app', 'x--m1']);
});
test('the session list says when a session needs an answer', () => {
  const label = new Function('termMs', 'ago', `${html.match(/const termLabel = .*/)[0]}; return termLabel;`)(() => 'M1', () => 'now');
  assert.deepEqual([{ asking: true }, { waiting: true }, {}, { asking: true, ended: true }].map((x) => label({ sessionId: '12345678', typeable: true, ...x }).split(' · ').slice(0, 2).join(' ')), ['? M1 needs your answer', 'M1 waiting', '● M1 working', 'M1 ended']);
});
