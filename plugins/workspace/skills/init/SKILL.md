---
name: init
description: >
  Use when the user runs /workspace:init at the root of a project, or asks to turn a git
  repository into a workspace of the workspace plugin. Writes the settings keys, the issue
  template, the workflow instance, the register, the rules copy and the labels, then commits
  the files that it wrote. Asks one question before it writes the trust entry. A rerun
  overwrites the settings keys, the issue template and the rules copy, and skips every other
  file of the project that exists.
user-invocable: true
argument-hint: "[--workflow <type>] [--prune-labels]"
allowed-tools: Read, Write, Edit, Bash, Glob, Grep, AskUserQuestion
---

# Init

The skill turns the git repository at the working directory into a workspace. `<root>` is the
working directory. `--workflow <type>` names a
file of `${CLAUDE_PLUGIN_ROOT}/templates/workflows/` without its extension, and the default
type is `general`. `--prune-labels` adds the cleanup of the default labels of GitHub to step 8.

Run the steps in order. Each step that writes a file adds the file to the list of the report.

## 1. The four conditions that stop the skill

1. Run `git rev-parse --show-toplevel`. When it fails, or when its output and `<root>`
   resolve to two different directories, print
   `workspace:init: run it at the top level of a git repository` and stop.
2. Run `git rev-parse HEAD`. When it fails, print
   `workspace:init: the repository has no commit` and stop.
3. When `<root>/.workflow-<type>/workflow.md` does not exist and no file
   `${CLAUDE_PLUGIN_ROOT}/templates/workflows/<type>.md` exists, stop and list the `.md`
   files of that directory.
4. Read the frontmatter of each `<root>/.workflow-*/workflow.md`. When an instance of another
   name holds `type: <type>`, stop and name it. One type has one instance in a project.

## 2. Whether a parent directory holds a workspace

`nested` is true when a strict parent directory of `<root>` holds `.georgos/workspace.md`. A
project under such a parent loads the rules of that parent, so step 7 copies no rules.

## 3. Settings

Merge the key `agent` and the entry `workspace@georgos` of `enabledPlugins` into
`<root>/.claude/settings.json`, and create the file when it is absent:

```json
{
  "agent": "workspace:pm",
  "enabledPlugins": {
    "workspace@georgos": true
  }
}
```

Set `agent` to `workspace:pm`, and replace a stale value. In `enabledPlugins`, set the entry
`workspace@georgos` to `true`. Keep every other key and every other entry. Write valid JSON.

`workspace:pm` is the agent of the plugin, and a bare `pm` loads no agent. The entry of
`enabledPlugins` enables the plugin at the scope of the project.

## 4. Issue template

Copy `${CLAUDE_PLUGIN_ROOT}/templates/task.md` to `<root>/.github/ISSUE_TEMPLATE/task.md`.
Create the directories, and overwrite the file when it exists.

## 5. Instance

When `<root>/.workflow-<type>/workflow.md` exists, skip the step. Else write the file from
`${CLAUDE_PLUGIN_ROOT}/templates/workflows/<type>.md`. The frontmatter holds `type: <type>`
and `instance: <type>`. Then copy the legend, flow, cadence and reroute sections of the
definition in full. No other file lives in the instance, because the issues and the PRs hold
the state.

## 6. Register

When `<root>/.georgos/workspace.md` exists, skip the step. Else write it with the title
`# <folder name>: the register of the workspace`, the heading `## Projects`, and one table
of one row:

```markdown
| Project | Repository | Root | Kind | Workflow | Guest | Onboarded | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| <folder name> | <repository> | `./` | code | <type> | no | <YYYY-MM-DD> | active |
```

`<folder name>` is the name of the directory `<root>`. `<repository>` is the output of
`gh repo view --json nameWithOwner -q .nameWithOwner`, or `none` when the command fails.
The date is the date of the run.

## 7. Rules

When `nested` is true, skip the step. Else copy `${CLAUDE_PLUGIN_ROOT}/rules/workspace.md` to
`<root>/.claude/rules/workspace.md`, and overwrite the file when it exists. Claude Code loads
the file in every session of the project, the subagents included. A rule of the project goes
into another file of `.claude/rules/`.

## 8. Labels

When `gh` reports no remote repository, print `no GitHub remote: labels skipped` and continue
with step 9.

With `--prune-labels`, clean the default labels first:

1. When `enhancement` exists, run `gh label edit enhancement --name feature`, or run
   `gh label delete enhancement --yes` when `feature` exists.
2. Run `gh label delete <label> --yes` for each of `documentation`, `duplicate`,
   `good first issue`, `help wanted`, `invalid`, `question` and `wontfix` that exists.

Then run `gh label create <label> --force` for each of the seven labels `bug`, `feature`,
`structure`, `idea`, `status:blocked`, `status:escalated` and `status:decision`. The driver
of the plugin launches no worker for an issue with `idea` or `status:decision`.

Without `--prune-labels`, delete and rename no label.

## 9. Trust

A worker starts with `claude --bg` from `<root>`, and that launch needs a trust entry for
`<root>` in `<config>`. `<config>` is the `.claude.json` that Claude Code reads:
`$CLAUDE_CONFIG_DIR/.claude.json` when the environment holds `CLAUDE_CONFIG_DIR`, and
`~/.claude.json` otherwise.
State these three facts to the user before the question:

- The script `${CLAUDE_PLUGIN_ROOT}/scripts/trust_root.py` writes two entries of `<root>`
  under `projects` of `<config>`, one per slash spelling, each with
  `hasTrustDialogAccepted: true`. It changes no other entry.
- The command that removes the entries is
  `python "${CLAUDE_PLUGIN_ROOT}/scripts/trust_root.py" --remove <root>`.
- A worker launch from `<root>` fails until the entry exists.

Then ask one `AskUserQuestion`: "Write the trust entry of `<root>` into `<config>`?",
with the options yes and no. On yes, run
`python "${CLAUDE_PLUGIN_ROOT}/scripts/trust_root.py" <root>`. On no, write nothing, and state
that a worker launch from this root fails until the entry exists.

## 10. The `.gitignore` entry

Append the line `.workflow-*/` to `<root>/.gitignore` when the file holds no such line. Create
the file when it is absent.

## 11. Commit

`<files>` is the list of the files that this run wrote and that git does not ignore. The
commit holds these files and no other file, whatever the index held before the run.

1. When `git check-ignore -q .claude/settings.json` exits 0, put `.claude/settings.json` in
   `<files>` although git ignores it. Stage it with `git add -f`, and name the ignore rule that
   `git check-ignore -v .claude/settings.json` prints in the report. A worker worktree holds
   only tracked files, so a worker loads the plugin only when git tracks the settings file.
2. Name in the report each other file that the run wrote and that git ignores.
3. Run `git add` on the other files of `<files>`.
4. When `git diff --cached --quiet -- <files>` exits 0, skip the commit.
5. Else run `git commit -m "workspace:init" -- <files>` on the branch that `HEAD` names. The
   pathspec excludes every other staged change from the commit.

## 12. Report

Print one block:

```
workspace:init → <root>  (type: <type>, nested: <yes|no>)
  written:  <each file that the run wrote>
  skipped:  <each file that existed, or none>
  ignored:  <each written file that git ignores, or none>
  settings: agent, enabledPlugins.workspace@georgos
  labels:   <created, with the pruned ones, or: no GitHub remote: labels skipped>
  trust:    <yes: written | no: not written>
  commit:   <hash, with the -f rule when it applied | skipped: empty diff>
```

## Rerun

A rerun overwrites the keys of step 3, the issue template of step 4 and the rules copy of
step 7. It skips every other file that exists, `.georgos/workspace.md` and
`.workflow-<type>/workflow.md` included. The skill copies no agent and no skill.
