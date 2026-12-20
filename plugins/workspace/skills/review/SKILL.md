---
name: review
description: >
  Use when the PM runs /workspace:review [<PR number>]. The skill runs one review on request
  of the PM. The driver runs the reviews of each PR by itself. Runs only in the PM session,
  never in a worker session.
user-invocable: true
argument-hint: "[<PR number>]"
allowed-tools: Bash, AskUserQuestion
---

# Review

The driver `${CLAUDE_PLUGIN_ROOT}/scripts/loop.py` holds the forms, the files of each form and the agents. This skill asks and runs one review.

## Ask

Make one `AskUserQuestion` call.

- With a PR number `<P>`, the call asks which form runs. The options are the forms that the files of the PR select, from the built-in forms `code` and `plan` and the table Review of `.georgos/workspace.md`. One more option runs every form.
- With no argument, the same call also asks the target. The options are each open PR. The PM types file paths under Other.

## Run

For a PR, run:

```bash
python "${CLAUDE_PLUGIN_ROOT}/scripts/loop.py" review --pr <P> [--form <f>]
```

The option for every form runs the command with no `--form`.

For file paths, run:

```bash
python "${CLAUDE_PLUGIN_ROOT}/scripts/loop.py" review --files <path>... --form <f>
```

Print the return in chat.
