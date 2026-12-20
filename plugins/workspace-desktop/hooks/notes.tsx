import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register, ResolveInput } from 'claude-code'

import type { Note, NoteColor, NoteRow, NotesState } from '../types'

const PANE = 'notes'
// The largest file $.fs.read takes, so the largest note.
const NOTE_CAP = 4 * 1024 * 1024
const EMPTY: NotesState = {
  root: '',
  notes: [],
  selected: null,
  text: '',
  confirm: null,
  error: '',
}
const notes = atom({ plugin: 'workspace-desktop', key: 'notes' } as const, EMPTY)

// The four colours of a note, in the order of the swatches. Gray sets no colour, so the
// border takes the dim ink of the theme. Each value reads on both themes.
export const COLORS: Record<NoteColor, string | undefined> = {
  gray: undefined,
  red: '#ee2c4c',
  orange: '#bd680b',
  green: '#3d9a4f',
}
const COLOR_NAMES = Object.keys(COLORS) as NoteColor[]
// The one border style the two surfaces draw.
const BORDER = 'classic'

// The ink of the app theme inside an Svg: black on the light theme, milk on the dark one.
// A copy of controlcentre.tsx, which imports this module.
const THEMED_INK =
  '<style>:root{color:#000000}@media (prefers-color-scheme: dark){:root{color:#fcfbf7}}</style>'

// The pane header's mark: the symbol in the ink of the app theme, the file nested unchanged.
let symbolInk: string | null = null
async function loadSymbolInk($: EngineInterface): Promise<string> {
  if (symbolInk) return symbolInk
  const file = await $.fs.read(`${$.plugin.root}/assets/georgos-workspace-symbol.svg`)
  symbolInk = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
    THEMED_INK,
    file,
    '</svg>',
  ].join('')
  return symbolInk
}

// A hairline in the ink of the app theme, stretched to the slot.
function hairline(): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" width="4096" height="1" preserveAspectRatio="none">',
    THEMED_INK,
    '<rect width="1" height="1" fill="currentColor"/></svg>',
  ].join('')
}

// The folder of the notes of a workspace.
export function notesDir(root: string): string {
  return `${root}/.notes`
}

// The file of one note.
export function notePath(root: string, id: string): string {
  return `${notesDir(root)}/${id}.md`
}

// The colour of a header value: an unknown or missing value is gray.
function colorOf(value: string): NoteColor {
  return (COLOR_NAMES as string[]).includes(value) ? (value as NoteColor) : 'gray'
}

// The note of a file. A header of four keys between two `---` lines gives the fields and the
// rest is the text. A file with no header takes its id as the name and all of it as the text.
export function parseNote(id: string, content: string): Note {
  const loose: Note = { id, name: id, description: '', tags: '', color: 'gray', text: content }
  const open = /^---\r?\n/.exec(content)
  if (!open) return loose
  let at = open[0].length
  while (at <= content.length) {
    const newline = content.indexOf('\n', at)
    const end = newline < 0 ? content.length : newline
    if (content.slice(at, end).replace(/\r$/, '') === '---') {
      const fields = { name: '', description: '', tags: '', color: '' }
      for (const header of content.slice(open[0].length, at).split(/\r?\n/)) {
        const hit = /^(name|description|tags|color):\s?(.*)$/.exec(header)
        if (hit) fields[hit[1] as keyof typeof fields] = hit[2]
      }
      return {
        id,
        ...fields,
        color: colorOf(fields.color),
        text: newline < 0 ? '' : content.slice(newline + 1),
      }
    }
    if (newline < 0) break
    at = newline + 1
  }
  return loose
}

// The file of a note: the header, then the text.
export function formatNote(note: Note): string {
  const field = (key: string, value: string) => (value ? `${key}: ${value}\n` : `${key}:\n`)
  return [
    '---\n',
    field('name', note.name),
    field('description', note.description),
    field('tags', note.tags),
    field('color', note.color),
    '---\n',
    note.text,
  ].join('')
}

// The row of a note: its header without the text.
function rowOf(note: Note): NoteRow {
  const { id, name, description, tags, color } = note
  return { id, name, description, tags, color }
}

// Writes .notes/.gitignore with `*` when the folder has none, so no repository tracks a note.
export async function ensureIgnore($: EngineInterface, root: string): Promise<void> {
  const path = `${notesDir(root)}/.gitignore`
  if (!(await $.fs.exists(path))) await $.fs.write(path, '*\n')
}

// Reads the headers of .notes/ into the atom, in one update. A failed read keeps the rows
// read before it and puts the reason in error.
export async function reload($: EngineInterface): Promise<void> {
  const root = await $.session.root()
  const dir = notesDir(root)
  if (!(await $.fs.exists(dir))) {
    await update($, notes, () => ({ ...EMPTY, root }))
    return
  }
  const rows: NoteRow[] = []
  let error = ''
  let name = '.gitignore'
  try {
    await ensureIgnore($, root)
    name = '.notes'
    for (const entry of await $.fs.list(dir)) {
      if (entry.kind !== 'file' || !entry.name.endsWith('.md')) continue
      name = entry.name
      if (entry.size > NOTE_CAP) {
        error = `${entry.name}: over 4 MiB, not shown.`
        continue
      }
      const id = entry.name.slice(0, -'.md'.length)
      rows.push(rowOf(parseNote(id, await $.fs.read(`${dir}/${entry.name}`))))
    }
  } catch (err) {
    error = `read ${name}: ${reason(err)}`
  }
  rows.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
  await update($, notes, s => {
    const kept = rows.some(r => r.id === s.selected)
    return {
      root,
      notes: rows,
      selected: kept ? s.selected : null,
      text: kept ? s.text : '',
      confirm: null,
      error,
    }
  })
}

// The id of a note made at `now`: the UTC time as YYYYMMDD-HHMMSS.
export function noteId(now: number): string {
  return new Date(now).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
}

// The size of a text in UTF-8 bytes. A lone surrogate counts three.
export function utf8Length(text: string): number {
  let bytes = 0
  for (const char of text) {
    const code = char.codePointAt(0) as number
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return bytes
}

// Removes one file through Python: $.fs has no remove.
export const RM_PY = 'import os,sys;os.remove(sys.argv[1])'

// The reason of a rejection, as one line.
function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

// Opens the editor on a note: reads its file for the text. A failed read sets error and
// leaves the grid.
export async function openNote($: EngineInterface, id: string): Promise<void> {
  try {
    const content = await $.fs.read(notePath(await $.session.root(), id))
    const note = parseNote(id, content)
    await update($, notes, s => ({
      ...s,
      notes: s.notes.map(n => (n.id === id ? rowOf(note) : n)),
      selected: id,
      text: note.text,
      confirm: null,
      error: '',
    }))
  } catch (err) {
    await update($, notes, s => ({ ...s, error: `read ${id}: ${reason(err)}` }))
  }
}

// Closes the editor and shows the grid.
export async function closeNote($: EngineInterface): Promise<void> {
  await update($, notes, s => ({ ...s, selected: null, text: '', confirm: null }))
}

// Writes a new note with the name Untitled, reads the folder and opens the note. An id taken
// in the same second takes the suffix -2, then -3.
export async function createNote($: EngineInterface): Promise<void> {
  const root = await $.session.root()
  let name = '.gitignore'
  try {
    await ensureIgnore($, root)
    const base = noteId(await $.clock.now())
    let id = base
    for (let n = 2; await $.fs.exists(notePath(root, id)); n++) id = `${base}-${n}`
    name = id
    await $.fs.write(
      notePath(root, id),
      formatNote({ id, name: 'Untitled', description: '', tags: '', color: 'gray', text: '' }),
    )
    await reload($)
    // The editor opens only on a row that the read listed.
    await update($, notes, s =>
      s.notes.some(n => n.id === id) ? { ...s, selected: id, text: '' } : s,
    )
  } catch (err) {
    await update($, notes, s => ({ ...s, root, error: `write ${name}: ${reason(err)}` }))
  }
}

// Sets one field of the open note and writes the whole file. The atom takes the value as
// typed, and no file is read. A file over the cap is neither written nor shown.
export async function editNote(
  $: EngineInterface,
  id: string,
  field: 'name' | 'description' | 'tags' | 'text' | 'color',
  value: string,
): Promise<void> {
  const clean = field === 'text' ? value : value.replace(/\r/g, '').replace(/\n/g, ' ')
  const state = await read($, notes)
  const old = state.notes.find(n => n.id === id)
  if (!old || state.selected !== id) {
    await update($, notes, s => ({ ...s, error: `edit ${id}: the note is not open.` }))
    return
  }
  const note: Note = { ...old, text: state.text, [field]: clean }
  if (field === 'color') note.color = colorOf(clean)
  const file = formatNote(note)
  // The state holds no value over the cap, so a refused note stays out of the atom.
  if (utf8Length(file) > NOTE_CAP) {
    await update($, notes, s => ({
      ...s,
      error: `${id}: the note would pass 4 MiB, and the pane wrote nothing.`,
    }))
    return
  }
  try {
    await update($, notes, s => ({
      ...s,
      notes: s.notes.map(n => (n.id === id ? rowOf(note) : n)),
      text: note.text,
    }))
    await $.fs.write(notePath(await $.session.root(), id), file)
    await update($, notes, s => ({ ...s, error: '' }))
  } catch (err) {
    await update($, notes, s => ({ ...s, error: `write ${id}: ${reason(err)}` }))
  }
}

// Opens the pop up "Sure? Yes | No" of one note.
export async function askDelete($: EngineInterface, id: string): Promise<void> {
  await update($, notes, s => ({ ...s, confirm: id }))
}

// Closes the pop up and keeps the note.
export async function cancelDelete($: EngineInterface): Promise<void> {
  await update($, notes, s => ({ ...s, confirm: null }))
}

// Removes the note of the open pop up, reads the folder and closes the pop up. A failed
// removal or a failed read sets error, and the pop up closes either way.
export async function confirmDelete($: EngineInterface): Promise<void> {
  const id = (await read($, notes)).confirm
  if (id === null) return
  let error = ''
  // Whether the file is gone: true once the process exits 0, whatever the read after it does.
  let gone = false
  try {
    const ran = await $.process.run(
      ['python', '-I', '-c', RM_PY, notePath(await $.session.root(), id)],
      { timeoutMs: 5000 },
    )
    if (ran.exitCode !== 0)
      error = `delete ${id}: exit ${ran.exitCode}: ${ran.stderr.trim().slice(0, 160)}`
    else gone = true
    await reload($)
  } catch (err) {
    error = error || `${gone ? 'read .notes' : `delete ${id}`}: ${reason(err)}`
  }
  await update($, notes, s => ({
    ...s,
    notes: gone ? s.notes.filter(n => n.id !== id) : s.notes,
    selected: gone && s.selected === id ? null : s.selected,
    text: gone && s.selected === id ? '' : s.text,
    confirm: null,
    error: error || s.error,
  }))
}

// The desktop app's own tool that starts a session. Absent outside the desktop app.
export const START_TOOL = 'mcp__ccd_session__start_session'

// Hands a note to a new session through the session tool. Without the tool, or when the call
// is denied or fails, it puts the path of the note in the prompt and toasts the reason.
export async function startSession($: EngineInterface, row: NoteRow): Promise<void> {
  const root = await $.session.root()
  const path = notePath(root, row.id)
  let why = ''
  if (!(await $.tool.list()).some(t => t.name === START_TOOL)) {
    why = 'this surface has no session tool.'
  } else {
    const started = await $.tool.call({
      tool: START_TOOL,
      initiation: 'user_asked',
      title: (row.name || row.id).slice(0, 60),
      prompt: `Read the note at \`${path}\`. The author hands it to this session.`,
      background:
        'The author handed this note from the Notes pane of the control centre. The note belongs to the author, and no session edits it.',
      cwd: root,
      use_worktree: false,
    })
    if (started.deny !== undefined || started.isError)
      why = started.deny ?? started.text ?? 'the session tool failed.'
  }
  if (why === '') return
  await $.prompt.fill({ text: path, mode: 'insert' })
  $.ui.toast(`Start session: ${why} The path is in the prompt.`)
}

// Opens the pane and reads the folder. An open that no surface draws toasts its reason.
export async function openNotes($: EngineInterface): Promise<void> {
  const opened = await $.ui.open({ id: PANE, title: 'Notes', columns: 72 })
  if (!opened.isPlaced) $.ui.toast(`Notes: ${opened.reason}`)
  await reload($)
}

// The hairline under a block: an Svg on the desktop, a line of box drawing on the terminal.
function line(e: ResolveInput, ui: Elements['desktop'], columns: number) {
  const { Svg, Text } = ui
  return e.surface === 'desktop' ? (
    <Svg source={hairline()} alt="rule" height={1} />
  ) : (
    <Text dimColor>{'─'.repeat(Math.max(1, columns))}</Text>
  )
}

// The read that a pane restored by the app starts, once at a time. A timer carries it, because
// a render is pure and the engine denies a state write made inside it. A rejected read puts
// its reason in error, so the pane shows it in place of an empty grid, and the error stops
// the next draw from starting the read again.
let isLoading = false
function load($: EngineInterface): void {
  if (isLoading) return
  isLoading = true
  $.clock.after(0, () =>
    reload($)
      .catch(err => update($, notes, s => ({ ...s, error: `read .notes: ${reason(err)}` })))
      .finally(() => {
        isLoading = false
      }),
  )
}

// The answer to a session that writes a note.
export const DENY =
  'The notes belong to the author. A session reads them with Read and never writes them.'

// A path without its `.` and empty segments, each `..` taking its parent with it.
function collapse(path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return (path.startsWith('/') ? '/' : '') + parts.join('/')
}

// Whether a path lies under .notes/ of the root. The host does not resolve a tool path, so a
// relative one takes the root. Lower case holds on Windows and denies more on Linux.
export function isNotePath(path: string, root: string): boolean {
  const slashed = (s: string) => s.replace(/\\/g, '/')
  const raw = slashed(path)
  const full = raw.startsWith('/') || /^[A-Za-z]:/.test(raw) ? raw : `${slashed(root)}/${raw}`
  const dir = collapse(notesDir(slashed(root))).toLowerCase()
  return collapse(full).toLowerCase().startsWith(`${dir}/`)
}

// A path under .notes/, in the spelling of POSIX or of Windows.
const NOTES = /\.notes(?=$|[\\/\s"'])/
// A redirection whose target is the notes folder or a path under it.
const REDIRECT = />>?\s*["']?[^\s"';|&]*\.notes(?=$|[\\/\s"'])/
// The command words that only read, in lower case. `sed` reads only without SED_IN_PLACE.
const READERS = new Set([
  'cat',
  'head',
  'tail',
  'less',
  'grep',
  'rg',
  'ls',
  'type',
  'get-content',
  'select-string',
  'sed',
])
// The in place flag of sed: `--in-place`, or `-i` alone or in a cluster such as `-ni`.
const SED_IN_PLACE = /^(--in-place(=.*)?|-[a-zA-Z]*i.*)$/
// A prefix before the command word: a runner, or an assignment NAME=value.
const PREFIX = /^(sudo|command|env|[A-Za-z_][A-Za-z0-9_]*=.*)$/
// A command or process substitution, which runs a command inside a reader segment.
const SUBSTITUTION = /\$\(|`|[<>]\(/
// A write of a sed script: the command `w` or `W` after an address, or the flag `w` of `s`
// after any delimiter that is not a letter. It denies a few reads too, such as `/word/`.
const SED_WRITE = /(^|[^A-Za-z])[gpiImMe\d]*[wW]/
// A shell command of a sed script: the command `e` after an address, or the flag `e` of `s`,
// under the same test as SED_WRITE. It denies a few reads too, such as `/error/`.
const SED_EXEC = /(^|[^A-Za-z])[gpiImM\d]*e/

// The words of a segment. A quoted run stays in one word, without its quotes.
function shellWords(segment: string): string[] {
  return [...segment.matchAll(/(?:'[^']*'|"[^"]*"|[^\s'"])+/g)].map(m =>
    m[0].replace(/'([^']*)'|"([^"]*)"/g, '$1$2'),
  )
}

// The scripts of a sed call from its arguments: each `-e` script, or else the first operand.
// Null for a script from a file, which the guard cannot read.
function sedScripts(args: string[]): string[] | null {
  const scripts: string[] = []
  const operands: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg.startsWith('--expression=')) scripts.push(arg.slice('--expression='.length))
    else if (arg === '--expression') scripts.push(args[++i] ?? '')
    else if (arg.startsWith('--file') || /^-[a-zA-Z]*f/.test(arg)) return null
    else if (/^-[a-zA-Z]*e$/.test(arg)) scripts.push(args[++i] ?? '')
    else if (/^-[a-zA-Z]*e./.test(arg)) scripts.push(arg.slice(arg.indexOf('e') + 1))
    // -l takes the line length as the next word.
    else if (/^-[a-zA-Z]*l$/.test(arg)) i++
    else if (!arg.startsWith('-')) operands.push(arg)
  }
  if (scripts.length === 0 && operands.length > 0) scripts.push(operands[0])
  return scripts
}

// Whether a segment of a pipe only reads: it holds no command substitution, its command word,
// after PREFIX words, is one of READERS, and a sed carries no in place flag, writes no file
// and runs no shell command.
function onlyReads(segment: string): boolean {
  if (SUBSTITUTION.test(segment)) return false
  const words = shellWords(segment)
  while (words.length > 0 && PREFIX.test(words[0])) words.shift()
  const name = (words[0] ?? '').toLowerCase()
  if (!READERS.has(name)) return false
  if (name !== 'sed') return true
  const args = words.slice(1)
  if (args.some(a => SED_IN_PLACE.test(a))) return false
  const scripts = sedScripts(args)
  return scripts !== null && !scripts.some(s => SED_WRITE.test(s) || SED_EXEC.test(s))
}

// Whether a shell command may write a note. A pipe is one command, because a path that
// reaches a writer through a pipe writes a note: a pipe that names the notes folder in any
// segment passes only when each of its segments only reads. A redirection to a note denies
// whatever the command word.
export function namesNotes(command: string): boolean {
  if (REDIRECT.test(command)) return true
  for (const pipe of command.split(/&&|\|\||[;\n]/)) {
    if (!NOTES.test(pipe)) continue
    if (!pipe.split('|').every(onlyReads)) return true
  }
  return false
}

// The answer of a guard handler that failed: the guard fails closed (#571).
function guardFailed(error: { kind: string; message?: string }) {
  return { deny: `notes guard failed: ${error.message ?? error.kind}` }
}

export const register: Register = on => {
  // The write guard. A string literal per matcher, because the validator reads a template
  // literal as tool=?. The pane writes through $.fs and $.process, which raise no tool.call.
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const path = (e as unknown as { file_path?: string }).file_path
    if (typeof path === 'string' && isNotePath(path, await $.session.root())) return { deny: DENY }
    return next(e)
  }).catch((_$, _e, next) => guardFailed(next.error))
  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const path = (e as unknown as { file_path?: string }).file_path
    if (typeof path === 'string' && isNotePath(path, await $.session.root())) return { deny: DENY }
    return next(e)
  }).catch((_$, _e, next) => guardFailed(next.error))
  on('tool.call', { tool: 'NotebookEdit' }, async ($, e, next) => {
    const path = (e as unknown as { notebook_path?: string }).notebook_path
    if (typeof path === 'string' && isNotePath(path, await $.session.root())) return { deny: DENY }
    return next(e)
  }).catch((_$, _e, next) => guardFailed(next.error))
  on('tool.call', { tool: 'Bash' }, async (_$, e, next) => {
    const command = (e as unknown as { command?: string }).command
    if (typeof command === 'string' && namesNotes(command)) return { deny: DENY }
    return next(e)
  }).catch((_$, _e, next) => guardFailed(next.error))
  on('tool.call', { tool: 'PowerShell' }, async (_$, e, next) => {
    const command = (e as unknown as { command?: string }).command
    if (typeof command === 'string' && namesNotes(command)) return { deny: DENY }
    return next(e)
  }).catch((_$, _e, next) => guardFailed(next.error))

  // A click on a card on the desktop, posted by card.tsx.
  on('ui.message', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const id = (e.data as { open?: unknown } | null)?.open
    if (typeof id === 'string') await openNote($, id)
    return next(e)
  })

  // The pane: the header, the error line, then the card grid or the editor of the open note.
  // It draws on the app theme, and only the border of a note and its swatches carry a colour.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e) as Elements['desktop']
    const { Box, Button, Client, Input, Svg, Text } = ui
    const isDesktop = e.surface === 'desktop'
    const state = await read($, notes)
    if (state.root === '' && state.error === '') load($)
    // The columns inside the padding of the pane.
    const columns = Math.max(8, (e.props.bodyColumns ?? 72) - 4)
    // Two columns of cards on the desktop, one on the terminal.
    const cardWidth = isDesktop ? Math.floor((columns - 2) / 2) : columns
    const open = state.notes.find(n => n.id === state.selected)

    // The pop up "Sure? Yes | No" of a note, next to the × that opened it. It leaves the
    // flow on the desktop, three cells left of the ×, and takes a row on the terminal.
    const popup = (
      <Box
        position={isDesktop ? 'absolute' : 'relative'}
        top={isDesktop ? 0 : undefined}
        right={isDesktop ? 3 : undefined}
        flexDirection="row"
        alignItems="center"
        columnGap={1}
        paddingX={1}
        borderStyle={BORDER}
      >
        <Text>Sure?</Text>
        <Button plain key="yes" label="Yes" onPress={() => void confirmDelete($)} />
        <Text dimColor>|</Text>
        <Button plain key="no" label="No" onPress={() => void cancelDelete($)} />
      </Box>
    )

    // A card: the name, the description in at most three rows and the tags, with the × at the
    // top right. On the desktop the body is a Client that takes the click anywhere on it.
    const card = (note: NoteRow) => (
      <Box
        key={`card-${note.id}`}
        flexDirection="column"
        width={cardWidth}
        paddingX={1}
        borderStyle={BORDER}
        borderColor={COLORS[note.color]}
        borderDimColor={note.color === 'gray'}
      >
        <Box flexDirection="row" alignItems="flex-start" columnGap={1}>
          <Box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="column">
            {isDesktop ? (
              <Client
                key={`card-${note.id}`}
                module="./card.tsx"
                props={{
                  id: note.id,
                  name: note.name,
                  description: note.description,
                  tags: note.tags,
                }}
                width="100%"
              />
            ) : (
              <>
                <Button
                  plain
                  key={`row-${note.id}`}
                  label={note.name}
                  onPress={() => void openNote($, note.id)}
                />
                <Box height={3} overflow="hidden">
                  <Text wrap="wrap">{note.description || '/'}</Text>
                </Box>
                {note.tags && <Text dimColor>{note.tags}</Text>}
              </>
            )}
          </Box>
          <Button
            plain
            dimColor
            key={`del-${note.id}`}
            label="×"
            onPress={() => void askDelete($, note.id)}
          />
        </Box>
        {state.confirm === note.id && popup}
      </Box>
    )

    // The swatches of the open note: one press sets the colour, and the ring marks the
    // current one.
    const swatches = (note: NoteRow) =>
      COLOR_NAMES.map(color => (
        <Button
          plain
          key={`color-${color}`}
          label={color}
          onPress={() => void editNote($, note.id, 'color', color)}
        >
          <Text color={COLORS[color]} dimColor={color === 'gray'}>
            {note.color === color ? '◉' : '●'}
          </Text>
        </Button>
      ))

    return (
      <Box flexDirection="column" paddingX={2} paddingBottom={2}>
        <Box flexDirection="column" marginBottom={1}>
          <Box flexDirection="row" alignItems="center" columnGap={2} paddingY={isDesktop ? 1 : 0}>
            <Text bold>Notes</Text>
            <Text dimColor>{String(state.notes.length)}</Text>
            <Box flexGrow={1} />
            {isDesktop && (
              <Svg source={await loadSymbolInk($)} alt="GeorgOS" width={24} height={24} />
            )}
          </Box>
          {line(e, ui, columns)}
        </Box>

        {state.error && (
          <Box marginBottom={1}>
            <Text wrap="truncate-end">{state.error}</Text>
          </Box>
        )}

        {open ? (
          <Box
            key="editor"
            flexDirection="column"
            rowGap={1}
            paddingX={1}
            borderStyle={BORDER}
            borderColor={COLORS[open.color]}
            borderDimColor={open.color === 'gray'}
          >
            <Box flexDirection="row" alignItems="center" columnGap={2}>
              <Button plain key="back" label="‹ All notes" onPress={() => void closeNote($)} />
              <Box flexGrow={1} />
              <Button
                plain
                dimColor
                key="delete"
                label="×"
                onPress={() => void askDelete($, open.id)}
              />
              {state.confirm === open.id && popup}
            </Box>
            <Box flexDirection="row" alignItems="center" columnGap={1}>
              <Box flexGrow={1} flexShrink={1} minWidth={0}>
                <Input
                  key="name"
                  value={open.name}
                  onInput={v => void editNote($, open.id, 'name', v)}
                  onSubmit={v => void editNote($, open.id, 'name', v)}
                />
              </Box>
              {swatches(open)}
            </Box>
            <Input
              key="description"
              value={open.description}
              onInput={v => void editNote($, open.id, 'description', v)}
              onSubmit={v => void editNote($, open.id, 'description', v)}
            />
            <Input
              key="tags"
              value={open.tags}
              onInput={v => void editNote($, open.id, 'tags', v)}
              onSubmit={v => void editNote($, open.id, 'tags', v)}
            />
            <Input
              key="text"
              rows={12}
              value={state.text}
              onInput={v => void editNote($, open.id, 'text', v)}
              onSubmit={v => void editNote($, open.id, 'text', v)}
            />
            <Box flexDirection="row">
              <Button
                variant="primary"
                key="start"
                label="Start session"
                onPress={() => void startSession($, open)}
              />
            </Box>
          </Box>
        ) : (
          <Box flexDirection="row" flexWrap="wrap" alignItems="flex-start" columnGap={2} rowGap={1}>
            {state.notes.map(card)}
            {/* The slot of a new note: a dim border and a dim +, the closest form to a dashed
                border at a lower opacity that the engine draws. */}
            <Box
              key="slot"
              width={cardWidth}
              minHeight={5}
              alignItems="center"
              justifyContent="center"
              borderStyle={BORDER}
              borderDimColor
            >
              <Button plain dimColor key="new" label="+" onPress={() => void createNote($)} />
            </Box>
          </Box>
        )}
      </Box>
    )
  })
}
