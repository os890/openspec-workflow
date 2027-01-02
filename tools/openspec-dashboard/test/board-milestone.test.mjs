// The milestone picked above the board (index.html): remembered per project.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('the picked milestone stays in its project', () => {
  const mem = new Map(), ui = { ms: '', state: { projectId: 'a' } };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const src = html.slice(html.indexOf('const msKey ='), html.indexOf('function renderBoard(s)'));
  const { msPick, msRecall } = new Function('ui', 'localStorage', `${src}; return { msPick, msRecall };`)(ui, localStorage);
  msRecall('a'); msPick('M1');
  msRecall('a'); assert.equal(ui.ms, 'M1');
  ui.state = { projectId: 'b' }; msRecall('b'); assert.equal(ui.ms, ''); // M1 of another project
  ui.state = { projectId: 'a' }; msRecall('a'); assert.equal(ui.ms, 'M1');
  assert.ok(!/setItem\('osd-ms'/.test(html));
});

test('a milestone without history says so instead of drawing empty charts', () => {
  const ui = { ms: '' }, src = html.slice(html.indexOf('function chartsIdle(s)'), html.indexOf('function chartsHtml('));
  const chartsIdle = new Function('ui', 'chartShown', `${src}; return chartsIdle;`)(ui, (s) => s.changes.filter((c) => !ui.ms || c.milestone === ui.ms));
  const s = { milestones: [{ id: 'M2', title: 'A' }, { id: 'M2b', title: 'B' }, { id: 'M7', title: 'C' }], changes: [{ milestone: 'M2', status: 'archived' }, { milestone: 'M2', status: 'proposed' }, { milestone: 'M7', status: 'proposed' }] };
  assert.equal(chartsIdle(s), null);
  ui.ms = 'M2'; assert.equal(chartsIdle(s), null);
  ui.ms = 'M2b'; assert.match(chartsIdle(s).text, /M2b "B" has no tickets/);
  ui.ms = 'M7'; assert.match(chartsIdle(s).text, /M7 "C" has not started yet \(1 ticket planned\)/);
});

test('a finished milestone is only its id until it is picked; the rest is in the tooltip', () => {
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const src = page.slice(page.indexOf('const msDone ='), page.indexOf('// the milestone picked above the board: remembered'));
  const { msFinished, msFilterBtn } = new Function('isDone', 'esc', `${src}; return { msFinished, msFilterBtn };`)((c) => c.status === 'archived', (x) => String(x).replace(/&/g, '&amp;'));
  const done = [{ milestone: 'M1', status: 'archived' }], text = (x) => x.replace(/<[^>]*>/g, '');
  const btn = (on, short) => msFilterBtn('M1', '<b>M1</b>Maintain & test', done, 'Maintain & test', on, short);
  assert.equal(text(btn(false, true)), 'M1✓');
  assert.match(btn(false, true), /title="M1 Maintain &amp; test · 1\/1"/);
  assert.equal(text(btn(true, true)), 'M1Maintain & test 1/1');
  assert.equal(text(btn(false, false)), text(btn(true, true)));
  const s = { changes: [...done, { milestone: 'M2', status: 'proposed' }] };
  assert.deepEqual([['M1'], ['M2', 'complete'], ['M3', 'complete'], ['M4', 'planned']].map(([id, status]) => msFinished(s, { id, status, title: 'x' })), [true, false, true, false]);
});

test('the backlog shows a draft that has no row in the roadmap', () => {
  const src = html.slice(html.indexOf('const BL_MOVABLE ='), html.indexOf('function backlogHtml(')) + html.slice(html.indexOf('function backlogHtml('), html.indexOf('\n}\n', html.indexOf('function backlogHtml(')) + 3);
  const same = (x) => String(x ?? '');
  const deps = { ui: { ms: '' }, AGENT_TOKEN: null, isTicket: () => true, isDone: () => false, esc: same, title: same, pct: () => 0, stVar: same, columnLabel: same, dcAwayText: same, dcReady: () => true, dcPending: () => true, ntDoneHtml: same, ntHtml: same };
  const backlogHtml = new Function(...Object.keys(deps), `${src}; return backlogHtml;`)(...Object.values(deps));
  const changes = [{ name: 'add-csv-export', milestone: null, status: 'proposed', seq: 1, context: '', goal: '' }];
  assert.match(backlogHtml({ milestones: [], changes }, changes, null), /Drafts not in the roadmap[\s\S]*add-csv-export/);
});
