// The messages that start work carry the rule for tests: only affected ones while working, the full gate once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const src = read('../index.html');
const from = src.indexOf('const MS_TESTS = '), to = src.indexOf('\nconst msFill', from);
const { MS_GO, MS_TESTS } = new Function(`${src.slice(from, to)}\nreturn { MS_GO, MS_TESTS };`)();

test('every message that starts work ends with the rule for tests', () => {
  const work = MS_GO.filter((a) => a[2].startsWith('/goal '));
  assert.deepEqual(work.map((a) => a[1]), ['Start / continue', 'Start in parallel', 'Gate fix', 'Rework']);
  for (const a of work) assert.ok(a[2].endsWith(MS_TESTS), a[1]);
  assert.match(MS_TESTS, /check what its changes can affect/);
  assert.match(MS_TESTS, /full gate runs once, after the reviews and before the work reaches main/);
  assert.doesNotMatch(MS_TESTS, /[\n{}]/); // typed into a terminal as one line, and no placeholder
});

test('the workflow for new projects asks for affected tests per ticket, not for the full gate', () => {
  const snippet = read('../../../skills/openspec-ticket-workflow/references/config-snippet.yaml');
  assert.match(snippet, /The final task is always "the affected tests are green"/);
  assert.match(snippet, /\(3\) the ticket's affected tests green;/);
  assert.match(read('../../../skills/openspec-ticket-workflow/SKILL.md'), /^## Which tests to run when$/m);
});
