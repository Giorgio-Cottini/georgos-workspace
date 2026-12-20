import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const TOOL = 'mcp__workspace-desktop__brainstorm_progress'
const INPUT = {
  title: 'Brainstorm progress',
  percent: 40,
  settled: ['the tool'],
  open: ['the band', 'the nudge'],
  next: 'the band',
}
const PROMPT = { text: 'go', wait: false, origin: { kind: 'composer' } } as const
const BAND = {
  hasSurvey: false,
  isWorking: false,
  maxRows: 8,
  bodyColumns: 80,
  scroll: { offset: 0, bodyRows: 8 },
  view: {},
} as const

// The world beneath the plugin: the session, the asset files and the band below.
function world(on: On) {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/r' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'master\n', stderr: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('fs.list', () => ({
    value: [{ name: 'workspace', kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false }],
  }))
  on('fs.read', (_$, e) => ({ value: `<g data-file="${e.path.split('/').pop()}"/>` }))
  on('ui.render', { component: 'AbovePrompt' }, () => ({
    type: 'Text',
    props: {},
    children: ['beneath'],
  }))
  return clock
}

test('session start registers the tool', async ($, on) => {
  const clock = world(on)
  const names: string[] = []
  on('tool.register', (_$, e) => {
    names.push(e.name)
    return { value: { tool: 'mcp__workspace-desktop__' + e.name } }
  })
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect(names).toEqual(['brainstorm_progress'])
})

test('a call records the brainstorm and answers the record as text', async ($, on) => {
  world(on)
  const r = await $.tool.call({ tool: TOOL, ...INPUT })
  expect(r.result).toBe(
    [
      'Brainstorm: Brainstorm progress',
      'Progress: 40%',
      'Settled:',
      '  the tool',
      'Open:',
      '  the band',
      '  the nudge',
      'Next: the band',
    ].join('\n'),
  )
})

test('done clears the band at any percent', async ($, on) => {
  world(on)
  await $.tool.call({ tool: TOOL, ...INPUT })
  const r = await $.tool.call({ tool: TOOL, ...INPUT, done: true })
  expect(r.result).toBe('Brainstorm "Brainstorm progress" closed at 40%.')
  const ui = await $.ui.mount({
    plugin: 'workspace-desktop',
    surface: 'desktop',
    component: 'AbovePrompt',
    props: BAND,
  })
  expect(await ui.find({ type: 'Text', text: /Brainstorm:/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /beneath/ })).toBeDefined()
  await ui.unmount()
})

test('the band draws the record above the band beneath, on the terminal and the desktop', async ($, on) => {
  world(on)
  await $.tool.call({ tool: TOOL, ...INPUT })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({
      plugin: 'workspace-desktop',
      surface,
      component: 'AbovePrompt',
      props: BAND,
    })
    for (const text of [/Brainstorm: Brainstorm progress/, /40%/, /Next: the band/, /beneath/]) {
      expect(await ui.find({ type: 'Text', text })).toBeDefined()
    }
    // A toggle is a Button on both surfaces.
    expect(await ui.find({ type: 'Button', key: 'kanban', text: /Kanban/ })).toBeDefined()
    await ui.unmount()
  }
})

test('the desktop band nests the symbol and the bar, each following the theme', async ($, on) => {
  world(on)
  await $.tool.call({ tool: TOOL, ...INPUT })
  const ui = await $.ui.mount({
    plugin: 'workspace-desktop',
    surface: 'desktop',
    component: 'AbovePrompt',
    props: BAND,
  })
  const [symbol, bar] = (await ui.findAll({ type: 'Svg' })).map(s => String(s.props.source))
  expect(symbol).toContain('georgos-workspace-symbol-small.svg')
  expect(symbol).toContain('prefers-color-scheme: dark')
  expect(bar).toContain('#2436D0')
  expect(bar).toContain('prefers-color-scheme: dark')
  await ui.unmount()
})

test('at 100% the band reads Spec ready', async ($, on) => {
  world(on)
  await $.tool.call({
    tool: TOOL,
    ...INPUT,
    percent: 100,
    settled: ['the tool', 'the band', 'the nudge'],
    open: [],
    next: 'none',
  })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({
      plugin: 'workspace-desktop',
      surface,
      component: 'AbovePrompt',
      props: BAND,
    })
    expect(await ui.find({ type: 'Text', text: /Spec ready/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Next:/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('the band yields to a survey', async ($, on) => {
  world(on)
  await $.tool.call({ tool: TOOL, ...INPUT })
  const ui = await $.ui.mount({
    plugin: 'workspace-desktop',
    surface: 'desktop',
    component: 'AbovePrompt',
    props: { ...BAND, hasSurvey: true },
  })
  expect(await ui.find({ type: 'Text', text: /Brainstorm:/ })).toBeUndefined()
  await ui.unmount()
})

test('mobile and VS Code draw no progress row', async ($, on) => {
  world(on)
  await $.tool.call({ tool: TOOL, ...INPUT })
  for (const surface of ['mobile', 'vscode'] as const) {
    const ui = await $.ui.mount({
      plugin: 'workspace-desktop',
      surface,
      component: 'AbovePrompt',
      props: BAND,
    })
    expect(await ui.find({ type: 'Text', text: /Brainstorm:/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /beneath/ })).toBeDefined()
    await ui.unmount()
  }
})

test('a prompt carries the nudge while a record is live, and nothing without one', async ($, on) => {
  world(on)
  const seen: (readonly string[])[] = []
  on('prompt.submit', (_$, e) => {
    seen.push(e.context ?? [])
    return { text: e.text, context: e.context }
  })
  await $.prompt.submit(PROMPT)
  await $.tool.call({ tool: TOOL, ...INPUT })
  await $.prompt.submit(PROMPT)
  const line =
    'Brainstorm "Brainstorm progress" at 40%. Next: the band. Call brainstorm_progress after each AskUserQuestion round and before this turn ends.'
  expect(seen[0]).toEqual([])
  expect(seen[1]).toEqual([line])
})

test('a prompt hook that fails toasts the reason and the prompt goes on', async ($, on) => {
  world(on)
  const toasts: string[] = []
  const seen: string[] = []
  on('ui.toast', (_$, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('state.get', () => ({ deny: 'boom' }))
  on('prompt.submit', (_$, e) => {
    seen.push(e.text)
    return { text: e.text, context: e.context }
  })
  await $.prompt.submit(PROMPT)
  expect(seen).toEqual([PROMPT.text])
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/^brainstorm band failed: /)
})
