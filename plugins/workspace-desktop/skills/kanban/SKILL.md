---
name: kanban
description: Use when the author runs /workspace-desktop:kanban. Opens the Kanban artifact of the workspace, the Kanban row of .georgos/artifacts.md, as the Kanban entry of the control centre does. A hook of hooks/controlcentre.tsx answers the command before this prompt runs.
disable-model-invocation: true
---

A hook of `hooks/controlcentre.tsx` of the plugin `workspace-desktop` answers this command and opens
the Kanban artifact. When this prompt reaches you, the hook did not load: say so in one
line, and do nothing else.
