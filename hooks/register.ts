// Session Favorites: /fav and /unfav mark a Claude Code session as a favorite, /favs lists and opens favorites.
// A favorite's name starts with "* ", so typing * in the /resume picker lists the favorites.
import type { EngineInterface, Register, RenderSurface } from 'claude-code'

type Api = EngineInterface
type Favorite = { path: string; title: string; cwd: string; note?: string }

const PREFIX = '* '
// How much of each end of a transcript is read for its name, as /resume reads the head and tail rather than the whole file.
const EDGE_BYTES = 64 * 1024
const NOTE_MAX = 200

const withPrefix = (title: string) => (title.startsWith(PREFIX) ? title : PREFIX + title)
const withoutPrefix = (title: string) => (title.startsWith(PREFIX) ? title.slice(PREFIX.length) : title)
const nameOf = (id: string, fav: Favorite) => withoutPrefix(fav.title) || id.slice(0, 8)
// Transcripts of one project share a folder, and $.session.load opens only sessions of the current project.
const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, '')
// claude --resume <id> finds a session from any folder, so the cd is left out when the project's folder is gone.
const resumeCommand = (id: string, fav: Favorite, hasFolder = true) => (hasFolder ? 'cd "' + fav.cwd + '" && ' : '') + 'claude --resume ' + id
// Documented: claude-cli://open starts Claude Code in a new terminal window, in cwd, with q typed into the prompt and never sent.
const terminalLink = (id: string, fav: Favorite, hasFolder: boolean) => 'claude-cli://open?' + (hasFolder ? 'cwd=' + encodeURIComponent(fav.cwd) + '&' : '') + 'q=' + encodeURIComponent('/resume ' + id)
// Not documented: the Claude Desktop app opens a Claude Code session with this link, found in the app by the oxsean/fav project.
const desktopLink = (id: string) => 'claude://resume?session=' + encodeURIComponent(id)

const DAY_MS = 24 * 60 * 60 * 1000
// How close to Claude Code's cleanup a favorite gets before /favs warns about it.
const WARN_DAYS = 7

async function current($: Api) {
  const id = await $.session.id()
  const info = await $.session.info()
  return { id, path: info.transcriptPath, platform: info.platform }
}

function asFavorite(value: unknown): Favorite | undefined {
  const v = value as Partial<Favorite> | undefined
  if (!v || typeof v.path !== 'string' || !v.path) return undefined
  return { path: v.path, title: String(v.title ?? ''), cwd: String(v.cwd ?? ''), ...(typeof v.note === 'string' && v.note ? { note: v.note } : {}) }
}

// The store holds one key per favorite: the session id, with its transcript path, last known name, folder and the user's note.
async function getFavorite($: Api, id: string) {
  return asFavorite(await $.store.get(id))
}

async function favorites($: Api) {
  const out: Array<Favorite & { id: string }> = []
  for (const id of await $.store.keys()) {
    const fav = asFavorite(await $.store.get(id))
    if (fav) out.push({ id, ...fav })
  }
  return out
}

async function mtimeOf($: Api, path: string) {
  try {
    return (await $.fs.stat(path)).mtimeMs
  } catch {
    return undefined
  }
}

// Claude Code deletes a transcript once its file time is older than cleanupPeriodDays, 30 unless set; this mod only warns about it.
async function cleanupDays($: Api) {
  const days = await $.settings.read({ key: 'cleanupPeriodDays' })
  return typeof days === 'number' && days > 0 ? days : 30
}

function bytesOf(base64: string) {
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

// The last title records in the whole lines of a slice of a transcript; a slice that starts or ends mid-line drops that partial line.
// Lines are cut at the newline byte, which never occurs inside a multi-byte UTF-8 character, so only whole lines are decoded.
function titlesIn(bytes: Uint8Array, cutsStart: boolean, cutsEnd: boolean) {
  const titles = { custom: '', ai: '' }
  const from = cutsStart ? bytes.indexOf(10) + 1 : 0
  const to = cutsEnd ? bytes.lastIndexOf(10) : bytes.length
  if ((cutsStart && from === 0) || to <= from) return titles
  for (const line of new TextDecoder().decode(bytes.subarray(from, to)).split('\n')) {
    if (!line.includes('-title"')) continue
    try {
      const rec = JSON.parse(line)
      if (rec.type === 'custom-title') titles.custom = rec.customTitle || ''
      else if (rec.type === 'ai-title') titles.ai = rec.aiTitle || ''
    } catch {
      // not a JSON line, or a line that only mentions a title type
    }
  }
  return titles
}

async function readSlice($: Api, path: string, offset: number) {
  const { base64 } = await $.fs.read(path, { as: 'bytes', offset, length: EDGE_BYTES })
  return bytesOf(base64)
}

// /rename also writes the name to custom-title.json in a folder named after the session, beside its transcript.
async function savedTitle($: Api, path: string) {
  try {
    const saved = JSON.parse(await $.fs.read(path.replace(/\.jsonl$/, '') + '/custom-title.json'))
    return typeof saved.customTitle === 'string' ? saved.customTitle : ''
  } catch {
    return ''
  }
}

// The session name, found where /resume finds it: a custom-title record near the end of the transcript, where Claude Code writes the metadata again, else custom-title.json, else the records near the start.
// A custom name wins over a generated one; empty when there is none.
async function sessionTitle($: Api, path: string) {
  let size: number
  try {
    size = (await $.fs.stat(path)).size
  } catch {
    return ''
  }
  const isLong = size > EDGE_BYTES
  const tail = titlesIn(await readSlice($, path, Math.max(0, size - EDGE_BYTES)), isLong, false)
  if (tail.custom) return tail.custom
  const saved = await savedTitle($, path)
  if (saved) return saved
  const head = isLong ? titlesIn(await readSlice($, path, 0), false, true) : tail
  return head.custom || tail.ai || head.ai
}

// Opens a link with the OS's own handler and says whether that worked, so the caller can fall back to copying a command.
// The link goes through an environment variable, because on Windows its & would split a command line.
async function openUrl($: Api, platform: string | undefined, url: string) {
  const argv = platform === 'windows' ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', 'Start-Process $env:SESSION_FAVORITES_URL'] : platform === 'macos' ? ['open', url] : ['xdg-open', url]
  try {
    return (await $.process.run(argv, { env: { SESSION_FAVORITES_URL: url }, timeoutMs: 15000 })).exitCode === 0
  } catch {
    return false
  }
}

// In Windows Terminal, a new tab of the window the user is in (-w 0) runs claude --resume at once, where the link opens a new window.
// Says whether it worked, so the caller can fall back to the link.
async function openTab($: Api, id: string, fav: Favorite, hasFolder: boolean) {
  if (!(await $.env.get('WT_SESSION'))) return false
  const argv = ['wt.exe', '-w', '0', 'new-tab', ...(hasFolder ? ['-d', fav.cwd] : []), 'claude', '--resume', id]
  try {
    return (await $.process.run(argv, { timeoutMs: 15000 })).exitCode === 0
  } catch {
    return false
  }
}

// The engine refuses $.command.run inside a command.run hook, which would wait on itself, so the rename runs on a zero-delay timer once the hook returns.
function rename($: Api, name: string) {
  $.clock.after(0, async () => {
    try {
      await $.command.run({ command: 'rename', args: name })
    } catch (err) {
      $.ui.log('rename failed: ' + String(err))
    }
  })
}

// $.session.load swaps the conversation the way /resume does, between turns, so it also runs once the hook returns.
function open($: Api, id: string, fav: Favorite) {
  $.clock.after(0, async () => {
    try {
      await $.session.load({ id })
    } catch (err) {
      $.ui.log('could not open it here (' + String(err) + '). In a shell, run: ' + resumeCommand(id, fav))
    }
  })
}

// The favorites store is the source of truth: the prefix goes on a favorite's name and comes off any other session's.
// A rename from the /resume picker (Ctrl+R) raises no event, so this runs when a session is opened.
async function sync($: Api) {
  try {
    const s = await current($)
    if (!s.path) return
    const fav = await getFavorite($, s.id)
    const title = await sessionTitle($, s.path)
    if (fav) await $.store.set(s.id, { ...fav, path: s.path, cwd: await $.session.cwd(), title: title ? withPrefix(title) : fav.title })
    if (!title) return
    const starred = title.startsWith(PREFIX)
    if (fav && !starred) rename($, withPrefix(title))
    else if (!fav && starred) rename($, withoutPrefix(title))
  } catch (err) {
    $.ui.log(String(err))
  }
}

// The transcript moves with /cd, so after each turn a favorite's stored path follows it; /favs would otherwise take it for deleted.
async function followMove($: Api) {
  try {
    const s = await current($)
    const fav = await getFavorite($, s.id)
    if (s.path && fav && fav.path !== s.path) await $.store.set(s.id, { ...fav, path: s.path, cwd: await $.session.cwd() })
  } catch (err) {
    $.ui.log(String(err))
  }
}

// n is the favorite's /favs number, kept when a filter shows fewer; daysLeft is set only for a favorite the cleanup will reach within WARN_DAYS.
type Row = Favorite & { id: string; n: number; isHere: boolean; isLocal: boolean; daysLeft?: number }
type Listing = { rows: Row[]; gone: string[] }
// Where a pick happens: whether a terminal runs the session, which app the user picked in, and the OS.
type Where = { canSwap: boolean; surface: RenderSurface | null; platform: string | undefined }

const PANE = 'session-favorites'
// What the open /favs pane shows; filled by the command, read by the pane's ui.render hook.
let pane: Listing = { rows: [], gone: [] }
// The close_current option: end this session once a favorite has opened in another terminal tab or window.
let closesCurrent = true

// A mod has no method that ends a session, so it runs the built-in /exit, on a timer for the same reason as the rename.
function closeCurrent($: Api) {
  $.clock.after(0, async () => {
    try {
      await $.command.run({ command: 'exit' })
    } catch (err) {
      $.ui.log('could not close this session: ' + String(err))
    }
  })
}

const projectName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd
const cleanupMark = (days: number) => (days <= 0 ? '  (deleted at the next cleanup)' : '  (cleanup in ' + days + (days === 1 ? ' day)' : ' days)'))
const marks = (row: Row) => (row.isHere ? '  (this session)' : '') + (row.daysLeft === undefined ? '' : cleanupMark(row.daysLeft))
const noteOf = (row: Row) => (row.note ? '  · ' + row.note : '')
const goneNote = (gone: string[]) => 'Removed from favorites, their sessions were deleted: ' + gone.join(', ')
const KEEP_HINT = 'A session the cleanup reaches is deleted; send a message in it to keep it longer.'

// The favorites as they are on disk, in the order /favs shows and numbers them: this project first, then other projects by folder, each by name.
// Like /resume, a session whose transcript is gone is not listed: it leaves the favorites and is named in gone.
// A name changed elsewhere is read again.
async function ordered($: Api): Promise<Listing> {
  const s = await current($)
  const keepMs = (await cleanupDays($)) * DAY_MS
  const rows: Row[] = []
  const gone: string[] = []
  for (const { id, ...fav } of await favorites($)) {
    const path = id === s.id && s.path ? s.path : fav.path
    const mtime = await mtimeOf($, path)
    if (mtime === undefined) {
      await $.store.delete(id)
      gone.push(nameOf(id, fav))
      continue
    }
    const title = (await sessionTitle($, path)) || fav.title
    if (title !== fav.title || path !== fav.path) await $.store.set(id, { ...fav, path, title })
    const daysLeft = Math.ceil((mtime + keepMs - Date.now()) / DAY_MS)
    rows.push({ ...fav, path, title, id, n: 0, isHere: id === s.id, isLocal: folderOf(path) === folderOf(s.path), ...(daysLeft <= WARN_DAYS ? { daysLeft } : {}) })
  }
  rows.sort((a, b) => Number(b.isLocal) - Number(a.isLocal) || a.cwd.localeCompare(b.cwd) || nameOf(a.id, a).localeCompare(nameOf(b.id, b)))
  rows.forEach((row, i) => (row.n = i + 1))
  return { rows, gone }
}

// The favorites whose name, note or folder contains the text, case ignored and accents compared in one Unicode form.
function filtered(rows: Row[], text: string) {
  const needle = text.normalize('NFC').toLowerCase()
  return rows.filter((row) => [nameOf(row.id, row), row.note ?? '', row.cwd].some((field) => field.normalize('NFC').toLowerCase().includes(needle)))
}

// The list as text, for where no pane opens: the Desktop app, VS Code, or no app at all (claude -p).
function listText({ rows, gone }: Listing, surface: RenderSurface | null) {
  // Grouped by project as the pane is; a blank line after each heading keeps a Markdown renderer from joining it to the list.
  const groups: string[] = []
  for (const [i, row] of rows.entries()) {
    const line = row.n + '. ' + nameOf(row.id, row) + noteOf(row) + marks(row)
    if (i > 0 && rows[i - 1]!.cwd === row.cwd) groups[groups.length - 1] += '\n' + line
    else groups.push(projectName(row.cwd) + (row.isLocal ? '  (this project)' : '') + '  ·  ' + row.cwd + '\n\n' + line)
  }
  const notes = [...(gone.length ? [goneNote(gone)] : []), ...(rows.some((r) => r.daysLeft !== undefined) ? [KEEP_HINT] : [])]
  const how = surface === 'desktop' ? 'Open one with /favs <number>, or filter the list with /favs <text>.' : 'Get the command that opens one in a terminal with /favs <number>, or filter the list with /favs <text>.' + (surface ? ' In this app, open sessions from its session list.' : '')
  // Claude Code puts the plugin's name before a command's text, so a heading takes that line and the list starts on its own.
  return ['Favorite sessions:', ...groups, ...notes, how].join('\n\n')
}

// Opens a favorite: in place for one of this project in a terminal, in a new terminal window for another project, in the Desktop app there.
// Where none of that works, it copies the command that opens the favorite from a terminal, as /resume does for another project.
async function pick($: Api, row: Row, where: Where) {
  if (row.isHere) return 'That is this session.'
  const name = nameOf(row.id, row)
  if (row.isLocal && where.canSwap) {
    open($, row.id, row)
    return 'Opening ' + name + '.'
  }
  const hasFolder = (await mtimeOf($, row.cwd)) !== undefined
  const closing = closesCurrent ? ' Closing this session.' : ''
  if (where.canSwap && where.platform === 'windows' && (await openTab($, row.id, row, hasFolder))) {
    if (closesCurrent) closeCurrent($)
    return 'Opened ' + name + ' in a new Windows Terminal tab.' + closing
  }
  if (where.canSwap && (await openUrl($, where.platform, terminalLink(row.id, row, hasFolder)))) {
    if (closesCurrent) closeCurrent($)
    return 'Opened a new terminal' + (hasFolder ? ' in ' + row.cwd : '') + ' with /resume typed in: press Enter there to open ' + name + '.' + closing
  }
  if (where.surface === 'desktop' && (await openUrl($, where.platform, desktopLink(row.id)))) return 'Opening ' + name + ' in Claude Desktop.'
  const cmd = resumeCommand(row.id, row, hasFolder)
  const copied = (await $.ui.copy(where.surface ? { text: cmd, surface: where.surface } : { text: cmd })).isCopied
  const why = where.canSwap ? ' is in another project, so it opens from a shell. ' : ' opens from this app\'s session list, or from a terminal. '
  const folderNote = hasFolder ? '' : 'Its folder ' + row.cwd + ' is gone, so the command opens it from any folder. '
  return name + why + folderNote + (copied ? 'Copied to the clipboard: ' : 'Run: ') + cmd
}

export const register: Register = (on, options) => {
  closesCurrent = options.close_current !== false
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'fav', description: 'Add this session to favorites, with an optional note: its name gets a "* " prefix', argumentHint: '[note]' })
    await $.command.register({ name: 'unfav', description: 'Remove this session, or the favorite with that /favs number, from favorites', argumentHint: '[number]' })
    await $.command.register({ name: 'favs', description: 'Show favorite sessions from every project by project, and open one by number or by text', argumentHint: '[number | text]' })
    $.clock.after(500, () => sync($))
    return next(e)
  })

  // session.start fires once per process; switching conversations with /resume inside it raises session.load instead.
  on('session.load', async ($, e, next) => {
    const result = await next(e)
    // The pane's marks (this session, this project) belong to the conversation it was opened in.
    $.clock.after(0, () => $.ui.close({ id: PANE }).catch(() => {}))
    $.clock.after(500, () => sync($))
    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (!e.agentId) $.clock.after(0, () => followMove($))
    return result
  })

  on('command.run', { command: 'fav' }, async ($, e) => {
    try {
      const s = await current($)
      if (!s.path) return { text: 'This session is not saved to disk, so it cannot be a favorite.' }
      // Cut by code point: a cut by UTF-16 unit can split an emoji and store half of it.
      const note = Array.from(e.args.trim()).slice(0, NOTE_MAX).join('') || (await getFavorite($, s.id))?.note
      const title = await sessionTitle($, s.path)
      await $.store.set(s.id, { path: s.path, cwd: await $.session.cwd(), title: title ? withPrefix(title) : '', ...(note ? { note } : {}) })
      const saved = note ? ' Note: ' + note : ''
      if (!title) return { text: 'Added to favorites.' + saved + ' The session has no name yet: name it with /rename <name> and the "* " prefix is added.' }
      if (!title.startsWith(PREFIX)) rename($, withPrefix(title))
      return { text: 'Added to favorites.' + saved }
    } catch (err) {
      return { text: String(err) }
    }
  })

  on('command.run', { command: 'unfav' }, async ($, e) => {
    try {
      const s = await current($)
      const arg = e.args.trim()
      if (arg) {
        const n = Number(arg)
        const row = Number.isInteger(n) ? (await ordered($)).rows.find((r) => r.n === n) : undefined
        if (!row) return { text: 'There is no favorite number ' + arg + '. Run /favs to see the list.' }
        if (!row.isHere) {
          await $.store.delete(row.id)
          // A mod renames only the session it runs in, so the other session's prefix comes off when it is next opened.
          return { text: 'Removed ' + nameOf(row.id, row) + ' from favorites. Its "* " prefix goes away when you next open it.' }
        }
      }
      await $.store.delete(s.id)
      const title = s.path ? await sessionTitle($, s.path) : ''
      if (title.startsWith(PREFIX)) rename($, withoutPrefix(title))
      return { text: 'Removed from favorites.' }
    } catch (err) {
      return { text: String(err) }
    }
  })

  on('command.run', { command: 'favs' }, async ($, e) => {
    try {
      let listing = await ordered($)
      const { rows, gone } = listing
      const lead = gone.length ? goneNote(gone) + '\n\n' : ''
      if (rows.length === 0) return { text: lead + 'No favorites yet. Mark a session with /fav.' }
      const arg = e.args.trim()
      const surfaces = await $.session.surfaces()
      // The Desktop app and VS Code swap the conversation themselves; a session a terminal runs lets the mod do it, even while a phone also shows it.
      const canSwap = surfaces.includes('terminal')
      const where: Where = { canSwap, surface: canSwap ? 'terminal' : surfaces[0] ?? null, platform: (await current($)).platform }
      if (/^\d+$/.test(arg)) {
        const row = rows.find((r) => r.n === Number(arg))
        return { text: lead + (row ? await pick($, row, where) : 'There is no favorite number ' + arg + '. Run /favs to see the list.') }
      }
      if (arg) {
        const found = filtered(rows, arg)
        if (found.length === 0) return { text: lead + 'No favorite has "' + arg + '" in its name, note or folder.' }
        if (found.length === 1) return { text: lead + (await pick($, found[0]!, where)) }
        listing = { rows: found, gone }
      }
      // The pane pays off only where a pick opens the session in place; elsewhere the list goes into the conversation.
      if (!canSwap) return { text: listText(listing, where.surface) }
      pane = listing
      // A pane left open by an earlier /favs keeps its old drawing until it is asked to draw again.
      $.ui.invalidate('ui.render')
      await $.ui.open({ id: PANE, title: 'Favorites', focus: true, closeOnEscape: true })
      return {}
    } catch (err) {
      return { text: String(err) }
    }
  })

  // The /favs pane: one group per project with a bold name and a dim folder, one button per favorite.
  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const children = []
    if (pane.gone.length) children.push(Text({ dimColor: true, children: [goneNote(pane.gone)] }), Text({ children: [' '] }))
    let group: string | undefined
    let isFirstButton = true
    for (const row of pane.rows) {
      if (row.cwd !== group) {
        if (group !== undefined) children.push(Text({ children: [' '] }))
        children.push(Text({ bold: true, children: [projectName(row.cwd) + (row.isLocal ? '  (this project)' : '')] }))
        children.push(Text({ dimColor: true, children: [row.cwd] }))
        group = row.cwd
      }
      const label = nameOf(row.id, row) + noteOf(row) + marks(row)
      if (row.isHere) {
        children.push(Text({ dimColor: true, children: [row.n + ': ' + label] }))
        continue
      }
      children.push(
        Button({
          key: 'fav-' + row.id,
          label,
          plain: true,
          ...(row.n <= 9 ? { hotkey: String(row.n) } : {}),
          ...(isFirstButton ? { autoFocus: true as const } : {}),
          onPress: async (press) => {
            const message = await pick($, row, { canSwap: true, surface: press.surface, platform: (await current($)).platform })
            await $.ui.close({ id: PANE })
            if (!row.isLocal) $.ui.toast(message)
          },
        }),
      )
      isFirstButton = false
    }
    children.push(Text({ children: [' '] }))
    if (pane.rows.some((r) => r.daysLeft !== undefined)) children.push(Text({ dimColor: true, children: [KEEP_HINT] }))
    children.push(Text({ dimColor: true, children: ['Enter or a number: open · another project opens in a new terminal · Esc: close'] }))
    return Box({ flexDirection: 'column', children })
  })

  // A typed /rename keeps the prefix on a favorite and drops it elsewhere; this mod's own deferred renames pass untouched.
  on('command.run', { command: 'rename' }, async ($, e, next) => {
    if (e.origin?.kind === 'plugin') return next(e)
    const id = await $.session.id()
    const fav = await getFavorite($, id)
    const name = e.args.trim()
    if (!fav) return name.startsWith(PREFIX) ? next({ ...e, args: withoutPrefix(name) }) : next(e)
    // An empty /rename would generate a name, and the prefix could not be added to it.
    if (!name) return { text: 'This session is a favorite: give the name explicitly, /rename <name>.' }
    const result = await next({ ...e, args: withPrefix(name) })
    await $.store.set(id, { ...fav, title: withPrefix(name) })
    return result
  }).catch(($, e, next) => next(e))
}
