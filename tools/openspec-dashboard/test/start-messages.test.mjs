// The messages that start work carry three rules: follow the project's workflow strictly; ask questions together at
// the start, later only for a real blocker; only affected tests while working, the full gate once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const src = read('../index.html');
const from = src.indexOf('const MS_RULES = '), to = src.indexOf('\nconst msFill', from);
const { MS_GO, MS_RULES, MS_ASK, MS_TESTS } = new Function(`${src.slice(from, to)}\nreturn { MS_GO, MS_RULES, MS_ASK, MS_TESTS };`)();

test('every message that starts work ends with the rules', () => {
  const work = MS_GO.filter((a) => a[2].startsWith('/goal ') && a[1] !== 'Set up the build Mac'); // that one changes no project
  assert.deepEqual(work.map((a) => a[1]), ['Start / continue', 'Start in parallel', 'Gate fix', 'Rework']);
  for (const a of work) assert.ok(a[2].endsWith(MS_RULES + MS_ASK + MS_TESTS), a[1]);
  for (const f of ['CLAUDE.md', 'AGENTS.md', 'openspec/config.yaml', 'openspec-ticket-workflow']) assert.ok(MS_RULES.includes(f), f);
  assert.match(MS_ASK, /Before the first change, .* ask me all of it together/);
  assert.match(MS_ASK, /ask only for a real blocker/);
  const later = 'For now as recommended, review later'; // the same option in the message, the skill and the config
  for (const t of [MS_ASK, read('../../../skills/openspec-ticket-workflow/SKILL.md'), read('../../../skills/openspec-ticket-workflow/references/config-snippet.yaml')]) assert.ok(t.includes(later));
  assert.match(MS_TESTS, /check what its changes can affect/);
  assert.match(MS_TESTS, /full gate runs once, after the reviews and before the work reaches main/);
  assert.match(MS_ASK, /record each one in openspec\/decisions\/\{id\}\.md/);
  assert.doesNotMatch((MS_RULES + MS_ASK + MS_TESTS).replace('{id}', ''), /[\n{}]/); // typed into a terminal as one line, no other placeholder
});

test('the workflow for new projects asks for affected tests per ticket, not for the full gate', () => {
  const snippet = read('../../../skills/openspec-ticket-workflow/references/config-snippet.yaml');
  assert.match(snippet, /The final task is always "the affected tests are green"/);
  assert.match(snippet, /\(3\) the ticket's affected tests green;/);
  assert.match(read('../../../skills/openspec-ticket-workflow/SKILL.md'), /^## Which tests to run when$/m);
  assert.match(read('../../../skills/openspec-ticket-workflow/SKILL.md'), /^## Questions first$/m);
});

test('a build Mac that lacks tools: one topic, accepted there, and nothing changed here', () => {
  const nodeHow = new Function(`${src.match(/^const nodeHow = .*$/m)[0]}\nreturn nodeHow;`)();
  const tpl = MS_GO.find((a) => a[1] === 'Set up the build Mac')[2], h = { name: 'mini', node: true, tool: '/a b/offload.mjs' };
  const text = msFill(tpl, { id: '', title: '' }, { host: h.name, missing: 'cargo, pnpm', tool: h.tool, how: nodeHow(h) });
  assert.match(text, /^\/goal set up the build Mac mini .*lacks at least: cargo, pnpm\..*exactly one topic: node "\/a b\/offload\.mjs" topic mini /);
  assert.doesNotMatch(text, /[\n{}]/); // typed into a terminal as one line
  assert.match(nodeHow({ ...h, node: false }), /over ssh with my own login/);
});

const fillFrom = src.indexOf('const msVals = '), fillTo = src.indexOf('const msMemKey = ');
const { msFill, msTpl } = new Function(`${src.slice(fillFrom, fillTo)}\nreturn { msFill, msTpl };`)();

test('an edited prompt becomes a template again, for the other milestones', () => {
  const m = { id: 'M2', title: 'Costs $& more' }, next = { id: 'M7', title: 'Next' };
  const gate = MS_GO.find((a) => a[1] === 'Gate fix')[2], extra = { run: '2', file: '/tmp/2/run-2.md', fix: 'M2.1' }, later = { run: '5', file: '/tmp/5/run-5.md', fix: 'M7.1' };
  const text = msFill(gate, m, extra);
  assert.ok(text.includes('"Costs $& more"') && text.includes('local CI run #2 '));
  assert.equal(msTpl(text, gate, m, extra), gate, 'unchanged');
  const edited = text.replace('/goal fix', '/goal quickly fix').replace('was red', 'was red (M2 again, 2 times)') + ' Also look at M2, "Costs $& more" and M2.1 in 2 days.';
  const want = msFill(gate, next, later).replace('/goal fix', '/goal quickly fix').replace('was red', 'was red (M7 again, 2 times)') + ' Also look at M7, "Next" and M2.1 in 2 days.';
  assert.equal(msFill(msTpl(edited, gate, m, extra), next, later), want);
  // edited again, from the remembered one
  const tpl = msTpl(edited, gate, m, extra), again = msFill(tpl, next, later).replace(' in 2 days', '');
  assert.equal(msFill(msTpl(again, tpl, next, later), m, extra), edited.replace(' in 2 days', ''));
  // a value the user replaced stays what they wrote
  assert.ok(msFill(msTpl(text.replace(extra.file, 'notes.md'), gate, m, extra), next, later).includes('is in notes.md'));
  // written from scratch
  assert.equal(msTpl('go on with M2, not M20 or M2.1', gate, m, extra), 'go on with {id}, not M20 or M2.1');
});

test('nothing starts, moves or is saved while an earlier state is shown', () => {
  const body = (name) => src.slice(src.indexOf(`function ${name}(`), src.indexOf(`function ${name}(`) + 300);
  for (const f of ['blMove', 'ntSave', 'msGo', 'startBrainstorm']) assert.match(body(f), /ttBlocked\(\)\) return;/, f);
  const at = src.indexOf('const TT_BLOCK = '), end = src.indexOf("$('githist').addEventListener('dblclick'", at), on = {}, tt = { rev: 'abc', err: '' };
  new Function('tt', 'ttBar', 'window', 'setTimeout', src.slice(at, end))(tt, () => {}, { addEventListener: (type, f, capture) => { assert.equal(capture, true); on[type] = f; } }, () => {});
  const fire = (type, hits, o = {}) => { let stopped = false; on[type]({ type, target: { closest: (sel) => sel.split(', ').some((s) => hits.includes(s)) || null }, preventDefault() {}, stopPropagation() { stopped = true; }, ...o }); return stopped; };
  const row = '.bl-row.movable';
  for (const [type, hits, o] of [['click', ['[data-ms-go]']], ['click', ['[data-dc-start]']], ['click', ['[data-nt-brainstorm]']], ['dragstart', [row]], ['keydown', [row], { key: 'ArrowUp', altKey: true }], ['keydown', ['[data-ms-go]'], { key: 'Enter' }]]) {
    tt.err = ''; assert.equal(fire(type, hits, o), true, hits[0]); assert.match(tt.err, /earlier state/);
  }
  assert.equal(fire('click', ['[data-tt-back]']), false);
  assert.equal(fire('keydown', [row], { key: 'ArrowUp' }), false);
  tt.rev = null; assert.equal(fire('click', ['[data-ms-go]']), false);
});
