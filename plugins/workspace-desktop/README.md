# workspace-desktop

The addon `workspace-desktop` draws the desktop interface of the plugin `workspace`. It
holds the control centre beside the prompt, the Notes pane and the Process pane. It also
holds the agents band, the Agents pane, the Kanban command and the brainstorm progress band. It
needs the plugin `workspace` and the Claude desktop app. Install it after the core with
`claude plugin install workspace-desktop@georgos`.

## Skills

Each command has its skill under `skills/<name>/`, and the `description` of that skill states
what the command does: `/workspace-desktop:process`, `/workspace-desktop:kanban`,
`/workspace-desktop:notes` and `/workspace-desktop:agents`. A hook answers each command, so its
skill prompt never reaches the model. The hook of the Process command is in `hooks/process.tsx`,
and the hook of the Agents command is in `hooks/agents.tsx`. The hooks of the other two are in
`hooks/controlcentre.tsx`.

## The control centre

`hooks/hooks.json` names one hooks module under `modules`, `hooks/register.tsx`, because the
hooks engine of Claude Code takes one module per plugin. The module composes
`hooks/controlcentre.tsx`, `hooks/brainstorm.tsx`, `hooks/notes.tsx`, `hooks/process.tsx` and
`hooks/agents.tsx`. The band hook of `controlcentre.tsx` draws the progress row and the row of
the agents band. The module also holds the one `session.start` hook and the one
`prompt.submit` hook of the plugin. The engine takes one hook for each event and matcher. Each
gating hook carries a `.catch` at its registration.

The control centre is the cell of the plugin beside the message box on the desktop, the
render component `BesidePrompt`. It holds two squares, Kanban above Notes. Kanban shows a
toast, a short message of the app, when its row is missing. No pane of links exists. The band
above the prompt holds no control centre row. With no brainstorm record and no flow, the band
hook returns the band below it unchanged.

Each square is a frame with the border `single` around a `Client` of 3 by 1 cells, the module
`hooks/square.tsx`. The cell takes only `Box`, `Text` and `Client`, so the icon of a square
is a text glyph, with no label text. A left click on a square posts to the `ui.message` hook
of `controlcentre.tsx`, which runs the press of the entry. When no surface draws the Notes
pane, a toast shows the reason of the engine under the label of the pane.

The squares show only on the desktop. When `maxColumns` of the cell is less than 5, the width
of a square with its border, the hook draws no square. In a narrow pane and on the terminal,
the commands `/workspace-desktop:kanban` and `/workspace-desktop:notes` open the entries.

At rest the glyph and the border of a square are grey `#929292`. While the press of a square
runs, the glyph and the border take the colour of the entry, over the fill of the entry. The
cell holds no hover. While the pointer is over a square, the module fills it with the fill of
the entry, and the glyph and the border stay grey.

## Notes

A note is one Markdown file `.notes/<id>.md` at the session root. The id is the UTC time of
creation, `YYYYMMDD-HHMMSS`, with `-2` or `-3` for a second note in the same second, and it
never changes. The keys of the header and the colours of a note are `parseNote` and
`formatNote` of `hooks/notes.tsx`. The file `.notes/.gitignore` holds `*` and keeps the
folder out of git.

The Notes entry and the command `/workspace-desktop:notes` open the pane `notes`. The pane
shows the notes as cards, newest first, in two columns on the desktop and one on the
terminal. A card shows the name, the description and the tags, and its border takes the
colour of the note. The slot after the last card, with a `+`, writes a note named `Untitled`
and opens it. The colours of the border are the rows for the Notes pane in the section Colours
on the app ground of `assets/BRAND.md`.

A card opens the editor in place of the grid, and `All notes` returns to the grid. The name
has four swatches to its right that set the colour, and each input writes the whole file.

The `×` of a card or of the editor opens the pop up `Sure? Yes | No`. `Yes` removes the file
through `python -I`, so the delete needs Python on the path. A failed read or a failed delete
shows its reason under the title.

The atom of the pane, a unit of the plugin state in the hooks engine, holds the header of
each note. The editor reads the text when it opens a note.
`Start session` opens a desktop session whose prompt names the path of the note. Outside the
desktop app the button puts the path in the prompt box.

The guard is the `tool.call` hooks of `hooks/notes.tsx`. A guard that fails denies the call.
`Read` reads a note. `namesNotes` judges a pipe as one command. A pipe that names the notes
folder passes only when the command word of each segment is one of the readers that `READERS`
lists. For example, the guard denies `ls .notes/ | xargs rm`.

A segment that holds `$(`, a backtick, `<(` or `>(` runs a command, so it is no reader. A `sed`
with an in place flag is no reader, and neither is a `sed` that reads its script from a file. A
`sed` whose script holds the command `w` or `e`, or the flag `w` or `e` of `s`, is no reader
either. That test also denies a few reads, such as `sed -n '/word/p'`.

Three ways exist to write a note past the guard. An MCP tool that writes files passes, and so
does a file tool on a symbolic link to the folder. A shell command that builds the path without
the text `.notes` passes too.

## The entries

The list `ENTRIES` of `hooks/controlcentre.tsx` holds the two entries of the control centre,
with their fields, their kind and their command. A press and the command of an entry run the
same open, `openEntry`.

The kind sets what an entry opens. The kind `pane` opens the Notes pane. The kind `artifact`
opens the row of `.georgos/artifacts.md` whose Name is the label, through `Artifact`, else
through `mcp__Claude_Browser__preview_start`. A press waits 10 s, then toasts `no answer`.

## The Process pane

`hooks/process.tsx` owns the pane `process`, its timer, its command and its data. The pane
shows the issues of the active run by wave, each with the state that the driver gives it.

The data comes from one command, `python <core root>/scripts/loop.py status --json`, which the
module runs at the root of the main working tree of the repository. The core root is the folder
of the plugin `workspace`. The docstring of `scripts/loop.py` of that plugin states the JSON form
and the states. The module derives no state and runs no `gh` call.

An issue is active when it is open and has a live worker session or an open PR. The run holds
each active issue. It also holds each issue that a chain of `Blocked by:` lines joins to an
active issue, in either direction. A closed issue of such a chain stays in the run.

The wave of an issue is 0 when no blocker of the issue is in the run. Otherwise it is 1 plus
the highest wave of its blockers in the run. An issue on a cycle of blockers has no wave, and
neither has an issue that waits on such a cycle. The pane draws both in a last column `Cycle`.

The first line of the pane reads `<merged> of <total> merged · <n> need the PM · <HH:MM>`,
with the time of the last good execution of `loop.py`. An issue needs the PM in the states
`blocked`, `escalated`, `decision` and `malformed`. Below the first line, the pane shows one
column per wave, from left to right. Each row reads `#<number> <title> <state>`, with the title
cut to 40 characters. The state takes its colour from section Status scale of `assets/BRAND.md`.
With no active issue, the pane holds the one line `No active run.`

All sessions of one repository share the result of one execution of `loop.py`, in the store of
the plugin. An execution starts only when the last one in the repository started 60 s ago or
more. The store lets one session claim the execution, and each other session reads the shared
result.

The plugin opens the pane at the start of a session. While a surface draws the pane, the module
reads the shared result every 15 s and starts an execution when one is due.

A worker session has its root at `.claude/worktrees/issue-<N>` and never runs `loop.py`. The
plugin opens no pane at its start and starts no timer. There, the command
`/workspace-desktop:process` draws the last shared result.

The engine shows a pane that a plugin opens by itself only at 144 columns or more. After the
person opened the pane once, the limit is 110 columns. The command
`/workspace-desktop:process` opens the pane at any width and starts one refresh, under the same
limit of 60 s.

A refresh that fails keeps the last list of issues. It adds the line
`Refresh failed at <HH:MM>: <reason>` under the first line.

## The agents band

`hooks/agents.tsx` is a port of the mod savvy-progress of `JohnnyVizz/claude-kit`, which has
the MIT license. `THIRD_PARTY_NOTICES.md` holds the notice, the path of the source and its
commit. The module owns the row of the agents band, the pane `agents` and its command. It also
holds a copy of the task list of the session.

In the desktop app, the tool `mcp__ccd_turn__update_plan` writes the task list of a session,
and the tool `mcp__ccd_turn__wrap_up` completes it. The module reads the input of each call of
the two tools and changes no call. A call of `mcp__ccd_turn__update_plan` that holds `items`
starts a flow. The flow finishes when each step is `completed`, or when
`mcp__ccd_turn__wrap_up` runs. The flow ends at the next prompt that the person submits after
that.

The row shows from the start of a flow to its end, as the last row of the band above the
prompt. It holds a dot, a title, a bar with a pill, the percent, a crab, the button `×N` and a
close button. `N` counts the subagents of the session, and the button opens or closes the Agents
pane. The close button hides the row until the next call of `mcp__ccd_turn__update_plan`.

The title is the step in progress. When no step is in progress, the title is the first
pending step. When no step is pending, the title is the last step. The pill reads
`Tasks <done>/<total>`, and `Done` when the flow is finished.

## The Agents pane

The pane `agents` lists each subagent of the session, of any type. Three tiles show the cost,
the tokens and the time of all subagents. Below the tiles, the section Running lists the
subagents that run, and the section Finished lists the others. A press on the title of
Finished folds that section. The button `Collapse` draws the compact view, one crab for each
subagent. The cost is an estimate: the module computes it from the token counts and from the
price table `PRICES` of `hooks/agents.tsx`.

A row shows the description of the subagent, its model, its effort, the fill of its context,
its cost and its time. The color of the row and the drawing of its crab come from the tier of
the subagent.

A tier is a class that the model and the effort of the subagent set. `tierOf` of
`hooks/agents.tsx` reads it from the table `TIER_MODEL`. Fable at the effort `high` gives the
tier `fable`. Opus gives `heavy` at `xhigh`, `careful` at `high`, `medium` at `medium` and
`light` at `low`. Every other model or effort gives the tier `other`, and the row then shows the
type of the subagent.

The plugin opens the pane at the first subagent of a session, under the column limits of
section The Process pane. The command `/workspace-desktop:agents` opens the pane at any width.

## The circuit

The driver `scripts/loop.py` of the plugin `workspace` writes no schedule document, so no
script feeds `assets/workspace/circuit/`. Issue #548 decides the view.

## The brainstorm band

`hooks/brainstorm.tsx` draws the brainstorm progress band. Its tool
`mcp__workspace-desktop__brainstorm_progress` keeps one record in the plugin state of the
session. While a record is live, one row above the prompt draws it. This row is the first row
of the band. Each prompt that the author submits carries one line of context that names
the next point. The skill `workspace-project:brainstorm` calls the tool when the session has
it.
