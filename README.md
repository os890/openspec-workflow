<img src="tools/openspec-dashboard/logo.svg" alt="" width="72" align="right">

# OpenSpec ticket workflow

A reusable way to build software ticket by ticket with [OpenSpec](https://github.com/Fission-AI/OpenSpec) and
AI coding agents, from a draft in the backlog to an archived change and one commit. It does not depend on a
language, build tool or agent product: the **quality gate** is your project's full build, and a **fresh agent**
is any new session or sub-agent that has not seen the implementation.

**[▶ Watch the intro video of the dashboard](https://os890.github.io/project-tutorials/#openspec-dashboard)** (6 minutes, with subtitles)

![The OpenSpec dashboard: the board of a project's changes, with the chat about the project next to it](docs/images/dashboard-chat.png)

![Writing to a Claude Code session from the dashboard, in terminal colors: green code falls behind the conversation while the answer is on its way and stops when it is done](docs/images/dashboard-terminal-rain.webp)

*Writing to a running Claude Code session from the dashboard. The falling code only shows up during longer runs:
when an answer takes more than 30 seconds (adjustable, or off), it runs until the answer is in. The animation is
shortened.*

![Charts from the git history of a demo project: cumulative flow, burn-up with a forecast, cycle times and the critical path](docs/images/dashboard-charts.png)

*Ten styles out of the box, most of them light and dark: from Flat and Glass to Paper, Blackboard or a
green-screen Terminal. Two of them, Whiteboard and Notebook (click for the [styles](docs/user-guide.md#styles) in the user guide):*

<p>
<a href="docs/user-guide.md#styles"><img src="docs/images/style-whiteboard-light.png" alt="The Whiteboard style (light)" width="49%"></a>
<a href="docs/user-guide.md#styles"><img src="docs/images/style-notebook-light.png" alt="The Notebook style (light)" width="49%"></a>
</p>

The repository contains:

- the workflow as diagrams ([Mermaid](diagrams/openspec-workflow.mmd), horizontal in
  [Mermaid](diagrams/openspec-workflow-horizontal.mmd) and [PlantUML](diagrams/openspec-workflow-horizontal-plantuml.puml),
  each rendered to SVG and PNG), and the dashboard's build Macs as diagrams
  ([overview](diagrams/build-macs-overview.mmd) for articles and slides, [concept](diagrams/build-macs-concept.mmd), [data flow](diagrams/build-macs-dataflow.mmd),
  [setup](diagrams/build-macs-setup.mmd); rendered to SVG and PNG as well),
- an agent skill, [`openspec-ticket-workflow`](skills/openspec-ticket-workflow/SKILL.md), that runs a ticket
  through the workflow and sets it up in a new project, and a second one,
  [`openspec-dashboard`](skills/openspec-dashboard/SKILL.md), that starts, sets up and explains the dashboard.
- [`openspec-dashboard`](tools/openspec-dashboard/README.md), a live local dashboard to follow the progress of the
  changes while agents work on them, with a backlog, charts from the git history and a chat with Claude Code
  (see [below](#the-dashboard)).
- two sample OpenSpec contexts, [`examples/todo-app`](examples/todo-app) and
  [`examples/habit-tracker`](examples/habit-tracker), a [demo project with four weeks of history](examples/demo-history)
  to try the charts, and a short [user guide](docs/user-guide.md) with screenshots.

New here? Start with the [user guide](docs/user-guide.md).

## The workflow

```mermaid
%%{init: {"flowchart": {"subGraphTitleMargin": {"top": 4, "bottom": 10}}}}%%
flowchart TD
    %% Spec-driven ticket workflow with OpenSpec and AI agents (setup-independent)

    subgraph PLAN["Plan"]
        RM[("Roadmap<br/>order and dependencies")]
        BL[("Backlog<br/>draft proposals")]
        RM --- BL
    end

    BL ==>|"next ticket,<br/>prerequisites done"| SP

    subgraph SPECIFY["Specify"]
        SP["Turn the draft into a change, just in time<br/>design · spec deltas with scenarios<br/>tasks with acceptance criteria"]
    end

    subgraph BUILD["Build"]
        IM["Implement with tests<br/>tick each task once verified"]
        QG1{"Affected tests<br/>only what the change can break"}
    end

    subgraph ACCEPT["Accept"]
        AC{{"Acceptance check<br/>fresh agent, read-only<br/>every scenario and criterion has evidence"}}
        UP["Update spec and design<br/>to the accepted behaviour"]
    end

    subgraph REVIEW["Review"]
        RV{{"Review the diff<br/>fresh agent"}}
        VA{{"Validate the findings<br/>another fresh agent"}}
        FX["Fix high-value, low-effort findings"]
    end

    subgraph DOCUMENT["Document"]
        DO{{"Docs and diagrams<br/>fresh agents, only if affected"}}
        QG2{"Affected tests<br/>full quality gate once, before main"}
    end

    subgraph CLOSE["Close"]
        AR["Archive the change<br/>one ticket = one commit"]
    end

    SPECS[("Living specs<br/>source of truth for the next change")]
    PL[("Parking lot<br/>deferred minors, known issues")]

    SP --> IM --> QG1
    QG1 -- red --> IM
    QG1 -- green --> AC
    AC -- "gap: fix now" --> IM
    AC -- "deviation: accept" --> UP --> AC
    AC -- done --> RV --> VA --> FX --> DO --> QG2
    QG2 -- red --> FX
    QG2 -- green --> AR
    AR ==> SPECS
    AR ==>|"next ticket"| BL

    FX -. "behaviour change:<br/>follow-up on the roadmap" .-> RM
    FX -. "minor" .-> PL
    AC -. "rest, by Pareto" .-> PL
    PL -. "triage every milestone" .-> BL

    classDef store fill:#eef0f7,stroke:#8d91aa,color:#23253f
    classDef step fill:#ffffff,stroke:#4f57d6,color:#23253f
    classDef gate fill:#fdf1e1,stroke:#e0861a,color:#23253f
    classDef agent fill:#ebecfc,stroke:#4f57d6,color:#23253f,stroke-dasharray:4 3
    classDef done fill:#e3f5ec,stroke:#1f9d68,color:#23253f
    class RM,BL,SPECS,PL store
    class SP,IM,UP,FX step
    class QG1,QG2 gate
    class AC,RV,VA,DO agent
    class AR done
    style PLAN fill:#f7f8fc,stroke:#c9cce0,color:#23253f
    style SPECIFY fill:#fbfbfe,stroke:#c9cce0,color:#23253f
    style BUILD fill:#fbfbfe,stroke:#c9cce0,color:#23253f
    style ACCEPT fill:#fbfbfe,stroke:#c9cce0,color:#23253f
    style REVIEW fill:#fbfbfe,stroke:#c9cce0,color:#23253f
    style DOCUMENT fill:#fbfbfe,stroke:#c9cce0,color:#23253f
    style CLOSE fill:#fbfbfe,stroke:#c9cce0,color:#23253f
```

Legend: rectangles are steps, diamonds are gates, dashed hexagons are fresh agents, cylinders carry work from one
ticket to the next. Dotted arrows show where deferred findings go.

Horizontal versions for slides and wide pages:
[Mermaid SVG](diagrams/openspec-workflow-horizontal.svg) ·
[Mermaid PNG](diagrams/openspec-workflow-horizontal.png) ·
[PlantUML SVG](diagrams/openspec-workflow-horizontal-plantuml.svg) ·
[PlantUML PNG](diagrams/openspec-workflow-horizontal-plantuml.png)

## Principles

- **One ticket = one OpenSpec change = one commit.** The change is archived in the commit that completes it, so
  the next change always builds on up-to-date specs.
- **Just in time.** Future work waits as short draft proposals in a backlog, ordered by a roadmap. Design, spec
  deltas and tasks are written when a ticket starts, with what earlier tickets taught you.
- **Every task says how it is verified.** Spec scenarios are the acceptance criteria; each task names its test,
  command or observable behaviour (`verify: …`).
- **Checks are done by fresh agents.** The agent that wrote the code does not accept, review or validate it.
  Review findings are confirmed by another agent before anyone acts on them.
- **Review agents only read.** They get a sparse checkout in a git worktree and neither build nor run the project; the
  implementing agent runs the tests and hands over the output.
- **Pareto.** Fix what is high value and low effort now. A behaviour change becomes a spec update plus a
  follow-up on the roadmap; minors go to a parking lot that is triaged at every milestone.
- **Only affected tests while working.** Each task runs the tests its changes can break; the full gate runs once,
  after the reviews and before main.
- **The gate never gets weaker.** No threshold is lowered to make a ticket pass.

## Steps and their OpenSpec support

| # | Phase | Step | OpenSpec |
|---|---|---|---|
| 1 | Specify | Create the change from its backlog draft; write design, spec deltas, tasks with `verify:` | `openspec new change`, `/openspec-continue-change`, `/openspec-ff-change`, `openspec validate` |
| 2 | Build | Implement with tests, tick each task once verified | `/openspec-apply-change` |
| 3 | Build | The tests the ticket can affect | your build |
| 4 | Accept | Fresh agent checks every scenario and task criterion against evidence; deviations are recorded | `/openspec-verify-change`, `/openspec-update-change` |
| 5 | Review | Fresh agent reviews the ticket's diff only; optionally another fresh agent checks whether the quick way hurts the structure and maintainability in the long run | any agent |
| 6 | Review | Another fresh agent confirms or rejects each finding, classifies pareto / minor | any agent |
| 7 | Review | Fix pareto findings; route the rest to spec + roadmap, backlog draft or parking lot; a tactical shortcut goes to the parking lot as a trade-off, a harmful one is restructured or decided by the user | `/openspec-update-change` |
| 8 | Document | Fresh docs agent and diagram agent, only if docs are affected | any agent |
| 9 | Document | Affected tests again; the full quality gate once, before the work reaches main | your build |
| 10 | Close | Archive the change and commit the ticket | `openspec archive`, `/openspec-archive-change` |

The slash commands are the agent skills that `openspec init` installs; names can differ between OpenSpec versions
and tools.

## Using the skills

Copy the skills into a project (or into your user-level skills directory):

```sh
cp -r skills/openspec-ticket-workflow <project>/.claude/skills/      # Claude Code, per project
cp -r skills/openspec-ticket-workflow ~/.claude/skills/              # Claude Code, all projects
cp -r skills/openspec-dashboard ~/.claude/skills/                    # the dashboard skill, the same way
```

Other agents that read [Agent Skills](https://agentskills.io) (`SKILL.md` with YAML front matter) can use the same
folder, e.g. under `.agents/skills/`.

Then ask the agent to set the workflow up ("set up the OpenSpec ticket workflow") or to run the next ticket. The
skill's references hold the pieces it uses:

- [config-snippet.yaml](skills/openspec-ticket-workflow/references/config-snippet.yaml): rules and guidance for
  `openspec/config.yaml`,
- [agent-prompts.md](skills/openspec-ticket-workflow/references/agent-prompts.md): prompts for the fresh agents
  (acceptance check, diff review, long-term check, findings validation, docs, diagrams),
- [cleanup.md](skills/openspec-ticket-workflow/references/cleanup.md): a cleanup script for what builds leave behind,
- [templates.md](skills/openspec-ticket-workflow/references/templates.md): roadmap, backlog draft, idea and parking
  lot,
- [dashboard-messages.md](skills/openspec-ticket-workflow/references/dashboard-messages.md): what the reactions,
  requests, quotes and quick messages from the dashboard mean, so a session handles them the same way every time.

The [`openspec-dashboard`](skills/openspec-dashboard/SKILL.md) skill lets an agent start the dashboard for one or
more projects ("show me the OpenSpec dashboard"), install it as an app, connect a running session or find out why
something does not work; it points to the tool in this repository (`tools/openspec-dashboard/`).

## The dashboard

A live, local dashboard for following agents (or a team) through the tickets: one Node script and one HTML page,
no dependencies, no build, no install.

```sh
cd <your project>
node <path-to>/tools/openspec-dashboard/server.mjs          # add --agent to talk to Claude Code from it
```

![OpenSpec dashboard on the todo-app sample](docs/images/dashboard-overview.png)

**See where the work is**

- **Live from the files.** The status comes from `openspec/` itself, not from a tracker that drifts: the change being
  worked on, its current task with the `verify:` criterion, and when a file was last written. Updates within a second.
- **Board, backlog and focus.** A board in six columns, and a backlog per milestone like in an issue tracker. Reorder
  tickets by drag and drop; the dashboard rewrites the roadmap and keeps every dependency right.
- **Charts from the git history.** Cumulative flow, a burn-up with a forecast, the age of open work, the cycle time of
  every change (and what the sessions did meanwhile), and the critical path. They cover the whole project, not just the
  time the dashboard ran.
- **Git history** with a graph of the branches, and a way **back in time**: the whole page as it was at any commit.
- **Several projects** in a live overview that shows which one needs you, with a daily digest. Done ones can be archived.

**Work with Claude Code** (`--agent`; your local `claude` with its own login, no API key)

- **Chat** with an assistant that reads the project, and **edit the specs from a conversation**: Claude proposes the
  updated file, you see a diff and accept or reject it.
- **From idea to ticket.** Brainstorm an idea: Claude asks, challenges and checks the roadmap for overlaps, and the ticket
  is saved only if you agree. **Start a new project** the same way, or **onboard** an existing one.
- **Hand over** a ticket or a whole milestone to a session with one click.
- **Join the sessions in your terminal**: follow them live, answer their questions and permission prompts, write to them,
  put long ones into the background. Quick replies and messages (👍 🔁 📝 👀 🧪 …) save typing.

**Milestones in a team** (optional)

- **Review on staging**: all changes against main side by side, with comments on lines. **Approve** merges into main,
  **Request changes** hands the comments to a session for a rework.
- **Parallel milestones** in git worktrees, after a check whether they would collide.
- **Local CI**: the full quality gate runs after the approval, while the next milestone goes on.

**At home on your computer**

- **Ten styles**, from Flat and Glass to Clay, Paper, Blackboard or a green-screen Terminal.
- **An app of its own** in the Dock or the application menu, and on your phone or tablet in the same Wi-Fi.
- **Voice input and rephrasing** with local models; nothing of it goes to the cloud.
- **Builds on other Macs** in the LAN, so the one you work on stays fast. After a yes there, sessions can also do other
  work on them for a limited time, e.g. run containers.

![Brainstorming an idea in the chat, next to the backlog with its ideas](docs/images/dashboard-brainstorm.png)

Details: the [user guide](docs/user-guide.md) and the dashboard [README](tools/openspec-dashboard/README.md).

## Rendering the diagrams

The diagrams render in containers, so neither Node nor Java is needed:

```sh
./render-diagrams.sh
```

It uses `ghcr.io/mermaid-js/mermaid-cli/mermaid-cli` and `docker.io/plantuml/plantuml` with podman
(override with `MERMAID_IMAGE` / `PLANTUML_IMAGE`).

## License

[Apache License 2.0](LICENSE)
