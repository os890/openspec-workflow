// The icon in the header (index.html): click = next project, double-click = all projects.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const src = html.slice(html.indexOf('function nextProject('), html.indexOf('(async () => {\n  let list = [];'));
const load = (project) => new Function('PROJECT', `${src}; return { nextProject, logoClicks };`)(project);

test('the next project of the picker, around the end; the first one from the overview', () => {
  const { nextProject } = load(null);
  assert.deepEqual(['a', 'b', 'c', null].map((x) => nextProject(['a', 'b', 'c'], x)), ['b', 'c', 'a', 'a']);
  assert.equal(nextProject(['a'], 'a'), null);
  assert.equal(nextProject([], null), null);
});

test('a double-click goes to all projects only, a single one to the next', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const run = (project, ...details) => {
    const went = []; let on;
    load(project).logoClicks({ addEventListener: (_, f) => { on = f; } }, () => ['a', 'b'], (id) => went.push(id));
    for (const detail of details) on({ detail });
    t.mock.timers.tick(1000);
    return went;
  };
  assert.deepEqual(run('a', 1), ['b']);
  assert.deepEqual(run('a', 1, 2), [null]);
  assert.deepEqual(run('a', 0), ['b']); // the keyboard
  assert.deepEqual(run(null, 1, 2), []); // already there
});
