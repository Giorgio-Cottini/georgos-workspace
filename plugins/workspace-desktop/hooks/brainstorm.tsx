import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register } from 'claude-code'

import type { ProgressRecord } from '../types'

const TOOL = 'brainstorm_progress'
const ACCENT = '#2436D0'
const ITEM = { type: 'string', minLength: 1, maxLength: 80 }
const PROGRESS_TOOL = {
  name: TOOL,
  description:
    'Records how fully the running brainstorm is specified. Call it after each AskUserQuestion round and before the turn ends. 100% means that no point is open and the spec is on disk.',
  inputSchema: {
    type: 'object',
    properties: {
      title: ITEM,
      percent: { type: 'integer', minimum: 0, maximum: 100 },
      settled: { type: 'array', items: ITEM },
      open: { type: 'array', items: ITEM },
      next: { type: 'string', minLength: 1, maxLength: 160 },
      done: { type: 'boolean' },
    },
    required: ['title', 'percent', 'settled', 'open', 'next'],
  },
}

// The live brainstorm of the session, null while none runs.
export const record = atom({ plugin: 'workspace-desktop', key: 'record' } as const, null)

type ProgressInput = ProgressRecord & { done?: boolean }

// The record as the model reads it, one block of lines.
function asText(r: ProgressRecord): string {
  return [
    `Brainstorm: ${r.title}`,
    `Progress: ${r.percent}%`,
    'Settled:',
    ...r.settled.map(s => `  ${s}`),
    'Open:',
    ...r.open.map(o => `  ${o}`),
    `Next: ${r.next}`,
  ].join('\n')
}

// The desktop bar: a track in the ink at 20% under the app theme, and the fill in the accent.
// The style selects the track by its class, so the fill keeps its accent.
function bar(percent: number): string {
  const width = Math.round((240 * percent) / 100)
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 10">',
    '<style>.t{fill:rgb(0 0 0/0.2)}@media (prefers-color-scheme: dark){.t{fill:rgb(255 255 255/0.2)}}</style>',
    '<rect class="t" width="240" height="10" rx="5"/>',
    width > 0 ? `<rect width="${width}" height="10" rx="5" fill="${ACCENT}"/>` : '',
    '</svg>',
  ].join('')
}

// The terminal bar: ten cells, one per tenth.
function cells(percent: number): string {
  const full = Math.round(percent / 10)
  return '█'.repeat(full) + '░'.repeat(10 - full)
}

// The progress row of the band, drawn from the resolved components and never from $.
export function progressRow(
  ui: ReturnType<EngineInterface['ui']['resolve']>,
  r: ProgressRecord,
  isTerminal: boolean,
  columns: number,
  symbol: string,
) {
  const { Box, Text } = ui
  const tail = r.percent === 100 ? 'Spec ready' : `Next: ${r.next}`
  if (isTerminal) {
    const line = `◆ Brainstorm: ${r.title}  ${cells(r.percent)} ${r.percent}%  ${tail}`
    return <Text wrap="truncate-end">{line.slice(0, columns)}</Text>
  }
  // Only the desktop table holds Svg.
  const { Svg } = ui as Elements['desktop']
  return (
    <Box flexDirection="row" columnGap={1} alignItems="center">
      <Svg source={symbol} alt="GeorgOS" width={16} height={16} />
      <Text bold>{`Brainstorm: ${r.title}`}</Text>
      <Svg source={bar(r.percent)} alt={`${r.percent}% specified`} width={240} height={10} />
      <Text bold>{`${r.percent}%`}</Text>
      <Box flexGrow={1} flexShrink={1} minWidth={0} overflow="hidden">
        <Text dimColor wrap="truncate-end">
          {tail}
        </Text>
      </Box>
    </Box>
  )
}

// The line the model reads beside each prompt while a record is live, or null when none is.
export async function promptContext($: EngineInterface): Promise<string | null> {
  const r = await read($, record)
  if (!r) return null
  return `Brainstorm "${r.title}" at ${r.percent}%. Next: ${r.next}. Call ${TOOL} after each AskUserQuestion round and before this turn ends.`
}

// Registered before the first turn, so turn one lists the tool.
export async function startBrainstorm($: EngineInterface): Promise<void> {
  await $.tool.register(PROGRESS_TOOL)
}

export const register: Register = on => {
  // A string literal, because the validator reads a template literal as tool=?.
  on('tool.call', { tool: 'mcp__workspace-desktop__brainstorm_progress' }, async ($, e) => {
    const input = e as unknown as ProgressInput
    if (input.done) {
      await update($, record, () => null)
      return { result: `Brainstorm "${input.title}" closed at ${input.percent}%.` }
    }
    // Every call rewrites the whole record.
    const r: ProgressRecord = {
      title: input.title,
      percent: input.percent,
      settled: [...input.settled],
      open: [...input.open],
      next: input.next,
    }
    await update($, record, () => r)
    return { result: asText(r) }
  }).catch((_$, _e, next) => ({
    result: `brainstorm_progress failed: ${next.error.message ?? next.error.kind}`,
  }))
}
