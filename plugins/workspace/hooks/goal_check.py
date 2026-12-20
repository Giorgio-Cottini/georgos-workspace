"""Stop hook of the workspace plugin. Blocks the stop while the issue has an open task or
its Check: fails.

Usage: python goal_check.py   (stdin: the Stop hook payload)

Registered in hooks/hooks.json, so it fires at every stop of every session that has the
plugin. It acts only on a worker branch, which `claude --worktree issue-<N>` names
worktree-issue-<N>; on any other branch it exits 0 at once. On that branch it acts only on
the session launched for the issue: when the transcript that the payload names is readable,
its first user entry must open with `Resolve issue #<N>` for the N of the branch, or the
hook exits 0 before any gh call. A session that only inspects a worktree stops freely.

Exit 0 lets the worker stop. Exit 2 blocks the stop and hands stderr to the worker as its
next instruction. The branch names the issue, the issue body names the check, and bash runs
it: Git Bash on Windows, so test, !, && and gh behave as on POSIX. Five failing rounds block,
and each comments its command, exit code and output on the issue; the sixth labels the
issue status:blocked, comments the last output, and lets the worker stop. The round
counter lives in the git dir of the worktree, so it dies with it.
A relaunch in the same worktree finds the counter past the cap: while the label stays, the
hook stays quiet; once the PM removes the label, the counter restarts at round 1.
An issue body that holds a section ## Tasks with an unticked `- [ ]` line is not done: after
the status:escalated exit and before the Check: runs, the hook blocks the stop and comments
the open lines. That failure spends a round of the same counter and the same cap as a failed
check. A stop with no open task and a Check: that passes or reads none deletes the counter.
An issue labeled status:escalated holds a doubt the worker judged unsafe and stopped on: the
hook runs no check and exits 0 until the PM removes the label.
A turn that ended on an API error is no attempt: when the last assistant entry of the
transcript that the payload names carries isApiErrorMessage, or a text that opens with
"API Error", the hook exits 0 before any gh call, and spends no round. A stop while a
background subagent of the session runs is no attempt either: when the last turn of the
transcript holds a tool result with the status async_launched and no later notice of the end
of that agent, the hook names the running agents on stderr and exits 0 before any gh call
(#610). A turn starts at a user entry that is neither a tool result nor a task notification,
so a launch whose end never arrives holds only the stops of its own turn.
The guard: a command Check: runs only when the author of the issue has the permission admin,
maintain or write on the repository, because on a public repository any GitHub user opens an
issue, and the hook runs its Check: line as a shell command. On any other answer, a failed
permission call included, the hook treats the line as `none`, and comments the reason on
the issue at the first such stop of each session. The mark goal_check.refused in the git dir
holds the id of the last session that got the comment. The whole Check: line runs in one bash, so
a line of several commands runs as written (#639).
"""

# stdlib
import json
import os
import re
import shlex
import subprocess
import sys

MAX_ROUNDS = 5
ROUNDS_NAME = "goal_check.rounds"
BLOCKED = "status:blocked"
ESCALATED = "status:escalated"
BRANCH = re.compile(r"^worktree-issue-(\d+)$")
CHECK = re.compile(r"^Check:[ \t]*(.+?)[ \t]*$", re.M)
LAUNCH = re.compile(r"^Resolve issue #(\d+)\b")
TASKS = re.compile(r"^## Tasks[ \t]*$")
OPEN = re.compile(r"^\s*- \[ \] (.*)$")
OUTPUT_CAP = 4000
TRUSTED = ("admin", "maintain", "write")
LAUNCHED = "async_launched"  # the status of the tool result of a background agent
NOTIFICATION = "<task-notification>"  # the opening of the notice of an agent's end
REFUSED_NAME = "goal_check.refused"  # marks the comment of a refusal as posted
REFUSED = (
    "goal_check: the `Check:` line did not run. The author of the issue, {}, has the "
    "permission {} on the repository, and the hook runs a `Check:` only for admin, "
    "maintain or write."
)
REFUSED_FAILED = (
    "goal_check: the `Check:` line did not run, because the permission call failed for "
    "the author of the issue, {}. The hook runs a `Check:` only for admin, maintain or "
    "write."
)
FAILED = "unknown: the permission call failed"


# ---#
def git(cwd, *args):
    """One git command in cwd. Raises on failure, because a hook that guesses is worse."""
    proc = subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True)
    if proc.returncode:
        raise SystemExit(
            "goal_check: git {} failed: {}".format(" ".join(args), proc.stderr.strip())
        )
    return proc.stdout.strip()


# ---#
def gh(cwd, *args):
    """One gh command, which ends the hook on a failed call."""
    argv = gh_argv() + list(args)
    proc = subprocess.run(argv, cwd=cwd, capture_output=True, text=True)
    if proc.returncode:
        raise SystemExit(
            "goal_check: gh {} failed: {}".format(args[0], proc.stderr.strip())
        )
    return proc.stdout


# ---#
def bash_path():
    """The bash that runs the Check. Raises when Git Bash is missing on Windows.

    Returns:
        "bash" on POSIX. On Windows CLAUDE_CODE_GIT_BASH_PATH, else bin/bash.exe three
        levels above `git --exec-path`. Never a PATH lookup, which finds the WSL bash.
    """
    if os.name != "nt":
        return "bash"
    path = os.environ.get("CLAUDE_CODE_GIT_BASH_PATH")
    if not path:
        exec_path = subprocess.run(
            ["git", "--exec-path"], capture_output=True, text=True, check=True
        ).stdout.strip()  # <root>/mingw64/libexec/git-core
        root = os.path.dirname(os.path.dirname(os.path.dirname(exec_path)))
        path = os.path.join(root, "bin", "bash.exe")
    if not os.path.isfile(path):
        raise SystemExit("goal_check: Git Bash not found at {}".format(path))
    return path


# ---#
def check_command(body):
    """The whole Check: line of the body, which main runs in one bash as written."""
    match = CHECK.search(body)
    if match is None:
        raise SystemExit("goal_check: the issue has no Check: line")
    return match.group(1)


# ---#
def gh_argv():
    """The argv prefix of every gh call.

    Returns:
        The split of GOAL_CHECK_GH, which the test sets to its stub, else ["gh"].
    """
    seam = os.environ.get("GOAL_CHECK_GH", "gh")
    return shlex.split(seam, posix=os.name != "nt")  # posix split eats \


# ---#
def may_run_check(cwd, author):
    """Whether the author of the issue may have its Check: line run.

    Args:
        cwd: the cwd of the session, where gh runs.
        author: the login of the author of the issue.
    Returns:
        A tuple of the verdict and the permission. On exit 0 of the permission call, whether
        the stripped answer is in TRUSTED, with the answer. On any other exit,
        (False, "unknown: the permission call failed"), because a failed call never ends
        the hook.
    """
    path = "repos/{owner}/{repo}/collaborators/" + author + "/permission"
    proc = subprocess.run(
        gh_argv() + ["api", path, "--jq", ".permission"],
        cwd=cwd,
        capture_output=True,
        text=True,
    )
    if proc.returncode:
        return False, FAILED
    answer = proc.stdout.strip()
    return answer in TRUSTED, answer


# ---#
def open_tasks(body):
    """The text of each unticked line of the section ## Tasks of the body, in order.

    The section starts at a line `## Tasks` and ends at the next line that opens with `# ` or
    `## `, or at the end of the body. A body with no such section has no open task.
    """
    tasks, inside = [], False
    for line in body.splitlines():
        if not inside:
            inside = TASKS.match(line) is not None
            continue
        if line.startswith(("# ", "## ")):
            break
        match = OPEN.match(line)
        if match:
            tasks.append(match.group(1))
    return tasks


# ---#
def ended_on_api_error(transcript):
    """Whether the last assistant entry of the transcript is an API error.

    Args:
        transcript: the transcript_path of the Stop payload, or None.
    Returns:
        False when the payload names no transcript or the file is absent, because then
        no entry shows an error.
    """
    if not transcript or not os.path.isfile(transcript):
        return False
    with open(transcript, encoding="utf-8") as handle:
        lines = handle.readlines()
    for line in reversed(lines):  # the last assistant entry sits near the end
        if not line.strip():
            continue
        entry = json.loads(line)
        if entry.get("type") != "assistant":
            continue
        if entry.get("isApiErrorMessage"):
            return True
        content = entry["message"]["content"]
        if isinstance(content, str):
            return content.startswith("API Error")
        return any(
            block.get("type") == "text"
            and block.get("text", "").startswith("API Error")
            for block in content
        )
    return False


# ---#
def background_running(transcript):
    """Whether the last turn launched a background agent and holds no notice of its end.

    Args:
        transcript: the transcript_path of the Stop payload, or None.
    Returns:
        Whether running_agents(transcript) holds an agent.
    """
    return bool(running_agents(transcript))


# ---#
def running_agents(transcript):
    """The agents that the last turn launched in the background and that have not ended.

    Args:
        transcript: the transcript_path of the Stop payload, or None.
    Returns:
        The sorted agentId of each tool result of the last turn with the status
        async_launched, whose `<task-id><agentId></task-id>`, the task notification of its
        end, no later entry holds. A turn starts where turn_start says, so a launch of an
        earlier turn never holds a stop. An empty list with no readable transcript.
    """
    if not transcript or not os.path.isfile(transcript):
        return []
    running = set()
    with open(transcript, encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            entry = json.loads(line)
            if turn_start(entry):
                running = set()
            result = entry.get("toolUseResult")
            if isinstance(result, dict) and result.get("status") == LAUNCHED:
                if not result.get("agentId"):
                    raise SystemExit("goal_check: a background launch holds no agentId")
                running.add(result["agentId"])
                continue
            text = json.dumps(entry, ensure_ascii=False)
            running = {
                a for a in running if "<task-id>{}</task-id>".format(a) not in text
            }
    return sorted(running)


# ---#
def turn_start(entry):
    """Whether a transcript entry opens a turn.

    Args:
        entry: one parsed line of the transcript.
    Returns:
        True for a user entry that is not meta, holds no tool result, and whose text does
        not open with `<task-notification>`, because a notification of one agent ends no
        wait on the others.
    """
    if entry.get("type") != "user" or entry.get("isMeta"):
        return False
    content = entry["message"]["content"]
    if not isinstance(content, str) and any(
        block.get("type") == "tool_result" for block in content
    ):
        return False
    return not entry_text(entry).lstrip().startswith(NOTIFICATION)


# ---#
def entry_text(entry):
    """The text of a transcript entry: the string content, or its text blocks joined."""
    content = entry["message"]["content"]
    if isinstance(content, str):
        return content
    return "".join(b.get("text", "") for b in content if b.get("type") == "text")


# ---#
def launched_for(transcript, number):
    """Whether the session of the transcript was launched to resolve issue number.

    Args:
        transcript: the transcript_path of the Stop payload, or None.
        number: the issue number of the branch, as a string.
    Returns:
        True when the payload names no readable transcript, because then nothing tells a
        worker from another session and the hook acts as before. Otherwise whether the
        first user entry that is not meta opens with the launch prompt for number.
    """
    if not transcript or not os.path.isfile(transcript):
        return True
    with open(transcript, encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            entry = json.loads(line)
            if entry.get("type") != "user" or entry.get("isMeta"):
                continue
            match = LAUNCH.match(entry_text(entry).lstrip())
            return match is not None and match.group(1) == number
    return False


# ---#
def read_text(path):
    """The text of a file, or None when it does not exist."""
    if not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as handle:
        return handle.read()


# ---#
def read_rounds(path):
    if not os.path.exists(path):
        return 0
    with open(path, encoding="utf-8") as handle:
        return int(handle.read().strip() or 0)


# ---#
def main():
    payload = json.load(sys.stdin)
    cwd = payload.get("cwd") or os.getcwd()
    # Every session with the plugin stops through here: no repository, or no commit yet,
    # is not a worker branch, and the hook leaves quietly.
    head = subprocess.run(
        ["git", "-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"],
        capture_output=True,
        text=True,
    )
    match = BRANCH.search(head.stdout.strip()) if head.returncode == 0 else None
    if match is None:
        return  # not a worker branch
    number = match.group(1)
    if not launched_for(payload.get("transcript_path"), number):
        return  # a session that only inspects the worktree, not its worker
    if ended_on_api_error(payload.get("transcript_path")):
        return  # an API error cut the turn: no attempt, no round, no comment
    agents = running_agents(payload.get("transcript_path"))
    if agents:  # the worker waits on a background subagent: no attempt, no round
        sys.stderr.write(
            "goal_check: no round while background agents run: {}\n".format(
                ", ".join(agents)
            )
        )
        return
    issue = json.loads(gh(cwd, "issue", "view", number, "--json", "body,labels,author"))
    labels = {label["name"] for label in issue["labels"]}
    if ESCALATED in labels:
        return  # the worker stopped on an unsafe doubt: the PM decides, not the check
    # The Check: is written relative to the repository root, whatever the session cwd is.
    root = git(cwd, "rev-parse", "--show-toplevel")
    tasks = open_tasks(issue["body"])
    if tasks:
        verdict = "open tasks under ## Tasks: {}".format(len(tasks))
        output = "\n".join("- [ ] " + task for task in tasks)
        spend_round(cwd, root, number, labels, "## Tasks", verdict, output)
        return
    command = check_command(issue["body"])
    if command != "none":
        author = issue["author"]["login"]
        trusted, permission = may_run_check(cwd, author)
        if not trusted:
            refused = os.path.join(
                root, git(root, "rev-parse", "--git-dir"), REFUSED_NAME
            )
            session = payload.get("session_id") or ""
            if read_text(refused) != session:  # one comment per session, not per stop
                if permission == FAILED:
                    body = REFUSED_FAILED.format(author)
                else:
                    body = REFUSED.format(author, permission)
                gh(cwd, "issue", "comment", number, "--body", body)
                with open(refused, "w", encoding="utf-8") as handle:
                    handle.write(session)
            command = "none"
    if command != "none":
        result = subprocess.run(
            [bash_path(), "-c", command], cwd=root, capture_output=True, text=True
        )
        if result.returncode:
            verdict = "`{}` exited {}".format(command, result.returncode)
            output = (result.stdout + result.stderr).strip()[-OUTPUT_CAP:]
            spend_round(cwd, root, number, labels, "Check:", verdict, output)
            return
    path = rounds_path(root)
    if os.path.exists(path):
        os.remove(path)  # nothing open and nothing failing: the loop is over


# ---#
def rounds_path(root):
    """The round counter, in the git dir of the worktree, so it dies with it."""
    return os.path.join(root, git(root, "rev-parse", "--git-dir"), ROUNDS_NAME)


# ---#
def spend_round(cwd, root, number, labels, what, verdict, output):
    """Count one failed stop, comment it on the issue, and block it below the cap.

    Args:
        cwd: the cwd of the session, where gh runs.
        root: the root of the worktree, whose git dir holds the counter.
        number: the issue number, as a string.
        labels: the label names of the issue.
        what: the failing gate, `Check:` or `## Tasks`.
        verdict: the round line after its `goal_check round <r> of 5: ` prefix.
        output: the text of the fenced block of the comment.
    Returns:
        None past the cap. Below it, exits 2 with the verdict and the output on stderr.
    """
    path = rounds_path(root)
    rounds = read_rounds(path)
    blocked = BLOCKED in labels
    if rounds > MAX_ROUNDS and not blocked:
        rounds = 0  # the PM removed the label and relaunched: a fresh loop
    rounds += 1
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(str(rounds))
    if rounds > MAX_ROUNDS + 1:
        return  # already labeled and commented: a blocked worker stops quietly
    if rounds > MAX_ROUNDS:
        gh(cwd, "issue", "edit", number, "--add-label", BLOCKED)
        gh(
            cwd,
            "issue",
            "comment",
            number,
            "--body",
            "goal_check: {} failed {} times. Last output:\n\n```\n{}\n```".format(
                what, rounds, output
            ),
        )
        return
    verdict = "goal_check round {} of {}: {}".format(rounds, MAX_ROUNDS, verdict)
    gh(
        cwd,
        "issue",
        "comment",
        number,
        "--body",
        "{}\n\n```\n{}\n```".format(verdict, output),
    )
    sys.stderr.write("{}.\n{}\n".format(verdict, output))
    sys.exit(2)


if __name__ == "__main__":
    main()
