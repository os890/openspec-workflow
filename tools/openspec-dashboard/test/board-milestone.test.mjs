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
