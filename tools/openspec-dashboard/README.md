# OpenSpec dashboard

A live, local dashboard for following the progress of OpenSpec changes while an agent (or a team) works through
them, e.g. with the [ticket workflow](../../README.md). No dependencies, no build step, no install: one Node
script and one HTML page. Needs Node 20 or newer.

```sh
cd <your project>                                   # the folder that contains openspec/
node <path-to>/tools/openspec-dashboard/server.mjs  # opens http://127.0.0.1:4590/
```

**As an app:** `node launcher.mjs install [--name=…] [--port=4590] [--tab] [--service] [--no-app] -- <server options>` creates a
launcher with the logo (`logo.svg`, and `logo-1024.png` for the macOS icon): on macOS `~/Applications/<name>.app`
(an `Info.plist`, an `.icns` made with `sips` and `iconutil`, and the small program `app-main.c`, compiled and signed locally), on Linux a `.desktop` entry in
`~/.local/share/applications`. The start script checks `http://localhost:<port>/api/projects`; if nothing answers,
it starts `server.mjs` with the options in the folder `install` ran in (with that Node.js, by its stable path, and
that PATH, since an app from the Dock has no shell), logs to `~/Library/Logs/<name>.log` (macOS) or the state
folder, waits until it answers and opens the page in a window of its own (Chrome, Edge, Brave or Chromium with
`--app=`, found at install time), or with `--tab` (or without such a browser) in a tab of the default browser;
once the page is installed as a web app (`/manifest.webmanifest`, `icon-192.png`, `icon-512.png`; Chrome puts it
into `~/Applications/Chrome Apps.localized/`), it opens that app, which has its own icon in the Dock.
`--service --no-app` installs only the service and removes the launcher app (with the web app installed, it is not
needed). `--service` runs the dashboard from login on: a LaunchAgent (`~/Library/LaunchAgents/local.openspec-dashboard.<name>-<port>.plist`,
`RunAtLoad`, `KeepAlive`; it runs the app, which runs Node.js as its child, so System Settings, the login items and
Activity Monitor show the dashboard's name instead of "node". With `--no-app` that app is `<state>/bin/<name>.app`. Permissions belong to one build
of the app: it is only built again when it changed itself, not for other options or a new Node.js. Without the
Command Line Tools there is no such app, and macOS says "node") or a systemd user unit (`~/.config/systemd/user/<name>-<port>.service`). `launcher.mjs stop` ends a dashboard it started (its pid is in the state folder), `uninstall`
removes the launcher. The logo is also the page's icon and sits in the header (`GET /logo.svg`).

## Several projects

One dashboard can follow several projects. Name them, or let it find every folder with an `openspec/` folder up to
three levels below a directory:

```sh
node server.mjs ~/code/shop ~/code/blog            # or --project=<dir>, repeatable
node server.mjs --scan=~/code                       # every project below ~/code
```

With more than one project, the start page is an overview: one card per project with its terminal sessions (blocked, finished, working; with `--agent`), a full gate that runs, a pending review, the change being worked on,
its current task and progress, the status mix, the current milestone, validation problems and the last activity,
most recently active first and updated live. A line at the bottom of a card marks a project that needs you (a blocked
session, a pending review); opening the card clears it until you are back on the overview. A card (or the project picker in the header) opens that project's
dashboard; `?project=<id>` in the address links to it directly. Each project keeps its own history, and OpenSpec
CLI calls for all projects run one at a time. Projects with the same folder name (followed, archived or unfollowed)
are labelled with the shortest end of their path that tells them apart (`examples/todo-app`, `acme/todo-app`) on the
cards, in the picker, the title and the history panel; candidates to onboard likewise (also against followed
projects), in the list, the chat and the progress dialog.

**Keep the Mac awake** (macOS, with `--agent`; the cup on the overview, ☰ elsewhere): `POST /api/awake` (token) starts
`/usr/bin/caffeinate -i [-d] [-s] [-t <seconds>] -w <dashboard pid>` as a child process (it ends with the dashboard,
also when the dashboard is killed) or stops it; the setting is kept in `awake.json` in the state folder and restored
after a restart for the rest of its time. `GET /api/awake` lists who holds a sleep assertion (`pmset -g assertions`),
a `caffeinate` with its parent (the dashboard, a Claude Code session, a terminal); `stop-other` stops a `caffeinate`
of someone else (only that command).

**Build Macs** (macOS, with `--agent`; the icon with the arrow in the header once a build Mac is added, ☰ › Builds on
other Macs before): builds and tests of every project run on another Mac in the LAN while one answers, on this Mac
otherwise. `offload.mjs` does the work, the dashboard shows it (`GET /api/offload`, token; `?fresh` asks the build
Macs now, `?discover` looks for Macs with Bonjour; `POST` with `action` `on`, `off`, `probe`, `add`, `remove`,
`bundle`, `setup-script`). State in `offload/` of the state folder: `config.json` (build Macs, `busyWaitSec`, extra `patterns`,
`backExclude`), the key pair `id_ed25519` (made on first use), `known_hosts` (only the keys you trusted),
`health.json`, `jobs.jsonl` (one line per offloaded build), `running/`.
Diagrams: [the overview](../../diagrams/build-macs-overview.svg) (high level, for articles and slides), [the concept](../../diagrams/build-macs-concept.svg) (who does what, where the failover happens),
[the data flow of one build](../../diagrams/build-macs-dataflow.svg) and [the setup of a build Mac](../../diagrams/build-macs-setup.svg)
(sources in `diagrams/*.mmd`, rendered by `render-diagrams.sh`).
- **Transparent**: `on` adds a PreToolUse hook for `Bash` to `~/.claude/settings.json` (every project, sessions started
  from then on). It rewrites only build commands: `./mvnw`/`mvn`/`mvnd` with `test`, `verify`, `integration-test` or
  `package`; `./gradlew`/`gradle` with `test`, `check`, `build` or `integrationTest`; `podman`/`docker build` (the image
  is loaded here afterwards); your own `patterns` (regular expressions). It leaves alone dev mode, `install`, `deploy`,
  a command with `git`, `gh`, `kill`, `open`, `localhost`, … or an absolute path outside the project (e.g.
  `> /tmp/build.log`), and projects whose build reads `.git` (git-commit-id, buildnumber, jgit). A leading
  `cd <dir> &&` stays in the shell. The rewritten command is `node offload.mjs run -- '<command>'`; Claude Code's
  permission rules still apply to it.
- **A run**: the first free build Mac that answers (SSH, `ConnectTimeout` 5 s; one that just failed is skipped for
  20 s) gets the project's files: `git ls-files -co --exclude-standard` (tracked and new files, not ignored ones like
  `node_modules/` or `target/`), only those changed since the last upload there (size and time), plus the full list,
  so files deleted here are deleted there too. The command runs in the same subfolder with the same JDK major
  version and `MAVEN_OPTS`, `MAVEN_ARGS`, `GRADLE_OPTS`, `JAVA_OPTS`, `JAVA_TOOL_OPTIONS`, `CI`, `TZ`, `LANG`,
  `LC_ALL`; its output streams live, its exit code is returned. Afterwards every file the build wrote comes back
  (not `node_modules`, `.git`, `.gradle`, `.pnpm-store`, `.cache`, nor your `backExclude`); a file changed here
  meanwhile is kept. One offloaded build per project folder at a time.
- **Builds at a time**: `SLOTS` in the build Mac's `~/.openspec-offload/config`, from its memory at the setup. Full gates of
  the local CI run side by side, too. One more beside a running build needs 3 GB of free memory there (`buildMemGB` in
  `config.json` here; what its Podman VM may still take is not free) and no memory warning of macOS.
- **Failover**: no build Mac reachable, all busy for longer than `busyWaitSec` (180 s, it waits for a free slot; not at all
  while only full gates hold them),
  the upload failing or the connection lost during the build (SSH exit 255): the command runs here as it was, after one
  line `⇢ offload: <why> — running it here`. Stopped here (Esc, a timeout): the build Mac stops the build too (its SSH
  channel closes), nothing runs again here.
- **The icon**: green = ready, blue = building on a build Mac, amber = a build runs here as the failover (or did in
  the last 30 minutes), grey = no build Mac reachable or off. Its popover lists the build Macs with what they use now
  (asked every 10 s while it is open: CPU %, load, memory used of total with swap and memory pressure, disk, the Podman
  VM with its containers and memory in use, builds running and slots, JDKs, macOS, uptime, power or battery, ping), what runs now, the last builds with where they ran and why they did
  not run on a build Mac, and the Macs in the LAN (Bonjour: `_openspec-offload._tcp` of build Macs,
  `_ssh._tcp` of Macs with Remote Login, `_companion-link._tcp` of the other Macs).
- **A new build Mac** (Apple silicon, macOS 13 or newer): **Create the setup bundle** writes
  `~/Downloads/openspec-build-mac/` and its zip: `offload-setup.command` (`offload-remote.sh` with this Mac's public
  key, LAN, JDKs (Homebrew formulae) and container images filled in) and a `README.md` with the steps. On the other
  Mac, `bash offload-setup.command` (in the account the builds should run in, an administrator) checks the system, installs what is missing (Homebrew after a yes, the JDKs, Podman and its VM
  with half the memory up to 12 GB, the images) and checks again. It asks only for the administrator password and a
  yes before it restricts SSH. Then add the Mac in the popover (or `node offload.mjs add <host>`): it shows the host
  key's fingerprint, which has to match the one the script printed at its end.
- **Security on the build Mac**: the key is in `authorized_keys` with `command=` (only `offload-remote.sh serve`:
  `ping`, `has`, `tree`, `put`, `run`, `get`, `image`, `clean`, each argument checked), `from=<LAN>` and `restrict` (no shell, no
  pty, no forwarding); `sshd_config.d/010-openspec-offload.conf`: public keys only, `AllowUsers <account>@<LAN>`, no
  forwarding, no tunnels; Remote Login only for that account; the packet filter (anchor `com.apple/250.openspec-offload`,
  re-applied every 5 minutes by a LaunchDaemon) lets SSH in only from the LAN and no new TCP connection from outside
  it; application firewall and stealth mode on. A build can still run any code there (that is what a build does), so
  only this Mac's key is allowed. `bash offload-remote.sh uninstall` on the build Mac removes the key, the SSH and packet
  filter rules and the Bonjour entry.
- **An optional build Mac** (`openspec-node.pl`; `node-app`, `pair`, `pair-confirm`, `pair-cancel`, `node-setup`, `node-topic` as
  `action`): an app that is started by hand there, Perl and macOS's own `sshd` only, port 80 without administrator rights.
  - **Pairing**: this Mac sends its public key, the app its host key; both show a code of 100 bits of the two keys, and both
    users confirm it. One request at a time, only from private addresses.
  - **Tunnel**: `SSH-…` on the port goes to an `sshd -i` of the app's own (host key, rules and paired keys in
    `~/.openspec-offload/node`; keys only, no pty, no forwarding), so builds use it like any build Mac.
  - **Topics**: `topic-open` waits for the yes at the app's terminal; then `topic-put` (a file) and `topic-run` (a script) work as
    that user until `topic-close`, `e` there, or two hours (`y10` instead of `y`: ten). The yes covers whatever the topic runs, not only what its text
    says; everything is shown and logged. `sudo` asks at the app (`SUDO_ASKPASS`).
    Several can be open at a time, each with its own yes and log; with more than one request the app goes to a full screen.
    More than 24 hours are asked for again.
  - **Without a topic** only the offload commands work. A build can still run any code there, as on every build Mac.
- **CLI**: `node offload.mjs on | off | status | doctor | discover | key | bundle [dir] | setup-script [file] | add <host> [--user u]
  [--name n] [--yes] | node-app [dir] | pair <host> [--port 80] | setup <name> | has <name> '<tools>' | topic <name> '<title>' [--file f] -- '<commands>' |
  topic-open, topic-put, topic-run, topic-close | remove <name> | run -- '<command>'`.

**Load of the computer** (header, next to the project list): CPU, memory and network over the last 2 minutes
(`GET /api/system`, `system.mjs`; macOS and Linux), sampled every 2 seconds while a page shows it; the pulse icon hides and shows it (kept in the browser).

**Usage** (with `--agent`; a gauge button on the overview, ☰ › Usage… elsewhere): `GET /api/usage` (token) runs
`claude -p /usage` in the home folder and parses its text: the limits (`Current <name>: <n>% used · resets <when>`),
the periods (`Last 24h · <n> requests · <n> sessions`) with their hints (`<n>%  <what> · <how>`) and `Top …:` lists,
the plan line and warnings; kept for a minute (`?fresh` asks again). `stats` adds the activity of `/stats`:
`~/.claude/stats-cache.json` (`dailyModelTokens`, `dailyActivity`, `modelUsage`, totals, the longest session) up to
its `lastComputedDate`; the days after it are counted from the transcripts changed since (also the subagents'), each
read from its end back to that day; an answer written in several lines counts once (message id and request id),
tokens are input, output, cache read and cache creation, as in the CLI.

**Daily digest** (overview, below the cards): `GET /api/digest?days=1|7` computes per followed project, from the
charts' timeline (`git log` of `openspec/` merged with the recorded history), the window since the start of the
previous working day (Monday: Friday) or the last 7 days: tasks checked (per change), changes that reached
in-progress, complete or archived, new ones, `git rev-list --count --since` commits; stuck ones (in progress with no
check, status change or file write for 2 days; complete but not archived for a day; failing validation) and the next
change and task. `POST /api/digest?days=` (with `--agent`, token) runs `claude -p --tools ''` with that JSON as the
only input for a briefing of at most six sentences, kept in `digest.json` in the state folder until the window
changes. The page asks for the digest at most once a minute and remembers the period (`osd-digest-days`). With `--agent` it
carries `claude` (version, changelog and sign-in read at most once a day and kept in `claude-health.json` in the
state folder, `?recheck` with the token reads them again; the sessions' versions on every request): the installed version (`claude --version`), the newest one in
`~/.claude/cache/changelog.md` (refreshed by Claude Code) and the notes of the newer ones, running sessions whose
record names an older version, and `loggedIn`/`loginExpiresAt` from `claude auth status` (nothing else of its output
is kept or sent). The page shows a highlighted box when an update is available, the sign-in ends within three days
or has ended, or sessions run an older version.

**What a followed project costs.** A watcher on `openspec/` plus a re-read every 5 s; the workspace scan (the
modification time of every file, up to 40,000, without `node_modules`, `.git` and the like, for "files written
lately") every 10 s while the project is open in a browser, every 2 minutes otherwise, and never more often than 20
times as long as its last scan took; `openspec validate` only when `openspec/` changed (checked every 60 s), one
container run each with a containerised CLI; `git log` only for the charts and the history, cached per commit; with
`--agent` the inbox for sessions in other terminals every 10 s. An onboarding is one Claude Code run; no Claude
process stays after it.

**Archive and unfollow** (with `--agent`). Each card has **Archive** and **Unfollow** (shown on hover). Both stop
everything above for that project (watchers, scans, validation, the inbox; idle chats end and can be resumed) and
are remembered in `projects.json` in the state folder, also for projects given with `--project` or `--scan`. An
archived project stays on the overview in a folded **Archived** section with the status it had and **Reactivate**;
an unfollowed one is listed there by name with **Follow again**, **Archive** (moves it to the archived ones) and ✕
(removes it from the list). A project followed again keeps its id, so its links stay the same. The project's files
are not touched. One project always stays followed, and a project with a running session or onboarding cannot be
put aside. A page of a project that is no longer followed shows the overview. `POST /api/project` with `action`
`archive`, `unfollow` (and `project`), `reactivate`, `follow` or `forget` (and `root`).

**Move** (with `--agent`, `move.mjs`). **Move…** on a card renames the project's folder, and `<project>.worktrees` with it,
and follows it there with its history; no onboarding. Git's worktree paths are repaired. Not while a session, a program or a
full gate uses it, and not to another disk. `projects.json` maps the old folder to the new one for `--project`.
`POST /api/project` with `action: move`, `project`, `to` (and `check` to only ask what would happen).

## Onboarding more projects (with `--agent`)

Below the project cards, the overview has **Onboard more projects**: enter a folder (e.g. `~/workspace`) and
**Discover** lists every folder below it, up to four levels deep, with a `CLAUDE.md`, `AGENTS.md`, `AGENT.md` or
`.claude/CLAUDE.md`: projects an agent already works in, which the dashboard does not follow yet. Each one shows its
markers, the first line of its README, and when it was last committed; the most recently active come first.

- **Onboard** starts Claude Code in that folder in the background. It reads the project and the
  `openspec-ticket-workflow` skill, sets up `openspec/` (config with the quality gate, specs for what clearly
  exists, a roadmap with a first milestone and backlog drafts) and commits nothing. It may write files and run the
  OpenSpec CLI, `git status`/`git log`, `ls` and `mkdir`, nothing else. When it is done, the project is followed:
  it appears in the overview and in the project picker. Claude first writes its plan with its task tools
  (`TaskCreate`/`TaskUpdate`, `TodoWrite` in older versions) and keeps it current; the server records it, so
  **Show progress** (while it runs; **What it did** afterwards) opens a dialog with the plan (done, now, open, a
  progress bar), the elapsed time, every step so far and, at the end, Claude's summary, live.
- **Chat about it** opens a read-only conversation about the project: what it is, whether it is still developed,
  whether it has a build and tests, and whether the ticket workflow pays off. Claude ends with a recommendation;
  you decide with **Onboard it** (the onboarding continues that conversation, so it knows what you agreed) or
  **Skip → next candidate**.
- **Skip** hides a candidate; **show skipped** brings them back. A folder that has `openspec/` already gets
  **Follow** instead.

**＋ Start a new project** brainstorms a project that does not exist yet, full screen (**⤡ Restore** or `Esc` makes it
a side panel; remembered). Pick the parent folder (e.g. `~/code`) and
describe the idea: Claude asks about the problem and the users, the scope of a first version and what is out, the
stack and the quality gate, and proposes a first milestone of tickets (the first sets up the skeleton, the second is
the first vertical slice). It works read-only in the parent folder. Once you agree, it shows the project as a card;
**Create project…** asks for the folder name, creates the folder, runs `git init` and starts the same background
setup as an onboarding, with the agreed brief: `CLAUDE.md`, `README.md`, `openspec/` with the roadmap and a backlog
draft per ticket, no application code, nothing committed. When it is done the project is followed like an
onboarded one.

**📎 Attach** (or dropping files on the panel) sends up to 5 files of 10 MB with a message of the brainstorm. The
server keeps them in `$XDG_STATE_HOME/openspec-dashboard/attachments/` (not in the project), names their paths in the
message (the chat shows a 📎 chip with the names) and lets Claude read that folder (`--add-dir`); **Create** lists
them in the brief as "Attached files", and the setup reads them from there.

With expert mode, **Create** also takes the version control (no `git init` with "No version control"), the license
(the setup writes `LICENSE` with its text and the SPDX identifier in the README) and the hosting (noted in
CLAUDE.md, the brief's "Repository" section). The setup never creates a remote or pushes; for GitHub, the new
project's panel offers **Create it on GitHub** afterwards: `gh repo create <name> --private|--public --source .
--remote origin` (needs the GitHub CLI, signed in; a public repository asks first; nothing is pushed). For GitLab and
other platforms it shows what to run.

**⚙ Expert mode** in that panel sets the workflow the project starts with: quality gates, what every task is
checked for, what every change is reviewed for, the workflow steps (e.g. the long-term check, on by default: a fresh
agent checks whether the quick way of a change hurts the structure and maintainability in the long run), the
documentation to keep, the diagram format
(Mermaid, PlantUML or both; one choice), the branches (everything on main; a branch per ticket or per milestone,
merged when it is done; or a branch per milestone reviewed on staging before main; one choice) and the diagram types to draw (C4 context and containers, sequence, ER,
state, deployment, …), the container engine (Podman, Docker or none; one choice), how tools
and services are run, version control (git local only, on GitHub, GitLab or another platform, or none; one choice),
the repository's visibility (private or public; only with a platform) and the license (none yet, MIT, Apache-2.0,
BSD-3-Clause, MPL-2.0, GPL-3.0-or-later, AGPL-3.0-or-later or proprietary), as toggle chips with defaults and your own entries (remembered in the browser). With "Check
local containers and images for services to reuse" on, the server adds the list of local containers and images
(`ps -a` and `images` of the chosen engine; nothing is started) to the message, so Claude suggests reusing e.g. a
running database instead of installing one; the chat shows it as a 📦 chip with the list as its tooltip, and
**Create** puts it into the brief as "Local containers" (the setup reuses what was chosen, without copying the list). Once the choices went with a
message, the panel folds into one line (**Show** opens it again), so the brainstorm keeps its room. Closing the list
(**Done ▴** in the row with ⚙ Expert mode, which stays at the top while the list scrolls, or ⚙ Expert mode again)
only folds it; **Turn off** (`xp.open = false`) is the only way to switch it off. They are sent to the brainstorm with the next message when they change, and
with **Create** as the brief's "Workflow" section; the setup makes them binding in `openspec/config.yaml` (quality
gate, task rules, review rules, ticket workflow) and CLAUDE.md, and the first ticket sets up the chosen gates. The brainstorm's instructions
(`newProjectSystem`) explain the dialog (the project block, **Create and set up**, the setup session) and the
`[Workflow details (expert mode): …]` line; every chat start, also a resumed one, gets its instructions again with
`--append-system-prompt` (Claude Code does not keep them in the session). After **Create**, the new project's view
keeps the brainstorm on top (the candidate's `brainstorm`: its parent and session) above the setup; the chat there
(`scoutSystem`) gets the agreed brief instead of the onboarding questions, and once the setup is done the server keeps
the brief as `openspec/brief.md` (`keepBrief`, written once, never overwritten; the setup points to it in CLAUDE.md).

The folder, the skipped candidates and the projects added this way are remembered
(`$XDG_STATE_HOME/openspec-dashboard/discovery.json`), so added projects are followed again after a restart. With
`--agent` the overview is reachable from the project picker (**All projects**) also when only one project is
followed (`?overview` in the address).

## What it shows

- **Current change**: the change being worked on (tasks in progress), otherwise the one waiting to be archived,
  otherwise the next one the roadmap allows. Its progress per task group, the current task with its `verify:`
  criterion, when the last task was checked off and when a project file was last written. Tabs for tasks,
  proposal, design, spec deltas and `openspec validate` issues.
- **Milestone and activity**: the milestone of that change with its other changes, and a feed of checked-off
  tasks and status changes, with a chart of tasks done over time.
- **Board**: all changes in six columns derived from the files, filterable by milestone (a finished one is only its id until you pick it; hover for the rest). **⤢ Full screen**
  (or `#board` in the address) shows only the board, still live; clicking a card opens its details in a side
  panel (`#board:<change>` links to it directly), `Esc` closes it. **○ Focus** hides the archived changes and
  the milestone filters whose changes are all done (unless it is the one picked), and folds empty columns into
  narrow strips, so the open work gets the space. With `--agent`, hovering a milestone filter shows **▶**: a dialog
  at the top of the chat panel picks the session (the project's running ones, idle first, the picked one shown
  below in read mode, or a new one in a Terminal window) and the prompt (default `/goal start/continue with
  milestone <id> "<title>" until it is finished and merged …`, into main or into staging for the review, editable); **Send** types it into the
  session's terminal (a slash command only works typed, not through the hook, so only sessions in macOS Terminal
  that are not asking something can be picked). The picked session and prompt (as a template with `{id}` and
  `{title}`) are remembered per project in this browser (`osd-msgo:<project>:<n>` in localStorage). A new session
  started by ▶ is tagged with the milestone (`POST /api/agent/tag`, kept 30 days in `session-tags.json` in the state
  folder): the session lists show it as "▶ <id> <title>" instead of its last prompt. `MS_GO` in
  `index.html` holds the shortcuts, so more can follow.
- **Backlog**: the roadmap as a list per milestone, like the backlog of an issue tracker, with area, prerequisites,
  progress and status per change. The change you opened last stays highlighted, so you find your place again.
  With `--agent`, changes that have not started can be reordered, and new tickets and ideas can be added or
  brainstormed (see below).
- **Charts**: how the work flows over time (see below).

Everything updates within a second of a file change (file watching + Server-Sent Events).

## How status is derived

The board is read-only on purpose: a change's column follows from its files, so dragging a card could not write a
design or tasks, and editing files an agent is working on would race with it. Only the *order* of changes that have
not started can be changed, in the backlog.

| Column | Rule |
|---|---|
| Blocked | draft in `openspec/backlog/<name>.md` (or a change with only `proposal.md`), a hard prerequisite is not done |
| Ready | same, all hard prerequisites done |
| Specified | `design.md`, spec deltas or `tasks.md` written, no task checked |
| In progress | a `Started:` line in `tasks.md`, or at least one task checked |
| Tasks done | all tasks checked, not archived yet |
| Archived | in `openspec/changes/archive/YYYY-MM-DD-<name>` |

Prerequisites come from the *Depends on* column of `openspec/roadmap.md` (row numbers; ranges like `5–8`;
numbers in parentheses are soft and never block). A row added later between two others can carry a letter (`2a`,
`10b`, ranges like `10a–10c`; after `2z` comes `2za`), and a mark after the number (`3 ✓`) is ignored; a lettered row
belongs to the milestone of its number. Milestones come from lines like `- **M1 "First release"** (3–9; in progress): …`.
- **Ids:** a milestone added later between two others can carry a letter (`M1b`), and a rework milestone after a
  review gets a number after a dot (`M1.1`).
- **Parentheses:** they start with the rows (a range, a single row, rows with a letter such as `4a`, which then
  belong to that milestone), may hold a status after a `;`, and may wrap onto the next lines.
- **Warnings:** an entry the dashboard cannot read, a row number used twice, or a task number used twice in a
  `tasks.md` is listed under the current milestone ("⚠ … the board cannot read"), not silently left out.

Both formats match the templates of the
[`openspec-ticket-workflow`](../../skills/openspec-ticket-workflow/references/templates.md) skill. Without a
roadmap the dashboard still works and lists every change.

A **parking lot** (a change that collects deferred items and is never archived) is recognized by the words
"parking lot" at the top of its `tasks.md`, or named with `--parking-lot=<change>`. It is kept out of the board,
the totals and "next up", and shown as its own chip.

## Reordering the backlog (with `--agent`)

In the **Backlog**, drag a change that has not started (⠿) to another place in its milestone, or move it with
Alt+↑/↓. The dashboard rewrites `openspec/roadmap.md`: the rows swap places, every position keeps its number, and
every *Depends on* reference in the table follows the change it points to. A move is refused when it would put a
change before one of its hard prerequisites, pass a change that has started, or leave the milestone, and when the
file changed since it was read. Nothing else in the file is touched.

## New tickets, ideas and brainstorming (with `--agent`)

**＋ New ticket** in the backlog opens a form: name (kebab-case), area, milestone, prerequisites, a one-line goal
and the proposal. Then:

- **Add to roadmap** writes `openspec/backlog/<name>.md` and a roadmap row at the end of the milestone. The row
  gets the next free number after the milestone's last row (`9` → `9a`, `9a` → `9b`, `9z` → `9za`), so no other
  number changes; without a milestone it gets the next number at the end of the table. With **Position** (`after`: a
  row's label) it goes right below that row instead, below its lettered rows if there are any (after `3`: `3a`, then `3b`, still
  before `4`), in that row's milestone. The brainstorming's ticket block has an `after:` line (the row it belongs
  right after, or `end`), which the form preselects. The ticket is ready to start (**Start a
  session…**).
- **Save as idea** writes only the draft, marked as an idea that needs refinement, and no roadmap row. Ideas are
  listed in their own group at the end of the backlog (and as a chip on the board) and count nowhere else: not on
  the board, in the totals, in "next up" or in the charts. **Plan…** adds an idea to the roadmap, **Delete**
  removes it.
- If the name is a ticket that is planned but has not started, **Update draft** replaces its proposal and keeps
  its row.

**💡 Brainstorm** (in the backlog, on an idea as **Refine**, or in the form as **Brainstorm it first**) opens a
brainstorming conversation in the chat. Claude asks questions, challenges assumptions, checks the roadmap, the
specs and the code for overlaps and prerequisites, and keeps the ticket to one reviewable slice. It works
read-only. Once you agree, it writes the ticket as a card in the chat; nothing is saved until you press **Review and
save…**, which opens the form with the ticket filled in. A brainstorming that ends without a good ticket leaves no
trace in the project.

An idea is an ordinary backlog draft with a marker after its title, so it stays readable for people and agents:

```markdown
# Proposal

> **Idea**: needs refinement before it is planned.
> Goal: Todos that repeat daily, weekly or monthly.

## Why
…
```

## Charts

**Charts** (next to Board and Backlog, or `?view=charts`) shows, for the milestone picked above or all changes
(the arrow at the top right of a chart saves it as a PNG image, as it is shown):

- **Cumulative flow**: the number of changes per status over time; a band that widens is work piling up there. Pauses
  of more than 15 minutes without a status change are left out (a dashed line, where there is room); older days and those with few changes are narrower.
- **Milestone burn-up**: changes done against changes planned (the line rises when a change is added), with a
  forecast from the recent pace once two changes are done. It counts changes, not tasks, because tasks only exist
  once a change is specified. Pauses are left out here too; the forecast has the right quarter.
- **Work in progress: age**: how long each open change has been in its status, against the typical (median) time
  of finished changes in that status; much longer than usual is flagged.
- **Cycle time per change**: each change from specified to archived, split into specifying, implementing and
  review/archive, with the median per phase. "+n tasks" marks tasks added after work started. The line below
  each bar (with `--agent`) is what the Claude Code sessions did: the model works, a command that runs tests (all of it, also
  what it builds), other commands, a review agent, another sub-agent, or a question waits for you. Each moment counts once:
  first what the session does itself, else what it waits for. A click on the line shows it
  larger, with a legend and a pie of that change. **Details** under the chart has the same for all changes shown, as a pie and
  a table; with the time for other changes and the time when nothing ran, it adds up to the cycle time. Read from the session records
  (`testruns.mjs`, `/api/tests`, in a worker thread, kept in the state folder). The full gates of the local CI have a
  line of their own. Pauses of more than two hours are left out (dashed). Drag across the chart to zoom into a time span;
  a double-click goes back.
- **Dependencies and critical path**: the roadmap as a graph; the longest chain of open changes is highlighted.
  Click a change to open it.
- **When tasks get checked off**: check-offs per day and hour.

**○ Focus** works here too, except in the flow, which only rises with the archived ones (open work is always at least
5 px high there, however many tickets there are): the cycle
times and the dependency graph show only changes that are not archived; the medians still come from all finished
changes.

The data comes from two sources. **git**: every commit that touched `openspec/changes` or `openspec/backlog`
(when a draft, a design or tasks appeared, a task was checked, a change was archived), so the charts cover the
whole history, but only as finely as the commits: a ticket committed once shows up as done in one step. **The
dashboard's own history**, recorded within seconds while it runs. Per change and status (and per task) the earlier
time wins. Hover a chart for the values; **Data** under a chart shows them as a table.

**Code** (below, from `GET /api/code`): non-empty lines counted by `git grep -c -I -e '[^[:space:]]'` in the working
tree (`--untracked`: tracked and new files, not ignored ones) and at up to 12 commits of the first-parent history,
evenly spread over its time (cached per commit). Files are sorted by extension into languages and by path into
code, tests (`test/`, `tests/`, `__tests__/`, `src/test/`, `*.test.*`, `*.spec.*`, `*_test.go`, `*_tests.blood`, `*Test.java`, …),
docs (Markdown, AsciiDoc, reStructuredText, text), specs (`openspec/`) and config (JSON, YAML, TOML, XML, …); lock
files, `*.min.*`, source maps, snapshots and `node_modules/`, `vendor/`, `dist/`, `build/`, `target/`, `coverage/`
are left out. TODO, FIXME, XXX and HACK are counted as words in code and tests. The coverage comes from the newest
report found up to six levels deep: `coverage-summary.json` (Istanbul: `total.lines`), `lcov.info` (sum of `LH` and
`LF`), `jacoco.xml`/`jacocoTestReport.xml` (the report's last `LINE` counter), `coverage.xml`/`cobertura*.xml`
(`lines-covered`/`lines-valid`, else `line-rate`); each new report's value is recorded in the project's history for
the trend. The result is cached until HEAD or the working tree changes (at most 10 minutes).

## Milestone review on staging

With the branch strategy "a branch per milestone, reviewed on staging" (expert mode, or the optional line of the
skill's config snippet), finished milestones are merged into `staging` (or `staging-<name>`, one per parallel line in a worktree)
instead of main, by the sessions themselves (`Milestone <id> "<title>" → staging`). The board shows what waits for a
review. **Review…** opens it over the whole window:

- the diff of staging against its merge base with main (default), or the ticket commits one by one;
- side by side (whole files from `git diff -U<all>`, removed and added lines paired, the changed words marked) or
  unified;
- comments on lines and files; **Request changes** (with a reason) or **Approve and merge into main**.

**What a decision does:**
- **Request changes** writes the reason and the numbered comments to
  `<git common dir>/openspec-dashboard/reviews/<id>-<n>.md`. **🔁 Rework…** hands that file to a session with the
  ▶ dialog.
- **Approve** builds the merge with plumbing (`merge-tree --write-tree`, the review record
  `openspec/reviews/<id>.md` added to the tree, `commit-tree` with both parents, `update-ref` against the old value).
  So no working tree is touched, except a clean checkout of main, which follows with `read-tree -u -m`.
  Afterwards staging is fast-forwarded to the merge when nothing came after the reviewed commit.
- **Only `.md` files in `openspec/`** (with `--agent`): `autoApprove` does the same without a review once the branch has
  not moved for 10 s; not with comments on it, after a rejection or with a conflict.

**Where the state lives:** draft comments and decisions are kept in `<git common dir>/openspec-dashboard/review.json`,
shared by all worktrees and not versioned.

**Endpoints:** `GET /api/review?branch=` and `GET /api/review/file?base=&head=&path=&from=` read (also on paired
read-only devices). `POST /api/review/comment` and `POST /api/review/decide` need `--agent` and the page's token.

## Decisions to review

`openspec/decisions/<milestone>.md` lists what sessions decided on their own (`decisions.mjs`; format in the ticket
workflow skill's templates). The state has them as `decisions`; `POST /api/decisions` (`{file, id, op: accept|reject,
text}`, with `--agent` and the page's token) sets the status. A rejection starts a brainstorming with `decision`
(`{file, id}`), and `POST /api/backlog/add` with the same `decision` adds the saved ticket as its follow-up. The follow-up milestone
(`Follow-up of <id>`: `ensureFollowUp`, `completeFollowUp` in `roadmap.mjs`) takes those tickets; ▶ on it opens the
review while decisions are open, and "next" skips it while it is planned. Once all are accepted, `commitAccepted`
(`review.mjs`) commits the file and the completed milestone on the checked-out staging branch, and nothing else that is
not committed there, and `acceptedMerge` merges it like an approval into `local-ci` or main, unless staging has other
work to review. Without staging and local CI the commit is made on main, when that is checked out. With another branch
checked out, a session's next commit takes them along.
An entry that is open here and reviewed in another checkout of the repository (the main folder, a worktree) has
`elsewhere` (`markElsewhere`): it is not pending, and `POST /api/decisions` refuses it.
**Finish the review…** hands the commit and the merge to a session of that folder; a worktree's page counts its answers
that the main folder does not have as `unmerged`.

## Local CI (the full gate on local-ci)

With a `localCi:` block in `openspec/config.yaml` (`gate`, optional `precheck`, `requires`, `parallel`, `timeoutMin`;
`gate` and `precheck` may have several lines (`|`, `>`), the first one that fails ends them;
see the skill's config snippet), an approval merges staging into `local-ci` instead of main, and `ci.mjs` queues a
run of that revision. One scheduler per repository (git common dir) runs in the main checkout's project:

- **The script:** the gate goes through the proxy `tools/run-tests.sh` (ticket workflow skill, `references/test-scripts.md`).
  The review warns when a milestone changes the script behind it and that version never ran green.
- **A run:** the precheck, then the gate, in the detached worktree `<project>.worktrees/local-ci` (ignored build
  caches stay), with its own `TMPDIR`, `OPENSPEC_LOCAL_CI=1`, `OPENSPEC_CI_RUN`, `OPENSPEC_CI_SLOT`, `OPENSPEC_CI_REV`,
  in a process group of its own that is killed when it ends. One run at a time; with `parallel: true` and ☁ Remote on,
  one here and one on a build Mac (`local-ci-remote` there).
- **Green:** exactly that revision goes into main (fast-forward, or a merge commit when main moved); a clean checkout
  of main follows, a dirty one makes it wait until it is clean. Every revision gets its own run.
- **Only `.md` files and yaml files in `openspec/`** (compared with main when the run would start; not when `gate` or
  `precheck` themselves change): no precheck and no gate, it goes into main at once
  (`skipped: 'docs'`); **Run again** on a stopped or red run always runs.
- **Red:** the failure lines and the log's tail go to `run-<id>-failure.md`; queued runs after it are held. A run
  whose failures are all those of an open red is linked to it (`duplicateOf`), and a running run that shows a known
  failure is stopped early and held. **🛠 Fix** creates the fix milestone `<id>.<n>` in a worktree from local-ci's tip
  (`parallel.create` with `from`; the fix of a red fix goes on in that one's worktree, `parallel.next`, so its session can take it) and opens its ▶ dialog with the 🛠 Gate fix prompt. The fix's run covers the held
  runs it contains; green resolves the red. **Dismiss** and **Run anyway** let the rest go on without a fix;
  after **Run again** it waits for the new run. **Fixed in…** (action `link`) records a milestone that is there already
  as the fix (`linked` in the state): one whose `milestone/<id>` branch contains the red revision. `fix: null` takes
  the link back.
- **A run on a build Mac goes on without this Mac:** its output and result are kept there under the run's id for a week
  (`offload-remote.sh` from version 6 on: `run … keep`, `state`, `follow`, `stop`). When this Mac slept, was in another
  network, or the dashboard was restarted, it asks for them and shows the times of the run itself. A build Mac that does
  not answer for 5 minutes while this Mac is awake is given up: the run goes here. With an older version there,
  a lost connection ends the run. The Mac that runs a gate, here or there, stays awake
  meanwhile (`caffeinate`; not with a closed lid).
- **Remote:** ☁ Remote uses the offload's build Macs (`offload.runCommand`). No build Mac, a busy one for two minutes,
  one without a tool of `requires`, or one lost during the run: the run goes here, and the board shows ⚠.
  The build Mac's folder is brought to the revision first; only what git ignores stays there. This, `requires` tools
  beyond the common ones and a `timeoutMin` over 3 hours need the current setup on the build Mac.
- **Cleanup:** the project's `cleanup:` (`run`, `timeoutMin`, default 10) in `openspec/config.yaml`, also without local CI:
  a script for what builds leave behind. `OPENSPEC_CLEANUP` says where it runs: `local-ci` (in that worktree after a run
  here; its output is in the run's log), `project` (after an approval, in the main folder and the worktrees, once no
  session works there), `worktree` (before a finished one is removed). Its exit code changes no result. After a run on a build Mac it runs there, in that
  run's folder (`local-ci`, `OPENSPEC_CI_SLOT=remote`), green or red, with `LIMIT_GB=1` for a script
  that has a size limit; then the images that lost their tag during the run are removed (no others) and the Podman VM's free
  space goes back to macOS. A stopped run ends without it.
- **Disk check** (`disk.mjs`, with `--agent`, also without local CI): the size of the project's folder with its worktrees is
  recorded when a milestone starts (`<git common dir>/openspec-dashboard/disk/<id>`, in KB) and compared once it is in main
  and the cleanup ran. More than `warnGb` (in `cleanup:`, default 10) shows a warning on the project's card and board
  (`disk` in the state; `POST /api/disk/dismiss`), which goes once the space is free again.
- **Several dashboards** on one repository: one runs the gates (`ci.owner`), the others show them; when it is gone,
  another one takes over. A dashboard that stops ends its gate, and the run waits in the queue for the next one.

**State:** `<git common dir>/openspec-dashboard/ci.json`, logs and reports in `ci/`. **Endpoints:** `GET /api/ci`,
`GET /api/ci/log?id=&lines=` (token), `POST /api/ci/action` (`{action: remote|stop|rerun|dismiss|run-anyway|link, id, on, fix}`)
and `POST /api/ci/fix` (`{id}`) need `--agent` and the page's token.

## Parallel milestones (worktrees)

While a milestone is in progress (in the main checkout, or in a worktree), **▶** on another milestone starts it in a
git worktree: `<project>.worktrees/<id>` on `milestone/<id>` from main (`parallel.mjs`).

**The collision check comes first.** It looks at:
- the rows of both lines (open hard and soft prerequisites);
- the specs both change: the "Capabilities" of the drafts, the spec deltas of started changes, and the specs changed
  on the other branch;
- the files: the other line's changes (its branch against main, plus its uncommitted files), and the files the drafts,
  proposals and designs name (paths, or class names that match a file of the repository);
- the roadmap areas.

Likely causes (`high`) and possible ones (`medium`) need the developer's acceptance before the worktree is created.
Rows that are not on main yet block the start.

**What starting does:**
- The worktree is followed as a project of its own (`<project>--<id>`, labelled `<project> · <id>`); on the overview it belongs to the project's card, and the project picker leaves it out (its page: **Open** on the board).
- The project's `.claude/settings.local.json` is copied into the worktree.
- The line is recorded in `<git common dir>/openspec-dashboard/parallel.json`: its base, its target `staging-<id>`, the
  other lines, and the accepted causes.
- The worktree's ▶ prompt makes the session check for collisions first, ask before it continues when it finds more,
  and hand the line over on `staging-<id>`, where the review merges it into main.

**When the line is done:** its milestone is handed over or complete (a worktree made by hand: its milestone was approved here), its own work is in main, the folder is clean, no
session is open in it and no program runs from it. Then the dashboard (with `--agent`), or **Remove the worktree** before that, runs
`git worktree remove` and deletes `milestone/<id>` and `staging-<id>` if main has them. A worktree folder that is gone
is no longer followed.

**Names:** the staging branches of the lines are `staging-<id>`, because git cannot have `staging` and
`staging/<id>` side by side.

**Endpoints:**
- `GET /api/parallel?milestone=` returns the check, or the existing worktree;
- `POST /api/parallel/start` (`{ milestone, accept }`) and `POST /api/parallel/remove` need `--agent` and the page's
  token.

## Git history

**⎇** in the header (on a project's page) opens a read-only history of the project's repository, like a file
manager's history view: the commits of HEAD and of every branch, tag and remote branch, newest first, with a graph
of the branches and badges for the refs (150 at a time, more on scroll); below (side by side when maximized) the
selected commit with author, date, message, parents (click to jump), the changed files (status, +/−) and their
unified diff, a merge against its first parent. The left line, in a colour of its own, is always `main` (or `master`):
its first-parent commits. **openspec/ only** keeps the commits that changed `openspec/`, **main only** and **current
branch only** the line of that branch (both: the two lines).
↑/↓, j/k, Page Up/Down, Home/End move; `Esc` restores, then closes; it reloads when a commit is added or a
branch moves. `GET /api/git/log?skip=&only=1&main=1&cur=1` and `GET /api/git/commit?h=` serve it. An orange dot on ⎇ marks
uncommitted changes: the workspace scan (every 10 s while a page is open) also runs `git status --porcelain` and
sends the number as `workspace.uncommitted`. The style picker, the light/dark switch and the settings sit in the
header's ☰ menu, so the header stays short on small screens.

A repository's content and configuration are untrusted: git runs without pager, external diff or textconv drivers,
fsmonitor, prompts, optional locks or any transport (a partial clone does not fetch missing objects), with a
timeout of 20 s and output limits (a diff is cut at 2 MB, a file's diff at 3000 lines, a line at 2000 characters);
commit ids are checked before they reach git.

**Back in time**: a double-click on a commit (or Enter), or a branch in the history's **Board:** picker, asks
`GET /api/state-at?rev=<commit or branch>`: the server resolves it (`git log -1 --end-of-options <rev>`; a revision
must start with a letter or digit and contain no `..`), unpacks `openspec/` of that commit into a temporary folder
(`git archive <commit>:<prefix>openspec | tar -x`, kept for the last 40 commits), sets each file's time to its last
commit up to that one (one `git log --name-only`), and reads it with the same code as the working tree, without the
CLI's validation and without recording history; the result carries `at` (commit, time, subject) and the events up
to that time. `GET /api/file?at=<commit>` serves the files of such a snapshot. The page keeps the live state aside
(SSE updates go there), hides the controls that would change something, shows an orange bar with ◀ Earlier,
Later ▶ and Back to now, and shrinks the history to a box; ↑/↓ there travel along (debounced). Closing the history
returns to the live state.

**The folder button** (with `--agent`, on a project's page) opens the project's folder: `POST /api/open-folder` runs
the command from `settings.json` (`files.open`, set in **⚙ Settings › General**). Empty: `open` (macOS), `explorer`
(Windows) or `xdg-open`; an app name on macOS: `open -a <app> <folder>`; a command with `{dir}`: split into words
(quotes keep spaces), `{dir}` replaced by the folder, run without a shell and detached. `open` reports a missing app,
which the page shows.

## Agent panel (optional)

Started with `--agent`, the dashboard talks to Claude Code in two places:

- **Chat** (in the header and on the full-screen board) is a messenger, independent of any ticket:
  - **Assistant**: chat about the project (plan, specs, code, progress, ideas). It reads the project with
    read-only tools (Read, Grep, Glob), never changes it, knows the project status when the chat starts and
    remembers the conversation; **New chat** starts over.
  - **💡 Brainstorm**: shape an idea into a ticket (see above); **New brainstorm** starts over.
  - Both start over like /clear (**↺ New chat** / **↺ New brainstorm** next to Send, shown once the conversation has
    started, or `/clear` / `/new` typed into the box): with an empty input box the thread empties at once (`ag.fresh`: the conversation
    is shown without its jobs) and the next message goes with `fresh: true` (the server ends the old chat then);
    with text in the box that text starts the new one right away. A reload before that brings the old one back.
  - **Session · <ticket>**: every session started from the dashboard is a conversation with its steps and replies.
    Your messages go straight to it; you can end it after the current turn or stop it, and a message to an ended
    session continues it. `claude --resume <session-id>` takes it over in a terminal.
  - **Terminal sessions** (its own button in the header, a terminal window with a prompt `>_`, with the number of running sessions; not a chat tab; on
    the overview it lists every running session, and one of a followed project opens that project): join a session
    running elsewhere (a terminal, an IDE). On macOS, a session running in Terminal is written to by typing: the server finds
    its tty (`ps`), checks that Claude Code is the foreground process there and that it is not asking something (a
    permission prompt in the tab's contents), and types the message with AppleScript (`do script … in` the tab with
    that tty), one line, sent with Return; no hook needed, and it works while the session waits at its prompt. A long
    text arrives in Claude Code as a paste, where the Return becomes part of it; the server then reads the tab and,
    while the text still sits in the input box (between the last two rules) and nothing is being asked, sends Return
    on its own. It looks for up to ~5 s until the text shows, in the box or above it (a busy session may draw it
    late; an empty box alone is no proof), and answers 502 when it still sits in the box at the end. The page shows
    the bubble at once (`termPending`): ◷ while the `type` request runs, ✓ once it answered, ✓✓ on the transcript's
    bubble once the transcript has the text (compared without whitespace runs, first 80 characters, only entries
    written after it was sent, against everything read so far), only on the latest own message. A session the panel
    has not read for 3 minutes (`termStale`: another session shown, panel closed, popped out) is read anew like a
    reload instead of catching up from its old offset. While the session is not
    working, the page asks `transcript` for `git` as well (every 8 s; `gitHint`: `git status --porcelain --branch` in
    the session's folder with the read-only git options, cached 4 s): with uncommitted files, ⇧ Commit and ⬆️ Commit and push
    (`QUICK_GIT`) show next to ⚙, one click each (the files in their tooltips), hidden again once all is committed; it glides
    in at `termView.popSpeed` (`POP_MS`, 1.3 s to instant, default 0.8 s; Settings › Write mode › Your messages); a failed send removes it and puts the
    text back into the input box. The end of a joined session's thread shows its state (working with the current step, done and
    waiting, listening, ended), polled with the transcript every 2 s from Claude Code's own idle/busy (its status `shell`, a finished turn with
    a background command still running, counts as done; the transcript response then carries `background`: the
    processes below Claude Code's Bash shells — children of its process whose command sources
    `~/.claude/shell-snapshots/` — with the TCP ports they and their children listen on (`lsof`) and their run time,
    read at most every 5 s; the page lists them under ✓ Done). In write mode
    the bar folds into one line (**Details ▾** unfolds it), and Claude's answers get the reactions, requests and
    quotes of the chat; **⤓ Background** puts the session into the background list (`localStorage` `osd-bg`; the
    Assistant, a brainstorm and a session on a ticket have the button too, as `kind: 'chat'` entries with their
    conversation, whose state comes from the dashboard's own last job of that session: running → `working`, idle or
    done → `waiting`, failed → `error`; a click opens `?project=…&panel=chat&convo=…`), a
    header button with its states polled every 4 s from `GET /api/sessions/status?ids=…` (token in the header):
    `working`, `waiting` (done), `asking` (Claude Code's own status `waiting`: a permission or question is open; for a
    session in macOS Terminal also a menu in its tab), `ended` (the process is gone) or `error` (the last reply is an
    API error), with the last prompt and the start of the last reply; a session-only session gets the quick path next to **Read only**: **Onboard as
    project** (a confirmation, then `add` and `onboard` of the discovery API, and the overview with its onboarding
    chat) or **Follow now** when the folder has `openspec/` (following it again removes it from the unfollowed or
    archived ones); a quote typed into a terminal is one line, so the dashboard reads `[Replying to …] text`
    with a space as well as with a line break. **▣ Terminal** cycles terminal colors for the conversation (with the
    steps CLI-style: `⏺ Tool(argument)` and `⎿` the first four lines of its result, taken from the transcript's
    `tool_result`), for the whole panel, and back; **A− / A / A+** set the text size. While the session has been working
    for more than 30 s since your message, a rain canvas (the Matrix style's falling code, fading to transparent)
    runs behind the conversation and is removed when it is done (a still image with reduced motion); the **Write
    mode** tab of the settings (⚙ below the input box opens it there) turns it off, sets the delay (5–600 s), the speed (one step every 160, 100, 60, 40 or 25 ms; 60 by default) and the
    color of your messages (highlighted, the style's accent, or an own color with a readable text color). Both only apply in write mode
    and are kept in `localStorage` (`osd-term-view`: `look`, `fs`, `matrix`, `rainAfter`, `rainSpeed`, `me`, `ctxWin`, `pressEnd`). **Set up the hook** is
    only offered for a picked session that cannot be typed into. The drop-down lists the project's sessions of the last 12 hours: the ones the
    hook below reports, and also those it has not seen (no hook, or started before it), found in Claude Code's own
    records: `~/.claude/sessions/<pid>.json` (session id, folder, idle or busy; the process must still run) for the
    running ones and the interactive transcripts in `~/.claude/projects/<folder>/` for the ended ones (`claude -p`
    runs are left out). Those can only be followed, marked ◌ … read-only; **Set up the hook** writes the hook into
    `.claude/settings.local.json` and lists that file in `.git/info/exclude`. Running sessions in other folders are
    listed too: under **Other projects** (picking one switches to that project with `?panel=chat&term=<session>`) and
    **Session only** (a folder that is not followed: read-only, with **Onboard it as a project…**, which adds the
    folder as a candidate and opens its onboarding chat, or **Follow it** when it has `openspec/`). The hook works in
    such a folder too: **Set up the hook** there (or `agent-hook.mjs install <folder>`) installs it in that folder, the
    hook then uses the folder with the hook in its `.claude` settings as the session's root when there is no
    `openspec/` above, and the panel writes to that folder's inbox (messages and listening as for the project).
    `OPENSPEC_DASHBOARD_CLAUDE_DIR` reads these records from another folder than `~/.claude`. Each group of the list has the latest session on top (by its last activity), with the last prompt typed there, working or
    waiting, last step); a joined session shows its transcript live, read-only, until **✎ Write to it**; then
    messages go to that session only, as if typed there. **👂 Keep it listening** makes the session wait for a
    message when it is done instead of stopping. **Any session** sends to the next session that takes a step.
    **＋ New session** (`POST /api/agent/new-session`) opens a terminal with `cd <project> && claude`: on macOS a
    Terminal window via AppleScript (`do script`), in the background, or in front when the folder is not trusted yet
    (Claude Code's trust question comes first; the session record only exists after it); on Linux the first of
    x-terminal-emulator, gnome-terminal, konsole, xfce4-terminal, kitty, alacritty, xterm with `$SHELL -lc`; on
    Windows `cmd /k`; or the command in the settings file (`terminal.open`, with `{cmd}` and `{dir}`, run without a
    shell). The page joins the first session of the project whose `startedAt` is after the click, in write mode.
    AppleScript calls to Terminal time out after 8 s; when macOS has not allowed the dashboard to control Terminal
    (an unanswered or denied Automation request, typical for a LaunchAgent), the server says so and does not try
    again for a minute.
  - **Activity** (header of the terminal sessions in write mode, a project's page): `ag.act` (localStorage
    `osd-ag-act`) lays `<details class="ag-act">` over the left half of the header: the title and the "Writing to"
    note stay in the layout with `visibility: hidden` (class `act-on`), so nothing on the right moves, and
    `placeAgentAct` sizes the overlay up to the first element on the right of either line (on every header draw and
    resize). The summary holds the three newest events of `state.events` (as many as fit), its list the last ten,
    both from `feedWhat`, which the board's feed uses too. While the joined session has agents working or
    background commands (`T.agents`, `T.background` of the transcript poll), `agentActRunHtml` puts them in the
    first line ("Background:", from the earliest start: an agent's `start`, a command's poll time minus `secs`)
    with animated dots and two events follow; the poll redraws it when either changes. `renderFeed` fills it on every state update (in a
    pop-out: the 15 s poll); a new first event slides in. Ticket names in the list call `pick` (not in a pop-out or
    behind a maximized panel, where the board is not visible). The toggle shows only while the "Writing to" line does.
  - **Side by side**: an overlay with two frames of the page itself, each with `?embed` (only the terminal sessions
    panel, filling the frame; no header, no close or maximize) and `term=<session>&write=1` on the session's project
    page (or the overview); each half polls, joins and writes on its own, without a lasting connection (the state once, the sessions
    every 3 s), since a browser keeps only six connections per address and every dashboard tab holds one. The button
    is disabled until a second session runs. The left one is the joined session, the
    right one the most recent other running session.
  - **Connections:** a browser keeps only six connections per address, and a further request waits until one is
    free, which can be forever (a save stuck at "Planning…"). So every page holds at most one live connection
    (`liveSource`, `/events`), and lets go of it 20 s after its tab went to the background ("paused in the
    background"; shown again, it reconnects and the server sends the whole state). Embedded pages (side by side, pop
    outs) poll instead. Saving a ticket gives up after 20 s with a message instead of waiting.
    Every other request of the panel (`agentPost`) gives up after 90 s; a message that did not go out goes back into
    the input box.
  - **Long messages** typed into a terminal session (up to 20000 characters, one line): Claude Code shows a long text
    as `[Pasted text #1]` (or in parts with a typed tail) in its input box, so "still in the box" is that marker as
    well as the text itself; then Return is sent.
  - **Pop out** (while writing to a session): the same `?embed` page for that session in a Document Picture-in-Picture
    window (`documentPictureInPicture.requestWindow`, 440×680, always on top; Chrome and the installed app), else a
    popup window; the panel lets go of the session (like ⤓ Background); one pop out at a time. A bar on top of the
    window: **⤺ Back to the panel** (as closing it, also Chrome's "back to tab": the session is joined again in write
    mode, on its project's page or the overview) and **▁ Minimize** (a terminal icon in the bottom right corner,
    `localStorage` `osd-pip-dock`, kept across reloads; a click pops it out again). **Minimize** next to **Pop out**
    goes straight to that icon without opening the window (a window already popped out closes; the icon holds one
    session per project; the corner shows only the icon of the page's project, the overview has its own; the running session of a gate fix,
    `gateFixes` in `GET /api/agent`, or of a job beside the main one, `side` in its tag, has an orange one above it by itself, with a ✕ while it is idle, on the main folder's and the worktree's page). Side by side, Pop out and Minimize are one group; in the 480px side panel icons only (title and
    `aria-label` name them), with their labels when maximized. Maximized while writing, **⤡ Restore** is hidden (Pop out does more); `Esc`
    shrinks the panel as before, and Close ✕ also ends the maximized view (`osd-chat-max` 0).
    The other panels on the right pop out too (the pop out icon before **⤢ Maximize**): a project's chat
    (`?embed&convo=<id>`), a ticket's panel (`?embed&panel=ticket:<change>`), a candidate's chat
    (`?overview&embed&onboard=<folder>`) and the new-project brainstorm (`?overview&embed&newproject=<parent>`), each
    with `&pop`. Like the halves of side by side they hold no live connection: they poll (the chats every 2 s, the
    state every 15 s, a candidate's chat or the new project every 2.5 s), and closing the scout panel does nothing there. Text typed and not sent goes along both ways (`localStorage` `osd-pop-hand`, under
    the pop out's address): the panel writes it before it pops out, the pop out on `pagehide`, together with the panel
    it shows (a switch to another chat in the pop out comes back) and, for the new project, whether expert mode's
    choices went along. Attached files stay behind. Minimized, the corner icon is a speech bubble instead of the
    terminal. History is not popped out (it drives the board's time travel).
  - **Agents of a session** (subagents): an `Agent`/`Task` call in the transcript becomes a slim line in the thread and a card in a
    stack in the lower left corner of the conversation (working ones first, done ones for an hour), with a popup for
    its task, result and steps; its state comes
    from `<transcript>/subagents/agent-<id>.jsonl` and `.meta.json` (task, agent type, `requestShape`
    background, `toolUseId` to match the call, `finished`): done when `finished` is set, the agent called
    `SubagentHandback` (its report, shown as the result) or its last answer ended the turn; working while it wrote in
    the last 10 minutes; else stopped. Steps are its unique tool call ids; the transcript response carries `agents`,
    `POST /api/agent/agent-steps` returns one agent's steps (its last 1 MB). What an agent hands back comes in as a
    prompt (`<agent-message from="<agent id>">`, while it works as a `queued_command` attachment, which had been shown
    as a message typed by the user): the server makes it an `agentmsg` entry (`from`, `handback`, the report without
    the hand-back frame), the page a slim line (↩ 🤖 · reported back) that opens that agent, or, for a sender that is
    not one of its agents (another session), a fold with the text. Such a prompt never becomes the session's label.
  - **Claude's questions** (AskUserQuestion): while the menu is open, Claude Code has not written the question to the
    transcript yet, so the server reads it from the session's Terminal tab (the question above the numbered options,
    their descriptions, `[ ]` for several choices, the tabs of further questions, the number of "Chat about this")
    and returns it with the transcript (`ask`, an id from the question and its options). `POST
    /api/agent/answer` checks that the same menu is on screen, then types the option's digit (one question, one
    choice; the digit picks and submits, the Return that follows goes to the empty prompt) or "Chat about this"'s
    digit, waits until the menu has closed and types the answers as one message (while the session works, Claude Code
    queues it for its next step; a session under `/goal` never gets back to its prompt by itself). When typing fails,
    the error carries the answer, and the page shows it in the panel's note. `{ recommended: true }` (👍 on the
    card) takes the options whose label says "(Recommended)" (all of them for several choices), and with further
    questions asks for its recommendation for each. **All questions of a card**: the dashboard's hook (PreToolUse,
    matcher `AskUserQuestion`) writes the call's questions to `asks/<session>.json` in the folder's inbox before the
    terminal shows the first one, and removes it with the next PostToolUse, prompt or stop. The transcript's `ask` then
    carries `all` (every question with its options) and an id from all of them (stable while the terminal moves from
    question to question); the card shows every question with its options and an own-answer field. `{ answers: [...] }`
    (one `{ choice }`, `{ choices }` or `{ text }` per question) is answered natively (`answerAll`): per question the
    screen must show it, arrow keys go from the selected line (❯) to the option, or to "Type something." followed by
    the text, and the Return that `do script` adds picks it and moves on (digits are not used: the Return after one
    would answer the next question too); several questions end at "Review your answers", where Return submits.
    Several choices per question go the "Chat about this" way. Without the hook (or with one set up before), a card
    of several questions shows only the one on screen and offers **Set up the hook**. Answered questions come from the
    transcript (the tool call and its result).
  - **Slash autocomplete** (write mode, `/` at the start of the input box): `POST /api/agent/commands` (`{ folder }`
    for a "session only" folder) returns the commands and skills the session knows: a fixed list of Claude Code's most
    important built-in ones, then from disk the custom commands (`commands/**/*.md`, a subfolder gives `dir:name`)
    and skills (`skills/*/SKILL.md`, symlinks followed, not those with `user-invocable: false`) of the folder's
    `.claude/`, of `~/.claude/`, of the enabled plugins in `plugins/installed_plugins.json` (`plugin:name`) and the
    skills synced from claude.ai (`skills/synced/<bucket>/`, as `anthropic-skills:name`); name, kind, source,
    description and `argument-hint` from the frontmatter, cached for 30 s per folder. Commands are blue, skills green.
  - **/btw** (write mode): Claude Code answers a side question in an overlay of its terminal and writes neither the
    question nor the answer anywhere (not to the transcript). `POST /api/agent/btw` types `/btw <question>` and then
    reads the screen every 0.7 s (`screenBtw`): the `/btw` line (the question, wrapped or cut with …), `✳ Answering…`
    and `Esc to close` while it answers, then the answer and `c to copy · f to fork · Esc to close` (newer versions: a footer over two lines with
    `↑/↓ to scroll · ⇧←/→ to browse · … · x to clear history ·`, read as one block by `btwFoot`; at the bottom of the screen, or while the session works right above its input box).
    When the answer is taller than the window, the `/btw` line is above the screen: a footer with `f to fork` (only
    there) still marks a finished answer, taken whole by copy. The answer is
    taken (dedented), Return closes the overlay. With `to scroll` in the footer the answer is longer than the screen:
    `btwCopy` types `c` (copy; the Return after it closes the overlay), reads it with `pbpaste` and puts the
    clipboard's text back with `pbcopy`, not when `clipboard info` lists more than text (then the visible part).
    An overlay open in the terminal without the page's lock (a /btw typed there) is an `ask` of kind `btw`, also while
    the session works (the screen read of `screenCompacting` finds it)
    (`screenBtwOpen`: question, `done`, `answer`); the `answer` action closes it (copy or Return) and adds it to the
    session's btw list, and `typeInto` closes such an overlay (`btwClose`, keeping a finished answer in the list) before it types
    anything, a new `/btw` included; while its answer is still coming it refuses. Up to 2 minutes, then failed. The questions and answers are kept in
    the server's memory per session (the last 30) and come with the transcript as `btw`; the page shows them as cards
    in the thread at their time. While the overlay is open the terminal is locked (`termLocks`): every key would go to
    the overlay (`c` copies, `f` forks), so other typing waits until it is closed. Only for sessions in macOS
    Terminal; through the hook `/btw` would arrive as a normal message, so it is refused.
  - **Esc** (write mode, in the input box, while the session works): `POST /api/agent/interrupt` sends Ctrl+C
    (`do script (ASCII character 3)`). A bare Esc cannot be scripted into Terminal: every `do script` ends with
    Return, and Esc+Return arrives in one read as Option+Return (a new line in Claude Code's input box, no
    interrupt). Ctrl+C interrupts a turn the same way, and the Return after it finds an empty prompt. Refused while
    the session waits (Claude Code then asks for a second Ctrl+C to quit), while a menu is on its screen, and within
    3 s of the last one. Otherwise Esc keeps its meaning on the page (shrink or close the panel).
  - **Permission prompts** (a command, an edit, a fetch, a read outside the working directories, also a sub-agent's):
    read from the Terminal tab the same way (`ask.kind: 'permission'`): the question line right above numbered
    options ("Do you want to …?", "Allow this read outside the working directories?"), its options, and above it up to the last
    horizontal rule what it wants to do (`title`, e.g. "Bash command · from the general-purpose agent", and `detail`:
    the command or file and Claude Code's warning; the id includes them). A confirmation without numbers ("Permanently delete …?" with "❯ No" and "Yes", footer "Esc to cancel") is read
    too (`menu: 'arrows'`, `cursor`: the selected line). An option is typed as its digit, in a menu without numbers
    as arrow keys from the selected line plus Return (then the server checks that the menu closed); an own
    answer picks a "No" option that changes no setting ("No, and ask again next time", not "…block … from now on") and, once the session is idle, types `[Declined: <title>] <your words>`.
  - **Context gauge**: the session list, the transcript and `/api/sessions/status` carry `ctx` (`used`, `window`,
    `compactions`): `used` from the last main-chain assistant message's `usage` (input + cache creation + cache read
    + output tokens) or, after a `compact_boundary`, its `postTokens`; `window` is 1M when the model id has `[1m]` or
    the transcript was ever above 400k tokens (the largest `usage` and `preTokens` of the whole transcript, read once
    in the background in 4 MB steps and then only what was added), the window it filled (200k, 400k or 1M) when
    Claude Code compacted it on its own, else `null`, with `minWindow` 400k once it was above 200k. Then the page uses
    `osd-term-view.ctxWin` (0 = Auto: 400k for Opus and Fable, 200k for the other models), never below `minWindow`. **Compact now** (from 70 %,
    while the session waits at its prompt in macOS Terminal) types `/compact`. **🗑️** at the end of the quick messages (⋯; only while writing to a session in macOS Terminal) types `/compact` too. A
    `/compact` sent from the page (typed, 🗑️ or Compact now), and for a session in macOS Terminal also a compaction
    seen on its screen ("Compacting conversation…" while it works: an auto-compaction or `/compact` typed there; the
    transcript response carries `compacting`, the tab is read at most every 3 s), starts *the press* behind the thread (a canvas in the Matrix look, Matrix rain of the conversation's characters
    in the box at the rain's speed `termView.rainSpeed`; the wait rain stays off meanwhile) until the transcript has one more `compact_boundary` (`ctx.compactions`), else until the session
    waits again, or its screen no longer shows the compaction for 12 s (or 20 minutes); a compaction on the screen
    does not start it again within 20 s after one ended; the finale flies the cube into the gauge and shows the context before → after; the bin puts on shades, runs
    under the press and is flattened (`pressEnd: 'flat'`, the default, 3.8 s) or runs off to the right (`'run'`,
    2.6 s; Settings › Write mode › While it compacts). A `compact_boundary` shows in the
    thread as a divider with the tokens before and after; the summary Claude Code adds after it is left out.
  - **⤢ Maximize** gives the chat the whole window (`Esc` restores it, a second `Esc` closes it).
  - **Reactions and quotes**: each of Claude's answers has a faint ⋯; hovering the answer (or tapping ⋯) shows a
    row where 👍 ✅ 🌿 🙏 🎉 💡 send a short answer at once ("I agree
    with this.", "Yes, go ahead with this.", …; 🌿 accepts but on a new git branch, unmerged), 🔁 asks Claude to say it again in simpler words, 📝 to summarize
    it in a few bullet points, 📊 to turn it into an overview table and 🔄 to try it again (e.g. a failed run after
    a change), and **↩ Quote** replies to that answer (select a part of it first
    to quote just that part). Claude sees no timestamps of the dashboard, so the reference it gets is the answer's
    first sentence, or the selected part, in a fixed form (`[Reaction 👍 to your message: "…"]`,
    `[Request 📝 about your message: "…"]`, `[Replying to your message: "…"]`), which it finds in its own conversation; the whole answer is not sent again. **⋯ under the input box** holds
    quick messages about no answer in particular, in groups (👀 status, ❓ blockers, 🔍 changes so far, 📍 ticket
    progress · ⏸ pause after this step, 🎯 stay on the ticket, 🧹 wrap up · 🧪 run the quality gate, ▶️ start the app cleanly and end with `App: <URL or command>`, which becomes an
    **Open the app ↗** button in the thread, next to ✓ Done and in the background list (`app` in
    `/api/sessions/status`); without that line the first `localhost`/`127.0.0.1` URL of the answer; ⏹️ stops the app, 🔃 restarts it and ends with the same line · ⇧ commit and ⬆️ commit and push, both drawn as colored
    arrow boxes — green and blue, `qkIcon` — and asking to make sure everything is up to date first), sent as they
    are and shown short in the thread. A message typed into a working terminal session is absorbed mid-turn; Claude Code keeps it as a
    `queued_command` attachment in the transcript, which the thread shows like a prompt.
    Reactions show as small badges on the answer they belong to.
- **A question box under each tab** of a change (Tasks, Proposal, Design, Spec deltas, Validation): the question
  goes to the assistant with that part as context (`[About the design of the change x: <file>] …`), the answers
  about that tab show inline, and the chat marks such messages with their context.
- **Proposed updates**: **✎ Propose update…** under a tab opens a dialog with the change, the file and its current
  content and asks what should change (with suggestions per tab; the discussion of that tab can be included);
  **Propose** (or a request in the chat) makes the assistant write the complete new version of the file in a ```` ```edit <path> ```` block. The dashboard shows it as a diff against the
  file as it is now; **Accept** writes it, **Reject** drops it. The assistant stays read-only: only Accept writes,
  only Markdown under `openspec/` (new files only below `openspec/changes/`, or a draft directly in `openspec/backlog/`), and only if the file is unchanged
  since the preview.
- **Agent…** on a ticket, with the ticket's context added automatically:
  - **Ask**: a read-only question about the ticket; "Ask about this task" next to the current task prefills one.
  - **Start session**: a new Claude Code session that works on the ticket with the ticket workflow; it opens as a
    conversation in the chat.

```sh
node server.mjs --agent                              # in the project folder, or with --project/--scan
```

**Voice input.** If Podman (or Docker) has a speech-to-text image, every text box of the panel gets a microphone.
The recording is transcribed locally in that container, never by Claude, and the text only goes into the box, so
you can check and correct it before sending. The dashboard looks for an image whose entrypoint is whisper.cpp's
`whisper-cli` with its model (`whisper-cli -m <model> …`) and checks again every minute; `--stt-image` names one.
Each recording runs in a throwaway container without network, with a read-only root and memory limits; the audio
goes in on stdin and is never written to a file. The small selector next to the microphone is the language you
speak (default: the browser's language). With a fixed language a short clip takes a few seconds (Whisper's audio
window is sized to the clip, with a floor that keeps it from repeating itself); **Auto** detects the language
first, which takes noticeably longer on a CPU.

**Rephrase.** If a local language model is available, **✨** (Rephrase) next to the microphone rewrites the draft in
the box into a clear prompt: to the point, nothing important dropped, in the language of the draft. The result is a
suggestion: **Accept** replaces the text (you can still edit it), **Reject** keeps yours. Like the transcription it
runs locally, never through Claude. Two ways to provide a model:

- `--rephrase-url=<url>`: any OpenAI-compatible server (e.g. llama.cpp's `llama-server` or Ollama, such as
  `http://127.0.0.1:11434/v1`).
- A Podman (or Docker) image whose entrypoint is an LLM adapter (`*-llm-adapter`) that speaks JSON lines on stdin
  and stdout in front of llama.cpp and takes `--model <file.gguf> --ctx <n>`. The dashboard finds such an image and a
  GGUF chat model (in a Hugging Face cache layout under `~/.cache/huggingface/hub`, or `--rephrase-models=<dir>`,
  or `--rephrase-model=<file>`), starts the container on the first request without network and with the model
  folder read-only, and ends it after 10 idle minutes. On a CPU the first request waits for the model to load.

**Local models (⚙).** The ⚙ button in the header (and next to Rephrase) opens a dialog that shows which local models
are in use and lets you choose:

- **Rephrase**: the dialog always shows the setup in use (**In use**, and the matching option with its image and
  model filled in). With **Choose automatically** (the default) the dashboard picks: the server from
  `--rephrase-url`, otherwise the first LLM container found with the largest chat model, otherwise Apple's on-device
  model. Untick it to keep the current setup as a fixed choice or change it: a *Container* (pick the image and the
  GGUF model), a *Local server* with an
  OpenAI-compatible API (e.g. Ollama at `http://127.0.0.1:11434/v1` with a model name, LM Studio or `llama-server`;
  the dashboard checks that it answers), *Apple's on-device model* (macOS 26 with Apple Intelligence; the dashboard
  builds a small Swift helper once with the Xcode command line tools; not tested yet, as no macOS 26 machine was at
  hand), or *Off*. **Test** rephrases a sample sentence; **Load now** starts a container model ahead of the first
  request.
- **Speech-to-text**: the whisper image, or off.

The choice is saved in `$XDG_STATE_HOME/openspec-dashboard/settings.json`, applies at once and overrides the
command-line options. If a model container ends while loading, the panel says why: how much memory the model needs,
how much the VM has available, and which other model container is running.

**Podman (⚙ › Podman; on the overview also the box button in the header).** Local models, speech-to-text and a containerised OpenSpec CLI all share one Podman VM on
macOS and Windows, so the second tab shows how it is doing: the VM's memory, CPU load and disk (with images and how
much of it is reclaimable), and its containers with their state and memory: the 15 used last at the top (running
ones count as in use now, never-started ones as not used), then all others by name. Containers can be started and
stopped there; the list keeps its place while it refreshes. **Restart the VM** stops it (every container in it stops) and starts it again, then
starts the containers checked as "start after restart" and checks the local models and the OpenSpec CLI again; the
dialog shows each step. Containers started with `--rm` (like the dashboard's model container) disappear when they
stop and cannot be checked. The checked containers are saved in the same `settings.json`.

**Emoji texts** (Settings › Emoji texts): own texts for the emoji shortcuts (`REACTIONS`, `REQUESTS`, `QUICK`), saved
as `texts` (emoji → text, only those that differ from the default) in the same `settings.json`. The server puts them
into the page as `<meta name="osd-texts">`; `applyTexts` sets them over `TEXT_DEFAULTS`, so a saved change applies in
that tab at once and in other tabs after a reload. `quickOf` also knows the default texts, for messages sent before.

It runs the `claude` command (Claude Code) in the project folder, so it uses Claude Code's own login and counts
towards the same plan or account as your other sessions; there is no separate key. Each question and session is
a normal Claude Code run.

**Messages to sessions started elsewhere** need a small hook in the project (once, written to the git-ignored
`.claude/settings.local.json`; sessions that are already running pick it up after a restart):

```sh
node <path-to>/tools/openspec-dashboard/agent-hook.mjs install <project>     # uninstall removes it again
```

Messages wait in an inbox outside the project (`$XDG_STATE_HOME/openspec-dashboard/inbox/`). The hook hands them
to the session after its next tool call, with your next prompt, or, when the session is about to stop, as the
reason to continue. A message for a joined session only goes to that session and reads like what you type there.
It also records a heartbeat (the session's state, its last tool, the last prompt typed there, its working folder
and the path of its transcript), so the panel shows that a session is active and can show it live: the server
reads the transcript (only files below `~/.claude/projects`, a long one from its last 2 MB on) as it grows and
shows prompts, replies, steps and errors; Claude Code's own messages (`<task-notification>` and the like) are left
out. **Keep it listening** writes `listen/<session>.json` in the inbox; while it exists, the Stop hook waits (up to
its timeout of 30 minutes, which `install` sets) for a message for that session and hands it over as the reason to
continue. A hook installed before this has a 10-second Stop timeout; the panel asks to run `install` again. Queued
messages can be cancelled until they are delivered. No hook runs while a session waits at its prompt (also right
after it started or was resumed), so a message for it waits for the next prompt typed there; listening only takes
effect at the end of its next answer. Whether a session works or waits comes from Claude Code's own record
(`~/.claude/sessions/<pid>.json`: `idle`, `busy`) when there is one, else from the hook's last event.

**Sessions started from the dashboard** run without anyone to answer permission prompts, so prompts are declined.
Allow what the ticket workflow needs (the quality gate, `openspec`, `git add`/`git commit`) in the project's
`.claude/settings.json`; edits are accepted by the default permission mode `acceptEdits`. Claude Code applies a
project's permission rules only once the folder is trusted: run `claude` in it once and accept the trust dialog
(the panel warns when it is not). Before starting, the dashboard checks that no other change has unarchived work,
that the ticket's prerequisites are done and that no other session is active; "Start anyway" overrides that.
Only one session started from the dashboard runs per project.

**Safety.** `--agent` only runs on `127.0.0.1`. Every action needs a token that is created at each start and
only handed to pages served under the dashboard's own address; requests from other origins or host names are
refused.

**Phones and tablets** (Settings › Phone & tablet, `lan` in `settings.json`, off by default): turned on, the server
also listens on the port at each of this computer's IPv4 addresses in a private range (10/8, 172.16/12,
192.168/16; checked every minute) and adds them to its own host names. A request that does not come from loopback
has to come from a private address in the subnet of the address it reached (else 403), and carry the cookie
`osd_lan` with the pairing key (else 401 with a hint); `GET /pair?k=<key>` (the QR code, encoded on the page,
byte mode, level M) sets it (`HttpOnly`, `SameSite=Lax`, 90 days). Read-only devices get the page without the
token, no `agent` events on `/events`, and only `GET` of the page, its assets, `/events`, `/api/projects`,
`/api/state`, `/api/state-at`, `/api/file`, `/api/timeline`, `/api/git/log`, `/api/git/commit` and `/api/digest`
(else 403); with `write` they get the token like a local page. Settings can only be changed from loopback; a new
key unpairs every device. Questions and the assistant cannot change files. Questions, chats and sessions are listed while the server runs
(the conversations themselves stay in Claude Code, so `claude --resume` finds them); an idle chat process ends after
20 minutes and the next message resumes the same conversation.

## OpenSpec CLI

The dashboard runs `openspec validate --all --json` and `openspec list --json` when something under `openspec/`
changed (checked every 60 seconds and after file changes), one call at a time across all projects, and shows the
result per change. A call that takes longer than two minutes is stopped and not repeated; after a failure the next
try waits 1, 2, 4 … up to 15 minutes. For each active change it also runs `openspec show <change> --json`, so the
**Validation** tab shows what was checked (every spec delta with its requirement and number of scenarios, a missing
scenario marked) next to the errors, warnings and notes. It also says what the CLI is doing, and that drafts in
`openspec/backlog/` and archived changes are not validated by it. Validation checks the structure of a change
(requirements with SHALL/MUST and at least one scenario), so it matters from the moment a change is specified. It uses `openspec` from `PATH`. If OpenSpec runs
somewhere else (a container, a wrapper script), point the dashboard at it:

```sh
node server.mjs --cli=./tools/openspec      # or: OPENSPEC_CLI=./tools/openspec node server.mjs
node server.mjs --no-cli                    # files only
```

Without a working CLI everything except the validation results still works.

## Options

| Option | Default | |
|---|---|---|
| `<dir>` or `--project=<dir>` | current directory | a folder that contains `openspec/`; repeatable |
| `--scan=<dir>` | | follow every project up to three levels below `<dir>`; repeatable |
| `--port=<n>` | `4590` (or `PORT`) | |
| `--host=<addr>` | `127.0.0.1` | use `0.0.0.0` only on a trusted network |
| `--cli=<command>` | `openspec` (or `OPENSPEC_CLI`) | bare names are looked up on `PATH` |
| `--no-cli` | | do not run the OpenSpec CLI |
| `--parking-lot=<change>` | auto-detected | |
| `--history=<file-or-dir>` | `$XDG_STATE_HOME/openspec-dashboard/<project>-<hash>.json` (`~/.local/state/…`) | activity history; a directory with several projects |
| `--no-open` | | do not open the browser (macOS) |
| `--agent` | off | the agent panel (see above) |
| `--claude=<command>` | `claude` (or `CLAUDE_CLI`) | the Claude Code command |
| `--agent-permission-mode=<mode>` | `acceptEdits` | permission mode of started sessions (`acceptEdits`, `auto`, `dontAsk`, `plan`, …) |
| `--agent-model=<model>` | Claude Code's default | model for questions and sessions, e.g. `sonnet` |
| `--agent-prompt=<file>` | built in | first message of a started session; `{change}` is replaced by the change name |
| `--stt-image=<image>` | detected (or `OPENSPEC_DASHBOARD_STT_IMAGE`) | speech-to-text image: entrypoint `whisper-cli -m <model>` |
| `--stt-language=<code>` | `auto` | language when the page sends none |
| `--no-stt` | | no voice input |
| `--rephrase-url=<url>` | | an OpenAI-compatible server for **Rephrase** |
| `--rephrase-image=<image>` | detected | an LLM adapter image for **Rephrase** |
| `--rephrase-model=<file.gguf>` | the largest chat model found | the model the adapter image loads |
| `--rephrase-models=<dir>` | | another folder to look for models in |
| `--no-rephrase` | | no **Rephrase** |

Ten styles, picked in the header: Flat, Glass, Clay, Paper, Whiteboard, Notebook and Comic (each in light and
dark), Blackboard, Matrix and Terminal (always dark). In the address, `?style=flat|glass|clay|paper|whiteboard|blackboard|notebook|matrix|terminal|comic`
and `?theme=light|dark` choose the look (otherwise the header buttons and the system setting decide),
`?view=board|backlog|charts` the view of the board, `?focus` turns on focus mode, `?panel=chat` opens the chat,
and `?snapshot` loads the data once without the live stream (useful for screenshots).

## Notes

- The history (checked-off tasks, status changes, the chart) is recorded only while the server runs; it is kept
  outside the project so nothing needs to be ignored in git.
- The "files written" signal scans the project tree every 10 seconds, skipping `.git`, `node_modules`, `target`,
  `build`, `dist` and similar folders.
- The server only serves `openspec/**/*.md` from the project and binds to `127.0.0.1` by default. Without
  `--agent` it never writes to the project or starts anything; it only reads (including `git log` for the charts).
