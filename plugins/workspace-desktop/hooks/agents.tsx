// A port of the mod savvy-progress (MIT), the folder plugins/savvy-progress of JohnnyVizz/claude-kit.
// Its license notice is in THIRD_PARTY_NOTICES.md.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, ResolveInput } from 'claude-code'

import type { AgentRun, Flow, Panel, Phase } from '../types'

const flow = atom({ plugin: 'workspace-desktop', key: 'flow' } as const, null)
const agents = atom({ plugin: 'workspace-desktop', key: 'agents' } as const, [])
const panel = atom({ plugin: 'workspace-desktop', key: 'panel' } as const, {
  isCompact: false,
  isDoneCollapsed: false,
  autoOpenedFor: '',
})
const now = atom({ plugin: 'workspace-desktop', key: 'now' } as const, 0)

export const AGENTS_PANE = 'agents'
// The tools' schemas are advice to the model, not a check: what a call may ask
// the band and the panel to draw is bounded here.
const MAX_TASKS = 200
const MAX_TITLE = 120
const ACCENT = '#8f8cf4'
const DONE = '#5fbf8f'

export type ProgressInput = {
  title?: string
  total?: number
  done?: number
  phase?: Phase
  finished?: boolean
}

// One step of the task list of the session.
export type Step = { content: string; status: 'pending' | 'in_progress' | 'completed' }

// The input of the tool mcp__ccd_turn__update_plan, read as unknown because the model writes it.
export type PlanInput = { items?: unknown; advance?: unknown; done?: unknown; start?: unknown }

// The copy of the task list. A reload of the module empties it.
let steps: Step[] = []

const STATUSES: readonly Step['status'][] = ['pending', 'in_progress', 'completed']

// The step numbers of a list of values: whole numbers inside 1..length, as indexes.
const indexes = (values: unknown, length: number): number[] =>
  (Array.isArray(values) ? values : [])
    .filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= length)
    .map(n => n - 1)

// ---------------------------------------------------------------------------
// applyPlan
// Applies the keys of one update_plan call to the list, in the order items, advance, done,
// start. Returns a new list and ignores a value of the wrong type.
//
// Args:
//   list: the steps before the call.
//   input: the input of the call.
// Returns:
//   The steps after the call.
// ---------------------------------------------------------------------------
export function applyPlan(list: Step[], input: PlanInput): Step[] {
  let out = list.map(step => ({ ...step }))
  if (Array.isArray(input.items)) {
    out = input.items
      .filter(
        (item): item is { content: string; status?: unknown } =>
          typeof item?.content === 'string' && item.content.trim() !== '',
      )
      .slice(0, MAX_TASKS)
      .map(item => ({
        content: item.content,
        status: STATUSES.find(status => status === item.status) ?? 'pending',
      }))
  }
  if (input.advance === true) {
    const current = out.findIndex(step => step.status === 'in_progress')
    if (current >= 0) out[current].status = 'completed'
    const next = out.findIndex((step, i) => i > current && step.status === 'pending')
    if (next >= 0) out[next].status = 'in_progress'
  }
  for (const i of indexes(input.done, out.length)) out[i].status = 'completed'
  const [start] = indexes([input.start], out.length)
  if (start !== undefined) out[start].status = 'in_progress'
  return out
}

// ---------------------------------------------------------------------------
// flowInput
// The progress of a task list: the title is the step in progress, else the first pending
// step, else the last step.
//
// Args:
//   list: the steps, at least one.
// Returns:
//   The ProgressInput of the list, in the phase delegate.
// ---------------------------------------------------------------------------
export function flowInput(list: Step[]): ProgressInput {
  const shown =
    list.find(step => step.status === 'in_progress') ??
    list.find(step => step.status === 'pending') ??
    list[list.length - 1]
  const done = list.filter(step => step.status === 'completed').length
  return {
    title: shown.content,
    total: list.length,
    done,
    phase: 'delegate',
    finished: done === list.length,
  }
}

const S = {
  pane: 'Agents',
  cost: 'Cost',
  tokens: 'Tokens',
  time: 'Time',
  collapse: 'Collapse',
  expand: 'Expand',
  running: 'Running',
  finished: 'Finished',
  empty: 'No subagents yet.',
  round: 'round',
  failed: 'error',
  tokensWord: 'tokens',
  agentsCount: 'agents',
  isRunning: 'running',
  isFinished: 'finished',
  done: 'Done',
  tasks: 'Tasks',
  ctx: 'ctx',
} as const

const blank = (): Flow => ({
  title: 'savvy-flow',
  total: 0,
  done: 0,
  running: 0,
  phase: 'delegate',
  isFinished: false,
})

const isNewFlow = (prev: Flow | null): boolean => !prev || prev.isFinished

const merge = (prev: Flow | null, input: ProgressInput): Flow => {
  // A new title means a new flow: never carry counters over from an earlier one.
  const base = isNewFlow(prev) || !prev ? blank() : { ...blank(), ...prev }
  const total = Math.min(MAX_TASKS, Math.max(0, Math.round(input.total ?? base.total)))
  const done = Math.min(total || Infinity, Math.max(0, Math.round(input.done ?? base.done)))
  const phase = input.phase ?? base.phase
  return {
    ...base,
    title: clip(input.title?.trim() || base.title, MAX_TITLE),
    total,
    done,
    phase: input.finished ? 'close' : phase,
    isFinished: input.finished === true,
  }
}

const label = (f: Flow): string => {
  const s = S
  if (f.isFinished) return s.done
  return `${s.tasks} ${f.done}/${f.total}`
}

const ratio = (f: Flow): number => (f.isFinished ? 1 : f.total ? f.done / f.total : 0)

// Deterministic noise so the dither does not shimmer between redraws.
const noise = (x: number, y: number): number => {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453
  return s - Math.floor(s)
}

// The whole row is one SVG: the desktop wraps sibling elements onto new lines,
// so title, bar, percent and the crab live in one drawing; only the count and
// the dismiss are Buttons beside it.
const H = 22
const BAR_H = 16
const CRAB_W = 26
// The crab's drawing grid is 30 units wide, props included.
const CRAB_BOX = 30
const CELL = 3
const FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',sans-serif"

const xml = (s: string): string =>
  s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)

const clip = (s: string, max: number): string =>
  s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s

// CJK, fullwidth forms and emoji advance about 1em; at 0.56em a Chinese title was sized at half its width and the bar drew over it.
const WIDE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF01-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u

// Rough advance of system UI text, in em; good enough to size the title's slot.
const charEm = (ch: string): number =>
  WIDE.test(ch)
    ? 1
    : /[\s.,:;'|!il1()[\]]/.test(ch)
      ? 0.3
      : /[A-ZА-ЯЁmwшщжюМШЩЖЮ@%]/.test(ch)
        ? 0.72
        : 0.56

const textWidth = (s: string, size: number): number =>
  [...s].reduce((w, ch) => w + charEm(ch) * size, 0)

// Cuts `s` to fit `maxW` pixels, with an ellipsis when it had to cut.
const fitText = (s: string, size: number, maxW: number): string => {
  if (textWidth(s, size) <= maxW) return s
  let out = ''
  for (const ch of s) {
    if (textWidth(out + ch + '…', size) > maxW) break
    out += ch
  }
  return out + '…'
}

const rowSvg = (f: Flow, W: number, isWorking: boolean): string => {
  // The title takes what it needs, up to 40% of the row; the bar takes the rest.
  const title = fitText(f.title, 13, Math.max(60, W * 0.4))
  const BAR_X = Math.round(16 + textWidth(title, 13) + 12)
  const BAR_W = Math.max(60, W - BAR_X - 46 - CRAB_W)
  const color = f.isFinished ? DONE : ACCENT
  const y0 = (H - BAR_H) / 2
  const fillW = Math.round(BAR_W * ratio(f))
  const runW = f.total ? Math.round((BAR_W * Math.min(f.total, f.done + f.running)) / f.total) : 0
  const dots: string[] = []
  // Dithered fill: sparse at the start, dense toward the head.
  const cols = Math.floor(fillW / CELL)
  const rows = Math.floor(BAR_H / CELL)
  for (let c = 0; c < cols; c++) {
    const density = 0.35 + 0.6 * Math.pow(c / Math.max(1, cols), 1.2)
    for (let r = 0; r < rows; r++) {
      if (noise(c, r) < density)
        dots.push(
          `<rect class="t${Math.floor(noise(r, c) * 4)}" x="${c * CELL + 1}" y="${r * CELL + 1}" width="2" height="2"/>`,
        )
    }
  }
  // Handed to workers, not yet accepted: a faint second layer.
  const faint: string[] = []
  for (let c = cols; c < Math.floor(runW / CELL); c++) {
    for (let r = 0; r < rows; r++) {
      if (noise(c + 7, r + 3) < 0.2)
        faint.push(
          `<rect class="t${Math.floor(noise(r + 5, c) * 4)}" x="${c * CELL + 1}" y="${r * CELL + 1}" width="1.7" height="1.7"/>`,
        )
    }
  }

  const ticks: string[] = []
  for (let i = 1; i < f.total; i++) {
    const x = Math.round((BAR_W * i) / f.total)
    if (x > fillW + 4)
      ticks.push(`<rect x="${x}" y="${BAR_H / 2 - 4}" width="1.5" height="8" rx="0.75"/>`)
  }

  const text = label(f)
  const pillW = Math.round(18 + text.length * 6.6)
  const pillX = Math.max(0, Math.min(BAR_W - pillW, fillW - pillW))
  const percent = `${Math.round(ratio(f) * 100)}%`
  const titleAt = 'x="16"'
  const percentAt = `x="${W - CRAB_W - 6}" y="${H / 2 + 4.5}" text-anchor="end"`
  const crabW = CRAB_BOX * 0.8

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>
.t{fill:#1f1f1f}.m{fill:#8a8a8a}.k{fill:#e4e4e2}.tk{fill:#b4b4b0}
@media (prefers-color-scheme: dark){.t{fill:#ececec}.m{fill:#9a9a9a}.k{fill:#2c2c2c}.tk{fill:#5a5a5a}}
/* Pixels twinkle in four out-of-phase groups; a finished bar settles to a slow glow. */
.t0,.t1,.t2,.t3{animation:tw ${f.isFinished ? 3.2 : 2.2}s ease-in-out infinite}
.t1{animation-duration:${f.isFinished ? 3.8 : 2.8}s;animation-delay:-.7s}.t2{animation-duration:${f.isFinished ? 4.4 : 1.9}s;animation-delay:-1.3s}.t3{animation-duration:${f.isFinished ? 3.5 : 3.3}s;animation-delay:-.4s}
@keyframes tw{0%,100%{opacity:1}50%{opacity:${f.isFinished ? 0.8 : 0.3}}}
@media (prefers-reduced-motion: reduce){.t0,.t1,.t2,.t3{animation:none}}
</style>
<defs><clipPath id="c"><rect x="0" y="0" width="${BAR_W}" height="${BAR_H}" rx="${BAR_H / 2}"/></clipPath></defs>
<circle cx="5" cy="${H / 2}" r="4" fill="${color}"/>
<text class="t" ${titleAt} y="${H / 2 + 4.5}" font-family="${FONT}" font-size="13" font-weight="500">${xml(title)}</text>
<g transform="translate(${BAR_X},${y0})">
<rect class="k" width="${BAR_W}" height="${BAR_H}" rx="${BAR_H / 2}"/>
<g clip-path="url(#c)">
<g fill="${color}">${dots.join('')}</g>
<g fill="${color}" opacity="0.45">${faint.join('')}</g>
<g class="tk">${ticks.join('')}</g>
</g>
<rect x="${pillX}" width="${pillW}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${color}"/>
<text x="${pillX + pillW / 2}" y="${BAR_H / 2 + 4}" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="600" fill="#ffffff">${xml(text)}</text>
</g>
<text class="m" ${percentAt} font-family="${FONT}" font-size="12.5" font-variant-numeric="tabular-nums">${percent}</text>
${CRAB_CSS}${crab(W - CRAB_W + 1, 0, 'other', false, isWorking, 0.8)}
</svg>`
}

const barText = (f: Flow, width: number): string => {
  const filled = Math.round(width * ratio(f))
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

// ---------------------------------------------------------------------------
// Agents panel: every subagent of the session.

const TIER_COLOR: Record<string, string> = {
  fable: '#7F77DD',
  heavy: '#D85A30',
  careful: '#BA7517',
  medium: '#378ADD',
  light: '#1D9E75',
  other: '#888780',
}

// The color of a tier, grey for an unknown one.
const colorOf = (tier: string): string => TIER_COLOR[tier] ?? '#888780'

const TIER_MODEL: Record<string, [model: string, effort: string]> = {
  fable: ['Fable', 'high'],
  heavy: ['Opus', 'xhigh'],
  careful: ['Opus', 'high'],
  medium: ['Opus', 'medium'],
  light: ['Opus', 'low'],
}

// "Opus 5.5 · low" for a run, or just the model when no effort was seen.
const runModel = (a: AgentRun): string =>
  a.effort ? `${modelName(a.model)} · ${a.effort}` : modelName(a.model)

// USD per million tokens: input, output, cache read, cache write. The first row that
// matches a model id wins, so a release sits above its family.
// The engine reports tokens, not money, so the panel's cost is an estimate. It reports
// one cache-write count with no split by lifetime; writes are priced at the 1-hour
// rate (2x input), which is what Claude Code writes on a subscription.
type Price = [input: number, output: number, cacheRead: number, cacheWrite: number]

const PRICES: [RegExp, Price][] = [
  [/fable-5-2(?!\d)/, [8, 40, 0.2, 16]],
  [/(fable|mythos)-5-1/, [10, 50, 0.25, 20]],
  [/fable|mythos/, [10, 50, 1, 20]],
  [/opus-5-6/, [4, 20, 0.2, 8]],
  [/opus-5-5/, [4, 20, 0.2, 8]],
  [/opus/, [5, 25, 0.5, 10]],
  [/sonnet-5-6/, [2, 10, 0.1, 4]],
  [/sonnet-5-5/, [2, 10, 0.1, 4]],
  [/sonnet-5/, [2, 10, 0.2, 4]],
  [/sonnet/, [3, 15, 0.3, 6]],
  [/haiku-5-5/, [0.1, 0.5, 0.01, 0.2]],
  [/haiku/, [1, 5, 0.1, 2]],
]

// Haiku 5.5 is priced by prompt length: a request whose prompt (input, cache reads and
// cache writes together) is over 100,000 tokens pays these prices instead.
const HAIKU_LONG_PROMPT = 100_000
const HAIKU_LONG: Price = [0.5, 2.5, 0.05, 1]

type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

const priceOf = (model: string, prompt: number): Price => {
  const id = model.toLowerCase()
  if (prompt > HAIKU_LONG_PROMPT && /haiku-5-5/.test(id)) return HAIKU_LONG
  return PRICES.find(([re]) => re.test(id))?.[1] ?? [4, 20, 0.2, 8]
}

// `isRequest` says the usage is one model request, which is what a prompt-length price
// is set by; a turn's sum is priced at the model's ordinary prices.
const costOf = (model: string, u: Usage, isRequest: boolean): number => {
  const prompt = isRequest
    ? (u.input_tokens || 0) +
      (u.cache_read_input_tokens || 0) +
      (u.cache_creation_input_tokens || 0)
    : 0
  const [i, o, r, w] = priceOf(model, prompt)
  return (
    ((u.input_tokens || 0) * i +
      (u.output_tokens || 0) * o +
      (u.cache_read_input_tokens || 0) * r +
      (u.cache_creation_input_tokens || 0) * w) /
    1e6
  )
}

// Haiku 4.5 and the Claude 3 models have a 200K window; the rest, Haiku 5.5 included, 1M.
const windowOf = (model: string): number => (/haiku-4|claude-3/i.test(model) ? 200_000 : 1_000_000)

// The key of TIER_MODEL whose model word and effort match; `other` when none does.
export function tierOf(model: string, effort?: string): string {
  const id = model.toLowerCase()
  const match = Object.entries(TIER_MODEL).find(
    ([, [word, level]]) => id.includes(word.toLowerCase()) && level === effort,
  )
  return match ? match[0] : 'other'
}

const modelName = (id: string): string => {
  const m = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(id)
  const [, family = '', major = '', minor] = m ?? []
  if (!family) return id.replace(/^claude-/, '').replace(/\[.*\]$/, '') || '—'
  return `${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? '.' + minor : ''}`
}

const norm = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

const fmtTokens = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${Math.round(n)}`

const fmtCost = (usd: number): string => `$${usd < 10 ? usd.toFixed(2) : usd.toFixed(1)}`

const fmtTime = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

const elapsed = (a: AgentRun, at: number): number =>
  (a.endedAt ?? Math.max(at, a.startedAt)) - a.startedAt

const totals = (list: AgentRun[], at: number) => {
  const cost = list.reduce((s, a) => s + a.costUsd, 0)
  const tokens = list.reduce((s, a) => s + a.tokens, 0)
  const start = Math.min(...list.map(a => a.startedAt))
  const end = Math.max(...list.map(a => a.endedAt ?? Math.max(at, a.startedAt)))
  return { cost, tokens, time: list.length ? end - start : 0 }
}

// --- desktop drawings: each row is one SVG, as the band above the prompt is.

// The pane's backdrop: a dotted grid as tall as the content laid over it; the
// row SVGs are transparent, so it shows through between their marks.
const GRID_STEP = 16
// A Text or Button row on the desktop is about 20px; the grid errs taller.
const LINE_H = 24
// The engine refuses an Svg taller than 4096px, so a long grid is stacked from
// tiles of at most this height; a multiple of GRID_STEP keeps the dots aligned.
const GRID_TILE = 4096
const gridTiles = (H: number) =>
  Array.from({ length: Math.ceil(H / GRID_TILE) }, (_, i) => Math.min(GRID_TILE, H - i * GRID_TILE))
const gridSvg = (
  W: number,
  H: number,
) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>.d{fill:#d9d8d4}@media (prefers-color-scheme: dark){.d{fill:#3a3a38}}</style>
<defs><pattern id="g" width="${GRID_STEP}" height="${GRID_STEP}" patternUnits="userSpaceOnUse"><circle class="d" cx="${GRID_STEP / 2}" cy="${GRID_STEP / 2}" r="1"/></pattern></defs>
<rect width="${W}" height="${H}" fill="url(#g)"/>
</svg>`

const PANE_CSS = `<style>
.t{fill:#1f1f1f}.s{fill:#6b6b68}.m{fill:#9a9a96}.k{fill:#ecebe8}.ln{stroke:#e4e4e1}.tile{fill:#f4f3f0}
@media (prefers-color-scheme: dark){.t{fill:#ececec}.s{fill:#a8a8a4}.m{fill:#7d7d79}.k{fill:#2c2c2b}.ln{stroke:#333331}.tile{fill:#262625}}
.live{animation:p 1.6s ease-in-out infinite}@keyframes p{50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.live{animation:none}}
</style>`

// The crab of this plugin: a rounded shell, two pincers and splayed legs on a 30×28 grid,
// one costume per tier. The body keeps the brand clay; the tier's color lives in the
// costume's accent.
const CLAY = '#D97757'
const SHADE = '#B45F43'
const INK = '#1F1E1D'

// `cls` puts a pixel in a named group: `bd` (the default) is the body and its
// costume, `la`/`lb` the leg pairs, anything else a prop with its own motion.
type Fill = (x: number, y: number, w: number, h: number, c: string, cls?: string) => void

const stamp = (
  f: Fill,
  x: number,
  y: number,
  rows: string[],
  map: Record<string, string>,
  cls?: string,
): void =>
  rows.forEach((row, dy) =>
    [...row].forEach((ch, dx) => map[ch] && f(x + dx, y + dy, 1, 1, map[ch] ?? '', cls)),
  )

const PINCER_BACK = ['c..c', 'c.cc', 'cccc', '.cc.']
const PINCER_FRONT = ['c..c', 'cc.c', 'cccc', '.cc.']
// Each leg: its x, the knee's step outward, its pair.
const LEGS: [number, number, string][] = [
  [9, -1, 'la'],
  [12, -1, 'lb'],
  [16, 1, 'la'],
  [19, 1, 'lb'],
]

// `armCls` lets a raised claw travel with the prop it holds. The props of the costumes
// anchor on the front pincer at x 24 to 27 and the back pincer at x 2 to 5.
const crabBody = (f: Fill, armFront = 0, armCls?: string): void => {
  f(9, 10, 12, 1, CLAY)
  f(8, 11, 14, 1, CLAY)
  f(7, 12, 16, 8, CLAY)
  f(8, 20, 14, 1, SHADE)
  f(9, 21, 12, 1, SHADE)
  f(10, 12, 2, 2, INK)
  f(18, 12, 2, 2, INK)
  stamp(f, 2, 12, PINCER_BACK, { c: CLAY })
  f(4, 16, 3, 2, CLAY)
  stamp(f, 24, 12 + armFront, PINCER_FRONT, { c: CLAY }, armCls)
  f(23, 16 + armFront, 3, 2, CLAY, armCls)
  LEGS.forEach(([x, knee, pair]) => {
    f(x, 22, 2, 2, CLAY, pair)
    f(x + knee, 24, 2, 2, CLAY, pair)
  })
}

// Pure CSS, run by the compositor: no redraws. Periods divide one second, so the
// once-a-second redraw of a running row restarts them in phase. Every crab walks;
// each costume adds its prop's own motion on top.
const CRAB_CSS = `<style>
.run .la{animation:st .5s steps(1) infinite}.run .lb{animation:st .5s steps(1) infinite -.25s}
.run .bd{animation:bob .5s steps(1) infinite -.125s}
.run g{transform-box:fill-box}
@keyframes st{50%{transform:translateY(-1px)}}@keyframes bob{50%{transform:translateY(1px)}}
.c-fable.run{animation:float 1s ease-in-out infinite}
.c-fable.run .la,.c-fable.run .lb,.c-fable.run .bd{animation:none}
.c-fable.run .ant{animation:blink 1s steps(1) infinite}
.c-fable.run .star{animation:blink .5s steps(1) infinite -.25s}
@keyframes float{50%{transform:translateY(-2px)}}@keyframes blink{50%{opacity:.15}}
.c-heavy.run .it{animation:scan 1s steps(1) infinite}
.c-heavy.run .gl{animation:blink 1s steps(1) infinite -.5s}
@keyframes scan{25%{transform:translate(-1px,1px)}50%{transform:translate(-2px,2px)}75%{transform:translate(-1px,1px)}}
.c-careful.run .it{transform-origin:100% 100%;animation:twist .5s ease-in-out infinite}
@keyframes twist{50%{transform:rotate(-35deg)}}
.c-medium.run .pan{transform-origin:0 50%;animation:tilt 1s ease-in-out infinite}
.c-medium.run .egg{animation:flip 1s ease-in-out infinite}
@keyframes tilt{20%,40%{transform:rotate(-12deg)}}@keyframes flip{30%{transform:translateY(-5px) scaleY(-1)}60%{transform:translateY(0)}}
.c-light.run .la{animation-duration:.25s}.c-light.run .lb{animation-duration:.25s;animation-delay:-.125s}
.c-light.run .flag{transform-origin:0 50%;animation:wave .25s steps(1) infinite}
@keyframes wave{50%{transform:skewY(-12deg) scaleX(.85)}}
.c-explore.run .it{transform-origin:50% 100%;animation:fence .5s ease-in-out infinite}
@keyframes fence{50%{transform:rotate(25deg)}}
@media (prefers-reduced-motion: reduce){.run,.run g{animation:none!important}}
</style>`

const COSTUMES: Record<string, (f: Fill, t: string) => void> = {
  // Fable: astronaut in a glass dome; floats instead of walking, the antenna and the star blink.
  fable: (f, t) => {
    crabBody(f)
    f(6, 7, 18, 1, '#E6E8EE')
    f(5, 8, 1, 14, '#E6E8EE')
    f(24, 8, 1, 14, '#E6E8EE')
    f(6, 22, 18, 1, '#C9CCD2')
    f(6, 8, 18, 14, 'rgba(169,214,245,.32)')
    f(8, 9, 2, 1, '#fff')
    f(8, 10, 1, 2, '#fff')
    f(14, 4, 2, 3, '#C9CCD2')
    f(14, 2, 2, 2, t, 'ant')
    f(13, 18, 4, 2, t)
    f(27, 3, 1, 3, '#F5C542', 'star')
    f(26, 4, 3, 1, '#F5C542', 'star')
  },
  // Heavy: detective with a deerstalker; the magnifier sweeps and glints.
  heavy: (f, t) => {
    crabBody(f, -4, 'it')
    stamp(
      f,
      6,
      3,
      [
        '......bbbbbb......',
        '....bbcbbcbbbb....',
        '...bbbbbbbbbbbb...',
        '..bcbbcbbcbbcbbb..',
        '.bbbbbbbbbbbbbbbb.',
        'dddddddddddddddddd',
      ],
      { b: '#7A4A26', c: '#A0703F', d: '#5A3519' },
    )
    f(6, 9, 18, 1, t)
    stamp(f, 23, 1, ['.kkk.', 'k...k', 'k...k', 'k...k', '.kkk.'], { k: '#3A3A3C' }, 'it')
    f(24, 2, 3, 3, 'rgba(169,214,245,.7)', 'it')
    f(25, 6, 1, 4, '#7A4A26', 'it')
    f(24, 2, 1, 1, '#fff', 'gl')
  },
  // Careful: engineer in a hard hat; the wrench turns a bolt.
  careful: (f, t) => {
    crabBody(f)
    stamp(
      f,
      6,
      4,
      [
        '.....yyyyyyyy.....',
        '...yyyyyhhyyyyy...',
        '..yyyyyyhhyyyyyy..',
        '..yyyyyyhhyyyyyy..',
        '.yyyyyyyhhyyyyyyy.',
        'dddddddddddddddddd',
      ],
      { y: '#F5C542', h: '#FBE08A', d: '#C99A1E' },
    )
    f(13, 5, 4, 2, t)
    stamp(f, 2, 10, ['.s.s', 'sss.', '.s..', '.s..'], { s: '#8E929A' }, 'it')
  },
  // Medium: chef in a pleated toque of three puffs; tosses the omelette.
  medium: (f, t) => {
    crabBody(f, -4, 'pan')
    stamp(
      f,
      7,
      1,
      [
        '..www.wwww.www..',
        '.wwwwwwwwwwwwww.',
        '.wwwwwwwwwwwwww.',
        '..wwwwwwwwwwww..',
        '..wgwwgwwgwwgw..',
        '..wgwwgwwgwwgw..',
        '..wgwwgwwgwwgw..',
        '.bbbbbbbbbbbbbb.',
        '.bbbbbbbbbbbbbb.',
      ],
      { w: '#F4F3EE', g: '#D2D1C8', b: t },
    )
    f(22, 8, 7, 2, '#4A4A48', 'pan')
    f(26, 10, 1, 1, '#4A4A48', 'pan')
    f(24, 7, 3, 1, '#F5B731', 'egg')
  },
  // Light: racer in a helmet; runs at double pace, the checkered flag flutters.
  light: (f, t) => {
    crabBody(f, -4)
    stamp(
      f,
      6,
      5,
      [
        '....rrrrrrrrrr....',
        '..rrrrrrwwrrrrrr..',
        '.rrrrrrrwwrrrrrrr.',
        '.rrrrrrrwwrrrrrrr.',
        '.rrrrrrrwwrrrrrrr.',
        '.kkkkkkkkkkkkkkkkr',
      ],
      { r: t, w: '#F8F6F1', k: INK },
    )
    f(25, 1, 1, 9, '#8E929A')
    stamp(f, 26, 1, ['wkwk', 'kwkw', 'wkwk'], { w: '#F8F6F1', k: INK }, 'flag')
  },
  // Explore: pirate scouting the code; the cutlass fences.
  explore: f => {
    crabBody(f)
    stamp(
      f,
      5,
      3,
      [
        '.kk..............kk.',
        '.kkk....kkkk....kkk.',
        '..kkkkkkkwwkkkkkkk..',
        '..kkkkkkkkkkkkkkkk..',
        '.gggggggggggggggggg.',
      ],
      { k: '#55514C', w: '#F8F6F1', g: '#F5C542' },
    )
    f(8, 11, 10, 1, INK)
    f(18, 11, 4, 3, INK)
    f(27, 6, 1, 9, '#C9CCD2', 'it')
    f(26, 15, 3, 1, '#7A4A26', 'it')
  },
  other: f => crabBody(f),
}

const costumeOf = (a: AgentRun): string =>
  a.type === 'Explore' ? 'explore' : tierOf(a.model, a.effort)

const CRAB_SCALE = 1.1

// Body and props nest inside `bd` so a prop rides the bob and adds its own motion;
// legs stay outside it and step on their own.
const crab = (
  x: number,
  y: number,
  costume: string,
  dim = false,
  isWalking = false,
  scale = CRAB_SCALE,
): string => {
  const groups = new Map<string, string[]>([['bd', []]])
  const f: Fill = (cx, cy, w, h, c, cls = 'bd') => {
    if (!groups.has(cls)) groups.set(cls, [])
    groups.get(cls)?.push(`<rect x="${cx}" y="${cy}" width="${w}" height="${h}" fill="${c}"/>`)
  }
  const draw = COSTUMES[costume] ?? ((g: Fill) => crabBody(g))
  draw(f, colorOf(costume))
  const group = (cls: string) => `<g class="${cls}">${(groups.get(cls) ?? []).join('')}</g>`
  const props = [...groups.keys()].filter(k => k !== 'bd' && k !== 'la' && k !== 'lb')
  const body = `<g class="bd">${(groups.get('bd') ?? []).join('')}${props.map(group).join('')}</g>`
  const place = `translate(${x},${y}) scale(${scale})`
  return `<g transform="${place}" opacity="${dim ? 0.45 : 1}" shape-rendering="crispEdges"><g class="c-${costume}${isWalking ? ' run' : ''}">${body}${group('la')}${group('lb')}</g></g>`
}

const statusMark = (x: number, y: number, status: string, color: string): string => {
  if (status === 'running')
    return `<circle class="live" cx="${x}" cy="${y}" r="3.5" fill="${color}"/>`
  if (status === 'done')
    return `<path d="M${x - 5} ${y}l3.5 3.5 6.5-7" fill="none" stroke="#3B9C5F" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`
  return `<path d="M${x - 4} ${y - 4}l8 8M${x + 4} ${y - 4}l-8 8" stroke="#D0453F" stroke-width="1.8" stroke-linecap="round"/>`
}

// Text that starts at x: left-aligned.
const startText = (x: number, y: number): string => `x="${x}" y="${y}"`

// Text that ends at x: right-aligned.
const endText = (x: number, y: number): string => `x="${x}" y="${y}" text-anchor="end"`

const crabWidth = (scale: number): number => Math.round(CRAB_BOX * scale * 100) / 100

const svg = (W: number, H: number, body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${PANE_CSS}${CRAB_CSS}${body}</svg>`

// The pane's own title already says "Agents": the header names the flow, if any.
const headerSvg = (W: number, title: string, t: ReturnType<typeof totals>): string => {
  const s = S
  const gap = 6
  const tw = (W - gap * 2) / 3
  const top = title ? 28 : 0
  const tile = (i: number, k: string, v: string) =>
    `<rect class="tile" x="${i * (tw + gap)}" y="${top}" width="${tw}" height="40" rx="8"/>
<text class="s" ${startText(i * (tw + gap) + 9, top + 16)} font-family="${FONT}" font-size="11">${k}</text>
<text class="t" ${startText(i * (tw + gap) + 9, top + 33)} font-family="${FONT}" font-size="15" font-weight="600" font-variant-numeric="tabular-nums">${v}</text>`
  return svg(
    W,
    headerHeight(title),
    `${title ? `<text class="t" ${startText(0, 15)} font-family="${FONT}" font-size="14" font-weight="600">${xml(fitText(title, 14, W))}</text>` : ''}
${tile(0, s.cost, '≈' + fmtCost(t.cost))}${tile(1, s.tokens, fmtTokens(t.tokens))}${tile(2, s.time, fmtTime(t.time))}`,
  )
}

const headerHeight = (title: string): number => (title ? 72 : 44)

// The fill of the bar of a run: full for a finished run, else null, and the bar shows the context.
const progressOf = (a: AgentRun): number | null => {
  if (a.status === 'done') return 1
  return null
}

const ctxOf = (a: AgentRun): number =>
  a.contextMax ? Math.min(100, Math.round((a.contextTokens / a.contextMax) * 100)) : 0

const agentSvg = (W: number, a: AgentRun, at: number): string => {
  const s = S
  const tier = tierOf(a.model, a.effort)
  const color = colorOf(tier)
  const ctx = ctxOf(a)
  const textW = W - 42 - 22
  const meta = [runModel(a)]
  if (a.round > 1) meta.push(`${s.round} ${a.round}`)
  if (a.status === 'failed') meta.push(s.failed)
  const barW = textW
  const progress = progressOf(a)
  const stats = `${s.ctx} ${ctx}% · ${fmtTokens(a.contextTokens)}  ≈${fmtCost(a.costUsd)}  ${fmtTime(elapsed(a, at))}`
  // Without reported steps the bar falls back to the context, drawn grey.
  const fillW = Math.round(barW * (progress ?? ctx / 100))
  return svg(
    W,
    66,
    `${crab(0, 14, costumeOf(a), false, a.status === 'running')}
<text class="t" ${startText(42, 18)} font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(a.description || a.type, 13, textW))}</text>
<text ${startText(42, 34)} font-family="${FONT}" font-size="11"><tspan fill="${color}">${xml(tier === 'other' ? a.type : tier)}</tspan><tspan class="s">  ${xml(meta.join('  ·  '))}</tspan></text>
<text class="s" ${endText(42 + barW, 49)} font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums">${stats}</text>
<rect class="k" x="42" y="55" width="${barW}" height="4" rx="2"/><rect${progress === null ? ' class="m"' : ''} x="42" y="55" width="${fillW}" height="4" rx="2"${progress === null ? '' : ` fill="${color}"`}/>
${statusMark(W - 8, 16, a.status, color)}
<line class="ln" x1="0" y1="65.5" x2="${W}" y2="65.5"/>`,
  )
}

const compactSvg = (W: number, list: AgentRun[], t: ReturnType<typeof totals>): string => {
  const icons = [
    ...list
      .filter(a => a.status === 'running')
      .map(a => ({
        k: costumeOf(a),
        c: colorOf(tierOf(a.model, a.effort)),
        s: 'running',
        dim: false,
      })),
    ...list
      .filter(a => a.status !== 'running')
      .map(a => ({
        k: costumeOf(a),
        c: colorOf(tierOf(a.model, a.effort)),
        s: a.status,
        dim: false,
      })),
  ]
  const fit = Math.max(1, Math.floor((W - 150) / 36))
  const shown = icons.slice(0, fit)
  const more = icons.length - shown.length
  const body = shown
    .map(
      (ic, i) =>
        crab(i * 36, 0, ic.k, ic.dim, ic.s === 'running') +
        (ic.s === 'running'
          ? `<circle class="live" cx="${i * 36 + 32}" cy="4" r="3" fill="${ic.c}"/>`
          : ''),
    )
    .join('')
  const x = shown.length * 36 + (more ? 4 : 0)
  return svg(
    W,
    32,
    `${body}${more ? `<text class="s" ${startText(x, 21)} font-family="${FONT}" font-size="12">+${more}</text>` : ''}
<text class="s" ${endText(W, 21)} font-family="${FONT}" font-size="12" font-variant-numeric="tabular-nums">≈${fmtCost(t.cost)} · ${fmtTokens(t.tokens)} · ${fmtTime(t.time)}</text>`,
  )
}

// --- terminal drawing: the same rows in text.

const ctxBar = (pct: number, width: number): string => {
  const filled = Math.round((width * pct) / 100)
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

const STATUS_GLYPH: Record<string, string> = { running: '●', done: '✓', failed: '✗' }

// Opens the agents pane, or closes it when it is up; true when it ends up open.
async function togglePane($: EngineInterface): Promise<boolean> {
  const isOpen = (await $.ui.panes()).some(p => p.id === AGENTS_PANE)
  if (isOpen) {
    await $.ui.close({ id: AGENTS_PANE })
    return false
  }
  const at = await $.clock.now()
  await update($, now, () => at)
  await $.ui.open({ id: AGENTS_PANE, title: S.pane })
  return true
}

async function autoOpen($: EngineInterface, key: string): Promise<void> {
  const p = await read($, panel)
  if (p.autoOpenedFor === key) return
  await update($, panel, prev => ({ ...prev, autoOpenedFor: key }))
  void $.ui.open({ id: AGENTS_PANE, title: S.pane }).catch(err => toastError($, err))
}

// Shows the reason of a failed call of the module that no caller awaits.
function toastError($: EngineInterface, err: unknown): void {
  void $.ui.toast(`Agents failed: ${err instanceof Error ? err.message : String(err)}`)
}

// ---------------------------------------------------------------------------
// endFlow
// Ends a finished flow at the next submitted prompt: it empties the copy of the task list
// and clears the flow. An open flow stays. The copy decides, because the close button
// clears the flow atom of a finished flow too.
//
// Args:
//   $: the engine interface.
// ---------------------------------------------------------------------------
export async function endFlow($: EngineInterface): Promise<void> {
  if (steps.length === 0 || steps.some(step => step.status !== 'completed')) return
  steps = []
  await update($, flow, () => null)
}

// ---------------------------------------------------------------------------
// flowRow
// The row of the agents band: the desktop drawing, or the terminal text, with the button of
// the runs and the close button.
//
// Args:
//   $: the engine interface.
//   e: the event of the band.
// Returns:
//   The row, or null while no flow shows.
// ---------------------------------------------------------------------------
export async function flowRow($: EngineInterface, e: ResolveInput) {
  const f = await read($, flow)
  if (f === null) return null

  const ui = $.ui.resolve(e)
  const { Box, Text, Button } = ui
  const list = await read($, agents)
  const isWorking = list.some(a => a.status === 'running')
  const crewButton = (
    <Button
      key="savvy-agents"
      label={`×${list.length}`}
      plain
      onPress={() => void togglePane($).catch(err => toastError($, err))}
    />
  )
  const percent = `${Math.round(ratio(f) * 100)}%`
  const dismiss = (
    <Button
      key="savvy-dismiss"
      label="✕"
      plain
      role="dismiss"
      onPress={() => update($, flow, () => null)}
    />
  )

  // The terminal's element table is completed with an `Svg` that draws nothing: test the surface too.
  if (e.surface !== 'terminal' && 'Svg' in ui) {
    const { Svg } = ui
    // About 8 CSS px per reported column; the rest is the count, the dismiss
    // and their gaps. No floor above the slot: a row wider than it would wrap.
    const width = Math.max(180, Math.min(1600, (e.props.bodyColumns || 100) * 8 - 96))
    return (
      <Box flexDirection="row" alignItems="center" gap={1}>
        <Svg
          source={rowSvg(f, width, isWorking)}
          alt={`${f.title}: ${label(f)}, ${percent}`}
          width={width}
          height={H}
        />
        {crewButton}
        {dismiss}
      </Box>
    )
  }

  const cols = e.props.bodyColumns
  const titleW = Math.max(8, Math.min(30, f.title.length + 2, Math.floor(cols / 3)))
  const width = Math.max(6, Math.min(40, cols - titleW - 32))
  return (
    <Box flexDirection="row" gap={2}>
      <Box width={titleW} flexShrink={0}>
        <Text color={f.isFinished ? DONE : ACCENT}>● </Text>
        <Text wrap="truncate-end">{f.title}</Text>
      </Box>
      <Text color={f.isFinished ? DONE : ACCENT}>{barText(f, width)}</Text>
      <Text bold>{label(f)}</Text>
      <Text dimColor>{percent}</Text>
      <Text color={CLAY}>▣</Text>
      {crewButton}
      {dismiss}
    </Box>
  )
}

// Ticks the running agents' clocks; quiet when nothing runs. The first failed tick toasts
// its reason, and the ticks after it stay quiet.
let tickFailed = false
export async function startAgents($: EngineInterface): Promise<void> {
  $.clock.every(1000, () => {
    void (async () => {
      const list = await read($, agents)
      if (!list.some(a => a.status === 'running')) return
      const at = await $.clock.now()
      await update($, now, () => at)
    })().catch(err => {
      if (tickFailed) return
      tickFailed = true
      toastError($, err)
    })
  })
}

export const register: Register = on => {
  // The matchers are string literals, as the validator reads them.
  // The command: the skill supplies the name, so this hook answers it and registers none.
  // It opens the pane and never closes it.
  on('command.run', { command: 'workspace-desktop:agents' }, async $ => {
    const at = await $.clock.now()
    await update($, now, () => at)
    const opened = await $.ui.open({ id: AGENTS_PANE, title: S.pane })
    if (!opened.isPlaced) return { text: `Agents: ${opened.reason}` }
    return { text: 'Agents opened.' }
  }).catch((_$, _e, next) => ({
    text: `Agents failed: ${next.error.message ?? next.error.kind}`,
  }))

  on('tool.call', { tool: 'mcp__ccd_turn__update_plan' }, async ($, e, next) => {
    // The flow is the main session's: a subagent changes nothing.
    if (e.agentId) return next(e)
    const input = e as unknown as PlanInput
    steps = applyPlan(steps, input)
    const isNew = Array.isArray(input.items)
    // A new flow starts with a clean list; agents still running stay.
    if (isNew) await update($, agents, list => list.filter(a => a.status === 'running'))
    if (steps.length === 0) await update($, flow, () => null)
    else await update($, flow, prev => merge(isNew ? null : prev, flowInput(steps)))
    return next(e)
  })

  on('tool.call', { tool: 'mcp__ccd_turn__wrap_up' }, async ($, e, next) => {
    if (e.agentId) return next(e)
    steps = steps.map((step): Step => ({ ...step, status: 'completed' }))
    await update($, flow, prev =>
      prev && !prev.isFinished ? merge(prev, { finished: true }) : prev,
    )
    return next(e)
  })

  // Each Agent call counts into an open flow while it runs; it starts no flow.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    // Only a call that counted into an open flow takes its count back.
    let counted = false
    await update($, flow, prev => {
      if (!prev || prev.isFinished) return prev
      counted = true
      return { ...prev, running: prev.running + 1 }
    })
    try {
      return await next(e)
    } finally {
      if (counted) {
        await update($, flow, prev =>
          prev ? { ...prev, running: Math.max(0, prev.running - 1) } : prev,
        )
      }
    }
  })

  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    if (started.deny !== undefined) return started

    const at = await $.clock.now()
    await update($, agents, list => {
      const round =
        1 + list.filter(a => norm(a.description) === norm(e.description) && e.description).length
      const run: AgentRun = {
        id: started.agentId ?? e.tool_use_id,
        agentId: started.agentId,
        type: e.subagentType,
        description: e.description,
        model: started.model,
        status: 'running',
        startedAt: at,
        contextTokens: 0,
        contextMax: windowOf(started.model),
        tokens: 0,
        costUsd: 0,
        steps: 0,
        round,
      }
      return [...list.filter(a => a.id !== run.id), run].slice(-200)
    })
    await update($, now, () => at)
    await autoOpen($, 'session')
    return started
  })

  // Each model request of a subagent: live context, tokens and cost.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const agentId = e.agentId
    const usage = result.usage
    if (!agentId || !usage) return result

    const model = usage.model || e.model
    await update($, agents, list =>
      list.map((a): AgentRun =>
        a.agentId !== agentId
          ? a
          : {
              ...a,
              model,
              effort: typeof e.effort === 'string' ? e.effort : a.effort,
              status: 'running',
              endedAt: undefined,
              contextTokens:
                (usage.input_tokens || 0) +
                (usage.cache_read_input_tokens || 0) +
                (usage.cache_creation_input_tokens || 0) +
                (usage.output_tokens || 0),
              contextMax: windowOf(model),
              tokens:
                a.tokens +
                (usage.input_tokens || 0) +
                (usage.output_tokens || 0) +
                (usage.cache_read_input_tokens || 0) +
                (usage.cache_creation_input_tokens || 0),
              costUsd: a.costUsd + costOf(model, usage, true),
              steps: a.steps + 1,
            },
      ),
    )
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const agentId = e.agentId
    if (agentId) {
      const at = await $.clock.now()
      await update($, agents, list =>
        list.map((a): AgentRun => {
          if (a.agentId !== agentId) return a
          // A run whose steps went unseen still gets the turn's own sum.
          const fallback = a.steps === 0 && e.usage
          return {
            ...a,
            status: e.reason === 'answer' ? 'done' : 'failed',
            endedAt: at,
            ...(fallback && e.usage
              ? {
                  model: e.usage.model || a.model,
                  tokens:
                    e.usage.input_tokens +
                    e.usage.output_tokens +
                    e.usage.cache_read_input_tokens +
                    e.usage.cache_creation_input_tokens,
                  costUsd: costOf(e.usage.model || a.model, e.usage, false),
                }
              : {}),
          }
        }),
      )
      await update($, now, () => at)
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: AGENTS_PANE }, async ($, e) => {
    const s = S
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const list = await read($, agents)
    const f = await read($, flow)
    const p: Panel = await read($, panel)
    const at = Math.max(await read($, now), ...list.map(a => a.startedAt), 0)

    const running = list.filter(a => a.status === 'running').reverse()
    const finished = list.filter(a => a.status !== 'running').reverse()
    const t = totals(list, at)
    // The pane's title says "Agents"; inside, only the flow's own name.
    const title = f && !f.isFinished ? f.title : ''

    const toggleCompact = (
      <Button
        key="compact"
        label={p.isCompact ? s.expand : s.collapse}
        plain
        onPress={() => update($, panel, prev => ({ ...prev, isCompact: !prev.isCompact }))}
      />
    )
    const toggleDone = (
      <Button
        key="done"
        label={`${p.isDoneCollapsed ? '▸' : '▾'} ${s.finished} · ${finished.length}`}
        plain
        onPress={() =>
          update($, panel, prev => ({ ...prev, isDoneCollapsed: !prev.isDoneCollapsed }))
        }
      />
    )
    const isEmpty = list.length === 0
    const summary = `≈${fmtCost(t.cost)}, ${fmtTokens(t.tokens)} ${s.tokensWord}, ${fmtTime(t.time)}`

    if (e.surface === 'desktop' && 'Svg' in ui) {
      const { Svg } = ui
      const W = Math.max(240, Math.min(900, (e.props.bodyColumns || 40) * 8 - 8))
      const section = (key: string, text: string) => (
        <Text key={key} dimColor>
          {text}
        </Text>
      )

      if (p.isCompact) {
        return (
          <Box flexDirection="column" gap={1}>
            <Svg
              source={compactSvg(W, list, t)}
              alt={`${list.length} ${s.agentsCount}, ${summary}`}
              width={W}
              height={32}
            />
            {toggleCompact}
          </Box>
        )
      }
      const shownDone = p.isDoneCollapsed ? 0 : finished.length
      const lines =
        1 + (isEmpty ? 1 : 0) + (running.length > 0 ? 1 : 0) + (finished.length > 0 ? 1 : 0)
      const gridH = headerHeight(title) + lines * LINE_H + (running.length + shownDone) * 66
      return (
        <Box flexDirection="column">
          {/* The grid sizes the pane; the content is placed over it, as an
              absolute Box paints over the siblings before it. */}
          {gridTiles(gridH).map((tileH, i) => (
            <Svg
              key={`grid-${i}`}
              source={gridSvg(W, tileH)}
              alt="dotted grid"
              width={W}
              height={tileH}
            />
          ))}
          <Box flexDirection="column" position="absolute" top={0} left={0} right={0}>
            <Svg
              source={headerSvg(W, title, t)}
              alt={title ? `${title}: ${summary}` : summary}
              width={W}
              height={headerHeight(title)}
            />
            {toggleCompact}
            {isEmpty && <Text dimColor>{s.empty}</Text>}
            {running.length > 0 && section('h-run', `${s.running} · ${running.length}`)}
            {running.map(a => (
              <Svg
                key={a.id}
                source={agentSvg(W, a, at)}
                alt={`${a.description}: ${modelName(a.model)}, ${s.isRunning}`}
                width={W}
                height={66}
              />
            ))}
            {finished.length > 0 && toggleDone}
            {!p.isDoneCollapsed &&
              finished.map(a => (
                <Svg
                  key={a.id}
                  source={agentSvg(W, a, at)}
                  alt={`${a.description}: ${modelName(a.model)}, ${s.isFinished}`}
                  width={W}
                  height={66}
                />
              ))}
          </Box>
        </Box>
      )
    }

    // Terminal: the same content in text rows.
    const cols = Math.max(24, e.props.bodyColumns || 40)
    const barW = Math.max(6, Math.min(20, cols - 34))
    const row = (a: AgentRun) => {
      const tier = tierOf(a.model, a.effort)
      const color = colorOf(tier)
      const ctx = ctxOf(a)
      const progress = progressOf(a)
      const model = runModel(a)
      return (
        <Box key={a.id} flexDirection="column" marginBottom={1}>
          <Box flexDirection="row" gap={1}>
            <Text color={color}>▣</Text>
            <Text bold wrap="truncate-end">
              {a.description || a.type}
            </Text>
            <Text color={a.status === 'failed' ? 'red' : a.status === 'done' ? 'green' : color}>
              {STATUS_GLYPH[a.status]}
            </Text>
          </Box>
          <Text dimColor wrap="truncate-end">
            {'  '}
            {tier === 'other' ? a.type : tier} · {model}
            {a.round > 1 ? ` · ${s.round} ${a.round}` : ''}
          </Text>
          <Text wrap="truncate-end">
            {'  '}
            {progress === null ? (
              <Text dimColor>{ctxBar(ctx, barW)}</Text>
            ) : (
              <Text color={color}>{ctxBar(progress * 100, barW)}</Text>
            )}
            <Text dimColor>
              {' '}
              {s.ctx} {ctx}% · {fmtTokens(a.contextTokens)} ≈{fmtCost(a.costUsd)}{' '}
              {fmtTime(elapsed(a, at))}
            </Text>
          </Text>
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold wrap="truncate-end">
            {title}
          </Text>
          {toggleCompact}
        </Box>
        <Text dimColor>
          ≈{fmtCost(t.cost)} · {fmtTokens(t.tokens)} {s.tokensWord} · {fmtTime(t.time)}
        </Text>
        {p.isCompact ? (
          <Text wrap="truncate-end">
            {[...running, ...finished].map(a => (
              <Text key={a.id} color={colorOf(tierOf(a.model, a.effort))}>
                {STATUS_GLYPH[a.status]}{' '}
              </Text>
            ))}
          </Text>
        ) : (
          <Box flexDirection="column" marginTop={1}>
            {isEmpty && <Text dimColor>{s.empty}</Text>}
            {running.length > 0 && (
              <Text dimColor>
                {s.running} · {running.length}
              </Text>
            )}
            {running.map(row)}
            {finished.length > 0 && toggleDone}
            {!p.isDoneCollapsed && finished.map(row)}
          </Box>
        )}
      </Box>
    )
  })
}
