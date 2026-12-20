---
name: brainstorm
description: >
  Use when the author asks for a spec or a brainstorm, in any words, or invokes
  /workspace-project:brainstorm. Turns an idea into a design through dialogue with the author, and
  always ends in one spec committed at workspace-docs/specs/ and one issue that records it. An issue
  brainstormed again records the further round. Never fires on a conversation that has not asked, on
  a Trivial task or on a Bug task. Writes no code, invokes no implementation skill, runs no plan.
  Runs in the PM session or the root session only.
user-invocable: true
argument-hint: "[<issue number>] [<idea> | <draft path>]"
allowed-tools: Read, Grep, Glob, Bash, Write, Edit, Skill, Agent, AskUserQuestion, mcp__workspace-desktop__brainstorm_progress
---

# Brainstorm

An idea becomes a design that `workspace-project:spec-reviewer` reads. The design becomes the spec, and one issue
records it. The spec is the input of planning, and planning opens its own issue. For this
reason, this stage settles every doubt it can settle and asks the author every doubt it cannot.
A band above the prompt shows how fully the idea is specified, from the record the tool
`brainstorm_progress` keeps.

Every question to the author goes through `AskUserQuestion`: a doubt of classification or a missing fact. Batch the questions
that the next step needs, at most four per call, multiple choice when the options are enumerable. A
question blocks the design: ask it when the design cannot continue without its answer, and
continue only after the answer lands. A brainstorm runs as many rounds as the design needs.

## Progress

The tool `brainstorm_progress` records how fully the idea is specified, and the band above the
prompt draws the record. When the session lists the tool, call it at two moments: after each
`AskUserQuestion` round, and before the turn ends. Each call sends the whole record that the
input schema of the tool names.

The percent is your judgment of the share of the spec that the dialogue has settled. It is 100%
only when no point is open and the spec is on disk. A percent lower than the last one is
allowed, because the author can reopen a settled point.

A draft is the spec file at its final path, written before 100%. Write one only when the author
asks for it, in any words. Its frontmatter carries `progress: P` beside `status: draft`.

Its body holds the settled sections of the Step 5 template, in the order of the template. A last
section `## Open` lists the open points and the next one. A section not yet settled is absent. A draft is not committed. Another conversation resumes the brainstorm
from it, through Step 1.

A call with `done` true under 100% records that the author abandons the brainstorm, and clears
the band.

## Checklist

Complete the steps in order. Each step uses the answers of the step before it.

### Step 1: Framing

Read the issue, when one exists: `gh issue view <N> --json title,body,comments`. The `Goal:`
comes from it. When it names a spec in `Paths:`, this run is a further round. Read the spec and
the comments of the earlier rounds, and revise that spec instead of writing a new one. Read the project state the goal touches: the files, the recent commits
(`git log --oneline -20 -- <paths>`), the open issues that overlap.

Call `brainstorm_progress` only when the session lists the tool
`mcp__workspace-desktop__brainstorm_progress`. Without it, skip this call and each later call of
the tool, and continue the brainstorm. Call it after the reads and before any question.

When the argument names a draft by its path, read it first. `settled` are the points that its
sections fix, `open` and `next` come from its `## Open` section, and `percent` from its
frontmatter. When the spec that the issue names in `Paths:` carries `progress: 100`, the
round reopens it. Report the percent that you judge, under 100, with the reopened points in
`open`. With neither, report 0%, the title of the idea, an empty `settled`, and the open
points that the reads raised.

Assess the scope before any question. When the request holds several independent
subsystems, decide the decomposition and state it in chat: the pieces, how they relate, the
order. Each piece gets its own brainstorm and its own spec. Continue this brainstorm on the
first piece of the order.

In GeorgOS, load `georgos-os:self-modify` with the Skill tool before Step 2 when the design is a self-modification or a system migration.
Its standards bind the design. Its migration tier fixes the three sections of a migration spec.

### Step 2: Resolve, then ask

Settle every doubt that something you can read answers: the commits, the working files, the
vault through `query`, the rules and the defaults of `.claude/rules/`. Record each settled
doubt as an assumption, with its source, in the design.

Ask the author only a question that meets both conditions:

- its answer is external: no file, commit, rule or vault page holds it
- its answer changes a named section of the design

The goals, the deliverable, the constraints and the success criteria are what the questions
are for. A question about something the stack or a rule already fixes is a wasted turn. A new
doubt that an answer raises is asked in the next round.

### Step 3: Approaches

Weigh two or three approaches with their costs and gains and pick one. Apply
`.claude/rules/00-stance.md` to each: remove every component whose need is speculative, and
prefer the simplest mechanism that does the task reliably. Write each rejected alternative
with its reason into `## Assumptions` of the design. One approach is enough when the
alternatives are strawmen: say so in `## Assumptions` instead of inventing them.

### Step 4: The design

Present the design in sections, ordered from the whole to the parts. Each section opens with
two lines:

```
Goal: <what is the desired final state when issue is solved>
Constraints: <environment-specific constraints>
```

Design for isolation. Each unit has one purpose, an interface you can state without its
internals, and dependencies you can name. In an existing codebase, follow its patterns.
Include a refactor only where the current structure blocks this goal, and nowhere else.

A system migration settles its three parts in their order. First the output, with the author.
Then the input, from the list that `mechanical-scanner` returns under M3 of the skill.
Then the map. A design that is not a migration carries none of the three.

No section is submitted for approval. A doubt that a section raises is asked as Step 2 states,
in the same round as the doubts of the sections after it. The design is complete when every
section has its two lines and no question is open. Step 5 writes it then, in one pass.
A draft before that is the one of the section Progress.

### Step 5: Review

Write the whole design to `workspace-docs/specs/YYYY-MM-DD-<topic>-design.md`. Its frontmatter carries
`progress: 100` beside `status: draft`, and a draft loses its `## Open` section.
Call `brainstorm_progress` at 100% after the write. The plan skill reads these sections by name:

```markdown
---
status: draft
progress: <P>
---

# <Spec title>

**Goal:** <one sentence for the whole spec>

## Global constraints

<one line each, exact values: version floors, dependency limits, naming, platform>

## Files

<every file the design reads, creates or modifies>

## Assumptions

<each settled doubt, with its source>

<for a system migration only, these three sections, in this order:>

## Output

<the final state, settled with the author>

## Input

<the live files the migration touches, one numbered element each>

## Map

<one numbered entry per input element: its destination and what changes in it>

<the design sections of Step 4>
```

In GeorgOS, run the check of S4 of that skill on the spec, with the spec path as its one path.
The check skips the `## Input` and `## Map` sections, so each hit lies outside them: fix it in the spec.
An exit 2 names a malformed list: report it to the author and stop.

Dispatch `workspace-project:spec-reviewer` once, with the spec path. It reads the spec with no
context of the conversation and returns what it could not follow and what it judges wrong. Fix each finding inline, or drop it
with a one-line reason in chat. Do not dispatch it a second time on the same draft.

After you fix or drop the last finding, commit the spec on the default branch, because the
plan session reads it from its own branch. Ask the author no approval. Then record it on the issue:

- No issue yet: open one with `Goal:` (the spec's goal sentence) and `Paths:` (the spec path).
- A further round: comment on the issue with the sections the round changed and the commit of
  the revised spec.

After the issue is recorded, call `brainstorm_progress` a last time with `done` true. The band
clears.

The skill ends at the issue. The plan issue opens when planning starts, not here.

## What this skill never does

- It never writes code, scaffolds a project, or invokes an implementation skill.
- It never runs `workspace-project:plan` and never opens a plan issue.
- It never writes a spec while a question that a section depends on is unanswered,
  except a draft the author asks for.
- It never asks a question in plain chat text.
