---
name: plan
description: >
  Use when a plan issue names a committed spec, or when the author asks to rework part of an existing plan.
  Write mode turns the spec into a plan at workspace-docs/plans/, self reviews it, opens the PR and stops for the PM's review.
  Orchestrate mode, after an approve verdict, orchestrates the plan and opens one issue per block.
  Rework mode edits only the blocks the change reaches, and syncs their issues after orchestration.
  Writes no code and no file other than the plan, and never launches a block.
user-invocable: true
argument-hint: '[<issue number> | <plan path> "<change>"]'
allowed-tools: Read, Grep, Glob, Bash, Write, Edit, Agent
---

# Plan

The input is a plan issue and the spec it names. The output is one plan file, one open issue
per block, and one PR. A fresh session that reads only the plan, its block issue and GitHub
can execute a block without the context of this session.

## The plan issue

The PM opens the plan issue with its `Goal:`, its `Paths:` and `Check: none`. Before its first
commit, the plan session sets the body of its issue to this form with `gh issue edit`. When the
skill loads, Claude Code writes the installed path of the skill in place of
`${CLAUDE_PLUGIN_ROOT}`. So the `Check:` line of the issue names the script by its full path:

```
Goal: The plan of <spec title> is written and tagged, and one issue per block is open.
Check: python "${CLAUDE_PLUGIN_ROOT}/scripts/check_plan.py" workspace-docs/plans/<date>-<topic>.md
Context: <at most 3 lines>
Paths: workspace-docs/specs/<date>-<topic>-design.md
Blocked by: none
Priority: 2
```

The session writes the plan with this skill, opens the PR and stops. The driver reviews the plan
PR with the form `plan`, and on its `approve` it sends the session `plan approved, orchestrate`.
The session orchestrates, opens the block issues and stops, and the driver reviews the PR again.
Section `## Step 4: Orchestration` states the order of the blocks, and the PM opens no block
issue by hand. The PM merges the plan PR in the state `ready` and asks the author nothing.

## Modes

The state read at start picks one of three modes, tested in this order. A verdict is a PR
comment on the PR of this branch that opens with `VERDICT:`. It is pending when its comment
is newer than the HEAD commit of the branch. Compare instants, never strings: the epoch of
the newest such comment,
`gh pr view --json comments --jq '[.comments[] | select(.body | startswith("VERDICT:"))] | last | .createdAt | fromdateiso8601'`,
against `git log -1 --format=%ct HEAD`. A push after a verdict marks it handled. No other
marker exists.

1. **Write.** `Paths:` names a spec and no plan exists on the branch. Steps 1 to 3 on the
   whole plan, then the write handoff of step 5. No block issue, no `## Orchestration`
   section, and no `Tags:` line yet.
2. **Orchestrate.** The plan exists, has no `## Orchestration` section, and the pending
   verdict is `approve`. Steps 4 and 5.
3. **Rework.** A plan plus a change: the argument, or a pending verdict of `changes`. Every
   step runs on the reach of the change only. The reach is the blocks and tasks the change
   edits, plus every task whose `Consumes:` names something they produce. A `changes`
   verdict before orchestration reworks the plan, commits, pushes and stops as in write
   mode. After orchestration, rework also runs steps 4 and 5 on the reach, which syncs the
   block issues. Each step below marks what differs in rework.

No pending verdict and no argument, or a pending `approve` on a plan that has `## Orchestration`: nothing to do, one line in chat, stop.

Complete the steps of the mode in order. Each step uses the output of the step before it.

## Step 1: Framing

1. Read the issue. The number is the argument, or the `N` of the `Resolve issue #N` prompt.
   Take `Goal:`, `Context:` and `Paths:`. Refuse the issue when `Paths:` names no spec, or a
   spec that does not exist on the branch. A refusal is one comment that names the missing
   input, plus the label `status:escalated`. Stop after it.

   Rework: read the plan, the change, and the spec in the plan header. Then list the reach.
   A block whose issue is closed, or has an open PR, is frozen. A change that reaches a
   frozen block stops here and reports which blocks are frozen.

2. Read the spec in full. Read every file that the spec names under `## Files`. Never guess a
   path.
3. Check the scope. When the spec covers more than one independent subsystem, stop. Comment
   on the issue with one proposed spec per subsystem, each producing testable software on its
   own, and label it `status:escalated`. Rework: skip.
4. Map the files. List every file to create or modify, with one responsibility each. Split by
   responsibility, not by technical layer. Split a file only when the plan already modifies it
   and it is too large. The map sets the boundaries of the blocks and the tasks. For each file
   to modify, record which tracked files import it, and which existing tests exercise those
   importers. Rework: map only the files of the reach.
5. Copy the global constraints. Copy each line of the spec's `## Global constraints`
   verbatim. Every block inherits them. Rework: keep them, unless the change edits one.

## Step 2: Writing

The runner decides nothing. The plan closes every design choice, names every test and every file, and names each doc a task must read. It carries no code.
The plan carries the file map, the interfaces with exact names and types, the test
assertions, and the orchestration. It carries no expected tool output. Save the plan at
`workspace-docs/plans/YYYY-MM-DD-<topic>.md`.

Rework: edit the plan in place. Never renumber an existing task: append a new task at the
end of the numbering, and leave a removed task's heading with `Removed: <one line why>` in
place of its body. Issues, tags and the orchestration lines cite task numbers.

### The header

```markdown
# <Spec title> plan

**Spec:** workspace-docs/specs/<date>-<topic>-design.md
**Issue:** #<N>
**Goal:** <one sentence copied from the spec>

## Global constraints

<constraints>
```

### The blocks

A block becomes one issue and one worktree. It holds 2 to 8 tasks. A block of one task is
legal only when its files overlap no other block. It then carries the line
`One task: <reason>` between the block heading and its first task.

```markdown
## Block <name>

Type: <feature | bug | structure>
Goal: <one sentence that holds when the block merged>
Check: <a command that exits 0 when the goal holds, or none>
Context: <at most 3 lines on why the block exists>
Migration: none | <spec path>#map, entries <n>, <m>
```

When the spec has a `## Map` section, assign each map entry to exactly one block, the block that executes it.
That block carries `Migration:` with its own entries.
A block that executes no entry carries `Migration: none` when the plan issue carries a `Migration:` line, and no line otherwise.

Step 4 adds `Blocked by:` and `Priority:`. Write neither here.

### The tasks

```markdown
### Task N: <title>

**Files:**

- Create: `exact/path`
- Modify: `exact/path:123-145`
- Test: `tests/exact/path`

**Interfaces:**

- Consumes: <exact names from earlier tasks, or none>
- Produces: <exact names that later tasks use, or none>

- [ ] **Action 1: Write the failing test**

<the assertions, one line each, in words or as `assert` lines with the exact names of `Interfaces:`>

- [ ] **Action 2: Run the test and see it fail**

Run: `pytest tests/path/test.py::test_specific_behavior -v`

- [ ] **Action 3: Implement**

<the behavior in words: the functions, the signatures and the edge cases>

- [ ] **Action 4: Run the test and see it pass**

Run: `<command>`
```

#### Rules for a task:

- A task is the smallest unit that a reviewer could reject while approving its neighbor.
- Setup, configuration and documentation belong to the task whose deliverable needs them.
- Every task has a `**Files:**` list with at least one path.
- Every task has an `**Interfaces:**` block with exact names and types.
- An action takes 2 to 5 minutes.
- A task without code (a rule, a page, a configuration) replaces the test with a command
  that proves the edit: a grep, a `test -f`, a `Check:`.
- Number tasks from 1 without a gap, in plan order, across the whole plan.
- The worker commits once per task. No action commits.

## Step 3: Review

Self review. Run these four checks against the spec and fix each finding inline. There is no
second round.

- Coverage: every requirement of the spec maps to a task. Add a task for each one that does
  not.
- Placeholders: no TBD, TODO, or "like Task N" remains.
- Consistency: names and types in later tasks match the `Produces:` of earlier tasks.
- Fields: every block carries `Type:`, `Goal:`, `Check:` and `Context:`.

Rework: the self review runs on the reach. Consistency also runs across its border, both
ways.

The driver of the PM reviews the plan PR through `workspace-project:plan-reviewer`.

## Step 4: Orchestration

The orchestration section decides the order of execution at two levels. Rework: recompute
only the blocks of the reach, and every block whose `Blocked by:` names one of them.

### Between blocks

Under each block, add:

```markdown
Blocked by: plan issue | <block name>, <block name>
Priority: 1 | 2
```

Every block is blocked by the plan issue. When two blocks share a file, the later one is
blocked by the earlier one. The scheduler sees no files, so an unrecorded overlap becomes a
merge conflict. `Priority:` is 1 when another block waits on this block, and 2 otherwise.

### Inside a block

Append one section at the end of the plan. It opens with the run rule, verbatim. Then each
line is one stage. Tasks on one line run in parallel, and the lines run in sequence.

```markdown
## Orchestration

Run the lines of a block in order. A line of one task: one runner. A line of several:
one runner per task, in one message. `runner=self`: inline. Compare each return with the
task's expected outputs, then commit once per task.

When a line holds a `checkpoint=yes`
task, dispatch one reviewer for the line after its commits, never one per task. Use one
`workspace:code-reviewer` on the diff since the last checkpoint, with every task of that range quoted.
Fix every finding before the next line.

### Block <name>

1
2, 3
4
```

Tasks on one line share no file, because parallel runners write into one worktree. A task
that consumes the output of another task goes on a later line.

### Per task

Under each task heading, add:

```markdown
Tags: block=<name> runner=<coder | <name> | self> checkpoint=<yes | no> [effort=<low | medium | high>]
```

| The task                                                                             | Runner            |
| ------------------------------------------------------------------------------------ | ----------------- |
| edits a file                                                                         | `coder` |
| is one that an agent under `.claude/agents/<name>.md` of the project is built for    | `<name>`          |
| needs earlier outputs of the block that cost more to reread than the task            | `self`            |

When two rows hold, the later row wins. `coder` is the default. For the tag `coder`, the worker
dispatches the agent `workspace-project:coder`.

`effort=` is present exactly when the runner is `coder`. It is `low` when the task quotes
every edit. It is `medium` when the task states the behavior and the coder writes the code.
It is `high` when the task writes a failing test first and names no implementation line. `medium` is the default.

`checkpoint=yes` when at least two of the three predicates hold. The plan writer decides them from the predicates below.

- **Radius.** The task edits a file another tracked file imports, or changes a signature, a config key, or a schema a caller reads.
- **Span.** The task declares 3 or more files.
- **Irreversibility.** The task writes outside the working tree, rewrites git history, or edits a file another region reads: `region.yml`, `.claude/rules/`, a settings file, a hook.

Radius does not count when an existing test exercises every importer that the file map
recorded, and that test runs in the task's actions.

## Step 5: Handoff

Write: commit the plan, push, and open the PR that closes the plan issue. Its body opens
with `Closes #<N>` and says `Awaiting plan review`. Stop.

Orchestrate:

1. Open one issue per block in dependency order, so each block's blockers already have
   numbers. The label is the block's `Type:`. The body:

   ```
   Goal: <block Goal:>
   Check: <block Check:>
   Context: <block Context:>
   Paths: workspace-docs/plans/<file>.md#block-<name>, <spec path>
   Migration: <block Migration:>
   Blocked by: #<plan issue>, #<resolved block issues>
   Priority: <block Priority:>
   ```

   A block with no `Migration:` line gives a body with no such line.

2. After each create, write `Issue: #<number>` into the block, so a rerun creates only the
   missing issues.
3. Commit the plan, push, post one PR comment that lists the block issues, and stop.

Rework: a block of the reach that has an `Issue:` gets `gh issue edit` with its new body. A
new block opens its issue as in item 1. A removed block closes its issue with a comment
that names the change. The commit message names the change. The PR comment lists the issues
the rework created, edited or closed.

Write no handoff summary.

## Monitor

This section applies only when `.georgos/workspace.md` of the repository holds the line
`The plan monitor is on.` Without that line, no session publishes a monitor or writes a row.
The monitor is the page of section The plan monitor of the README of `workspace-project`.

### The publish

When the merged PR closes a plan issue, the PM publishes the monitor per that README section.
The PM writes its URL into the plan file on the default branch. Publish the monitor before you
run `/workspace:schedule`, so no block launches before the monitor exists.

### The rows of the PM

The PM writes the rows of the monitor of each plan through `ArtifactData`, per that README
section. Its rows of the collection `tasks` have fixed ids. `<block>` is the name of the block
in the plan. The driver launches and reviews. So the PM writes the rows of a launch, of a
review and of a merge at each exit of the driver. It reads them from the summary of the driver
and from the `VERDICT:` comments of the PR.

| Row | Written at | Fields |
| --- | --- | --- |
| `plan` | the publish of the monitor | `status: done`. `round`, the round of the last `VERDICT:` comment on the plan PR. `ref`, the plan PR |
| `launch-<block>` | the first exit of the driver after the launch of the worker of the block | `status: done`. `model` and `effort`, the model and the effort that the summary of the driver names for the launch. `ref`, the block issue |
| `review-<block>` | each exit of the driver after a verdict on the PR of the block | `round`, the round of the verdict. `status: doing` on `changes`, and `status: done` on `approve`. `ref`, the PR |
| `merge-<block>` | the merge of the PR of the block | `status: done`. `ref`, the PR |
| `close` | the close of the milestone | `status: done`. `ref`, the milestone |

`started` is the time of the first write of a row, and `closed` is the time of the write that
sets `done`. Each time the PM decides, it also writes a `notes/<id>` row with `who: manager`,
`kind: decision`.

### The rows of the worker

The worker writes the rows of the monitor whose URL the plan that `Paths:` names carries,
through `ArtifactData`, per that README section. Its rows of the collection `tasks` are
`t<N>`, one per task of the block, and `pr-<block>`. `N` is the number of the task in the
plan. `<block>` is the block name in the `#block-<name>` anchor of `Paths:`.

The worker writes `tasks/t<N>` with status `doing` at task start. At the task commit, it writes the row with
status `done` and the commit ref. When the PR opens, it writes `tasks/pr-<block>` with status
`done` and the PR ref.

When the worker raises a doubt, it also writes a `notes/<id>` row with `who: session`,
`kind: doubt`. For each finding of a checkpoint return, it writes one `finding` row with
`who: reviewer`. Its `task` is the id of the task that the finding names, or the id of the
first task of the reviewed line. Every `started`, `closed` and `at` value is the output of
`date -u +%Y-%m-%dT%H:%M:%SZ` run at the moment of the write.

A block issue whose plan carries no monitor URL means that the merge skipped the publish. A
missing URL is a doubt that fails the Irreversibility predicate. The worker comments it, runs
`gh issue edit <N> --add-label status:escalated`, and stops. The PM publishes the monitor,
writes the URL and relaunches the worker. On an issue with no plan, the worker writes no row.
Its record is the issue, the checkpoint returns and the doubts as comments, and the commits on
the branch.

## Never

- Run no program of the repository, no test, no plugin validation and no probe. The gh and git commands of the mode pick and of the handoff are the only commands of a plan session. The section Monitor binds the PM and the worker of a block, and its commands are theirs.
- Write any file other than the plan, in the worktree, under `tmp/`, or anywhere else.
- Launch a block, or continue from planning into execution.
- In rework, edit a frozen block, or renumber a task.
