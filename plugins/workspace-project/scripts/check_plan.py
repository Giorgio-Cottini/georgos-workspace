"""Check a plan in the format of the plan skill, in either of its two states.

The rule: the presence of the `## Orchestration` section selects the strict state.

Both states check that the plan holds at least one `## Block <name>` section and at least one
`### Task N:` heading, that every task sits under a block, that task numbers run from 1
without a gap, and that every block holds 2 to 8 tasks, or one task and a `One task: <reason>`
line. Both states also check that every block carries `Type:`, `Goal:`, `Check:` and
`Context:`. The fields and the reason count only between the block heading and its first task.

The strict state also checks that the first line under each task heading is a Tags: line
whose block= names the block that holds the task, that every block carries an Issue: line,
and that the `## Orchestration` section has one `### Block <name>` subsection per block whose
stage lines list each task of that block exactly once. It also checks the runner of each
Tags: line: `self`, `coder`, or `<name>` with a file `.claude/agents/<name>.md` under the
project root, the nearest ancestor directory of the plan that holds `.claude`. A runner that
holds `:` or `/` is never looked up. Without a project root only the first two pass. A defect
line reads `task N: runner X is not an agent`. A task whose runner is `coder` carries
`effort=` with `low`, `medium` or `high`, and no other runner carries it. The two defect
lines read `task N: runner coder needs effort=` and `task N: effort= on runner X`.

Neither state checks Blocked by: or Priority:. Exit 1 with one line per defect, 0 otherwise.
Fenced code is skipped.

The flag `--json` checks the plan in the strict state. On a defect it prints the defect lines
and exits 1, as without the flag, and a plan without a `## Orchestration` section adds the
line `--json: no ## Orchestration section`. On a plan that holds it prints one JSON object
and nothing else, the document `plan/spec` with the keys `title`, `plan`, `blocks` and
`tasks`. Two rules decide its values. An item of a `**Files:**` list declares a path unless
its label is `Read`, so a block gains the review `prose` for a declared `.md` path outside
`workspace-docs/plans/` or a declared `.html` path under `assets/`, and the review `brand`
for a declared path under `assets/`. The
`blocked_by` of a block holds each item of its `Blocked by:` line that names a block of the
plan, so an item such as `plan issue` is left out.

Usage: python check_plan.py [--json] <plan path>
"""

# stdlib
import json
import re
import sys
from pathlib import Path

BLOCK_RE = re.compile(r"^## Block (\S+)\s*$")
TASK_RE = re.compile(r"^### Task (\d+):(.*)$")
TAGS_RE = re.compile(
    r"^Tags: block=(\S+) runner=(\S+) checkpoint=(yes|no)(?: effort=(low|medium|high))?\s*$"
)
ISSUE_RE = re.compile(r"^Issue: #(\d+)\s*$")
BLOCKED_RE = re.compile(r"^Blocked by: (.*)$")
FILES_RE = re.compile(r"`([^`]*)`")
LINE_RANGE_RE = re.compile(r":\d+(-\d+)?$")
FIELD_RE = re.compile(r"^(Type|Goal|Check|Context): \S")
REASON_RE = re.compile(r"^One task: \S")
FIELDS = ("Type", "Goal", "Check", "Context")
MAX_TASKS = 8
ORCH_BLOCK_RE = re.compile(r"^### Block (\S+)\s*$")
STAGE_RE = re.compile(r"^\d+(\s*,\s*\d+)*\s*$")
FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})")
PACKAGE_RUNNERS = ("self", "coder")


# ------------------------------------------------------------------------------------
# unfenced: yield (index, line) for each line outside fenced code
def unfenced(lines):
    """Skip fenced code, so a markdown sample inside a task never reads as structure."""
    fence = None
    for i, line in enumerate(lines):
        m = FENCE_RE.match(line)
        if fence is None:
            if m:
                fence = m.group(1)
                continue
            yield i, line
        elif m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence):
            if not line.strip().strip(fence[0]):
                fence = None


# ------------------------------------------------------------------------------------
# item_path: the declared path of one item of a Files list
def item_path(item):
    """Read the path an item of a **Files:** list declares.

    Args:
        item: the text of the item after its `- ` prefix.

    Returns:
        The first span between backticks without a line range at its end, or None when
        the item is labelled Read or holds no backtick span.
    """
    if item.split(":", 1)[0].strip() == "Read":
        return None
    m = FILES_RE.search(item)
    if m is None:
        return None
    return LINE_RANGE_RE.sub("", m.group(1))


# ------------------------------------------------------------------------------------
# parse: split the plan into its blocks, its tasks and its orchestration
def parse(text):
    """Read a plan.

    Args:
        text: the plan document.

    Returns:
        title: the text of the first line outside fenced code that starts with `# `,
            without that prefix and without a last word `plan`; "" when there is none.
        blocks: dict block name to {"tasks": [numbers], "issue": the number of the
            Issue: line or None, "blocked_by": the comma separated items of the
            Blocked by: line, [] without one, "fields": set of field names, "reason":
            bool}.
        tasks: dict task number to {"title": the text after the colon of the heading,
            "block": holder or None, "tag": tag block or None, "runner": the runner of
            the Tags: line or None, "effort": its effort or None, "checkpoint": True on
            checkpoint=yes, False on checkpoint=no, None without a Tags: line, "files":
            the declared paths of its **Files:** list in list order}.
        orch: dict block name to a list of task numbers per stage line, in line order,
            or None when the plan has no ## Orchestration section.
        defects: list of strings found while reading.
    """
    lines = text.splitlines()
    title = ""
    titled = False
    blocks = {}
    tasks = {}
    orch = None
    defects = []
    section = None  # "block", "orch" or None
    block = None
    orch_block = None
    pending = None  # task number whose Tags: line is the next non-blank line
    current = None  # number of the last task heading of the block
    files_open = False  # inside the **Files:** list of the current task
    for i, line in unfenced(lines):
        if pending is not None and line.strip():
            t = TAGS_RE.match(line)
            tasks[pending]["tag"] = t.group(1) if t else None
            tasks[pending]["runner"] = t.group(2) if t else None
            tasks[pending]["effort"] = t.group(4) if t else None
            tasks[pending]["checkpoint"] = t.group(3) == "yes" if t else None
            pending = None
            if t:
                continue
        if not titled and line.startswith("# "):
            titled = True
            words = line[2:].split()
            title = " ".join(words[:-1] if words and words[-1] == "plan" else words)
            continue
        if line.startswith("## "):
            m = BLOCK_RE.match(line)
            block = orch_block = current = None
            files_open = False
            if m:
                section = "block"
                block = m.group(1)
                if block in blocks:
                    defects.append(f"block {block} appears twice")
                blocks[block] = {
                    "tasks": [],
                    "issue": None,
                    "blocked_by": [],
                    "fields": set(),
                    "reason": False,
                }
            elif line.strip() == "## Orchestration":
                section = "orch"
                if orch is not None:
                    defects.append("## Orchestration appears twice")
                orch = {}
            else:
                section = None
            continue
        m = TASK_RE.match(line)
        if m:
            number = int(m.group(1))
            if number in tasks:
                defects.append(f"task {number} appears twice")
            tasks[number] = {
                "title": m.group(2).strip(),
                "block": block,
                "tag": None,
                "runner": None,
                "effort": None,
                "checkpoint": None,
                "files": [],
            }
            if block is not None:
                blocks[block]["tasks"].append(number)
            pending = current = number
            files_open = False
            continue
        if current is not None and line.strip() == "**Files:**":
            files_open = True
            continue
        if files_open and line.strip():
            if line.startswith("- "):
                path = item_path(line[2:])
                if path is not None:
                    tasks[current]["files"].append(path)
                continue
            files_open = False
        elif files_open:
            continue
        issue = ISSUE_RE.match(line)
        if section == "block" and issue:
            blocks[block]["issue"] = int(issue.group(1))
        elif section == "block" and not blocks[block]["tasks"]:
            m = FIELD_RE.match(line)
            b = BLOCKED_RE.match(line)
            if b:
                blocks[block]["blocked_by"] = [x.strip() for x in b.group(1).split(",")]
            elif m:
                blocks[block]["fields"].add(m.group(1))
            elif REASON_RE.match(line):
                blocks[block]["reason"] = True
        elif section == "orch":
            m = ORCH_BLOCK_RE.match(line)
            if m:
                orch_block = m.group(1)
                if orch_block in orch:
                    defects.append(f"orchestration: block {orch_block} appears twice")
                orch[orch_block] = []
            elif orch_block is not None and STAGE_RE.match(line):
                orch[orch_block].append([int(x) for x in line.split(",")])
    return title, blocks, tasks, orch, defects


# ------------------------------------------------------------------------------------
# project_root: the nearest ancestor of the plan that holds a .claude directory
def project_root(plan):
    """Find the project of a plan.

    Args:
        plan: the path of the plan.

    Returns:
        The nearest ancestor directory of the resolved path that holds a `.claude`
        directory, or None.
    """
    for parent in plan.resolve().parents:
        if (parent / ".claude").is_dir():
            return parent
    return None


# ------------------------------------------------------------------------------------
# runner_is_agent: the runner is in the package, or an agent file of the project
def runner_is_agent(runner, root):
    if runner in PACKAGE_RUNNERS:
        return True
    if root is None or ":" in runner or "/" in runner:
        return False
    return (root / ".claude" / "agents" / f"{runner}.md").is_file()


# ------------------------------------------------------------------------------------
# check: apply the invariants of the plan format
def check(blocks, tasks, orch, root):
    """Return one line per defect of the state that orch selects.

    Args:
        blocks: the blocks of parse.
        tasks: the tasks of parse.
        orch: the orchestration of parse; None selects the state before orchestration.
        root: the project root of project_root, or None.

    Returns:
        A list of defect strings, empty when the plan holds.
    """
    strict = orch is not None
    defects = []
    if not blocks:
        defects.append("no ## Block section")
    if not tasks:
        defects.append("no ### Task heading")
    numbers = sorted(tasks)
    if numbers and numbers != list(range(1, len(numbers) + 1)):
        defects.append(f"task numbers are not 1 to {len(numbers)} without a gap")
    for number, task in sorted(tasks.items()):
        if task["block"] is None:
            defects.append(f"task {number}: in no block")
        if not strict:
            continue
        if task["tag"] is None:
            defects.append(f"task {number}: no Tags: line")
        elif task["block"] is not None and task["tag"] != task["block"]:
            defects.append(
                f"task {number}: tag says {task['tag']}, block {task['block']} holds it"
            )
        if task["runner"] is not None and not runner_is_agent(task["runner"], root):
            defects.append(f"task {number}: runner {task['runner']} is not an agent")
        if task["runner"] == "coder" and task["effort"] is None:
            defects.append(f"task {number}: runner coder needs effort=")
        elif task["effort"] is not None and task["runner"] != "coder":
            defects.append(f"task {number}: effort= on runner {task['runner']}")
    for name, block in blocks.items():
        if strict and not block["issue"]:
            defects.append(f"block {name}: no Issue: line")
        count = len(block["tasks"])
        if count == 0:
            defects.append(f"block {name}: no task")
        elif count == 1 and not block["reason"]:
            defects.append(f"block {name}: one task and no One task: line")
        elif count > MAX_TASKS:
            defects.append(f"block {name}: {count} tasks, more than {MAX_TASKS}")
        for field in FIELDS:
            if field not in block["fields"]:
                defects.append(f"block {name}: no {field}: line")
    if not strict:
        return defects
    for name in orch:
        if name not in blocks:
            defects.append(f"orchestration: block {name} is not a block")
    for name, block in blocks.items():
        if name not in orch:
            defects.append(f"orchestration: no ### Block {name}")
            continue
        staged = [number for stage in orch[name] for number in stage]
        for number in block["tasks"]:
            count = staged.count(number)
            if count == 0:
                defects.append(f"orchestration: block {name} omits task {number}")
            elif count > 1:
                defects.append(f"orchestration: block {name} lists task {number} twice")
        for number in sorted(set(staged) - set(block["tasks"])):
            if number not in tasks:
                defects.append(
                    f"orchestration: block {name} lists task {number}, which does not exist"
                )
            else:
                defects.append(
                    f"orchestration: block {name} lists task {number} of block {tasks[number]['block']}"
                )
    return defects


# ------------------------------------------------------------------------------------
# plan_spec: the document plan/spec of a plan that holds in the strict state
def plan_spec(title, plan, blocks, tasks, orch):
    """Build the document `plan/spec` from the values of parse.

    Args:
        title: the title of parse.
        plan: the path of the plan as given.
        blocks: the blocks of parse.
        tasks: the tasks of parse.
        orch: the orchestration of parse, with one entry per block.

    Returns:
        A dict with the keys title, plan, blocks and tasks. Each block holds name, issue,
        blocked_by, lines and reviews. Each task holds id, name, block, runner, effort and
        checkpoint.
    """
    spec_blocks = []
    for name, block in blocks.items():
        paths = [path for number in block["tasks"] for path in tasks[number]["files"]]
        reviews = ["code"]
        if any(
            (p.endswith(".md") and not p.startswith("workspace-docs/plans/"))
            or (p.endswith(".html") and p.startswith("assets/"))
            for p in paths
        ):
            reviews.append("prose")
        if any(p.startswith("assets/") for p in paths):
            reviews.append("brand")
        spec_blocks.append(
            {
                "name": name,
                "issue": block["issue"],
                "blocked_by": [b for b in block["blocked_by"] if b in blocks],
                "lines": [[f"t{number}" for number in stage] for stage in orch[name]],
                "reviews": reviews,
            }
        )
    spec_tasks = [
        {
            "id": f"t{number}",
            "name": task["title"],
            "block": task["block"],
            "runner": task["runner"],
            "effort": task["effort"],
            "checkpoint": task["checkpoint"],
        }
        for number, task in sorted(tasks.items())
    ]
    return {"title": title, "plan": plan, "blocks": spec_blocks, "tasks": spec_tasks}


# ------------------------------------------------------------------------------------
# main
def main(argv):
    as_json = argv[1:2] == ["--json"]
    if len(argv) != (3 if as_json else 2):
        print("usage: check_plan.py [--json] <plan path>")
        return 2
    path = Path(argv[-1])
    if not path.is_file():
        print(f"{path}: not a file")
        return 1
    title, blocks, tasks, orch, defects = parse(path.read_text(encoding="utf-8"))
    defects += check(blocks, tasks, orch, project_root(path))
    if as_json and orch is None:
        defects.append("--json: no ## Orchestration section")
    for d in defects:
        print(d)
    if defects:
        return 1
    if as_json:
        print(json.dumps(plan_spec(title, argv[-1], blocks, tasks, orch), indent=2))
        return 0
    if orch is None:
        print(
            f"{path}: {len(tasks)} tasks in {len(blocks)} blocks, not yet orchestrated"
        )
        return 0
    print(
        f"{path}: {len(tasks)} tasks in {len(blocks)} blocks, all tagged, issued and orchestrated"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
