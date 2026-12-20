# Changelog

Each release has one entry, and the newest entry comes first.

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
