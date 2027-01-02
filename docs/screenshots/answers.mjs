// What the stand-in for Claude Code says, by what it is asked. Steps: { text }, { tool, input }, { hang }
import fs from 'node:fs';
const DESIGN = 'openspec/changes/add-due-dates/design.md';
const read = (p) => ({ tool: 'Read', input: { file_path: p } });
const LEFT = `In the current milestone, **M1 "Personal todo list"**, \`add-due-dates\` still has 5 of 11 tasks open, and \`add-projects\` and \`add-search\` exist only as drafts in \`openspec/backlog/\`.

**Left in M1**

- \`add-due-dates\`, open tasks in \`tasks.md\`:
  - 2.4 the API takes the client's local date and returns an overdue flag per todo
  - 3.2 overdue todos are highlighted in the list
  - 3.3 a "Due date" sort toggle
  - 3.4 the due date is shown as a short date
  - 4.1 \`pnpm verify\` is green
- \`add-projects\` and \`add-search\` haven't been started yet.

**What I'd do next**

1. **Do 2.4 first.** 3.2 needs its overdue flag.
2. **Then 3.2 to 3.4**, they only touch the web app.
3. **Then start \`add-search\`**: it only depends on the task list and is the smaller one.`;
const TEST = 'I\'d write one API test that pins the server clock and seeds three todos (open and due yesterday, open and due today, done and due yesterday), then calls `GET /api/v1/todos` with the server\'s date and with the day after, and checks that `overdue` is true only for the open todo due before the date that was sent.';
const TICKET = `Here it is, kept small:

\`\`\`ticket
name: add-keyboard-shortcuts
area: web
milestone: M1
depends on: 2
after: 5
goal: Add, complete and move through todos with the keyboard; ? lists the shortcuts.
---
# Proposal

## Why

People who live in the list want to manage it without the mouse.

## What Changes

- \`n\` adds a todo, \`x\` completes the selected one, \`j\`/\`k\` move the selection.
- \`?\` shows the shortcuts.

Out of scope: shortcuts the user can change.
\`\`\`

I put it at the end of M1: only the task list is a prerequisite, and no later row depends on it.`;
const COVER = `**None.** Every scenario in \`specs/tasks/due-dates/spec.md\` has at least one test task in \`tasks.md\`. Two of the tests are in tasks that are still open:

| Scenario | Test task | Status |
|---|---|---|
| Set a due date | 3.4: component test and E2E | open |
| Invalid date | 2.2: API test | done |
| Overdue | 2.4: API test, 3.2: E2E | open |
| Done todo | 2.4: API test, 3.2: E2E | open |
| Mixed due dates | 2.3: API test, 3.3: E2E | partly done |`;
const IDEAS = `Good idea, and small enough for one ticket. Three questions:

1. **Which keys?** I'd start with \`n\` (new), \`x\` (complete) and \`j\`/\`k\` (move). Anything else can wait.
2. **How do people find them?** A \`?\` overlay with the list costs little.
3. **While typing?** The keys should be off while a text field has the focus.`;
const SCOUT = '**Onboard it.** The repo has only a README and a CLAUDE.md with two rules, so nobody can see yet what is planned or done. Invoice numbers without gaps, PDF output and sending are clear, separate pieces of work that fit tickets with their own scenarios.';
const NEW1 = `Nice and small. What I'd plan for the first version:

- **In:** add a link with title and tags, a list with a filter by tag, mark as read.
- **Out:** fetching page previews, notifications, a browser extension.

Three questions:

1. **Read status: per person or shared?** Per person is more useful, but it needs accounts.
2. **Login:** is a user name and a password enough, with an admin who creates the accounts?
3. **Where does it run?** One container with SQLite on a small server, or do you have a host that needs PostgreSQL?`;
const NEW2 = `\`\`\`project
name: team-reading-list
title: Team Reading List
stack: Python 3.13, Django (server-rendered templates), HTMX, SQLite, pytest
quality gate: uv run ruff check . && uv run pytest
---
## Purpose

A shared list of links for one team: add, tag, filter, mark as read.

## Milestone M1 "First usable list"

1. \`setup-foundation\`: skeleton with the quality gate
2. \`add-links\`: add and list links (depends on 1)
3. \`add-tags\`: tags and a filter (depends on 2)
4. \`add-read-status\`: read per person (depends on 2)
\`\`\`

Press **Create and set up** when it fits, or tell me what to change.`;
const SERVICES = `**Services I'd use.** You don't need much for this: one database, mail and a scheduler. Two of your local containers already cover it.

| Need | Service | Why |
|---|---|---|
| Data (links, read marks, notes) | \`postgres-dev\` (\`postgres:17\`, port 5432) | Already running. Create a database of its own in it, e.g. \`reading_list\`. |
| Monday digest and login mails | \`mailpit\` (\`axllent/mailpit\`, port 8025) | Catches outgoing mail, so you can look at the digest without mailing anyone. |
| The weekly job | none | A management command and a cron entry are enough. |

I would leave out \`redis-cache\` and \`keycloak-dev\`: a handful of people need neither a cache nor single sign-on.

Two questions:

1. **Who may add links?** Everyone with an account, or also by mail?
2. **Which day and hour** should the digest go out?`;
const PLAN = ['Read the workflow references', 'Read project docs, build and structure', 'Initialize OpenSpec in the project', 'Write openspec/config.yaml', 'Write specs for existing behaviour', 'Write roadmap and backlog drafts', 'Create the parking-lot change', 'Add the workflow to the agent instructions', 'Validate and review the result'];
const DOING = ['Reading the workflow references', 'Reading project docs, build and structure', 'Initializing OpenSpec', 'Writing openspec/config.yaml'];
function onboarding() {
  const up = (i, status) => ({ tool: 'TaskUpdate', input: { taskId: String(i + 1), status } }), bash = (description) => ({ tool: 'Bash', input: { command: 'true', description } });
  return [...PLAN.map((subject, i) => ({ tool: 'TaskCreate', input: { subject, activeForm: DOING[i] } })),
    up(0, 'in_progress'), read('~/.claude/skills/openspec-ticket-workflow/SKILL.md'), up(0, 'completed'), up(1, 'in_progress'), bash('List tracked files and top-level folders'),
    { text: 'The repo has only CLAUDE.md, a README and the invoice template. I read those before I set up OpenSpec.' }, read('CLAUDE.md'), read('README.md'), up(1, 'completed'),
    up(2, 'in_progress'), bash('Initialize OpenSpec for Claude in this project'), up(2, 'completed'), up(3, 'in_progress'), read('openspec/config.yaml'), { tool: 'Write', input: { file_path: 'openspec/config.yaml' } }, { hang: true }];
}
function designUpdate() {
  const t = fs.readFileSync(DESIGN, 'utf8').trimEnd();
  return `\`\`\`edit ${DESIGN}
${t.replace('and only for open todos.', 'and only for open todos. A stored\n  flag would go stale at midnight and could not follow each client\'s local date.')}
- Daylight saving time: on the days of the switch a local day has 23 or 25 hours, so adding 24 hours can land on the
  wrong date. Dates are compared and calculated only as calendar dates (\`YYYY-MM-DD\`), never as timestamps.
\`\`\`

I also added why the overdue state is not stored: it is the same kind of risk.`;
}
export function answerFor(text, sys = '') {
  const t = String(text);
  if (/^Onboard this project|set up the (new )?project/i.test(t)) return onboarding();
  if (/daylight saving/i.test(t)) return [read(DESIGN), { text: designUpdate() }];
  if (/which services/i.test(t)) return [{ text: SERVICES }];
  if (/reading list/i.test(t)) return [{ text: NEW1 }];
  if (/show me the project/i.test(t)) return [{ text: NEW2 }];
  if (/keyboard shortcuts/i.test(t)) return [read('openspec/roadmap.md'), { text: IDEAS }];
  if (/write the ticket/i.test(t)) return [{ text: TICKET }];
  if (/worth onboarding/i.test(t)) return [read('CLAUDE.md'), read('README.md'), { text: SCOUT }];
  if (/scenarios of this ticket/i.test(t)) return [read('openspec/changes/add-due-dates/tasks.md'), { text: COVER }];
  if (/how would you test/i.test(t)) return [{ tool: 'Grep', input: { pattern: 'overdue', path: 'openspec/changes/add-due-dates' } }, { text: TEST }];
  return [read('openspec/roadmap.md'), read('openspec/changes/add-due-dates/tasks.md'), { text: LEFT }];
}
const soon = (h) => new Date(Date.now() + h * 3600e3).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric' }).replace(/, (\d+)\s?(AM|PM)/i, (_, h_, p) => ` at ${h_}${p.toLowerCase()}`);
export const USAGE = () => `You are currently using your subscription to power your Claude Code usage

Current session: 46% used · resets ${soon(2)}
Current week (all models): 71% used · day 5 of 7 · resets ${soon(52)}
Current week (Sonnet): 12% used · day 5 of 7 · resets ${soon(52)}

Approximate · sessions on this machine only
Last 24h · 1,240 requests · 18 sessions
  54% Start fresh when you switch tasks · use /clear
  31% Run fewer sessions at once · up to 6 at a time
  12% See what fills your context · use /context
  Top skills: /openspec-ticket-workflow 9%
  Top subagents: general-purpose 14%, Explore 6%
Last 7d · 6,810 requests · 64 sessions
  62% Review sessions active over many hours · while sessions ran 8 or more hours
  47% Start fresh when you switch tasks · use /clear
  18% Run fewer sessions at once · up to 6 at a time
  Top skills: /openspec-ticket-workflow 7%, /openspec-dashboard 2%
  Top subagents: general-purpose 11%
`;
export const DIGEST = 'Team wiki is the busiest: page history was finished and archived, and work on tags has started, with two tasks ticked. In the todo app, the task list was archived and "Add due dates" is a little over half done; its next step is the overdue flag in the list request, which the highlighting in the web app waits for. Habits has its foundation in place and "Add streaks" is specified but not started. Nothing is stuck and everything validates. Today: finish the overdue flag first, then the tag input with suggestions in the wiki.';
