// The favorites as /favs lists them: ordered and numbered, filtered by text, and written out as text.
import type { EngineInterface as Api, RenderSurface } from 'claude-code'
import { folderOf, relocated, seen, sessionFacts } from './transcript'
import { current, dropFavorite, favorites, nameOf, printable, updateFavorite } from './favorites'
import type { Favorite } from './favorites'

const DAY_MS = 24 * 60 * 60 * 1000
const WARN_DAYS = 7

// Claude Code deletes a transcript once its file time is older than cleanupPeriodDays, 30 unless set.
// One that Claude Desktop wrote to last is kept at any age, or with desktopSessionCleanupPeriodDays until it is older than both; under a managed cleanupPeriodDays or the HIPAA rules cleanupPeriodDays counts alone.
async function cleanupDays($: Api) {
  const { cleanupPeriodDays, desktopSessionCleanupPeriodDays } = await $.settings.read()
  const isSet = (days: unknown): days is number => typeof days === 'number' && days > 0
  const days = isSet(cleanupPeriodDays) ? cleanupPeriodDays : 30
  if ((await $.session.info()).dataRules?.includes('hipaa') || isSet((await $.settings.read({ source: 'policy' })).cleanupPeriodDays)) return { days, desktopDays: days }
  return { days, desktopDays: isSet(desktopSessionCleanupPeriodDays) ? Math.max(days, desktopSessionCleanupPeriodDays) : Infinity }
}

// n is the /favs number, kept when a filter shows fewer; daysLeft is set only within WARN_DAYS of the cleanup.
// last is when the last message was said, 0 when not known; isSaved is false while the transcript is not on disk.
export type Row = Favorite & { id: string; n: number; isHere: boolean; isLocal: boolean; isSaved: boolean; last: number; daysLeft?: number }
export type Listing = { rows: Row[]; gone: string[] }

// In digits only, since month names would come in the language of the computer's region.
// Date and time are formatted apart, since together many regions put a comma between them.
export const dateText = (ms: number) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' }) + ' ' + new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

const projectName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd
const cleanupMark = (days: number) => (days <= 0 ? '  (deleted at the next cleanup)' : '  (cleanup in ' + days + (days === 1 ? ' day)' : ' days)'))
const marks = (row: Row) => (row.isHere ? '  (this session)' : '') + (row.daysLeft === undefined ? '' : cleanupMark(row.daysLeft))
export const labelOf = (row: Row) => nameOf(row) + (row.last ? '  · ' + dateText(row.last) : '') + (row.note ? '  · ' + printable(row.note) : '') + marks(row)
export const headingOf = (row: Row) => printable(projectName(row.cwd)) + (row.isLocal ? '  (this project)' : '')
export const noMatch = (text: string) => 'No favorite has "' + printable(text) + '" in its name, note or folder.'
export const goneNote = (gone: string[]) => 'Removed from favorites, their sessions were deleted: ' + gone.join(', ')
export const KEEP_HINT = 'A session the cleanup reaches is deleted; send a message in it to keep it longer.'

// This project first, then the project with the newest message, each project's favorites newest first.
// This session leads its project whatever its date: its next answer would put it there and move the numbers of the others.
export function numbered(rows: Row[]): Row[] {
  const newest = new Map<string, number>()
  for (const { cwd, last } of rows) newest.set(cwd, Math.max(newest.get(cwd) ?? 0, last))
  const sorted = [...rows].sort((a, b) => Number(b.isLocal) - Number(a.isLocal) || newest.get(b.cwd)! - newest.get(a.cwd)! || a.cwd.localeCompare(b.cwd) || Number(b.isHere) - Number(a.isHere) || b.last - a.last || nameOf(a).localeCompare(nameOf(b)))
  return sorted.map((row, i) => ({ ...row, n: i + 1 }))
}

// Like /resume, it does not list a session whose transcript is gone: that one leaves the favorites and is named in gone.
export async function ordered($: Api): Promise<Listing> {
  const s = await current($)
  const { days, desktopDays } = await cleanupDays($)
  const read = await Promise.all((await favorites($)).map(async ({ id, ...fav }): Promise<Row | string | undefined> => {
    const stored = id === s.id && s.path ? s.path : fav.path
    // The projects folder in use comes first: after Claude Code's folder was copied, the stored path still leads to the old copy.
    let path = relocated(stored, s.path)
    let file = await seen($, path)
    if (!file && path !== stored) {
      path = stored
      file = await seen($, path)
    }
    const isSaved = file !== undefined
    // The transcript may not be written yet when /fav is the first command of its session: this one, or another with no name.
    if (!file && (id === s.id || !fav.title)) file = { mtimeMs: Date.now() }
    // A store that takes no write now (locked too long, a full disk) must not keep the list from showing.
    if (!file) return (await dropFavorite($, id, fav.path).catch(() => false)) ? nameOf({ id, ...fav }) : undefined
    const facts = await sessionFacts($, path, file)
    const title = facts.title || fav.title
    if (title !== fav.title || path !== fav.path) await updateFavorite($, id, { ...(path !== fav.path ? { path } : {}), title }).catch((err) => $.ui.log('could not store the name of ' + title + ': ' + String(err)))
    const keepMs = (facts.isDesktop ? desktopDays : days) * DAY_MS
    const daysLeft = Math.ceil((file.mtimeMs + keepMs - Date.now()) / DAY_MS)
    return { ...fav, path, title, id, n: 0, isHere: id === s.id, isLocal: folderOf(path) === folderOf(s.path), isSaved, last: facts.last, ...(daysLeft <= WARN_DAYS ? { daysLeft } : {}) }
  }))
  return { rows: numbered(read.filter((r) => typeof r === 'object')), gone: read.filter((r) => typeof r === 'string') }
}

// NFC, so that an accent stored as a character of its own matches a typed one.
export function filtered(rows: Row[], text: string) {
  const needle = text.trim().normalize('NFC').toLowerCase()
  return rows.filter((row) => [nameOf(row), row.note ?? '', row.cwd].some((field) => field.normalize('NFC').toLowerCase().includes(needle)))
}

// For where no pane opens: VS Code, claude -p, or an app that refused it.
export function listText({ rows, gone }: Listing, surface: RenderSurface | null) {
  // An app may render the text as Markdown: the blank line keeps a heading out of its list, and "1." in place of a bullet would be renumbered from the first item.
  const groups: string[] = []
  for (const [i, row] of rows.entries()) {
    const line = '- ' + row.n + ': ' + labelOf(row)
    if (i > 0 && rows[i - 1]!.cwd === row.cwd) groups[groups.length - 1] += '\n' + line
    else groups.push(headingOf(row) + '  ·  ' + printable(row.cwd) + '\n\n' + line)
  }
  const how = surface === 'desktop' ? 'Open one with /favs <number>, or filter the list with /favs <text>.' : 'Get the command that opens one in a terminal with /favs <number>, or filter the list with /favs <text>.' + (surface ? ' In this app, open sessions from its session list.' : '')
  // Claude Code puts the plugin's name before a command's text, so a heading takes that line.
  return ['Favorite sessions:', ...groups, gone.length ? goneNote(gone) : '', rows.some((r) => r.daysLeft !== undefined) ? KEEP_HINT : '', how].filter(Boolean).join('\n\n')
}
