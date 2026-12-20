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

// Mounts the AbovePrompt band of the plugin workspace-desktop on the given surface.
function mountBand($: Parameters<Parameters<typeof test>[1]>[0], surface: 'desktop' | 'terminal') {
  return $.ui.mount({ plugin: 'workspace-desktop', surface, component: 'AbovePrompt', props: BAND })
}

// The frames of the band: the Box elements that hold a border color.
async function frames(ui: Awaited<ReturnType<typeof mountBand>>) {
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
  const ui = await mountBand($, 'desktop')
  await ui.press({ key: 'kanban' })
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
  const ui = await mountBand($, 'desktop')
  await ui.press({ key: 'kanban' })
  await clock.settle()
  // The test engine skips the throwing hook and rejects the call with its own reason.
  expect(out.toasts).toEqual(['Kanban: no implementation for tool.call'])
  expect(out.panes).toEqual([])
})

test('a press whose Artifact call never answers toasts no answer under Kanban', async ($, on) => {
  const out = seen()
  on('tool.call', { tool: 'Artifact' }, () => new Promise<never>(() => {}))
  const clock = world(on, { seen: out })
  const ui = await mountBand($, 'desktop')
  void ui.press({ key: 'kanban' })
  await clock.advance(10000)
  await clock.settle()
  expect(out.toasts).toEqual(['Kanban: no answer'])
  expect(out.panes).toEqual([])
})

test('with no Kanban row the command and the toggle toast why', async ($, on) => {
  const out = seen()
  const clock = world(on, { seen: out, artifacts: NO_KANBAN })
  await $.command.run({ command: 'workspace-desktop:kanban' })
  const ui = await mountBand($, 'terminal')
  await ui.press({ key: 'kanban' })
  await clock.settle()
  const reason = '.georgos/artifacts.md holds no Kanban row.'
  expect(out.toasts).toEqual([reason, reason])
  expect(out.artifacts).toEqual([])
  expect(out.prompts).toEqual([])
  await ui.unmount()
})

test('the band draws the control centre: two gray icon buttons, Kanban and Notes', async ($, on) => {
  const opened: string[] = []
  const out = seen()
  const clock = world(on, { opened, seen: out, tools: ALL_TOOLS })
  for (const surface of ['terminal', 'desktop'] as const) {
    opened.length = 0
    out.toasts.length = 0
    out.artifacts.length = 0
    out.previews.length = 0
    const ui = await mountBand($, surface)
    const svgs = await ui.findAll({ type: 'Svg' })
    if (surface === 'desktop') {
      expect(svgs.map(s => s.props.alt)).toEqual(['Kanban', 'Notes'])
      for (const s of svgs) {
        expect(String(s.props.source)).toContain('stroke="#929292"')
        expect(String(s.props.source)).not.toContain('georgos-workspace-symbol-small.svg')
      }
      for (const text of ['Kanban', 'Notes', 'worktree-issue-82'])
        expect(await ui.find({ type: 'Text', text })).toBeUndefined()
      // At rest each frame is gray with no fill.
      const rest = await frames(ui)
      expect(rest.map(b => b.props.borderColor)).toEqual(['#929292', '#929292'])
      expect(rest.map(b => b.props.backgroundColor)).toEqual([undefined, undefined])
    } else {
      expect(svgs).toEqual([])
    }
    // A press on a Button is an asked open, and a post of a Client is not: no toggle is a Client.
    expect(await ui.findAll({ type: 'Client' })).toEqual([])
    // The Process pane is not a toggle of the band.
    expect(await ui.find({ type: 'Button', key: 'process' })).toBeUndefined()
    const buttons = await ui.findAll({ type: 'Button' })
    expect(buttons.map(b => b.key)).toEqual(['kanban', 'notes'])
    expect(buttons.map(b => b.props.label)).toEqual(['Kanban', 'Notes'])
    for (const key of ['kanban', 'notes']) await ui.press({ key })
    await clock.settle()
    expect(opened).toEqual(['notes'])
    expect(out.artifacts).toEqual([KANBAN_URL])
    expect(out.previews).toEqual([])
    expect(out.toasts).toEqual([])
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

test('while a press runs its frame and icon are lit, and a later look reads them', async ($, on) => {
  const out = seen()
  on('tool.call', { tool: 'Artifact' }, () => new Promise<never>(() => {}))
  const clock = world(on, { seen: out })
  const ui = await mountBand($, 'desktop')
  void ui.press({ key: 'kanban' })
  await clock.settle()
  await ui.unmount()

  // Both mounts use the same loaded module, so the second one reads the atom of the press.
  const look = async () => {
    const again = await mountBand($, 'desktop')
    const rows = await frames(again)
    const svgs = (await again.findAll({ type: 'Svg' })).map(s => String(s.props.source))
    await again.unmount()
    return { rows, svgs }
  }
  let now = await look()
  expect(now.rows.map(b => b.props.borderColor)).toEqual(['#fdce8e', '#929292'])
  expect(now.rows.map(b => b.props.backgroundColor)).toEqual(['#494238', undefined])
  expect(now.svgs[0]).toContain('stroke="#fdce8e"')
  expect(now.svgs[1]).toContain('stroke="#929292"')

  await clock.advance(250)
  now = await look()
  expect(now.rows.map(b => b.props.borderColor)).toEqual(['#fdce8e', '#929292'])
  expect(now.rows.map(b => b.props.backgroundColor)).toEqual(['#494238', undefined])

  await clock.advance(10000)
  await clock.settle()
  expect(out.toasts).toEqual(['Kanban: no answer'])
  now = await look()
  expect(now.rows.map(b => b.props.borderColor)).toEqual(['#929292', '#929292'])
  expect(now.rows.map(b => b.props.backgroundColor)).toEqual([undefined, undefined])
  expect(now.svgs[0]).toContain('stroke="#929292"')
})

test('the Kanban press and /workspace-desktop:kanban open the same artifact', async ($, on) => {
  const out = seen()
  const clock = world(on, { seen: out })
  const ui = await mountBand($, 'desktop')
  await ui.press({ key: 'kanban' })
  await $.command.run({ command: 'workspace-desktop:kanban' })
  await clock.settle()
  expect(out.artifacts).toEqual([KANBAN_URL, KANBAN_URL])
  expect(out.panes).toEqual(['artifact', 'artifact'])
  await ui.unmount()
})

test('the Notes press and /workspace-desktop:notes open the Notes pane', async ($, on) => {
  const opened: string[] = []
  const clock = world(on, { opened })
  const ui = await mountBand($, 'desktop')
  await ui.press({ key: 'notes' })
  const { text } = await $.command.run({ command: 'workspace-desktop:notes' })
  await clock.settle()
  expect(text).toBe('Notes opened.')
  expect(opened).toEqual(['notes', 'notes'])
  await ui.unmount()
})

test('a Notes open that no surface draws toasts its reason under Notes', async ($, on) => {
  const out = seen()
  const clock = world(on, { seen: out, unplaced: 'below 144 columns' })
  const ui = await mountBand($, 'desktop')
  await ui.press({ key: 'notes' })
  await clock.settle()
  expect(out.toasts).toEqual(['Notes: below 144 columns'])
  await ui.unmount()
})
