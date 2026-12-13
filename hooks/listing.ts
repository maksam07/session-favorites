// The favorites as /favs lists them: ordered and numbered, filtered by text, and written out as text.
import type { EngineInterface as Api, RenderSurface } from 'claude-code'
import { folderOf, relocated, seen, sessionTitle } from './transcript'
import { current, favorites, nameOf, printable } from './favorites'
import type { Favorite } from './favorites'

const DAY_MS = 24 * 60 * 60 * 1000
// How close to Claude Code's cleanup a favorite gets before /favs warns about it.
const WARN_DAYS = 7

// Claude Code deletes a transcript once its file time is older than cleanupPeriodDays, 30 unless set; this mod only warns about it.
async function cleanupDays($: Api) {
  const days = await $.settings.read({ key: 'cleanupPeriodDays' })
  return typeof days === 'number' && days > 0 ? days : 30
}

// n is the favorite's /favs number, kept when a filter shows fewer; daysLeft is set only for a favorite the cleanup will reach within WARN_DAYS.
export type Row = Favorite & { id: string; n: number; isHere: boolean; isLocal: boolean; daysLeft?: number }
export type Listing = { rows: Row[]; gone: string[] }

export const projectName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd
const cleanupMark = (days: number) => (days <= 0 ? '  (deleted at the next cleanup)' : '  (cleanup in ' + days + (days === 1 ? ' day)' : ' days)'))
export const marks = (row: Row) => (row.isHere ? '  (this session)' : '') + (row.daysLeft === undefined ? '' : cleanupMark(row.daysLeft))
export const noteOf = (row: Row) => (row.note ? '  · ' + printable(row.note) : '')
export const goneNote = (gone: string[]) => 'Removed from favorites, their sessions were deleted: ' + gone.join(', ')
export const KEEP_HINT = 'A session the cleanup reaches is deleted; send a message in it to keep it longer.'

// The favorites as they are on disk, in the order /favs shows and numbers them: this project first, then other projects by folder, each by name.
// Like /resume, a session whose transcript is gone is not listed: it leaves the favorites and is named in gone.
// A name changed elsewhere is read again.
export async function ordered($: Api): Promise<Listing> {
  const s = await current($)
  const keepMs = (await cleanupDays($)) * DAY_MS
  // Each favorite's reads are independent of the others', so they run side by side; a long list then takes about as long as its slowest favorite.
  const read = await Promise.all((await favorites($)).map(async ({ id, ...fav }): Promise<Row | string> => {
    let path = id === s.id && s.path ? s.path : fav.path
    let file = await seen($, path)
    const moved = file ? undefined : relocated(path, s.path)
    if (moved && moved !== path && (file = await seen($, moved))) path = moved
    // This session's transcript may not be written yet when /fav is its first command.
    if (!file && id === s.id) file = { mtimeMs: Date.now() }
    if (!file) {
      await $.store.delete(id)
      return nameOf(id, fav)
    }
    const title = (await sessionTitle($, path, file.size)) || fav.title
    if (title !== fav.title || path !== fav.path) await $.store.set(id, { ...fav, path, title })
    const daysLeft = Math.ceil((file.mtimeMs + keepMs - Date.now()) / DAY_MS)
    return { ...fav, path, title, id, n: 0, isHere: id === s.id, isLocal: folderOf(path) === folderOf(s.path), ...(daysLeft <= WARN_DAYS ? { daysLeft } : {}) }
  }))
  const rows = read.filter((r): r is Row => typeof r !== 'string')
  const gone = read.filter((r): r is string => typeof r === 'string')
  rows.sort((a, b) => Number(b.isLocal) - Number(a.isLocal) || a.cwd.localeCompare(b.cwd) || nameOf(a.id, a).localeCompare(nameOf(b.id, b)))
  rows.forEach((row, i) => (row.n = i + 1))
  return { rows, gone }
}

// The favorites whose name, note or folder contains the text, case ignored and accents compared in one Unicode form.
export function filtered(rows: Row[], text: string) {
  const needle = text.normalize('NFC').toLowerCase()
  return rows.filter((row) => [nameOf(row.id, row), row.note ?? '', row.cwd].some((field) => field.normalize('NFC').toLowerCase().includes(needle)))
}

// The list as text, for where no pane opens: the Desktop app, VS Code, or no app at all (claude -p).
export function listText({ rows, gone }: Listing, surface: RenderSurface | null) {
  // Grouped by project as the pane is; a blank line after each heading keeps a Markdown renderer from joining it to the list.
  // A bullet, not "1.": a Markdown ordered list may renumber from its first item, so a filtered list could show 1 and 2 for favorites 1 and 3.
  const groups: string[] = []
  for (const [i, row] of rows.entries()) {
    const line = '- ' + row.n + ': ' + nameOf(row.id, row) + noteOf(row) + marks(row)
    if (i > 0 && rows[i - 1]!.cwd === row.cwd) groups[groups.length - 1] += '\n' + line
    else groups.push(printable(projectName(row.cwd)) + (row.isLocal ? '  (this project)' : '') + '  ·  ' + printable(row.cwd) + '\n\n' + line)
  }
  const notes = [...(gone.length ? [goneNote(gone)] : []), ...(rows.some((r) => r.daysLeft !== undefined) ? [KEEP_HINT] : [])]
  const how = surface === 'desktop' ? 'Open one with /favs <number>, or filter the list with /favs <text>.' : 'Get the command that opens one in a terminal with /favs <number>, or filter the list with /favs <text>.' + (surface ? ' In this app, open sessions from its session list.' : '')
  // Claude Code puts the plugin's name before a command's text, so a heading takes that line and the list starts on its own.
  return ['Favorite sessions:', ...groups, ...notes, how].join('\n\n')
}
