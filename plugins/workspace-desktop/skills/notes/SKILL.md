---
name: notes
description: Use when the author runs /workspace-desktop:notes. Opens the Notes pane of the workspace, the notes under .notes/ of the session root, as the Notes entry of the control centre does. The module hooks/controlcentre.tsx answers the command before this prompt runs.
disable-model-invocation: true
---

The module `hooks/controlcentre.tsx` of the plugin `workspace-desktop` answers this command and opens
the Notes pane. When this prompt reaches you, the module did not load: say so in one
line, and do nothing else.
