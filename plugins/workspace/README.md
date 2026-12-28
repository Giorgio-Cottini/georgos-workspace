# workspace

The plugin `workspace` runs the issue loop of a project on Claude Code and GitHub. The PM is the
main session at the root of the project. It opens one GitHub issue for each piece of work
above a Trivial change, which is one concern of at most 50 changed lines. `/workspace:schedule` starts the driver `scripts/loop.py`. The driver
launches one worker for each issue that is ready, runs the reviews of each pull request, and
routes each verdict to its worker. The PM merges each pull request that the driver reports as
ready.

Every issue is one session, one worktree, one branch and one PR. Section The fields of an
issue of `rules/workspace.md` holds the fields, and `templates/task.md` is their form.

GeorgOS is the private system of the maintainer. Its root holds the source of the plugin, so
it runs its own issues on these agents. A line that opens with "In GeorgOS," holds
only for that system.

## Agents

The plugin holds three agents by reference, which resolve from the plugin in every
workspace.

### By reference

| Family | Agent | Model | Inputs | Runs as | Dispatched or launched by |
| --- | --- | --- | --- | --- | --- |
| Workflows | `workspace:worker` | the rule of `scripts/launch_args.py` | the issue, its comments, and the files its Paths line names | a session, one per issue | `workspace:schedule`, on every issue above Trivial |
| Workflows | `workspace:pm` | the `model` key of the project settings | the workflow instance, the project CLAUDE.md, the open issues and PRs of the project, and the message of the author | a session, the PM of a project | the `agent` key of the project settings |
| Reviewing | `workspace:code-reviewer` | Sonnet, low effort | the diff quoted in the dispatch, the task sections or the Goal and Context of the issue quoted, the absolute paths of the input files, and the invariants | subagent | the worker at a checkpoint, the driver `scripts/loop.py` in print mode on a PR |

Section Limits of `agents/worker.md` holds the dispatch rule, the commit rule and the worktree
of a subagent.

## Skills

The `description` of each `skills/<name>/SKILL.md` is the full statement of its command:

- `/workspace:init [--workflow <type>] [--prune-labels]`: Turn the git repository at the
  working directory into a workspace.
- `/workspace:schedule [status] [--issue <N>...] [--meta]`: Start the driver
  `scripts/loop.py`, or print the state of each open issue with `status`.
- `/workspace:review [<PR number>]`: Run one review of a pull request and print the return.

In GeorgOS, the PM passes `--meta` to `/workspace:schedule` for route 3 of `/meta`.

`rules/workspace.md` is the store of the rules copy: the tiers, the fields of an issue and the
contacts. `workspace:init` copies it into `.claude/rules/` of a project that lies under no
other workspace. Claude Code loads nothing from `rules/` of the plugin.

Bundled workflow types, under `templates/workflows/`:

- `general`: the issue loop of `agents/pm.md` and nothing else, for a project
  without a research loop.

## Templates

`templates/` holds what `workspace:init` copies into a workspace:

- `templates/workflows/`: the workflow definitions.
- `templates/task.md`: the issue template.

Section Rerun of `skills/init/SKILL.md` states which copy a rerun overwrites.

## The hook

The plugin ships no output style. Its one hook is the Stop hook `hooks/goal_check.py`, which
`hooks/hooks.json` registers. The docstring of the hook states when it acts, its guard on the
`Check:` line and its cap of rounds.

In GeorgOS, every session runs the output style `machine-conversation` that its settings name, and `core/principles/roles.md` states why an agent file carries no voice.
In GeorgOS, on a branch `worktree-issue-<N>`, `guard.py consent` denies a reserved act instead of asking, and the session handles the denial as a doubt.

## The settings of a worker

`settings/worker.json` holds the deny rules of a worker launch. The driver passes the file to
each worker session that it launches.

In GeorgOS, the `second-brain` and wiki denials of `settings/worker.json` guard the brain of the author and the wikis of the projects. Outside GeorgOS they match no path.

## The launch

`scripts/launch_args.py --issue N [--meta]` prints the model, the effort and the
cap of a worker launch as one JSON line. The docstring of the script holds the rule. The driver
`scripts/loop.py` runs the script before each launch, and with `"cap": true` it sets
`status:blocked` and launches nothing.

## The driver

`scripts/loop.py` drives the issue loop with four commands: `run`, `step`, `status` and
`review`. At each pass it derives the state of each open issue from four sources. They are
the fields and the labels of the issue, its PR, the comments of both, and the session
`worker-<N>` in `claude agents --json --all`. Its docstring holds the state table. It reads the
gates and the forms of its reviews from the table Review of `.georgos/workspace.md` of the
root.

`scripts/trust_root.py [<root>] [--remove]` writes or removes the trust entry of a project root
in `$CLAUDE_CONFIG_DIR/.claude.json` when the environment holds `CLAUDE_CONFIG_DIR`, and in
`~/.claude.json` otherwise. `workspace:init` runs it after a yes of the user, because a worker
launch from the root needs the entry.

## The stages

A Project tier run has seven stages, and the Project tier needs the addon
`workspace-project`. This table and the section The stages of `agents/pm.md` are the only
places that number them.

| Stage | Name       | Owner                     | Record                                                                         |
| ----- | ---------- | ------------------------- | ------------------------------------------------------------------------------ |
| 1     | Brainstorm | PM with the author        | the committed spec                                                             |
| 2     | Plan       | worker                    | the plan PR, its verdict comments, the block issues and the merge on `approve` |
| 3     | Launch     | the driver of the PM      | the worker sessions                                                            |
| 4     | Block      | worker                    | the task commits, the checkpoint returns, the PR                               |
| 5     | Review     | the driver, by reviewers  | the verdict comments on the PR                                                 |
| 6     | Merge      | PM                        | the squash merge                                                               |
| 7     | Close      | PM                        | the closed milestone and the end report                                        |

In GeorgOS, in a project that holds `wiki/index.md`, stage 7 also records one commit that files the facts of the milestone into the wiki.

| Stage | Watch | Dispatched by | Record |
| --- | --- | --- | --- |
| Brainstorm | `workspace-project:spec-reviewer`, light | the brainstorm skill, once per written spec | the findings fixed in the spec, and the committed spec |
| Plan | `workspace-project:plan-reviewer` | the driver `scripts/loop.py`, on the plan PR | the verdict comment on the plan PR |
| Launch | the driver state `queued`, which a launch turns into `running` | `/workspace:schedule` and its driver | the worker sessions and the log `tmp/loop.jsonl` |
| Block | the driver states `running` and `stalled`, and the issue comments, read by the PM. `workspace:code-reviewer` in checkpoint form under the review gate | the worker dispatches the code reviewer, and the driver resumes a `stalled` session | the task commits, the checkpoint returns on the issue, the monitor rows when the plan monitor is on |
| Review | the driver states `review`, `changes` and `ready`. `workspace:code-reviewer` in PR form, and each form of the table Review by the files of the PR | `/workspace:schedule` and its driver | the verdict comments on the PR |
| Merge | the driver runs `Check:`, then the PM merges | the PM | the squash merge, the outcome of each loose end, which is a commit, a PR comment or a filed issue, the published monitor of a plan when the plan monitor is on |

The `tools:` line of each reviewer agent file lists the tools that the agent runs. The driver
stages each dispatch of a PR review under `tmp/review-<P>/` and names each file by its
absolute path.

## Install

These commands install the plugin from the public repository:

```
claude plugin marketplace add Giorgio-Cottini/georgos-workspace
claude plugin install workspace@georgos
```

Then `/workspace:init` at the root of the project writes the entry `"workspace@georgos": true`
under `enabledPlugins` of `.claude/settings.json` (step 3 of `skills/init/SKILL.md`). The entry
enables the plugin at the project scope.

In GeorgOS, a checkout adds the marketplace with `claude plugin marketplace add .claude/workspace-plugin`. The install command stays the same.

### The cache

The cache is what runs, and the source of the plugin is not. After a release,
`claude plugin update workspace@georgos` refreshes the cache. Without the update, the installed
snapshot serves the previous version, and nothing reports the difference.

In GeorgOS, the row Edit the workspace plugin of the Navigation table of `CLAUDE.md` holds the rule of the bump and the reinstall.
In GeorgOS, `core/tests/check-agreement.py` accepts a cache one version behind inside a worker worktree.

The `--plugin-dir` mode loads the source directly. During development, load it without
installing and reload after each edit:

```
claude --plugin-dir .claude/workspace-plugin/plugins/workspace
# then /reload-plugins after each change
```

## Release

The maintainer runs these steps after each merge that changes a public plugin:

1. Bump `version` in the `plugin.json` of each changed plugin, add the entry of `CHANGELOG.md`,
   and merge.
2. Take the tree `<merge commit>:.claude/workspace-plugin`. Commit it with `git commit-tree`
   on top of the last public commit, or with no parent at the first release. The message is
   `workspace v<version>`, where `<version>` is the version of the core. The author and the
   committer are Giorgio Cottini with the noreply address of GitHub, which
   `gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"'` prints.
3. Tag the commit `workspace--v<version>`.
4. Run `git log --format=%s` on the new commit. It shows no message of another form.
5. Push the commit to `main` of `Giorgio-Cottini/georgos-workspace`, and push the tag.
