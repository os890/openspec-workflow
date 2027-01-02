---
name: openspec-dashboard
description: Starts, sets up and explains the OpenSpec dashboard - a live local web page for the progress of OpenSpec changes (board, roadmap, backlog, charts, git history) with optional Claude Code features (chat, sessions on tickets, onboarding projects, joining and writing to sessions running in a terminal). Use when the user wants to see or follow the progress of OpenSpec work, start or stop the dashboard, add or onboard projects, install it as an app, connect a running Claude Code session to it, set up or use a build Mac (also for containers there), or when something in it does not work.
---

# OpenSpec dashboard

A zero-dependency Node script (`tools/openspec-dashboard/server.mjs`, Node 20 or newer) and one HTML page. It reads
each project's `openspec/` folder (roadmap, backlog, changes, archive), updates the page within a second of every
file change and never changes a project unless the user asks for it in the page. Find the tool in this repository
(`tools/openspec-dashboard/`) or ask the user where their copy is; below, `<dash>` stands for that folder.

## Start it

| Goal | Command |
|---|---|
| The project in the current folder | `node <dash>/server.mjs` |
| Several projects, with an overview | `node <dash>/server.mjs ~/code/app ~/code/api` |
| Every project below a folder | `node <dash>/server.mjs --scan=~/code` |
| With the Claude Code features | add `--agent` (needs the `claude` command and its login) |

Useful options: `--port=4590` (the default), `--cli=<command>` for the OpenSpec CLI if `openspec` is not on the PATH
(`--no-cli` without it), `--no-open` to not open the browser, `--host=127.0.0.1` (keep it local). It opens
`http://127.0.0.1:<port>/`. Before starting, check whether one already runs:
`curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4590/api/projects` (200: it runs; open it instead).
Run it in the background (`nohup … &`) so the session can go on; stop it with its process.

**As an app** (macOS: Launchpad and Dock; Linux: application menu), opening in a window of its own:
`node <dash>/launcher.mjs install -- <the server options>` (`--port=`, `--name=`, `--tab` for a browser tab).
`launcher.mjs stop` ends a dashboard it started, `launcher.mjs uninstall` removes the app. Run `install` again
after changing the options. For an icon of its own in the Dock, the user installs the page as a web app (Chrome:
Install in the address bar; Safari: File › Add to Dock); add `--service` to `install` so the dashboard runs from
login on and the pinned web app always finds it (macOS LaunchAgent, Linux systemd user service); with the web app
installed, `install --service --no-app` keeps only the service, without a second app in Launchpad.

Without extra setup it also has: a daily digest on the overview (what moved since the previous working day, what
is stuck, what is next), and in the git history (⎇) a double-click on a commit or a branch shows the whole board as
it was there. With `--agent`, ☰ › On a phone or tablet pairs devices in the same network by QR code (off by
default, read-only unless allowed, private addresses in the computer's subnet only).

## With `--agent`

Everything runs the user's local Claude Code (`claude -p`, their subscription), only on 127.0.0.1, and every
action needs a per-start token that only the served page knows. Tell the user before the first session:

- A started session cannot answer permission prompts: the workflow's commands (the quality gate, `openspec`,
  `git add`/`git commit`) must be allowed in the project's `.claude/settings.json`.
- Claude Code ignores a project's permission rules until the folder is trusted: run `claude` there once and
  accept the trust dialog (a trusted parent folder does not count).

What it adds: a chat about the project (read-only), sessions on tickets, new tickets and ideas, onboarding of
folders with a `CLAUDE.md`/`AGENTS.md` (overview › Onboard more projects), new projects from a brainstorm (with an
expert mode for quality gates, docs, diagrams, containers, branches, version control and license), the milestone
review on staging (a developer reviews a finished milestone's diff, comments on lines and files, and approves it,
then the dashboard merges it into main, or requests changes, which become a rework milestone), local CI (with a
`localCi:` block in `openspec/config.yaml`, an approval goes into `local-ci`, the full gate runs there in a worktree, here
or on a build Mac, a green revision goes into main and a red one gets a fix milestone), parallel milestones in git
worktrees (▶ while another milestone is in progress, after a collision check), and the
**terminal sessions** button (`>_`): every running Claude Code session, followed live; in macOS Terminal the
dashboard can type messages into it (no setup), **＋ New session** opens a new Terminal window with Claude Code in
the project and joins it, a gauge shows how full each session's context is and two sessions can run side by
side; elsewhere writing needs the hook:
`node <dash>/agent-hook.mjs install <project>` (then restart that session). Messages from the dashboard reach a
session in fixed forms; the ticket workflow skill explains them (`openspec-ticket-workflow`,
`references/dashboard-messages.md`).

Also with `--agent`; point the user to the chapter of the user guide (`docs/user-guide.md`) for the details:

| The user wants to | Where |
|---|---|
| review what sessions decided on their own | **Review…** above the board or in the backlog (`openspec/decisions/<milestone>.md`): accept, or reject and brainstorm. Never set the status for them |
| see the limits of their Claude plan, tokens per day | the gauge on the overview, ☰ › Usage… on a project's page |
| keep the Mac awake while sessions work | the cup on the overview, ☰ › Keep the Mac awake |
| move a project folder with its worktrees | **Move…** on its card (close its sessions first) |
| put a project aside | **Archive** or **Unfollow** on its card |

Without `--agent`: the load of the computer (CPU, memory, network) sits next to the project list; the pulse icon shows
and hides it.

**Builds on other Macs** (macOS, ☰ › Builds on other Macs): builds and tests of every project run on another Mac in the
LAN while it answers, and here when it does not. Two ways: **Create the setup bundle…** for a permanent build Mac, or
**Create the node app…** for one that helps now and then (started there by hand, then **Pair…** and compare the code). What
has to happen on the other Mac is the user's part: its yes, its password, comparing the code or the fingerprint.
`node <dash>/offload.mjs doctor` says what is wrong, `status` shows everything, `on` and `off` switch it.

**Other work on a paired build Mac** (one that runs the node app): when the user wants something done there that is no
build, e.g. build images or run containers with Podman, ask for a topic with `offload.mjs` (next to `server.mjs`):
`topic-open <name> '<title>' '<what it does>'` waits up to half an hour for the yes there (run it in the background and
tell the user) and prints an id; then `topic-put <name> <id> <file>`, `topic-run <name> <id> -- '<commands>'`, as often as
needed. Say in the text everything you are going to do, and stay within it. Remove only your own containers and images.
Ask the user before `topic-close`: a closed topic needs a new yes, even when time is left.

Optional local models (Podman or Docker): speech-to-text (a whisper.cpp image) and rephrasing (a container with an
LLM, or an OpenAI-compatible URL); the page's ⚙ Settings (in the ☰ menu) picks them.

## What it expects in a project

The formats of the ticket workflow (`openspec-ticket-workflow` skill, `references/templates.md`): `tasks.md` with
check boxes and `verify:` criteria, `openspec/roadmap.md` with ordered rows and milestones, drafts in
`openspec/backlog/`, an optional parking-lot change. Without a roadmap it still shows the changes and their tasks.

The project's tests run through a proxy, `tools/run-tests.sh`, the only script the dashboard has to know: it prints when
the tests start and end (chart "Cycle time per change"), when they print nothing for minutes, and the result. The
`openspec-ticket-workflow` skill has it, with the rules for test scripts (`references/test-scripts.md`). Offer it when you
onboard or set up a project, or when its test times are missing. Without it only the times that known test runners print
are found.

## Where its state lives

Outside the projects, in `$XDG_STATE_HOME/openspec-dashboard/` (default `~/.local/state/openspec-dashboard/`): the
recorded history per project, `settings.json` (local models, the file manager for the folder button), the
discovery list and onboarded projects (`discovery.json`), archived and unfollowed projects (`projects.json`), the
hook's inbox, and attachments of new-project brainstorms. Browser-side choices (style, theme, chat size, the
write-mode look, the background list) are kept in the browser.
The milestone review and the parallel milestones keep theirs in the repository's git directory, shared by its
worktrees and not versioned: `openspec-dashboard/review.json` (draft comments, decisions), `reviews/` (the feedback
of requested changes), `parallel.json` (the worktree lines) and `ci.json` with `ci/` (the local CI runs, logs and
failure reports).

## When something does not work

- **The port is taken**: another dashboard (check `/api/projects`) or another program; pick `--port=`.
- **"openspec CLI error" in the header**: the CLI is missing or fails; pass `--cli=<command>` or `--no-cli`.
- **A project is missing**: it needs an `openspec/` folder; `--scan` looks three levels deep. Archived or unfollowed
  projects are listed below the overview.
- **No Chat / no terminal button**: start with `--agent`; the `claude` command must be on the PATH (or
  `--claude=<command>`).
- **A phone or tablet cannot open it**: turn it on in Settings › Phone & tablet, pair the device with the QR
  code, and use the same Wi-Fi (only devices in the computer's subnet, on private addresses, are answered); a
  firewall may have to allow incoming connections for node.
- **A new session does not show up**: the new Terminal window may ask whether you trust the folder (once per
  folder); on Linux set the terminal in Settings › General if none is found.
- **The context gauge shows the wrong maximum** (e.g. 400k for a 1M session): until a session has been larger than
  that, the window comes from Settings › Write mode › Context window (Auto: 400k for Opus and Fable, 200k for the
  others).
- **A terminal session is not listed**: it must still run; sessions are found in `~/.claude/sessions` and their
  transcripts in `~/.claude/projects`.
- **Writing to a session does nothing**: in macOS Terminal, macOS may ask once whether the dashboard may control
  Terminal; run as a service, that question can stay hidden: allow it in System Settings › Privacy & Security ›
  Automation. Elsewhere set up the hook and restart the session. While the session asks something (a permission, a
  choice), the dashboard does not type, since Return would answer it.
- **Details**: the user guide (`docs/user-guide.md`) and `<dash>/README.md` cover every feature and endpoint.
