# Workspace rules

`workspace:init` of the workspace plugin writes this file, and overwrites it on a rerun. A rule of the project goes into another file of `.claude/rules/`.

## The tiers

| Tier | Shape | Process |
| --- | --- | --- |
| **Trivial** | one concern · no new behavior · ask is unambiguous · at most 50 changed lines | **None.** Do it inline. No brainstorming, no spec, no plan. A change of 3 files or more takes one review of its diff before the commit. |
| **Bug** | Something is broken, cause unknown | Reproduce, find the cause, fix. No spec. |
| **Feature** | New behavior, or more than 50 changed lines, or requirements genuinely ambiguous | A design in the conversation. `workspace-project:brainstorm` runs only on an explicit request for a spec or a brainstorm, in any words, or on `/workspace-project:brainstorm`. Three sentences are a correct design. |
| **Project** | ≥4 tasks, or work will cross a compaction / session boundary | Full path: spec file → plan issue → block issues. |

## The fields of an issue

Above Trivial, the work is a GitHub issue: `Goal:`, `Check:`, `Context:` (3 lines at most),
`Paths:` (input files only), `Migration: none | <spec path>#map, entries <n>, <m>`, `Blocked by:` and `Priority:`.
Its type is a label. An issue carries `Migration:` only when it executes map entries.

## The contacts

A run above Trivial reaches the author at five contacts and at no other point:

1. the goal definition, in the scoping conversation or the brainstorm,
2. a stop that the brief names,
3. a catastrophic act,
4. a critical doubt, as `agents/pm.md` of the plugin defines it,
5. the end report.

The brief is the issue that a run resolves, with its comments. Three acts are catastrophic. They
are a history rewrite in a repository of another owner, the deletion of a repository, and a
change that makes a repository public.
