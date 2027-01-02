// The sample world of the pictures, in $HOME: made-up projects in ~/code with a git history that ends now, records of
// Claude Code sessions in ~/.claude, a model file, settings. node world.mjs [review] [conflict] [parallel] [invalid]
// [decisions] [gate-red] [cards] [sessions]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { HOME, CODE, CLAUDE, MIN, HOUR, DAY, NOW, write, read, ymd, git, init, commit } from './lib.mjs';
import { installHook } from '../../tools/openspec-dashboard/agent-hook.mjs';
import { sessions, older, cards } from './sessions.mjs';

const has = (x) => process.argv.slice(2).includes(x), REPO = path.resolve(import.meta.dirname, '../..'), EX = path.join(REPO, 'examples');
// the n-th working day before today, at a time
const back = (n, hm) => { const d = new Date(NOW); while (n > 0) { d.setDate(d.getDate() - 1); if (d.getDay() % 6) n--; } const [h, m] = hm.split(':'); d.setHours(h, m, 0, 0); return d.getTime(); };
const all = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath ?? e.path, e.name));
const ticked = (md, k) => { let n = 0; return md.replace(/- \[x\]/g, () => (++n <= k ? '- [x]' : '- [ ]')); };
const boxes = (md) => md.split('\n').filter((l) => /- \[x\]/.test(l)).map((l) => l.replace(/^.*?\] (\S+) /, '').split(';')[0].replace(/`/g, ''));

// one of the samples in examples/, with the history it could have had
function sample(name, { changes, goals }) {
  const src = path.join(EX, name, 'openspec'), dir = path.join(CODE, name), to = (f) => path.join(dir, 'openspec', f);
  init(dir);
  const files = Object.fromEntries(all(src).map((f) => [path.relative(src, f), read(f)]));
  const has_ = (p) => Object.keys(files).filter((f) => f.startsWith(p));
  write(path.join(dir, 'README.md'), goals.readme); write(path.join(dir, 'CLAUDE.md'), goals.claude);
  write(path.join(dir, 'package.json'), { name, private: true, type: 'module', scripts: { verify: 'node --test' } }); write(path.join(dir, '.gitignore'), 'node_modules/\ncoverage/\n');
  for (const f of ['config.yaml', 'roadmap.md', ...has_('backlog/'), ...has_('changes/parking-lot')]) write(to(f), files[f]);
  for (const c of changes) write(to(`backlog/${c.name}.md`), files[has_(c.from).find((f) => f.endsWith('proposal.md'))]);
  commit(dir, 'chore(openspec): roadmap, ticket drafts and the parking lot', changes[0].start - 20 * MIN);
  for (const c of changes) {
    const mine = has_(c.from), tasks = files[`${c.from}/tasks.md`], done = boxes(tasks), at = (i) => c.start + ((c.end - c.start) * (i + 1)) / (done.length + 1);
    if (c.branch) git(dir, ['checkout', '-q', '-b', c.branch]);
    fs.rmSync(to(`backlog/${c.name}.md`));
    for (const f of mine) write(to(`changes/${c.name}${f.slice(c.from.length)}`), f.endsWith('tasks.md') ? ticked(tasks, 0) : files[f].replace(/created: \S+/, `created: ${ymd(c.start)}`));
    commit(dir, `chore(openspec): specify ${c.name}`, c.start);
    done.forEach((t, i) => {
      if (c.open && i === done.length - 1) return write(path.join(HOME, 'later.json'), { file: to(`changes/${c.name}/tasks.md`), text: ticked(tasks, i + 1) }); // ticked while the dashboard runs
      write(to(`changes/${c.name}/tasks.md`), ticked(tasks, i + 1)); c.code?.[i]?.(dir);
      commit(dir, `feat(${c.area}): ${t}`, at(i));
    });
    if (!c.open) {
      fs.rmSync(to(`changes/${c.name}`), { recursive: true });
      for (const f of mine) write(to(`changes/archive/${ymd(c.end)}-${c.name}${f.slice(c.from.length)}`), files[f].replace(/created: \S+/, `created: ${ymd(c.start)}`));
      for (const f of mine.filter((x) => x.endsWith('spec.md'))) { const r = f.slice(c.from.length + 1); if (files[r]) write(to(r), files[r]); }
      commit(dir, `chore(openspec): archive ${c.name}`, c.end);
    }
    if (c.branch) {
      git(dir, ['checkout', '-q', 'main']); write(path.join(dir, '.github/workflows/verify.yml'), 'on: push\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps: [{ run: pnpm verify }]\n');
      commit(dir, 'ci: run the quality gate on every push', c.start + 40 * MIN); git(dir, ['merge', '-q', '--no-ff', '-m', `Merge branch '${c.branch}'`, c.branch], c.end + 5 * MIN);
    }
  }
  return dir;
}
const todoJs = (due) => `// A todo of one person${due ? ', with an optional due date' : ''}\nexport class Todo {\n  constructor(title${due ? ', due = null' : ''}) {\n    this.title = title.trim();\n    this.done = false;\n${due ? "    this.due = due; // a local date, YYYY-MM-DD\n" : ''}  }\n\n  complete() {\n    this.done = true;\n  }\n\n  reopen() {\n    this.done = false;\n  }\n\n  rename(title) {\n    if (!title.trim()) throw new Error('Enter a title');\n    this.title = title.trim();\n  }\n${due ? `\n  isOverdue(today) {\n    return !this.done && this.due != null && this.due < today;\n  }\n` : ''}\n  toJSON() {\n    return { title: this.title, done: this.done${due ? ', due: this.due' : ''} };\n  }\n}\n`;
const listJs = (due) => `import { Todo } from './todo.js';\n\nexport class TodoList {\n  #todos = [];\n\n  add(title${due ? ', due' : ''}) {\n    const todo = new Todo(title${due ? ', due' : ''});\n    this.#todos.push(todo);\n    return todo;\n  }\n\n  ${due ? "all({ sort = 'created' } = {})" : 'all()'} {\n    const open = (t) => (t.done ? 1 : 0);\n${due ? "    const byDue = (a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999');\n    return [...this.#todos].sort((a, b) => open(a) - open(b) || (sort === 'due' ? byDue(a, b) : 0));" : '    return [...this.#todos].sort((a, b) => open(a) - open(b));'}\n  }\n}\n`;
const testJs = (due) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { Todo } from '../src/todo.js';\n\ntest('a new todo is open', () => {\n  assert.equal(new Todo('Buy milk').done, false);\n});\n${due ? "\ntest('a todo is overdue the day after its due date', () => {\n  const t = new Todo('Pay rent', '2026-12-01');\n  assert.equal(t.isOverdue('2026-12-01'), false);\n  assert.equal(t.isOverdue('2026-12-02'), true);\n});\n" : ''}`;
const src = (due, ...which) => (dir) => { const f = { todo: ['src/todo.js', todoJs], list: ['src/list.js', listJs], test: ['test/todo.test.js', testJs] }; for (const w of which) write(path.join(dir, f[w][0]), f[w][1](due)); };

const todo = sample('todo-app', {
  goals: { readme: '# Todo\n\nA small web app to keep a personal todo list, later shared between users.\n', claude: '# Todo\n\nWork goes ticket by ticket with OpenSpec; `pnpm verify` is the quality gate.\n' },
  changes: [
    { name: 'setup-foundation', area: 'platform', from: 'changes/archive/2026-11-10-setup-foundation', start: back(12, '09:20'), end: back(11, '16:40') },
    { name: 'add-task-list', area: 'tasks', from: 'changes/archive/2026-11-17-add-task-list', start: back(8, '10:10'), end: back(6, '15:30'), branch: 'add-task-list', code: [src(false, 'todo', 'test'), src(false, 'list')] },
    { name: 'add-due-dates', area: 'tasks', from: 'changes/add-due-dates', start: back(2, '13:30'), end: NOW - 25 * MIN, open: true, code: [] },
  ],
});
git(todo, ['branch', '-q', 'try-date-picker', 'HEAD~3']); // a side branch in the history

const habits = sample('habit-tracker', {
  goals: { readme: '# Habits\n\nDaily check-ins and streaks.\n', claude: '# Habits\n\n`pnpm verify` is the quality gate.\n' },
  changes: [
    { name: 'setup-foundation', area: 'platform', from: 'changes/archive/2026-11-14-setup-foundation', start: back(3, '09:30'), end: back(1, '11:20') },
    { name: 'add-streaks', area: 'habits', from: 'changes/add-streaks', start: back(1, '15:10'), end: back(1, '15:30') },
  ].slice(0, 1),
});
{ // add-streaks: specified, nothing ticked yet
  const from = path.join(EX, 'habit-tracker/openspec/changes/add-streaks');
  for (const f of all(from)) write(path.join(habits, 'openspec/changes/add-streaks', path.relative(from, f)), read(f).replace(/created: \S+/, `created: ${ymd(NOW)}`));
  commit(habits, 'chore(openspec): specify add-streaks', back(1, '15:10'));
}
execFileSync('node', [path.join(EX, 'demo-history/make-demo.mjs'), path.join(CODE, 'team-wiki'), `--sessions=${CLAUDE}`], { stdio: 'ignore' });

// ---- folders to discover
const folder = (name, files, when) => { const d = path.join(CODE, name); init(d); for (const [f, t] of Object.entries(files)) write(path.join(d, f), t); commit(d, 'Initial version', when); };
folder('invoice-service', { 'README.md': '# Invoice service\n\nREST service that creates, numbers and sends invoices as PDF. Spring Boot, PostgreSQL.\n', 'CLAUDE.md': '# Invoice service\n\nInvoices get a number without gaps per year. Run `./mvnw verify` before every commit.\n', 'src/main/resources/templates/invoice.html': '<h1>Invoice</h1>\n' }, back(9, '11:12'));
folder('mobile-app', { 'README.md': '# Mobile app\n\nCompanion app for the invoice service (React Native): drafts, photos of receipts, offline queue.\n', 'AGENTS.md': '# Mobile app\n\nRun `pnpm test` before every commit.\n' }, back(14, '16:02'));
folder('design-system', { 'README.md': '# Design system\n\nButtons, forms and colours shared by the web apps.\n', 'CLAUDE.md': '# Design system\n', 'openspec/config.yaml': 'schema: spec-driven\n', 'openspec/roadmap.md': '# Roadmap\n\n| Order | Change | Area | Depends on | Goal |\n|---|---|---|---|---|\n' }, back(15, '10:45'));

// ---- variants
if (has('invalid')) { const f = path.join(todo, 'openspec/changes/add-due-dates/specs/tasks/due-dates/spec.md'), t = read(f); write(f, `${t.slice(0, t.indexOf('### Requirement: Sort by due date'))}### Requirement: Sort by due date\nThe list can be sorted by due date, earliest first.\n`); }
if (has('review')) {
  git(todo, ['add', '-A']); git(todo, ['stash', '-q']); git(todo, ['checkout', '-q', '-b', 'milestone/m1']);
  src(true, 'todo')(todo); commit(todo, 'feat(tasks): due date of a todo and isOverdue', NOW - 5 * HOUR);
  src(true, 'list')(todo); commit(todo, 'feat(tasks): sort the list by due date', NOW - 4 * HOUR);
  src(true, 'test')(todo); write(path.join(todo, 'README.md'), '# Todo\n\nA small web app to keep a personal todo list, later shared between users.\n\nTodos can have a due date; overdue ones are highlighted.\n'); commit(todo, 'feat(tasks): tests for overdue todos, docs', NOW - 3 * HOUR);
  git(todo, ['checkout', '-q', '-b', 'staging', 'main']); git(todo, ['merge', '-q', '--no-ff', '-m', 'Milestone M1 Personal todo list', 'milestone/m1'], NOW - 2 * HOUR);
  git(todo, ['checkout', '-q', 'main']); if (git(todo, ['stash', 'list'])) git(todo, ['stash', 'pop', '-q']);
}
if (has('conflict')) { // main went on in the same lines after the milestone was merged into staging
  const f = path.join(todo, 'src/todo.js');
  write(f, read(f).replace('constructor(title) {', 'constructor(title, notes = \'\') {').replace('this.title = title.trim();', 'this.title = title.trim().slice(0, 200);\n    this.notes = notes;'));
  git(todo, ['add', 'src/todo.js']); git(todo, ['commit', '-q', '-m', 'fix(tasks): notes of a todo, long titles are cut'], NOW - HOUR);
}
if (has('decisions')) {
  const r = path.join(todo, 'openspec/roadmap.md');
  write(r, read(r).replace(/(- \*\*M0 .*\n)/, '$1- **M0b "Follow-up of M0"** (no rows; planned): the review of the decisions in\n  openspec/decisions/M0.md, and the tickets that come out of it.\n'));
  write(path.join(todo, 'openspec/decisions/M0.md'), `# Decisions to review: M0 "Walking skeleton"

## D1: What happens when a todo is deleted by mistake?

- Status: open
- Ticket: \`add-task-list\`
- Origin: your answer, for now
- Decided: an "Undo" stays for five seconds, then the todo is gone.
- Why: the spec only says that a deleted todo disappears from the list.
- Alternatives: ask before every deletion; a trash that keeps todos for 30 days.
- Changing it later: small, one component and its test.

## D2: In which order are new todos listed?

- Status: open
- Ticket: \`add-task-list\`
- Decided: the newest first, done ones at the end.
- Why: what was just typed stays in view.
- Alternatives: the oldest first; an order of one's own by drag and drop.
- Changing it later: small until sorting by due date builds on it.
`);
  git(todo, ['add', 'openspec/roadmap.md', 'openspec/decisions']); git(todo, ['commit', '-q', '-m', 'docs(openspec): decisions of M0 to review'], NOW - 2 * HOUR);
}
// a local CI whose last full gate was green; then: red for M1 while M2 waits, or one that runs now
if (has('gate-red') || has('cards')) {
  const wiki = path.join(CODE, 'team-wiki'), dir = path.join(wiki, '.git/openspec-dashboard'), red = has('gate-red');
  const packs = ['pages', 'editor', 'links', 'search', 'history', 'tags', 'access', 'web'], out = packs.flatMap((x) => ['lint', 'types', 'unit', 'api', 'e2e'].map((y) => `ok ${x} ${y}`));
  const f = path.join(wiki, 'openspec/config.yaml');
  write(f, `${read(f).trimEnd()}\n\nlocalCi:\n  gate: sh scripts/gate.sh\n`);
  write(path.join(wiki, 'scripts/gate.sh'), `# the sample's full gate: prints, builds nothing\n${out.slice(0, 25).map((l) => `echo "${l}"`).join('\n')}\nsleep 900\n`);
  git(wiki, ['add', 'openspec/config.yaml', 'scripts/gate.sh']); git(wiki, ['commit', '-q', '-m', 'ci: the full gate runs after the approval'], NOW - 5 * HOUR);
  const rev = (b) => git(wiki, ['rev-parse', b]).trim(), first = rev('main');
  git(wiki, ['checkout', '-q', '-b', 'local-ci']);
  const step = (file, msg, t) => { write(path.join(wiki, file), '// part of the sample\nexport const limit = 50;\n'); git(wiki, ['add', file]); git(wiki, ['commit', '-q', '-m', msg], t); return rev('local-ci'); };
  const a = step('packages/server/src/limits.ts', 'Milestone M1 Usable wiki', NOW - 2 * HOUR), b = red && step('packages/server/src/roles.ts', 'Milestone M2 Team', NOW - 40 * MIN);
  git(wiki, ['checkout', '-q', 'main']);
  const log = path.join(dir, 'ci/run-1.log'), run = (id, r, m, more) => ({ id, rev: r, subject: `Milestone ${m}`, milestones: [m], by: 'Sam', kind: 'milestone', fixFor: [], at: NOW - 2 * HOUR, ...more });
  write(log, `${out.join('\n')}\n`); write(path.join(dir, 'ci/run-2.log'), 'see the board\n');
  const fails = ['FAIL  packages/server/test/search.test.ts > search > finds a page by its tag', 'FAIL  e2e/history.spec.ts > restores an older version of a page'];
  write(path.join(dir, 'ci.json'), { remote: false, nextId: red ? 4 : 3, fixes: {}, runs: [
    run(1, first, 'M0', { state: 'green', runner: 'local', t0: NOW - 27 * HOUR, t1: NOW - 27 * HOUR + 24 * MIN, log, merged: { to: 'main', at: NOW - 26 * HOUR } }),
    run(2, a, 'M1', red ? { state: 'red', runner: 'local', failedPhase: 'gate', code: 1, t0: NOW - 75 * MIN, t1: NOW - 52 * MIN, log: path.join(dir, 'ci/run-2.log'), failures: fails, signature: fails } : { state: 'queued' }),
    ...(red ? [run(3, b, 'M2', { state: 'held', heldBy: 2, at: NOW - 40 * MIN })] : [])] });
}
if (has('cards')) { // a milestone of the habit tracker waits for its review
  git(habits, ['checkout', '-q', '-b', 'milestone/m0']); write(path.join(habits, 'src/streak.js'), 'export const streak = (days) => days.length;\n'); git(habits, ['add', 'src/streak.js']); git(habits, ['commit', '-q', '-m', 'feat(habits): count a streak'], NOW - 2 * HOUR);
  git(habits, ['checkout', '-q', '-b', 'staging', 'main']); git(habits, ['merge', '-q', '--no-ff', '-m', 'Milestone M0 First streak', 'milestone/m0'], NOW - HOUR); git(habits, ['checkout', '-q', 'main']);
}
if (has('parallel')) {
  const r = path.join(todo, 'openspec/roadmap.md');
  write(r, read(r).replace(/(\| 8 \|.*\n)/, '$1| 9 | `add-keyboard-shortcuts` | web | 2 | Add, complete and move todos without the mouse. |\n').replace(/(- \*\*M2 .*\n)/, '$1- **M3 "Comfort"** (9): shortcuts for people who live in the list.\n'));
  write(path.join(todo, 'openspec/backlog/add-keyboard-shortcuts.md'), '# Proposal\n\n## Why\n\nPower users want to manage the list without the mouse.\n\n## What Changes\n\n- `n` adds a todo, `x` completes it, `j`/`k` move the selection (`src/list.js`).\n\n## Capabilities\n\n### New Capabilities\n- `web/shortcuts`: keys for the list.\n');
  git(todo, ['add', 'openspec/roadmap.md', 'openspec/backlog/add-keyboard-shortcuts.md']); git(todo, ['commit', '-q', '-m', 'chore(openspec): plan milestone M3'], NOW - 10 * MIN);
  src(true, 'todo', 'list')(todo); // M1 works on them, not committed yet
}
if (has('draft')) write(path.join(todo, 'openspec/backlog/add-csv-export.md'), '# Proposal\n\n## Why\n\nUsers want to take their todos into a spreadsheet.\n\n## What Changes\n\n- Export the list as CSV.\n');

for (const f of all(CODE).filter((x) => !x.includes('/.git/'))) fs.utimesSync(f, new Date(NOW - 20 * HOUR), new Date(NOW - 20 * HOUR)); // nothing but that tick is new

// ---- Claude Code's own files: trusted folders, statistics, a changelog with a newer version
for (const d of [todo, habits, path.join(CODE, 'team-wiki')]) installHook(d);
for (const d of fs.readdirSync(CODE)) fs.appendFileSync(path.join(CODE, d, '.git/info/exclude'), '/.claude/settings.local.json\n');
write(path.join(HOME, '.claude.json'), { projects: Object.fromEntries(fs.readdirSync(CODE).map((d) => [path.join(CODE, d), { hasTrustDialogAccepted: true }])) });
write(path.join(CLAUDE, 'cache/changelog.md'), '# Changelog\n\n## 2.1.360\n\n- Faster start in large repositories\n- New: /recap keeps the changes\n- Fixed a crash when a hook printed no output\n\n## 2.1.354\n\n- Fixes\n');
const M = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'], daily = Array.from({ length: 45 }, (_, i) => NOW - (45 - i) * DAY).map((t, i) => { const w = new Date(t).getDay() % 6 ? 1 : 0.12, k = w * (0.55 + 0.45 * Math.abs(Math.sin(i * 1.7))); return { date: ymd(t), k }; });
write(path.join(CLAUDE, 'stats-cache.json'), { lastComputedDate: ymd(NOW - DAY), dailyModelTokens: daily.map(({ date, k }, i) => ({ date, tokensByModel: { [M[0]]: Math.round(3.1e6 * k), [M[1]]: Math.round(0.95e6 * k * (0.5 + (i % 3) / 3)), [M[2]]: Math.round(0.14e6 * k) } })),
  dailyActivity: daily.map(({ date, k }) => ({ date, messageCount: Math.round(80 * k), sessionCount: Math.ceil(3 * k), toolCallCount: Math.round(40 * k) })), totalSessions: 96, totalMessages: 6840, firstSessionDate: new Date(NOW - 160 * DAY).toISOString(),
  longestSession: { duration: 3.4 * HOUR, messageCount: 212 }, modelUsage: { [M[0]]: { inputTokens: 219e6 }, [M[1]]: { inputTokens: 74e6 }, 'claude-opus-5-5': { inputTokens: 21e6 }, [M[2]]: { inputTokens: 6e6 } } });
// a model for "Rephrase": only its size matters (a file without content)
const model = path.join(HOME, '.cache/huggingface/hub/gemma-4-E4B-it-Q4_0.gguf'); write(model, ''); fs.truncateSync(model, Math.round(4.3 * 2 ** 30));
if (has('sessions')) sessions();
if (has('older')) older();
if (has('cards')) cards();
console.log('ready');
