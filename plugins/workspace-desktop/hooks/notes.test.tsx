import { expect, mock, test } from 'claude-code/testing'
import type { EngineInterface, On } from 'claude-code'

import { formatNote, parseNote } from './notes'

const NOW = Date.UTC(2026, 10, 4, 9, 30, 15)
const PANE_PROPS = { title: 'Notes', isFocused: false, bodyColumns: 72, placement: 'dock' } as const
const SEED: Record<string, string> = {
  '/r/.notes/20261104-090000.md':
    '---\nname: Groceries\ndescription: for Sunday\ntags: home, food\n---\nmilk\neggs',
  '/r/.notes/20261104-100000.md': '---\nname: Second\ndescription:\ncolor: red\n---\nbody',
  '/r/.notes/scratch.md': 'loose text',
}
const GROCERIES = '/r/.notes/20261104-090000.md'

type WorldOptions = {
  files?: Record<string, string>
  desktop?: boolean
  startDeny?: string
  // The session root rejects every call, so the first read of the pane fails.
  rootFail?: boolean
  // The process that removes a file rejects, so a delete fails.
  deleteFail?: boolean
  // The list of .notes/ rejects after the first read, so the read after a delete fails.
  listFailAfterFirst?: boolean
  // The reason of an open that no surface draws.
  unplaced?: string
}

// The path with `/` separators and no drive letter, as the host may resolve it on Windows.
const normal = (path: string) => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')

// The world beneath the plugin: the session root, the files of a workspace as a map, the
// processes, the panes and the toast. calls and fills stay empty until the Start button.
function world(on: On, options: WorldOptions = {}) {
  const clock = mock.clock(on, { now: NOW })
  const files = new Map<string, string>(Object.entries(options.files ?? {}))
  const reads: string[] = []
  const writes: Array<{ path: string; text: string }> = []
  const calls: Array<Record<string, unknown>> = []
  const fills: Array<Record<string, unknown>> = []
  const toasts: string[] = []
  const opened: string[] = []
  // A `deny` rejects the promise of the caller, the way an OS refusal does.
  on('session.root', () => (options.rootFail ? { deny: 'boom' } : { value: '/r' }))
  on('fs.exists', (_$, e) => {
    const path = normal(e.path)
    return {
      value: files.has(path) || [...files.keys()].some(key => key.startsWith(`${path}/`)),
    }
  })
  let lists = 0
  on('fs.list', (_$, e) => {
    const path = normal(e.path)
    if (options.listFailAfterFirst && lists++ > 0) return { deny: 'boom' }
    return {
      value: [...files]
        .filter(([key]) => key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes('/'))
        .map(([key, content]) => ({
          name: key.slice(path.length + 1),
          kind: 'file' as const,
          size: content.length,
          mtimeMs: 0,
          isLink: false,
        })),
    }
  })
  on('fs.read', (_$, e) => {
    const path = normal(e.path)
    reads.push(path)
    return { value: files.get(path) ?? `<g data-file="${path.split('/').pop()}"/>` }
  })
  on('fs.write', (_$, e) => {
    const path = normal(e.path)
    files.set(path, e.text)
    writes.push({ path, text: e.text })
    return { value: undefined }
  })
  on('process.run', (_$, e) => {
    if (e.argv[0] === 'python') {
      if (options.deleteFail) return { deny: 'boom' }
      files.delete(normal(e.argv[4]))
      return { value: { exitCode: 0, stdout: '', stderr: '' } }
    }
    return { value: { exitCode: 0, stdout: 'master\n', stderr: '' } }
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
  on('ui.toast', (_$, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('tool.list', () => ({
    value: options.desktop
      ? [{ name: 'mcp__ccd_session__start_session', description: '', inputSchema: {} }]
      : [],
  }))
  on('tool.call', { tool: 'mcp__ccd_session__start_session' }, (_$, e) => {
    calls.push(e as unknown as Record<string, unknown>)
    return options.startDeny === undefined ? { result: 'started' } : { deny: options.startDeny }
  })
  for (const tool of ['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell', 'Read']) {
    on('tool.call', { tool }, () => ({ result: 'ran' }))
  }
  on('prompt.fill', (_$, e) => {
    fills.push(e as unknown as Record<string, unknown>)
    return { isFilled: true }
  })
  return { clock, files, reads, writes, calls, fills, toasts, opened }
}

// The pane on the given surface, mounted twice: the first draw starts the read of .notes/,
// and the second draws what it found.
async function mountTwice(
  $: EngineInterface,
  clock: { settle(): Promise<unknown> },
  surface: 'terminal' | 'desktop',
) {
  const mount = () =>
    $.ui.mount({
      plugin: 'workspace-desktop',
      surface,
      component: 'Pane',
      requestId: 'notes',
      props: PANE_PROPS,
    })
  const first = await mount()
  await clock.settle()
  await first.unmount()
  return mount()
}

test('parseNote reads a header, a file without one, a missing key and the key color', () => {
  expect(parseNote('a', '---\nname: A\ndescription: d\ntags: t\ncolor: green\n---\nbody')).toEqual({
    id: 'a',
    name: 'A',
    description: 'd',
    tags: 't',
    color: 'green',
    text: 'body',
  })
  expect(parseNote('loose', 'just text')).toEqual({
    id: 'loose',
    name: 'loose',
    description: '',
    tags: '',
    color: 'gray',
    text: 'just text',
  })
  const missing = parseNote('b', '---\nname: B\n---\n')
  expect(missing.description).toBe('')
  expect(missing.tags).toBe('')
  expect(missing.color).toBe('gray')
  expect(missing.text).toBe('')
  expect(parseNote('c', '---\nname: C\ncolor: blue\n---\nx').color).toBe('gray')
  expect(parseNote('d', '---\ncolor: orange\n---\n').color).toBe('orange')
})

test('formatNote writes the four keys and parseNote reads them back', () => {
  const note = {
    id: 'n',
    name: 'N',
    description: '',
    tags: 'a, b',
    color: 'red' as const,
    text: 'x\ny',
  }
  const file = formatNote(note)
  expect(file).toBe('---\nname: N\ndescription:\ntags: a, b\ncolor: red\n---\nx\ny')
  expect(parseNote('n', file)).toEqual(note)
})

test('/workspace-desktop:notes opens the Notes pane and reads the folder', async ($, on) => {
  const { clock, opened, toasts } = world(on, { files: SEED })
  const { text } = await $.command.run({ command: 'workspace-desktop:notes' })
  await clock.settle()
  expect(text).toBe('Notes opened.')
  expect(opened).toEqual(['notes'])
  expect(toasts).toEqual([])
  const ui = await $.ui.mount({
    plugin: 'workspace-desktop',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'notes',
    props: PANE_PROPS,
  })
  expect(await ui.find({ type: 'Button', key: 'row-scratch' })).toBeDefined()
  await ui.unmount()
})

test('an open that no surface draws toasts its reason, and the folder is still read', async ($, on) => {
  const reason = 'below 144 columns'
  const { clock, opened, reads, toasts } = world(on, { files: SEED, unplaced: reason })
  const { text } = await $.command.run({ command: 'workspace-desktop:notes' })
  await clock.settle()
  expect(text).toBe('Notes opened.')
  expect(opened).toEqual(['notes'])
  expect(toasts).toEqual([`Notes: ${reason}`])
  expect(reads).toContain(GROCERIES)
})

test('the pane lists the notes as cards in the descending order of the file names', async ($, on) => {
  const { clock } = world(on, { files: SEED })
  const ui = await mountTwice($, clock, 'terminal')
  const keys = (await ui.findAll({ type: 'Button' })).map(b => String(b.key))
  expect(keys.filter(k => k.startsWith('row-'))).toEqual([
    'row-scratch',
    'row-20261104-100000',
    'row-20261104-090000',
  ])
  expect(keys.filter(k => k.startsWith('del-'))).toHaveLength(3)
  expect(keys.filter(k => k === 'new')).toHaveLength(1)
  const names = (await ui.findAll({ type: 'Button' }))
    .filter(b => String(b.key).startsWith('row-'))
    .map(b => String(b.text))
  expect(names).toEqual(['scratch', 'Second', 'Groceries'])
  expect(await ui.find({ type: 'Text', text: 'for Sunday' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'home, food' })).toBeDefined()
  expect(await ui.findAll({ type: 'Text', text: '/' })).toHaveLength(2)
  const dim = (await ui.findAll({ type: 'Text' }))
    .filter(t => t.props.dimColor && !/^─+$/.test(String(t.text)))
    .map(t => String(t.text))
  expect(dim).toEqual(['3', 'home, food'])
  // The grid holds no editor.
  expect(await ui.findAll({ type: 'Input' })).toHaveLength(0)
  await ui.unmount()
})

test('a card opens the editor, which reads the text of the note from its file', async ($, on) => {
  const { clock, reads } = world(on, { files: SEED })
  const ui = await mountTwice($, clock, 'terminal')
  const value = async (key: string) => (await ui.find({ type: 'Input', key }))?.props.value
  const readsBefore = reads.length
  await ui.press({ key: 'row-20261104-090000' })
  await clock.settle()
  expect(reads.slice(readsBefore)).toEqual([GROCERIES])
  expect(await value('name')).toBe('Groceries')
  expect(await value('description')).toBe('for Sunday')
  expect(await value('tags')).toBe('home, food')
  expect(await value('text')).toBe('milk\neggs')
  // The editor replaces the grid, and All notes brings the grid back.
  expect(await ui.find({ type: 'Button', key: 'row-scratch' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'start' })).toBeDefined()
  await ui.press({ key: 'back' })
  await clock.settle()
  expect(await ui.findAll({ type: 'Input' })).toHaveLength(0)
  await ui.press({ key: 'row-scratch' })
  await clock.settle()
  expect(await value('name')).toBe('scratch')
  expect(await value('text')).toBe('loose text')
  await ui.unmount()
})

test('the pane writes .notes/.gitignore when it finds the folder without it', async ($, on) => {
  const { clock, writes } = world(on, { files: SEED })
  const ui = await mountTwice($, clock, 'terminal')
  expect(writes).toEqual([{ path: '/r/.notes/.gitignore', text: '*\n' }])
  await ui.unmount()
})

test('the pane writes nothing and shows no card when there is no .notes folder', async ($, on) => {
  const { clock, writes } = world(on)
  const ui = await mountTwice($, clock, 'terminal')
  expect(writes).toEqual([])
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(1)
  expect(await ui.find({ type: 'Button', key: 'new' })).toBeDefined()
  await ui.unmount()
})

test('a failed first read sets the error and the pane still draws', async ($, on) => {
  const { clock } = world(on, { files: SEED, rootFail: true })
  const ui = await mountTwice($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^read \.notes: .*boom/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'new' })).toBeDefined()
  await ui.unmount()
})

test('the pane draws on the app theme, and a card is a Client on the desktop', async ($, on) => {
  const { clock } = world(on, { files: SEED })
  const ui = await mountTwice($, clock, 'desktop')
  const marks = await ui.findAll({ type: 'Svg' })
  expect(String(marks[0].props.source)).toContain('georgos-workspace-symbol.svg')
  expect(String(marks[0].props.source)).toContain('prefers-color-scheme: dark')
  expect(marks[0].props.width).toBe(24)
  expect(marks.filter(s => s.props.alt === 'selected')).toEqual([])
  expect(await ui.findAll({ type: 'Client' })).toHaveLength(3)
  expect(await ui.find({ type: 'Button', key: 'row-scratch' })).toBeUndefined()
  const texts = await ui.findAll({ type: 'Text' })
  expect(texts.filter(t => t.props.color)).toEqual([])
  const boxes = await ui.findAll({ type: 'Box' })
  expect(boxes.filter(b => b.props.backgroundColor)).toEqual([])
  // A click anywhere on the card opens the editor.
  await ui.pointer({ type: 'down', x: 0, y: 0, button: 'left', in: 'card-20261104-090000' })
  await ui.pointer({ type: 'up', x: 0, y: 0, button: 'left', in: 'card-20261104-090000' })
  await clock.settle()
  expect((await ui.find({ type: 'Input', key: 'name' }))?.props.value).toBe('Groceries')
  // In the editor only the swatches carry a colour, and the ring marks gray.
  const coloured = (await ui.findAll({ type: 'Text' })).filter(t => t.props.color)
  expect(coloured.map(t => t.props.color)).toEqual(['#ee2c4c', '#bd680b', '#3d9a4f'])
  const swatches = (await ui.findAll({ type: 'Button' }))
    .filter(b => String(b.key).startsWith('color-'))
    .map(b => `${b.key}:${b.text}`)
  expect(swatches).toEqual(['color-gray:◉', 'color-red:●', 'color-orange:●', 'color-green:●'])
  await ui.unmount()
})

test('the border of a card and of the editor takes the colour of the note', async ($, on) => {
  const { clock } = world(on, { files: SEED })
  const ui = await mountTwice($, clock, 'desktop')
  const borders = async () =>
    (await ui.findAll({ type: 'Box' }))
      .filter(b => b.props.borderStyle)
      .map(
        b =>
          `${String(b.key ?? '')}:${String(b.props.borderColor ?? '')}:${b.props.borderDimColor ? 'dim' : ''}`,
      )
  expect(await borders()).toEqual([
    'card-scratch::dim',
    'card-20261104-100000:#ee2c4c:',
    'card-20261104-090000::dim',
    'slot::dim',
  ])
  await ui.pointer({ type: 'down', x: 0, y: 0, button: 'left', in: 'card-20261104-100000' })
  await ui.pointer({ type: 'up', x: 0, y: 0, button: 'left', in: 'card-20261104-100000' })
  await clock.settle()
  expect(await borders()).toEqual(['editor:#ee2c4c:'])
  await ui.unmount()
})

test('a swatch sets the colour, writes the key and moves the ring', async ($, on) => {
  const { clock, writes, files } = world(on, { files: SEED })
  const ui = await mountTwice($, clock, 'terminal')
  await ui.press({ key: 'row-20261104-090000' })
  await clock.settle()
  await ui.press({ key: 'color-green' })
  await clock.settle()
  expect(writes[writes.length - 1]).toEqual({
    path: GROCERIES,
    text: '---\nname: Groceries\ndescription: for Sunday\ntags: home, food\ncolor: green\n---\nmilk\neggs',
  })
  expect((await ui.find({ type: 'Button', key: 'color-green' }))?.text).toBe('◉')
  expect((await ui.find({ type: 'Button', key: 'color-gray' }))?.text).toBe('●')
  const editor = (await ui.findAll({ type: 'Box' })).find(b => b.key === 'editor')
  expect(editor?.props.borderColor).toBe('#3d9a4f')
  // The grid shows the new border after All notes.
  await ui.press({ key: 'back' })
  await clock.settle()
  const card = (await ui.findAll({ type: 'Box' })).find(b => b.key === 'card-20261104-090000')
  expect(card?.props.borderColor).toBe('#3d9a4f')
  expect(files.get(GROCERIES)).toContain('color: green')
  await ui.unmount()
})

test('+ writes a note and .notes/.gitignore, opens it, and a second + in the same second takes -2', async ($, on) => {
  const { clock, files } = world(on)
  const ui = await mountTwice($, clock, 'terminal')
  await ui.press({ key: 'new' })
  await clock.settle()
  expect(files.get('/r/.notes/.gitignore')).toBe('*\n')
  expect(files.get('/r/.notes/20261104-093015.md')).toBe(
    '---\nname: Untitled\ndescription:\ntags:\ncolor: gray\n---\n',
  )
  expect((await ui.find({ type: 'Input', key: 'name' }))?.props.value).toBe('Untitled')
  await ui.press({ key: 'back' })
  await clock.settle()
  await ui.press({ key: 'new' })
  await clock.settle()
  expect(files.has('/r/.notes/20261104-093015-2.md')).toBe(true)
  await ui.press({ key: 'back' })
  await clock.settle()
  await ui.press({ key: 'new' })
  await clock.settle()
  expect(files.has('/r/.notes/20261104-093015-3.md')).toBe(true)
  await ui.unmount()
})

test('an input writes the whole file, and a card shows / for an empty description', async ($, on) => {
  const { clock, writes, reads } = world(on, { files: SEED })
  const ui = await mountTwice($, clock, 'terminal')
  await ui.press({ key: 'row-20261104-090000' })
  await clock.settle()
  const readsBefore = reads.length
  await $.ui.input({ plugin: 'workspace-desktop', key: 'description', text: '', kind: 'change' })
  await clock.settle()
  expect(writes[writes.length - 1]).toEqual({
    path: GROCERIES,
    text: '---\nname: Groceries\ndescription:\ntags: home, food\ncolor: gray\n---\nmilk\neggs',
  })
  await $.ui.input({
    plugin: 'workspace-desktop',
    key: 'text',
    text: 'milk\neggs\nbread',
    kind: 'change',
  })
  await clock.settle()
  expect(writes[writes.length - 1]).toEqual({
    path: GROCERIES,
    text: '---\nname: Groceries\ndescription:\ntags: home, food\ncolor: gray\n---\nmilk\neggs\nbread',
  })
  expect((await ui.find({ type: 'Input', key: 'text' }))?.props.value).toBe('milk\neggs\nbread')
  expect(reads.slice(readsBefore).filter(path => path.includes('/.notes/'))).toEqual([])
  await ui.press({ key: 'back' })
  await clock.settle()
  expect(await ui.findAll({ type: 'Text', text: '/' })).toHaveLength(3)
  await ui.unmount()
})

test('a write over 4 MiB is refused and sets the error', async ($, on) => {
  const { clock, writes } = world(on, { files: SEED })
  const ui = await mountTwice($, clock, 'terminal')
  await ui.press({ key: 'row-20261104-090000' })
  await clock.settle()
  const big = 'x'.repeat(4 * 1024 * 1024)
  await $.ui.input({ plugin: 'workspace-desktop', key: 'text', text: big, kind: 'change' })
  await clock.settle()
  expect(writes.some(w => w.text.includes(big))).toBe(false)
  expect(
    await ui.find({
      type: 'Text',
      text: '20261104-090000: the note would pass 4 MiB, and the pane wrote nothing.',
    }),
  ).toBeDefined()
  await ui.unmount()
})

test('the × of a card opens the pop up, No keeps the file and Yes removes it', async ($, on) => {
  const { clock, files, writes } = world(on, { files: SEED })
  const ui = await mountTwice($, clock, 'terminal')
  const writesBefore = writes.length
  expect(await ui.find({ type: 'Button', key: 'yes' })).toBeUndefined()
  await ui.press({ key: 'del-20261104-090000' })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: 'Sure?' })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'yes' }))?.text).toBe('Yes')
  expect((await ui.find({ type: 'Button', key: 'no' }))?.text).toBe('No')
  expect(files.has(GROCERIES)).toBe(true)
  expect(writes).toHaveLength(writesBefore)
  await ui.press({ key: 'no' })
  await clock.settle()
  expect(await ui.find({ type: 'Button', key: 'yes' })).toBeUndefined()
  expect(files.has(GROCERIES)).toBe(true)
  await ui.press({ key: 'del-20261104-090000' })
  await clock.settle()
  await ui.press({ key: 'yes' })
  await clock.settle()
  expect(files.has(GROCERIES)).toBe(false)
  expect(await ui.find({ type: 'Button', key: 'row-20261104-090000' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'yes' })).toBeUndefined()
  expect(await ui.findAll({ type: 'Button', key: 'row-scratch' })).toHaveLength(1)
  await ui.unmount()
})

test('the trash of the editor opens the same pop up, and Yes closes the editor', async ($, on) => {
  const { clock, files } = world(on, { files: SEED })
  const ui = await mountTwice($, clock, 'terminal')
  await ui.press({ key: 'row-20261104-090000' })
  await clock.settle()
  await ui.press({ key: 'delete' })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: 'Sure?' })).toBeDefined()
  await ui.press({ key: 'yes' })
  await clock.settle()
  expect(files.has(GROCERIES)).toBe(false)
  expect(await ui.findAll({ type: 'Input' })).toHaveLength(0)
  expect(await ui.find({ type: 'Button', key: 'row-scratch' })).toBeDefined()
  await ui.unmount()
})

test('a failed delete sets the error, keeps the file and closes the pop up', async ($, on) => {
  const { clock, files } = world(on, { files: SEED, deleteFail: true })
  const ui = await mountTwice($, clock, 'terminal')
  await ui.press({ key: 'del-20261104-090000' })
  await clock.settle()
  await ui.press({ key: 'yes' })
  await clock.settle()
  expect(files.has(GROCERIES)).toBe(true)
  expect(await ui.find({ type: 'Text', text: /^delete 20261104-090000: .*boom/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'yes' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'row-20261104-090000' })).toBeDefined()
  await ui.unmount()
})

test('a delete whose read after it fails drops the card, closes the editor and names the read', async ($, on) => {
  const { clock, files } = world(on, { files: SEED, listFailAfterFirst: true })
  const ui = await mountTwice($, clock, 'terminal')
  await ui.press({ key: 'row-20261104-090000' })
  await clock.settle()
  await ui.press({ key: 'delete' })
  await clock.settle()
  await ui.press({ key: 'yes' })
  await clock.settle()
  expect(files.has(GROCERIES)).toBe(false)
  expect(await ui.find({ type: 'Text', text: /^read \.notes: .*boom/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'yes' })).toBeUndefined()
  expect(await ui.findAll({ type: 'Input' })).toHaveLength(0)
  expect(await ui.find({ type: 'Button', key: 'row-20261104-090000' })).toBeUndefined()
  await ui.unmount()
})

// The fields of a call event that the plugin set.
const START_KEYS = ['initiation', 'title', 'prompt', 'background', 'cwd', 'use_worktree'] as const
const pick = (call: Record<string, unknown>) =>
  Object.fromEntries(START_KEYS.map(key => [key, call[key]]))
const fillOf = (call: Record<string, unknown>) => ({ text: call.text, mode: call.mode })

test('Start session calls the session tool with the path of the note', async ($, on) => {
  const { clock, calls, fills, toasts, writes } = world(on, { files: SEED, desktop: true })
  const ui = await mountTwice($, clock, 'terminal')
  await ui.press({ key: 'row-20261104-090000' })
  await clock.settle()
  const writesBefore = writes.length
  await ui.press({ key: 'start' })
  await clock.settle()
  expect(calls).toHaveLength(1)
  expect(pick(calls[0])).toEqual({
    initiation: 'user_asked',
    title: 'Groceries',
    prompt: 'Read the note at `/r/.notes/20261104-090000.md`. The author hands it to this session.',
    background:
      'The author handed this note from the Notes pane of the control centre. The note belongs to the author, and no session edits it.',
    cwd: '/r',
    use_worktree: false,
  })
  expect(fills).toEqual([])
  expect(toasts).toEqual([])
  expect(writes).toHaveLength(writesBefore)
  await ui.unmount()
})

test('a title over 60 characters is cut at 60', async ($, on) => {
  const { clock, calls } = world(on, {
    files: { '/r/.notes/long.md': `---\nname: ${'a'.repeat(70)}\n---\nbody` },
    desktop: true,
  })
  const ui = await mountTwice($, clock, 'terminal')
  await ui.press({ key: 'row-long' })
  await clock.settle()
  await ui.press({ key: 'start' })
  await clock.settle()
  expect(calls).toHaveLength(1)
  expect(calls[0].title).toBe('a'.repeat(60))
  await ui.unmount()
})

test('with no session tool the path goes into the prompt and a toast names the reason', async ($, on) => {
  const { clock, calls, fills, toasts } = world(on, { files: SEED, desktop: false })
  const ui = await mountTwice($, clock, 'terminal')
  await ui.press({ key: 'row-20261104-090000' })
  await clock.settle()
  await ui.press({ key: 'start' })
  await clock.settle()
  expect(calls).toEqual([])
  expect(fills.map(fillOf)).toEqual([{ text: '/r/.notes/20261104-090000.md', mode: 'insert' }])
  expect(toasts).toEqual([
    'Start session: this surface has no session tool. The path is in the prompt.',
  ])
  await ui.unmount()
})

test('a denied call falls back the same way', async ($, on) => {
  const { clock, fills, toasts } = world(on, { files: SEED, desktop: true, startDeny: 'not now.' })
  const ui = await mountTwice($, clock, 'terminal')
  await ui.press({ key: 'row-20261104-090000' })
  await clock.settle()
  await ui.press({ key: 'start' })
  await clock.settle()
  expect(fills.map(fillOf)).toEqual([{ text: '/r/.notes/20261104-090000.md', mode: 'insert' }])
  expect(toasts).toEqual(['Start session: not now. The path is in the prompt.'])
  await ui.unmount()
})

const DENY = 'The notes belong to the author. A session reads them with Read and never writes them.'

test('the hook denies a file tool on a note and a shell command that writes under .notes/', async ($, on) => {
  world(on)
  const calls = [
    { tool: 'Edit', file_path: '/r/.notes/a.md', old_string: 'a', new_string: 'b' },
    { tool: 'Edit', file_path: '\\r\\.notes\\a.md', old_string: 'a', new_string: 'b' },
    { tool: 'Write', file_path: '.notes/b.md', content: 'x' },
    { tool: 'Write', file_path: './.notes/b.md', content: 'x' },
    { tool: 'Edit', file_path: '/r/src/../.notes/a.md', old_string: 'a', new_string: 'b' },
    { tool: 'Edit', file_path: 'src//../.notes/a.md', old_string: 'a', new_string: 'b' },
    { tool: 'NotebookEdit', notebook_path: '/r/.notes/n.ipynb', new_source: 'x' },
    { tool: 'Bash', command: 'echo x > .notes/a.md' },
    { tool: 'Bash', command: 'cd /r && rm -f .notes/a.md' },
    { tool: 'Bash', command: "sed -i 's/a/b/' .notes/a.md" },
    { tool: 'Bash', command: "sed --in-place 's/a/b/' .notes/a.md" },
    { tool: 'Bash', command: "sed -ni 's/a/b/p' .notes/a.md" },
    { tool: 'Bash', command: 'cp /tmp/a.md .notes/a.md' },
    { tool: 'PowerShell', command: 'Remove-Item .notes\\a.md' },
    { tool: 'PowerShell', command: "Set-Content -Path .notes\\a.md -Value 'x'" },
    { tool: 'Bash', command: 'cp -t .notes/ a.md' },
    { tool: 'Bash', command: 'cp .notes/a.md /tmp/a.md' },
    { tool: 'PowerShell', command: 'New-Item .notes\\b.md' },
    { tool: 'PowerShell', command: 'del .notes\\a.md' },
    { tool: 'Bash', command: 'dd if=/dev/zero of=.notes/a.md count=1' },
    { tool: 'Bash', command: 'sudo rm .notes/a.md' },
    { tool: 'Bash', command: 'FOO=1 rm .notes/a.md' },
    { tool: 'Bash', command: 'rm -r .notes' },
    { tool: 'Bash', command: 'cat /tmp/a.md > .notes/a.md' },
    { tool: 'Bash', command: 'ls .notes/ | xargs rm' },
    { tool: 'Bash', command: 'ls .notes/ | xargs -I{} cp {} x' },
    { tool: 'Bash', command: 'cat .notes/a.md | tee /tmp/a.md' },
    { tool: 'Bash', command: "ls .notes/ | sh -c 'xargs rm'" },
    { tool: 'Bash', command: 'cd /r && ls .notes/ | grep a | xargs rm' },
    { tool: 'Bash', command: 'cat $(rm -f .notes/a.md)' },
    { tool: 'Bash', command: 'cat `rm -f .notes/a.md`' },
    { tool: 'Bash', command: 'cat <(rm -f .notes/a.md)' },
    { tool: 'Bash', command: "sed 's/a/b/w .notes/a.md' x" },
    { tool: 'Bash', command: "sed 's#a#b#w .notes/a.md' x" },
    { tool: 'Bash', command: "sed 's:a:b:gw .notes/a.md' x" },
    { tool: 'Bash', command: "sed -n -e 's/a/b/gw .notes/a.md' x" },
    { tool: 'Bash', command: "sed -n '1w .notes/a.md' x" },
    { tool: 'Bash', command: 'sed -f .notes/a.md x' },
    { tool: 'Bash', command: "sed 's/x/rm -f .notes\\/a.md/e' x" },
  ]
  for (const call of calls) {
    const answer = await $.tool.call(call as never)
    expect(answer.deny).toBe(DENY)
  }
})

test('a guard handler that throws denies the call', async ($, on) => {
  world(on, { rootFail: true })
  const answer = await $.tool.call({
    tool: 'Edit',
    file_path: '/r/src/a.ts',
    old_string: 'a',
    new_string: 'b',
  } as never)
  expect(answer.deny).toMatch(/^notes guard failed: /)
})

test('the hook allows a Read of a note and a file tool outside .notes/', async ($, on) => {
  world(on)
  const calls = [
    { tool: 'Read', file_path: '/r/.notes/a.md' },
    { tool: 'Edit', file_path: '/r/src/a.ts', old_string: 'a', new_string: 'b' },
    { tool: 'Edit', file_path: '/r/.notes/../src/a.ts', old_string: 'a', new_string: 'b' },
    { tool: 'Write', file_path: '/r/notes.md', content: 'x' },
    { tool: 'Bash', command: 'ls notes' },
    { tool: 'Bash', command: 'cat .notes/a.md' },
    { tool: 'Bash', command: 'head -n 3 .notes/a.md' },
    { tool: 'Bash', command: 'tail .notes/a.md' },
    { tool: 'Bash', command: 'less .notes/a.md' },
    { tool: 'Bash', command: 'grep x .notes/a.md' },
    { tool: 'Bash', command: 'rg x .notes/' },
    { tool: 'Bash', command: 'ls .notes' },
    { tool: 'PowerShell', command: 'type .notes\\a.md' },
    { tool: 'PowerShell', command: 'Get-Content .notes\\a.md' },
    { tool: 'PowerShell', command: 'Select-String x .notes\\a.md' },
    { tool: 'Bash', command: "sed -n '1p' .notes/a.md" },
    { tool: 'Bash', command: 'sudo cat .notes/a.md' },
    { tool: 'Bash', command: 'cd /r && grep x .notes/a.md | head -1' },
    { tool: 'Bash', command: 'ls .notes/ | grep x' },
    { tool: 'Bash', command: 'cat .notes/a.md | head' },
    { tool: 'Bash', command: "sed -n -e '1p' .notes/a.md" },
  ]
  for (const call of calls) {
    const answer = await $.tool.call(call as never)
    expect(answer.deny).toBeUndefined()
    expect(answer.result).toBe('ran')
  }
})
