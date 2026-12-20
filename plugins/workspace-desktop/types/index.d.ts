export type ProgressRecord = {
  title: string
  percent: number
  settled: string[]
  open: string[]
  next: string
}

// The entry whose press runs, or the empty key.
export type PressState = { key: string }

// The border colour of a note. Gray is the default, and the border takes no colour.
export type NoteColor = 'gray' | 'red' | 'orange' | 'green'

// One note of the Notes pane: the id of its file and the four keys of its header. The text
// stays out of the atom, and the pane reads it when the editor opens the note.
export type NoteRow = {
  id: string
  name: string
  description: string
  tags: string
  color: NoteColor
}

// A whole note: its row and its text, as one file holds them.
export type Note = NoteRow & { text: string }

// The Notes pane: the session root, the notes, the open note and its text, the note whose
// delete pop up is open, and the error.
export type NotesState = {
  root: string
  notes: NoteRow[]
  selected: string | null
  text: string
  confirm: string | null
  error: string
}

// The phase of a flow, which the label of its band reads.
export type Phase = 'delegate' | 'close'

// The flow of the band: its title, its counts, its phase and whether it is finished.
export type Flow = {
  title: string
  total: number
  done: number
  running: number
  phase: Phase
  isFinished: boolean
}

// The state of one subagent.
export type AgentStatus = 'running' | 'done' | 'failed'

// One subagent of the session: its type, model, effort, context, tokens, cost and clock.
export type AgentRun = {
  id: string
  agentId?: string
  type: string
  description: string
  model: string
  effort?: string
  status: AgentStatus
  startedAt: number
  endedAt?: number
  contextTokens: number
  contextMax: number
  tokens: number
  costUsd: number
  steps: number
  round: number
}

// The Agents pane: its compact view, its folded Finished list and the key of its one open.
export type Panel = {
  isCompact: boolean
  isDoneCollapsed: boolean
  autoOpenedFor: string
}

declare module 'claude-code' {
  interface PluginState {
    'workspace-desktop': {
      record: ProgressRecord | null
      press: PressState
      notes: NotesState
      flow: Flow | null
      agents: AgentRun[]
      panel: Panel
      now: number
    }
  }
}
