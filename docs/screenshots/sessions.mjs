// Simulated Claude Code sessions of the sample projects: nothing of it ran, no model wrote it.
import path from 'node:path';
import { CODE, MIN, session } from './lib.mjs';
const T = path.join(CODE, 'todo-app'), C = 'openspec/changes/add-due-dates';
const at = (f) => ({ file_path: path.join(T, f) });
const text = (n) => Array.from({ length: n }, (_, i) => `${i + 1}\tline ${i + 1}`).join('\n');
const reads = [['tool', 'Read', at(`${C}/proposal.md`), text(23)], ['tool', 'Read', at(`${C}/design.md`), text(13)], ['tool', 'Read', at(`${C}/specs/tasks/due-dates/spec.md`), text(31)], ['tool', 'Read', at(`${C}/tasks.md`), text(25)]];
export const SAID = {
  plan: 'Read every file under openspec/changes/add-due-dates/ one after the other, then the README, and explain in four sentences how you would implement the open tasks. Change nothing.',
  agents: 'Start two background agents: "Check the spec scenarios" lists the scenarios of the spec delta one by one, and "Review the tasks" reads tasks.md and the design and lists open risks. Sum up in three lines when both are done.',
  ask: 'Plan the storage of the due dates. Ask me when there is a choice to make.',
  app: '▶️ Start the app',
  next: 'Which of them would you do first, and why? One sentence.',
};
export const QUESTIONS = [{ question: 'Which storage should the due dates use?', header: 'Storage', multiSelect: false, options: [
  { label: 'A nullable column on todos (Recommended)', description: 'Simple, one migration' },
  { label: 'A separate due_dates table', description: 'More flexible, one more join' },
  { label: 'JSON in the notes field', description: 'No migration, hard to query' }] }];
const line = '─'.repeat(60);
const MENU = `${line}\n ☐ Storage\n\nWhich storage should the due dates use?\n\n❯ 1. A nullable column on todos (Recommended)\n     Simple, one migration\n  2. A separate due_dates table\n     More flexible, one more join\n  3. JSON in the notes field\n     No migration, hard to query\n  4. Type something.\n${line}\n  5. Chat about this\n\nEnter to select · ↑/↓ to navigate · Esc to cancel\n`;
const SCENARIOS = `The change has one spec delta with **5 scenarios** in 3 requirements. Every scenario has a WHEN and a THEN.

1. **Set a due date** (requirement "Due date"): the todo shows "Dec 1" in the list.
2. **Invalid date**: the request is rejected with 422 and the field \`dueDate\`.
3. **Overdue** (requirement "Overdue todos"): an open todo from yesterday is highlighted.
4. **Done todo**: ticked as done, it is no longer highlighted.
5. **Sort** (requirement "Sort by due date"): earliest first, todos without a date last.

Open: no scenario says what happens when the due date is *cleared* again.`;
const RISKS = 'Two risks: the server and the browser can disagree about "today" around midnight (2.4 solves it with the client date), and 3.4 has no test for another locale.';

// two sessions on an older version than the installed one (the Claude Code box of the digest)
export function older() {
  session('older1', T, [['user', 'Read the design of add-due-dates.'], reads[1], ['text', 'Read. The due date is a nullable column.']], { ago: 50 * MIN, version: '2.1.353' });
  session('older2', path.join(CODE, 'team-wiki'), [['user', 'What is left of add-tags?'], ['text', 'The tag input with suggestions and the filter in the list.']], { ago: 35 * MIN, version: '2.1.353' });
}
// what the project cards say about sessions: one asks, one works, one is done
export function cards() {
  const H = path.join(CODE, 'habit-tracker'), W = path.join(CODE, 'team-wiki');
  session('card-ask', T, [['user', SAID.ask], reads[1], ['ask', QUESTIONS]], { status: 'waiting', ago: 2 * MIN, ctx: 39000, screen: MENU });
  session('card-work', H, [['user', 'Run the next ticket.'], ['tool', 'Read', { file_path: path.join(H, 'openspec/roadmap.md') }, text(20)]], { status: 'busy', ago: 20e3, ctx: 58000, open: true });
  session('card-done', W, [['user', 'What is left of add-tags?'], ['text', 'The tag input with suggestions and the filter in the list.']], { ago: 12 * MIN, ctx: 47000 });
}
export function sessions() {
  session('plan', T, [['user', SAID.plan], ['tool', 'Bash', { command: `find ${C} -type f | sort; ls README*` }, ['.openspec.yaml', 'design.md', 'proposal.md', 'specs/tasks/due-dates/spec.md', 'tasks.md'].map((f) => `${C}/${f}`).join('\n') + '\nREADME.md'], ...reads, ['tool', 'Read', at('README.md'), text(11)]],
    { status: 'busy', ago: 20e3, ctx: 41000, open: true });
  session('read', T, [['user', 'Read the proposal, the design, the spec delta and the tasks of the change add-due-dates, then tell me in two short sentences which tasks are still open.'], ...reads,
    ['text', 'Five tasks are still open: 2.4 (the API takes the client\'s local date and returns an overdue flag) and the web tasks 3.2 (overdue highlighting), 3.3 ("Due date" sort toggle) and 3.4 (short due date in the list). The last one is 4.1: `pnpm verify` is green and every spec scenario is covered by a test.'],
    ['user', SAID.next], ['text', 'I would start with 2.4, because 3.2 needs its overdue flag, and the tests of 4.1 need the API in place first.']], { ago: 4 * MIN, ctx: 46000 });
  session('agents', T, [['user', SAID.agents], ['agent', 'Check the spec scenarios', 'toolu_scenarios'], ['agent', 'Review the tasks', 'toolu_tasks'], ['text', 'Both agents are running. I sum up when they are done.']], { status: 'busy', ago: 30e3, ctx: 44000, agents: [
    { task: 'Check the spec scenarios', use: 'toolu_scenarios', ago: 60e3, steps: [['user', 'List the scenarios of the spec delta'], ['tool', 'Read', at(`${C}/specs/tasks/due-dates/spec.md`), text(31)], ['tool', 'Grep', { pattern: '#### Scenario', path: path.join(T, C) }, '5 matches']] },
    { task: 'Review the tasks', use: 'toolu_tasks', ago: 50e3, steps: [['user', 'Read the tasks and the design'], ['tool', 'Read', at(`${C}/tasks.md`), text(25)], ['tool', 'Read', at(`${C}/design.md`), text(13)]] }] });
  session('agents-done', T, [['user', SAID.agents], ['agent', 'Check the spec scenarios', 'toolu_scenarios2'], ['agent', 'Review the tasks', 'toolu_tasks2'], ['text', 'Both are done: 5 scenarios, all testable; one gap (clearing a due date); two small risks around "today" and the locale.']], { ago: 3 * MIN, ctx: 52000, agents: [
    { task: 'Check the spec scenarios', use: 'toolu_scenarios2', ago: 5 * MIN, done: true, steps: [['user', 'List the scenarios of the spec delta'], ['tool', 'Read', at(`${C}/specs/tasks/due-dates/spec.md`), text(31)], ['tool', 'Grep', { pattern: '#### Scenario', path: path.join(T, C) }, '5 matches'], ['tool', 'Read', at(`${C}/tasks.md`), text(25)], ['text', SCENARIOS]] },
    { task: 'Review the tasks', use: 'toolu_tasks2', ago: 5 * MIN, done: true, steps: [['user', 'Read the tasks and the design'], ['tool', 'Read', at(`${C}/tasks.md`), text(25)], ['tool', 'Read', at(`${C}/design.md`), text(13)], ['text', RISKS]] }] });
  session('ask', T, [['user', SAID.ask], reads[1], ['ask', QUESTIONS]], { status: 'waiting', ago: 1 * MIN, ctx: 39000, screen: MENU });
  session('app', T, [['user', 'Show overdue todos in red in the list.'], ['tool', 'Edit', { ...at('src/list.js'), old_string: 'row(todo)', new_string: 'row(todo, overdue)' }, 'The file has been updated.'], ['tool', 'Bash', { command: 'pnpm test', description: 'Run the tests' }, 'Tests  24 passed (24)'], ['text', 'Overdue todos are red now, done ones stay grey. The 24 tests pass.'],
    ['user', SAID.app], ['tool', 'Bash', { command: 'pnpm dev', description: 'Start the app', run_in_background: true }, 'Running in the background'], ['tool', 'Bash', { command: 'curl -sI localhost:5173', description: 'Check that the app answers' }, 'HTTP/1.1 200 OK'], ['text', 'The app runs in the background and answers; it reloads when a file changes.\n\nApp: http://localhost:5173']], { ago: 2 * MIN, ctx: 57000 });
  session('ended', T, [['user', 'Update the README: how to start the app and run the tests.'], ['tool', 'Edit', { ...at('README.md'), old_string: 'a', new_string: 'b' }, 'The file has been updated.'], ['text', 'The README has a "Getting started" section now, with the start and the test command.']], { ago: 41 * MIN, ended: true });
  const I = path.join(CODE, 'invoice-service');
  session('invoice', I, [['user', 'Add a PDF export for invoices: one page per invoice, with the company logo in the header.'], ['tool', 'Read', { file_path: path.join(I, 'README.md') }, text(3)], ['tool', 'Grep', { pattern: 'class Invoice', path: I }, '4 matches'],
    ['text', 'The invoices are rendered as HTML already, so the export can reuse that template:\n\n1. a print stylesheet for one invoice per page,\n2. the logo from the settings in the header,\n3. an `/invoices/{id}.pdf` endpoint that prints the page with a headless browser.\n\nI start with the print stylesheet.'], ['tool', 'Write', { file_path: path.join(I, 'src/print.css'), content: '@page { size: A4 }' }, 'ok']], { status: 'busy', ago: 30e3, ctx: 38000, open: true, typeable: false });
}
