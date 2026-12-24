# Templates

## openspec/roadmap.md

```markdown
# Roadmap

One OpenSpec change per row, in implementation order. A change exists only as a draft in `openspec/backlog/`
until its work starts. "Depends on" lists hard prerequisites (row numbers); numbers in parentheses are soft.

| Order | Change | Area | Depends on | Goal |
|---|---|---|---|---|
| 1 | `setup-foundation` | platform | — | Build skeleton with all quality gates enforced. |
| 2 | `add-first-feature` | <area> | 1 | First complete vertical slice. |

## Milestones

- **M0 "Walking skeleton"** (1–2; in progress): the build, its gates and one complete vertical slice.

## Candidates (not yet planned)

- <improvements found during tickets, with the ticket that found them>
```

A milestone's header stays on one line: `- **<id> "<title>"** (<rows>; <status>): <summary>`. The rows are a range
(`3–8`), a single row (`9`) or rows with a letter (`4a`; after `4z` comes `4za`, ranges like `4za–4zc`). The status is
one of `planned`, `in progress`, `in review`, `rework` or `complete`. Notes go into the summary, which may wrap onto indented lines. A rework milestone after a
review on staging names its rows: `- **M2.1 "Rework of M2"** (8a; rework): the review feedback of <date>.`

## openspec/backlog/&lt;change&gt;.md

```markdown
# Proposal

## Why

<The problem or opportunity, in two or three sentences.>

## What Changes

- <Capabilities added or changed, at the level a reviewer can check.>

Out of scope: <what this change deliberately does not do, and which change does it instead>.

## Capabilities

### New Capabilities
- `<area>/<capability>`: <one line>
```

An **idea** (not planned yet, no roadmap row) is a backlog draft that starts with two marker lines, then the
proposal as far as it is known:

```markdown
> **Idea**: needs refinement before it is planned.
> Goal: <one line>
```

## openspec/decisions/&lt;milestone&gt;.md

Decisions a session made without the user, and answers the user gave only for now, for their review. One field per line; a long value wraps onto lines indented
by two spaces.

```markdown
# Decisions to review: M5 "Whisper transcription"

## D1: What happens to a recording when the transcription fails?

- Status: open
- Ticket: `add-whisper-transcription`
- Decided: it stays in memory until the window closes, with a Retry button.
- Why: the spec only says that nothing is written to disk.
- Alternatives: discard it at once; ask the user every time.
- Changing it later: small, one dialog and its test.
```

An answer "For now as recommended, review later" gets one more line after the ticket: `- Origin: your answer, for now`; the
alternatives are the other options of the question.

The status is `open`, `accepted` or `rejected`; the dashboard sets it, adds `Reviewed: <date>`, and for a rejected one
`Suggestion: <the user's idea>` and `Follow-up: <the tickets>`.

## Parking lot: openspec/changes/&lt;parking-lot&gt;/tasks.md

```markdown
# Tasks

Parking lot for deferred items. It is never archived; triage it at every milestone.
Format of an item:
`- [ ] <group>.<n> [<kind>] <what> — origin: <ticket/commit>; done when: <criterion>`
with kind one of `review-minor`, `known-issue`, `trade-off`, `revisit`.

## 1. Review minors

## 2. Known issues

## 3. Trade-offs to revisit
```
