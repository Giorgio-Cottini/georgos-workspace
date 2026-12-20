---
name: schedule
description: >
  Use when the PM runs /workspace:schedule, after a merge, after the merge of a plan PR, or
  when a plan issue is ready. Also use when the PM asks which issues run or what state each
  open issue holds. Starts the driver as a background command and reports the summary of each
  exit. Runs only in the PM session, never in a worker session.
user-invocable: true
argument-hint: "[status] [--issue <N>...] [--meta]"
allowed-tools: Bash
---

# Schedule

The driver `${CLAUDE_PLUGIN_ROOT}/scripts/loop.py` advances the open issues. This skill starts it.

## Run

Run the driver with the arguments of the call, as a background command (`run_in_background`):

```bash
python "${CLAUDE_PLUGIN_ROOT}/scripts/loop.py" run [--issue <N>...] [--meta]
```

At its exit, report the summary in chat.

## Status

With the argument `status`, run the command and print its output:

```bash
python "${CLAUDE_PLUGIN_ROOT}/scripts/loop.py" status
```

## Rule

- The skill writes nothing and launches nothing itself.
- The driver reads the worker limit.
