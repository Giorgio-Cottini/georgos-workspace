# The install guide of the workspace plugins for an agent

## The frame

| Field | Content |
| --- | --- |
| Scope | The install and the first use of the core plugin `workspace`, and of each addon on a request of the user, in one project. |
| Excludes | The internals of each part, which the README of each plugin states, and GeorgOS, the system of the maintainer. |
| Preconditions | Claude Code, `git`, `gh` authenticated, and Python 3 on the path. `workspace-desktop` also needs the Claude desktop app. |
| Procedures | Check the prerequisites, Review the behaviors, Install the core, Install an addon, Initialize a project, Verify, Update, Uninstall. |
| As of | 2026-12-20 |

The marketplace of this repository is `georgos`. It holds the core `workspace` and the two
addons `workspace-project` and `workspace-desktop`. The install key of a plugin is its name,
the sign `@` and the name of the marketplace. Each addon needs the core. The procedures run in
the order of their headings, and the procedure Install an addon runs only on a request of the
user.

## Check the prerequisites

1. Run `claude --version`. It prints a version of Claude Code.
2. Run `git --version`. It prints a version of git.
3. Run `gh auth status`. It reports a login to `github.com`.
4. Run `python3 --version`, and `python --version` when the first command fails. One of the two
   prints `Python 3`.
5. For `workspace-desktop` only, ask the user whether the session runs in the Claude desktop
   app. Without the desktop app, the addon draws nothing.
6. Stop and report to the user each prerequisite that fails.

## Review the behaviors

1. Open `README.md` of this repository, section `What the plugins run, send and change`.
2. Show the user the whole table of that section, with the rows of each plugin that the user
   asked for.
3. Ask the user whether to install. Continue only on a yes. On any other answer, stop and
   install nothing.

## Install the core

1. Run `claude plugin marketplace add Giorgio-Cottini/georgos-workspace`.
2. Run `claude plugin install workspace@georgos`.

## Install an addon

1. Install an addon only when the user asks for it, and only after the procedure Install the
   core.
2. For the Project tier, the spec and the plan of work of four tasks or more, run
   `claude plugin install workspace-project@georgos`. The addon needs nothing beyond the core.
3. For the desktop interface, run `claude plugin install workspace-desktop@georgos`. The addon
   needs the Claude desktop app, and its Notes pane and Process pane call Python as `python`.

## Initialize a project

1. Open a Claude Code session at the root of the git repository of the project. The
   repository needs at least one commit.
2. Run `/workspace:init`. Add `--workflow <type>` only when the user names a workflow type.
   The default type is `general`. Add `--prune-labels` only when the user agrees that the
   skill deletes the default labels of GitHub and renames `enhancement` to `feature`.
3. The skill asks one question: whether to write the trust entry of the root into the
   `.claude.json` of Claude Code. Pass the question to the user as it is. A worker launch
   from the root fails until the entry exists.
4. Read the report of the skill, and show the user the lines `written`, `labels`, `trust` and
   `commit`.
5. Tell the user the next command: `/workspace:schedule`, in the PM session at the root of the
   project. Its driver resolves each open issue to a pull request.

## Verify

1. Run `claude plugin list`. It names `workspace@georgos`, and each addon that the procedure
   Install an addon installed.
2. Read `.claude/settings.json` of the project. It holds the key `agent`, whose value is
   `workspace:pm`, and the entry `workspace@georgos` under `enabledPlugins`, whose value is
   `true`.
3. Check that the project holds `.github/ISSUE_TEMPLATE/task.md` and
   `.workflow-<type>/workflow.md`.
4. Check that the project holds `.claude/rules/workspace.md`. The skill skips that file when a
   parent directory of the root holds `.georgos/workspace.md`.
5. Run `gh label list`. It names `bug`, `feature`, `structure`, `idea`, `status:blocked`,
   `status:escalated` and `status:decision`. A repository with no GitHub remote has no labels.
6. Report each check that fails to the user.

## Update

1. Run `claude plugin update <key>` for each installed key: `workspace@georgos`, and
   `workspace-project@georgos` or `workspace-desktop@georgos` when installed.
2. Run `claude plugin marketplace update georgos` first when the update reports no new version.
   Not verified: the name of that subcommand of `claude plugin marketplace`.

## Uninstall

1. Run `python "<plugin root>/scripts/trust_root.py" --remove <root>` before the uninstall of
   the core, because the uninstall deletes the script. `<plugin root>` is
   `~/.claude/plugins/cache/georgos/workspace/<version>`, where `<version>` is the version of
   the core that `claude plugin list` prints. `<root>` is the root of the project.
2. Run `claude plugin uninstall <key>` for each installed key, the addons first.
3. Remove the key `agent` and the entry `workspace@georgos` of `enabledPlugins` from
   `.claude/settings.json` of the project.

## The parts

The parts of the three plugins, with the plugin, the kind and the effect of each part:

| Part | Plugin | Kind | Effect |
| --- | --- | --- | --- |
| `workspace:pm` | workspace | agent | Run the main session of a project: plan the work as issues, start the driver, merge the approved pull requests and report to the user. |
| `workspace:worker` | workspace | agent | Resolve one issue in its own worktree and open one pull request. |
| `workspace:code-reviewer` | workspace | agent | Review a diff against the issue or the tasks, and return the verdict approve or changes with numbered findings. |
| `skills/init` | workspace | skill | Turn a git repository into a workspace. The command `/workspace:init` runs it. |
| `skills/schedule` | workspace | skill | Start the driver as a background command and report each exit. The command `/workspace:schedule` runs it. |
| `skills/review` | workspace | skill | Run one review of a pull request or of files on request. The command `/workspace:review` runs it. |
| `hooks/goal_check.py` | workspace | hook | Block the stop of a worker while its issue has an open task or its `Check:` line fails. |
| `scripts/loop.py` | workspace | script | Drive the issue loop: derive the state of each open issue, launch the workers, run the reviews, and exit when an issue needs the PM. |
| `scripts/launch_args.py` | workspace | script | Print the model, the effort and the cap of a worker launch as one JSON line. |
| `scripts/trust_root.py` | workspace | script | Write or remove the trust entry of a project root in the `.claude.json` of Claude Code. |
| `settings/worker.json` | workspace | settings | Hold the acts that the settings of a worker launch deny. |
| `rules/workspace.md` | workspace | template | Hold the rules copy, the tiers, the fields of an issue and the contacts, that `/workspace:init` copies to `.claude/rules/`. |
| `templates/task.md` | workspace | template | Hold the issue template that `/workspace:init` copies to `.github/ISSUE_TEMPLATE/`. |
| `templates/workflows/general.md` | workspace | template | Hold the workflow type `general`, the issue loop alone. |
| `workspace-project:coder` | workspace-project | agent | Run one task of a plan, and return the changed files, the commands and every error. |
| `workspace-project:plan-reviewer` | workspace-project | agent | Check a plan against its spec, and return a verdict with numbered findings. |
| `workspace-project:spec-reviewer` | workspace-project | agent | Read a spec, and return what a reader cannot follow. |
| `skills/brainstorm` | workspace-project | skill | Turn an idea into a spec through a dialogue, and open one issue that records it. |
| `skills/plan` | workspace-project | skill | Turn a spec into a plan of blocks, and open one issue per block after the approval. |
| `scripts/check_plan.py` | workspace-project | script | Check the blocks and the tasks of a plan, and exit 1 with one line per defect. |
| `templates/monitor.html` | workspace-project | template | Hold the page of the plan monitor, which the PM publishes only when the monitor is on. |
| `hooks/register.tsx` | workspace-desktop | hook | Register the hooks of the bands, the panes, the commands and the Notes guard in the desktop app. |
| `mcp__workspace-desktop__brainstorm_progress` | workspace-desktop | tool | Keep the record of the brainstorm progress band of the session. |

Each command, with its arguments:

| Command | Plugin | Effect |
| --- | --- | --- |
| `/workspace:init [--workflow <type>] [--prune-labels]` | workspace | Write the files, the settings keys and the labels of a workspace, and commit the files. |
| `/workspace:schedule [status] [--issue <N>...] [--meta]` | workspace | Start the driver, or print the state of each open issue with `status`. `--issue` limits the run to the named issues, and `--meta` launches each worker on Opus at the effort `high`. |
| `/workspace:review [<PR number>]` | workspace | Run one review and print its return. |
| `/workspace-project:brainstorm [<issue number>] [<idea> \| <draft path>]` | workspace-project | Write a spec through a dialogue with the user. |
| `/workspace-project:plan [<issue number> \| <plan path> "<change>"]` | workspace-project | Write, orchestrate or rework a plan. A worker runs it on a plan issue. |
| `/workspace-desktop:process` | workspace-desktop | Open the Process pane and refresh it once. |
| `/workspace-desktop:kanban` | workspace-desktop | Open the Kanban artifact of the project. |
| `/workspace-desktop:notes` | workspace-desktop | Open the Notes pane. |
| `/workspace-desktop:agents` | workspace-desktop | Open the Agents pane. |
