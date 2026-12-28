# workspace-project

The addon `workspace-project` adds the Project tier to the plugin `workspace`. Its
brainstorm skill writes a spec. Its plan skill turns the spec into a plan of blocks and opens
one issue per block. Its three agents run the tasks and review the spec and the plan. The
addon needs the plugin `workspace`. Install it with
`claude plugin install workspace-project@georgos`.

The PM, the worker and the driver are the roles that the README of the plugin `workspace`
defines.

## Agents

| Family | Agent | Model | Inputs | Runs as | Dispatched or launched by |
| --- | --- | --- | --- | --- | --- |
| Coding | `workspace-project:coder` | Sonnet | the plan path, the task number, the task section verbatim, the files it names, the invariants of the project and the commands to run | subagent | the worker, from the `Tags:` line |
| Reviewing | `workspace-project:plan-reviewer` | Sonnet, medium effort | the absolute paths of the plan and of its spec | subagent | the driver `scripts/loop.py` in print mode on a plan PR |
| Reviewing | `workspace-project:spec-reviewer` | Sonnet, medium effort | the absolute path of the spec | subagent | the brainstorm, once per written spec |

## Skills

- **`/workspace-project:brainstorm [<issue number>] [<idea> | <draft path>]`**: Turn an idea
  into a spec under `workspace-docs/specs/` and open one issue that records it. The PM or the
  root session runs it on an explicit request for a spec or a brainstorm.
- **`workspace-project:plan`**: Write the plan from the spec that the `Paths:` line names, tag
  it and open one issue per block. The worker of a plan issue runs it. The section Modes of
  `skills/plan/SKILL.md` states its three modes.

## The check of a plan

`scripts/check_plan.py <plan path>` checks the blocks and the tasks of a plan, and adds the
strict checks when the plan holds `## Orchestration`. It exits 1 with one line per defect, and
0 otherwise. With `--json`, it checks the strict state and prints the document `plan/spec`,
the seed of the monitor.

## The plan monitor

The monitor runs only when `.georgos/workspace.md` of the repository holds the line
`The plan monitor is on.`

`templates/monitor.html` is the page of one plan run. It draws the plan as a
graph of the steps, the agents and the review loops that the plan fixes before its run. It
colours each node by its status, from rows that the sessions write. The notes record every
doubt that a session or the author raised on the page and every decision given. Its source is
`assets/workspace/monitor/monitor.html`.

### The publish

The PM publishes the monitor once, at the merge of the plan PR, before
`/workspace:schedule`. Copy the template with `{{TITLE}}` replaced by the plan title. Publish
it with the Artifact tool and `capabilities: {db: {}}`. Write the artifact URL into the plan
file.

Then seed `plan/spec` with `ArtifactData`, the tool of Claude Code that reads and writes the
database of an artifact. The document is the output of
`python "<plugin root>/scripts/check_plan.py" --json <plan path>`, and no field is typed by
hand. `<plugin root>` is the installed path of `workspace-project`.

### The seed

The seed comes from `check_plan.py --json`, which checks the plan in the strict state. On a
defect it prints the defect lines and exits 1. On a plan that holds, it prints the document
`plan/spec`, which holds each task of the plan.

| Field    | Value                                                                                       |
| -------- | ------------------------------------------------------------------------------------------- |
| `title`  | the plan heading without its last word `plan`                                               |
| `plan`   | the plan path as given                                                                      |
| `blocks` | one object per block, in plan order: `name`, `issue`, `blocked_by`, `lines`, `reviews`      |
| `tasks`  | one object per task, in task order: `id`, `name`, `block`, `runner`, `effort`, `checkpoint` |

- `blocked_by` holds the block names of the `Blocked by:` line. The plan issue is not a
  block, so `blocked_by` omits it.
- `lines` holds the stage lines of the block in `## Orchestration`, in order. Each id is `t`
  and the task number.
- `reviews` always holds `code`. It holds `prose` when a task of the block declares a `.md`
  path outside `workspace-docs/plans/` or a `.html` path under `assets/`. It holds `brand`
  when a task declares a path under `assets/`. A `Read:` line declares no path.
- `effort` is null on every runner other than `coder`.

### The rows

The artifact database holds three collections, and every write uses `ArtifactData`. The
collection `plan` holds the document `spec`. The collection `tasks` holds one row per node
of the graph, and the ids are fixed. The driver launches and reviews. So the PM writes the
rows of a launch, of a review and of a merge at an exit of the driver.

| Id               | Node                    | Writer | Extra fields      |
| ---------------- | ----------------------- | ------ | ----------------- |
| `plan`           | the plan review loop    | PM     | `round`           |
| `launch-<block>` | the worker of the block | PM     | `model`, `effort` |
| `t<N>`           | a task                  | worker | none              |
| `pr-<block>`     | the PR of the block     | worker | none              |
| `review-<block>` | the PR review loop      | PM     | `round`           |
| `merge-<block>`  | the merge               | PM     | none              |
| `close`          | the milestone close     | PM     | none              |

Each row holds `status`, `started`, `closed` and `ref`. `status` is `todo`, `doing` or
`done`, and a node with no row is `todo`. `started` and `closed` are UTC times, each the
output of `date -u +%Y-%m-%dT%H:%M:%SZ` at the write. `ref` is the issue, the PR or the
commit that the row records. `round` is the number of the last review verdict.

`model` and `effort` of a launch row are the values of the `--model` and `--effort` flags of
the launch command of the worker. They differ from the `effort` of a task, which is the
effort of its `coder` runner.

A row of the collection `notes` holds `at`, `who`, `kind`, `task` and `text`. `at` is a UTC
time in the form of `started`. `who` is `session`, `reviewer`, `manager` or `author`. `kind`
is `doubt`, `decision` or `finding`. `task` is a task id such as `t3`, or empty for the whole
plan.

A session writes a note when it raises a doubt or gives a decision. A checkpoint
review that returns writes one `finding` note per finding.

The author's notes arrive from the input on the page with `who: author`. The session reads
`notes` at its next transition. This read is how a note of the author reaches the session.

### The page

The page holds the header, the graph and the notes.

- Time runs left to right. The plan node opens the graph. One lane per block follows: the
  worker node, one column per stage line, the PR node, the review node and the merge node.
  The close node follows every merge node.
- A checkpoint node follows each line that holds a task whose `checkpoint` is true. The node
  has no row. It is `done` when every task of its line is `done`. It shows the count of the
  `finding` notes whose `task` is an id of its line.
- A wire runs from the merge node of each blocking block to the worker node of the blocked
  block. A lane with no blocker starts from the plan node.
- Each node shows the status mark of its status and the word of that status, from the section
  Status marks of `assets/design/guide.md`. The icon of a node names its role. A loop whose
  `round` is 2 or more shows `round <n>`.
- The graph pans and zooms. A toggle shows Overview, where each lane folds into its worker
  node, or Agents, where the lanes open.
- Without a database the page shows one example plan of two blocks.

### The write sites

The worker and the PM write their rows from the section Monitor of the skill
`workspace-project:plan`. The PM writes the rows of a launch, of a review and of a merge at an
exit of the driver. It reads them from its summary and from the `VERDICT:` comments. A block whose plan
carries no URL escalates, per that section. A session keys its note `notes/<who>-<at>`, and
the page adds the author's under a generated id, so no two writers share a key. A document
over the 5,000 cap of the store cannot happen at one row per node.