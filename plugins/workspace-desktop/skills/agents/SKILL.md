---
name: agents
description: Use when the author runs /workspace-desktop:agents. Opens the Agents pane of the workspace, the list of the subagents of the session with their cost, their tokens and their time. A hook of hooks/agents.tsx answers the command before this prompt runs.
disable-model-invocation: true
---

A hook of `hooks/agents.tsx` of the plugin `workspace-desktop` answers this command and opens
the Agents pane. When this prompt reaches you, the hook did not load: say so in one line, and
do nothing else.
