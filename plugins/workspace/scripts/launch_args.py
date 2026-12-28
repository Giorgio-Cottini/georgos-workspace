"""The model and the effort of a worker launch.

Usage: python launch_args.py --issue N [--meta]

The script holds the rule, and pm.md points here. It reads the body of the issue, the
closed PRs of the branch worktree-issue-<N> and the removals of status:blocked with gh.
GOAL_CHECK_GH replaces the gh executable, which the tests use.

Model. `opus` on every launch. Another model runs only when the author names it.

Effort. `high` when the Check: line of the body holds the substring `workspace-docs/`, when
the Migration: value is not `none`, or on route 3 of /meta (--meta). `medium` otherwise, also
when the body has neither line. A command verifies the form of a document under
workspace-docs/ and not its content. A migration needs a review of a wide set of dependents.
No launch takes `low`, and no label sets the effort.

Relaunch. Each failed PR, a closed PR of the branch with no merge, and each removal of
status:blocked is one relaunch. One relaunch raises the effort by one level, up to `xhigh`.
The model stays: one model keeps one cache and one thinking history.

Cap. The script walks the relaunches from 1 to the count, and the effort of relaunch i is
the effort after its step. The cap holds when at least 2 of the relaunches 1 to count - 1
ran at `xhigh`.

Output: one JSON line {"model", "effort", "relaunches", "cap", "rules"}. `rules` holds, in
this order, each of `Check: workspace-docs/`, `Migration`, `/meta route 3`,
`relaunch <count>` and `cap` that applied, for the comment of the PM.

Exit codes: 0 on an answer. A failure of gh raises SystemExit with its message. A flag
outside the usage line exits 2 with the usage line.
"""

# stdlib
import argparse
import json
import os
import re
import shlex
import subprocess
import sys

LEVELS = ("medium", "high", "xhigh")
MODEL = "opus"  # the model of every launch
CHECK = re.compile(r"^Check:[ \t]*(.+?)[ \t]*$", re.M)
MIGRATION = re.compile(r"^Migration:[ \t]*(.+?)[ \t]*$", re.M)
UNBLOCKED = (
    '[.[] | select(.event == "unlabeled" and .label.name == "status:blocked")] | length'
)


# -------------------------------------------------------------------------------------#
# up: the effort one level above, capped at the last level
def up(effort):
    """The level above effort, or effort itself at the last level."""
    return LEVELS[min(LEVELS.index(effort) + 1, len(LEVELS) - 1)]


# -------------------------------------------------------------------------------------#
# gh: one gh command, with the executable that GOAL_CHECK_GH names
def gh(cwd, *args):
    """One gh command. GOAL_CHECK_GH replaces the executable, which the tests use.

    Args:
        cwd: the directory gh runs in.
        args: the arguments of gh.
    Returns:
        The stdout of gh. Raises SystemExit on a nonzero exit.
    """
    seam = os.environ.get("GOAL_CHECK_GH", "gh")
    argv = shlex.split(seam, posix=os.name != "nt") + list(args)  # posix split eats \
    proc = subprocess.run(
        argv, cwd=cwd, capture_output=True, text=True, encoding="utf-8"
    )
    if proc.returncode:
        raise SystemExit(
            "launch_args: gh {} failed: {}".format(args[0], proc.stderr.strip())
        )
    return proc.stdout


# -------------------------------------------------------------------------------------#
# relaunches: the failed PRs of the branch and the removals of status:blocked
def relaunches(cwd, number):
    """The number of earlier launches of the issue that ended without a merge.

    Args:
        cwd: the directory gh runs in.
        number: the issue number, as a string.
    Returns:
        The count of closed unmerged PRs of worktree-issue-<N> plus the count of
        unlabeled events of status:blocked.
    """
    closed = json.loads(
        gh(
            cwd,
            "pr",
            "list",
            "--head",
            "worktree-issue-" + number,
            "--state",
            "closed",
            "--json",
            "number,mergedAt",
        )
    )
    failed = sum(pr["mergedAt"] is None for pr in closed)
    pages = gh(
        cwd,
        "api",
        "--paginate",
        "repos/{owner}/{repo}/issues/" + number + "/events",
        "--jq",
        UNBLOCKED,
    )
    return failed + sum(int(line) for line in pages.split())  # one count per page


# -------------------------------------------------------------------------------------#
# launch: the model, the effort and the rules of one launch
def launch(cwd, number, meta):
    """Apply the rule of the module docstring to one issue.

    Args:
        cwd: the directory gh runs in.
        number: the issue number, as a string.
        meta: True for a launch of route 3 of /meta.
    Returns:
        A dict of the model, the effort, the relaunch count, the cap and the rules.
    """
    body = json.loads(gh(cwd, "issue", "view", number, "--json", "body"))["body"]
    check = CHECK.search(body)
    migration = MIGRATION.search(body)
    docs = check is not None and "workspace-docs/" in check.group(1)
    migrates = migration is not None and migration.group(1) != "none"
    effort = "high" if docs or migrates or meta else "medium"
    rules = [
        name
        for name, holds in (
            ("Check: workspace-docs/", docs),
            ("Migration", migrates),
            ("/meta route 3", meta),
        )
        if holds
    ]
    count = relaunches(cwd, number)
    efforts = []  # the effort of each relaunch, after its step
    for _ in range(count):
        effort = up(effort)
        efforts.append(effort)
    cap = efforts[:-1].count("xhigh") >= 2
    if count:
        rules.append("relaunch {}".format(count))
    if cap:
        rules.append("cap")
    return {
        "model": MODEL,
        "effort": effort,
        "relaunches": count,
        "cap": cap,
        "rules": rules,
    }


# -------------------------------------------------------------------------------------#
# main: print the launch arguments of one issue as one JSON line
def main(argv):
    """Parse the arguments and print the answer.

    Args:
        argv: the arguments of the module docstring.
    Returns:
        0 after one JSON line.
    """
    parser = argparse.ArgumentParser(prog="launch_args.py")
    parser.add_argument("--issue", required=True)
    parser.add_argument("--meta", action="store_true")
    args = parser.parse_args(argv)
    result = launch(os.getcwd(), args.issue, args.meta)
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
