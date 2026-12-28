import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { applyPlan, flowInput, tierOf } from './agents'
import type { Step } from './agents'

const MODEL = 'claude-opus-4-8'
const NOW = Date.UTC(2026, 10, 4, 9, 30, 15)
const PANE = {
  title: '',
  isFocused: false,
  bodyColumns: 60,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 30 },
  view: {},
} as const

type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

// List prices in USD per million tokens, cache writes at the 1-hour rate: a turn of
// 1M input, 1M output, 2M cache read and 1M cache write costs input + output + 2 × read + write.
const USAGE: Usage = {
  input_tokens: 1e6,
  output_tokens: 1e6,
  cache_read_input_tokens: 2e6,
  cache_creation_input_tokens: 1e6,
}

// What each model request of a run reports; a case of the long prompt sets it, and each world resets it.
let request: Usage = USAGE

const PROMPT = { text: 'go', wait: false, origin: { kind: 'composer' } } as const
const BAND = {
  hasSurvey: false,
  isWorking: false,
  maxRows: 8,
  bodyColumns: 80,
  scroll: { offset: 0, bodyRows: 8 },
  view: {},
} as const

type WorldOptions = {
  // The reason of an open that no surface draws.
  unplaced?: string
}

// The world beneath the plugin: the session, the processes, the open of a pane, the tool
// list, the toast and the three events of a subagent.
function world(on: On, options: WorldOptions = {}) {
  const clock = mock.clock(on, { now: NOW })
  const opened: string[] = []
  const prompts: string[] = []
  const names: string[] = []
  const toasts: string[] = []
  const calls: Record<string, unknown>[] = []
  const closed: string[] = []
  request = USAGE
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/r' }))
  on('ui.toast', (_$, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('fs.list', () => ({
    value: [{ name: 'workspace', kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false }],
  }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '[]', stderr: '' } }))
  on('tool.register', (_$, e) => {
    names.push(e.name)
    return { value: { tool: `mcp__workspace-desktop__${e.name}` } }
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
  for (const tool of ['mcp__ccd_turn__update_plan', 'mcp__ccd_turn__wrap_up', 'Agent']) {
    on('tool.call', { tool }, (_$, e) => {
      calls.push(e as unknown as Record<string, unknown>)
      return { result: 'ok' }
    })
  }
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  on('fs.read', (_$, e) => ({ value: `<g data-file="${e.path.split('/').pop()}"/>` }))
  on('ui.render', { component: 'AbovePrompt' }, () => ({
    type: 'Text',
    props: {},
    children: ['beneath'],
  }))
  on('ui.close', (_$, e) => {
    closed.push(e.id)
    return { value: undefined }
  })
  on('ui.panes', () => ({ value: [] }))
  on('agent.spawn', (_$, e) => {
    prompts.push(e.prompt)
    return { model: MODEL, agentId: e.tool_use_id.replace(/^t-/, '') }
  })
  on('turn.complete', () => ({ text: '' }) as never)
  on('turn.step', async function* (_$, e) {
    return {
      turnId: 'turn',
      index: 0,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn',
      usage: { model: e.model, ...request },
    } as never
  })
  return { clock, opened, prompts, names, toasts, calls, closed }
}

// One subagent, as the engine reports its start.
const spawn = ($: Engine, id: string, type: string, description: string) =>
  $.agent.spawn({
    tool_use_id: `t-${id}`,
    prompt: 'p',
    description,
    subagentType: type,
    provider: 'engine',
    parentModel: MODEL,
    background: false,
    fork: false,
  } as never)

// One model request of a subagent, as `turn.step` reports it.
const step = async ($: Engine, id: string, model: string, effort?: string) => {
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({
    turnId: 'turn',
    index: 0,
    model,
    effort,
    messageCount: 1,
    agentId: id,
  })
  for await (const _ of stream) void _
}

// The end of a subagent.
const complete = ($: Engine, id: string, reason: string, model = MODEL) =>
  ($.turn.complete as (e: unknown) => Promise<unknown>)({
    agentId: id,
    reason,
    answer: 'ok',
    usage: { model, ...USAGE },
  })

// The pane on the given surface.
const pane = ($: Engine, surface: 'terminal' | 'desktop') =>
  $.ui.mount({
    plugin: 'workspace-desktop',
    surface,
    component: 'Pane',
    requestId: 'agents',
    props: PANE,
  })

// The two subagents of most groups.
async function pair($: Engine) {
  await spawn($, 'a1', 'general-purpose', 'Read the spec')
  await spawn($, 'a2', 'workspace:code-reviewer', 'Review the diff')
}

test('the plugin registers no tool of the source', async ($, on) => {
  const { clock, names } = world(on)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect(names).toEqual(['brainstorm_progress'])
})

test('a pane with no subagent reads that there is none', async ($, on) => {
  world(on)
  const ui = await pane($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'No subagents yet.' })).toBeDefined()
})

test('every type of subagent is listed', async ($, on) => {
  world(on)
  await pair($)
  const ui = await pane($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'Running · 2' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Read the spec' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Review the diff' })).toBeDefined()
})

test('the first subagent opens the pane one time', async ($, on) => {
  const { opened } = world(on)
  await pair($)
  expect(opened).toEqual(['agents'])
})

test('a pane that no surface draws is opened one time, with no toast', async ($, on) => {
  const { opened, toasts } = world(on, { unplaced: 'the column rule' })
  await pair($)
  expect(opened).toEqual(['agents'])
  expect(toasts).toEqual([])
  const ui = await pane($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'Running · 2' })).toBeDefined()
})

test('the prompt of a subagent of any type passes unchanged', async ($, on) => {
  const { prompts } = world(on)
  await spawn($, 'a1', 'savvy-careful', 'Read the spec')
  expect(prompts).toEqual(['p'])
})

test('tierOf reads the table of the tiers backwards', () => {
  expect(['xhigh', 'high', 'medium', 'low'].map(effort => tierOf(MODEL, effort))).toEqual([
    'heavy',
    'careful',
    'medium',
    'light',
  ])
  expect(tierOf('claude-fable-5-2', 'high')).toBe('fable')
  expect(tierOf('claude-sonnet-5', 'high')).toBe('other')
  expect(tierOf(MODEL, 'max')).toBe('other')
  expect(tierOf(MODEL)).toBe('other')
})

test('the tier of a run comes from the model and the effort of its last step', async ($, on) => {
  world(on)
  await spawn($, 'a1', 'general-purpose', 'Read the spec')
  const before = await pane($, 'terminal')
  expect(await before.find({ type: 'Text', text: /general-purpose · Opus 4\.8/ })).toBeDefined()
  await before.unmount()
  await step($, 'a1', MODEL, 'high')
  const after = await pane($, 'terminal')
  expect(await after.find({ type: 'Text', text: /careful · Opus 4\.8 · high/ })).toBeDefined()
  const desktop = await pane($, 'desktop')
  const row = (await desktop.findAll({ type: 'Svg' })).find(s =>
    String(s.props.alt).startsWith('Read the spec'),
  )
  expect(String(row?.props.source)).toContain('#BA7517')
  expect(String(row?.props.source)).toContain('c-careful')
})

test('a finished run moves to the list of finished runs, which folds', async ($, on) => {
  world(on)
  await pair($)
  await complete($, 'a1', 'answer')
  const ui = await pane($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'Running · 1' })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'done' }))?.text).toBe('▾ Finished · 1')
  await ui.press({ key: 'done' })
  await ui.unmount()
  const folded = await pane($, 'terminal')
  expect((await folded.find({ type: 'Button', key: 'done' }))?.text).toBe('▸ Finished · 1')
  expect(await folded.find({ type: 'Text', text: 'Read the spec' })).toBeUndefined()
})

test('a failed run shows the cross', async ($, on) => {
  world(on)
  await pair($)
  await complete($, 'a2', 'error')
  const ui = await pane($, 'terminal')
  expect(await ui.find({ type: 'Text', text: '✗' })).toBeDefined()
})

test('the totals sum the usage of a turn with no step', async ($, on) => {
  world(on)
  await spawn($, 'a1', 'general-purpose', 'Read the spec')
  await complete($, 'a1', 'answer')
  const ui = await pane($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /≈\$41\.0 · 5\.0M tokens · 0:00/ })).toBeDefined()
})

test('the compact view draws one drawing and a button to expand', async ($, on) => {
  world(on)
  await pair($)
  const first = await pane($, 'desktop')
  await first.press({ key: 'compact' })
  await first.unmount()
  const ui = await pane($, 'desktop')
  const drawings = await ui.findAll({ type: 'Svg' })
  expect(drawings).toHaveLength(1)
  expect(String(drawings[0]?.props.alt)).toMatch(/^2 agents/)
  expect((await ui.find({ type: 'Button', text: 'Expand' }))?.text).toBe('Expand')
})

test('the dropped parts do not draw', async ($, on) => {
  world(on)
  await pair($)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await pane($, surface)
    expect(await ui.find({ type: 'Text', text: /Planned/ })).toBeUndefined()
    for (const drawing of await ui.findAll({ type: 'Svg' })) {
      expect(String(drawing.props.source)).not.toContain('direction="rtl"')
    }
    await ui.unmount()
  }
})

test('the desktop draws the pane with drawings and the terminal with none', async ($, on) => {
  world(on)
  await pair($)
  const desktop = await pane($, 'desktop')
  expect((await desktop.findAll({ type: 'Svg' })).length).toBeGreaterThanOrEqual(1)
  const terminal = await pane($, 'terminal')
  expect(await terminal.findAll({ type: 'Svg' })).toHaveLength(0)
})

// The cases of the cost of the source: the pane shows the cost of a turn.
const shows = async ($: Engine, text: RegExp) => {
  const ui = await pane($, 'terminal')
  return ui.find({ type: 'Text', text })
}

const PRICED: readonly (readonly [model: string, shown: string])[] = [
  ['claude-fable-5-2', '$64.4'], // 8 + 40 + 2 × 0.20 + 16
  ['claude-fable-5-1', '$80.5'], // 10 + 50 + 2 × 0.25 + 20
  ['claude-fable-5', '$82.0'], // 10 + 50 + 2 × 1 + 20
  ['claude-fable-5-20260101', '$82.0'], // a dated Fable 5 id is no Fable 5.2
  ['claude-opus-5-6', '$32.4'], // 4 + 20 + 2 × 0.20 + 8
  ['claude-opus-5-5', '$32.4'], // 4 + 20 + 2 × 0.20 + 8
  ['claude-opus-5', '$41.0'], // 5 + 25 + 2 × 0.50 + 10
  ['claude-opus-4-8', '$41.0'],
  ['claude-sonnet-5-6', '$16.2'], // 2 + 10 + 2 × 0.10 + 4
  ['claude-sonnet-5-5', '$16.2'], // 2 + 10 + 2 × 0.10 + 4
  ['claude-sonnet-5', '$16.4'], // 2 + 10 + 2 × 0.20 + 4
  ['claude-sonnet-4-6', '$24.6'], // 3 + 15 + 2 × 0.30 + 6
  ['claude-haiku-5-5', '$0.82'], // 0.10 + 0.50 + 2 × 0.01 + 0.20
  ['claude-haiku-4-5', '$8.20'], // 1 + 5 + 2 × 0.10 + 2
]

// One worker, known to the pane before any usage arrives; `usage` is what each of its model
// requests reports.
const worker = async ($: Engine, on: On, usage?: Usage) => {
  world(on)
  if (usage) request = usage
  await spawn($, 'a1', 'general-purpose', 'Priced work')
}

for (const [model, shown] of PRICED) {
  test(`cost: a turn on ${model} shows ≈${shown}`, async ($, on) => {
    await worker($, on)
    await complete($, 'a1', 'answer', model)

    expect(await shows($, new RegExp(`≈\\${shown} `))).toBeDefined()
  })
}

// Haiku 5.5 is priced by prompt length, per request: 120K of prompt is over the 100K line.
const LONG: Usage = {
  input_tokens: 20_000,
  output_tokens: 10_000,
  cache_read_input_tokens: 50_000,
  cache_creation_input_tokens: 50_000,
}

test('cost: a Haiku 5.5 request over 100K prompt tokens pays the long-prompt prices', async ($, on) => {
  await worker($, on, LONG)
  await step($, 'a1', 'claude-haiku-5-5')
  // (20K × 0.50 + 10K × 2.50 + 50K × 0.05 + 50K × 1.00) / 1M = 0.0875; at the short-prompt prices it is 0.0175.
  expect(await shows($, /≈\$0\.09 /)).toBeDefined()
})

test('cost: Haiku 4.5 has one price whatever the prompt length', async ($, on) => {
  await worker($, on, LONG)
  await step($, 'a1', 'claude-haiku-4-5')
  // (20K × 1 + 10K × 5 + 50K × 0.10 + 50K × 2) / 1M = 0.175
  expect(await shows($, /≈\$0\.1[78] /)).toBeDefined()
})

// The context bar: 130K tokens are 13% of Haiku 5.5's 1M window and 65% of Haiku 4.5's 200K.
for (const [model, percent] of [
  ['claude-haiku-5-5', 13],
  ['claude-haiku-4-5', 65],
] as const) {
  test(`context: ${model} fills to ${percent}% at 130K tokens`, async ($, on) => {
    await worker($, on, LONG)
    await step($, 'a1', model)
    expect(await shows($, new RegExp(`ctx ${percent}%`))).toBeDefined()
  })
}

// The cases of the task list and the band row.
const PLAN: Step[] = [
  { content: 'Read the spec', status: 'completed' },
  { content: 'Write the plan', status: 'in_progress' },
  { content: 'Open the PR', status: 'pending' },
  { content: 'Report', status: 'pending' },
]

// One call of the tool update_plan.
const plan = ($: Engine, input: Record<string, unknown>) =>
  $.tool.call({ tool: 'mcp__ccd_turn__update_plan', ...input } as never)

// The band above the prompt on the given surface.
const band = ($: Engine, surface: 'terminal' | 'desktop', props: Record<string, unknown> = BAND) =>
  $.ui.mount({
    plugin: 'workspace-desktop',
    surface,
    component: 'AbovePrompt',
    props: props as never,
  })

const SURFACES = ['terminal', 'desktop'] as const
const statuses = (list: Step[]) => list.map(step => step.status)

test('applyPlan sets the list from items', () => {
  expect(applyPlan([], { items: PLAN })).toEqual(PLAN)
})

test('applyPlan cuts items: no empty text, a status of three values, 200 steps', () => {
  const cut = applyPlan([], {
    items: [
      { content: '   ', status: 'completed' },
      { content: 'One', status: 'later' },
      { content: 'Two', status: 'completed' },
    ],
  })
  expect(cut).toEqual([
    { content: 'One', status: 'pending' },
    { content: 'Two', status: 'completed' },
  ])
  const many = Array.from({ length: 250 }, (_, i) => ({ content: `Step ${i}`, status: 'pending' }))
  expect(applyPlan([], { items: many })).toHaveLength(200)
})

test('applyPlan advances the step in progress, or starts the first pending step', () => {
  expect(statuses(applyPlan(PLAN, { advance: true }))).toEqual([
    'completed',
    'completed',
    'in_progress',
    'pending',
  ])
  const idle = PLAN.map((step, i): Step => ({ ...step, status: i === 0 ? 'completed' : 'pending' }))
  expect(statuses(applyPlan(idle, { advance: true }))).toEqual([
    'completed',
    'in_progress',
    'pending',
    'pending',
  ])
})

test('applyPlan completes the numbers of done and starts the step of start', () => {
  expect(statuses(applyPlan(PLAN, { done: [3, 9, 0] }))).toEqual([
    'completed',
    'in_progress',
    'completed',
    'pending',
  ])
  expect(statuses(applyPlan(PLAN, { start: 4 }))).toEqual([
    'completed',
    'in_progress',
    'pending',
    'in_progress',
  ])
  expect(applyPlan(PLAN, { start: 7 })).toEqual(PLAN)
})

test('applyPlan applies the keys in the order items, advance, done, start', () => {
  expect(applyPlan([], { items: PLAN, advance: true })).toEqual(applyPlan(PLAN, { advance: true }))
})

test('flowInput names the step in progress, else the first pending, else the last step', () => {
  expect(flowInput(PLAN)).toEqual({
    title: 'Write the plan',
    total: 4,
    done: 1,
    phase: 'delegate',
    finished: false,
  })
  const idle = PLAN.map((step, i): Step => ({ ...step, status: i < 2 ? 'completed' : 'pending' }))
  expect(flowInput(idle).title).toBe('Open the PR')
  const all = PLAN.map((step): Step => ({ ...step, status: 'completed' }))
  expect(flowInput(all)).toMatchObject({ title: 'Report', done: 4, finished: true })
})

test('a call of update_plan passes, and the event holds the items', async ($, on) => {
  const { calls } = world(on)
  expect(await plan($, { items: PLAN })).toMatchObject({ result: 'ok' })
  expect(calls).toHaveLength(1)
  expect(calls[0].items).toEqual(PLAN)
})

test('the terminal band draws the flow and the two buttons', async ($, on) => {
  world(on)
  await plan($, { items: PLAN })
  const ui = await band($, 'terminal')
  for (const text of ['Write the plan', 'Tasks 1/4', '25%', 'beneath']) {
    expect(await ui.find({ type: 'Text', text })).toBeDefined()
  }
  expect((await ui.find({ type: 'Button', key: 'savvy-agents' }))?.text).toBe('×0')
  expect(await ui.find({ type: 'Button', key: 'savvy-dismiss' })).toBeDefined()
})

test('the desktop band draws one drawing of the flow', async ($, on) => {
  world(on)
  await plan($, { items: PLAN })
  const ui = await band($, 'desktop')
  const drawings = await ui.findAll({ type: 'Svg' })
  expect(drawings).toHaveLength(1)
  expect(drawings[0].props.alt).toBe('Write the plan: Tasks 1/4, 25%')
  const source = String(drawings[0].props.source)
  for (const part of ['Write the plan', 'Tasks 1/4', '#8f8cf4']) expect(source).toContain(part)
})

test('with no flow the band draws no button, and a flow draws its row', async ($, on) => {
  world(on)
  for (const surface of SURFACES) {
    const before = await band($, surface)
    expect(await before.findAll({ type: 'Button' })).toEqual([])
    expect(await before.findAll({ type: 'Svg' })).toEqual([])
    await before.unmount()
  }
  await plan($, { items: PLAN })
  const terminal = await band($, 'terminal')
  expect(await terminal.find({ type: 'Text', text: 'Tasks 1/4' })).toBeDefined()
  await terminal.unmount()
  const desktop = await band($, 'desktop')
  expect(await desktop.findAll({ type: 'Svg' })).toHaveLength(1)
  await desktop.unmount()
})

test('advance moves the flow to the next step', async ($, on) => {
  world(on)
  await plan($, { items: PLAN })
  await plan($, { advance: true })
  const ui = await band($, 'terminal')
  for (const text of ['Open the PR', 'Tasks 2/4', '50%']) {
    expect(await ui.find({ type: 'Text', text })).toBeDefined()
  }
})

test('a flow whose steps are all completed is finished', async ($, on) => {
  world(on)
  await plan($, { items: PLAN })
  await plan($, { done: [2, 3, 4] })
  const terminal = await band($, 'terminal')
  expect(await terminal.find({ type: 'Text', text: 'Done' })).toBeDefined()
  expect(await terminal.find({ type: 'Text', text: '100%' })).toBeDefined()
  const desktop = await band($, 'desktop')
  expect(String((await desktop.find({ type: 'Svg' }))?.props.source)).toContain('#5fbf8f')
})

test('wrap_up finishes the flow', async ($, on) => {
  world(on)
  await plan($, { items: PLAN })
  expect(await $.tool.call({ tool: 'mcp__ccd_turn__wrap_up' } as never)).toMatchObject({
    result: 'ok',
  })
  const ui = await band($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'Done' })).toBeDefined()
})

test('the next prompt ends a finished flow', async ($, on) => {
  world(on)
  await plan($, { items: PLAN })
  await $.tool.call({ tool: 'mcp__ccd_turn__wrap_up' } as never)
  await $.prompt.submit(PROMPT)
  const ui = await band($, 'terminal')
  expect(await ui.find({ type: 'Button', key: 'savvy-dismiss' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'Done' })).toBeUndefined()
  await ui.unmount()
  await plan($, { advance: true })
  const after = await band($, 'terminal')
  expect(await after.find({ type: 'Button', key: 'savvy-dismiss' })).toBeUndefined()
})

test('the next prompt ends a finished flow that the close button hid', async ($, on) => {
  world(on)
  await plan($, { items: PLAN })
  await $.tool.call({ tool: 'mcp__ccd_turn__wrap_up' } as never)
  const first = await band($, 'terminal')
  await first.press({ key: 'savvy-dismiss' })
  await first.unmount()
  await $.prompt.submit(PROMPT)
  await plan($, { advance: true })
  const after = await band($, 'terminal')
  expect(await after.find({ type: 'Button', key: 'savvy-dismiss' })).toBeUndefined()
})

test('an open flow stays at the next prompt', async ($, on) => {
  world(on)
  await plan($, { items: PLAN })
  await $.prompt.submit(PROMPT)
  const ui = await band($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'Tasks 1/4' })).toBeDefined()
})

test('the close button hides the row until the next call', async ($, on) => {
  world(on)
  await plan($, { items: PLAN })
  const first = await band($, 'terminal')
  await first.press({ key: 'savvy-dismiss' })
  await first.unmount()
  const hidden = await band($, 'terminal')
  expect(await hidden.find({ type: 'Button', key: 'savvy-dismiss' })).toBeUndefined()
  expect(await hidden.find({ type: 'Text', text: /^Tasks/ })).toBeUndefined()
  await hidden.unmount()
  await plan($, { advance: true })
  const shown = await band($, 'terminal')
  expect(await shown.find({ type: 'Text', text: 'Tasks 2/4' })).toBeDefined()
})

test('a question of the engine holds the band', async ($, on) => {
  world(on)
  await plan($, { items: PLAN })
  const ui = await band($, 'terminal', { ...BAND, hasSurvey: true })
  expect(await ui.find({ type: 'Text', text: 'beneath' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Write the plan' })).toBeUndefined()
})

test('a call of a subagent changes nothing', async ($, on) => {
  const { calls } = world(on)
  await plan($, { agentId: 'a1', items: PLAN })
  const ui = await band($, 'terminal')
  expect(await ui.find({ type: 'Button', key: 'savvy-dismiss' })).toBeUndefined()
  expect(calls).toHaveLength(1)
})

test('a list with no step draws no row', async ($, on) => {
  world(on)
  await plan($, { items: PLAN })
  await plan($, { items: [] })
  const ui = await band($, 'terminal')
  expect(await ui.find({ type: 'Button', key: 'savvy-dismiss' })).toBeUndefined()
})

test('a new flow removes the finished runs and keeps the running ones', async ($, on) => {
  world(on)
  await spawn($, 'a1', 'general-purpose', 'Read the spec')
  await spawn($, 'a2', 'general-purpose', 'Review the diff')
  await complete($, 'a1', 'answer')
  await plan($, { items: PLAN })
  const ui = await pane($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'Running · 1' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'done' })).toBeUndefined()
})

test('the button of the runs counts them and opens the pane', async ($, on) => {
  const { opened } = world(on)
  await plan($, { items: PLAN })
  await pair($)
  const before = opened.filter(id => id === 'agents').length
  const ui = await band($, 'terminal')
  expect((await ui.find({ type: 'Button', key: 'savvy-agents' }))?.text).toBe('×2')
  await ui.press({ key: 'savvy-agents' })
  expect(opened.filter(id => id === 'agents')).toHaveLength(before + 1)
})

test('a call of the tool Agent passes and starts no flow', async ($, on) => {
  world(on)
  expect(
    await $.tool.call({ tool: 'Agent', subagent_type: 'general-purpose' } as never),
  ).toMatchObject({ result: 'ok' })
  const ui = await band($, 'terminal')
  expect(await ui.find({ type: 'Button', key: 'savvy-dismiss' })).toBeUndefined()
})

test('the command opens the pane when no subagent exists', async ($, on) => {
  const { opened } = world(on)
  const { text } = await $.command.run({ command: 'workspace-desktop:agents' })
  expect(text).toBe('Agents opened.')
  expect(opened).toEqual(['agents'])
})

test('the command never closes the pane', async ($, on) => {
  const { opened, closed } = world(on)
  await $.command.run({ command: 'workspace-desktop:agents' })
  const { text } = await $.command.run({ command: 'workspace-desktop:agents' })
  expect(text).toBe('Agents opened.')
  expect(opened.filter(id => id === 'agents')).toHaveLength(2)
  expect(closed).toEqual([])
})

test('a command whose open no surface draws answers the reason', async ($, on) => {
  world(on, { unplaced: 'below 144 columns' })
  const { text } = await $.command.run({ command: 'workspace-desktop:agents' })
  expect(text).toBe('Agents: below 144 columns')
})
