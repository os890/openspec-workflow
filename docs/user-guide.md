# User guide

This guide takes you from the sample to your own project in four steps: look at the sample, set up the workflow,
run tickets with an agent, and follow the progress on the dashboard. You need Node 20+, an agent that reads
skills (e.g. Claude Code) and the [OpenSpec](https://github.com/Fission-AI/OpenSpec) CLI. Rendering the diagrams
also needs podman.

## 1. Look at the sample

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

## 2. Set up your project

Copy the skill into your project and let the agent set the workflow up:

```sh
cp -r skills/openspec-ticket-workflow <your project>/.claude/skills/
```

Then ask the agent, in your project:

> Set up the OpenSpec ticket workflow. The quality gate is `pnpm verify`.

The agent merges the workflow into `openspec/config.yaml`, creates `openspec/roadmap.md`, a draft per planned
change in `openspec/backlog/` and the parking-lot change, and adds one line to your agent instructions. Write or
review the roadmap yourself: its order and the *Depends on* column decide what can start when.

## 3. Run tickets

Ask for the next ticket, or name one:

> Run the next ticket.
> Run `add-due-dates`.

The agent works through the ten steps of the [workflow](../README.md#the-workflow): it elaborates the change, implements it
with tests, runs the quality gate, has fresh agents check acceptance, review the diff and validate the findings,
fixes what is worth fixing, updates the docs, runs the gate again, then archives the change and makes one commit.
At the end it reports the result and the next ticket the roadmap allows.

You stay in control of three things:

- **The roadmap**: order, prerequisites, milestones. Candidates found during tickets are added there for you to plan.
- **Deviations**: when the acceptance check finds that the built behaviour differs from a scenario, the agent
  either fixes it or records it in the spec; read those spec updates.
- **The parking lot**: triage it at every milestone and promote items to real changes.

## 4. Follow the progress

Start the dashboard in your project (`node <path-to>/tools/openspec-dashboard/server.mjs`) and keep it open while
the agent works. It updates within a second of every file change. The screenshots show the **Glass** style; see
[Styles](#styles) for the others.

![Dashboard overview](images/dashboard-overview.png)

**As an app.** `launcher.mjs` installs a launcher with the dashboard's logo: on macOS an app in `~/Applications`
(Launchpad, Spotlight, and in the Dock if you drag it there), on Linux an entry in the application menu. A click
starts the dashboard if it is not running yet and opens it in a window of its own, like an app (Chrome, Edge, Brave
or Chromium in app mode: no tabs, no address bar); the options after `--` are the dashboard's:

```sh
node <path-to>/tools/openspec-dashboard/launcher.mjs install -- --agent --scan=~/code
```

`--port=` picks the port (4590 by default), `--name=` the app's name, `--tab` opens the dashboard in a tab of the
default browser instead (also what happens when none of those browsers is installed).

**With its own icon in the Dock.** The page can be installed as a web app: in Chrome (or Edge, Brave), **☰ › Install…**
or **Install** in the address bar (Safari: File › Add to Dock). It then runs in its own window with the logo in
the Dock, where it can stay (right click › Options › Keep in Dock); the launcher opens it from then on. A web app
cannot start the dashboard by itself, so install the launcher with `--service`: the dashboard then runs from login
on (macOS: a LaunchAgent, restarted if it ends; Linux: a systemd user service), and the pinned icon always finds
it. Once the web app is installed, the launcher app is no longer needed: `launcher.mjs install --service --no-app
-- <options>` keeps only the service and removes the launcher app. `launcher.mjs uninstall` removes the service as
well.
 `launcher.mjs stop` ends a dashboard the
launcher started, `launcher.mjs uninstall` removes the launcher.

**On a phone or tablet.** With `--agent`, **☰ › On a phone or tablet › QR code…** (or **⚙ Settings › Phone &
tablet**) lets devices in the same network (your Wi-Fi) open the dashboard. It is off by default; turned on, the
dashboard also listens on this computer's address in the local network, only on private addresses (192.168.x.x,
10.x.x.x, 172.16–31.x.x, never a public one), and it only answers devices in the same subnet. Each device has to be
paired once: scan the QR code with it (or open the link shown below the code), and it stays paired for 90 days. A
paired device is **read only** by default: board, roadmap, backlog, charts, history and the digest, live, with no
chat and no sessions. **Read and write** gives it everything a page on the computer has, e.g. to follow a session
in a terminal and answer it from the sofa. **New key** unpairs every device. The page fits a phone: one row of
buttons in the header, panels on the whole screen. The connection is plain HTTP, so use it in a network you trust;
the link is a key. Only the computer itself can change these settings.

![Settings › Phone & tablet: on, read only, with the QR code to pair a device](images/dashboard-settings-lan.png)

- **Working on** shows the change in progress and the **current task**, the first unchecked one, with its
  `verify:` criterion. Below it: when the last task was checked off and when a project file was last written, so
  you can tell whether the agent is still busy.
- The progress bar has one segment per task group; the group with the current task is outlined.
- The tabs show the proposal, design, spec deltas and the `openspec validate` result of the change (see
  [Validation](#validation) below). With `--agent`, every tab has a question box below its content: the question
  goes to the assistant with that context (e.g. "the design of add-due-dates" and its file), and the answer shows
  right there (**Ask** works once there is a question); **Continue in chat** opens the whole conversation.

![Asking about the tasks right in the tab](images/dashboard-inline-chat.png)

  When something should change, **✎ Propose update…** (next to Ask) opens a dialog for that tab: it shows the change,
  the file and its current content, and asks what should change (suggestions fill it in, e.g. "Split tasks that
  are too big"; if you discussed the tab below it, that can be taken into account). **Propose** asks Claude for an
  updated version of the file.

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

### Board

**⤢ Full screen** shows only the board, still live, with the current change and task in a line at the top:

![Board in full screen, with a draft that is not in the roadmap yet](images/dashboard-board.png)

Click a card to open its details next to the board; `Esc` closes them. A link to a card's details is
`#board:<change>`, e.g. http://127.0.0.1:4590/#board:add-due-dates:

![Board with the details of a change](images/dashboard-board-details.png)

**▶ on a milestone** (shown when you hover its filter above the board; with `--agent`) hands the milestone to Claude
Code. It first opens a dialog at the top of the chat panel. **Session** lists the project's running sessions (idle
ones first) and **＋ New session** (a Terminal window in the project's folder). The session you pick shows below in
read mode, so you can see what it is doing. **Prompt** holds the message, by default `/goal start/continue with
milestone <id> "<title>" until it is finished and merged as soon as all acceptance criteria are done and quality
gates passed (into main, or into staging for the milestone review when the project reviews milestones there)`, plus
three rules: read the project's workflow rules and referenced skills completely and follow them strictly for every task;
ask open questions together before the first change, later only when something really blocks the work; and run only the tests the changes of a task can affect, with the full gate once, before main. You can change it. While another milestone is in progress, ▶ starts this one in a worktree of its own after a
collision check (see [Parallel milestones](#parallel-milestones-worktrees)). **Send** types the prompt into the session's terminal; a working
session takes it after its current turn. Your choice of session and prompt is remembered for ▶ in this project,
with the milestone's id and title filled in for the next one. The message is typed, so the session must run in
macOS Terminal. A new session started this way is listed by its milestone (**▶ M2 Migrate from PP**) instead of its
last prompt.

**○ Focus** hides the archived changes and the milestones that are done, and folds empty columns into narrow strips,
so the open work gets the space (`?focus` in a link):

![Board in focus mode](images/dashboard-board-focus.png)

**Backlog** shows the roadmap as a list per milestone, like the backlog of an issue tracker (with a milestone picked
above the board, only that milestone). Drafts in `openspec/backlog` without a row in the roadmap have no number and
no milestone, so a milestone filter never shows them: **📝 N drafts not in the roadmap** above the board says how many
there are and opens them (the Backlog with All, group "Drafts not in the roadmap"). A row in the roadmap plans one. The change you opened
last stays highlighted, so you find your place in the list again. With `--agent` you can reorder the changes that
have not started: drag one by its handle (⠿) within its milestone, or use Alt+↑/↓. The dashboard rewrites
`openspec/roadmap.md`, keeps the numbers of the positions and updates every *Depends on* reference; it refuses a
move that would put a change before one of its prerequisites.

![Backlog with the opened change highlighted](images/dashboard-backlog.png)

With `--agent` the backlog also takes new work. **＋ New ticket** opens a form for the draft and its roadmap entry:
**Add to roadmap** plans it, ready to start: at the end of the chosen milestone, or, with **Position**, right below
a row (after #3 it becomes 3a), so it comes before the rows that build on what it changes. A ticket from the
brainstorming brings the position Claude suggests. **Save as idea** keeps it as a draft
that still needs refinement, listed under **Ideas** at the end of the backlog and nowhere else.

![New ticket form in the backlog](images/dashboard-backlog-new.png)

**💡 Brainstorm an idea** (or **Refine** on an idea) starts a brainstorming conversation in the chat. Claude asks
questions, checks the roadmap and the specs for overlaps and prerequisites, and keeps the ticket small; when you
agree, it writes the ticket as a card. **Review and save…** opens it in the form, where you plan it or keep it as an
idea (the form is in the backlog: a maximized chat goes back to the side panel, and from a popped out chat the
form opens in the dashboard's window). If the brainstorming does not lead anywhere, nothing is saved.

![Brainstorming an idea in the chat](images/dashboard-brainstorm.png)

**Charts** shows how the work flows: a cumulative flow diagram, a burn-up of the milestone with a forecast, the
age of open changes against the typical time, the cycle time of each change split into its phases, the
dependency graph with the critical path, and when tasks get checked off. The milestone picked above filters them.
They are built from the git history of `openspec/` and from what the dashboard recorded while it ran, so they also
cover the time before you first started it; hover for values, **Data** shows a table. **○ Focus** shows open work
only: no archived changes in the cycle times and the dependency graph. The button in the corner of a chart saves it
as an image.

**Cycle time per change** also shows what the sessions did meanwhile: the line below each bar says when the model
worked, tests or other commands ran, reviews or other agents were at work, and when a session waited for you. Every
moment counts once. Drag across the chart to zoom in; a click on a line opens that change with its shares as a pie
chart, and **Details** has the pie and the numbers of all changes shown. It is read from the session records Claude
Code keeps on this computer, so sessions that ran elsewhere are missing.

![What the sessions did during one change: the line and its shares](images/dashboard-activity.png)

![The cycle times with their details: the pie chart and the numbers per change](images/dashboard-cycle-time.png)

Below them, **Code** is about the code itself:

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

![Charts of the demo project](images/dashboard-charts.png)

### Git history

**⎇** in the header (on a project's page, in a git repository) opens the history of the project's repository; an
orange dot on it says there are uncommitted changes (the tooltip counts the files changed, added or deleted):

- at the top the commits, newest first, with a graph of the branches and badges for the current branch, other
  branches, tags and remote branches; more load as you scroll;
- below the selected commit: who made it and when, its message, its parents, the files it changed and their diff
  (a merge against its first parent).

Click a commit or move with ↑ ↓ (or j k), Page Up, Page Down, Home and End. Click the commit id to copy it, a parent
to jump to it, a file to scroll to its diff. **openspec/ only** shows only the commits that changed the specs.
**⤢ Maximize** puts the commits and the details side by side; `Esc` restores, then closes. A new commit shows up on
its own. It only reads: nothing in the repository changes.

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

### Open the project folder

The folder button in the header (with `--agent`, on a project's page) opens the project's folder in a file manager.
Which one is set in **⚙ Settings › General** under **Open project folders with**: empty for the system's file manager
(Finder, Explorer, `xdg-open`); on macOS the name of an app, which opens the folder with `open -a <app>`; or a command
with `{dir}` for the folder, e.g. `my-file-manager --path {dir}`. The command runs without a shell, and the setting is
kept in the dashboard's settings file, not in the project. The file manager has to accept a folder to open, as a
start argument or (on macOS) as a document to open; one that ignores it only starts.

## Talk to the agent (optional)

Start the dashboard with `--agent` to chat with Claude about the project, start a session on a ticket and talk to
it while it works. It runs your local Claude Code (the `claude` command) with its own login; there is no extra key.

```sh
node tools/openspec-dashboard/server.mjs --agent examples/todo-app
```

**Chat** (in the header and on the full-screen board) is a messenger, independent of any ticket. The
**Assistant** reads the project but never changes it, knows its status and remembers the conversation; **↺ New chat**
next to **Send** starts over, like /clear (typing `/clear` works too): the conversation empties at once, and your
next message starts the new one (**↺ New brainstorm** does the same for 💡 Brainstorm; the earlier conversation
ends then). Every session started from the dashboard becomes a conversation of its own. Sessions running in a
terminal have a panel of their own, behind the terminal button (see below). Enter sends, Shift+Enter starts a new line.
**↑** on the first line of the input box brings back the messages you sent before (here and when you write to a
session; the last 100 per project, kept in the browser), **↓** goes forward again, back to what you had typed.
A link to this computer or the local network in an answer (`http://localhost:5173`, `127.0.0.1`, `*.local`; also
written without brackets or in code) opens in a new tab with **Shift+click**; a plain click leaves it alone, so you
can select the text around it. Links to other websites open with a click as before.

![Chat next to the full-screen board](images/dashboard-chat.png)

**⤢ Maximize** gives the chat the whole window; `Esc` brings the side panel back.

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

**/ in the input box** of a session you write to lists the slash commands and skills it knows, as you type: Claude
Code's most important built-in ones (`/compact`, `/context`, `/model`, `/code-review`, …), your own commands and
skills (`~/.claude`), the project's (`.claude/`, e.g. the `openspec-*` skills), those of enabled plugins and the
skills synced from claude.ai. Commands are blue, skills green; each shows where it comes from and what it does.
↑/↓ pick one, Tab or Enter takes it (Enter on a name typed in full sends it), Esc closes the list. Skills that
are only for agents (`user-invocable: false`) are left out.

**/btw** asks a side question: Claude answers it from the conversation, without tools, also while it works, and
neither the question nor the answer becomes part of the conversation. Claude Code shows the answer only in an
overlay of its terminal and keeps it nowhere, so the dashboard reads it from the terminal and closes the overlay
again; in the thread it is a card of its own (**BTW**, the question, then *Answering…* and the answer). It needs a
session in macOS Terminal. Until the overlay is closed nothing else is typed into that terminal (every key would go
to the overlay). A long answer, which scrolls in the overlay, is taken whole: the dashboard uses the overlay's
"c to copy" and puts back the text that was on your clipboard (when the clipboard holds an image or files, it takes
what shows instead). A /btw typed in the terminal itself shows up in the write session as a card with its answer
while it is open there (also while the session works); **Close it** closes it in the terminal and keeps the answer in the thread. A message or a new
/btw you send while such an overlay is open closes it first; its answer stays in the thread.

**Esc** in the input box while the session works interrupts it, like Esc in its terminal. A bare Esc cannot be typed into Terminal, so the dashboard sends Ctrl+C, which interrupts
the same way. It does nothing while the session waits (there Ctrl+C would ask to press it again to quit) or asks
something; then Esc does what it always does here (it shrinks or closes the panel).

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

**Your own texts.** What every emoji sends (the reactions and requests on an answer, and these quick messages) can be
changed in **⚙ Settings › Emoji texts**, for every browser of this dashboard: one field per emoji, prefilled with the
text in use; **↺ Default** or an empty field brings back the default. Keep the last line "App: …" of ▶️ and 🔃, the
button that opens the app comes from it. Messages sent with an earlier text still show as their quick message.

![Settings › Emoji texts: what each reaction, request and quick message sends, one field per emoji](images/dashboard-settings-texts.png)

![Quick messages under the input box](images/dashboard-quick-messages.png)

![The app a session started: Open the app in its answer and next to Done](images/dashboard-open-app.png)

Claude gets the answer's first sentence (or the part you selected) as the reference, so it knows which answer you
mean even when the conversation has moved on, without the whole answer being sent again. Reactions show as small
badges on the answer, quotes as a quote above your text.

![Reactions, a quote and the quick-reply row in the chat](images/dashboard-chat-reactions.png)

**Agent…** on a ticket adds the ticket's context automatically: **Ask** a read-only question about it ("Ask about
this task" next to the current task prefills one), or **Start session** to let a new session work on it with the
ticket workflow. The session then shows up in the chat, where you follow its steps, send it messages, end or stop
it, and continue it later.

![Asking about a ticket](images/dashboard-ticket-agent.png)

Before the first session:

- Allow what the workflow needs (the quality gate, `openspec`, `git add`/`git commit`) in the project's
  `.claude/settings.json`: nobody can answer permission prompts in a started session, so they are declined.
- Run `claude` in the project folder once and accept the trust dialog; until then Claude Code ignores the
  project's permission rules (the panel warns about it).
- Sessions running in macOS Terminal need nothing else (see below); for one in an IDE or another terminal app, set
  up the hook once.

### Join a session running in a terminal

The terminal button in the header (a terminal window with a prompt, `>_`) opens **Terminal sessions**; its badge
counts the running sessions. The drop-down
lists the Claude Code sessions of the project (in a terminal or an IDE), the latest on top, with the last prompt you typed there,
whether it is working or waiting for input, and when it last did something; ended ones stay in the list for 12
hours. Pick one to join it: you see what it does, live (your prompts, Claude's replies and its steps). The end of
the thread says where it stands: **Working: <its current step> · since <time>** while it works (the time that step started; hover it for
when it started on your message; an answer is on its way), **✓ Done · waiting for your next message** once it has answered (also when a command it started, e.g. the app,
keeps running in the background; below it, the dashboard then lists what still runs: the command, the ports it
listens on and for how long, e.g. `java -jar …quarkus-run.jar` · port 8091 · for 1 h 50 min — it is what Claude Code
shows as "· 1 shell"; you can go on writing, and ⏹️ in the quick messages stops the app), or **Session ended**. Following a session
needs no setup: the dashboard finds the running sessions in Claude Code's own records (`~/.claude/sessions`) and
reads their transcripts.

**＋ New session** next to the drop-down starts one: a new Terminal window opens in the background with Claude Code
in the project's folder, and the panel joins the new session in write mode as soon as it runs, so you can write
your first prompt right here. In a folder Claude Code does not trust yet, the window comes to the front instead: it
asks once whether you trust the folder, and the session shows up after your answer. On Linux the first terminal
found is used (x-terminal-emulator, GNOME Terminal, Konsole, …); **Settings › General › Start new sessions in** takes
another one, as a command with `{cmd}` for the shell command that starts Claude Code there (e.g.
`wezterm start -- sh -lc {cmd}`). The dashboard writes into macOS Terminal; a session in another terminal can be
written to through the hook (below).

The drop-down also lists sessions running in other folders. One in another project the dashboard follows is under
**Other projects**: picking it switches to that project and joins the session there. One in a folder the dashboard
does not follow is under **Session only**: you follow it without a board, roadmap or specs around it (on a project's
page read-only; **✎ Write to it** opens it on the overview, outside any project, so it never mixes with the project's
sessions), and
**Onboard it as a project…** opens the onboarding chat for its folder in the overview (or **Follow it as a
project** when the folder has an `openspec/` already). On the overview, the terminal button lists every running session the same
way.

![A session in a folder the dashboard does not follow, with the offer to onboard it](images/dashboard-terminal-session-only.png)

**Write to it.** A joined session is read-only at first; **✎ Write to it** next to its state starts writing. Your
message is typed into the session's macOS Terminal tab and sent with
Return, exactly as if you typed it there, also while the session waits at its prompt; no setup is needed, and the
transcript marks it as *typed from the dashboard*. Its bubble shows at once, like in a messenger: ◷ while the
dashboard types it in, ✓ once it is in the session's terminal, ✓✓ once the session has picked it up (while it works,
that is with its next step); only your latest message carries these ticks. It glides in at the speed of **Settings ›
Write mode › Your messages › Pop-in** (very slow to instant, normal by default). If it could not be sent, the bubble goes and the text is back in the input box with the
reason. It goes as one line (line breaks become spaces). The dashboard
only types while Claude Code itself is in the foreground of that tab (never into a shell), and not while the session
asks you something there (a permission, a choice), since Return would answer it. macOS asks once whether the
dashboard may control Terminal; when the dashboard runs as a service (`launcher.mjs install --service`), that
question can stay unanswered in the background: the panel then says so, and the switch is in **System Settings ›
Privacy & Security › Automation**, under the dashboard's name.

**Its agents.** When the session starts agents (subagents, also in the background), they gather as a small stack
in the lower left corner of the conversation: folded, a small chip without text (🤖, the spinner with how many
still work, ✓ with how many are done), so it covers hardly anything; a click fans them out as cards (task, state,
current step or steps and time). Once no agent works any more, the chip goes away; the next agent brings it back. A click on an
agent opens its details: its task, the kind of agent, steps and time, its result once it is done and all its steps,
live while it works. In the thread, where it was started, only a slim line remains (🤖 *its task* · done), which
opens the same details. Agents that are done stay in the stack for an hour; ✕ puts one away. **🤖 2 working** in the
bar says how many are still running. The dashboard reads them from Claude Code's own records; nothing needs to be
set up. When an agent's report goes back to the session, Claude Code hands it over like a message; the thread
shows it as a slim line too (↩ 🤖 *its task* · reported back), not as a message of yours, and a click opens the agent
with its result. A message from another session unfolds to its text.

![Two agents working in the background, fanned out in the lower left corner](images/dashboard-agents.png)

![The details of an agent: its kind, steps and time, and its result](images/dashboard-agent-details.png)

**When Claude asks you something.** A question of Claude's (its menu with options in the terminal) shows up in the
thread as a card: the question, its options as buttons (one or several, as the question allows), a field for your own
answer, and **Send answer**. It goes to the terminal as if you answered there: a single choice picks the option in
the menu; your own answer, several choices or several questions at once close the menu with "Chat about this" and
follow as a message (`[Answers to your questions] Which color? → Purple · Size: Large`), since the terminal shows one
question at a time. With the dashboard's hook in the project, a card of several questions shows all of them, each
with its options and a field for your own answer, and **Send answers** answers them in the terminal one after the
other, as if you picked them there (several choices per question still go as a message). Without the hook only the
question the terminal shows can be read, and the further questions have one field; the card then offers **Set up the
hook** (for sessions started afterwards). When Claude marks options as recommended (they get a small
**recommended** badge), **👍 Recommended** takes them in one click: the recommended option (or all recommended ones
when several may be chosen), and with several questions its recommendation for each. Answered questions stay in the
thread with their answer.

**When it asks for permission.** A permission prompt (run a command, edit a file, read a file outside the project, …,
also one that a sub-agent asks for, and confirmations such as "Permanently delete …?" with No and Yes) shows up as a card too: **🔐 It asks for permission**, with what it wants to do (the command, the file, Claude
Code's warning) and the prompt's options (Yes, Yes and don't ask again, No). A click on an option and **Send answer**
picks it in the terminal. Your own words in the field decline it (a No that changes no setting) and go to the session as what it should do
instead. Other prompts that the dashboard cannot read still say "Needs you": answer those in the terminal.

![Claude's question as a card: the options, the recommended one marked, an own answer, 👍 Recommended](images/dashboard-ask.png)

**How full its context is.** Next to the session's state, a small bar shows how much of the context window the
session uses, e.g. **45k / 200k**: amber from 60 %, orange from 80 %, when Claude Code will soon compact the
conversation (summarize it, and continue with the summary). The tooltip has the exact number and how often it was
compacted so far; a compaction shows in the thread as a line (*Conversation compacted automatically: 531k → 21k
tokens*). From 70 %, while the session waits at its prompt, **Compact now** types `/compact` into its terminal, so it
happens when it suits you, not in the middle of a task; **🗑️** at the end of the quick messages (⋯) does the same at any time. While
it compacts (after **Compact now**, 🗑️ or `/compact` sent from the dashboard, and in macOS Terminal also when Claude
Code compacts by itself or `/compact` was typed there), *the press* runs behind the conversation, in the Matrix look: the conversation is a box of its
words under a hydraulic press, and every press squeezes it smaller. Inside the box the conversation's characters fall
as Matrix rain, at the speed set for the rain (**Settings › Write mode**); they get tinier and denser and turn into
green code, until it is a small, glowing cube. The words squeezed out tumble into a bin, /dev/null, which counts
them; at the end it puts on agent shades, grows legs, runs under the press and is flattened too. For a shorter
ending, **Settings › Write mode › While it compacts › Runs away** lets the bin run off to the right instead. The conversation fades back meanwhile (nothing new comes until the compaction is done). Once the
compaction is done, the cube shrinks into the gauge and the context before and after shows briefly (e.g.
184k → 22k). With reduced motion it is a still picture. The window size is not in Claude Code's records: a session
that has been larger than 400k tokens (or the model says so, `[1m]`) counts with 1M, one larger than 200k with at
least 400k; otherwise the gauge uses **Settings › Write mode › Context window**: **Auto** by default (400k for Opus
and Fable, 200k for the other models), or 200k, 400k or 1M. The background list shows the gauge too.

<a id="the-press"></a>

![While the session compacts: the conversation is pressed into a smaller and smaller box, the words squeezed out fall into /dev/null, and at the end the bin puts on shades, runs under the press and is flattened too](images/dashboard-compact-press.webp)

While you write, the details above the conversation fold into one line (**✎ Writing to …**, its state, **Details ▾**,
**Read only**), so the conversation gets the panel. That way a session you started in the terminal continues in the
dashboard. If its folder is not a project of the dashboard yet, **Onboard as project** next to **Read only** sets up
OpenSpec there right away (after one confirmation; in the background, nothing committed; the session keeps
running) and shows the progress on the overview, and **Follow now** follows a folder that has an `openspec/`
already and continues the session there. **Details ▾** shows the session picker and the notes again,
**Fewer details ▴** folds them. Claude's answers have the same quick replies as the chat (👍 ✅ 🌿 🙏 🎉 💡, 🔁 📝 📊 🔄
and ↩ to quote, also a selected part); they are typed into the session like any message, and the thread shows them
as reactions and quotes.

**Activity.** While you write to a session, **Activity** in the panel's header (the pulse icon) puts the board's
activity feed on the left half of the header, in place of the title and the line "Writing to … · Working", which
hardly change: the two or three newest entries (a task done, a ticket moved or added), the newest on top, where a new
one slides in. While the session runs something in the background (its agents, or a command it left running such as
the app), the first line says so, from the time the earliest of them started, so you see how long it runs, e.g.
"20:41 Background: 🤖 Review ticket 4 · ⚙ node :3000", with dots that move, and two entries follow; hover it for
the full list with each start time. The right half stays as it is, and the header does not grow. A click on the entries opens the last
ten; a ticket name there shows the ticket on the board. Another click on **Activity** brings the title back; the page
remembers the choice.

![Activity in the write-session header: the newest entry in place of the title, opened with a click](images/dashboard-write-activity.png)

**Side by side.** **Side by side** in the panel's header shows two sessions next to each other (one above the
other on a narrow screen), e.g. the session that implements a ticket and the one that reviews it. Each half is a
panel of its own, with its own session picker, write mode, input box and look; the left one starts with the session
you have joined, the right one with the most recent other one. It needs a second running session (start one with
**＋ New session**); until then the button is greyed out. **⇄ Swap** swaps the halves, **Close ✕** (or `Esc`)
goes back to the single panel.

![Two sessions side by side, each with its own input box](images/dashboard-side-by-side.png)

**Pop out.** While you write to a session, **Pop out** next to **Side by side** detaches it into a small window that
stays on top of your other apps (picture in picture, in Chrome and the installed app; in other browsers a normal
window), with the whole write mode: the thread, the input box, the quick messages and the press while it compacts.
The panel lets go of the session meanwhile. **⤺ Back to the panel** at the top of the small window (or closing it)
brings the session back into the panel, in write mode. **▁ Minimize** closes it and leaves a round terminal icon in
the dashboard's bottom right corner (it stays after a reload): a click pops the same session out again, so your main
write session is always one click away; its ✕ removes the icon. Each project has one such icon and the corner
shows only the current project's: for another project's, switch to it in the project list and click it there.
While a session works on a gate fix (**🛠 Fix…**), it gets an orange icon above the green one, by itself, on the
project's page and on the worktree's: green opens your main session, orange the fix. A session that sets up a build Mac (**Set up …**) or looks for large leftovers has it too. It goes away once the full gate is green with the fix, its session ends, or the next fix takes over; while its session is idle, ✕ removes it until it works again. **Minimize** next to **Pop out** goes there straight
away, without the window first: for a session you'll want later, not right now. In the side panel the three sit
together as small icons (hover for the name); maximized they have their labels, and there is no **⤡ Restore** next
to them while you write (`Esc` or **Close ✕** brings back the side panel).

The other panels on the right pop out the same way, with the pop out icon next to **⤢ Maximize**: a project's chat
(Assistant, Brainstorm, a session's chat), a ticket's panel, the chat about a folder to onboard and the new-project
brainstorm. What you typed and did not send goes along, and comes back with **⤺ Back to the panel**; if you switched
to another chat in the small window, that one comes back. Minimized, their icon in the corner is a speech bubble.

**Send it to the background.** For a longer task, **⤓ Background** (next to **Read only**) closes the panel and
keeps the session in a list; the panel lets go of it, so the terminal button opens with the picker, for another
session; a button with the number of sessions appears in the header, on every page of the
dashboard. Its dot is amber while one still works, green when all are done, red when one needs you or has an issue;
**n ✓** counts the ones that finished since you last looked. A click opens the list, with a status per session:

- pulsing amber: still working;
- **✓** green: done, waiting for your next message (with the start of its last reply);
- **?** orange: it needs you, it asks something in its terminal (a permission, a choice);
- **!** red: an issue, the session has ended or its last reply is an error.

A click on an entry opens the session in write mode (on its project's page), ✕ removes it from the list (the
session keeps running), **Clear finished** removes the done ones. The panel's own conversations go there too:
**⤓ Background** in the bar of the Assistant, a 💡 brainstorm or a session on a ticket closes the panel while Claude
works on the answer; the entry (💬 and your last message) turns ✓ once the answer is in, and a click opens that
conversation again. The list is kept in the browser. The joined
session's thread also says **Needs you** while it waits for an answer.

![The sessions in the background: one needs an answer, one is done, one has ended](images/dashboard-background.png)

**The look while writing.** **▣ Terminal** shows the conversation in terminal colors (dark, monospaced; your own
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

**⚙** below the input box opens the settings on the **Write mode** tab while you write to a session: turn the
falling code off, start it after another number of seconds (5 to 600; 30 by default), set its **speed** (five steps
from very slow to very fast; it changes at once, also while it runs), choose how the press ends **while it compacts**
(flattened, or the bin runs away), how fast your messages **pop in**, and the color of **your messages**: highlighted (the default: bright blue in terminal colors, the style's color otherwise), the color
of the current style (in terminal colors too), or a color of your own (the text turns dark or light to stay
readable), and the **context window** the gauge assumes when the session does not show it. All of the look
settings are remembered in the browser.

![The Write mode settings: falling code, its delay and speed, how the press ends, the context window, and how your messages pop in](images/dashboard-settings-write.png)

**Sessions elsewhere: the hook.** For a session the dashboard cannot type into (in an IDE, another terminal app or
not on macOS), the panel offers **Set up the hook**: a few lines in the project's `.claude/settings.local.json`,
kept out of git through `.git/info/exclude` (or run `node tools/openspec-dashboard/agent-hook.mjs install
<project>`); it also works for a session-only folder. Sessions started after that can be written to; one that runs
already is marked **◌ … read-only** until you restart it (`/exit`, then `claude --resume <id>` continues it). With
the hook, your message reaches the session at its next step; a session that waits for input takes it with the next
prompt typed there (the message says so while it is queued). **👂 Keep it listening** changes that from the
session's next answer on: when it is done, it waits for your message instead of stopping (the terminal shows the
hook running; `Esc` there takes it back), and each of your messages continues it; **👂 Listening · stop** lets it
finish. **Any session** sends to whichever session takes the next step.

![Joined a session: its prompt, steps and answer, and a question typed from the dashboard](images/dashboard-terminal-session.png)

### Voice input, rephrasing and the local models

**Voice input**: if Podman has a speech-to-text image (whisper.cpp's `whisper-cli` with a model), the text boxes get
a microphone. Click it, speak, click **Stop**: the recording is transcribed locally in that container, and the text
lands in the box for you to check before you send it. Pick the language you speak next to it; that is much faster
than **Auto**.

**Rephrase**: with a local language model (an OpenAI-compatible server given with `--rephrase-url`, or a Podman image
with an LLM adapter), **✨** (Rephrase, next to the microphone) turns a rough draft into a clear prompt: to the point, nothing important
dropped, in the language you wrote. It shows a suggestion; **Accept** replaces your text, **Reject** keeps it. On a
CPU the first request waits until the model has loaded.

**⚙ Settings** (in the header's ☰ menu, and next to Rephrase) shows the models in use, with the matching option and its image
and model filled in. With **Choose automatically** the dashboard picks them; untick it to keep that setup fixed or to
choose: for Rephrase a container with its image and model, a local server such as Ollama or LM Studio (URL and model name),
Apple's on-device model on macOS 26 with Apple Intelligence, or off; for speech-to-text the whisper image, or off.
**Test** tries the setting with a sample sentence, **Load now** starts a container model before you need it.

![Settings: the local models in use](images/dashboard-settings-models.png)

The **Write mode** tab holds the settings for writing to a session, **General** the file manager for the folder
button (see above). The **Podman** tab of the same dialog (on the overview also behind the box button in the header)
shows how the Podman VM is doing (memory, CPU load, disk) and its containers:
the 15 used last at the top (running ones first), then all others by name, each with a **Start** or **Stop**
button. When the VM is stuck or full, **Restart the VM** stops and starts it; the containers you checked (↻) come
back, the others stay stopped. The dashboard's own model container cannot be checked: it is removed when it stops
and started again on the next request.

![Settings: the Podman VM and its containers](images/dashboard-settings-podman.png)

Every question, chat message and session is a normal Claude Code run and counts towards your plan. Details:
[dashboard README](../tools/openspec-dashboard/README.md#agent-panel-optional).

## Milestones in a team (optional)

Two optional ways of working with milestones, both with `--agent`. They build on what the chapters above show: the
milestones on the board, ▶ to hand a milestone to a session, and the sessions in the chat panel. Before a finished
milestone reaches main, a developer reviews it. And a second milestone can run next to the first in a worktree of its
own.

### Milestone review on staging

With the branch strategy **a branch per milestone, reviewed on staging** (⚙ Expert mode when you [start a new
project](#start-a-new-project), or the optional line in `openspec/config.yaml`), a finished milestone does not go to main directly. Its session
merges the milestone's branch into `staging`. A developer of the team reviews it in the dashboard, and the
dashboard merges it into main once they approve it.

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

**Only `.md` files in `openspec/`** (plans, decisions, specs) need no review: the dashboard approves and merges them by
itself a few seconds after they are on staging. It waits for you when you have commented on them or requested changes.

The dashboard refuses to merge, and changes nothing, when:
- main is checked out with uncommitted changes;
- staging got new commits since you opened the review (**Reload** shows them);
- the merge would conflict. The board and the review show that beforehand, with the files: **⤵ Resolve conflict…** opens
  the ▶ dialog for the session that works in the branch's folder (for a gate fix the one that made it) or a new one.
  Afterwards review the branch again and approve it.

The next milestone starts only when you start it, for example with ▶.

### Decisions to review

A session asks its questions before a milestone starts and then decides smaller points itself. Each question also has the
answer **For now as recommended, review later**: the session goes on with its recommendation, and you come back to it when
you have thought about it. Each of these answers, and each decision the session makes itself, is
recorded in `openspec/decisions/<milestone>.md`, and a planned milestone collects their review, e.g. **M5b "Follow-up of
M5"**. The review opens once M5 is handed over, because its
session may still change a decision until then. You decide when to work on it: **▶** on it (or **Review…** in the backlog and above the board) goes through them, with what was decided, why, and the alternatives:

- **Accept:** done.
- **Reject…:** write what you would do instead; it may be rough. **Reject and brainstorm** opens a brainstorming that knows
  the decision and works your idea out with you. It ends in one or more tickets; each one you save (**Review and save…**)
  becomes the follow-up of the decision, as a ticket of M5b. Until one is saved, the decision stays on the list.

Once everything is reviewed, **▶** on M5b starts its tickets like those of any milestone. When no ticket came out of the
review, M5b is complete.

Accepting the last one is the approval: the dashboard commits the review on `staging` and merges it into `local-ci`, or
into main without local CI. When `staging` has other work that you haven't reviewed, it waits for your approval together
with that. When tickets came out of the review, or another branch is checked out, the dashboard only writes this into the
project's files, as it does for new tickets, and the next commit of a session takes it along.

A review belongs to the folder you made it in. What you reviewed on a worktree's page is not asked again on the project's
page, which says where the answers are until they are merged. **Finish the review…** on either page hands that to a
session of the worktree: it commits your answers with their follow-up tickets and merges them for your approval.

### Local CI: the full gate after the approval

A full quality gate can take long. With **local CI** (a `localCi:` block in `openspec/config.yaml`, see the skill's
config snippet), the sessions hand milestones over after the targeted checks of their tickets, and the full gate
runs later, while the next milestone goes on:

- **Approve** merges staging into the branch `local-ci`, not into main. The dashboard runs the full gate on exactly
  that revision, in a worktree of its own (`<project>.worktrees/local-ci`), one run after the other.
- **Green:** that revision goes into main. A milestone approved meanwhile gets its own run afterwards.
- **Only `.md` files or OpenSpec's yaml files changed** (e.g. a review of decisions you accepted, a workflow rule): it
  goes into main without a full gate. Another `gate` or `precheck` command still gets its run.
- **Red:** the board shows **✕ Full gate red for M2** with the failing tests, **Log**, **Run again** and **Dismiss**
  (not while a session works on its fix, the fix waits for your review, or it or a new run is in the gate).
  Milestones approved after it wait (**⏸ M3 waits for the fix**). **🛠 Fix…** creates the fix milestone
  (`M2.1 "Gate fix of M2"`) in a worktree from `local-ci` and opens its ▶ dialog with the failure report; a session
  there fixes it like a rework, and you review and approve it as usual. When the fix is red itself, the next one goes
  on in the same worktree, and the dialog offers its session first. Its run then checks everything together, and
  M2, M3 and the fix go into main.
- **Fixed in…** next to it: the fix is already being made in another milestone (a worktree or the main folder). Pick
  it, and the board waits for that one instead of creating a fix milestone; **Change…** takes it back. It lists the
  milestones whose branch contains the red revision.
- **The same failure** in another run gets no second fix: that run is linked to the first, or stopped early.
- **☁ Remote** runs the gates on a build Mac of the offload (☰ › offload). When none answers, the run goes here and
  ⚠ says why; nothing waits for the build Mac. When one lacks tools of the gate, **Set up …** starts a session that finds
  out what is missing and sends it as one request, which you accept on that Mac.
- **Run again** repeats a red or a stopped run; what waited for it goes on waiting until the new run is green.
- **Last runs** lists the recent runs with their logs.
- **Cleanup:** builds leave a lot behind. A project can name a script for that (`cleanup:` in `openspec/config.yaml`, also
  without local CI). The dashboard runs it after a gate, after an approval and before it removes a finished worktree.
- **Disk warning:** when a project takes over 10 GB more once a milestone is in main than when it started, also after the
  cleanup, its card on the overview says so. **Find the leftovers…** starts a session that looks for the cause.

The gate must stand two runs at once (here and on a build Mac, or a run next to a session's own checks): no fixed
container or image names, ports or paths outside the checkout. Every run gets its own `TMPDIR` and
`OPENSPEC_CI_SLOT` (`local` or `remote`) to build such names from.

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
- Afterwards the dashboard removes the folder and its merged branches by itself, once no session is open in it, no program
  runs from it and nothing is uncommitted. Files git ignores (build output) go with it.

▶ on the milestone the main folder works on continues there as before. When the main folder is free, a new milestone
starts there, after the same check against the worktrees.

## Several projects

Pass several projects, or `--scan` a folder, and the dashboard starts with an overview of all of them:

```sh
node tools/openspec-dashboard/server.mjs --scan=examples            # add --agent for onboarding (below)
```

![Overview of three projects, and projects to onboard below them](images/dashboard-projects.png)

Each card shows the change being worked on and its current task, the task progress, the mix of statuses (the
coloured bar), the current milestone, validation problems and when something last happened; the most recently
active project comes first and the cards update live. A red line at the bottom of a card means the project needs you: a
session is blocked (with `--agent`) or a review is pending. Click a card, or pick the project in the header, to open its
dashboard; **All projects** in the picker returns to the overview. The icon at
the top left does the same faster: a click goes to the next project, a double-click to all projects. Projects with the same folder name are told apart
by the end of their path, e.g. `examples/todo-app` and `acme/todo-app`, on the cards, in the picker and in the title,
and so are the folders in the list of projects to onboard below.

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

### Usage of your Claude plan

With `--agent`, the gauge button in the overview's header (on a project's page: **☰ › Usage…**) shows what `/usage`
shows in Claude Code, as a page to read at a glance: each limit of your plan (the session, the week, per model) as
a bar with how much is used and when it resets, and what contributes to the usage over the last 24 hours and 7 days,
each hint with its share (e.g. *Start fresh when you switch tasks · run /clear*) and the top skills, subagents and MCP
servers. Below, **Activity** shows what `/stats` shows in the CLI: the tokens per day by model (stacked, over 7 or 30
days or all of them; all tokens, the cache reads included), the messages per day, and the totals: sessions since the
first one, messages, the longest session and the tokens per model. Hover a day for its values. It comes from Claude
Code's own statistics (`~/.claude/stats-cache.json`), which Claude Code updates only when `/stats` is opened; the
days after that (usually today) the dashboard counts from the transcripts. **↻ Refresh** asks again; otherwise it is
kept for a minute. The dashboard runs `claude -p /usage` for it, a
local command of Claude Code that does not use the model.

![The usage of the Claude plan: limits with their reset time, and what contributes (example numbers)](images/dashboard-usage.png)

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

### Builds on other Macs

On macOS with `--agent`, builds and tests can run on another Mac in your LAN: a "build Mac". Sessions on this Mac keep
the sources, write the code and commit; when one runs `./mvnw verify`, `./gradlew test` or `podman build`, the build
runs on the build Mac while it answers, and on this Mac when it does not. Nothing changes per project, and the
session sees the same output and exit code either way.

![Think here, build elsewhere: your Mac plans and writes the code, build Macs in the LAN run the builds and tests, and your Mac takes over when none is around](../diagrams/build-macs-overview.png)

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

#### An optional build Mac, set up from here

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

The icon with the arrow in the header shows where builds run: green = a build Mac is ready, blue = it is building,
**amber = the local failover**: a build runs here because no build Mac answered (or did in the last 30 minutes),
grey = no build Mac reachable. A click shows the build Macs with what they use right now (CPU, memory, disk, Podman; updated every 10 seconds while it is open), the builds running now and the last ones with where they
ran and why, and the other Macs in the LAN. Builds that need this Mac (dev mode, anything with `git`, a log file in
`/tmp`) always run here. More build Macs (an M2 next to an M4) are added the same way; a build goes to the first free
one.

![The build Macs: one building (with what it uses right now), one waiting for a yes, the build running now, the last builds with a local failover, and the Macs in the LAN (made-up machines)](images/dashboard-build-macs.png)

![Build Macs: builds elsewhere in the LAN, here when none answers](../diagrams/build-macs-concept.png)

How one build travels, and how a build Mac is set up:
[data flow](../diagrams/build-macs-dataflow.png) · [setup](../diagrams/build-macs-setup.png).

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

### Move a project to another folder

**Move…** on a card asks for the new folder, shows what will happen, and moves the project there, together with its
worktrees. The dashboard goes on with it as before. Close sessions and programs that use the folder first. Earlier Claude
Code sessions and Claude's memory of the project stay with the old path.

To keep large projects cheap, the dashboard looks at a project's files every 10 seconds only while someone has it
open, and every 2 minutes otherwise (the "files written" figure on a card can be up to 2 minutes old); a project
that takes long to look at is looked at less often.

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
- **Checked for every task**: e.g. a test proves it, only the tests its changes can affect run (the full gate runs once, before main), no TODOs;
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
every review covers, the documentation, the diagram format and types) and its CLAUDE.md. Your choices are remembered for the
next project. Create also sets up version control as chosen (no `git init` without it) and adds the license: a
`LICENSE` file with its text and the SPDX identifier in the README. With a platform, the hosting goes into
CLAUDE.md, and the panel of the new project offers **Create it on GitHub**: an empty repository of the chosen
visibility, made with the GitHub CLI (`gh`, signed in) and added as `origin`; nothing is pushed, and a public one
asks first. For GitLab and other platforms the panel says what to run.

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

## Styles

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

**☰** at the end of the header holds the style picker, **◐ Switch** for light and dark, and the settings; both
choices are remembered per browser. In a link, `?style=<name>` (lower case, e.g. `notebook`) and `?theme=light|dark` set them, e.g.
http://127.0.0.1:4590/?style=paper&theme=dark.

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

## Tips

- If OpenSpec runs in a container or behind a wrapper, start the dashboard with `--cli=<wrapper>`.
- The dashboard never writes to your project, except with `--agent` when you reorder the backlog or save a
  ticket or an idea. Its history
  lives in `~/.local/state/openspec-dashboard/`.
- Ticket by ticket, `openspec/specs/` becomes the description of what the system does today; point new team
  members and new agents there first.
- More options: [dashboard README](../tools/openspec-dashboard/README.md). The skill itself:
  [SKILL.md](../skills/openspec-ticket-workflow/SKILL.md).
