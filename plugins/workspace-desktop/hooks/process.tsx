import type { EngineInterface, Register } from 'claude-code'

// One issue of the JSON form of `loop.py status --json`.
export type ProcessItem = {
  number: number
  title: string
  state: string
  blocked_by: number[]
  pr: string | null
  active: boolean
}

export type Wave = { title: string; items: ProcessItem[] }

export type Board = { waves: Wave[]; total: number; merged: number; needPm: number }

// The color of each state of `loop.py`, from the status scale of assets/BRAND.md.
export const STATE_COLOR: Record<string, string> = {
  waiting: '#6b6b6b',
  queued: '#6b6b6b',
  parked: '#6b6b6b',
  ready: '#007a8a',
  running: '#8f4f08',
  stalled: '#8f4f08',
  changes: '#8f4f08',
  review: '#6b3fc4',
  merged: '#3d9a4f',
  blocked: '#c8102e',
  escalated: '#c8102e',
  decision: '#c8102e',
  malformed: '#c8102e',
}

const NEED_PM = new Set(['blocked', 'escalated', 'decision', 'malformed'])

// ----------------------------------------------------------------------------------------
// board: the waves of the run that the active issues seed.
// ----------------------------------------------------------------------------------------
/**
 * Args: items, the issues of the JSON form.
 * Returns: the waves and the counts of the run, or null when no issue is active.
 */
export function board(items: ProcessItem[]): Board | null {
  const seeds = items.filter(item => item.active)
  if (seeds.length === 0) return null

  const byNumber = new Map(items.map(item => [item.number, item]))
  // A link joins two issues of the array, so each number lists both directions.
  const links = new Map<number, number[]>(items.map(item => [item.number, []]))
  for (const item of items)
    for (const blocker of item.blocked_by)
      if (byNumber.has(blocker)) {
        links.get(item.number)!.push(blocker)
        links.get(blocker)!.push(item.number)
      }

  // The run is every issue that a chain of links joins to a seed.
  const run = new Set<number>(seeds.map(seed => seed.number))
  const stack = [...run]
  while (stack.length > 0)
    for (const next of links.get(stack.pop()!)!)
      if (!run.has(next)) {
        run.add(next)
        stack.push(next)
      }

  // Each pass gives a wave to every issue whose blockers in the run all have one.
  const blockers = new Map<number, number[]>()
  for (const number of run)
    blockers.set(
      number,
      byNumber.get(number)!.blocked_by.filter(b => run.has(b)),
    )
  const wave = new Map<number, number>()
  for (let given = 1; given > 0;) {
    const pass = new Map<number, number>()
    for (const number of run)
      if (!wave.has(number) && blockers.get(number)!.every(b => wave.has(b)))
        pass.set(number, Math.max(-1, ...blockers.get(number)!.map(b => wave.get(b)!)) + 1)
    for (const [number, value] of pass) wave.set(number, value)
    given = pass.size
  }

  const members = [...run].sort((a, b) => a - b).map(number => byNumber.get(number)!)
  const waves: Wave[] = []
  for (const item of members) {
    const index = wave.get(item.number)
    if (index === undefined) continue
    while (waves.length <= index) waves.push({ title: `Wave ${waves.length}`, items: [] })
    waves[index]!.items.push(item)
  }
  const cycle = members.filter(item => !wave.has(item.number))
  if (cycle.length > 0) waves.push({ title: 'Cycle', items: cycle })

  return {
    waves,
    total: members.length,
    merged: members.filter(item => item.state === 'merged').length,
    needPm: members.filter(item => NEED_PM.has(item.state)).length,
  }
}

export const PANE = 'process'
// The least time between two runs of one repository, and the time between two reads of the
// shared result. A read finds a due run and the result of another session within READ_MS.
const REFRESH_MS = 60000
const READ_MS = 15000
const RUN_MS = 60000
const FAILED = '#c8102e'

// The result that the sessions of one repository share, in the store of the plugin: the issues
// and the time of the last good run, and the start and the failure line of the last run.
type Shared = { issues: ProcessItem[] | null; at: number; ranAt: number; failure: string }

// The issues of the last shared result, the time of its last good run and the failure line.
let issues: ProcessItem[] | null = null
let refreshedAt = 0
let failure = ''
// The time of the last failure of this session that the shared result does not hold.
let failedAt = 0
// Whether a refresh runs, whether the timer started, and the isPlaced of the last open.
let isRefreshing = false
let isTimerStarted = false
let placed = false

// ----------------------------------------------------------------------------------------
// hhmm: the local time of a moment.
// ----------------------------------------------------------------------------------------
/**
 * Args: ms, the moment in milliseconds since the epoch.
 * Returns: the local hours and minutes, each on two digits, joined by a colon.
 */
export function hhmm(ms: number): string {
  const date = new Date(ms)
  return [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
}

// ----------------------------------------------------------------------------------------
// coreRoot: the folder of the plugin `workspace`.
// ----------------------------------------------------------------------------------------
// Beside the plugin in a checkout, or the highest version folder of the cache.
async function coreRoot($: EngineInterface): Promise<string> {
  const beside = await $.fs.list(`${$.plugin.root}/..`)
  if (beside.some(entry => entry.name === 'workspace')) return `${$.plugin.root}/../workspace`

  const cache = `${$.plugin.root}/../../workspace`
  const versions = (await $.fs.list(cache)).map(entry => entry.name).filter(n => /^[\d.]+$/.test(n))
  if (versions.length === 0) throw new Error('no plugin `workspace` is beside `workspace-desktop`')
  const parts = (version: string) => version.split('.').map(Number)
  const newer = (a: string, b: string) => {
    const [x, y] = [parts(a), parts(b)]
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const diff = (x[i] ?? 0) - (y[i] ?? 0)
      if (diff !== 0) return diff > 0
    }
    return false
  }
  return `${cache}/${versions.reduce((best, version) => (newer(version, best) ? version : best))}`
}

// ----------------------------------------------------------------------------------------
// refresh: the shared result, after at most one run of `loop.py status --json`.
// ----------------------------------------------------------------------------------------
/**
 * Runs the driver when no session of the repository started a run in the last REFRESH_MS.
 * A worker session never runs it. Then it takes the shared result and redraws the pane.
 * A call while a refresh runs returns at once.
 * Args: $, the engine interface.
 */
export async function refresh($: EngineInterface): Promise<void> {
  if (isRefreshing) return
  isRefreshing = true
  try {
    // The time of the start of the run, read before the run so that a stopped clock fails first.
    const now = await $.clock.now()
    try {
      await share($, now)
    } catch (err) {
      failure = failed(now, err instanceof Error ? err.message : String(err))
      failedAt = now
    }
  } finally {
    isRefreshing = false
    $.ui.invalidate('ui.render')
  }
}

// The failure line of a refresh that started at a moment.
const failed = (now: number, reason: string) =>
  `Refresh failed at ${hhmm(now)}: ${reason.trim().slice(0, 160)}`

// Whether a session root is the worktree of a worker, which the driver names issue-<N>.
const isWorker = (root: string) => /[\\/]\.claude[\\/]worktrees[\\/]issue-\d+$/.test(root)

// Takes the shared result, after a run when one is due and the session is no worker.
async function share($: EngineInterface, now: number): Promise<void> {
  const session = await $.session.root()
  const root = (await $.session.repo())?.root ?? session
  if (!isWorker(session)) await runWhenDue($, root, now)
  const shared = await $.store.get(`result:${root}`)
  if (!isShared(shared)) {
    if (isWorker(session)) throw new Error('no other session shared a result')
    return
  }
  issues = shared.issues
  refreshedAt = shared.at
  // An older run does not clear a later failure of this session.
  if (shared.ranAt >= failedAt) failure = shared.failure
}

// Two keys of the store, which every session shares, serve one repository. `claim:<root>` holds
// the start of the last run, and its conditional write lets one session start the next run.
// `result:<root>` holds the shared result.
async function runWhenDue($: EngineInterface, root: string, now: number): Promise<void> {
  const claim = await $.store.get(`claim:${root}`, { isVersioned: true })
  const age = typeof claim.value === 'number' ? now - claim.value : REFRESH_MS
  // An age below 0 comes from a clock that moved back.
  if (age >= 0 && age < REFRESH_MS) return
  const script = `${await coreRoot($)}/scripts/loop.py`
  const { isSet } = await $.store.set(`claim:${root}`, now, { ifVersion: claim.version })
  if (!isSet) return
  const ran = await runStatus($, script, root, now)
  const last = await $.store.get(`result:${root}`)
  const kept = isShared(last) ? last : { issues: null, at: 0 }
  await $.store.set(
    `result:${root}`,
    typeof ran === 'string'
      ? { ...kept, ranAt: now, failure: failed(now, ran) }
      : { issues: ran, at: now, ranAt: now, failure: '' },
  )
}

// One run of the driver at the root: the issues, or the reason of the failure.
async function runStatus(
  $: EngineInterface,
  script: string,
  cwd: string,
  now: number,
): Promise<ProcessItem[] | string> {
  try {
    const ran = await $.process.run(['python', script, 'status', '--json'], {
      cwd,
      timeoutMs: RUN_MS,
    })
    const detail = ran.stderr.trim()
    if (ran.exitCode !== 0) return detail || `exit ${ran.exitCode}`
    return parseArray(ran.stdout) ?? (detail || 'no JSON array')
  } catch (err) {
    // The engine rejects a run at its timeout. An earlier rejection names its own cause.
    // A clock that a reload stopped refuses the read, and the cause then shows.
    const isLate = await $.clock.now().then(
      later => later - now >= RUN_MS,
      () => false,
    )
    return isLate ? 'timeout' : err instanceof Error ? err.message : String(err)
  }
}

// Whether a value of the store holds a shared result.
function isShared(value: unknown): value is Shared {
  if (typeof value !== 'object' || value === null) return false
  const shared = value as Record<string, unknown>
  return (
    (shared.issues === null || (Array.isArray(shared.issues) && shared.issues.every(isItem))) &&
    typeof shared.at === 'number' &&
    typeof shared.ranAt === 'number' &&
    typeof shared.failure === 'string'
  )
}

// Whether a parsed value holds the six keys of one issue of the JSON form.
function isItem(value: unknown): value is ProcessItem {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Record<string, unknown>
  return (
    typeof item.number === 'number' &&
    typeof item.title === 'string' &&
    typeof item.state === 'string' &&
    Array.isArray(item.blocked_by) &&
    item.blocked_by.every(b => typeof b === 'number') &&
    (item.pr === null || typeof item.pr === 'string') &&
    typeof item.active === 'boolean'
  )
}

// The array of issues that a text holds as JSON, or null.
function parseArray(text: string): ProcessItem[] | null {
  try {
    const value: unknown = JSON.parse(text)
    return Array.isArray(value) && value.every(isItem) ? value : null
  } catch {
    return null
  }
}

// ----------------------------------------------------------------------------------------
// draw: the tree of the pane.
// ----------------------------------------------------------------------------------------
/**
 * Args: ui, the resolved elements. state, the issues, the time and the failure line.
 * Returns: the tree of the pane, drawn with Box and Text only.
 */
export function draw(
  ui: ReturnType<EngineInterface['ui']['resolve']>,
  state: { issues: ProcessItem[] | null; at: number; failure: string },
) {
  const { Box, Text } = ui
  const run = state.issues === null ? null : board(state.issues)
  const failed = state.failure === '' ? null : <Text color={FAILED}>{state.failure}</Text>
  if (run === null)
    return (
      <Box flexDirection="column">
        <Text>No active run.</Text>
        {failed}
      </Box>
    )
  return (
    <Box flexDirection="column" rowGap={1}>
      <Text>{`${run.merged} of ${run.total} merged · ${run.needPm} need the PM · ${hhmm(state.at)}`}</Text>
      {failed}
      <Box flexDirection="row" flexWrap="wrap" columnGap={2} rowGap={1}>
        {run.waves.map(wave => (
          <Box key={wave.title} flexDirection="column">
            <Text bold>{wave.title}</Text>
            {wave.items.map(item => (
              <Box key={String(item.number)} flexDirection="row" columnGap={1}>
                <Text>{`#${item.number} ${item.title.slice(0, 40)}`}</Text>
                <Text color={STATE_COLOR[item.state]}>{item.state}</Text>
              </Box>
            ))}
          </Box>
        ))}
      </Box>
    </Box>
  )
}

// Opens the pane and stores whether a surface draws it, for the session start and the command.
async function openPane($: EngineInterface) {
  const opened = await $.ui.open({ id: PANE, title: 'Process', columns: 72 })
  placed = opened.isPlaced
  return opened
}

// ----------------------------------------------------------------------------------------
// startProcess: the open of the pane at the session start and the timer.
// ----------------------------------------------------------------------------------------
/**
 * Opens the pane, starts the one timer of the module and the first refresh when a surface
 * draws the pane. In a worker session it does nothing, because nobody reads the pane there.
 * Args: $, the engine interface.
 */
export async function startProcess($: EngineInterface): Promise<void> {
  if (isWorker(await $.session.root())) return
  await openPane($)
  if (!isTimerStarted) {
    isTimerStarted = true
    $.clock.every(READ_MS, () => {
      if (placed) void refresh($)
    })
  }
  if (placed)
    $.clock.after(0, () => {
      void refresh($)
    })
}

export const register: Register = on => {
  // The command: the skill supplies the name, so this hook answers it and registers none.
  // It opens the pane, stores the isPlaced of the open and starts one refresh, no timer.
  on('command.run', { command: 'workspace-desktop:process' }, async $ => {
    const opened = await openPane($)
    if (!opened.isPlaced) return { text: `Process: ${opened.reason}` }
    $.clock.after(0, () => {
      void refresh($)
    })
    return { text: 'Process opened.' }
  }).catch((_$, _e, next) => ({
    text: `Process failed: ${next.error.message ?? next.error.kind}`,
  }))

  // The pane: the board of the last good refresh and the failure line of a bad one.
  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) =>
    draw($.ui.resolve(e), { issues, at: refreshedAt, failure }),
  )
}
