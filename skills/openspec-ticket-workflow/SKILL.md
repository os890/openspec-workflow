---
name: openspec-ticket-workflow
description: Runs one OpenSpec change as a ticket through a spec-driven workflow with fresh agents - elaborate just in time, implement with tests, affected tests, acceptance check, diff review, independent validation of findings, Pareto fixes, docs, quality gate before main, archive and one commit. Use when starting, continuing or finishing a ticket (an OpenSpec change), when picking the next ticket from a roadmap/backlog, or when setting this workflow up in a project that uses OpenSpec.
---

# OpenSpec ticket workflow

One ticket = one OpenSpec change = one commit. You (the main agent) own the ticket and implement it. Every
check is done by a **fresh agent**: a sub-agent or new session that has not seen the implementation and gets
only the inputs named below. Never let the implementing context accept, review or validate its own work.

Terms used here:

| Term | Meaning |
|---|---|
| Quality gate | The project's single full build command (tests, coverage, linters, architecture rules, E2E). Find it in the project's agent instructions (CLAUDE.md, AGENTS.md) or `openspec/config.yaml`. |
| Affected tests | The tests that the changes since the last green run can break, found by an impact check: see **Which tests to run when**. |
| Roadmap | `openspec/roadmap.md`: ordered table of planned changes with their prerequisites. |
| Backlog | `openspec/backlog/<change>.md`: short draft proposals for changes that have not started. |
| Parking lot | An OpenSpec change (e.g. `parking-lot`) whose `tasks.md` collects deferred minors, known issues, trade-offs and revisit topics. It is never archived. |
| Pareto | Fix now what is high value and low effort; defer the rest to the right place. |

If the project does not have these yet, run **Setup** first.

## Setup (once per project)

1. Add the workflow to `openspec/config.yaml`: merge [references/config-snippet.yaml](references/config-snippet.yaml)
   and replace `<quality gate>` with the project's build command.
2. Create `openspec/roadmap.md` and one draft per planned change in `openspec/backlog/`, using
   [references/templates.md](references/templates.md).
3. Create the parking-lot change (`openspec new change parking-lot` or another name) with the parking-lot
   `tasks.md` from the templates.
4. Add one line to the project's agent instructions: "Follow the ticket workflow in `openspec/config.yaml`;
   one OpenSpec change = one ticket = one commit."
5. Set up the cleanup of build output: read [references/cleanup.md](references/cleanup.md), look at what this project's
   builds and tests leave behind and how it grows, and propose a cleanup script to the user.
6. Let the tests run through the proxy `tools/run-tests.sh`, and check the project's test script against the rules there:
   [references/test-scripts.md](references/test-scripts.md).

A project that was set up earlier may lack steps 5 and 6: offer them to the user.

## Picking the next ticket

Take the first roadmap row whose change is not archived and whose prerequisites are all archived. If the user
named a ticket, use that one and say which prerequisites are still open. A change that already exists in
`openspec/changes/` is continued, not recreated.

## Questions first

Ask as early as possible, so that the work on a milestone is only interrupted by a real blocker.

1. **Before the first change of a milestone** (or of a single ticket), go through all its open rows: backlog drafts,
   the specs and code they touch, the project's rules, and what the tickets need from outside (access, tools, consent).
   Read only: the changes themselves are still elaborated just in time.
2. **Collect** what is unclear, contradictory or the user's decision, and ask all of it together, each question with
   options and a recommendation. Add one more option to the real ones, always the last and never the recommended one:
   **"For now as recommended, review later"**. It lets the user answer quickly and think about it in the meantime (a
   question tool with at most four options leaves three real ones). What the code, the specs or the rules answer is no question. Nothing open: start.
3. **Record the answers** in the backlog drafts they belong to, so a later ticket or session does not ask again.
   For "review later", go on with the recommendation as if it had been chosen, and record it as an entry for the
   follow-up milestone too (see **Decisions to review**), with the line `Origin: your answer, for now`.
4. **Afterwards, work through.** Decide smaller points yourself in line with the rules and specs, and record each one
   (see **Decisions to review**). Stop and ask only for a real blocker:
   - you cannot go on without the user's decision, and no other ticket can be done first;
   - a wrong choice would be hard to undo (data, security, a public interface, a large rework);
   - a rule of the project or this workflow demands the user's consent.

   Then again ask everything that is open at that point in one go.

## Decisions to review

A decision you made without the user, or one they took only for now ("review later"), is a follow-up task for them: they
review it later in the OpenSpec dashboard.

- **Record it when you make it**, in `openspec/decisions/<milestone>.md` (without milestones: `<change>.md`), one entry
  per decision in the form of [references/templates.md](references/templates.md), and commit it with its ticket. The
  reason also belongs into the change's `design.md`.
- **What counts:** a choice between real alternatives that the user could want differently (behaviour, UI, data, names in
  an interface, scope, a dependency, a trade-off). Not: what the specs, the rules or the code already settle.
- **The follow-up milestone.** With the first entry, plan a milestone for the review right below the reviewed one, with
  the next free letter and exactly this title and form, in the same commit:

  ```markdown
  - **M5b "Follow-up of M5"** (no rows; planned): the review of the decisions in
    openspec/decisions/M5.md, and the tickets that come out of it.
  ```

  It has no rows until tickets come out of the review. The user decides when to work on it: never start it yourself, and
  skip its rows when you pick the next ticket.
- **The status is the user's.** Write `open` only; never accept or reject an entry yourself, and never reuse a number.
  A rework milestone continues the file of its milestone.
- **The review:** the user accepts an entry, or rejects it with an own suggestion. That starts a brainstorming in the
  dashboard, and the tickets saved from it are the entry's follow-up: rows of the follow-up milestone. Once the user
  starts it, do them like any other ticket. Everything accepted and no ticket: the milestone is `complete`. The dashboard changes the file, the backlog and the roadmap and
  commits (and merges) only a review in which everything was accepted: include what is not committed in your next commit.
- **Without the dashboard**, go through the open entries with the user when they ask for it: same choices, same result.
- Open entries do not block the hand-over of the milestone. The dashboard offers their review only after it.

## The workflow

Work through the steps in order. In the regular workflow no step and no status is skipped. The only exception: it is not
possible for this ticket or task (e.g. no docs are affected). Small, urgent, obvious or already done is no reason. Say
so, and record it below the heading of `tasks.md`: `Skipped: <step or status>: <why it is not possible>`.

Every ticket, however small, also passes every OpenSpec status, in this order. Set each one when it is true, in an edit
of its own: never two in one command, never afterwards.

| Status | Set by | Only when |
|---|---|---|
| Specified | `proposal.md`, `design.md`, spec deltas, `tasks.md` with every task open | before any code; `openspec validate <name>` passes |
| In progress | the line `Started: <date time>` below the heading of `tasks.md` | before the first code change |
| Tasks done | each task ticked on its own | its `verify:` check ran and passed; tasks may run in parallel |
| Archived | `openspec archive <name>` | every task is ticked, and steps 4 to 9 are done |

1. **Elaborate just in time.** If the change is still a backlog draft, create it (`openspec new change <name>`)
   and move the draft in as `proposal.md`. Write `design.md`, the spec deltas and `tasks.md`
   (`/openspec-continue-change` or `/openspec-ff-change`). Every task ends with `verify: <test, command or
   observable behaviour>`, as narrow as the task (one test file or filter, not the suite); spec scenarios are the
   ticket's acceptance criteria; the last task is "the affected tests are green", naming them. Run `openspec validate <name>` and fix what it reports. Design it to fit the existing structure: the
   quickest way to the ticket's goal is not the right one when it leaves the code harder to change.
2. **Implement with tests** (`/openspec-apply-change`). Set the ticket in progress first. Every task goes through its
   steps too: implement, impact check, only the affected tests, then tick it as soon as its `verify:` criterion is met
   (not when the code is written). Never tick all of them at the end.
3. **Affected tests of the ticket.** Impact check over the whole ticket; run what is not green yet for the current
   code. Red: fix and repeat what failed. Never lower a threshold, skip a check or weaken a test to get green.
4. **Acceptance check.** Stage the ticket's changes and create **the review worktree** (see below), where the agents of
   steps 4 to 6 only read. Start a fresh agent with the "Acceptance check" prompt from
   [references/agent-prompts.md](references/agent-prompts.md) (`/openspec-verify-change`, read-only) and the test output of step 3. For every
   reported gap decide by Pareto:
   - fix it now → back to step 2;
   - the implemented behaviour is the right one → record it with `/openspec-update-change` so spec and design
     describe what was built, then re-check;
   - defer → parking lot or a roadmap candidate, with the reason.
   Continue only when every scenario is satisfied with evidence or recorded as a deviation.
5. **Diff review.** If step 4 changed something, stage it and create the review worktree again. Start a fresh agent with
   the "Diff review" prompt; it reviews only the ticket's diff. If the project's workflow includes the long-term check
   (`openspec/config.yaml` or the agent instructions), start another fresh agent with the "Long-term check" prompt
   as well: does doing the change this way, now and quickly, hurt the structure and maintainability in the long
   run? The diff review looks at the lines; this check looks at the direction the change takes the code.
6. **Validate the findings.** Start another fresh agent with the "Findings validation" prompt and the raw
   findings. It confirms or rejects each finding and classifies confirmed ones as `pareto` (high value, low
   effort) or `minor`. Then remove the review worktree.
7. **Fix the pareto findings.** Route the rest:
   - changes externally visible behaviour → describe the behaviour actually built with `/openspec-update-change`
     and add the improvement as a candidate row to the roadmap;
   - belongs to a planned change → add it to that change's backlog draft;
   - pure code-quality minor → parking lot.

   And the long-term check's verdict:
   - `sound` → nothing to do;
   - `tactical` → an acceptable shortcut for now: record it in the parking lot under "Trade-offs to revisit" (what the
     sound solution would be, and when it has to be done at the latest, e.g. before a named roadmap change) and, when
     it needs a change of its own, as a roadmap candidate;
   - `harmful` → do not commit it like this: restructure it when that fits the ticket (it costs less now than later);
     when it would grow the ticket considerably, stop and ask the user (restructure now, or accept it as tactical).
8. **Docs.** Decide whether user docs, architecture docs or decision records are affected. If so, start a fresh
   docs agent, then a separate fresh diagram agent for diagrams, each with its prompt. Diagrams are validated by
   rendering them.
9. **Tests before the commit.** Affected tests of what steps 4 to 8 changed. When this commit goes to main (no
   milestone branch), run the full quality gate instead: this is its one run for the ticket. Red: back to step 7.
10. **Archive and commit.** `openspec archive <name>` (`/openspec-archive-change`), then make exactly one commit
    for the whole ticket, archive included, so the next change builds on archived specs. Follow the branch strategy
    in `openspec/config.yaml` or the agent instructions: by default on the main branch; with a branch per ticket,
    the ticket starts on a new branch named after the change and is merged once it is done; with a branch per
    milestone, its tickets are committed to the milestone's branch, merged once the milestone is done; with a branch
    per milestone reviewed on staging, see **Milestone review on staging**.

## The review worktree

The agents of steps 4 to 6 (acceptance check, diff review, long-term check, findings validation) only read. They work in
a sparse checkout in a git worktree of its own, never in the main checkout and never in a copy of the repository (a copy
takes ignored build output along, easily tens of GB each time).

- **They do not compile, run or test the project**, and install nothing. You run the affected tests (step 3) and give the
  acceptance check their output as evidence. What an agent can only settle by a run, it reports as "needs a run: <test>";
  you run it and decide.
- **You create the worktree** before step 4, with the ticket's changes staged. The temporary commit holds the staged
  state and is on no branch:

  ```sh
  rev=$(git commit-tree "$(git write-tree)" -p HEAD -m "review <change>")
  git worktree add --detach --no-checkout <dir> "$rev"   # <dir>: <project>.worktrees/review-<change>, next to the project
  git -C <dir> sparse-checkout set openspec <folders the diff touches> <folders of the architecture docs>
  git -C <dir> checkout
  ```

  There, `git diff HEAD^ HEAD` is the ticket's diff. An agent that needs more context adds the folder itself:
  `git sparse-checkout add <folder>`.
- **Changed code needs a new one:** when you fix something and have it checked again, remove the worktree, stage and
  create it again.
- **Remove it after step 6**, also when the ticket stops early: `git worktree remove --force <dir>`. At the start of a
  ticket, `git worktree list` shows no `review-*` left over from an earlier one of yours.

## Which tests to run when

The full gate runs **once, after the reviews and before the work reaches main**. Until then only affected tests run, so
nobody waits for a suite that is much broader than the change.

| When | Run |
|---|---|
| A task is done | The affected tests of the task, before the next task starts |
| The ticket's steps 3 and 9 | The affected tests of the ticket, only those not green yet for the current code |
| Work goes to main | The full quality gate, once: per ticket when tickets are committed on main, at the end of the milestone with a milestone branch, never by you with local CI (the dashboard runs it on `local-ci`) |

**The impact check**, before every test run:

1. Look at what changed since the last green run (`git diff`, plus new files).
2. Find what that can break: the changed code's own tests, its callers and users (search for the names), the spec
   scenarios it implements, and contracts across a boundary (API, schema, file format, shared UI component).
3. Pick the narrowest commands that cover this (test filter, single file, single module, single E2E spec) and say in one
   line what you run and why. Nothing can break (docs, comments, roadmap): run nothing.

- Run them once, when the task is done, not after every edit. After a red run, repeat only what failed until it is
  green, then the affected tests once.
- A change with a wide reach (shared core, build setup, dependency update, test infrastructure) may need a whole module's
  suite. Say why; it is still not the full gate.
- Unsure whether something is affected: include that test, not the whole suite.
- Do not run a suite again to be sure, and do not run the full gate between tasks or tickets.
- If the project has only one command for everything, look for the filters of the tools it calls (e.g. `cargo test <name>`,
  `vitest run <file>`, `mvn -pl <module> -Dtest=<Class> test`).
- This holds for every project, also one set up earlier: where its `openspec/config.yaml` or agent instructions say that
  the gate is green in steps 3 and 9 or as the last task, read "the affected tests are green" (the older wording of this
  workflow), and offer the user to update it. Only a rule that explicitly wants the full gate for every ticket stays.

## Milestones

A milestone groups roadmap rows into one deliverable. The OpenSpec dashboard reads its entry under `## Milestones` in
`openspec/roadmap.md`, so keep this form exactly:

```markdown
- **M3 "Import modes"** (44–53, 48a; in progress): what the milestone delivers; the summary may wrap onto
  indented lines.
```

- **The header:** the id, the title in double quotes, then the parentheses. Inside them come the rows first: a range
  (`44–53`), a single row (`57`), or rows with a letter (`48a`). After a `;` comes the status: `planned`,
  `in progress`, `in review`, `rework` or `complete`. Nothing else goes into the parentheses: dates, who planned
  it, why it was reopened and similar notes go into the summary after the colon.
- **Ids:** `M1`, `M2` and so on. A follow-up milestone planned later between two others gets a letter (`M3b`). A
  rework milestone after a review gets a number after a dot (`M3c.1`, `M3c.2`).
- **Rows:** a row added later gets a letter after the row it follows (`48a`). It belongs to the milestone whose range
  holds its number, unless another milestone names it in its parentheses. Never renumber rows.
- **Status:** keep it current. It is `in progress` when the first ticket starts, `in review` when the milestone is
  merged into staging for its review (review strategy only), and `complete` when it is done (with local CI: when it
  is in main).
- **Disk space at the start:** before the first ticket, record how much the project takes, unless it is recorded already
  (the dashboard does it, too); the commands are in [references/cleanup.md](references/cleanup.md#the-disk-check).
- **Disk space at the end:** once the milestone is in main and the cleanup ran, compare. Over the limit (10 GB, or `warnGb`)
  something leaves far too much behind: the dashboard warns on its overview; without it, tell the user and offer to look
  for the cause as a bugfix. Never only delete it.
- **The end of a milestone:** its last row is archived and the full quality gate is green, run once now (with local CI: the targeted
  checks of its tickets; the full gate runs on local-ci, see **Local CI**). Triage the parking lot then:
  FIX-NOW items are done inside the milestone, the rest stay or become roadmap candidates. A closing row
  (`close-milestone-<id>`) is optional.
- **Reopening:** add the new rows with letters, set the status back to `in progress`, and say why in the summary.
- **Task numbers** in `tasks.md` are unique within a change. A task added later takes the next free number in its
  group (`7.2`), never a number that is already there.

## Milestone review on staging

This section applies when the project's branch strategy is "a branch per milestone, reviewed on staging"
(`openspec/config.yaml` or the agent instructions). A developer reviews every milestone in the OpenSpec dashboard
before it reaches main.

1. **Start.** Every milestone starts only when the user starts it, for example with ▶ in the dashboard. Create the
   branch `milestone/<id in lower case>` (for example `milestone/m3c`) from `staging`. If `staging` does not exist
   yet, create it from main first. Each ticket is one commit on the milestone branch.
2. **Hand it over for review.** When the last row is archived and the full quality gate, run once now, is green (with
   local CI: the targeted checks):
   - triage the parking lot;
   - go through `openspec/decisions/<id>.md`: every entry still says what was built, and none is missing;
   - set the milestone's status to `in review` and commit;
   - merge the branch into staging with exactly this message:
     `git merge --no-ff milestone/<id> -m 'Milestone <id> "<title>" → staging'`. The dashboard finds the milestone
     by this message.

   Never merge into main yourself: the developer reviews staging against main in the dashboard, and the dashboard
   merges it when they approve.
3. **Changes requested.** The dashboard writes the reviewer's reason and their comments on files and lines into one
   file (`.git/openspec-dashboard/reviews/<id>-<n>.md`) and hands it to a session. That session plans a rework
   milestone:
   - its id is `<id>.<n>` and its title "Rework of <id>", with status `rework`;
   - its rows are labelled with letters after the last row of the reworked milestone, and the milestone names them in
     its parentheses, for example `(57a; rework)`. Usually one row is enough; use one per independent point;
   - each row gets a backlog draft that quotes the feedback verbatim, every comment with its reference `[n]` and its
     place (file, line);
   - it gets the branch `milestone/<id>.<n>` from staging. Its first commit copies the feedback file to
     `openspec/reviews/<id>.md`, appended if that file exists.

   Then do the rows with the ticket workflow and hand the rework milestone over as in step 2, with the message
   `Milestone <id>.<n> "Rework of <id>" → staging`. The next review covers everything on staging, the rework
   included.
4. **Approved.** The dashboard merges the reviewed commit of staging into main as a merge commit (with local CI: into
   `local-ci`, and main follows when its full gate is green). The review record goes into `openspec/reviews/<id>.md`
   in that commit. The next session sets the status of the approved milestones to `complete` once they are in main.
   A staging branch that brings only `.md` files in `openspec/` needs no review: the dashboard approves it by itself.

When several lines of work run in parallel (worktrees), each line has its own staging branch `staging-<name>`. The
review works the same way per staging branch.

## Parallel milestones (worktrees)

While one milestone is in progress, the OpenSpec dashboard can start another one in parallel. ▶ on the second
milestone runs a collision check first: open prerequisites, specs, files and areas the two lines share. The
developer sees the causes, then either picks another milestone or accepts the merge risk. The dashboard then creates
the worktree `<project>.worktrees/<id>` on the branch `milestone/<id>` from main (from `local-ci` with local CI), and
starts the session there. The
goal is that the two lines never touch the same code, so they merge without conflicts.

1. **First step: the collision check, before any change.** Compare what the rows of your milestone will change
   (files, specs, areas) with what the other lines changed so far and still plan:
   - what they changed so far: their branches against main, and their uncommitted files;
   - what they still plan: their backlog drafts and changes.

   When you find a possible collision, stop and ask the developer. Name each cause: the file or spec, and why the
   merge would be hard. Offer two choices:
   - pause this milestone: stop here, and the worktree stays;
   - continue and accept the merge risk.

   Causes the developer already accepted in the dashboard (the prompt lists them) need no second question.
2. **While working:**
   - in `openspec/roadmap.md`, change only the entry and the rows of your own milestone (and its follow-up milestone);
   - add parking-lot items at the end of its list;
   - never edit a change of another milestone.
3. **Hand it over.** When the last row is archived (with local CI: read `local-ci` for `main` in this step):
   - merge main into `milestone/<id>`, resolve the conflicts in the worktree, then run the full quality gate once (with
     local CI: the targeted checks of what the merge touches);
   - create the line's staging branch: `git switch -c staging-<id> main`, or `git switch staging-<id>` when it
     exists;
   - merge with exactly this message: `git merge --no-ff milestone/<id> -m 'Milestone <id> "<title>" → staging-<id>'`.

   The developer reviews `staging-<id>` against main in the dashboard, which merges it into main once approved. This
   holds without the review strategy too: the review of a parallel line is where it reaches main. A rework after
   requested changes branches from `staging-<id>` in the same worktree and goes back into it.
4. **Afterwards.** Once the work is in main, the dashboard removes the worktree by itself (one made by hand, too, when its review was approved
   there), as soon as it is clean, no session is open in it and nothing runs from it; it can be removed there before that. Removing it also deletes the merged branches `milestone/<id>` and `staging-<id>`.

## Local CI (the full gate on local-ci)

This section applies when `openspec/config.yaml` has a `localCi` block; the OpenSpec dashboard runs it:

```yaml
localCi:
  precheck: <compiles everything, quickly>    # optional, runs first
  gate: <the full quality gate>
  requires: <tools a build Mac needs>          # optional, e.g. cargo pnpm podman
  parallel: false                              # optional: two runs at once, one of them on a build Mac
```

- **Before the review:** a milestone runs the targeted checks of its tickets, not the full gate. Hand it over once its
  last row is archived and they are green. Never run the full gate yourself to be sure: it runs on local-ci.
  One exception: a milestone that changes the gate's script runs it completely once before the handover
  ([references/test-scripts.md](references/test-scripts.md)).
- **After the approval:** the dashboard merges the reviewed staging into `local-ci` and queues a run of that revision:
  in a worktree of its own (`<project>.worktrees/local-ci`), one run after the other, the precheck first. Green:
  exactly that revision goes into main. Every approved revision gets its own run, except one
  that changes only `.md` files and yaml files in `openspec/`: it goes into main at once. Meanwhile the sessions go on.
- **Red:** the revisions after it are held. 🛠 Fix on the board creates the worktree of the fix milestone `<id>.<n>`
  "Gate fix of <id>" on `milestone/<id>.<n>`, from local-ci's tip, and hands it to a session with the failure report.
  The fix of a red fix goes on in the same worktree: the folder keeps its name, the branch and the milestone are new.
  Plan it like a rework milestone (status `rework`, rows with letters after the last row of `<id>`, a backlog draft
  that quotes the failure), fix it with the ticket workflow, and hand it over into `staging-<id>.<n>` (from
  `local-ci`) with `Milestone <id>.<n> "Gate fix of <id>" → staging-<id>.<n>`. Its approval releases what was held:
  one run checks everything together.
- **The same failure twice** gets no second fix milestone: a red run whose failures are all known is linked to the
  open one, and a run that shows a known failure is stopped early.
- **A conflict** between a staging branch and local-ci (the approval refuses it): merge local-ci into the milestone
  branch, resolve it in its worktree, run the targeted checks and merge into the staging branch again.
- **Never** merge into `local-ci` or main yourself.
- **Remote:** with ☁ Remote on, runs go to a build Mac (the dashboard's offload), and run here when none answers (the
  board warns). When the board says a build Mac lacks a tool of `requires`, set it up on that machine over ssh with
  the user's own login, after asking the user what to install (the offload key cannot install anything). On a Mac paired
  through the node app use `offload.mjs topic <name> '<title>' -- '<commands>'` instead: its user accepts it there.
- **The gate goes through the proxy** `tools/run-tests.sh` ([references/test-scripts.md](references/test-scripts.md)).
- **The gate must stand two runs at once** (two runs, or a run next to a session's checks): no fixed image or
  container names, volumes, networks, ports or paths outside the checkout; derive them from the checkout folder or
  from `OPENSPEC_CI_SLOT`. Every run has `OPENSPEC_LOCAL_CI=1`, `OPENSPEC_CI_RUN`, `OPENSPEC_CI_SLOT` (`local` or
  `remote`), `OPENSPEC_CI_REV` and a `TMPDIR` of its own.

## Rules

- One change, one ticket, one commit; never archive a change in a later commit than its code.
- Ask questions together before a milestone starts; interrupt it later only for a real blocker.
- Create changes just in time; future work stays a short draft in the backlog.
- Fresh agents get only what their prompt lists, never your reasoning or conclusions.
- Behaviour changes go through the spec; never silently implement something different from a scenario.
- The parking lot is never archived. At every milestone, triage it and promote items to real changes early.
- Never lower a quality-gate threshold.
- Between tasks and tickets, run only the tests the changes can affect; the full gate runs once, before main.

## Messages from the OpenSpec dashboard

If the user follows the session in the OpenSpec dashboard, some messages come in a fixed form: reactions and
requests about one of your answers (`[Reaction 👍 to your message: "…"]`, `[Request 📝 about your message: "…"]`),
quotes (`[Replying to your message: "…"]`) and quick messages (👀 status, ⏸ pause after this step, 🧪 run the
quality gate, ▶️ / ⏹️ / 🔃 start, stop or restart the app, …). What each one means is in [references/dashboard-messages.md](references/dashboard-messages.md).
Answer such a message briefly at the next sensible point and continue, unless it asks you to stop or wait.

## Report

At the end of a ticket, report in a few lines: the change name and commit, the acceptance result (scenarios
satisfied / deviations recorded), how many decisions wait for the user's review, findings fixed / deferred and where they went, docs touched, and the next
ticket the roadmap allows.
