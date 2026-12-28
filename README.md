> An agent that installs these plugins for a user follows [`INSTALL.md`](INSTALL.md).

# georgos-workspace

This repository is the marketplace `georgos` of Claude Code. It holds three plugins: the core
`workspace` and the two addons `workspace-project` and `workspace-desktop`.

## The plugins

`workspace`, the core, runs the issue workflow of a project on Claude Code and GitHub. The PM
is the main session at the root of the project. It writes each piece of work as a GitHub
issue with a goal and a check command. `/workspace:init` turns a git repository into a
workspace of the plugin.

The command `/workspace:schedule` starts the driver `scripts/loop.py`. The driver launches one
worker for each issue that is ready. A worker is a background session of Claude Code in its
own git worktree. The worker resolves its issue and opens a pull request. The driver then
runs the reviewer agents on the pull request and sends their findings to the worker. The PM
merges each pull request that the reviewers approved and whose check command passes.

`workspace-project` adds the Project tier, for work of four tasks or more. Its brainstorm skill
writes a spec. Its plan skill turns the spec into a plan of blocks and opens one issue per
block. Its agents run the tasks of a plan and review the spec and the plan. It also holds the
plan monitor, a page of the plan run, which is off by default.

`workspace-desktop` adds panes and bands to the Claude desktop app. The panes are the Notes
pane, the Process pane with the state of each issue of the run, and the Agents pane. The bands
are the agents band and the brainstorm progress band. The control centre is a cell of two
squares beside the message box.

## Prerequisites

- Claude Code.
- `git`.
- `gh`, authenticated with `gh auth login`.
- Python 3 on the path, as `python3` or `python`. `workspace-desktop` calls it as `python`.
- The Claude desktop app, only for `workspace-desktop`.

## Install

Run these commands in order. The two addons are optional, and each one needs the core.

```
claude plugin marketplace add Giorgio-Cottini/georgos-workspace
claude plugin install workspace@georgos
claude plugin install workspace-project@georgos
claude plugin install workspace-desktop@georgos
```

Then run `/workspace:init` in a Claude Code session at the root of the project.

## What the plugins run, send and change

Each row is one behavior of the plugins. The scope is one of project, home configuration,
GitHub, network and processes.

| Trigger | Action | Scope | Plugin | Turn it off |
| --- | --- | --- | --- | --- |
| a stop of a worker session | `hooks/goal_check.py` runs the `Check:` line of the issue as a shell command, only for an issue author with the permission admin, maintain or write | processes | workspace | write `Check: none` in the issue, or uninstall the plugin |
| a stop of a worker session | the hook posts the command, its exit code and its output as issue comments, and adds the label `status:blocked` at the cap of rounds | GitHub | workspace | uninstall the plugin. The hook acts only on a branch `worktree-issue-<N>` |
| `/workspace:init` | writes the files and the settings keys of the project, and makes one commit | project | workspace | do not run the command. `git revert` of the commit `workspace:init` removes what it wrote |
| `/workspace:init` | creates seven labels, and deletes or renames the default labels of GitHub only with the flag `--prune-labels` | GitHub | workspace | omit the flag `--prune-labels`. `gh label delete <label>` removes a created label |
| `/workspace:init`, on a yes | writes the trust entry of the root into the `.claude.json` of `CLAUDE_CONFIG_DIR`, or of the home directory | configuration of Claude Code | workspace | answer no, or run `scripts/trust_root.py --remove <root>` |
| `/workspace:schedule` of the PM | starts the driver `scripts/loop.py run` as a background command. The driver launches one background session per queued issue, each in its own worktree, and the session pushes a branch and opens a pull request | processes, GitHub | workspace | do not run `/workspace:schedule`. The line `At most N workers run at once.` of `.georgos/workspace.md` caps the launches |
| a pull request in the state `ready` | the PM merges it and deletes the branch through its own tool call. The driver then removes the worker session and its worktree, unless the `tmp/` of the worktree holds a file | GitHub, processes | workspace | no switch in the plugin: remove the key `agent` from `.claude/settings.json`, or uninstall the plugin |
| the plan monitor opens | the page loads fonts from `fonts.googleapis.com` | network | workspace-project | keep the monitor off, or uninstall the addon |
| the start of a session, then while a surface draws the Process pane, and the command `/workspace-desktop:process`. The script runs at most once per minute for each repository, and never in a worker session | runs `scripts/loop.py status --json` of the core and keeps the result in the store of the plugin. The script reads the issues, the pull requests and the comments of the repository through `gh`, and the sessions through `claude agents` | processes, GitHub, home configuration | workspace-desktop | uninstall the addon |
| a tool call of a session | the Notes guard denies each file edit under `.notes/`, and each Bash or PowerShell command that names `.notes/` unless each part of the command only reads | project | workspace-desktop | uninstall the addon |
| a press of `Start session` in the Notes pane | opens a new desktop session whose prompt names the path of the note | processes | workspace-desktop | do not press the button. Outside the desktop app the button only puts the path in the prompt box |
| the merge of a plan PR, only with the line `The plan monitor is on.` | the PM publishes one artifact per plan, and the sessions write rows to it | network | workspace-project | delete the line `The plan monitor is on.` from `.georgos/workspace.md`. The monitor is off by default |
| an idle worker session, or a verdict of the driver | the driver stops and resumes the session with a message, and posts comments that open with `Resumed:`, `Sent:` or `Launch failed:` | processes, GitHub | workspace | do not run `/workspace:schedule` |
| a pull request of a worker | the driver runs each reviewer agent as a `claude -p` process, runs the gates of the table Review and the `Check:` line in the worktree, and posts each return as a comment that opens with `VERDICT:` | processes, GitHub | workspace | do not run `/workspace:schedule`. `/workspace:review` runs one review on request |
| each action of the driver | appends one JSON line to `tmp/loop.jsonl` of the project | project | workspace | delete the file |

## Affiliation

This project is not affiliated with Anthropic, and Anthropic does not endorse it. Claude and
Clawd are trademarks of Anthropic. The crab of the agents band of `workspace-desktop` depicts
Clawd.

## The reference of each plugin

The README of each plugin is the reference of its parts:

- [`plugins/workspace/README.md`](plugins/workspace/README.md)
- [`plugins/workspace-project/README.md`](plugins/workspace-project/README.md)
- [`plugins/workspace-desktop/README.md`](plugins/workspace-desktop/README.md)

## License

MIT. [`LICENSE`](LICENSE) holds the text. `hooks/agents.tsx` of `workspace-desktop` ports code
under the MIT license, and
[`plugins/workspace-desktop/THIRD_PARTY_NOTICES.md`](plugins/workspace-desktop/THIRD_PARTY_NOTICES.md)
holds its notice.
