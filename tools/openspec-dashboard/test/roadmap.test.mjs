// node --test test/  (made-up roadmaps: the shapes agents write, each one the board must read)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoadmap, milestoneOf, parseTasks, parseRange, parseNumberList, nextLabel } from '../roadmap.mjs';

const table = (labels) => ['| Order | Change | Area | Depends on | Goal |', '|---|---|---|---|---|', ...labels.map((l) => `| ${l} | \`change-${l}\` | app | — | Goal ${l}. |`)].join('\n');
const ms = (md) => parseRoadmap(md).milestones.map((m) => ({ id: m.id, from: m.from, to: m.to, labels: m.labels, status: m.status }));

test('a one-line milestone header', () => {
  const r = parseRoadmap(`${table(['1', '2', '3'])}\n\n## Milestones\n\n- **M1 "Walking skeleton"** (1–3): the build and one slice.\n`);
  assert.deepEqual(r.milestones.map((m) => [m.id, m.title, m.from, m.to, m.status]), [['M1', 'Walking skeleton', 1, 3, null]]);
  assert.equal(r.milestones[0].summary, 'the build and one slice.');
  assert.deepEqual(r.warnings, []);
});

test('parentheses that wrap onto the next lines', () => {
  const md = [
    '- **M3 "Imports"** (44–53 with 48a and 49, planned 2026-01-05, reopened 2026-01-06; working assumptions in',
    '  `docs/notes.md` until answered; complete, closed by row 53): every import mode,',
    '  with its reports.',
    '- **M3c "Modes"** (57, planned 2026-01-08 by the maintainer as a follow-up milestone with only',
    '  this ticket; no closing row): two modes.',
  ].join('\n');
  const r = parseRoadmap(md);
  assert.deepEqual(ms(md), [
    { id: 'M3', from: 44, to: 53, labels: ['48a'], status: 'complete' },
    { id: 'M3c', from: 57, to: 57, labels: [], status: null },
  ]);
  assert.equal(r.milestones[0].summary, 'every import mode, with its reports.');
  assert.deepEqual(r.warnings, []);
});

test('parentheses inside the parentheses', () => {
  assert.deepEqual(ms('- **M2 "UI"** (22–40; the GUI follows the prototype (reviewed 2026-01-03)): screens'), [{ id: 'M2', from: 22, to: 40, labels: [], status: null }]);
});

test('the status of a milestone', () => {
  const r = parseRoadmap('- **M1 "Track"** (3–9) ✓ closed 2026-01-22: accounts first');
  assert.deepEqual(r.milestones.map((m) => [m.from, m.to, m.status, m.summary]), [[3, 9, 'complete', 'accounts first']]);
  assert.deepEqual(ms('- **M5 "Search"** (60–62; in review): search').map((m) => m.status), ['in review']);
  assert.deepEqual(ms('- **M5 "Search"** (60–62, in progress): search').map((m) => m.status), ['in progress']);
  assert.deepEqual(ms('- **M5 "Search"** (60–62; planned 2026-01-09): search').map((m) => m.status), [null]);
});

test('a milestone without rows yet', () => {
  const r = parseRoadmap('- **M4 "Expert mode"** (not planned in rows yet; after M3, whose entities it shows): a second mode');
  assert.deepEqual(ms('- **M4 "Expert mode"** (not planned in rows yet; after M3): x'), [{ id: 'M4', from: null, to: null, labels: [], status: null }]);
  assert.deepEqual(r.warnings, []);
});

test('rows with a letter and a rework milestone', () => {
  const md = `${table(['10', '11', '11a', '12', '12a', '13'])}\n\n- **M2 "Lists"** (10–12 with 11a; complete): lists\n- **M2.1 "Rework of M2"** (12a; rework): the review feedback\n- **M3 "Search"** (13): search\n`;
  const r = parseRoadmap(md);
  const of = (l) => milestoneOf(r.milestones, l)?.id ?? null;
  assert.deepEqual(['10', '11', '11a', '12', '12a', '13', '14'].map(of), ['M2', 'M2', 'M2', 'M2', 'M2.1', 'M3', null]);
  assert.deepEqual(r.milestones[1], { id: 'M2.1', title: 'Rework of M2', from: null, to: null, labels: ['12a'], status: 'rework', summary: 'the review feedback' });
  assert.deepEqual(r.warnings, []);
});

test('a row with a letter in the range of its number belongs to that milestone', () => {
  const r = parseRoadmap(`${table(['3', '3a', '4'])}\n- **M1 "One"** (1–4): x\n`);
  assert.equal(milestoneOf(r.milestones, '3a').id, 'M1');
});

test('rows with more than one letter (after 1z comes 1za)', () => {
  const md = `${table(['1', '1a', '1x', '1y', '1z', '1za', '1zb', '1zc', '2'])}\n\n- **M0 "Build"** (1, 1a; complete): x\n- **M0c "Follow-ups"** (1x–1z, 1za–1zc; planned): y\n- **M1 "Next"** (2): z\n`;
  const r = parseRoadmap(md);
  assert.deepEqual(r.rows.map((x) => x.order), ['1', '1a', '1x', '1y', '1z', '1za', '1zb', '1zc', '2']);
  assert.deepEqual(r.milestones[1].labels, ['1x', '1y', '1z', '1za', '1zb', '1zc']);
  assert.deepEqual(r.rows.map((x) => milestoneOf(r.milestones, x.order)?.id), ['M0', 'M0', 'M0c', 'M0c', 'M0c', 'M0c', 'M0c', 'M0c', 'M1']);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(parseNumberList('1zc, 1zd–1zf, 1y, 3–4'), ['1zc', '1zd', '1ze', '1zf', '1y', '3', '4']);
  assert.deepEqual(parseNumberList('1y–1zb'), ['1y', '1zb']); // no common prefix: the two ends
  const taken = new Set(['3', '3a', '3z', '3za']);
  assert.deepEqual(['3', '3a', '3y', '3z', '3zj'].map((l) => nextLabel(l, taken)), ['3b', '3b', '3zb', '3zb', '3zk']);
});

test('dates and numbers later in the parentheses are no rows', () => {
  assert.deepEqual(parseRange('41–43 with 41a, maintainer, 2026-01-05'), [41, 43]);
  assert.deepEqual(parseRange('57a; rework'), [null, null]);
  assert.deepEqual(parseRange('not planned in rows yet; after M3'), [null, null]);
  assert.deepEqual(ms('- **M2c "Coverage"** (41–43 with 41a, maintainer, 2026-01-05; before M3): x')[0].labels, ['41a']);
});

test('what the board cannot read is a warning, not a silent gap', () => {
  const md = [
    '- **M1 "One"** (1–3): fine',
    '- **M2 Two** (4–5): no quotes around the title',
    '- **M3 "Three"** (6–7 the parentheses never close',
    '- **M4 "Four"** (8–9) no colon after the parentheses, but (more) text',
    '- **M1 "One again"** (10): the same id',
  ].join('\n');
  const r = parseRoadmap(md);
  assert.deepEqual(r.milestones.map((m) => m.id), ['M1', 'M1']);
  assert.deepEqual(r.warnings.map((w) => [w.line, w.why.slice(0, 20)]), [
    [2, 'expected - **M<n> "<'],
    [3, 'the parentheses with'],
    [4, 'the parentheses with'],
    [5, 'M1 is there twice'],
  ]);
});

test('a row number that is there twice', () => {
  const r = parseRoadmap(table(['1', '2', '2']));
  assert.deepEqual(r.warnings.map((w) => w.why), ['row number 2 is there more than once']);
});

test('tasks: a number that is there twice keeps both tasks and warns', () => {
  const t = parseTasks('## 7. Gate\n\n- [x] 7.1 the review fixes\n- [ ] 7.1 the quality gate is green; verify: ./build\n');
  assert.equal(t.total, 2);
  assert.equal(t.done, 1);
  assert.deepEqual(t.groups[0].items.map((i) => [i.id, i.done, i.verify]), [['7.1', true, null], ['7.1', false, './build']]);
  assert.deepEqual(t.warnings, [{ kind: 'task', task: '7.1', why: 'task 7.1 is there more than once' }]);
  assert.equal(parseTasks('- [ ] 1.1 a\n- [ ] 1.2 b\n').warnings, undefined);
});

test('rows with letters named before the range do not hide it', () => {
  const r = parseRoadmap(`${table(['1h', '2', '3', '4', '4a', '5a', '6', '7'])}\n- **M2 "Shared"** (1h, 2–4, 4a; in progress): x\n- **M4 "Text"** (5a, 6–7; complete): y\n`);
  assert.deepEqual(r.rows.map((x) => milestoneOf(r.milestones, x.order)?.id), ['M2', 'M2', 'M2', 'M2', 'M2', 'M4', 'M4', 'M4']);
});
