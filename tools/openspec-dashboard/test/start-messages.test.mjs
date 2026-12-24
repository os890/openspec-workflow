// The messages that start work carry two rules: follow the project's workflow strictly; only affected tests while
// working, the full gate once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const src = read('../index.html');
const from = src.indexOf('const MS_RULES = '), to = src.indexOf('\nconst msFill', from);
const { MS_GO, MS_RULES, MS_TESTS } = new Function(`${src.slice(from, to)}\nreturn { MS_GO, MS_RULES, MS_TESTS };`)();

test('every message that starts work ends with the rules', () => {
  const work = MS_GO.filter((a) => a[2].startsWith('/goal '));
  assert.deepEqual(work.map((a) => a[1]), ['Start / continue', 'Start in parallel', 'Gate fix', 'Rework']);
  for (const a of work) assert.ok(a[2].endsWith(MS_RULES + MS_TESTS), a[1]);
  for (const f of ['CLAUDE.md', 'AGENTS.md', 'openspec/config.yaml', 'openspec-ticket-workflow']) assert.ok(MS_RULES.includes(f), f);
  assert.match(MS_TESTS, /check what its changes can affect/);
  assert.match(MS_TESTS, /full gate runs once, after the reviews and before the work reaches main/);
  assert.doesNotMatch(MS_RULES + MS_TESTS, /[\n{}]/); // typed into a terminal as one line, and no placeholder
});

test('the workflow for new projects asks for affected tests per ticket, not for the full gate', () => {
  const snippet = read('../../../skills/openspec-ticket-workflow/references/config-snippet.yaml');
  assert.match(snippet, /The final task is always "the affected tests are green"/);
  assert.match(snippet, /\(3\) the ticket's affected tests green;/);
  assert.match(read('../../../skills/openspec-ticket-workflow/SKILL.md'), /^## Which tests to run when$/m);
});
