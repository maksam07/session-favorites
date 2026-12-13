// The favorites store and the "* " prefix: one store key per favorite session, and the prefix kept on its name.
import type { EngineInterface as Api } from 'claude-code'
import { sessionTitle } from './transcript'

export type Favorite = { path: string; title: string; cwd: string; note?: string }

export const PREFIX = '* '

export const NOTE_MAX = 200

export const withPrefix = (title: string) => (title.startsWith(PREFIX) ? title : PREFIX + title)
export const withoutPrefix = (title: string) => (title.startsWith(PREFIX) ? title.slice(PREFIX.length) : title)
// A pane refuses a whole tree over one control character, so names and notes, which come from transcripts and arguments, drop them.
export const printable = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
export const nameOf = (id: string, fav: Favorite) => printable(withoutPrefix(fav.title)) || id.slice(0, 8)

export async function current($: Api) {
  const id = await $.session.id()
  const info = await $.session.info()
  return { id, path: info.transcriptPath, platform: info.platform }
}

function asFavorite(value: unknown): Favorite | undefined {
  const v = value as Partial<Favorite> | undefined
  if (!v || typeof v.path !== 'string' || !v.path) return undefined
  return { path: v.path, title: String(v.title ?? ''), cwd: String(v.cwd ?? ''), ...(typeof v.note === 'string' && v.note ? { note: v.note } : {}) }
}

// What /unfav <number> leaves under a session id it removed: no favorite, but the session drops its prefix when next opened.
export const REMOVED = { removed: true }
const isRemoved = (value: unknown) => (value as { removed?: unknown } | undefined)?.removed === true

// The store holds one key per favorite: the session id, with its transcript path, last known name, folder and the user's note.
export async function getFavorite($: Api, id: string) {
  return asFavorite(await $.store.get(id))
}

// A key that is not a session id is skipped: ids go into command lines, and only the person's own store file could hold another.
export async function favorites($: Api) {
  const ids = (await $.store.keys()).filter((id) => /^[\w-]+$/.test(id))
  const values = await Promise.all(ids.map((id) => $.store.get(id)))
  return ids.flatMap((id, i) => {
    const fav = asFavorite(values[i])
    return fav ? [{ id, ...fav }] : []
  })
}

// The engine refuses $.command.run inside a command.run hook, which would wait on itself, so the rename runs on a zero-delay timer once the hook returns.
export function rename($: Api, name: string) {
  $.clock.after(0, async () => {
    try {
      await $.command.run({ command: 'rename', args: name })
    } catch (err) {
      $.ui.log('rename failed: ' + String(err))
    }
  })
}

// Takes a session out of favorites, leaving the marker that takes its prefix off when it is next opened; this session also loses the prefix at once.
// The marker stays for this session too: if the rename never runs (refused, or the session ends first), the next open would otherwise adopt the starred session again.
// Says whether it was a favorite, and for this session whether its name had the prefix.
export async function unfavorite($: Api, id: string) {
  const s = await current($)
  const wasFavorite = (await getFavorite($, id)) !== undefined
  const title = id === s.id && s.path ? await sessionTitle($, s.path) : ''
  const starred = title.startsWith(PREFIX)
  if (wasFavorite || starred) await $.store.set(id, REMOVED)
  if (starred) rename($, withoutPrefix(title))
  return { wasFavorite, starred }
}

// A favorite keeps the prefix on its name; this runs when a session is opened, since a rename from the /resume picker (Ctrl+R) raises no event.
// A starred session the store does not list becomes a favorite: the store starts empty under another plugin id (--plugin-dir, another marketplace, a reinstall), and the prefix is then the only record left.
// Only a session that /unfav <number> removed from elsewhere loses the prefix here, by the marker it left.
export async function sync($: Api) {
  try {
    const s = await current($)
    if (!s.path) return
    const fav = await getFavorite($, s.id)
    const title = await sessionTitle($, s.path)
    if (fav) await $.store.set(s.id, { ...fav, path: s.path, cwd: await $.session.root(), title: title ? withPrefix(title) : fav.title })
    if (!title) return
    const starred = title.startsWith(PREFIX)
    if (fav && !starred) rename($, withPrefix(title))
    else if (!fav && isRemoved(await $.store.get(s.id))) {
      await $.store.delete(s.id)
      if (starred) rename($, withoutPrefix(title))
    } else if (!fav && starred) await $.store.set(s.id, { path: s.path, cwd: await $.session.root(), title })
  } catch (err) {
    $.ui.log(String(err))
  }
}

// The transcript moves with /cd, so after each turn a favorite's stored path follows it; /favs would otherwise take it for deleted.
export async function followMove($: Api) {
  try {
    const s = await current($)
    const fav = await getFavorite($, s.id)
    if (s.path && fav && fav.path !== s.path) await $.store.set(s.id, { ...fav, path: s.path, cwd: await $.session.root() })
  } catch (err) {
    $.ui.log(String(err))
  }
}
