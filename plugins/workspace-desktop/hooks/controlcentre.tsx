import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register, ResolveInput } from 'claude-code'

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
// entry is its color at 16% over the band ground #272727.
const GREY = '#929292'

// Lucide pencil (ISC), and three columns for the kanban.
function icon(color: string, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`
}

// How an entry opens: a pane of the plugin, or an artifact of the registry. The icon is gray
// and the iconLit is in the color of the entry.
type Kind = 'pane' | 'artifact'
type Entry = {
  key: string
  label: string
  color: string
  fill: string
  icon: string
  iconLit: string
  command: string
  kind: Kind
}
const KANBAN_BODY =
  '<rect x="3" y="3" width="5" height="18" rx="1.5"/><rect x="9.5" y="3" width="5" height="18" rx="1.5"/><rect x="16" y="3" width="5" height="18" rx="1.5"/>'
const NOTES_BODY =
  '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>'
const ENTRIES: readonly Entry[] = [
  {
    key: 'kanban',
    label: 'Kanban',
    color: '#fdce8e',
    fill: '#494238',
    icon: icon(GREY, KANBAN_BODY),
    iconLit: icon('#fdce8e', KANBAN_BODY),
    command: 'workspace-desktop:kanban',
    kind: 'artifact',
  },
  {
    key: 'notes',
    label: 'Notes',
    color: '#50f1ff',
    fill: '#2e474a',
    icon: icon(GREY, NOTES_BODY),
    iconLit: icon('#50f1ff', NOTES_BODY),
    command: 'workspace-desktop:notes',
    kind: 'pane',
  },
]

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

// The control row: one toggle per entry at the right end, with no symbol.
async function controlRow($: EngineInterface, e: ResolveInput) {
  const ui = $.ui.resolve(e)
  const { Box, Button } = ui
  const isDesktop = e.surface === 'desktop'
  // Only the desktop table holds Svg.
  const { Svg } = ui as Elements['desktop']
  const active = await read($, press)

  // A Button press is an asked open. The engine skips a band whose Button holds a Box ("JSX
  // element <Button> holds strings and Text, not <Box>", 2.1.332), so the frame holds the button.
  const toggle = (entry: Entry) => {
    const isLit = active.key === entry.key
    return isDesktop ? (
      <Box
        key={`frame-${entry.key}`}
        flexDirection="row"
        alignItems="center"
        paddingX={1}
        paddingY={0}
        flexShrink={0}
        borderStyle="classic"
        borderColor={isLit ? entry.color : GREY}
        backgroundColor={isLit ? entry.fill : undefined}
        hover={{ backgroundColor: entry.fill }}
      >
        <Svg source={isLit ? entry.iconLit : entry.icon} alt={entry.label} width={14} height={14} />
        <Button plain key={entry.key} label={entry.label} onPress={() => pressToggle($, entry)} />
      </Box>
    ) : (
      <Button key={entry.key} label={entry.label} onPress={() => pressToggle($, entry)} />
    )
  }

  return (
    <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={2} rowGap={1}>
      <Box flexGrow={1} />
      {ENTRIES.map(toggle)}
    </Box>
  )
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

  // Three rows: the progress row of a live brainstorm, the band below, then the control row,
  // so a band of another plugin stays whole. The progress row keeps the symbol, the control
  // row draws none. While a flow shows, the row of the agents band replaces the control row.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e)
    if (e.props.hasSurvey) return below
    const ui = $.ui.resolve(e)
    const { Box } = ui
    const isTerminal = e.surface === 'terminal'
    const isDesktop = e.surface === 'desktop'
    const r = isTerminal || isDesktop ? await read($, record) : null
    const symbol = isDesktop ? await loadSymbol($) : ''
    const agentsRow = await flowRow($, e)
    return (
      <Box flexDirection="column">
        {r && progressRow(ui, r, isTerminal, e.props.bodyColumns, symbol)}
        {below}
        {agentsRow ?? (await controlRow($, e))}
      </Box>
    )
  })
}
