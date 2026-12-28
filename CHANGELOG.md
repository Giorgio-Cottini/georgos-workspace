# Changelog

Each release has one entry, and the newest entry comes first.

## 0.63.3 (2026-12-27)

- In GeorgOS, `agents/pm.md` states that a `repeated error` comment of the hook `run_watch.py` on a plan issue is a decision point of the PM. The hook posts no `drift:` line.

## 0.63.2 (2026-12-26)

- `scripts/loop.py` reads the verdict of a reviewer from its `VERDICT:` line alone. A return without that line counts as `changes`.
- When the JSON of a reviewer run holds a true `is_error`, `scripts/loop.py` stops with the error and posts no verdict.

## 0.63.1 (2026-12-26)

- In GeorgOS, `agents/worker.md` loads the skill `self-modify` under its new name, `georgos:self-modify`.
- The addon `workspace-project` 0.4.1 loads the same skill under the new name in `skills/brainstorm/SKILL.md`.

## 0.63.0 (2026-12-26)

- `agents/pm.md` defines the sandbox, a directory that the author names as one in the brief. Inside it, the PM decides every doubt and contacts the author only at the integration. An issue at the launch cap waits, and the PM continues with the others.

## 0.62.1 (2026-12-26)

- `scripts/trust_root.py` writes the trust entry into `$CLAUDE_CONFIG_DIR/.claude.json` when the environment holds `CLAUDE_CONFIG_DIR`, and into `~/.claude.json` otherwise.
- `scripts/trust_root.py --remove` accepts a root that no longer exists, so it removes the entry of a deleted project.

## 0.62.0 (2026-12-26)

- Every worker launch runs on Opus. An issue whose `Check:` line names `workspace-docs/` starts at the effort `high`.
- Each relaunch raises the effort by one level, up to `xhigh`, and never changes the model. The cap counts the relaunches at `xhigh`.
- The flag `--fallback` of `launch_args.py` and of `loop.py run` is gone. The driver also no longer relaunches a worker after a Fable usage limit.

## 0.61.0 (2026-12-26)

- In GeorgOS, the PM files the facts of a milestone into the project wiki at the close of the milestone. This step applies only to a project that holds `wiki/index.md`.

## 0.60.0 (2026-12-20)

The plugin is now a standalone release that holds a core and two addons.

- The core `workspace` holds the issue workflow, and the addons `workspace-project` and `workspace-desktop` extend it.
- The marketplace `georgos` lists the three plugins.
- The skill `/workspace:init` turns a repository into a workspace and copies the rules.
- The rules copy lives in the plugin, and the skill writes it into the repository.
- The trust question: `/workspace:init` asks before it writes the trust entry of the root into `~/.claude.json`.
- The driver `loop.py`, which `/workspace:schedule` starts, runs the issue loop.
- The driver has the state `parked`, an issue with the label `idea`, and never launches it.
- The driver has the state `decision`, an issue with the label `status:decision`, and waits for the author.
- The scripts `orchestrate.py` and `wait_idle.py` are gone, because `loop.py` replaced them.
- The guard on `Check:` makes the hook run the line only for an issue author with the permission admin, maintain or write.
- The label cleanup runs behind the flag `--prune-labels`.
- The Stop hook runs on a machine whose path holds only `python3` or only `python`.
- The plan monitor is off by default.
- The validation is strict, and `claude plugin validate --strict` reports no missing field of a manifest.
- The README names what the plugins run, send and change, and each addon has its own README.
- The agent guide `INSTALL.md` tells an agent how to install the plugins.
- The license is MIT.
- The files `SECURITY.md` and `CONTRIBUTING.md` describe how to report a flaw and how to contribute.
