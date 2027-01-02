# User guide

The workflow in this repository builds software ticket by ticket: an agent takes the next change from a roadmap,
specifies it, builds it with tests, has it reviewed and archives it in one commit. The **dashboard** is a local web page
that shows how far it is, live, and from which you can talk to the agent.

![The dashboard: the change being worked on, its tasks, the milestone and the latest activity](images/dashboard-overview.png)

You need Node 20+, an agent that reads skills (e.g. Claude Code) and the
[OpenSpec](https://github.com/Fission-AI/OpenSpec) CLI. Rendering the diagrams also needs podman.

**New here?** Read the first three chapters; they take you from the sample to your own project. Everything after them is
optional: pick what you need.

| Chapter | For |
|---|---|
| [Get started](#get-started) | trying the sample, setting up your project, running the first ticket |
| [The dashboard at a glance](#the-dashboard-at-a-glance) | what is where on the page |
| [Follow the progress](#follow-the-progress) | board, backlog, charts, validation, git history |
| [Work with Claude](#work-with-claude) | chat, changing specs, new tickets, handing over a ticket or a milestone |
| [Sessions in your terminal](#sessions-in-your-terminal) | following Claude Code sessions you started yourself, and writing to them |
| [Several projects](#several-projects) | the overview, the daily digest, onboarding and starting projects |
| [Milestones in a team](#milestones-in-a-team) | reviews before main, parallel milestones, the full gate in the background |
| [Settings and extras](#settings-and-extras) | styles, app, phone, voice input, usage of your plan |
| [Builds on other Macs](#builds-on-other-macs) | letting a second Mac run builds, tests and, with your yes, other work such as containers |

## Get started

### Look at the sample

[`examples/todo-app`](../examples/todo-app) is the OpenSpec context of a small todo app in the middle of its first
milestone ([`examples/habit-tracker`](../examples/habit-tracker) is a second, smaller one). It has no code, only
`openspec/`:

| Path | What it shows |
|---|---|
| `openspec/config.yaml` | project context, the rules for proposals, specs and tasks, and the ticket workflow as agent guidance |
| `openspec/roadmap.md` | eight changes in order, with prerequisites and three milestones |
| `openspec/backlog/` | drafts of the five changes that have not started |
| `openspec/changes/add-due-dates/` | the ticket in progress: proposal, design, spec deltas, tasks with `verify:` criteria, 6 of 11 done |
| `openspec/changes/archive/` | two finished tickets, archived in the commit that completed them |
| `openspec/specs/` | the living specs those two tickets produced |
| `openspec/changes/parking-lot/` | deferred review minors, known issues and trade-offs |

Start the dashboard on it:

```sh
cd examples/todo-app
node ../../tools/openspec-dashboard/server.mjs
```

It opens http://127.0.0.1:4590/. With `openspec` on your `PATH` it also shows the validation result per change;
without it, add `--no-cli`.

### Set up your project

Copy the skill into your project and let the agent set the workflow up:

```sh
cp -r skills/openspec-ticket-workflow <your project>/.claude/skills/
```

Then ask the agent, in your project:

> Set up the OpenSpec ticket workflow. The quality gate is `pnpm verify`.

The agent merges the workflow into `openspec/config.yaml`, creates `openspec/roadmap.md`, a draft per planned
change in `openspec/backlog/` and the parking-lot change, and adds one line to your agent instructions. Write or
review the roadmap yourself: its order and the *Depends on* column decide what can start when.

### Run tickets

Ask for the next ticket, or name one:

> Run the next ticket.
> Run `add-due-dates`.

The agent works through the ten steps of the [workflow](../README.md#the-workflow): it elaborates the change,
implements it with tests, runs the quality gate, has fresh agents check acceptance, review the diff and validate the
findings, fixes what is worth fixing, updates the docs, runs the gate again, then archives the change and makes one
commit. At the end it reports the result and the next ticket the roadmap allows.

You stay in control of three things:

- **The roadmap**: order, prerequisites, milestones. Candidates found during tickets are added there for you to plan.
- **Deviations**: when the acceptance check finds that the built behaviour differs from a scenario, the agent
  either fixes it or records it in the spec; read those spec updates.
- **The parking lot**: triage it at every milestone and promote items to real changes.

### Start the dashboard

Start it in your project and keep it open while the agent works; it updates within a second of every file change:

```sh
cd <your project>
node <path-to>/tools/openspec-dashboard/server.mjs            # only shows, changes nothing
node <path-to>/tools/openspec-dashboard/server.mjs --agent    # also lets you work with Claude Code from it
```

Without `--agent` you get everything in [Follow the progress](#follow-the-progress), read-only. With it the dashboard
uses your local Claude Code (the `claude` command) with its own login, so there is no extra key; the guide says where
it is needed. To start it with a click or at login instead, see [As an app](#as-an-app).

## The dashboard at a glance

The page of a project (the picture at the top) has these parts. The screenshots show the **Glass** style; there are
[others](#styles).

- **Working on** shows the change in progress and the **current task**, the first unchecked one, with its
  `verify:` criterion. Below it: when the last task was checked off and when a project file was last written, so
  you can tell whether the agent is still busy.
- The **progress bar** has one segment per task group; the group with the current task is outlined.
- The **tabs** show the tasks, proposal, design, spec deltas and the [validation](#validation) of the change.
- **Current milestone** lists the other changes of the milestone. What waits for you shows above it, e.g. a review.
- **Activity** lists every checked-off task and status change since the dashboard started, with a chart of tasks done
  over time.
- Further down are the [**Board**](#board), the [**Backlog**](#backlog) and the [**Charts**](#charts).

The header leads to the rest. Most of its buttons need `--agent`, and some only show up when there is something to show:

| Button | What it opens |
|---|---|
| project list | another project, or the [overview](#several-projects) of all of them |
| pulse line | the [load of this computer](#load-of-this-computer), shown or hidden |
| **Chat** | the [chat](#chat) with Claude about the project |
| `>_` | the [Claude Code sessions](#sessions-in-your-terminal) running in your terminal |
| a dot with a number | sessions you [sent to the background](#several-sessions-at-once) |
| folder | the project's [folder](#open-the-project-folder) in your file manager |
| **⎇** | the [git history](#git-history); an orange dot means uncommitted changes |
| arrows | where [builds](#builds-on-other-macs) run (once a build Mac is set up) |
| **☰** | style, light or dark, install as an app, phone or tablet, settings |

## Follow the progress

### Board

The **Board** shows every change in the column its files put it in, so nobody has to move cards. "Waits for #3, #6"
names the unfinished prerequisites. The buttons above it pick one milestone, and the parking lot is the chip next to the
counts.

**⤢ Full screen** shows only the board, still live, with the current change and task in a line at the top:

![Board in full screen, with a draft that is not in the roadmap yet](images/dashboard-board.png)

Click a card to open its details next to the board; `Esc` closes them. A link to a card's details is
`#board:<change>`, e.g. http://127.0.0.1:4590/#board:add-due-dates:

![Board with the details of a change](images/dashboard-board-details.png)

**○ Focus** hides the archived changes and the milestones that are done, and folds empty columns into narrow strips,
so the open work gets the space (`?focus` in a link):

![Board in focus mode](images/dashboard-board-focus.png)

### Backlog

**Backlog** shows the roadmap as a list per milestone, like the backlog of an issue tracker (with a milestone picked
above the board, only that milestone). The change you opened last stays highlighted, so you find your place in the list
again.

![Backlog with the opened change highlighted](images/dashboard-backlog.png)

- **Reorder** (with `--agent`): drag a change that has not started by its handle (⠿) within its milestone, or use
  Alt+↑/↓. The dashboard rewrites `openspec/roadmap.md`, keeps the numbers of the positions and updates every
  *Depends on* reference; it refuses a move that would put a change before one of its prerequisites.
- **Drafts without a row in the roadmap** have no number and no milestone, so a milestone filter never shows them.
  **📝 N drafts not in the roadmap** above the board says how many there are and opens them; a row in the roadmap
  plans one.
- **New tickets and ideas** start here, too: see [New tickets and ideas](#new-tickets-and-ideas).

### Charts

**Charts** shows how the work flows, for all changes or the milestone picked above:

- **Cumulative flow**: how many changes are in each status; a band that widens is work piling up;
- **Milestone burn-up**: changes done against planned, with a forecast;
- **Work in progress**: the age of open changes against the typical time;
- **Cycle time per change**: from specified to archived, split into its phases;
- **Dependencies and critical path**, and **when tasks get checked off**.

The flow and the burn-up leave out pauses (a dashed line) and give the latest days the most room, so a quiet weekend
does not squeeze the work. Hover for values, **Data** shows a table, and the button in the corner of a chart saves it
as an image. **○ Focus** leaves the archived changes out of the cycle times and the dependency graph.

![Charts of the demo project](images/dashboard-charts.png)

They are built from the git history of `openspec/` and from what the dashboard recorded while it ran, so they also
cover the time before you first started it.

**Cycle time per change** also shows what the sessions did meanwhile: the line below each bar says when the model
worked, tests or other commands ran, reviews or other agents were at work, and when a session waited for you. Every
moment counts once. Drag across the chart to zoom in; a click on a line opens that change with its shares as a pie
chart, and **Details** has the pie and the numbers of all changes shown. It is read from the session records Claude
Code keeps on this computer, so sessions that ran elsewhere are missing.

![What the sessions did during one change: the line and its shares](images/dashboard-activity.png)

![The cycle times with their details: the pie chart and the numbers per change](images/dashboard-cycle-time.png)

Times of tests are most exact when a project runs them through the small script `tools/run-tests.sh`, which the
[workflow skill](../skills/openspec-ticket-workflow/references/test-scripts.md) sets up: it says when the tests start
and end, so building before them does not count as test time.

**Code**, below the charts, is about the code itself:

- **Lines over time**: the non-empty lines of code, tests, docs and specs (`openspec/`), at up to 12 commits spread
  over the history and now (with what is not committed yet);
- **Languages**: the share of each language in the code and tests;
- **Quality**: the test coverage from the last report the build wrote (an lcov file, a JaCoCo, Cobertura or
  coverage.py XML, or an Istanbul/Jest/Vitest `coverage-summary.json`), with its trend once it changed; test lines
  per code line, docs and specs per 100 code lines, TODO and FIXME markers, and the largest files.

Lock files, minified files and build output are left out; config files (JSON, YAML, XML, …) are counted apart.

![The code charts of the demo project: lines over time, languages and quality](images/dashboard-code.png)

To try the charts with some history, generate the demo project (a team wiki built up over four weeks, see
[examples/demo-history](../examples/demo-history), with code, tests, docs and a coverage report) and start the
dashboard on it; the screenshots show it (with simulated sessions, see `--sessions` there):

```sh
node examples/demo-history/make-demo.mjs ~/team-wiki-demo
node tools/openspec-dashboard/server.mjs ~/team-wiki-demo
```

### Validation

The **Validation** tab shows what `openspec validate` says about the change, and what it checked. It matters from
the moment a change is specified (design, spec deltas and tasks written) until it is archived: a draft in
`openspec/backlog/` is not an OpenSpec change yet, and an archived change is part of `openspec/specs/`, so the tab
says that instead of a result.

For a change that passes, the tab lists every spec delta the CLI checked: the operation (ADDED, MODIFIED, REMOVED),
the capability, the requirement and how many scenarios it has.

![Validation of a change that passes](images/dashboard-validation-pass.png)

When it fails, errors come first, then warnings and notes, each with the spec file it is about; a requirement
without a scenario shows a red **0** in the table. The tab is labelled **Validation · 2** (the number of issues),
and the change's card on the board says "✕ validation fails", so a broken spec delta is visible without opening
it.

![Validation of a change with a requirement without a scenario](images/dashboard-validation-fail.png)

Validation checks the structure: a proposal, requirements written with SHALL or MUST, at least one scenario per
requirement. Whether the code does what the scenarios say is for the tests and the review. The dashboard runs the
CLI again whenever a file under `openspec/` changes, and the tab says when it last checked, or what the CLI is busy
with.

### Git history

**⎇** in the header (on a project's page, in a git repository) opens the history of the project's repository; an
orange dot on it says there are uncommitted changes (the tooltip counts the files changed, added or deleted):

- at the top the commits, newest first, with a graph of the branches and badges for the current branch, other
  branches, tags and remote branches; more load as you scroll;
- below the selected commit: who made it and when, its message, its parents, the files it changed and their diff
  (a merge against its first parent).

The left line, in a colour of its own, is always main. Three switches narrow the list: **openspec/ only** (the commits
that changed the specs), **main only** and **current branch only** (both together: these two lines).

Click a commit or move with ↑ ↓ (or j k), Page Up, Page Down, Home and End. Click the commit id to copy it, a parent
to jump to it, a file to scroll to its diff. **⤢ Maximize** puts the commits and the details side by side; `Esc`
restores, then closes. A new commit shows up on its own. It only reads: nothing in the repository changes.

![The git history with a merge commit selected](images/dashboard-git-history.png)

**Back in time.** Double-click a commit (or select it and press Enter): the whole page shows the project as it was
at that commit: board, focus, milestone, roadmap, backlog and the files behind them (proposal, design, tasks). The
history shrinks to a small box at the bottom right, so the board has the room, and an orange bar at the top says
which commit you look at, with **◀ Earlier**, **Later ▶** and **Back to now**. With the box in front, ↑ and ↓ step
through the commits and the page follows: a time-lapse of how the project grew. **Board:** in the history's bar
picks a branch instead (its last commit), e.g. to see what a feature branch has done before it is merged. While you
look at an earlier state nothing can be changed (the agent's buttons and the question boxes are hidden), and the
live updates wait: **Back to now**, or closing the history, shows the current state again. Validation results and
the charts are those of today; the unchecked commits of the working tree are only in the live state.

![Back in time: the board at an earlier commit, with the history as a small box](images/dashboard-time-travel.png)

## Work with Claude

This chapter needs `--agent`. Every question, chat message and session is a normal Claude Code run and counts towards
your plan (details: [dashboard README](../tools/openspec-dashboard/README.md#agent-panel-optional)). Before the first
session:

- Allow what the workflow needs (the quality gate, `openspec`, `git add`/`git commit`) in the project's
  `.claude/settings.json`: nobody can answer permission prompts in a started session, so they are declined.
- Run `claude` in the project folder once and accept the trust dialog; until then Claude Code ignores the
  project's permission rules (the panel warns about it).
- Sessions running in macOS Terminal need nothing else (see below); for one in an IDE or another terminal app, set
  up the hook once.

### Chat

**Chat** (in the header and on the full-screen board) is a messenger about the project, independent of any ticket. The
**Assistant** reads the project but never changes it, knows its status and remembers the conversation.

![Chat next to the full-screen board](images/dashboard-chat.png)

- Enter sends, Shift+Enter starts a new line. **↑** on the first line of the input box brings back the messages you sent
  before (also when you write to a session; the last 100 per project, kept in the browser), **↓** goes forward again.
- **↺ New chat** next to **Send** starts over, like `/clear` (typing that works too); **↺ New brainstorm** does the same
  for 💡 Brainstorm.
- **⤢ Maximize** gives the chat the whole window; `Esc` brings the side panel back.
- A link to this computer or the local network in an answer (`http://localhost:5173`, `*.local`) opens in a new tab
  with **Shift+click**; a plain click leaves it alone, so you can select the text around it. Links to other websites
  open with a click.
- Every session started from the dashboard becomes a conversation of its own here. Sessions in a terminal have
  [a panel of their own](#sessions-in-your-terminal).

![Maximized chat](images/dashboard-chat-max.png)

**Quick replies.** Each of Claude's answers has a faint **⋯** next to its time. Move the mouse over the answer (or
tap ⋯) and a row of buttons appears:

- 👍 ✅ 🌿 🙏 🎉 💡 react at once, each with a short sentence ("I agree with this.", "Yes, go ahead with this.",
  "Thanks, that helps.", "Great, that is exactly right.", "Good idea, let us keep that."); only positive ones. 🌿
  accepts a proposal but has it done on a new git branch: Claude creates one named after it, works there and leaves
  merging to you;
- 🔁 asks for the answer again in simpler words, 📝 for a summary in a few bullet points, 📊 for an overview table,
  and 🔄 has it tried again (e.g. a failed run, after you changed something);
- ↩ quotes the answer in your next message; select a part of it first to quote just that part.

Claude gets the answer's first sentence (or the part you selected) as the reference, so it knows which answer you
mean even when the conversation has moved on, without the whole answer being sent again. Reactions show as small
badges on the answer, quotes as a quote above your text.

![Reactions, a quote and the quick-reply row in the chat](images/dashboard-chat-reactions.png)

### Ask about a change and update it

Every tab of a change has a question box below its content. The question goes to the assistant with that context (e.g.
"the design of add-due-dates" and its file), and the answer shows right there; **Continue in chat** opens the whole
conversation.

![Asking about the tasks right in the tab](images/dashboard-inline-chat.png)

When something should change, **✎ Propose update…** (next to Ask) opens a dialog for that tab: it shows the file with
its current content, and asks what should change (suggestions fill it in, e.g. "Split tasks that are too big"; if you
discussed the tab below it, that can be taken into account). **Propose** asks Claude for an updated version of the
file.

![Proposing an update of the tasks](images/dashboard-propose-dialog.png)

The proposal shows as a diff (removed lines red, added lines green, unchanged ones folded), in the dialog and
below the tab; **Accept** writes the file, **Reject** leaves it as it is. Claude itself never writes: only Accept
does, and only if the file has not changed since the preview (otherwise you get a new preview). This also works
in the chat, when you ask Claude there to change a file.

![A proposed update of the design, as a diff to accept or reject](images/dashboard-propose-update.png)
- **Current milestone** lists the other changes of the milestone; **Activity** lists every checked-off task and
  status change since the dashboard started, with a chart of tasks done over time.
- The **Board** shows every change in the column its files put it in. "Waits for #3, #6" names the unfinished
  prerequisites. The parking lot is the chip next to the counts.

### New tickets and ideas

**＋ New ticket** in the [backlog](#backlog) opens a form for the draft and its roadmap entry. **Add to roadmap** plans
it, ready to start: at the end of the chosen milestone, or, with **Position**, right below a row (after #3 it becomes
3a), so it comes before the rows that build on what it changes. **Save as idea** keeps it as a draft that still needs
refinement, listed under **Ideas** at the end of the backlog and nowhere else.

![New ticket form in the backlog](images/dashboard-backlog-new.png)

**💡 Brainstorm an idea** (or **Refine** on an idea) starts a brainstorming conversation in the chat. Claude asks
questions, checks the roadmap and the specs for overlaps and prerequisites, and keeps the ticket small; when you
agree, it writes the ticket as a card. **Review and save…** opens it in the form, where you plan it or keep it as an
idea (the form is in the backlog: a maximized chat goes back to the side panel, and from a popped out chat the
form opens in the dashboard's window). If the brainstorming does not lead anywhere, nothing is saved.

![Brainstorming an idea in the chat](images/dashboard-brainstorm.png)

### Start a session on a ticket

**Agent…** on a ticket adds the ticket's context automatically: **Ask** a read-only question about it ("Ask about
this task" next to the current task prefills one), or **Start session** to let a new session work on it with the
ticket workflow. The session then shows up in the chat, where you follow its steps, send it messages, end or stop
it, and continue it later.

![Asking about a ticket](images/dashboard-ticket-agent.png)

### Hand a milestone to Claude

**▶ on a milestone** (shown when you hover its button above the board) hands the whole milestone to a Claude Code
session in macOS Terminal. It first opens a dialog at the top of the chat panel:

- **Session** lists the project's running sessions (idle ones first) and **＋ New session** (a Terminal window in the
  project's folder). The one you pick shows below in read mode, so you can see what it is doing.
- **Prompt** holds the message, which you can change: start or continue the milestone until it is finished and merged
  (into main, or into staging for the [review](#milestone-review-on-staging)), plus three rules. Read the project's
  workflow rules and skills completely and follow them; ask open questions together before the first change; run only
  the tests a change can affect, and the full gate once, before main.
- **Send** types it into the session's terminal; a working session takes it after its current turn.

Your choice of session and prompt is remembered for ▶ in this project. A new session started this way is listed by its
milestone (**▶ M2 Multi-user**) instead of its last prompt. While another milestone is in progress, ▶ starts this one
in a worktree of its own, after a collision check (see [Parallel milestones](#parallel-milestones-worktrees)).

## Sessions in your terminal

With `--agent` the dashboard also finds the Claude Code sessions you started yourself, in a terminal or an IDE. You can
follow them live, answer their questions and write to them, without going back to the terminal.

### Follow a session

The terminal button in the header (`>_`) opens **Terminal sessions**; its badge counts the running ones. The drop-down
lists the sessions of the project, the latest on top, with the last prompt you typed there, whether it is working or
waiting for input, and when it last did something; ended ones stay in the list for 12 hours. Pick one to join it: you
see your prompts, Claude's replies and its steps, live. No setup is needed: the dashboard finds the sessions in Claude
Code's own records (`~/.claude/sessions`) and reads their transcripts.

![Joined a session: its prompt, steps and answer, and a question typed from the dashboard](images/dashboard-terminal-session.png)

The end of the thread says where it stands:

- **Working: <its current step> · since <time>**: the time that step started; hover it for when it started on your
  message;
- **✓ Done · waiting for your next message**, also when a command it started keeps running in the background, e.g. the
  app. Below it the dashboard then lists what still runs, with its ports and for how long;
- **Needs you**: it asks something; or **Session ended**.

**＋ New session** next to the drop-down starts one: a new Terminal window opens in the background with Claude Code
in the project's folder, and the panel joins the new session in write mode as soon as it runs, so you can write
your first prompt right here. In a folder Claude Code does not trust yet, the window comes to the front instead: it
asks once whether you trust the folder, and the session shows up after your answer. On Linux the first terminal
found is used (x-terminal-emulator, GNOME Terminal, Konsole, …); **Settings › General › Start new sessions in** takes
another one, as a command with `{cmd}` for the shell command that starts Claude Code there (e.g.
`wezterm start -- sh -lc {cmd}`). The dashboard writes into macOS Terminal; a session in another terminal can be
written to through the hook (below).

The drop-down also lists sessions running in other folders. One in another project the dashboard follows is under
**Other projects**: picking it switches to that project. One in a folder the dashboard does not follow is under
**Session only**: you follow it without a board, roadmap or specs around it (on a project's page read-only;
**✎ Write to it** opens it on the overview). **Onboard it as a project…** opens the onboarding chat for its folder, or
**Follow it as a project** when the folder has an `openspec/` already. On the overview, the terminal button lists every
running session the same way.

![A session in a folder the dashboard does not follow, with the offer to onboard it](images/dashboard-terminal-session-only.png)

### Write to a session

A joined session is read-only at first; **✎ Write to it** next to its state starts writing. Your message is typed into
the session's macOS Terminal tab and sent with Return, exactly as if you typed it there, also while the session works
(it takes it with its next step). For sessions elsewhere, see [the hook](#sessions-elsewhere-the-hook).

- **Ticks** on your latest message: ◷ while the dashboard types it in, ✓ once it is in the terminal, ✓✓ once the
  session has picked it up. If it could not be sent, the text is back in the input box with the reason.
- It goes as one line (line breaks become spaces), and only while Claude Code itself is in the foreground of that tab,
  never into a shell, and not while the session asks you something there.
- macOS asks once whether the dashboard may control Terminal. When the dashboard runs as a service, that question can
  stay unanswered in the background: the panel then says so, and the switch is in **System Settings › Privacy &
  Security › Automation**, under the dashboard's name.
- While you write, the details above the conversation fold into one line; **Details ▾** shows the session picker and
  the notes again. In a folder that is not a project of the dashboard yet, **Onboard as project** sets up OpenSpec
  there (after one confirmation; in the background, nothing committed), and **Follow now** follows one that has an
  `openspec/`.
- Claude's answers have the same [quick replies](#chat) as in the chat; the thread shows them as reactions and quotes.

### Questions and permissions

**When Claude asks you something**, its menu in the terminal shows up in the thread as a card: the question, its
options as buttons, a field for your own answer, and **Send answer**, which answers it in the terminal. Options Claude
recommends get a small **recommended** badge, and **👍 Recommended** takes them in one click.

![Claude's question as a card: the options, the recommended one marked, an own answer, 👍 Recommended](images/dashboard-ask.png)

Several questions at once show one after the other in a terminal, so without the [hook](#sessions-elsewhere-the-hook)
the card may only know the one on the screen; it then offers **Set up the hook**. With it, all questions are on the
card with their options. Answers that the menu cannot take follow as a message
(`[Answers to your questions] Which color? → Purple`). Answered questions stay in the thread with their answer.

**When it asks for permission.** A permission prompt (run a command, edit a file, read a file outside the project, …,
also one that a sub-agent asks for, and confirmations such as "Permanently delete …?" with No and Yes) shows up as a
card too: **🔐 It asks for permission**, with what it wants to do (the command, the file, Claude Code's warning) and
the prompt's options (Yes, Yes and don't ask again, No). A click on an option and **Send answer** picks it in the
terminal. Your own words in the field decline it (a No that changes no setting) and go to the session as what it
should do instead. Other prompts that the dashboard cannot read still say "Needs you": answer those in the terminal.

### Quick messages, commands and side questions

**⋯ under the input box** opens quick messages that are not about one answer but sent with one click as they are.
They are handy while a session works: the message reaches it mid-turn, and it answers before it continues. The
thread shows each one short, e.g. **👀 Status**.

- find out where it stands: 👀 the current status (done, now, next), ❓ whether anything blocks it or it needs a
  decision, 🔍 a summary of the changes so far (files and why, nothing committed), 📍 which task of the current
  change it is on and how many are left;
- steer the work: ⏸ finish the current step, then stop and wait, 🎯 stay within the current ticket and put anything
  else in the parking lot, 🧹 wrap up (finish the task, update tasks.md, summarize);
- quality and trying it out: 🧪 run the quality gate now and report the result, without fixing anything yet;
  ▶️ start the app in a clean way (stop what still runs, a clean build, start it) and say how to reach it. Claude
  ends that answer with a line `App: <URL>` (or `App: <command>`); the dashboard turns it into an **Open the app ↗**
  button, in the answer, next to **✓ Done** at the end of the thread and in the background list. Without that line
  it takes the first local URL of the answer (on a phone or tablet, `localhost` becomes the computer's address).
  ⏹️ stops the app (everything it started, until nothing listens on its ports), 🔃 restarts it (stop, rebuild what
  changed, start) and ends with the same `App:` line.
- git, at the end: the green arrow (**Commit**) asks it to make sure everything is up to date and commit, but not
  push; the blue arrow (**Commit and push**) to make sure everything is up to date, commit and push. While you write
  to a session whose folder is a git repository and has uncommitted files, the two arrows also sit right next to ⚙,
  one click each (checked once an answer is in, then every few seconds while the session waits; hovering one lists
  the files). They go away once everything is committed; in ⋯ they are always there, also before the first answer.

![Quick messages under the input box](images/dashboard-quick-messages.png)

![The app a session started: Open the app in its answer and next to Done](images/dashboard-open-app.png)

**Your own texts.** What every emoji sends (the reactions and requests on an answer, and these quick messages) can be
changed in **⚙ Settings › Emoji texts**, for every browser of this dashboard: one field per emoji, prefilled with the
text in use; **↺ Default** or an empty field brings back the default. Keep the last line "App: …" of ▶️ and 🔃, the
button that opens the app comes from it. Messages sent with an earlier text still show as their quick message.

![Settings › Emoji texts: what each reaction, request and quick message sends, one field per emoji](images/dashboard-settings-texts.png)

**/ in the input box** of a session you write to lists the slash commands and skills it knows, as you type: Claude
Code's most important built-in ones (`/compact`, `/context`, `/model`, `/code-review`, …), your own commands and
skills (`~/.claude`), the project's (`.claude/`, e.g. the `openspec-*` skills), those of enabled plugins and the
skills synced from claude.ai. Commands are blue, skills green; each shows where it comes from and what it does.
↑/↓ pick one, Tab or Enter takes it (Enter on a name typed in full sends it), Esc closes the list. Skills that
are only for agents (`user-invocable: false`) are left out.

**/btw** asks a side question: Claude answers it from the conversation, without tools, also while it works, and
neither the question nor the answer becomes part of the conversation. In the thread it is a card of its own (**BTW**).
It needs a session in macOS Terminal: Claude Code shows the answer only in an overlay there, which the dashboard reads
and closes again. Until it is closed, nothing else is typed into that terminal. A long answer is copied whole, and
your clipboard gets its text back (when it holds an image or files, you get the part that shows instead). A /btw you
typed in the terminal itself shows up as a card, too; **Close it** closes it there and keeps the answer.

**Esc** in the input box while the session works interrupts it, like Esc in its terminal. A bare Esc cannot be typed
into Terminal, so the dashboard sends Ctrl+C, which interrupts the same way. It does nothing while the session waits
(there Ctrl+C would ask to press it again to quit) or asks something; then Esc does what it always does here (it
shrinks or closes the panel).

### What its agents do

When the session starts agents (subagents, also in the background), a small chip in the lower left corner says how
many still work and how many are done. A click fans them out as cards (task, state, current step or steps and time),
and a click on one opens its details: its task, its result once it is done, and all its steps, live.

![Two agents working in the background, fanned out in the lower left corner](images/dashboard-agents.png)

![The details of an agent: its kind, steps and time, and its result](images/dashboard-agent-details.png)

In the thread only a slim line remains where an agent was started (🤖 *its task* · done) and where its report came back
(↩ 🤖 *its task* · reported back); both open the same details. Agents that are done stay in the stack for an hour, ✕ puts
one away, and the chip goes once none works any more. A message from another session unfolds to its text.

### How full its context is

Next to the session's state, a small bar shows how much of the context window the session uses, e.g. **45k / 200k**:
amber from 60 %, orange from 80 %, when Claude Code will soon compact the conversation (summarize it, and continue
with the summary). The tooltip has the exact number and how often it was compacted so far.

From 70 %, while the session waits at its prompt, **Compact now** types `/compact` into its terminal, so it happens
when it suits you, not in the middle of a task; **🗑️** at the end of the quick messages (⋯) does the same at any time.
Afterwards the gauge briefly shows the context before and after, and the thread has a line (*Conversation compacted
automatically: 531k → 21k tokens*).

<a id="the-press"></a>

Meanwhile *the press* runs behind the conversation: a hydraulic press squeezes its words into a small glowing cube of
green code, and what it squeezes out falls into `/dev/null`. **Settings › Write mode › While it compacts** has a
shorter ending; with reduced motion it is a still picture.

![While the session compacts: the conversation is pressed into a smaller and smaller box, the words squeezed out fall into /dev/null, and at the end the bin puts on shades, runs under the press and is flattened too](images/dashboard-compact-press.webp)

The window size is not in Claude Code's records, so the gauge works it out: a session that has been larger than 400k
tokens (or whose model says so, `[1m]`) counts with 1M, one larger than 200k with at least 400k. Otherwise it uses
**Settings › Write mode › Context window**: **Auto** by default (400k for Opus and Fable, 200k for the other models).

### Several sessions at once

**Side by side.** **Side by side** in the panel's header shows two sessions next to each other (one above the
other on a narrow screen), e.g. the session that implements a ticket and the one that reviews it. Each half is a
panel of its own, with its own session picker, write mode, input box and look; the left one starts with the session
you have joined, the right one with the most recent other one. It needs a second running session (start one with
**＋ New session**); until then the button is greyed out. **⇄ Swap** swaps the halves, **Close ✕** (or `Esc`)
goes back to the single panel.

![Two sessions side by side, each with its own input box](images/dashboard-side-by-side.png)

**To the background.** For a longer task, **⤓ Background** (next to **Read only**) closes the panel and keeps the
session in a list. A button in the header, on every page, counts them: its dot is amber while one still works, green
when all are done, red when one needs you or has an issue; **n ✓** counts the ones that finished since you last
looked. A click opens the list:

- pulsing amber: still working;
- **✓** green: done, waiting for your next message (with the start of its last reply);
- **?** orange: it needs you, it asks something in its terminal (a permission, a choice);
- **!** red: an issue, the session has ended or its last reply is an error.

![The sessions in the background: one needs an answer, one is done, one has ended](images/dashboard-background.png)

A click on an entry opens the session in write mode, ✕ removes it from the list (the session keeps running), **Clear
finished** removes the done ones. The chat's own conversations go there too: **⤓ Background** in the bar of the
Assistant, a 💡 brainstorm or a session on a ticket closes the panel while Claude works on the answer. The list is kept
in the browser.

**Pop out** detaches the session into a small window that stays on top of your other apps (picture in picture, in
Chrome and the installed app; in other browsers a normal window), with the whole write mode. **⤺ Back to the panel**
brings it back. The chat, a ticket's panel and the brainstorms pop out the same way; what you typed and did not send
goes along.

**Minimize** leaves a round icon in the dashboard's bottom right corner (it stays after a reload), and a click pops
the same session out again, so your main session is always one click away. Each project has one such icon. A second,
orange one appears by itself for a side job: a session that works on a [gate
fix](#local-ci-the-full-gate-after-the-approval), sets up a build Mac or looks for large leftovers. It goes once that
is done, and ✕ removes it while the session is idle.

**Activity.** While you write to a session, **Activity** in the panel's header (the pulse icon) puts the board's
activity feed on the left half of the header, in place of the title and the line "Writing to … · Working", which
hardly change: the two or three newest entries (a task done, a ticket moved or added), the newest on top, where a new
one slides in. While the session runs something in the background (its agents, or a command it left running such as
the app), the first line says so, from the time the earliest of them started, so you see how long it runs, e.g. "20:41
Background: 🤖 Review ticket 4 · ⚙ node :3000", with dots that move, and two entries follow; hover it for the full list
with each start time. The right half stays as it is, and the header does not grow. A click on the entries opens the
last ten; a ticket name there shows the ticket on the board. Another click on **Activity** brings the title back; the
page remembers the choice.

![Activity in the write-session header: the newest entry in place of the title, opened with a click](images/dashboard-write-activity.png)

### The look while writing

**▣ Terminal** shows the conversation in terminal colors (dark, monospaced; your own
messages keep a bright blue background, so they stand out), with the steps as the CLI shows them
(`⏺ Bash(git log --oneline -3)`, then `⎿` and the first lines of the result); a second click colors the whole panel,
including the input area, and a third brings the normal colors back. **A−** / **A+** change the text size, **A**
resets it. The CLI's own rendering of some tools (e.g. the colored diff of an edit) and live output while a command
runs are not shown.

**Falling code while you wait.** When an answer takes longer than 30 seconds, green code rains behind the
conversation, as in the Matrix style, until the session is done: the moment it stops, the answer is in, so you see
at a glance whether it has finished, even from across the room. It shows in both color modes and only while you
write to a session (with reduced motion it is a still image).

![Writing to a session in terminal colors: the steps as in the CLI, and falling code while the answer is on its way](images/dashboard-terminal-rain.png)

**⚙** below the input box opens **Settings › Write mode**: the falling code (off, after how many seconds, how fast),
how the press ends, how fast your messages glide in, their color, and the context window the gauge assumes. The look
settings are remembered in the browser.

![The Write mode settings: falling code, its delay and speed, how the press ends, the context window, and how your messages pop in](images/dashboard-settings-write.png)

### Sessions elsewhere: the hook

For a session the dashboard cannot type into (in an IDE, another terminal app or not on macOS), the panel offers **Set
up the hook**: a few lines in the project's `.claude/settings.local.json`, kept out of git through `.git/info/exclude`
(or run `node tools/openspec-dashboard/agent-hook.mjs install <project>`). Sessions started after that can be written
to; one that runs already is marked **◌ … read-only** until you restart it (`/exit`, then `claude --resume <id>`
continues it).

With the hook, your message reaches the session at its next step; a session that waits for input takes it with the
next prompt typed there (the message says so while it is queued). **👂 Keep it listening** changes that from the
session's next answer on: when it is done, it waits for your message instead of stopping (the terminal shows the hook
running; `Esc` there takes it back); **👂 Listening · stop** lets it finish. **Any session** sends to whichever session
takes the next step.

## Several projects

Pass several projects, or `--scan` a folder, and the dashboard starts with an overview of all of them:

```sh
node tools/openspec-dashboard/server.mjs --scan=examples            # add --agent for onboarding (below)
```

![Overview of three projects, and projects to onboard below them](images/dashboard-projects.png)

Each card shows the change being worked on and its current task, the task progress, the mix of statuses (the coloured
bar), the current milestone, validation problems and when something last happened. The most recently active project
comes first, and the cards update live. With `--agent` a card also says what its sessions do: **working** (orange),
**finished** (green) or **blocked** (red: a question, a permission, an error). A full gate that runs shows in blue,
with its progress and where it runs, and a review that waits for you in violet.

![Project cards: a session that needs an answer, one that works next to a review that waits, and a full gate that runs](images/dashboard-cards.png)

A red line at the bottom of a card means the project needs you: a session is blocked or a review is pending. Opening the
project clears it.

Click a card, or pick the project in the header, to open its dashboard; **All projects** in the picker returns to the
overview. The icon at the top left does the same faster: a click goes to the next project, a double-click to all
projects. Projects with the same folder name are told apart by the end of their path, e.g. `examples/todo-app` and
`acme/todo-app`.

### Daily digest

Below the cards, the **Daily digest** sums up every followed project since the start of the previous working day
(on a Monday: since Friday), or over **Last 7 days**:

- what moved: the tasks checked (and in which changes), the changes started, done and archived, new tickets, the
  number of commits;
- what needs a look (⚠): a change in progress without a step for two days, one that is done but not archived for a
  day, failing validation;
- what comes next: the current change and its next task, or the next change to plan.

It comes from the same history as the charts (the git log of `openspec/` and what the dashboard recorded while it
ran), so it costs nothing and is there at once; the project names lead to their pages. With `--agent`, **✨ Write it
up** has Claude turn it into a short briefing of a few sentences, which stays until the next day (or the next
period). Only the digest's numbers and change names go to Claude; it reads nothing else and uses no tools.

![The daily digest below the projects, with Claude's briefing](images/dashboard-digest.png)

With `--agent`, the digest also looks after Claude Code itself. When something needs doing, a highlighted **⚠ Claude
Code** box comes first: a newer version is available (with what is new, from the changelog Claude Code keeps
locally), the sign-in ends within three days or has ended (renew it with `claude auth login`), or sessions still run
an older version than the one installed (they keep it until restarted). Otherwise a small line says that Claude Code
is up to date and until when you are signed in. Everything comes from this computer: `claude --version`, `claude auth
status` and Claude Code's own files; nothing is fetched from the internet. Version, changelog and sign-in are read
at most once a day (also across restarts of the dashboard); **check again** next to it reads them right away, e.g.
after signing in again or updating. Which sessions run an older version is looked at every time.

![The Claude Code box in the digest: the sign-in ends soon, an update is available, sessions on an older version](images/dashboard-digest-claude.png)

### Onboard more projects

With `--agent`, the overview also finds projects to onboard (the lower half of the screenshot above). Enter a folder
under **Onboard more projects** and press **Discover**: it lists the folders below it with a `CLAUDE.md` or
`AGENTS.md` that the dashboard does not follow yet, with the first line of their README and their last commit. A
folder that has `openspec/` already gets **Follow**.

**Onboard** lets Claude set up OpenSpec and the ticket workflow in that project in the background (nothing is
committed; check the result in git), and adds the project to the dashboard when it is done. Not sure? **Chat about
it** first: Claude looks at the project read-only and recommends onboarding it or not. Then press **Onboard it**,
or **Skip → next candidate** to move on to the next one.

![Chatting about a candidate before deciding](images/dashboard-discover-chat.png)

While it runs, the row says what Claude is doing right now; **Show progress** opens the whole picture: Claude's plan
(it writes one first and keeps it current) with what is done ✓, what it is doing now ◐ and what is still open ○, a
progress bar, how long it has been running, and every step so far, newest at the bottom, updating live. Once the
project is followed, **What it did** shows the same with Claude's summary. A new project (below) shows the same
progress while it is set up.

![The progress of an onboarding: the plan and every step so far](images/dashboard-onboarding-progress.png)

### Start a new project

**＋ Start a new project** (on the right of the "Onboard more projects" heading in the screenshot above) brainstorms a
project that does not exist yet. It opens full screen; **⤡ Restore** (or `Esc`) shrinks it to a side panel, and the
choice is remembered. Choose the folder it
goes into and describe the idea; Claude asks about the problem, the users, the scope of a first version, the stack
and the quality gate, and proposes a first milestone of tickets. Once you agree it shows the project as a card.
**Create project…** asks for the folder name; **Create and set up** creates the folder and lets Claude write
`CLAUDE.md`, the README and the OpenSpec setup with the roadmap from the brainstorming, in the background and without
committing. The panel then shows the new project: the brainstorm stays on top, the setup follows, and the chat
below knows the brief you agreed on, so you can ask it about the project and what the setup wrote. The brief is kept
in the project as `openspec/brief.md`. From then on the dashboard follows the project, also after a restart; its first
ticket sets up the skeleton.

![Brainstorming a new project](images/dashboard-new-project.png)

**⚙ Expert mode** (next to the folder) sets the workflow the new project starts with, as toggle chips with sensible
defaults; **+ add** takes your own entries:

- **Quality gates**: build and unit tests, linting, type checks, integration and end-to-end tests, coverage,
  mutation testing, architecture rules, vulnerability and license scans, performance budgets;
- **Checked for every task**: e.g. a test proves it, only the tests its changes can affect run (the full gate runs
  once, before main), no TODOs;
- **Reviewed for every change**: e.g. matches the specs, security, error handling, test quality, accessibility,
  API compatibility, migrations;
- **Workflow steps**: one commit per ticket, acceptance check, diff review with validated findings, a long-term
  check, docs and diagram updates, parking lot. The **long-term check** (on by default) has a fresh agent ask of
  every change whether doing it this way, now and quickly, hurts the structure and maintainability in the long run:
  layers or module boundaries bypassed, new coupling, a second way of doing what the code already does, a fix of the
  symptom, or something the planned changes would have to rework. An acceptable shortcut goes to the parking lot as
  a trade-off to revisit; a harmful one is restructured in the ticket, or, when that would grow the ticket a lot,
  left for you to decide;
- **Branches** (choose one): everything on main (the default), a branch per ticket that is merged when the ticket is
  done, a branch per milestone that is merged when the milestone is done, or a branch per milestone that is reviewed
  on staging before it reaches main (see [Milestone review on staging](#milestone-review-on-staging));
- **Documentation**: e.g. a README with setup and usage, CLAUDE.md / AGENTS.md kept current, an architecture
  overview, decision records (ADRs), an API reference, a user guide, a changelog, diagrams of the architecture and
  the main flows;
- **Diagram format** (choose one): Mermaid (the default; GitHub renders it), PlantUML, or both;
- **Diagram types**: which diagrams the project draws and keeps current, e.g. system context and containers (C4),
  components, sequence diagrams of the main flows, the data model (ER), state machines, activity or flow charts,
  deployment, class diagrams;
- **Container engine** (choose one): Podman (the default), Docker, or none (install on the host);
- **Tools and services**: tools that are not installed on the host run in a container; check the local containers
  and images for services to reuse before installing anything; dev services in a compose file; pinned image
  versions;
- **Version control** (choose one): git, local only (the default); git on GitHub, on GitLab or on another platform;
  or no version control;
- **Repository visibility** (choose one, only with a platform): private (the default) or public;
- **License** (choose one): none yet (the default), MIT, Apache-2.0, BSD-3-Clause, MPL-2.0, GPL-3.0-or-later,
  AGPL-3.0-or-later, or proprietary.

Claude gets them with your next message and plans with them (the first ticket sets up the chosen gates). **Create**
makes them binding: they go into the project's `openspec/config.yaml` (the quality gate, the rules for tasks, what
every review covers, the documentation, the diagram format and types) and its CLAUDE.md. Your choices are remembered
for the next project. Create also sets up version control as chosen (no `git init` without it) and adds the license: a
`LICENSE` file with its text and the SPDX identifier in the README. With a platform, the hosting goes into CLAUDE.md,
and the panel of the new project offers **Create it on GitHub**: an empty repository of the chosen visibility, made
with the GitHub CLI (`gh`, signed in) and added as `origin`; nothing is pushed, and a public one asks first. For
GitLab and other platforms the panel says what to run.

With the container check on, the dashboard adds the list of your local containers and images to the message (it
only lists them; nothing is started), and Claude suggests what fits, e.g. the Postgres that is already running for
the database and a mail catcher for the e-mails, instead of installing something on the host. The message shows
📦 for it; hover it to see the list. Once the choices went with a message, the panel folds into one line, so the
brainstorm has the room again; **Show** opens it. While the list is open, the row with **⚙ Expert mode** stays at the
top as you scroll: **Done ▴** (or ⚙ Expert mode again) closes the list and keeps the choices on; only **Turn off**
switches expert mode off, and then nothing of it goes with the brainstorm or with Create.

![Expert mode for a new project](images/dashboard-new-project-expert.png)

**📎 Attach** (next to Send, or drop files on the panel) sends files with your message: a spec, notes, a sketch, a
PDF, up to 5 files of 10 MB each. Claude reads them together with what you write; the message shows them as 📎.
**Create** hands them to the setup as part of the brief, so CLAUDE.md, the configuration and the first tickets take
them into account. The files stay in the dashboard's state folder (`~/.local/state/openspec-dashboard/attachments`)
and are not copied into the project.

![Claude suggests reusing local containers for the new project](images/dashboard-new-project-containers.png)

### Archive and unfollow

Every project the dashboard follows costs a little all the time: it watches `openspec/`, looks at the files of the
whole project to tell when something was last written, and validates the changes with the OpenSpec CLI (in a
container, if you use one) whenever `openspec/` changes. So with `--agent`, each card has two links at the bottom
(they show when you point at the card):

- **Archive**: for a project that is done or on hold. The dashboard stops watching, scanning and validating it; it
  moves to a folded **Archived** section below the projects, with the status it had. **Reactivate** follows it again.
- **Unfollow**: the dashboard stops following it and lists it below only by name; **Follow again** brings it back,
  **Archive** moves it to the archived ones (without the status, since it was not watched any more), ✕ removes it
  from the list.

Neither changes anything in the project, and both are remembered, also for projects given on the command line. The
dashboard keeps following at least one project, and a project Claude is working in (a session or an onboarding)
can only be put aside once that has ended.

![A project's Archive and Unfollow links, an archived project and an unfollowed one](images/dashboard-archived.png)

To keep large projects cheap, the dashboard looks at a project's files every 10 seconds only while someone has it
open, and every 2 minutes otherwise (the "files written" figure on a card can be up to 2 minutes old); a project
that takes long to look at is looked at less often.

### Move a project to another folder

**Move…** on a card asks for the new folder, shows what will happen, and moves the project there, together with its
worktrees. The dashboard goes on with it as before. Close sessions and programs that use the folder first. Earlier
Claude Code sessions and Claude's memory of the project stay with the old path.

## Milestones in a team

These ways of working with milestones are optional and need `--agent`. They build on [▶ on a
milestone](#hand-a-milestone-to-claude):

- a developer [reviews](#milestone-review-on-staging) a finished milestone before it reaches main;
- a session goes on with its recommendation, and you [review its decisions](#decisions-to-review) later;
- a second milestone runs [in parallel](#parallel-milestones-worktrees), in a worktree of its own;
- the full quality gate runs [after the approval](#local-ci-the-full-gate-after-the-approval), while the next milestone
  goes on.

### Milestone review on staging

With the branch strategy **a branch per milestone, reviewed on staging** (⚙ Expert mode when you [start a new
project](#start-a-new-project), or the optional line in `openspec/config.yaml`), a finished milestone does not go to
main directly. Its session merges the milestone's branch into `staging`. A developer of the team reviews it in the
dashboard, and the dashboard merges it into main once they approve it.

The board then shows a box above the current milestone: **🔍 M1 waits for the review on staging** with
**Review…**, which opens the review over the whole window:

- **All changes** (the default) is everything staging has that main has not, as one diff. **Step by step** lists the
  tasks' commits of the milestone (one per ticket) for a closer look at each step.
- **Side by side** or **Unified**, with the words that changed marked. **Collapse unchanged** folds the lines
  between the changes; click a fold to open it.
- Keys: `n` / `p` go to the next or previous change, `]` / `[` to the next or previous file, `Esc` closes.
- **Comments:** click a line number to comment on that line, or use **💬 Comment on the file**. Each comment gets a
  number, `[1]`, `[2]` and so on. The row at the bottom lists them; click one to jump to it.
- **Request changes** needs a reason. The reason and all the comments with their numbers become one response. The
  board then shows **✎ Changes requested** with **🔁 Rework…**, which hands that response to a Claude Code session:
  - the session plans a small rework milestone (`M1.1 "Rework of M1"`) from the feedback;
  - it does the rework;
  - it merges the rework into staging for the next review, which covers everything again.
- **Approve and merge into main** merges exactly the reviewed state of staging into main as a merge commit, with the
  review record in `openspec/reviews/<milestone>.md`. The record holds who reviewed it, when, the reasons and the
  comments of every round. The git history then opens with the merge selected.

![The review of a milestone: all changes against main, side by side, with a comment on a line and one on the file](images/dashboard-review.png)

The dashboard refuses to merge, and changes nothing, when:

- main is checked out with uncommitted changes;
- staging got new commits since you opened the review (**Reload** shows them);
- the merge would conflict. The board and the review show that beforehand, with the files: **⤵ Resolve conflict…** opens
  the ▶ dialog for the session that works in the branch's folder (for a gate fix the one that made it) or a new one.
  Afterwards review the branch again and approve it.

![A milestone that conflicts with main: the board says so before anybody tries to merge](images/dashboard-conflict.png)

**Only `.md` files in `openspec/`** (plans, decisions, specs) need no review: the dashboard approves and merges them by
itself a few seconds after they are on staging. It waits for you when you have commented on them or requested changes.

The next milestone starts only when you start it, for example with ▶.

### Decisions to review

A session asks its questions before a milestone starts and then decides smaller points itself. Each question also has
the answer **For now as recommended, review later**: the session goes on with its recommendation, and you come back to
it when you have thought about it. Each of these answers, and each decision the session makes itself, is recorded in
`openspec/decisions/<milestone>.md`, and a planned milestone collects their review, e.g. **M5b "Follow-up of M5"**.
The review opens once M5 is handed over, because its session may still change a decision until then. You decide when
to work on it: **▶** on it (or **Review…** in the backlog and above the board) goes through them, with what was
decided, why, and the alternatives:

- **Accept:** done.
- **Reject…:** write what you would do instead; it may be rough. **Reject and brainstorm** opens a brainstorming that
  knows the decision and works your idea out with you. It ends in one or more tickets; each one you save (**Review and
  save…**) becomes the follow-up of the decision, as a ticket of M5b. Until one is saved, the decision stays on the
  list.

![The decisions of a milestone to review: what was decided, why, and the alternatives](images/dashboard-decisions.png)

Once everything is reviewed, **▶** on M5b starts its tickets like those of any milestone. When no ticket came out of the
review, M5b is complete.

Accepting the last one is the approval: the dashboard commits the review on `staging` and merges it into `local-ci`,
or into main without local CI. When `staging` has other work that you haven't reviewed, it waits for your approval
together with that. When tickets came out of the review, or another branch is checked out, the dashboard only writes
this into the project's files, as it does for new tickets, and the next commit of a session takes it along.

A review belongs to the folder you made it in. What you reviewed on a worktree's page is not asked again on the
project's page, which says where the answers are until they are merged. **Finish the review…** on either page hands
that to a session of the worktree: it commits your answers with their follow-up tickets and merges them for your
approval.

### Parallel milestones (worktrees)

While one milestone is in progress, **▶** on another one starts it in parallel, in a git worktree of its own: a
second folder next to the project (`<project>.worktrees/m4`) on the branch `milestone/m4`, from main. The two lines
then don't get in each other's way, as long as they don't change the same code.

Before anything is created, ▶ runs a **collision check** against every milestone in progress:

- **likely collisions:**
  - a prerequisite of the new milestone that the other line has not finished;
  - a spec that both change;
  - a file that the other line has changed already;
- **possible collisions:**
  - soft prerequisites;
  - files that both plan to change (named in the drafts, proposals and designs);
  - the same area in the roadmap.

**No collision found** shows **Create the worktree and start**. With **a possible collision** you see each cause
with its files or specs. Review them, then either **Pick another milestone**, or tick "I reviewed the causes and
accept that the merge may not be easy" and start anyway. A milestone whose rows are not on main yet cannot start in
a worktree: commit its planning to main first.

![▶ while M1 is in progress: M3 would start in a worktree, and the check found a file M1 has changed already](images/dashboard-parallel-check.png)

**What happens after the start:**
- The worktree has a page of its own (**todo-app · M4**, not in the project list), which opens
  with ▶ ready to start a session there.
- The session's first step is its own collision check, with the code in front of it. If it finds more, it asks you
  before it changes anything: pause the milestone (the worktree stays), or continue and accept the risk.
- The board of the main folder shows **⑂ M4 runs in parallel in a worktree**, with **Open**.

**At the end:**
- The session merges main into its branch, resolves the conflicts in the worktree, runs the quality gate, and hands
  the milestone over on its own staging branch (`staging-m4`).
- You review it like any milestone (**Review…**). Approving merges it into main, also for projects that don't use the
  staging review otherwise.
- Afterwards the dashboard removes the folder and its merged branches by itself, once no session is open in it, no
  program runs from it and nothing is uncommitted. Files git ignores (build output) go with it.

▶ on the milestone the main folder works on continues there as before. When the main folder is free, a new milestone
starts there, after the same check against the worktrees.

### Local CI: the full gate after the approval

A full quality gate can take long. With **local CI** (a `localCi:` block in `openspec/config.yaml`, see the skill's
config snippet), the sessions hand milestones over after the targeted checks of their tickets, and the full gate
runs later, while the next milestone goes on:

- **Approve** merges staging into the branch `local-ci`, not into main. The dashboard runs the full gate on exactly
  that revision, in a worktree of its own (`<project>.worktrees/local-ci`), one run after the other. The board and the
  project's card show where it runs and how far it is (compared with the last green run).
- **Green:** that revision goes into main. A milestone approved meanwhile gets its own run afterwards.
- **Only `.md` files or OpenSpec's yaml files changed** (e.g. a review of decisions you accepted, a workflow rule): it
  goes into main without a full gate. Another `gate` or `precheck` command still gets its run.
- **Red:** the board shows **✕ Full gate red for M1** with the failing tests, and milestones approved after it wait
  (**⏸ M2 waits for the fix of run #2**).

![A red full gate: the failing tests, the fix, and the milestone that waits for it](images/dashboard-gate-red.png)

What you can do about a red gate:

- **🛠 Fix…** creates the fix milestone (`M1.1 "Gate fix of M1"`) in a worktree from `local-ci` and opens its ▶ dialog
  with the failure report. A session there fixes it like a rework, and you review and approve it as usual. Its run
  then checks everything together, and M1, M2 and the fix go into main. When the fix is red itself, the next one goes
  on in the same worktree.
- **Fixed in…**: the fix is already being made in another milestone. Pick it, and the board waits for that one;
  **Change…** takes it back. It lists the milestones whose branch contains the red revision.
- **Run again** repeats a red or a stopped run; what waited for it goes on waiting until the new run is green.
- **Dismiss** lets the rest go on without a fix (not while a fix is being made, reviewed or tested).

The same failure in another run gets no second fix: that run is linked to the first, or stopped early. **Last runs**
lists the recent runs with their logs.

**☁ Remote** runs the gates on a [build Mac](#builds-on-other-macs). When none answers, the run goes here and ⚠ says
why; nothing waits for the build Mac. A run there survives a lost connection: when this Mac slept, was in another
network or the dashboard was restarted, it fetches the output and the result afterwards. A build Mac that does not
answer for 5 minutes is given up, and the run goes here. When one lacks tools of the gate, **Set up …** starts a
session that finds out what is missing and sends it as one request, which you accept on that Mac.

**Disk space.** Builds leave a lot behind. A project can name a script for that (`cleanup:` in `openspec/config.yaml`,
also without local CI); the dashboard runs it after a gate, after an approval and before it removes a finished
worktree. When a project still takes over 10 GB more once a milestone is in main than when it started, its card says
so, and **Find the leftovers…** starts a session that looks for the cause.

**For the gate's script:** let it run through `tools/run-tests.sh`, which comes with the [workflow
skill](../skills/openspec-ticket-workflow/references/test-scripts.md). It prints when the tests start and end, a line
for every minute without output, and the result, so the dashboard can tell tests from building and a long silence from a
hang. The review warns when a milestone changed the script and that version never ran green.

The gate must stand two runs at once (here and on a build Mac, or a run next to a session's own checks): no fixed
container or image names, ports or paths outside the checkout. Every run gets its own `TMPDIR` and
`OPENSPEC_CI_SLOT` (`local` or `remote`) to build such names from.

## Settings and extras

### Styles

The dashboard has ten styles:

| Style | Look |
|---|---|
| **Flat** (default) | clean and quiet |
| **Glass** | frosted panels over a soft colour field |
| **Clay** | warm ivory and terracotta with serif headings, close to the look of Claude; warm charcoal in dark mode |
| **Paper** | post-its on light wooden boards, one colour per column, the current task on a sticky note |
| **Whiteboard** | marker on a framed whiteboard, cards held by magnets; a dark glass board in dark mode |
| **Blackboard** | chalk on a green board in a wooden frame; always dark |
| **Notebook** | squared paper with a red margin line, handwritten headings, quiet cards |
| **Matrix** | falling green code behind glowing panels; always dark; the rain stops with reduced motion |
| **Terminal** | retro green-screen CRT with scanlines and a blinking cursor; always dark |
| **Comic** | halftone dots, thick ink outlines, the current task in a speech bubble |

**☰** at the end of the header holds the style picker, **◐ Switch** for light and dark, and the settings; both choices
are remembered per browser. In a link, `?style=<name>` (lower case, e.g. `notebook`) and `?theme=light|dark` set them,
e.g. http://127.0.0.1:4590/?style=paper&theme=dark.

| Flat, light | Flat, dark | Glass, dark |
|---|---|---|
| ![Flat style, light](images/style-flat-light.png) | ![Flat style, dark](images/style-flat-dark.png) | ![Glass style, dark](images/style-glass-dark.png) |

| Clay, light | Clay, dark |
|---|---|
| ![Clay style, light](images/style-clay-light.png) | ![Clay style, dark](images/style-clay-dark.png) |

| Paper, light | Paper, dark |
|---|---|
| ![Paper style, light](images/style-paper-light.png) | ![Paper style, dark](images/style-paper-dark.png) |
| ![Paper style, board in full screen, light](images/style-paper-board-light.png) | ![Paper style, board in full screen, dark](images/style-paper-board-dark.png) |

| Whiteboard, light | Whiteboard, dark |
|---|---|
| ![Whiteboard style, light](images/style-whiteboard-light.png) | ![Whiteboard style, dark](images/style-whiteboard-dark.png) |
| ![Whiteboard style, board in full screen, light](images/style-whiteboard-board-light.png) | ![Whiteboard style, board in full screen, dark](images/style-whiteboard-board-dark.png) |

| Blackboard | Blackboard, board in full screen |
|---|---|
| ![Blackboard style](images/style-blackboard.png) | ![Blackboard style, board in full screen](images/style-blackboard-board.png) |

| Notebook, light | Notebook, dark |
|---|---|
| ![Notebook style, light](images/style-notebook-light.png) | ![Notebook style, dark](images/style-notebook-dark.png) |

| Matrix | Terminal |
|---|---|
| ![Matrix style](images/style-matrix.png) | ![Terminal style](images/style-terminal.png) |

| Comic, light | Comic, dark |
|---|---|
| ![Comic style, light](images/style-comic-light.png) | ![Comic style, dark](images/style-comic-dark.png) |

### As an app

`launcher.mjs` installs a launcher with the dashboard's logo: on macOS an app in `~/Applications` (Launchpad,
Spotlight, and in the Dock if you drag it there), on Linux an entry in the application menu. A click starts the
dashboard if it is not running yet and opens it in a window of its own (Chrome, Edge, Brave or Chromium, without tabs
and address bar). The options after `--` are the dashboard's:

```sh
node <path-to>/tools/openspec-dashboard/launcher.mjs install -- --agent --scan=~/code
```

| Option or command | What it does |
|---|---|
| `--port=` | the port (4590 by default) |
| `--name=` | the app's name |
| `--tab` | opens a tab of the default browser instead (also when none of those browsers is installed) |
| `--service` | runs the dashboard from login on (macOS: a LaunchAgent; Linux: a systemd user service) |
| `--service --no-app` | only the service, without the launcher app |
| `launcher.mjs stop` | ends a dashboard the launcher started |
| `launcher.mjs uninstall` | removes the launcher and the service |

**With its own icon in the Dock.** The page can be installed as a web app: **☰ › Install…** or **Install** in the
address bar (Chrome, Edge, Brave; Safari: File › Add to Dock). A web app cannot start the dashboard by itself, so
combine it with `--service`; then the pinned icon always finds it, and the launcher app is no longer needed
(`--no-app`).

### On a phone or tablet

With `--agent`, **☰ › On a phone or tablet › QR code…** (or **⚙ Settings › Phone & tablet**) lets devices in the same
Wi-Fi open the dashboard. It is off by default.

![Settings › Phone & tablet: on, read only, with the QR code to pair a device](images/dashboard-settings-lan.png)

- **Pair** each device once: scan the QR code with it (or open the link shown next to it), and it stays paired for 90
  days. **New key** unpairs every device.
- A paired device is **read only** by default: board, roadmap, backlog, charts, history and the digest, live, with no
  chat and no sessions. **Read and write** gives it everything a page on the computer has, e.g. to follow a session in
  a terminal and answer it from the sofa.
- The dashboard then also listens on this computer's address in the local network, only on private addresses
  (192.168.x.x, 10.x.x.x, 172.16–31.x.x), and only answers devices in the same subnet. The connection is plain HTTP
  and the link is a key, so use it in a network you trust. Only the computer itself can change these settings.

### Voice input and rephrasing

**Voice input**: if Podman has a speech-to-text image (whisper.cpp's `whisper-cli` with a model), the text boxes get
a microphone. Click it, speak, click **Stop**: the recording is transcribed locally in that container, and the text
lands in the box for you to check before you send it. Pick the language you speak next to it; that is much faster
than **Auto**.

**Rephrase**: with a local language model (an OpenAI-compatible server given with `--rephrase-url`, or a Podman image
with an LLM adapter), **✨** (Rephrase, next to the microphone) turns a rough draft into a clear prompt: to the point,
nothing important dropped, in the language you wrote. It shows a suggestion; **Accept** replaces your text, **Reject**
keeps it. On a CPU the first request waits until the model has loaded.

**⚙ Settings** (in the header's ☰ menu, and next to Rephrase) shows the models in use, with the matching option and
its image and model filled in. With **Choose automatically** the dashboard picks them; untick it to keep that setup
fixed or to choose: for Rephrase a container with its image and model, a local server such as Ollama or LM Studio (URL
and model name), Apple's on-device model on macOS 26 with Apple Intelligence, or off; for speech-to-text the whisper
image, or off. **Test** tries the setting with a sample sentence, **Load now** starts a container model before you
need it.

![Settings: the local models in use](images/dashboard-settings-models.png)

### Podman

The **Podman** tab of the settings (on the overview also behind the box button in the header) shows how the Podman VM
is doing (memory, CPU load, disk) and its containers: the 15 used last at the top (running ones first), then all
others by name, each with a **Start** or **Stop** button. When the VM is stuck or full, **Restart the VM** stops and
starts it; the containers you checked (↻) come back, the others stay stopped. The dashboard's own model container
cannot be checked: it is removed when it stops and started again on the next request.

![Settings: the Podman VM and its containers](images/dashboard-settings-podman.png)

### Load of this computer

The pulse line in the header, next to the project list, shows CPU, memory and network over the last 2 minutes (macOS and
Linux). A click on it hides them, and while they are hidden nothing is measured.

![The load of this computer in the header: CPU, memory and network](images/dashboard-load.png)

### Usage of your Claude plan

With `--agent`, the gauge button in the overview's header (on a project's page: **☰ › Usage…**) shows what `/usage`
shows in Claude Code, to read at a glance: each limit of your plan (the session, the week, per model) with how much is
used and when it resets, and what contributes to the usage over the last 24 hours and 7 days.

![The usage of the Claude plan: limits with their reset time, and what contributes (example numbers)](images/dashboard-usage.png)

Below, **Activity** shows what `/stats` shows in the CLI: the tokens per day by model (over 7 or 30 days or all of
them, the cache reads included), the messages per day, and the totals. It comes from Claude Code's own statistics,
which are only updated when `/stats` is opened; the dashboard counts the days after that from the transcripts. **↻
Refresh** asks again. The dashboard runs `claude -p /usage` for it, which does not use the model.

### Keep the Mac awake

On macOS with `--agent`, the cup in the overview's header (on a project's page: **☰ › Keep the Mac awake**) keeps the
Mac from going to sleep when idle: for 1 hour, for 4 hours or until you turn it off, optionally with the display on,
and on mains power also with the lid closed. The dashboard runs `caffeinate` for it, so no terminal has to stay open;
it ends together with the dashboard, and after a restart of the dashboard it is on again for the rest of its time.
The cup is colored while it is on. Below, the popover lists who keeps the Mac awake right now: Claude Code does so on
its own while a session works, and a `caffeinate` started in a terminal shows up with **Stop**, so that terminal can
be closed.

Keeping the Mac awake does not stop the screen saver, nor the screen lock that comes with it: those follow the idle
time of macOS.

![Keeping the Mac awake for an hour, and who else keeps it awake](images/dashboard-awake.png)

### Open the project folder

The folder button in the header (with `--agent`, on a project's page) opens the project's folder in a file manager.
Which one is set in **⚙ Settings › General** under **Open project folders with**: empty for the system's file manager
(Finder, Explorer, `xdg-open`); on macOS the name of an app, which opens the folder with `open -a <app>`; or a command
with `{dir}` for the folder, e.g. `my-file-manager --path {dir}`. The command runs without a shell, and the setting is
kept in the dashboard's settings file, not in the project. The file manager has to accept a folder to open, as a
start argument or (on macOS) as a document to open; one that ignores it only starts.

## Builds on other Macs

On macOS with `--agent`, builds and tests can run on another Mac in your LAN: a "build Mac". Sessions on this Mac keep
the sources, write the code and commit; when one runs `./mvnw verify`, `./gradlew test` or `podman build`, the build
runs on the build Mac while it answers, and on this Mac when it does not. Nothing changes per project, and the
session sees the same output and exit code either way.

![Think here, build elsewhere: your Mac plans and writes the code, build Macs in the LAN run the builds and tests, and your Mac takes over when none is around](../diagrams/build-macs-overview.png)

There are two ways to add one:

- **a permanent build Mac**, set up with a script that is run there once;
- **an optional one**, where a small app is started by hand when it should help. Simpler to try, and after a yes
  there it can do [other work](#topics-other-work-on-a-paired-mac), too, e.g. run containers.

### A permanent build Mac

1. **☰ › Builds on other Macs › Create the setup bundle…** writes the folder `openspec-build-mac` (and its zip) to
   Downloads: the setup script with this Mac's key, LAN, JDKs and container images, and a README with every step.
2. Copy it to the other Mac (AirDrop, a USB stick) and run
   `bash ~/Downloads/openspec-build-mac/offload-setup.command` in Terminal there, in the account the builds should run
   in. It checks the Mac, installs what is missing (Homebrew, the JDKs, Podman
   and its VM), allows only this Mac's key, only from the LAN, and checks again. It asks for the administrator password
   and once before it restricts SSH, and prints a fingerprint at its end.
3. Back here, **Look for Macs in the LAN** lists it (or type its name, e.g. `m4.local`): **Add**, compare the
   fingerprint, **Trust and add**. Then tick **builds and tests of every project run on a build Mac** (sessions
   started from then on).

### An optional build Mac

A Mac that should help only now and then runs a small app instead. While the app runs, builds can go there; when it does
not, they run here.

1. **☰ › Builds on other Macs › Create the node app…** writes the folder `openspec-node` to Downloads. Copy it to the
   other Mac and run `perl ~/Downloads/openspec-node/openspec-node.pl` in Terminal there, in an administrator account.
   It needs nothing else installed and listens on port 80 (`--port 8080` for another one).
2. Here, type its address and choose **Pair…** (or **Look for Macs in the LAN**, then **Pair**). Both Macs show a code:
   when it is the same, answer `y` there and choose **Same code: add it** here.
3. **Set up as a build Mac…** installs Homebrew, the JDKs, Podman and the images there, after a yes on that Mac.
4. **Set up something else…** does the same for anything a project needs later: one title and its commands, for one or
   several apps, and one yes there for all of it.

The app shows every request, command and build, and keeps a log. The administrator password is typed on that Mac only.
Ctrl-C ends the app and what runs through it; `e` ends only what is being set up.

**Pairing** is needed once per Mac. The two Macs exchange their keys, and the code both show is made from them: when it
is the same on both, nobody sits in between. Only requests from the local network are taken, one at a time. From then on
builds can go there without asking; anything else needs a topic. `perl openspec-node.pl paired` lists the paired Macs,
and `… forget <id>` takes a pairing back.

### Topics: other work on a paired Mac

With a **topic**, a session can use a paired Mac (one that runs the app) for more than builds, for a limited time and
only after a yes there. For example:

- build container images with Podman there, and start, check and remove containers;
- run long tests, a database or a load test in containers, away from the Mac you work on;
- take screenshots with a browser in a container (the pictures of this guide were made that way);
- install a tool or library that a project needs.

Ask for it in your own words, e.g. *"Do this on the build Mac with Podman, and ask for a topic there."* Then:

1. **The session asks.** The app on the other Mac shows the title and what the topic is going to do. Nothing runs before
   somebody answers there.
2. **You answer there:** `y` allows it for two hours, `y8` for eight (more than 24 is asked again); anything else
   refuses.
3. **The session works:** it sends files, runs commands and gets the output back, as often as it needs to, without another
   question. The app shows and logs every command. When one needs the administrator password, you type it there.
4. **It ends** when the session closes it, when the time is over, or when you type `e` there. A closed topic can't be
   opened again: the next one needs a new yes.

**Several topics at a time** are fine, also from different sessions or projects. Each one has a number, a yes, a time limit
and a log of its own, and ending one leaves the others alone. With more than one, the app goes to a full screen: the list
of topics on top, the question or the log of the chosen one below (`t` opens it at any time, `l` leaves it). There `y`
asks for the hours next, and a long request has to be read to its end first. The choice only moves by hand, so you never
say yes to a request that has just slipped in.

**What a yes means:** for that time the session can run any command there as your user, containers included, not only what
the text of the topic says. So say yes only to a Mac and a session you trust. What a topic leaves behind, e.g. images or
containers, stays there unless the session removes it.

By hand, the same works with `node tools/openspec-dashboard/offload.mjs`:

```sh
node offload.mjs topic <name> '<title>' -- '<commands>'               # ask, run, close
node offload.mjs topic-open <name> '<title>' '<what it does>'         # ask; prints the topic's id
node offload.mjs topic-put <name> <id> <file>                         # send a file
node offload.mjs topic-run <name> <id> -- 'podman ps'                 # run commands, any number of times
node offload.mjs topic-close <name> <id>
```

### Where a build runs

The icon with the arrows in the header shows it: green = a build Mac is ready, blue = it is building, **amber = the
local failover**: a build runs here because no build Mac answered (or did in the last 30 minutes), grey = no build Mac
reachable. A click shows the build Macs with what they use right now (CPU, memory, disk, Podman), the builds running
now and the last ones with where they ran and why, and the other Macs in the LAN.

![The build Macs: one building (with what it uses right now), one waiting for a yes, the build running now, the last builds with a local failover, and the Macs in the LAN (made-up machines)](images/dashboard-build-macs.png)

Builds that need this Mac (dev mode, anything with `git`, a log file in `/tmp`) always run here. More build Macs are
added the same way; a build goes to the first free one.

![Build Macs: builds elsewhere in the LAN, here when none answers](../diagrams/build-macs-concept.png)

How one build travels, and how a build Mac is set up:
[data flow](../diagrams/build-macs-dataflow.png) · [setup](../diagrams/build-macs-setup.png).

## Tips

- If OpenSpec runs in a container or behind a wrapper, start the dashboard with `--cli=<wrapper>`.
- Without `--agent` the dashboard never writes to your project. With it, it writes what you ask for there: the order of
  the backlog, tickets and ideas, updates you accept, reviews and the milestones you approve. Its own history lives in
  `~/.local/state/openspec-dashboard/`.
- Ticket by ticket, `openspec/specs/` becomes the description of what the system does today; point new team
  members and new agents there first.
- More options: [dashboard README](../tools/openspec-dashboard/README.md). The skill itself:
  [SKILL.md](../skills/openspec-ticket-workflow/SKILL.md).
