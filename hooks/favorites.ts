// The favorites store and the "* " prefix: one store key per favorite session, and the prefix kept on its name.
import type { EngineInterface as Api } from 'claude-code'
import { sessionTitle } from './transcript'

export type Favorite = { path: string; title: string; cwd: string; note?: string }

export const PREFIX = '* '

export const NOTE_MAX = 200

export const withPrefix = (title: string) => (title.startsWith(PREFIX) ? title : PREFIX + title)
export const withoutPrefix = (title: string) => title.replace(/^(\* )+/, '')
// A pane refuses a whole tree over one control character, so text from outside drops them, and line breaks and tabs become a space.
export const printable = (text: string) => text.replace(/[\t\n\r]+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
export const nameOf = (fav: Favorite & { id: string }) => printable(withoutPrefix(fav.title)) || fav.id.slice(0, 8)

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

// What stays under the id of a removed favorite, so that its session drops the prefix when next opened.
export const REMOVED = { removed: true }
const isRemoved = (value: unknown) => (value as { removed?: unknown } | undefined)?.removed === true

export async function getFavorite($: Api, id: string) {
  return asFavorite(await $.store.get(id))
}

// All sessions share the store, and another one may have saved a note or removed the favorite since the caller read it: the write lands only on the version just read, else it is tried again.
export async function updateFavorite($: Api, id: string, change: Partial<Favorite>) {
  for (;;) {
    const { value, version } = await $.store.get(id, { isVersioned: true })
    const fav = asFavorite(value)
    if (!fav || (await $.store.set(id, { ...fav, ...change }, { ifVersion: version })).isSet) return
  }
}

// Says whether it dropped the favorite: one that another session moved or removed since the caller read it stays as it is.
export async function dropFavorite($: Api, id: string, path: string) {
  const { value, version } = await $.store.get(id, { isVersioned: true })
  return asFavorite(value)?.path === path && (await $.store.delete(id, { ifVersion: version })).isDeleted
}

// A key that is not a session id is skipped, since ids go into command lines.
export async function favorites($: Api) {
  const ids = (await $.store.keys()).filter((id) => /^[\w-]+$/.test(id))
  const values = await Promise.all(ids.map((id) => $.store.get(id)))
  return ids.flatMap((id, i) => {
    const fav = asFavorite(values[i])
    return fav ? [{ id, ...fav }] : []
  })
}

// The engine refuses $.command.run inside a command.run hook and swaps conversations only between turns, so such a call runs once the hook has returned.
export function later($: Api, run: () => Promise<unknown>, failure: (err: string) => string) {
  $.clock.after(0, () => run().catch((err) => $.ui.log(failure(String(err)))))
}

// Another session may have taken this one's place by the time the timer runs.
export function rename($: Api, id: string, name: string) {
  later($, async () => (await $.session.id()) === id && $.command.run({ command: 'rename', args: name }), (err) => 'rename failed: ' + err)
}

// Only the open session can be renamed; another one drops its prefix when next opened, by the marker.
// The open session gets the marker too: if its rename never runs (refused, or the session ends first), the next open would adopt it again.
export async function unfavorite($: Api, id: string) {
  const s = await current($)
  const wasFavorite = (await getFavorite($, id)) !== undefined
  const title = id === s.id && s.path ? await sessionTitle($, s.path) : ''
  const starred = title.startsWith(PREFIX)
  if (wasFavorite || starred) await $.store.set(id, REMOVED)
  if (starred) rename($, id, withoutPrefix(title))
  return { wasFavorite, starred }
}

// Also catches up with a rename in the /resume picker (Ctrl+R), which raises no event.
// A starred session the store does not list becomes a favorite: after a reinstall or under another plugin id the store is empty, and the prefix is the only record left.
// It loses the prefix instead when it holds the removed marker, or when /clear started it, since Claude Code carries the old session's name over.
export async function sync($: Api, isCleared = false) {
  try {
    const s = await current($)
    if (!s.path) return
    // Read before the name, so a /fav typed meanwhile wins over the writes below.
    const { value, version } = await $.store.get(s.id, { isVersioned: true })
    const fav = asFavorite(value)
    const title = await sessionTitle($, s.path)
    if (fav) await updateFavorite($, s.id, { path: s.path, cwd: await $.session.root(), ...(title ? { title: withPrefix(title) } : {}) })
    if (!title) return
    const starred = title.startsWith(PREFIX)
    if (fav && !starred) rename($, s.id, withPrefix(title))
    else if (!fav && (isCleared || isRemoved(value))) {
      // The marker goes only once the prefix is off: the rename may never run, and the next open would then adopt the session again.
      if (isRemoved(value) && !starred) await $.store.delete(s.id, { ifVersion: version })
      if (starred && !(await getFavorite($, s.id))) rename($, s.id, withoutPrefix(title))
    } else if (!fav && starred) await $.store.set(s.id, { path: s.path, cwd: await $.session.root(), title }, { ifVersion: version })
  } catch (err) {
    $.ui.log(String(err))
  }
}

// /cd moves the transcript, and /favs would take a favorite with the old path for deleted.
export async function followMove($: Api) {
  try {
    const s = await current($)
    const fav = await getFavorite($, s.id)
    // Claude Code names a session only once it has a turn, and a favorite marked before that still needs the prefix.
    if (fav && (!fav.title || fav.path !== s.path)) await sync($)
  } catch (err) {
    $.ui.log(String(err))
  }
}
