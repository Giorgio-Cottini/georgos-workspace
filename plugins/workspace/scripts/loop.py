"""The driver of the issue loop: derive the state of each open issue and act on it.

Usage: python loop.py run [--issue <N>...] [--fallback] [--meta]
       python loop.py step --issue <N> [--meta] [--cap-granted]
       python loop.py status [--json]
       python loop.py review --pr <P> [--form <f>]
       python loop.py review --files <path>... --form <f>

Commands.
- run: repeat one pass over the open issues until an issue needs the PM or no issue can
  advance, then print the summary and exit 0.
- step: take the one action that the state of issue <N> requires, print it and exit.
  --cap-granted launches once although launch_args.py prints "cap": true. The PM
  passes it after a yes of the author, and run never takes it.
- status: print the state of each open issue, with the days since its last event when no
  session holds it. Change nothing. With --json the command prints one JSON array with one
  object per loaded issue, open or closed. Each object holds number, title, state,
  blocked_by, pr and active.
- review: run the gates and the forms on PR <P> once, post each return and print it. With
  --files, run one form on the files, print the return and post nothing.

Sources. The driver keeps no state file. At each pass it derives the state of each open
issue from four sources: the fields and the labels of the issue, its PR, the comments of the
PR and of the issue, and the session worker-<N> in `claude agents --json --all`.

States, the first whose condition holds:

| State     | Condition                                                   | Action               |
| --------- | ----------------------------------------------------------- | -------------------- |
| malformed | no Goal:, no Check:, a blocker that does not exist, a cycle | none, listed first   |
| merged    | the PR is merged                                            | claude rm, or keep   |
| escalated | the label status:escalated                                  | exit of run          |
| blocked   | the label status:blocked                                    | exit of run          |
| decision  | no session, no PR, the label status:decision                | none, listed first   |
| parked    | no session, no PR, the label idea                           | none                 |
| waiting   | no session, no PR, a blocker is open                        | none                 |
| queued    | no session, no PR                                           | launch the worker    |
| running   | the session is not idle                                     | none                 |
| stalled   | an idle session and no PR, or an idle session that a Sent:  | resume the session   |
|           | comment newer than the verdict to deliver already reached   |                      |
| changes   | a changes verdict on the head commit, or an approve of the  | deliver the verdicts |
|           | form plan on the head commit of a plan with no Orchestration|                      |
| review    | a required name has no verdict on the head commit           | run the reviews      |
| ready     | every required name approved the head commit                | exit of run          |

The closed choices.
1. A gate posts its failure as the verdict `gate:<name>`, and the run of the Check: line
   posts the verdict `gate:check`, approve or changes. A gate other than gate:check posts no
   approve: it holds on the head commit when no form verdict is missing there, because the
   gates run before the forms in each review.
2. After a delivery the driver posts a PR comment that opens with `Sent:`.
3. The cell Files of the table Review holds globs in backticks, and `**` matches every file.
4. `<base>` in a cell Runs is the merge base of the head commit and the remote default branch.
5. A gate runs from the top of a worktree that holds the head commit.
6. Of several rows named worker-<N>, the driver reads the one with the newest startedAt.
   A row whose status is null and whose state is not done reads as no session.
7. A row is idle when its status is idle, or, with a null status, when its state is done.
   A row with a null status runs outside the service: a delivery resumes it with no
   claude stop, and resume reads no claude logs, which exits 1 on it.
8. The model of a reviewer is the model: line of its agent file, or no --model.
9. The verdict of a return is the word of its line VERDICT:, else its first whole word
   approve or changes, else changes.
10. A launch and a delivery wait inside the action.
11. The command of a gate can name a file that the remote default branch holds. When the
    merge base of the review tree lacks that file, the gate runs on a branch older than
    the table Review. The driver posts no verdict, sends the worker MERGE_LINE and posts
    Sent:. A second such Sent: on one head commit sets status:blocked.
12. A later round of a form diffs the head against the commit of the last verdict. When
    the worker merged the remote default branch since that verdict, the diff starts from
    the merge of that commit with the newest commit of the default branch in the head.
13. The driver reads a void verdict as absent. A changes verdict of a gate other than
    gate:check is void when a Rejected: comment newer than it names the gate as
    gate:<name> or `<name>`: a review on that head skips the gate and runs the forms.
    The verdict gate:check records the Check: line that it ran. Its changes verdict is
    void when the Check: line of the issue differs: a review on that head runs the line
    again.

The driver never merges a PR, never closes an issue, never asks a question and never edits
a tracked file. It appends one JSON line per action to tmp/loop.jsonl of the root.
"""

# stdlib
import argparse
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

STATES = (
    "malformed",
    "merged",
    "escalated",
    "blocked",
    "decision",
    "parked",
    "waiting",
    "queued",
    "running",
    "stalled",
    "review",
    "changes",
    "ready",
)
PLAN_REVIEWER = "workspace-project:plan-reviewer"
CODE_REVIEWER = "workspace:code-reviewer"
PLANS = "workspace-docs/plans/"
CHECK_GATE = "gate:check"
DEFAULT_PRIORITY = 2
VERDICT = re.compile(
    r"^VERDICT: (approve|changes) \((\S+), round (\d+), ([0-9a-f]{7,40})\)"
)
LIMIT_LINE = re.compile(r"At most (\d+) workers run at (?:once|a time)")
TICKS = re.compile(r"`([^`]+)`")
OPENING = re.compile(r"^\W*VERDICT:\W*(approve|changes)\b", re.M)
RESUME_LINE = (
    "The driver found this session idle with its work unfinished. Continue the issue, "
    "then follow section The handoff."
)
CHANGES_LINE = "review posted, changes requested"
PLAN_LINE = "plan approved, orchestrate"
MERGE_LINE = (
    "the gate {name} names {file}, which your branch lacks: merge origin/{branch}, "
    "push, and stop."
)
REGISTER = 300  # seconds that a launch waits for its row
WAKE = 120  # seconds that a delivery waits for the row to leave idle
POLL = 10  # seconds between two reads of claude agents --json
SPLIT = 4000  # the most lines of diff in one review dispatch
TAIL = 80  # the most lines of a command output in a verdict comment
FABLE_LIMIT = "You've reached your Fable limit"
LATER_ROUND = (
    "Close or keep each finding of the last round, and raise a new finding only on a "
    "line that this diff changes."
)
DECISIONS = ("Decided:", "Rejected:")
DECIDED = (
    "The PM settled each point below. Close each finding that a decision settles, and "
    "raise no finding against a decision."
)
FIELDS = ("Goal", "Check", "Context", "Paths", "Migration", "Blocked by", "Priority")
DISCARD = re.compile(r"--discard-unpushed(?:=\S+)?")
PLUGIN = Path(__file__).resolve().parent.parent


# -------------------------------------------------------------------------------------#
# Verdict: one VERDICT: comment of a PR
@dataclass(frozen=True)
class Verdict:
    form: str
    verdict: str
    round: int
    sha: str
    created: str


# -------------------------------------------------------------------------------------#
# ReviewRow: one row of the table Review of .georgos/workspace.md
@dataclass(frozen=True)
class ReviewRow:
    kind: str
    name: str
    files: tuple[str, ...]
    runs: str


# -------------------------------------------------------------------------------------#
# IssueView: what the four sources say about one issue at one pass
@dataclass(frozen=True)
class IssueView:
    number: int
    body: str
    labels: frozenset[str]
    updated: str
    pr: dict | None
    orchestrated: bool
    verdicts: tuple[Verdict, ...]
    comments: tuple[dict, ...]
    session: dict | None
    closed: bool = False  # a closed issue that a Blocked by: line names
    title: str = ""  # the title of the issue


# -------------------------------------------------------------------------------------#
# field: the value of the first body line that opens with the name
def field(body: str, name: str) -> str | None:
    """Read one field of an issue body.

    Args:
        body: the issue body.
        name: the field name without its colon, such as Blocked by.
    Returns:
        the stripped value, or None when no line opens with the name.
    """
    match = re.search(
        r"^[ \t]*" + re.escape(name) + r":[ \t]*(.*?)[ \t]*$",
        body.replace("\r\n", "\n"),
        re.M,
    )
    return None if match is None else match.group(1)


# -------------------------------------------------------------------------------------#
# blockers: the issue numbers of the Blocked by: line
def blockers(body: str) -> tuple[int, ...]:
    """The numbers that the Blocked by: line names, sorted, or none."""
    value = field(body, "Blocked by") or ""
    return tuple(sorted({int(n) for n in re.findall(r"#(\d+)", value)}))


# -------------------------------------------------------------------------------------#
# priority: the Priority: line, 1 to 3, with the default 2
def priority(body: str) -> int:
    """Read the Priority: line.

    Args:
        body: the issue body.
    Returns:
        1, 2 or 3, and 2 for a missing line or another value.
    """
    value = field(body, "Priority")
    return int(value) if value in ("1", "2", "3") else DEFAULT_PRIORITY


# -------------------------------------------------------------------------------------#
# parse_verdict: the verdict of a comment whose first line opens with VERDICT:
def parse_verdict(body: str, created: str) -> Verdict | None:
    """Read a verdict comment.

    Args:
        body: the comment body.
        created: the createdAt of the comment.
    Returns:
        the Verdict, or None when the first line is no verdict of the driver form.
    """
    match = VERDICT.match(body.lstrip().split("\n", 1)[0])
    if match is None:
        return None
    verdict, form, round_, sha = match.groups()
    return Verdict(form, verdict, int(round_), sha, created)


# -------------------------------------------------------------------------------------#
# read_table: the rows of the table Review of the root
def read_table(root: Path) -> tuple[ReviewRow, ...]:
    """Read the table under the heading ## Review of .georgos/workspace.md of the root.

    Args:
        root: the root of the workspace.
    Returns:
        one ReviewRow per row, or an empty tuple when the root holds no such table.
    """
    path = Path(root) / ".georgos" / "workspace.md"
    if not path.is_file():
        return ()
    rows, inside = [], False
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            inside = line.strip() == "## Review"
            continue
        if not inside or not line.startswith("|"):
            continue
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        if len(cells) != 4 or cells[0] not in ("gate", "form"):
            continue  # the header and the separator
        kind, name, files, runs = cells
        rows.append(
            ReviewRow(kind, name, tuple(TICKS.findall(files)), runs.strip("`").strip())
        )
    return tuple(rows)


# -------------------------------------------------------------------------------------#
# worker_limit: the line At most N workers run at once. of the root, or None
def worker_limit(root: Path) -> int | None:
    """Read the worker limit of the root.

    Args:
        root: the root of the workspace.
    Returns:
        N of the line At most N workers run at once. of .georgos/workspace.md, or None.
    """
    path = Path(root) / ".georgos" / "workspace.md"
    if not path.is_file():
        return None
    match = LIMIT_LINE.search(path.read_text(encoding="utf-8"))
    return None if match is None else int(match.group(1))


# -------------------------------------------------------------------------------------#
# glob_match: whether a path matches a glob of * and **
def glob_match(glob: str, path: str) -> bool:
    parts = re.split(r"(\*\*/|\*\*|\*)", glob)
    regex = "".join(
        {"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*"}.get(part, re.escape(part))
        for part in parts
    )
    return re.fullmatch(regex, path) is not None


# -------------------------------------------------------------------------------------#
# changed: the paths that the PR of a view changes
def changed(view: IssueView) -> tuple[str, ...]:
    return tuple(item["path"] for item in (view.pr or {}).get("files") or ())


# -------------------------------------------------------------------------------------#
# plans_of: the plan files that a PR adds or modifies, which a deleted plan never is
def plans_of(pr: dict | None) -> tuple[str, ...]:
    return tuple(
        f["path"]
        for f in (pr or {}).get("files") or ()
        if f["path"].startswith(PLANS) and f.get("status") != "removed"
    )


# -------------------------------------------------------------------------------------#
# on_head: whether a verdict is on the head commit of the PR
def on_head(verdict: Verdict, view: IssueView) -> bool:
    return (view.pr or {}).get("headRefOid", "").startswith(verdict.sha)


# -------------------------------------------------------------------------------------#
# void: whether a later decision set a verdict aside (closed choice 13)
def void(verdict: Verdict, view: IssueView) -> bool:
    """A changes verdict of a gate other than gate:check is void under a newer Rejected:
    comment that names the gate as gate:<name> or `<name>`. A changes verdict of
    gate:check is void when the Check: line that it ran differs from the Check: line of
    the issue. An approve verdict is never void.

    Args:
        verdict: one verdict of the view.
        view: the issue, with its comments.
    Returns:
        True when the driver reads the verdict as absent.
    """
    if verdict.verdict != "changes":
        return False
    if verdict.form == CHECK_GATE:
        ran = field(verdict_comment(view, verdict)["body"], "Check")
        return ran is not None and ran != (field(view.body, "Check") or "none")
    if not verdict.form.startswith("gate:"):
        return False
    name = re.escape(verdict.form[len("gate:") :])
    named = re.compile(r"gate:{}(?![\w-])|`{}`".format(name, name))
    return any(
        c["body"].startswith("Rejected:")
        and c["createdAt"] > verdict.created
        and named.search(c["body"])
        for c in view.comments
    )


# -------------------------------------------------------------------------------------#
# required: the gates and the forms that the PR of a view needs, in order
def required(view: IssueView, rows: tuple[ReviewRow, ...]) -> tuple[str, ...]:
    """List the names that must approve the head commit before the PR is ready.

    Args:
        view: the issue, with its PR.
        rows: the table Review of the root.
    Returns:
        each matching gate as gate:<name>, the form plan or code, each matching form row,
        then gate:check.
    """
    paths = changed(view)

    # -----------------------------------------#
    # hits: whether a row matches a changed path
    def hits(row):
        return any(glob_match(g, p) for g in row.files for p in paths)

    plan = bool(plans_of(view.pr))
    approved_before = any(
        v.form == "plan" and v.verdict == "approve" and not on_head(v, view)
        for v in view.verdicts
    )
    names = ["gate:" + r.name for r in rows if r.kind == "gate" and hits(r)]
    if plan and not (view.orchestrated and approved_before):
        names.append("plan")
    if not plan:
        names.append("code")
    names += [r.name for r in rows if r.kind == "form" and hits(r)]
    names.append(CHECK_GATE)
    return tuple(names)


# -------------------------------------------------------------------------------------#
# live: whether the background service holds a row, which then carries a status
def live(session: dict | None) -> bool:
    return session is not None and session.get("status") is not None


# -------------------------------------------------------------------------------------#
# idle: whether a row of claude agents --json --all is idle (closed choice 7)
def idle(session: dict | None) -> bool:
    if session is None:
        return False
    if live(session):
        return session["status"] == "idle"
    return session.get("state") == "done"


# -------------------------------------------------------------------------------------#
# head_latest: the newest verdict of each form on the head commit, void ones left out
def head_latest(view: IssueView) -> dict[str, Verdict]:
    latest = {}
    for v in sorted(view.verdicts, key=lambda v: v.created):
        if on_head(v, view) and not void(v, view):
            latest[v.form] = v
    return latest


# -------------------------------------------------------------------------------------#
# to_deliver: the newest verdict on the head commit that the worker must receive
def to_deliver(view: IssueView) -> Verdict | None:
    """The newest changes verdict on the head commit, or the approve of the form plan on
    the head commit of a plan that holds no ## Orchestration. A newer verdict of the same
    form on the head commit replaces an older one."""
    plan = bool(plans_of(view.pr))
    due = [
        v
        for v in head_latest(view).values()
        if (
            v.verdict == "changes"
            or (
                v.form == "plan"
                and v.verdict == "approve"
                and plan
                and not view.orchestrated
            )
        )
    ]
    return max(due, key=lambda v: v.created, default=None)


# -------------------------------------------------------------------------------------#
# derive_state: the state of one issue, the first whose condition holds
def derive_state(
    view: IssueView, open_numbers: frozenset[int], rows: tuple[ReviewRow, ...]
) -> str:
    """Apply the state table of the module docstring to one issue.

    Args:
        view: the issue.
        open_numbers: the numbers of the open issues.
        rows: the table Review of the root.
    Returns:
        one name of STATES other than malformed.
    """
    pr = view.pr
    if pr is not None and pr.get("state") == "MERGED":
        return "merged"
    if "status:escalated" in view.labels:
        return "escalated"
    if "status:blocked" in view.labels:
        return "blocked"
    open_pr = pr if pr is not None and pr.get("state") == "OPEN" else None
    if view.session is None and open_pr is None:
        if "status:decision" in view.labels:
            return "decision"
        if "idea" in view.labels:
            return "parked"
        if any(b in open_numbers for b in blockers(view.body)):
            return "waiting"
        return "queued"
    if view.session is not None and not idle(view.session):
        return "running"
    if open_pr is None:
        return "stalled"
    due = to_deliver(view)
    if due is not None:
        sent = any(
            c["body"].startswith("Sent:") and c["createdAt"] > due.created
            for c in view.comments
        )
        return "stalled" if idle(view.session) and sent else "changes"
    head = set(head_latest(view))
    needs = required(view, rows)
    if any(
        n not in head for n in needs if n == CHECK_GATE or not n.startswith("gate:")
    ):
        return "review"
    return "ready"


# -------------------------------------------------------------------------------------#
# reachable: the issues that a walk over the open blockers reaches from one issue
def reachable(start: int, edges: dict[int, tuple[int, ...]]) -> set[int]:
    seen, todo = set(), list(edges.get(start, ()))
    while todo:
        n = todo.pop()
        if n not in seen:
            seen.add(n)
            todo.extend(edges.get(n, ()))
    return seen


# -------------------------------------------------------------------------------------#
# malformed: the issues that the driver launches nothing for, with the reason
def malformed(views: dict[int, IssueView]) -> dict[int, str]:
    """Name each issue with no Goal:, no Check:, an unknown blocker or a place in a cycle.

    Args:
        views: the open issues and the closed issues that a Blocked by: line names.
    Returns:
        the issue number to its reason.
    """
    reasons = {}
    edges = {n: blockers(v.body) for n, v in views.items() if not v.closed}
    for n in sorted(edges):
        body = views[n].body
        missing = [b for b in edges[n] if b not in views]
        if not field(body, "Goal"):
            reasons[n] = "no Goal: line"
        elif not field(body, "Check"):
            reasons[n] = "no Check: line"
        elif missing:
            reasons[n] = "blocker #{} does not exist".format(missing[0])
        elif n in reachable(n, edges):
            reasons[n] = "cycle of blockers through #{}".format(n)
    return reasons


# -------------------------------------------------------------------------------------#
# seconds: a wait constant, or the variable LOOP_<name> that replaces it for the tests
def seconds(name: str, default: float) -> float:
    return float(os.environ.get("LOOP_" + name, default))


# -------------------------------------------------------------------------------------#
# now: the UTC time of a log line
def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# -------------------------------------------------------------------------------------#
# call: one gh or claude command, with the executable that LOOP_GH or LOOP_CLAUDE names
def call(
    tool: str, *args: str, cwd: str | None = None, stdin: str | None = None
) -> subprocess.CompletedProcess:
    """Run one command of gh or claude.

    Args:
        tool: gh or claude.
        args: the arguments of the tool.
        cwd: the directory the command runs in.
        stdin: the text on the standard input, or None for a closed input.
    Returns:
        the completed process, whatever its exit code.
    """
    seam = os.environ.get({"gh": "LOOP_GH", "claude": "LOOP_CLAUDE"}[tool], tool)
    argv = shlex.split(seam, posix=os.name != "nt") + list(args)  # posix split eats \
    argv[0] = shutil.which(argv[0]) or argv[0]  # claude.cmd on Windows
    feed = {"stdin": subprocess.DEVNULL} if stdin is None else {"input": stdin}
    return subprocess.run(
        argv,
        cwd=cwd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        **feed,
    )


# -------------------------------------------------------------------------------------#
# must: one command that must succeed, its stdout
def must(tool: str, *args: str, cwd=None, stdin: str | None = None) -> str:
    proc = call(tool, *args, cwd=None if cwd is None else str(cwd), stdin=stdin)
    if proc.returncode:
        raise SystemExit(
            "loop: {} {} failed: {}".format(
                tool, " ".join(args[:2]), proc.stderr.strip()
            )
        )
    return proc.stdout


# -------------------------------------------------------------------------------------#
# git: one git command in a directory, loud on failure
def git(cwd: Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8"
    )
    if proc.returncode:
        raise SystemExit(
            "loop: git {} failed: {}".format(" ".join(args[:2]), proc.stderr.strip())
        )
    return proc.stdout


# -------------------------------------------------------------------------------------#
# shell: one command line run by bash in a directory, with its exit code and output
def shell(line: str, cwd: Path) -> tuple[int, str]:
    proc = subprocess.run(
        [shutil.which("bash") or "bash", "-c", line],  # not the WSL bash.exe
        cwd=cwd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        stdin=subprocess.DEVNULL,
    )
    return proc.returncode, (proc.stdout + proc.stderr).strip()


# -------------------------------------------------------------------------------------#
# tail: the last TAIL lines of a command output, for a verdict comment
def tail(output: str) -> str:
    return "\n".join(output.splitlines()[-TAIL:])


# -------------------------------------------------------------------------------------#
# log: append one action to tmp/loop.jsonl of the root
def log(root: Path, entry: dict) -> None:
    """Append one JSON line with the keys at, issue, state, action and detail.

    Args:
        root: the root of the workspace.
        entry: the keys issue, state, action and detail.
    """
    path = Path(root) / "tmp" / "loop.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(dict({"at": now()}, **entry)) + "\n")


# -------------------------------------------------------------------------------------#
# done: log one action and return the line that the summary prints
def done(root: Path, number: int, state: str, action: str, detail: str) -> str:
    log(root, {"issue": number, "state": state, "action": action, "detail": detail})
    return "#{} {}: {}".format(number, action, detail)


# -------------------------------------------------------------------------------------#
# sessions: the rows of claude agents --json --all, which also lists a row that a
# restart of the background service left outside it
def sessions() -> list[dict]:
    rows = json.loads(must("claude", "agents", "--json", "--all"))
    if not isinstance(rows, list):
        raise SystemExit("loop: claude agents --json --all printed no list")
    return rows


# -------------------------------------------------------------------------------------#
# session_of: the row of worker-<N> with the newest startedAt (closed choice 6)
def session_of(rows: list[dict], number: int) -> dict | None:
    mine = [r for r in rows if r.get("name") == "worker-{}".format(number)]
    row = max(mine, key=lambda r: r.get("startedAt", 0), default=None)
    return row if live(row) or idle(row) else None


# -------------------------------------------------------------------------------------#
# row_id: the id that claude stop, claude logs and claude rm take
def row_id(row: dict) -> str:
    return row.get("id") or row["sessionId"]


# -------------------------------------------------------------------------------------#
# wait_for: read the rows every POLL seconds until a condition holds or the time ends
def wait_for(number: int, holds, name: str, default: float) -> bool:
    deadline = time.monotonic() + seconds(name, default)
    while True:
        if holds(session_of(sessions(), number)):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(seconds("POLL", POLL))


# -------------------------------------------------------------------------------------#
# worktree: the worktree of the worker, made before the launch (#403)
def worktree(root: Path, number: int) -> Path:
    """Make .claude/worktrees/issue-<N> on the branch worktree-issue-<N> when it is missing.

    The branch starts from the remote head of the default branch, or from the remote
    branch of the issue when it exists.

    Args:
        root: the root of the workspace.
        number: the issue number.
    Returns:
        the path of the worktree.
    """
    path = Path(root) / ".claude" / "worktrees" / "issue-{}".format(number)
    if path.exists():
        return path
    branch = "worktree-issue-{}".format(number)
    git(root, "fetch", "origin")
    local = subprocess.run(
        ["git", "rev-parse", "--verify", "--quiet", "refs/heads/" + branch],
        cwd=root,
        capture_output=True,
    )
    remote = subprocess.run(
        ["git", "rev-parse", "--verify", "--quiet", "refs/remotes/origin/" + branch],
        cwd=root,
        capture_output=True,
    )
    if local.returncode == 0:
        git(root, "worktree", "add", str(path), branch)
    elif remote.returncode == 0:
        git(root, "worktree", "add", str(path), "-b", branch, "origin/" + branch)
    else:
        default = default_branch(root)
        git(root, "worktree", "add", str(path), "-b", branch, "origin/" + default)
    return path


# -------------------------------------------------------------------------------------#
# launch: start the worker of a queued issue
def launch(
    view: IssueView, root: Path, meta: bool, fallback: bool, granted: bool = False
) -> str:
    """Launch the worker at the model and the effort of launch_args.py.

    Args:
        view: the issue.
        root: the root of the workspace.
        meta: pass --meta to launch_args.py, route 3 of /meta.
        fallback: pass --fallback to launch_args.py, after a Fable usage limit.
        granted: launch although the cap holds, after a yes of the author.
    Returns:
        the line of the summary.
    """
    n = view.number
    argv = [
        sys.executable,
        str(PLUGIN / "scripts" / "launch_args.py"),
        "--issue",
        str(n),
    ]
    argv += ["--meta"] * meta + ["--fallback"] * fallback
    proc = subprocess.run(
        argv, cwd=root, capture_output=True, text=True, encoding="utf-8"
    )
    if proc.returncode:
        raise SystemExit("loop: launch_args.py #{}: {}".format(n, proc.stderr.strip()))
    args = json.loads(proc.stdout)
    rules = ", ".join(args["rules"]) or "none"
    if args["cap"] and not granted:
        must(
            "gh",
            "issue",
            "comment",
            str(n),
            "--body",
            "Blocked: the cap of launch_args.py holds (rules: {}). The driver launches "
            "no worker.".format(rules),
            cwd=root,
        )
        must("gh", "issue", "edit", str(n), "--add-label", "status:blocked", cwd=root)
        return done(root, n, "queued", "cap", rules)
    worktree(root, n)
    started = time.time() * 1000
    must(
        "claude",
        "--bg",
        "--agent",
        "workspace:worker",
        "--model",
        args["model"],
        "--effort",
        args["effort"],
        "--settings",
        str(PLUGIN / "settings" / "worker.json"),
        "--worktree",
        "issue-{}".format(n),
        "--name",
        "worker-{}".format(n),
        "Resolve issue #{}".format(n),
        cwd=root,
    )
    registered = wait_for(
        n,
        lambda row: row is not None and row.get("startedAt", 0) >= started,
        "REGISTER",
        REGISTER,
    )
    if not registered:
        must(
            "gh",
            "issue",
            "comment",
            str(n),
            "--body",
            "Launch failed: no row of worker-{} in `claude agents --json` after {:g} "
            "seconds.".format(n, seconds("REGISTER", REGISTER)),
            cwd=root,
        )
        must("gh", "issue", "edit", str(n), "--add-label", "status:blocked", cwd=root)
        return done(root, n, "queued", "launch failed", "no row of worker-{}".format(n))
    detail = "{} at {}, rules: {}".format(args["model"], args["effort"], rules)
    return done(root, n, "queued", "launch", detail)


# -------------------------------------------------------------------------------------#
# deliver: wake the idle session of an issue with one text, in its own worktree
def deliver(view: IssueView, text: str, root: Path, state: str = "changes") -> str:
    """Stop the session and resume it with the text (the probe on #559, result 1).

    With no row of the session, launch the worker again (point 6).

    Args:
        view: the issue, with its session.
        text: the message.
        root: the root of the workspace.
        state: the state that the log line names.
    Returns:
        the line of the summary.
    """
    row = view.session
    if row is None:
        return launch(view, root, False, False)
    if live(row):
        must("claude", "stop", row_id(row), cwd=root)
    must("claude", "--bg", "--resume", row["sessionId"], text, cwd=root)
    woke = wait_for(view.number, lambda r: r is not None and not idle(r), "WAKE", WAKE)
    detail = text if woke else text + " (still idle at the end of the wait)"
    return done(root, view.number, state, "deliver", detail)


# -------------------------------------------------------------------------------------#
# resume: the action of the state stalled
def resume(view: IssueView, root: Path, meta: bool = False) -> str:
    """Relaunch after a Fable limit, block after a second stall, or send RESUME_LINE.

    Args:
        view: the issue, with its idle session.
        root: the root of the workspace.
        meta: pass --meta to a relaunch.
    Returns:
        the line of the summary.
    """
    n, row = view.number, view.session
    logs = must("claude", "logs", row_id(row), cwd=root) if live(row) else ""
    if FABLE_LIMIT in logs:
        must("claude", "stop", row_id(row), cwd=root)
        return launch(view, root, meta, True)
    if any(c["body"].startswith("Resumed:") for c in view.comments):
        must("gh", "issue", "edit", str(n), "--add-label", "status:blocked", cwd=root)
        return done(
            root, n, "stalled", "blocked", "a second stall of worker-{}".format(n)
        )
    line = deliver(view, RESUME_LINE, root, "stalled")
    must(
        "gh",
        "issue",
        "comment",
        str(n),
        "--body",
        "Resumed: the driver found worker-{} idle with its work unfinished and sent it "
        "one line.".format(n),
        cwd=root,
    )
    return line


# -------------------------------------------------------------------------------------#
# verdict_comment: the comment of a verdict, matched by its first line
def verdict_comment(view: IssueView, verdict: Verdict) -> dict:
    for comment in view.comments:
        if parse_verdict(comment["body"], comment["createdAt"]) == verdict:
            return comment
    return {"body": "", "url": "", "createdAt": verdict.created}


# -------------------------------------------------------------------------------------#
# send: the action of the state changes
def send(view: IssueView, root: Path) -> str:
    """Deliver the verdicts of the head commit to the worker, then post Sent: on the PR.

    The newest changes verdict of each form goes in one message, one URL per form. With
    no changes verdict, the approve of the form plan goes alone.

    Args:
        view: the issue, with its PR and its session.
        root: the root of the workspace.
    Returns:
        the line of the summary.
    """
    latest = {f: v for f, v in head_latest(view).items() if v.verdict == "changes"}
    if latest:
        named = [verdict_comment(view, v).get("url") or v.form for v in latest.values()]
        text = "{} {}: {}".format(view.pr["url"], CHANGES_LINE, " ".join(named))
    else:
        due = to_deliver(view)
        named = [verdict_comment(view, due).get("url") or due.form]
        text = "{} {}".format(view.pr["url"], PLAN_LINE)
    line = deliver(view, text, root)
    must(
        "gh",
        "pr",
        "comment",
        str(view.pr["number"]),
        "--body",
        "Sent: {} to worker-{}.".format(", ".join(named), view.number),
        cwd=root,
    )
    return line


# -------------------------------------------------------------------------------------#
# section: a markdown section from its heading to the next heading of its level or above
def section(text: str, heading: str) -> str:
    level = len(heading) - len(heading.lstrip("#"))
    lines, out = text.splitlines(), []
    for line in lines:
        if out:
            depth = len(line) - len(line.lstrip("#"))
            if 0 < depth <= level and line[depth : depth + 1] == " ":
                break
            out.append(line)
        elif line.strip() == heading:
            out.append(line)
    return "\n".join(out).strip()


# -------------------------------------------------------------------------------------#
# long_field: a field of the body with its continuation lines
def long_field(body: str, name: str) -> str:
    out = []
    for line in body.replace("\r\n", "\n").splitlines():
        opens = re.match(r"^({}):".format("|".join(map(re.escape, FIELDS))), line)
        if opens:
            if out:
                break
            if opens.group(1) == name:
                out.append(line)
        elif out:
            out.append(line)
    return "\n".join(out).strip()


# -------------------------------------------------------------------------------------#
# paths_of: the files of the Paths: line, without anchors
def paths_of(body: str) -> list[str]:
    value = field(body, "Paths") or ""
    return [p.strip().split("#")[0] for p in value.split(",") if p.strip()]


# -------------------------------------------------------------------------------------#
# migration_text: the standards, the Output and the map entries of a migration issue
def migration_text(body: str, tree: Path) -> str:
    """The texts that point 11 adds to round 1 when Migration: is not none.

    Args:
        body: the issue body.
        tree: the worktree that holds the head commit.
    Returns:
        the markdown to add, or an empty string.
    """
    value = field(body, "Migration") or "none"
    if value == "none":
        return ""
    parts = []
    for rel in paths_of(body):
        path = tree / rel
        if path.is_file():
            standards = section(path.read_text(encoding="utf-8"), "## Standards")
            if standards:
                parts.append("## The standards of {}\n\n{}".format(rel, standards))
    spec = tree / value.split("#")[0].strip()
    entries = (
        re.findall(r"\d+", value.split("entries", 1)[-1]) if "entries" in value else []
    )
    if spec.is_file():
        text = spec.read_text(encoding="utf-8")
        parts.append("## The Output of the spec\n\n" + section(text, "## Output"))
        mapping = section(text, "## Map").splitlines()
        picked = []
        for n in entries:
            start = next(
                (i for i, l in enumerate(mapping) if l.startswith(n + ". ")), None
            )
            if start is not None:
                end = next(
                    (
                        i
                        for i in range(start + 1, len(mapping))
                        if re.match(r"^\d+\. |^#", mapping[i])
                    ),
                    len(mapping),
                )
                picked.append("\n".join(mapping[start:end]).strip())
        parts.append("## The map entries of the issue\n\n" + "\n".join(picked))
        parts.append(
            "Invariant: each of these entries reaches exactly its place in the output, "
            "and no replaced mechanism reappears, under its name or under another."
        )
    return "\n\n".join(parts)


# -------------------------------------------------------------------------------------#
# split_diff: the diff in parts of whole files, each under SPLIT lines
def split_diff(diff: str) -> list[str]:
    if diff.count("\n") <= SPLIT:
        return [diff]
    files = [f for f in re.split(r"(?m)^(?=diff --git )", diff) if f]
    groups, current, size = [], [], 0
    for chunk in files:
        lines = chunk.count("\n")
        if current and size + lines > SPLIT:
            groups.append("".join(current))
            current, size = [], 0
        current.append(chunk)
        size += lines
    groups.append("".join(current))
    return groups


# -------------------------------------------------------------------------------------#
# agent_of: the reviewer of a form
def agent_of(form: str, rows: tuple[ReviewRow, ...]) -> str:
    if form == "plan":
        return PLAN_REVIEWER
    if form == "code":
        return CODE_REVIEWER
    row = next((r for r in rows if r.kind == "form" and r.name == form), None)
    if row is None:
        raise SystemExit("loop: no form {} in the table Review".format(form))
    return row.runs


# -------------------------------------------------------------------------------------#
# agent_model: the model: line of the agent file of a reviewer (closed choice 8)
def agent_model(agent: str, root: Path) -> str | None:
    if ":" in agent:
        plugin, name = agent.split(":", 1)
        path = PLUGIN.parent / plugin / "agents" / (name + ".md")
    else:
        path = Path(root) / ".claude" / "agents" / (agent + ".md")
    if not path.is_file():
        return None
    match = re.search(r"^model:[ \t]*(\S+)", path.read_text(encoding="utf-8"), re.M)
    return None if match is None else match.group(1)


# -------------------------------------------------------------------------------------#
# dispatch: one reviewer in print mode on one staged prompt file (the probe, result 3)
def dispatch(agent: str, root: Path, prompt: Path, tag: str) -> tuple[str, str]:
    """Run one reviewer and read its verdict (closed choice 9).

    Args:
        agent: the agent name.
        root: the root of the workspace, the directory of the run.
        prompt: the staged file that holds the dispatch.
        tag: the line part <i> of <n>.
    Returns:
        the verdict approve or changes, and the result text.
    """
    model = agent_model(agent, root)
    out = must(
        "claude",
        "-p",
        "--agent",
        agent,
        *(["--model", model] if model else []),
        "--output-format",
        "json",
        "--tools",
        "Read,Grep,Glob",
        "--",
        "Review, {}. Your dispatch is the file {}: read it in full, then return your "
        "verdict.".format(tag, prompt),
        cwd=root,
    )
    try:
        result = json.loads(out)["result"]
    except (json.JSONDecodeError, KeyError, TypeError) as error:
        raise SystemExit(
            "loop: claude -p --agent {} printed no result: {!r}".format(agent, error)
        )
    if model is None:
        result += (
            "\n\nThe agent file of {} names no model, so it ran at the default.".format(
                agent
            )
        )
    match = OPENING.search(result) or re.search(r"\b(approve|changes)\b", result)
    if match is None:
        return "changes", result + "\n\nThe reviewer returned no verdict."
    return match.group(1), result


# -------------------------------------------------------------------------------------#
# stage: write one dispatch under tmp/review-<P>/ of the root (#350)
def stage(root: Path, name: str, text: str) -> Path:
    path = Path(root) / "tmp" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path.resolve()


# -------------------------------------------------------------------------------------#
# decisions: the section that quotes every Decided: and Rejected: comment of the issue
def decisions(view: IssueView) -> list[str]:
    """Quote each decision of the issue, whatever its age, in the order of the thread.

    Args:
        view: the issue.
    Returns:
        the lines of the section, or no line when the issue holds no decision.
    """
    bodies = [
        c["body"].strip() for c in view.comments if c["body"].startswith(DECISIONS)
    ]
    if not bodies:
        return []
    lines = ["", "## The decisions of the issue", "", DECIDED]
    for body in bodies:
        lines += ["", body]
    return lines


# -------------------------------------------------------------------------------------#
# first_round: the dispatch text of round 1 before the diff
def first_round(
    view: IssueView, root: Path, form: str, tree: Path, outputs: dict, files: list[str]
) -> str:
    """The Goal, the Context, the files, the rules, the gate output, point 11, the decisions.

    Args:
        view: the issue.
        root: the root of the workspace.
        form: the form.
        tree: the worktree that holds the head commit.
        outputs: the output of each gate of this review, by its name gate:<name>.
        files: the paths that the review names, relative to the tree.
    Returns:
        the markdown of the dispatch.
    """
    head = [
        "# Review of issue #{}, form {}, round 1".format(view.number, form),
        "",
        "Open your return with the line `VERDICT: approve` or `VERDICT: changes`, then "
        "a numbered list of findings with file and line.",
        "",
        long_field(view.body, "Goal"),
        long_field(view.body, "Context"),
        "",
        "## The files under review",
        "",
    ]
    for rel in files:
        path = tree / rel
        head.append(
            "- " + (str(path.resolve()) if path.exists() else rel + " (deleted)")
        )
    inputs = [
        str((tree / p).resolve()) for p in paths_of(view.body) if (tree / p).exists()
    ]
    if inputs:
        head += ["", "## The input files of Paths:", ""] + ["- " + p for p in inputs]
    rules = Path(root) / ".claude" / "rules" / "90-python.md"
    if form == "code" and rules.is_file():
        head += ["", "## The code rules", "", "- " + str(rules.resolve())]
    gate = outputs.get("gate:" + form)
    if gate is not None:
        head += [
            "",
            "## The output of the gate {}".format(form),
            "",
            "```",
            gate,
            "```",
        ]
    extra = migration_text(view.body, tree)
    if extra:
        head += ["", extra]
    head += decisions(view)
    return "\n".join(head)


# -------------------------------------------------------------------------------------#
# since: the diff of a later round, the changes of the branch alone (closed choice 12)
def since(tree: Path, root: Path, last: str, head: str) -> str:
    """Diff the head against the commit of the last verdict.

    When a merge between the two brought in a commit of the remote default branch, the
    diff starts from the merge of the last verdict commit with that commit.

    Args:
        tree: the worktree that holds the head commit.
        root: the root of the workspace.
        last: the commit of the last verdict of the form.
        head: the head commit.
    Returns:
        the text of git diff.
    """
    if not git(tree, "rev-list", "--merges", "{}..{}".format(last, head)).strip():
        return git(tree, "diff", "{}..{}".format(last, head))
    tip = git(tree, "merge-base", head, "origin/" + default_branch(root)).strip()
    known = ["git", "merge-base", "--is-ancestor", tip, last]
    if subprocess.run(known, cwd=tree, capture_output=True).returncode == 0:
        return git(tree, "diff", "{}..{}".format(last, head))
    merged = subprocess.run(
        ["git", "merge-tree", "--write-tree", "--no-messages", last, tip],
        cwd=tree,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if merged.returncode not in (0, 1):  # 1 is a conflict, whose tree holds markers
        raise SystemExit("loop: git merge-tree failed: " + merged.stderr.strip())
    return git(tree, "diff", merged.stdout.split()[0], head)


# -------------------------------------------------------------------------------------#
# run_form: one form on the PR, in parts, as one verdict
def run_form(
    view: IssueView,
    root: Path,
    rows: tuple[ReviewRow, ...],
    form: str,
    tree: Path,
    outputs: dict,
) -> tuple[str, str]:
    """Dispatch the reviewer of a form on round 1 or on a later round.

    Args:
        view: the issue, with its PR.
        root: the root of the workspace.
        rows: the table Review.
        form: the form.
        tree: the worktree that holds the head commit.
        outputs: the output of each gate of this review.
    Returns:
        the verdict of the form and the text of the comment after its first line.
    """
    pr, head = view.pr, view.pr["headRefOid"]
    earlier = [v for v in view.verdicts if v.form == form]
    r = 1 + len(earlier)
    if earlier:
        last = max(earlier, key=lambda v: v.created)
        diff = since(tree, root, last.sha, head)
        lines = [
            "# Review of issue #{}, form {}, round {}".format(view.number, form, r),
            "",
            LATER_ROUND,
            "Open your return with the line `VERDICT: approve` or `VERDICT: changes`.",
            "",
            long_field(view.body, "Goal"),
            long_field(view.body, "Context"),
            "",
            "## The last verdict of the form",
            "",
            verdict_comment(view, last)["body"],
        ] + decisions(view)
        lines += ["", "## The diff since {}".format(last.sha)]
        text = "\n".join(lines)
    else:
        diff = must("gh", "pr", "diff", str(pr["number"]), cwd=root)
        files = [f["path"] for f in pr.get("files") or ()]
        text = first_round(view, root, form, tree, outputs, files)
    parts = split_diff(diff)
    verdicts, results = [], []
    for i, part in enumerate(parts, 1):
        tag = "part {} of {}".format(i, len(parts))
        body = "{}\n\n## The diff, {}\n\n```diff\n{}\n```\n".format(text, tag, part)
        name = "review-{}/{}-round{}-part{}.md".format(pr["number"], form, r, i)
        verdict, result = dispatch(
            agent_of(form, rows), root, stage(root, name, body), tag
        )
        verdicts.append(verdict)
        results.append(
            result if len(parts) == 1 else "### {}\n\n{}".format(tag, result)
        )
    verdict = "changes" if "changes" in verdicts else "approve"
    return verdict, "\n\n".join(results)


# -------------------------------------------------------------------------------------#
# post: one verdict comment on the PR, and the label of a second changes (Output 34)
def post(view: IssueView, root: Path, form: str, verdict: str, text: str) -> None:
    """Post VERDICT: <verdict> (<form>, round <r>, <sha>) and its text.

    A second changes of one form sets status:blocked, unless a Decided: comment is newer
    than the earlier verdict (point 8).

    Args:
        view: the issue, with its PR.
        root: the root of the workspace.
        form: the form or the gate.
        verdict: approve or changes.
        text: the text after the first line.
    """
    earlier = [v for v in view.verdicts if v.form == form]
    first = "VERDICT: {} ({}, round {}, {})".format(
        verdict, form, 1 + len(earlier), view.pr["headRefOid"][:7]
    )
    must(
        "gh",
        "pr",
        "comment",
        str(view.pr["number"]),
        "--body-file",
        "-",
        cwd=root,
        stdin=first + "\n\n" + text.strip() + "\n",
    )
    if verdict == "changes" and earlier:
        last = max(earlier, key=lambda v: v.created)
        decided = any(
            c["body"].startswith("Decided:") and c["createdAt"] > last.created
            for c in view.comments
        )
        if last.verdict == "changes" and not decided:
            must(
                "gh",
                "issue",
                "edit",
                str(view.number),
                "--add-label",
                "status:blocked",
                cwd=root,
            )


# -------------------------------------------------------------------------------------#
# review_tree: a worktree that holds the head commit (closed choice 5)
def review_tree(root: Path, view: IssueView) -> Path:
    pr = view.pr
    tree = Path(root) / ".claude" / "worktrees" / "issue-{}".format(view.number)
    if tree.is_dir():
        at = subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=tree, capture_output=True, text=True
        )
        changed = subprocess.run(
            ["git", "status", "--porcelain", "--untracked-files=no"],
            cwd=tree,
            capture_output=True,
            text=True,
        )
        if at.stdout.strip() == pr["headRefOid"] and changed.stdout.strip() == "":
            return tree
    tree = Path(root) / "tmp" / "review-{}".format(pr["number"]) / "tree"
    if tree.exists():
        git(root, "worktree", "remove", "--force", str(tree))
    git(root, "fetch", "origin", "pull/{}/head".format(pr["number"]))
    git(root, "worktree", "add", "--detach", str(tree), pr["headRefOid"])
    return tree


# -------------------------------------------------------------------------------------#
# default_branch: the name of the default branch of the remote
def default_branch(root: Path) -> str:
    return must(
        "gh",
        "repo",
        "view",
        "--json",
        "defaultBranchRef",
        "--jq",
        ".defaultBranchRef.name",
        cwd=root,
    ).strip()


# -------------------------------------------------------------------------------------#
# base: the merge base of the head commit and the remote default branch (choice 4)
def base(tree: Path, root: Path) -> str:
    return git(tree, "merge-base", "HEAD", "origin/" + default_branch(root)).strip()


# -------------------------------------------------------------------------------------#
# lacked: the first file that a gate command names, that the remote default branch
# holds and the merge base of the tree lacks (closed choice 11)
def lacked(line: str, root: Path, tree: Path) -> str | None:
    """Find a file that a gate needs and the branch predates.

    A file that git ignores, or that the branch deleted, is in no such pair.

    Args:
        line: the command of the gate, with <base> replaced.
        root: the root of the workspace.
        tree: the review tree.
    Returns:
        the token of the command, or None.
    """

    # ------------------------------------------#
    # holds: whether a commit of the tree holds the path
    def holds(rev, path):
        probe = ["git", "cat-file", "-e", "{}:{}".format(rev, path)]
        return subprocess.run(probe, cwd=tree, capture_output=True).returncode == 0

    tip = merge = None
    for token in shlex.split(line):
        if token.startswith("-") or (tree / token).exists():
            continue
        if not (Path(root) / token).is_file():
            continue  # a word of the command, or a file of no checkout here
        if tip is None:
            tip = "origin/" + default_branch(root)
            merge = git(tree, "merge-base", "HEAD", tip).strip()
        if holds(tip, token) and not holds(merge, token):
            return token
    return None


# -------------------------------------------------------------------------------------#
# behind: the action of a gate that the branch is too old to run (closed choice 11)
def behind(view: IssueView, root: Path, name: str, missing: str) -> str:
    """Send the worker MERGE_LINE and post Sent:, or block after a second time.

    Args:
        view: the issue, with its open PR.
        root: the root of the workspace.
        name: the gate, as gate:<name>.
        missing: the file that the command of the gate names and the branch lacks.
    Returns:
        the line of the summary.
    """
    n, h7 = view.number, view.pr["headRefOid"][:7]
    mark = "Sent: a merge request on {}".format(h7)
    if any(c["body"].startswith(mark) for c in view.comments):
        must("gh", "issue", "edit", str(n), "--add-label", "status:blocked", cwd=root)
        return done(root, n, "review", "blocked", "a second merge request on " + h7)
    request = MERGE_LINE.format(name=name, file=missing, branch=default_branch(root))
    line = deliver(view, "{} {}".format(view.pr["url"], request), root, "review")
    must(
        "gh",
        "pr",
        "comment",
        str(view.pr["number"]),
        "--body",
        "{} to worker-{}: {}".format(mark, n, request),
        cwd=root,
    )
    return line


# -------------------------------------------------------------------------------------#
# review: the action of the state review
def review(
    view: IssueView, root: Path, rows: tuple[ReviewRow, ...], form: str | None = None
) -> str:
    """Run the gates, then the forms, then the Check: line, and post each verdict.

    Args:
        view: the issue, with its open PR.
        root: the root of the workspace.
        rows: the table Review.
        form: one form to run alone, or None for each form with no verdict on head.
    Returns:
        the line of the summary.
    """
    n, pr = view.number, view.pr
    tree = review_tree(root, view)
    names = required(view, rows)
    added = [
        f["path"]
        for f in pr.get("files") or ()
        if f["path"].startswith(PLANS) and f.get("status") == "added"
    ]
    waived = {v.form for v in view.verdicts if on_head(v, view) and void(v, view)}
    if len(added) > 1 and "gate:plan-files" not in waived:
        post(
            view, root, "gate:plan-files", "changes", "Added plans: " + ", ".join(added)
        )
        return done(root, n, "review", "gate:plan-files changes", ", ".join(added))
    outputs = {}
    for name in names:
        if not name.startswith("gate:") or name == CHECK_GATE or name in waived:
            continue
        row = next(r for r in rows if r.kind == "gate" and "gate:" + r.name == name)
        line = row.runs
        if "<base>" in line:
            line = line.replace("<base>", base(tree, root))
        missing = lacked(line, root, tree)
        if missing is not None:
            return behind(view, root, name, missing)
        code, outputs[name] = shell(line, tree)
        if code:
            post(
                view, root, name, "changes", "```\n{}\n```".format(tail(outputs[name]))
            )
            return done(root, n, "review", name + " changes", "exit {}".format(code))
    forms = [f for f in names if not f.startswith("gate:")]
    on = {f: v.verdict for f, v in head_latest(view).items()}
    todo = [form] if form else [f for f in forms if f not in on]
    results = []
    for f in todo:
        verdict, text = run_form(view, root, rows, f, tree, outputs)
        post(view, root, f, verdict, text)
        if verdict == "changes" and "plan-conflict" in text:
            must(
                "gh",
                "issue",
                "edit",
                str(n),
                "--add-label",
                "status:escalated",
                cwd=root,
            )
        on[f] = verdict
        results.append("{} {}".format(f, verdict))
    if all(on.get(f) == "approve" for f in forms) and CHECK_GATE not in on:
        check = field(view.body, "Check") or "none"
        code, output = (0, "Check: none") if check == "none" else shell(check, tree)
        verdict = "approve" if code == 0 else "changes"
        post(
            view,
            root,
            CHECK_GATE,
            verdict,
            "Check: {}\n\n```\n{}\n```".format(check, tail(output) or check),
        )
        results.append("{} {}".format(CHECK_GATE, verdict))
    return done(root, n, "review", "review", ", ".join(results) or "nothing to run")


# -------------------------------------------------------------------------------------#
# review_files: one form on files with no PR, the return printed and nothing posted
def review_files(
    paths: tuple[str, ...], root: Path, rows: tuple[ReviewRow, ...], form: str
) -> str:
    """Run the gate of the same name on the files, then the reviewer of the form.

    Args:
        paths: the files, relative to the working directory or absolute.
        root: the root of the workspace.
        rows: the table Review.
        form: the form.
    Returns:
        the return of the reviewer.
    """
    files = [str(Path(p).resolve()) for p in paths]
    gate = next((r for r in rows if r.kind == "gate" and r.name == form), None)
    lines = [
        "# Review of files, form {}".format(form),
        "",
        "## The files under review",
        "",
    ]
    lines += ["- " + f for f in files]
    if gate is not None:
        quoted = " ".join(shlex.quote(f.replace("\\", "/")) for f in files)
        line = gate.runs
        line = (
            line.replace("--diff <base>", quoted)
            if "--diff <base>" in line
            else line + " " + quoted
        )
        _, output = shell(line, Path(root))
        lines += [
            "",
            "## The output of the gate {}".format(form),
            "",
            "```",
            output,
            "```",
        ]
    name = "review-files/{}-{}.md".format(form, now().replace(":", ""))
    _, result = dispatch(
        agent_of(form, rows), root, stage(root, name, "\n".join(lines)), "part 1 of 1"
    )
    return result


# -------------------------------------------------------------------------------------#
# discardable: the three conditions of a forced removal (point 7)
def discardable(view: IssueView, root: Path, tree: Path) -> bool:
    if (view.pr or {}).get("state") != "MERGED":
        return False
    ahead = subprocess.run(
        [
            "git",
            "rev-list",
            "{}..worktree-issue-{}".format(view.pr["headRefOid"], view.number),
        ],
        cwd=root,
        capture_output=True,
        text=True,
    )
    if ahead.returncode or ahead.stdout.strip():
        return False
    return not tree.is_dir() or git(tree, "status", "--porcelain").strip() == ""


# -------------------------------------------------------------------------------------#
# remove: the action of the state merged
def remove(view: IssueView, root: Path) -> str:
    """Remove the session of a merged PR, or keep it and name its worktree (#627).

    Args:
        view: the issue, with its merged PR and its session.
        root: the root of the workspace.
    Returns:
        the line of the summary. A kept worktree reads "keep".
    """
    n, row = view.number, view.session
    tree = Path(root) / ".claude" / "worktrees" / "issue-{}".format(n)
    scratch = tree / "tmp"
    if scratch.is_dir() and any(p.is_file() for p in scratch.rglob("*")):
        return done(root, n, "merged", "keep", "{} holds files under tmp/".format(tree))
    if row is None:
        return done(root, n, "merged", "remove", "no session of worker-{}".format(n))
    proc = call("claude", "rm", row_id(row), cwd=str(root))
    if proc.returncode == 0:
        return done(root, n, "merged", "remove", row_id(row))
    token = DISCARD.search(proc.stdout + proc.stderr)
    if token and discardable(view, root, tree):
        must("claude", "rm", row_id(row), *token.group(0).split(), cwd=root)
        return done(root, n, "merged", "remove", row_id(row) + " " + token.group(0))
    refusal = (proc.stderr or proc.stdout).strip().splitlines()[:1]
    return done(root, n, "merged", "keep", "{}: {}".format(tree, " ".join(refusal)))


# -------------------------------------------------------------------------------------#
# table_root: the root whose table Review the driver reads (Output 35)
def table_root(root: Path) -> Path:
    for instance in sorted(Path(root).glob(".workflow-*/workflow.md")):
        match = re.search(
            r"^georgos:[ \t]*(.+?)[ \t]*$", instance.read_text("utf-8"), re.M
        )
        if match:
            return Path(match.group(1))
    return Path(root)


# -------------------------------------------------------------------------------------#
# gh_json: one gh read whose stdout is JSON
def gh_json(*args: str, root: Path):
    return json.loads(must("gh", *args, cwd=root) or "null")


# -------------------------------------------------------------------------------------#
# comments_of: the comments of an issue or a PR, with body, createdAt and url
def comments_of(kind: str, number: int, root: Path) -> list[dict]:
    data = gh_json(kind, "view", str(number), "--json", "comments", root=root)
    return [
        {
            "body": c.get("body") or "",
            "createdAt": c["createdAt"],
            "url": c.get("url", ""),
        }
        for c in data["comments"]
    ]


# -------------------------------------------------------------------------------------#
# pr_of: one PR in the shape of IssueView.pr, the status of each file read when needed
def pr_of(raw: dict, root: Path) -> dict:
    files = [{"path": f["path"], "status": "modified"} for f in raw.get("files") or ()]
    if any(f["path"].startswith(PLANS) for f in files):  # plan PR and gate plan-files
        rows = must(
            "gh",
            "api",
            "--paginate",
            "repos/{{owner}}/{{repo}}/pulls/{}/files".format(raw["number"]),
            "--jq",
            '.[] | select(.status == "added" or .status == "removed")'
            ' | .status + "\\t" + .filename',
            cwd=root,
        ).splitlines()
        status = {path: kind for kind, path in (row.split("\t", 1) for row in rows)}
        files = [dict(f, status=status.get(f["path"], "modified")) for f in files]
    keys = ("number", "url", "state", "headRefOid", "body", "updatedAt")
    return dict({k: raw.get(k) for k in keys}, files=files)


# -------------------------------------------------------------------------------------#
# orchestrated_of: whether the plan file of a plan PR holds ## Orchestration at its head
def orchestrated_of(pr: dict, root: Path) -> bool:
    for path in plans_of(pr):
        text = must(
            "gh",
            "api",
            "-H",
            "Accept: application/vnd.github.raw",
            "repos/{{owner}}/{{repo}}/contents/{}?ref={}".format(
                path, pr["headRefOid"]
            ),
            cwd=root,
        )
        if re.search(r"^## Orchestration\s*$", text, re.M):
            return True
    return False


# -------------------------------------------------------------------------------------#
# load: the view of each open issue, of each closed blocker and of each closed issue
# that a session still holds
def load(root: Path, numbers: tuple[int, ...] | None) -> dict[int, IssueView]:
    """Read the four sources once.

    Args:
        root: the root of the workspace.
        numbers: the issues that the call acts on, or None for every open issue. The
            views keep every open issue, so the state waiting stays derivable.
    Returns:
        the views by issue number. A closed issue has closed set.
    """
    issues = gh_json(
        "issue",
        "list",
        "--state",
        "open",
        "--limit",
        "1001",
        "--json",
        "number,title,body,labels,updatedAt",
        root=root,
    )
    if len(issues) > 1000:
        raise SystemExit("loop: more than 1000 open issues ({})".format(len(issues)))
    prs = gh_json(
        "pr",
        "list",
        "--state",
        "open",
        "--limit",
        "1000",
        "--json",
        "number,url,state,headRefOid,body,updatedAt,files,headRefName",
        root=root,
    )
    rows = sessions()
    by_branch = {p["headRefName"]: p for p in prs}
    raw = {i["number"]: dict(i, closed=False) for i in issues}
    named = {
        int(r["name"].split("-", 1)[1])
        for r in rows
        if re.fullmatch(r"worker-\d+", r.get("name") or "")
    }
    held = {n for n in named if session_of(rows, n) is not None}
    wanted = {b for i in issues for b in blockers(i.get("body") or "")}
    for n in sorted((wanted | held) - set(raw)):
        proc = call(
            "gh",
            "issue",
            "view",
            str(n),
            "--json",
            "number,title,body,labels,updatedAt,state",
            cwd=str(root),
        )
        if proc.returncode == 0:
            raw[n] = dict(json.loads(proc.stdout), closed=True)
        elif "Could not resolve" not in proc.stderr:  # no such issue: it stays out
            raise SystemExit(
                "loop: gh issue view {}: {}".format(n, proc.stderr.strip())
            )
    views = {}
    for n, item in raw.items():
        branch = "worktree-issue-{}".format(n)
        session = session_of(rows, n)
        pr = by_branch.get(branch)
        if pr is None and session is not None:
            found = gh_json(
                "pr",
                "list",
                "--head",
                branch,
                "--state",
                "all",
                "--limit",
                "1",
                "--json",
                "number,url,state,headRefOid,body,updatedAt,files,headRefName",
                root=root,
            )
            pr = found[0] if found else None
        pr = None if pr is None else pr_of(pr, root)
        active = session is not None or pr is not None
        comments = (
            comments_of("issue", n, root) if active and not item["closed"] else []
        )
        if pr is not None and pr["state"] == "OPEN":
            comments += comments_of("pr", pr["number"], root)
        verdicts = tuple(
            v for c in comments if (v := parse_verdict(c["body"], c["createdAt"]))
        )
        plan = bool(plans_of(pr))
        updated = max(item.get("updatedAt") or "", (pr or {}).get("updatedAt") or "")
        views[n] = IssueView(
            number=n,
            body=(item.get("body") or "").replace("\r\n", "\n"),
            labels=frozenset(l["name"] for l in item.get("labels") or ()),
            updated=updated,
            pr=pr,
            orchestrated=plan and pr["state"] == "OPEN" and orchestrated_of(pr, root),
            verdicts=verdicts,
            comments=tuple(comments),
            session=session,
            closed=item["closed"],
            title=item.get("title") or "",
        )
    return views


# -------------------------------------------------------------------------------------#
# states_of: the state of each view, malformed first
def states_of(
    views: dict[int, IssueView], rows: tuple[ReviewRow, ...]
) -> tuple[dict[int, tuple[str, IssueView]], dict[int, str]]:
    reasons = malformed(views)
    open_numbers = frozenset(n for n, v in views.items() if not v.closed)
    states = {}
    for n, view in sorted(views.items()):
        if n in reasons:
            states[n] = ("malformed", view)
        elif not view.closed:
            states[n] = (derive_state(view, open_numbers, rows), view)
        elif view.session is not None and (view.pr or {}).get("state") == "MERGED":
            states[n] = ("merged", view)
    return states, reasons


# -------------------------------------------------------------------------------------#
# act: the one action of a state, or None
def act(
    state: str,
    view: IssueView,
    root: Path,
    rows: tuple[ReviewRow, ...],
    meta: bool,
    fallback: bool,
    granted: bool = False,
) -> str | None:
    if state == "queued":
        return launch(view, root, meta, fallback, granted)
    if state == "stalled":
        return resume(view, root, meta)
    if state == "review":
        return review(view, root, rows)
    if state == "changes":
        return send(view, root)
    if state == "merged":
        return remove(view, root)
    return None


# -------------------------------------------------------------------------------------#
# summary: the report of run at its exit
def summary(states: dict[int, tuple[str, IssueView]], actions: list[str]) -> str:
    """Malformed and decision issues first, then each issue, the loose ends, the kept
    worktrees.

    Args:
        states: the state and the view of each issue of the last pass.
        actions: the lines of the actions of the call, and one line per malformed reason.
    Returns:
        the text that run prints.
    """

    # ------------------------------------------#
    # detail: the last action line of an issue, without its prefix
    def detail(n):
        mine = [a for a in actions if a.startswith("#{} ".format(n))]
        return mine[-1].split(" ", 1)[1] if mine else ""

    first = [n for n, (s, _) in states.items() if s in ("malformed", "decision")]
    lines = ["#{} {} {}".format(n, states[n][0], detail(n)).rstrip() for n in first]
    for n, (state, view) in sorted(states.items()):
        if n not in first:
            url = (view.pr or {}).get("url") or "-"
            lines.append("#{} {} {} {}".format(n, state, url, detail(n)).rstrip())
    for n, (state, view) in sorted(states.items()):
        if state == "ready":
            body = (view.pr or {}).get("body") or ""
            loose = body.replace("\r\n", "\n").split("Loose ends:", 1)
            if len(loose) == 2:
                lines.append("Loose ends of #{}: {}".format(n, loose[1].strip()))
    lines += ["Kept: " + a for a in actions if " keep: " in a]
    return "\n".join(lines)


# -------------------------------------------------------------------------------------#
# days_since: the whole days from a GitHub time to now
def days_since(stamp: str) -> int:
    then = datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - then).days


# -------------------------------------------------------------------------------------#
# run: repeat one pass until an issue needs the PM or no issue can advance
def run(root: Path, numbers: tuple[int, ...] | None, meta: bool, fallback: bool) -> str:
    """The command run.

    Args:
        root: the root of the workspace.
        numbers: the issues to act on, or None for every open issue.
        meta: pass --meta to each launch.
        fallback: pass --fallback to each launch.
    Returns:
        the summary.
    """
    rows = read_table(table_root(root))
    limit = worker_limit(root)
    actions = []
    while True:
        views = load(root, numbers)
        states, reasons = states_of(views, rows)
        mine = {n: sv for n, sv in states.items() if numbers is None or n in numbers}
        actions += [
            "#{} {}".format(n, r)
            for n, r in reasons.items()
            if n in mine and "#{} {}".format(n, r) not in actions
        ]
        busy = sum(  # a done row of a closed issue holds no slot
            1
            for view in views.values()
            if view.session is not None
            and (live(view.session) or not view.closed)
            and (view.pr or {}).get("state") != "MERGED"
        )
        queued = sorted(
            (n for n, (s, _) in mine.items() if s == "queued"),
            key=lambda n: (priority(mine[n][1].body), n),
        )
        acted = 0
        for n in queued:
            if limit is not None and busy >= limit:
                break
            actions.append(launch(mine[n][1], root, meta, fallback))
            busy, acted = busy + 1, acted + 1
        for n, (state, view) in sorted(mine.items()):
            if state == "merged" and view.session is None:
                continue  # nothing to remove
            if state in ("stalled", "review", "changes", "merged"):
                line = act(state, view, root, rows, meta, fallback)
                actions.append(line)
                acted += " keep: " not in line  # a kept session waits for the PM
        found = {s for s, _ in mine.values()}
        if found & {"ready", "blocked", "escalated", "malformed"} or (
            not acted and "running" not in found
        ):
            return summary(mine, actions)
        time.sleep(seconds("PASS", 60))


# -------------------------------------------------------------------------------------#
# status: one line per open issue, or one JSON array of every issue, with no action
def status(root: Path, as_json: bool = False) -> str:
    """Report the issues without any action.

    Args:
        root: the root of the workspace.
        as_json: print the JSON array of every issue, open and closed, instead of the
            text lines of the open issues.
    Returns:
        the text lines, or one JSON line with an object per issue sorted by number.
    """
    rows = read_table(table_root(root))
    views = load(root, None)
    states, reasons = states_of(views, rows)
    if as_json:
        items = []
        for n, view in sorted(views.items()):
            pr_state = (view.pr or {}).get("state")
            items.append(
                {
                    "number": n,
                    "title": view.title,
                    "state": "merged" if view.closed else states[n][0],
                    "blocked_by": list(blockers(view.body)),
                    "pr": (view.pr or {}).get("url"),
                    "active": not view.closed
                    and (view.session is not None or pr_state == "OPEN"),
                }
            )
        return json.dumps(items)
    lines = []
    for n, (state, view) in sorted(states.items()):
        if view.closed:
            continue
        line = "#{} {} {}".format(n, state, (view.pr or {}).get("url") or "-")
        if n in reasons:
            line += " " + reasons[n]
        if view.session is None and view.updated:
            line += " {} days since the last event".format(days_since(view.updated))
        lines.append(line)
    return "\n".join(lines)


# -------------------------------------------------------------------------------------#
# step: the one action that the state of one issue requires
def step(root: Path, number: int, meta: bool, granted: bool = False) -> str:
    rows = read_table(table_root(root))
    states, reasons = states_of(load(root, (number,)), rows)
    if number not in states:
        raise SystemExit("loop: #{} is no open issue".format(number))
    state, view = states[number]
    if state == "malformed":
        return "#{} malformed: {}".format(number, reasons[number])
    return act(
        state, view, root, rows, meta, False, granted
    ) or "#{} {}: no action".format(number, state)


# -------------------------------------------------------------------------------------#
# review_pr: the command review --pr, once
def review_pr(root: Path, number: int, form: str | None) -> str:
    raw = gh_json("pr", "view", str(number), "--json", "body", root=root)
    match = re.search(r"Closes #(\d+)", raw.get("body") or "")
    if match is None:
        raise SystemExit("loop: PR #{} has no Closes #<N> line".format(number))
    n = int(match.group(1))
    views = load(root, (n,))
    pr = views[n].pr if n in views else None
    if pr is None or pr["number"] != number or pr["state"] != "OPEN":
        raise SystemExit(
            "loop: PR #{} is not the open PR of the branch worktree-issue-{}".format(
                number, n
            )
        )
    return review(views[n], root, read_table(table_root(root)), form)


# -------------------------------------------------------------------------------------#
# main: parse the command and print its result
def main(argv: list[str]) -> int:
    """Run one command of the module docstring.

    Args:
        argv: the arguments after the script name.
    Returns:
        0 after the command printed its result. A failure exits 1 with its reason.
    """
    parser = argparse.ArgumentParser(prog="loop.py")
    sub = parser.add_subparsers(dest="command", required=True)
    p_run = sub.add_parser("run")
    p_run.add_argument("--issue", type=int, action="append")
    p_run.add_argument("--fallback", action="store_true")
    p_run.add_argument("--meta", action="store_true")
    p_step = sub.add_parser("step")
    p_step.add_argument("--issue", type=int, required=True)
    p_step.add_argument("--meta", action="store_true")
    p_step.add_argument("--cap-granted", action="store_true")
    p_status = sub.add_parser("status")
    p_status.add_argument("--json", action="store_true")
    p_review = sub.add_parser("review")
    target = p_review.add_mutually_exclusive_group(required=True)
    target.add_argument("--pr", type=int)
    target.add_argument("--files", nargs="+")
    p_review.add_argument("--form")
    args = parser.parse_args(argv)
    sys.stdout.reconfigure(encoding="utf-8")
    root = Path.cwd()
    if args.command == "run":
        numbers = tuple(args.issue) if args.issue else None
        print(run(root, numbers, args.meta, args.fallback))
    elif args.command == "step":
        print(step(root, args.issue, args.meta, args.cap_granted))
    elif args.command == "status":
        print(status(root, args.json))
    elif args.files:
        if not args.form:
            parser.error("review --files needs --form")
        print(
            review_files(
                tuple(args.files), root, read_table(table_root(root)), args.form
            )
        )
    else:
        print(review_pr(root, args.pr, args.form))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except SystemExit as stop:
        if isinstance(stop.code, str):
            print(stop.code, file=sys.stderr)
            sys.exit(1)
        raise
