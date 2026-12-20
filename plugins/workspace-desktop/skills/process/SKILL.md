---
name: process
description: Use when the author runs /workspace-desktop:process. Opens the Process pane of the workspace and starts one refresh of its list of issues. A hook of hooks/process.tsx answers the command before this prompt runs.
disable-model-invocation: true
---

A hook of `hooks/process.tsx` of the plugin `workspace-desktop` answers this command, opens the
Process pane and starts one refresh. When this prompt reaches you, the hook did not load: say so
in one line, and do nothing else.
