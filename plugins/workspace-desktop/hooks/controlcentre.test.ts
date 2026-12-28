import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const BAND = {
  hasSurvey: false,
  isWorking: false,
  maxRows: 8,
  bodyColumns: 100,
  scroll: { offset: 0, bodyRows: 8 },
  view: {},
} as const
const CELL = { floatRows: 0, floatColumns: 0, isWorking: false, view: {} } as const
const NO_KANBAN = [
  '# Artifacts',
  '',
  '| Name | URL | What writes its rows |',
  '| --- | --- | --- |',
  '| Circuit | https://claude.ai/artifact/abc | `/workspace:schedule` step 3 |',
].join('\n')
const ARTIFACTS = NO_KANBAN + '\n| Kanban | https://claude.ai/artifact/kanban1 | nothing |'
const KANBAN_URL = 'https://claude.ai/artifact/kanban1'
const ALL_TOOLS = [
  { name: 'Artifact', description: '', inputSchema: {} },
  { name: 'mcp__Claude_Browser__preview_start', description: '', inputSchema: {} },
  { name: 'mcp__ccd_view__show_pane', description: '', inputSchema: {} },
]

// What the module sent out: the artifact URLs it opened, the panes it showed, the URLs it
// previewed, the prompts it submitted and the toasts it raised.
type Seen = {
  artifacts: string[]
  panes: string[]
  previews: string[]
  prompts: string[]
  toasts: string[]
}
const seen = (): Seen => ({ artifacts: [], panes: [], previews: [], prompts: [], toasts: [] })

type WorldOptions = {
  // The id of each pane that ui.open opens.
  opened?: string[]
  // What the module sent out.
  seen?: Seen
  // The text of .georgos/artifacts.md.
  artifacts?: string
  // The deny of the Artifact tool.
  artifactDeny?: string
  // Whether the tool list holds the pane tool.
  desktop?: boolean
  // The reason of an open that no surface draws.
  unplaced?: string
  // The whole tool list.
  tools?: { name: string; description: string; inputSchema: object }[]
  // The argv of each process.run.
  runs?: string[][]
}

// The world beneath the plugin: the session root, the files, the panes, the tools, the prompt
// and the toast. It returns the mocked clock.
function world(on: On, options: WorldOptions = {}) {
  const out = options.seen ?? seen()
  const opened = options.opened ?? []
  const runs = options.runs ?? []
  const artifacts = options.artifacts ?? ARTIFACTS
  const desktop = options.desktop ?? true
  const clock = mock.clock(on, { now: 120000 })
  on('session.root', () => ({ value: '/r' }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__workspace-desktop__${e.name}` } }))
  on('ui.render', { component: 'AbovePrompt' }, () => ({ type: 'Box', props: {}, children: [] }))
  on('ui.toast', (_$, e) => {
    out.toasts.push(e.text)
    return { value: undefined }
  })
  on('prompt.submit', (_$, e) => {
    out.prompts.push(e.text)
    return { text: e.text }
  })
  on('ui.open', (_$, e) => {
    opened.push(e.id)
    return {
      value:
        options.unplaced === undefined
          ? { isPlaced: true }
          : { isPlaced: false, reason: options.unplaced },
    }
  })
  on('fs.exists', (_$, e) => ({
    value: e.path.replace(/\\/g, '/').endsWith('/r/.georgos/artifacts.md'),
  }))
  on('fs.read', (_$, e) => ({
    value: e.path.endsWith('artifacts.md')
      ? artifacts
      : `<g data-file="${e.path.split('/').pop()}"/>`,
  }))
  on('tool.list', () => ({
    value: options.tools ?? [
      { name: 'Artifact', description: '', inputSchema: {} },
      ...(desktop ? [{ name: 'mcp__ccd_view__show_pane', description: '', inputSchema: {} }] : []),
    ],
  }))
  on('tool.call', { tool: 'Artifact' }, (_$, e) => {
    out.artifacts.push(String((e as unknown as { url: string }).url))
    return options.artifactDeny === undefined
      ? { result: 'opened' }
      : { deny: options.artifactDeny }
  })
  on('tool.call', { tool: 'mcp__ccd_view__show_pane' }, (_$, e) => {
    out.panes.push(String((e as unknown as { pane: string }).pane))
    return { result: 'shown' }
  })
  on('tool.call', { tool: 'mcp__Claude_Browser__preview_start' }, (_$, e) => {
    out.previews.push(String((e as unknown as { url: string }).url))
    return { result: 'opened' }
  })
  on('fs.list', () => ({
    value: [{ name: 'workspace', kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false }],
  }))
  on('process.run', (_$, e) => {
    runs.push([...e.argv])
    if (e.argv[0] === 'python' && e.argv[1].replace(/\\/g, '/').endsWith('/scripts/loop.py'))
      return { value: { exitCode: 0, stdout: '[]', stderr: '' } }
    return { value: { exitCode: 0, stdout: 'worktree-issue-82\n', stderr: '' } }
  })
  return clock
}

type Engine = Parameters<Parameters<typeof test>[1]>[0]

// Mounts the AbovePrompt band of the plugin workspace-desktop on the given surface.
function mountBand($: Engine, surface: 'desktop' | 'terminal') {
  return $.ui.mount({ plugin: 'workspace-desktop', surface, component: 'AbovePrompt', props: BAND })
}

// Mounts the BesidePrompt cell of the plugin on the given surface, with maxColumns to spare.
function mountCell($: Engine, surface: 'desktop' | 'terminal' = 'desktop', maxColumns = 40) {
  return $.ui.mount({
    plugin: 'workspace-desktop',
    surface,
    component: 'BesidePrompt',
    props: { ...CELL, maxColumns },
  })
}
type Cell = Awaited<ReturnType<typeof mountCell>>

// A left click on the square of the entry key.
async function click(ui: Cell, key: string) {
  await ui.pointer({ type: 'down', x: 1, y: 0, button: 'left', in: key })
  await ui.pointer({ type: 'up', x: 1, y: 0, button: 'left', in: key })
}

// The frames of the cell: the Box elements that hold a border color.
async function frames(ui: Cell) {
  return (await ui.findAll({ type: 'Box' })).filter(b => b.props.borderColor)
}

test('session start opens the Process pane and no other pane', async ($, on) => {
  const opened: string[] = []
  const clock = world(on, { opened })
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect(opened).toEqual(['process'])
})

test('/workspace-desktop:kanban opens the Kanban row of .georgos/artifacts.md', async ($, on) => {
  const opened: string[] = []
  const out = seen()
  const clock = world(on, { opened, seen: out })
  const { text } = await $.command.run({ command: 'workspace-desktop:kanban' })
  await clock.settle()
  expect(text).toBe('Kanban opened.')
  expect(opened).toEqual([])
  expect(out.artifacts).toEqual([KANBAN_URL])
  expect(out.panes).toEqual(['artifact'])
  expect(out.prompts).toEqual([])
  expect(out.toasts).toEqual([])
})

test('outside the desktop app the Kanban open raises no pane', async ($, on) => {
  const out = seen()
  const clock = world(on, { seen: out, desktop: false })
  await $.command.run({ command: 'workspace-desktop:kanban' })
  await clock.settle()
  expect(out.artifacts).toEqual([KANBAN_URL])
  expect(out.panes).toEqual([])
  expect(out.toasts).toEqual([])
})

test('with no Artifact tool the press and the command open the Browser pane', async ($, on) => {
  const out = seen()
  const clock = world(on, {
    seen: out,
    tools: [
      { name: 'mcp__claude-artifacts__publish', description: '', inputSchema: {} },
      { name: 'mcp__Claude_Browser__preview_start', description: '', inputSchema: {} },
      { name: 'mcp__ccd_view__show_pane', description: '', inputSchema: {} },
    ],
  })
  const ui = await mountCell($)
  await click(ui, 'kanban')
  await $.command.run({ command: 'workspace-desktop:kanban' })
  await clock.settle()
  expect(out.previews).toEqual([KANBAN_URL, KANBAN_URL])
  expect(out.artifacts).toEqual([])
  expect(out.panes).toEqual([])
  expect(out.toasts).toEqual([])
})

test('with neither Artifact nor the Browser pane the command toasts both names', async ($, on) => {
  const out = seen()
  const clock = world(on, {
    seen: out,
    tools: [{ name: 'mcp__claude-artifacts__publish', description: '', inputSchema: {} }],
  })
  await $.command.run({ command: 'workspace-desktop:kanban' })
  await clock.settle()
  expect(out.artifacts).toEqual([])
  expect(out.toasts).toEqual([
    'Kanban: neither Artifact nor mcp__Claude_Browser__preview_start is in this session.',
  ])
})

test('a denied Artifact open toasts the deny and raises no pane', async ($, on) => {
  const out = seen()
  const clock = world(on, { seen: out, artifactDeny: 'not now' })
  await $.command.run({ command: 'workspace-desktop:kanban' })
  await clock.settle()
  expect(out.artifacts).toEqual([KANBAN_URL])
  expect(out.panes).toEqual([])
  expect(out.toasts).toEqual(['Kanban: not now'])
})

test('a press whose Artifact call rejects toasts the reason under Kanban', async ($, on) => {
  const out = seen()
  on('tool.call', { tool: 'Artifact' }, () => {
    throw new Error('no turn to call in')
  })
  const clock = world(on, { seen: out })
  const ui = await mountCell($)
  await click(ui, 'kanban')
  await clock.settle()
  // The test engine skips the throwing hook and rejects the call with its own reason.
  expect(out.toasts).toEqual(['Kanban: no implementation for tool.call'])
  expect(out.panes).toEqual([])
})

test('a press whose Artifact call never answers toasts no answer under Kanban', async ($, on) => {
  const out = seen()
  on('tool.call', { tool: 'Artifact' }, () => new Promise<never>(() => {}))
  const clock = world(on, { seen: out })
  const ui = await mountCell($)
  await click(ui, 'kanban')
  await clock.advance(10000)
  await clock.settle()
  expect(out.toasts).toEqual(['Kanban: no answer'])
  expect(out.panes).toEqual([])
})

test('with no Kanban row the command and the toggle toast why', async ($, on) => {
  const out = seen()
  const clock = world(on, { seen: out, artifacts: NO_KANBAN })
  await $.command.run({ command: 'workspace-desktop:kanban' })
  const ui = await mountCell($)
  await click(ui, 'kanban')
  await clock.settle()
  const reason = '.georgos/artifacts.md holds no Kanban row.'
  expect(out.toasts).toEqual([reason, reason])
  expect(out.artifacts).toEqual([])
  expect(out.prompts).toEqual([])
  await ui.unmount()
})

test('the cell draws two grey squares, Kanban above Notes, with a glyph and no label', async ($, on) => {
  world(on, { tools: ALL_TOOLS })
  const ui = await mountCell($)
  const column = (await ui.findAll({ type: 'Box' })).find(b => b.props.flexDirection === 'column')
  expect(column).toBeDefined()
  const rest = await frames(ui)
  expect(rest.map(b => b.key)).toEqual(['frame-kanban', 'frame-notes'])
  expect(rest.map(b => b.props.borderStyle)).toEqual(['single', 'single'])
  expect(rest.map(b => b.props.borderColor)).toEqual(['#929292', '#929292'])
  const squares = await ui.findAll({ type: 'Client' })
  expect(squares.map(c => c.key)).toEqual(['kanban', 'notes'])
  for (const c of squares) {
    // The engine resolves the module "./square.tsx" to its path under the plugin folder.
    expect(c.props.module).toBe('hooks/square.tsx')
    expect([c.props.width, c.props.height]).toEqual([3, 1])
    expect((c.props.props as { color: string }).color).toBe('#929292')
  }
  expect(squares.map(c => (c.props.props as { glyph: string }).glyph)).toEqual(['▥', '✎'])
  for (const text of ['Kanban', 'Notes'])
    expect(await ui.find({ type: 'Text', text })).toBeUndefined()
  expect(await ui.findAll({ type: 'Button' })).toEqual([])
  expect(await ui.findAll({ type: 'Svg' })).toEqual([])
  await ui.unmount()
})

test('a click on the Kanban square opens the Kanban artifact', async ($, on) => {
  const opened: string[] = []
  const out = seen()
  const clock = world(on, { opened, seen: out, tools: ALL_TOOLS })
  const ui = await mountCell($)
  await click(ui, 'kanban')
  await clock.settle()
  expect(out.artifacts).toEqual([KANBAN_URL])
  expect(out.panes).toEqual(['artifact'])
  expect(opened).toEqual([])
  expect(out.toasts).toEqual([])
  await ui.unmount()
})

test('a click on the Notes square opens the Notes pane', async ($, on) => {
  const opened: string[] = []
  const out = seen()
  const clock = world(on, { opened, seen: out, tools: ALL_TOOLS })
  const ui = await mountCell($)
  await click(ui, 'notes')
  await clock.settle()
  expect(opened).toEqual(['notes'])
  expect(out.artifacts).toEqual([])
  expect(out.toasts).toEqual([])
  await ui.unmount()
})

test('the band draws no bar: with no brainstorm and no flow it is the band below', async ($, on) => {
  world(on, { tools: ALL_TOOLS })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await mountBand($, surface)
    for (const type of ['Button', 'Svg', 'Client'] as const)
      expect(await ui.findAll({ type })).toEqual([])
    expect(await frames(ui)).toEqual([])
    await ui.unmount()
  }
})

test('a pane narrower than the cell, or the terminal, shows no square', async ($, on) => {
  world(on)
  for (const ui of [await mountCell($, 'desktop', 4), await mountCell($, 'terminal')]) {
    expect(await ui.findAll({ type: 'Client' })).toEqual([])
    await ui.unmount()
  }
})

test('the module runs no git', async ($, on) => {
  const runs: string[][] = []
  const clock = world(on, { runs })
  const ui = await mountBand($, 'desktop')
  await clock.settle()
  expect(runs.filter(argv => argv[0] === 'git')).toEqual([])
  await ui.unmount()
})

// The fill of the square of the entry key: the background of the Box inside its Client.
async function fillOf(ui: Cell, key: string) {
  const boxes = await ui.findAll({ type: 'Box', in: key })
  return boxes.map(b => b.props.backgroundColor).find(c => c !== undefined)
}

test('a square takes the fill of its entry while the pointer is over it', async ($, on) => {
  world(on)
  const ui = await mountCell($)
  expect(await fillOf(ui, 'kanban')).toBeUndefined()
  await ui.pointer({ type: 'enter', x: 1, y: 0, in: 'kanban' })
  expect(await fillOf(ui, 'kanban')).toBe('#494238')
  expect(await fillOf(ui, 'notes')).toBeUndefined()
  await ui.pointer({ type: 'leave', x: 1, y: 0, in: 'kanban' })
  expect(await fillOf(ui, 'kanban')).toBeUndefined()
  await ui.unmount()
})

test('a post with no press runs no press', async ($, on) => {
  const out = seen()
  const clock = world(on, { seen: out })
  const ui = await mountCell($)
  await ui.post({ other: true }, { in: 'kanban' })
  await clock.settle()
  expect(out.artifacts).toEqual([])
  expect((await frames(ui)).map(b => b.props.borderColor)).toEqual(['#929292', '#929292'])
  await ui.unmount()
})

test('while a press runs its frame and glyph are lit, and a later look reads them', async ($, on) => {
  const out = seen()
  on('tool.call', { tool: 'Artifact' }, () => new Promise<never>(() => {}))
  const clock = world(on, { seen: out })
  const ui = await mountCell($)
  await click(ui, 'kanban')
  await clock.settle()
  await ui.unmount()

  // Both mounts use the same loaded module, so the second one reads the atom of the press.
  const look = async () => {
    const again = await mountCell($)
    const rows = await frames(again)
    const glyphs = (await again.findAll({ type: 'Client' })).map(c =>
      String((c.props.props as { color: string }).color),
    )
    const fills = [await fillOf(again, 'kanban'), await fillOf(again, 'notes')]
    await again.unmount()
    return { rows, glyphs, fills }
  }
  let now = await look()
  expect(now.rows.map(b => b.props.borderColor)).toEqual(['#fdce8e', '#929292'])
  expect(now.glyphs).toEqual(['#fdce8e', '#929292'])
  expect(now.fills).toEqual(['#494238', undefined])

  await clock.advance(250)
  now = await look()
  expect(now.rows.map(b => b.props.borderColor)).toEqual(['#fdce8e', '#929292'])

  await clock.advance(10000)
  await clock.settle()
  expect(out.toasts).toEqual(['Kanban: no answer'])
  now = await look()
  expect(now.rows.map(b => b.props.borderColor)).toEqual(['#929292', '#929292'])
  expect(now.glyphs).toEqual(['#929292', '#929292'])
  expect(now.fills).toEqual([undefined, undefined])
})

test('the Kanban press and /workspace-desktop:kanban open the same artifact', async ($, on) => {
  const out = seen()
  const clock = world(on, { seen: out })
  const ui = await mountCell($)
  await click(ui, 'kanban')
  await $.command.run({ command: 'workspace-desktop:kanban' })
  await clock.settle()
  expect(out.artifacts).toEqual([KANBAN_URL, KANBAN_URL])
  expect(out.panes).toEqual(['artifact', 'artifact'])
  await ui.unmount()
})

test('the Notes press and /workspace-desktop:notes open the Notes pane', async ($, on) => {
  const opened: string[] = []
  const clock = world(on, { opened })
  const ui = await mountCell($)
  await click(ui, 'notes')
  const { text } = await $.command.run({ command: 'workspace-desktop:notes' })
  await clock.settle()
  expect(text).toBe('Notes opened.')
  expect(opened).toEqual(['notes', 'notes'])
  await ui.unmount()
})

test('a Notes open that no surface draws toasts its reason under Notes', async ($, on) => {
  const out = seen()
  const clock = world(on, { seen: out, unplaced: 'below 144 columns' })
  const ui = await mountCell($)
  await click(ui, 'notes')
  await clock.settle()
  expect(out.toasts).toEqual(['Notes: below 144 columns'])
  await ui.unmount()
})
