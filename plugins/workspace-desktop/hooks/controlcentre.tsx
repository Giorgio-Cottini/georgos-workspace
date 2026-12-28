import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { PressState } from '../types'
import { flowRow } from './agents'
import { progressRow } from './brainstorm'
import { openNotes } from './notes'

const ARTIFACTS_FILE = '.georgos/artifacts.md'
// The record atom of brainstorm.tsx, declared again here because the engine reads only an
// atom made in the file that reads it.
const record = atom({ plugin: 'workspace-desktop', key: 'record' } as const, null)

// The ink of the app theme inside an Svg: black on the light theme, milk on the dark one.
const THEMED_INK =
  '<style>:root{color:#000000}@media (prefers-color-scheme: dark){:root{color:#fcfbf7}}</style>'

// The band's mark, an inline view of the size ladder: the small symbol, in the ink of the
// app theme.
let symbol: string | null = null
async function loadSymbol($: EngineInterface): Promise<string> {
  if (symbol) return symbol
  const file = await $.fs.read(`${$.plugin.root}/assets/georgos-workspace-symbol-small.svg`)
  symbol = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
    THEMED_INK,
    file,
    '</svg>',
  ].join('')
  return symbol
}

// The URL of the named artifact: the one table row of the registry whose Name cell is the
// name. Otherwise the one line that says why there is none.
async function registryUrl(
  $: EngineInterface,
  name: string,
): Promise<{ url: string } | { reason: string }> {
  const path = `${await $.session.root()}/${ARTIFACTS_FILE}`
  if (!(await $.fs.exists(path)))
    return { reason: `No ${ARTIFACTS_FILE} at the root of this session.` }
  const rows = (await $.fs.read(path))
    .split('\n')
    .filter(line => line.trimStart().startsWith('|'))
    .map(line =>
      line
        .split('|')
        .slice(1, -1)
        .map(cell => cell.trim()),
    )
    .filter(cells => cells[0] === name && cells[1])
  if (rows.length === 0) return { reason: `${ARTIFACTS_FILE} holds no ${name} row.` }
  if (rows.length > 1) return { reason: `${ARTIFACTS_FILE} holds ${rows.length} ${name} rows.` }
  return { url: rows[0][1] }
}

// The desktop app's own pane tool. Absent outside the desktop app.
const SHOW_PANE = 'mcp__ccd_view__show_pane'

const ARTIFACT = 'Artifact'
// The Browser pane of the desktop, the route where claude-artifacts replaces Artifact.
const PREVIEW = 'mcp__Claude_Browser__preview_start'

type OpenCall =
  { tool: typeof ARTIFACT; action: 'open'; url: string } | { tool: typeof PREVIEW; url: string }

// Picks the call that opens url by exact tool name. Undefined when neither tool is listed.
function openCall(names: string[], url: string): OpenCall | undefined {
  if (names.includes(ARTIFACT)) return { tool: ARTIFACT, action: 'open', url }
  if (names.includes(PREVIEW)) return { tool: PREVIEW, url }
  return undefined
}

// Opens one artifact through Artifact, else through the Browser pane. The open of Artifact
// raises no pane once the person closed it, so on the desktop the pane tool shows it after.
// A deny or an error toasts under the label.
async function openArtifact($: EngineInterface, label: string, url: string): Promise<void> {
  const names = (await $.tool.list()).map(t => t.name)
  const call = openCall(names, url)
  if (call === undefined) {
    $.ui.toast(`${label}: neither ${ARTIFACT} nor ${PREVIEW} is in this session.`)
    return
  }
  const opened = await $.tool.call(call)
  if (opened.deny !== undefined || opened.isError) {
    $.ui.toast(`${label}: ${opened.deny ?? opened.text ?? `${call.tool} failed.`}`)
    return
  }
  if (call.tool !== ARTIFACT || !names.includes(SHOW_PANE)) return
  const shown = await $.tool.call({ tool: SHOW_PANE, pane: 'artifact' })
  if (shown.deny !== undefined || shown.isError)
    $.ui.toast(`${label}: ${shown.deny ?? shown.text ?? 'the pane tool failed.'}`)
}

// Opens one entry by its kind. The registry reason of an artifact toasts as it is.
async function openEntry($: EngineInterface, entry: Entry): Promise<void> {
  switch (entry.kind) {
    case 'artifact': {
      const found = await registryUrl($, entry.label)
      if ('reason' in found) {
        $.ui.toast(found.reason)
        return
      }
      return openArtifact($, entry.label, found.url)
    }
    case 'pane':
      return openNotes($)
  }
}

// The control centre keeps the app theme: brand colours from assets/BRAND.md. The fill of an
// entry is its color at 16% over the band ground #272727. At rest a square is grey.
const GREY = '#929292'

// How an entry opens: a pane of the plugin, or an artifact of the registry. The glyph is the
// icon of its square.
type Kind = 'pane' | 'artifact'
type Entry = {
  key: string
  label: string
  color: string
  fill: string
  glyph: string
  command: string
  kind: Kind
}
const ENTRIES: readonly Entry[] = [
  {
    key: 'kanban',
    label: 'Kanban',
    color: '#fdce8e',
    fill: '#494238',
    glyph: '▥',
    command: 'workspace-desktop:kanban',
    kind: 'artifact',
  },
  {
    key: 'notes',
    label: 'Notes',
    color: '#50f1ff',
    fill: '#2e474a',
    glyph: '✎',
    command: 'workspace-desktop:notes',
    kind: 'pane',
  },
]

// The columns of the cell: a square of 3 cells and its border, one cell on each side.
const CELL_COLUMNS = 5

const PRESS_MS = 10000
const NO_ANSWER = Symbol('no answer')

// The entry whose press runs, or the empty key. A write redraws the band.
const NO_PRESS: PressState = { key: '' }
const press = atom({ plugin: 'workspace-desktop', key: 'press' } as const, NO_PRESS)
let latestPress = 0

// A rejection of the press toasts under the label of the entry, and so does a press that
// gets no answer in its window. The press returns at once: a promise left to the desktop
// draws a spinner over the toggle. A later press keeps the look when an earlier one ends.
function pressToggle($: EngineInterface, entry: Entry): void {
  const id = ++latestPress
  void update($, press, () => ({ key: entry.key }))
  void (async () => {
    try {
      const answer = await Promise.race([
        openEntry($, entry),
        $.clock.sleep(PRESS_MS).then(() => NO_ANSWER),
      ])
      if (answer === NO_ANSWER) $.ui.toast(`${entry.label}: no answer`)
    } catch (err) {
      $.ui.toast(`${entry.label}: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      if (id === latestPress) void update($, press, () => NO_PRESS)
    }
  })()
}

export const register: Register = on => {
  // Each command is a skill under skills/; its hook answers before the prompt runs.
  for (const entry of ENTRIES) {
    on('command.run', { command: entry.command }, async $ => {
      await openEntry($, entry)

      return { text: `${entry.label} opened.` }
    }).catch((_$, _e, next) => ({
      text: `${entry.label} failed: ${next.error.message ?? next.error.kind}`,
    }))
  }

  // A left click on a square, posted by square.tsx under the key of its entry.
  on('ui.message', { component: 'BesidePrompt' }, async ($, e, next) => {
    const entry = ENTRIES.find(x => x.key === e.element)
    const isPress = (e.data as { press?: unknown } | null)?.press === true
    if (entry && isPress) pressToggle($, entry)
    return next(e)
  })

  // The cell beside the message box on the desktop: one square per entry, Kanban above
  // Notes. A pane narrower than the cell shows no square, and the commands stay the route.
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    if (e.surface !== 'desktop' || e.props.maxColumns < CELL_COLUMNS) return next(e)
    const { Box, Client } = $.ui.resolve(e)
    const active = await read($, press)
    return (
      <Box flexDirection="column">
        {ENTRIES.map(entry => {
          const isLit = active.key === entry.key
          return (
            <Box
              key={`frame-${entry.key}`}
              borderStyle="single"
              borderColor={isLit ? entry.color : GREY}
            >
              <Client
                key={entry.key}
                module="./square.tsx"
                props={{
                  glyph: entry.glyph,
                  color: isLit ? entry.color : GREY,
                  fill: entry.fill,
                  isLit,
                }}
                width={3}
                height={1}
              />
            </Box>
          )
        })}
      </Box>
    )
  })

  // The progress row of a live brainstorm, the band below, then the row of a shown agents
  // flow, so a band of another plugin stays whole. With neither row the band is the one below.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e)
    if (e.props.hasSurvey) return below
    const ui = $.ui.resolve(e)
    const { Box } = ui
    const isTerminal = e.surface === 'terminal'
    const isDesktop = e.surface === 'desktop'
    const r = isTerminal || isDesktop ? await read($, record) : null
    const agentsRow = await flowRow($, e)
    if (!r && !agentsRow) return below
    const symbol = isDesktop ? await loadSymbol($) : ''
    return (
      <Box flexDirection="column">
        {r && progressRow(ui, r, isTerminal, e.props.bodyColumns, symbol)}
        {below}
        {agentsRow}
      </Box>
    )
  })
}
