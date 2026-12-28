import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { board, hhmm, STATE_COLOR } from './process'
import type { ProcessItem } from './process'

// One issue of the JSON form, with the title t<number> and no PR.
const issue = (
  number: number,
  state: string,
  blocked_by: number[] = [],
  active = false,
): ProcessItem => ({ number, title: `t${number}`, state, blocked_by, pr: null, active })

// The title and the numbers of each wave, in the order of the board.
const numbers = (items: ProcessItem[]) =>
  board(items)?.waves.map(wave => ({ title: wave.title, numbers: wave.items.map(i => i.number) }))

const chain = (active: number) => [
  issue(1, 'merged'),
  issue(2, 'running', [1], active === 2),
  issue(3, 'waiting', [2], active === 3),
  issue(4, 'queued'),
]

const CHAIN_WAVES = [
  { title: 'Wave 0', numbers: [1] },
  { title: 'Wave 1', numbers: [2] },
  { title: 'Wave 2', numbers: [3] },
]

test('board is null with no seed', () => {
  expect(board([issue(1, 'queued')])).toBeNull()
  expect(board([])).toBeNull()
})

test('board follows a chain of links and leaves out an issue with no link', () => {
  const result = board(chain(2))
  expect(numbers(chain(2))).toEqual(CHAIN_WAVES)
  expect(result?.total).toBe(3)
  expect(result?.merged).toBe(1)
  expect(result?.needPm).toBe(0)
})

test('board reaches the run in either direction', () => {
  expect(numbers(chain(3))).toEqual(CHAIN_WAVES)
})

test('board puts an issue one wave above its highest blocker', () => {
  const items = [...chain(2), issue(5, 'waiting', [1, 3])]
  expect(numbers(items)).toEqual([...CHAIN_WAVES, { title: 'Wave 3', numbers: [5] }])
})

test('board gives wave 0 to an issue whose blocker is outside the array', () => {
  expect(numbers([issue(1, 'running', [99], true)])).toEqual([{ title: 'Wave 0', numbers: [1] }])
})

test('board puts a cycle and an issue behind it in the last wave', () => {
  const items = [
    issue(6, 'running', [], true),
    issue(7, 'running', [8], true),
    issue(8, 'waiting', [7]),
    issue(9, 'waiting', [8]),
  ]
  expect(numbers(items)).toEqual([
    { title: 'Wave 0', numbers: [6] },
    { title: 'Cycle', numbers: [7, 8, 9] },
  ])
})

test('board sorts the issues of a wave by number', () => {
  const items = [
    issue(8, 'waiting', [], true),
    issue(3, 'waiting', [], true),
    issue(5, 'waiting', [], true),
  ]
  expect(numbers(items)).toEqual([{ title: 'Wave 0', numbers: [3, 5, 8] }])
})

test('board counts the issues that need the PM', () => {
  const items = [
    issue(1, 'blocked', [], true),
    issue(2, 'escalated', [], true),
    issue(3, 'decision', [], true),
    issue(4, 'malformed', [], true),
  ]
  expect(board(items)?.needPm).toBe(4)
})

test('STATE_COLOR holds the status scale', () => {
  expect(Object.keys(STATE_COLOR)).toHaveLength(13)
  for (const state of ['waiting', 'queued', 'parked']) expect(STATE_COLOR[state]).toBe('#6b6b6b')
  for (const state of ['running', 'stalled', 'changes']) expect(STATE_COLOR[state]).toBe('#8f4f08')
  expect(STATE_COLOR.review).toBe('#6b3fc4')
  expect(STATE_COLOR.ready).toBe('#007a8a')
  expect(STATE_COLOR.merged).toBe('#3d9a4f')
  for (const state of ['blocked', 'escalated', 'decision', 'malformed'])
    expect(STATE_COLOR[state]).toBe('#c8102e')
})

const NOW = Date.UTC(2026, 11, 19, 9, 30, 15)
const PANE_PROPS = {
  title: 'Process',
  isFocused: false,
  bodyColumns: 72,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 30 },
  view: {},
} as const
const CHAIN = JSON.stringify(chain(2))
const SURFACES = ['terminal', 'desktop'] as const

type Engine = Parameters<Parameters<typeof test>[1]>[0]
type Answer =
  | {
      value: {
        exitCode: number
        stdout: string
        stderr: string
        isStdoutTruncated: boolean
        isStderrTruncated: boolean
      }
    }
  | { deny: string }
type Clock = ReturnType<typeof mock.clock>

type WorldOptions = {
  // The root of the session, default /r.
  root?: string
  // The reason of an open that no surface draws.
  unplaced?: string
  // The reason of an open that the engine refuses.
  openDeny?: string
  // The entries of the store at the start, default none.
  store?: Record<string, unknown>
  // Whether another session claims the run first.
  isClaimLost?: boolean
  // Whether the store refuses the result of a run.
  isResultRefused?: boolean
  // The names beside the folder of the plugin, default only `workspace`.
  siblings?: string[]
  // The version folders of the cache, default none.
  versions?: string[]
  // The answer of the nth run of loop.py, counted from 1.
  run?: (count: number, clock: Clock) => Answer | Promise<Answer>
}

// One answer of a run: the exit code, the stdout and the stderr.
const answer = (exitCode: number, stdout: string, stderr = ''): Answer => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})

// A directory entry in the form of the list that the host answers.
const entry = (name: string) => ({
  name,
  kind: 'dir' as const,
  size: 0,
  mtimeMs: 0,
  isLink: false,
})

// The world beneath the plugin: the clock, the session, the folders, the process and the panes.
function world(on: On, options: WorldOptions = {}) {
  const clock = mock.clock(on, { now: NOW })
  const opened: string[] = []
  const runs: Array<{ argv: string[]; init: { cwd?: string; timeoutMs?: number } }> = []
  on('session.root', () => ({ value: options.root ?? '/r' }))
  on('session.repo', () => ({
    value: { root: '/main', remote: null, internal: false, name: null },
  }))
  if (options.isClaimLost)
    on('store.set', { key: 'claim:/main' }, () => ({ value: { isSet: false, version: 1 } }))
  if (options.isResultRefused)
    on('store.set', { key: 'result:/main' }, () => ({ deny: 'store locked' }))
  mock.store(on, options.store)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__workspace-desktop__${e.name}` } }))
  const toasts: string[] = []
  on('ui.toast', (_$, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.open', (_$, e) => {
    opened.push(e.id)
    if (options.openDeny !== undefined) return { deny: options.openDeny }
    return {
      value:
        options.unplaced === undefined
          ? { isPlaced: true }
          : { isPlaced: false, reason: options.unplaced },
    }
  })
  on('fs.list', (_$, e) => {
    const cache = e.path.replace(/\\/g, '/').endsWith('workspace')
    const names = cache ? (options.versions ?? []) : (options.siblings ?? ['workspace'])
    return { value: names.map(entry) }
  })
  on('process.run', async (_$, e) => {
    runs.push({ argv: [...e.argv], init: { ...e.init } })
    return options.run ? options.run(runs.length, clock) : answer(0, '[]')
  })
  return { clock, opened, runs, toasts }
}

// The store that another session of the repository left, with its last run at the given moment.
const left = (at: number, failure = '') => ({
  'claim:/main': at,
  'result:/main': { issues: chain(2), at, ranAt: at, failure },
})

// Starts the session and runs the first refresh.
async function start($: Engine, clock: Clock) {
  await $.session.start({ cwd: '/r', surface: 'desktop', isInteractive: true })
  await clock.settle()
}

// Moves the clock and lets the refresh that it started finish.
async function tick(clock: Clock, ms: number) {
  await clock.advance(ms)
  await clock.settle()
}

// The Process pane on the given surface.
const mount = ($: Engine, surface: 'terminal' | 'desktop') =>
  $.ui.mount({
    plugin: 'workspace-desktop',
    surface,
    component: 'Pane',
    requestId: 'process',
    props: PANE_PROPS,
  })

// The texts of the pane, in the order of the tree.
async function texts($: Engine): Promise<string[]> {
  const ui = await mount($, 'terminal')
  const found = (await ui.findAll({ type: 'Text' })).map(t => String(t.children.join('')))
  await ui.unmount()
  return found
}

test('hhmm writes the local hours and minutes on two digits', () => {
  const date = new Date(2026, 11, 19, 7, 5)
  expect(hhmm(date.getTime())).toBe('07:05')
})

test('the start opens the pane and runs loop.py status --json once', async ($, on) => {
  const { clock, opened, runs } = world(on)
  await start($, clock)
  expect(opened).toEqual(['process'])
  expect(runs).toHaveLength(1)
  const argv = runs[0]!.argv
  expect(argv[0]).toBe('python')
  expect(argv[1]!.replace(/\\/g, '/').endsWith('/workspace/scripts/loop.py')).toBe(true)
  expect(argv.slice(2)).toEqual(['status', '--json'])
  expect(runs[0]!.init.cwd).toBe('/main')
  expect(runs[0]!.init.timeoutMs).toBe(60000)
})

test('the script comes from the highest version folder of the cache', async ($, on) => {
  const { clock, runs } = world(on, {
    siblings: ['0.3.0'],
    versions: ['0.9.0', '0.53.1', '0.53.0'],
  })
  await start($, clock)
  expect(runs).toHaveLength(1)
  expect(runs[0]!.argv[1]!.replace(/\\/g, '/').endsWith('/workspace/0.53.1/scripts/loop.py')).toBe(
    true,
  )
})

test('the board draws the header, the waves and the states on both surfaces', async ($, on) => {
  const { clock } = world(on, { run: () => answer(0, CHAIN) })
  await start($, clock)
  for (const surface of SURFACES) {
    const ui = await mount($, surface)
    const header = `1 of 3 merged · 0 need the PM · ${hhmm(NOW)}`
    expect(await ui.find({ type: 'Text', text: header })).toBeDefined()
    for (const title of ['Wave 0', 'Wave 1', 'Wave 2'])
      expect(await ui.find({ type: 'Text', text: title })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '#2 t2' })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: 'running' }))?.props.color).toBe('#8f4f08')
    expect(await ui.find({ type: 'Text', text: /#4/ })).toBeUndefined()
    expect(await ui.findAll({ type: 'Svg' })).toEqual([])
    await ui.unmount()
  }
})

test('a title is cut to 40 characters', async ($, on) => {
  const title = '0123456789'.repeat(5)
  const items = [{ ...issue(2, 'running', [], true), title }]
  const { clock } = world(on, { run: () => answer(0, JSON.stringify(items)) })
  await start($, clock)
  expect(await texts($)).toContain(`#2 ${title.slice(0, 40)}`)
})

test('with no seed the pane reads No active run.', async ($, on) => {
  const { clock } = world(on, { run: () => answer(0, '[]') })
  await start($, clock)
  const all = await texts($)
  expect(all).toContain('No active run.')
  expect(all.some(text => text.startsWith('Wave'))).toBe(false)
})

test('the timer runs loop.py every 60 s', async ($, on) => {
  const { clock, runs } = world(on)
  await start($, clock)
  expect(runs).toHaveLength(1)
  await tick(clock, 60000)
  expect(runs).toHaveLength(2)
  await tick(clock, 60000)
  expect(runs).toHaveLength(3)
})

test('a session where no surface draws the pane runs no loop.py', async ($, on) => {
  const { clock, runs } = world(on, { unplaced: 'below 144 columns' })
  await start($, clock)
  expect(runs).toHaveLength(0)
  await tick(clock, 60000)
  await tick(clock, 60000)
  expect(runs).toHaveLength(0)
})

for (const root of ['/r/.claude/worktrees/issue-7', 'C:\\r\\.claude\\worktrees\\issue-7'])
  test(`a worker session at ${root} never runs loop.py`, async ($, on) => {
    const at = NOW - 3600000
    const { clock, opened, runs } = world(on, { root, store: left(at) })
    await start($, clock)
    await tick(clock, 60000)
    expect(opened).toEqual([])
    await $.command.run({ command: 'workspace-desktop:process' })
    await clock.settle()
    expect(opened).toEqual(['process'])
    expect(await texts($)).toContain(`1 of 3 merged · 0 need the PM · ${hhmm(at)}`)
    await tick(clock, 60000)
    expect(runs).toHaveLength(0)
  })

test('the command of a worker session with no shared result gives the reason', async ($, on) => {
  const { clock, runs } = world(on, { root: '/r/.claude/worktrees/issue-7' })
  await $.command.run({ command: 'workspace-desktop:process' })
  await clock.settle()
  expect(runs).toHaveLength(0)
  expect(await texts($)).toContain(
    `Refresh failed at ${hhmm(NOW)}: no other session shared a result`,
  )
})

test('a worktree session that is no worker opens the pane and runs loop.py', async ($, on) => {
  const { clock, opened, runs } = world(on, { root: '/r/.claude/worktrees/brave-fox' })
  await start($, clock)
  expect(opened).toEqual(['process'])
  expect(runs).toHaveLength(1)
})

test('a tick skips while a refresh still runs', async ($, on) => {
  const { clock, runs } = world(on, {
    run: async (_count, c) => {
      await c.sleep(90000)
      return answer(0, '[]')
    },
  })
  await start($, clock)
  await tick(clock, 60000)
  expect(runs).toHaveLength(1)
  await tick(clock, 60000)
  expect(runs).toHaveLength(2)
})

test('a failed exit keeps the board and adds the failure line', async ($, on) => {
  const { clock } = world(on, {
    run: count => (count === 1 ? answer(0, CHAIN) : answer(1, '', 'gh: boom')),
  })
  await start($, clock)
  await tick(clock, 60000)
  const all = await texts($)
  expect(all).toContain('Wave 0')
  expect(all).toContain(`Refresh failed at ${hhmm(NOW + 60000)}: gh: boom`)
})

test('a stderr of 200 characters is cut to 160', async ($, on) => {
  const { clock } = world(on, { run: () => answer(1, '', ' '.concat('e'.repeat(200), '\n')) })
  await start($, clock)
  expect(await texts($)).toContain(`Refresh failed at ${hhmm(NOW)}: ${'e'.repeat(160)}`)
})

test('an empty stderr gives the reason exit and the code', async ($, on) => {
  const { clock } = world(on, { run: () => answer(1, '') })
  await start($, clock)
  expect(await texts($)).toContain(`Refresh failed at ${hhmm(NOW)}: exit 1`)
})

test('an exit of 0 with no JSON array gives the reason no JSON array', async ($, on) => {
  const { clock } = world(on, { run: () => answer(0, 'master') })
  await start($, clock)
  expect(await texts($)).toContain(`Refresh failed at ${hhmm(NOW)}: no JSON array`)
})

test('an array that holds no objects gives the reason no JSON array', async ($, on) => {
  const { clock } = world(on, { run: () => answer(0, '[null, 1]') })
  await start($, clock)
  expect(await texts($)).toContain(`Refresh failed at ${hhmm(NOW)}: no JSON array`)
})

test('an issue that misses a key gives the reason no JSON array', async ($, on) => {
  const { clock } = world(on, {
    run: () => answer(0, JSON.stringify([{ number: 1, active: true }])),
  })
  await start($, clock)
  expect(await texts($)).toContain(`Refresh failed at ${hhmm(NOW)}: no JSON array`)
})

test('a run that the engine rejects at its timeout gives the reason timeout', async ($, on) => {
  const { clock } = world(on, {
    run: async (_count, c) => {
      await c.sleep(60000)
      return { deny: 'still running' }
    },
  })
  await start($, clock)
  await tick(clock, 60000)
  expect(await texts($)).toContain(`Refresh failed at ${hhmm(NOW)}: timeout`)
})

test('a run that the engine rejects before its timeout gives the error', async ($, on) => {
  const { clock } = world(on, { run: () => ({ deny: 'spawn failed' }) })
  await start($, clock)
  const line = (await texts($)).find(text => text.startsWith(`Refresh failed at ${hhmm(NOW)}: `))
  expect(line).toContain('spawn failed')
  expect(line).not.toContain('timeout')
})

test('a session start whose open fails toasts the reason and goes on', async ($, on) => {
  const { clock, runs, toasts } = world(on, { openDeny: 'no pane' })
  await start($, clock)
  expect(toasts.some(text => text.startsWith('Process: ') && text.includes('no pane'))).toBe(true)
  expect(runs).toHaveLength(0)
})

test('with no core beside the plugin the pane fails and no run starts', async ($, on) => {
  const { clock, runs } = world(on, { siblings: ['0.3.0'] })
  await start($, clock)
  expect(runs).toHaveLength(0)
  expect((await texts($)).some(text => text.startsWith('Refresh failed at'))).toBe(true)
})

test('a good run after a failure clears the failure line', async ($, on) => {
  const { clock } = world(on, {
    run: count => (count === 1 ? answer(1, '', 'gh: boom') : answer(0, CHAIN)),
  })
  await start($, clock)
  expect((await texts($)).some(text => text.startsWith('Refresh failed'))).toBe(true)
  await tick(clock, 60000)
  expect((await texts($)).some(text => text.startsWith('Refresh failed'))).toBe(false)
})

test('the command opens the pane, starts one refresh and no timer', async ($, on) => {
  const { clock, opened, runs } = world(on)
  const { text } = await $.command.run({ command: 'workspace-desktop:process' })
  expect(text).toBe('Process opened.')
  await clock.settle()
  expect(opened).toEqual(['process'])
  expect(runs).toHaveLength(1)
  await tick(clock, 60000)
  expect(runs).toHaveLength(1)
})

test('the command inside the minute of a run starts no second run', async ($, on) => {
  const { clock, runs } = world(on)
  await start($, clock)
  await $.command.run({ command: 'workspace-desktop:process' })
  await clock.settle()
  expect(runs).toHaveLength(1)
  await tick(clock, 60000)
  expect(runs).toHaveLength(2)
})

test('a fresh shared result draws the board and starts no run until it is old', async ($, on) => {
  const at = NOW - 40000
  const { clock, runs } = world(on, { store: left(at, 'Refresh failed at 09:29: gh: boom') })
  await start($, clock)
  expect(runs).toHaveLength(0)
  const all = await texts($)
  expect(all).toContain(`1 of 3 merged · 0 need the PM · ${hhmm(at)}`)
  expect(all).toContain('Refresh failed at 09:29: gh: boom')
  await tick(clock, 15000)
  expect(runs).toHaveLength(0)
  await tick(clock, 15000)
  expect(runs).toHaveLength(1)
})

test('an old shared result starts one run and takes its result', async ($, on) => {
  const { clock, runs } = world(on, { store: left(NOW - 60000) })
  await start($, clock)
  expect(runs).toHaveLength(1)
  expect(await texts($)).toEqual(['No active run.'])
})

test('a failed run keeps the board of the shared result', async ($, on) => {
  const { clock } = world(on, {
    store: left(NOW - 60000),
    run: () => answer(1, '', 'gh: boom'),
  })
  await start($, clock)
  const all = await texts($)
  expect(all).toContain(`1 of 3 merged · 0 need the PM · ${hhmm(NOW - 60000)}`)
  expect(all).toContain(`Refresh failed at ${hhmm(NOW)}: gh: boom`)
})

test('a session that loses the claim to another session starts no run', async ($, on) => {
  const { clock, runs } = world(on, { store: left(NOW - 60000), isClaimLost: true })
  await start($, clock)
  expect(runs).toHaveLength(0)
  expect(await texts($)).toContain('Wave 0')
})

test('a result that the store refuses keeps its failure line until the next run', async ($, on) => {
  const { clock, runs } = world(on, { store: left(NOW - 60000), isResultRefused: true })
  await start($, clock)
  await tick(clock, 15000)
  expect(runs).toHaveLength(1)
  const all = await texts($)
  expect(all).toContain('Wave 0')
  const line = all.find(text => text.startsWith(`Refresh failed at ${hhmm(NOW)}: `))
  expect(line).toContain('store locked')
})

test('a claim of a moment to come does not stop the runs', async ($, on) => {
  const { clock, runs } = world(on, { store: left(NOW + 3600000) })
  await start($, clock)
  expect(runs).toHaveLength(1)
})

test('a command whose open no surface draws answers the reason and runs nothing', async ($, on) => {
  const { clock, runs } = world(on, { unplaced: 'below 144 columns' })
  const { text } = await $.command.run({ command: 'workspace-desktop:process' })
  await clock.settle()
  expect(text).toBe('Process: below 144 columns')
  expect(runs).toHaveLength(0)
})
