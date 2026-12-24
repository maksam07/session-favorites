// Session Favorites: /fav and /unfav mark a Claude Code session as a favorite, /favs lists and opens favorites.
// A favorite's name starts with "* ", so typing * in the /resume picker lists the favorites.
import type { Register } from 'claude-code'
import { sessionTitle } from './transcript'
import { NOTE_MAX, PREFIX, current, followMove, getFavorite, nameOf, printable, rename, sync, unfavorite, updateFavorite, withPrefix, withoutPrefix } from './favorites'
import { filtered, goneNote, listText, noMatch, ordered } from './listing'
import { pick } from './opening'
import type { Where } from './opening'
import { closePane, registerPane, showPane } from './pane'

const noSuchNumber = (arg: string) => 'There is no favorite number ' + arg + '. Run /favs to see the list.'

export const register: Register = (on, options) => {
  const closesCurrent = options.close_current !== false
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
    closePane($)
    // /clear names no session and brings no messages; /branch brings the messages it copies.
    const isCleared = e.id === undefined && !e.messages?.length
    $.clock.after(500, () => sync($, isCleared))
    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (!e.agentId) $.clock.after(0, () => followMove($))
    return result
  })

  // The session may end before its next turn, which would leave the favorite pointing at a file that /cd moved away.
  on('command.run', { command: 'cd' }, async ($, e, next) => {
    const result = await next(e)
    $.clock.after(0, () => followMove($))
    closePane($)
    return result
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'fav' }, async ($, e) => {
    try {
      const s = await current($)
      if (!s.path) return { text: 'This session is not saved to disk, so it cannot be a favorite.' }
      const fav = await getFavorite($, s.id)
      // Cut by code point: a cut by UTF-16 unit can split an emoji and store half of it.
      const note = Array.from(e.args.trim()).slice(0, NOTE_MAX).join('') || fav?.note
      const title = (await sessionTitle($, s.path)) || fav?.title
      await $.store.set(s.id, { path: s.path, cwd: await $.session.root(), title: title ? withPrefix(title) : '', ...(note ? { note } : {}) })
      closePane($)
      const saved = note ? ' Note: ' + note : ''
      if (!title) return { text: 'Added to favorites.' + saved + ' The session has no name yet: name it with /rename <name> and the "* " prefix is added.' }
      if (!title.startsWith(PREFIX)) rename($, s.id, withPrefix(title))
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
        const { rows, gone } = /^\d+$/.test(arg) ? await ordered($) : { rows: [], gone: [] }
        const lead = gone.length ? goneNote(gone) + '\n\n' : ''
        const row = rows.find((r) => r.n === Number(arg))
        if (!row) return { text: lead + noSuchNumber(arg) }
        if (!row.isHere) {
          const name = nameOf(row)
          // Numbers move after the last /favs, so the question names the favorite this one means now.
          let answer: string
          try {
            answer = await $.ui.ask('Remove "' + name + '" (' + printable(row.cwd) + ') from favorites?', { header: 'Unfavorite', options: ['Remove', 'Keep'] })
          } catch (err) {
            return { text: 'Nothing removed: removing a favorite by number needs a yes in a dialog, and none could be shown or it was closed (' + String(err) + ').' }
          }
          if (answer !== 'Remove') return { text: 'Kept ' + name + ' in favorites.' }
          await unfavorite($, row.id)
          closePane($)
          return { text: 'Removed ' + name + ' from favorites. Its "* " prefix goes away when you next open it.' }
        }
      }
      const { wasFavorite, starred } = await unfavorite($, s.id)
      closePane($)
      return { text: wasFavorite ? 'Removed from favorites.' : 'This session is not a favorite.' + (starred ? ' Its "* " prefix is removed.' : '') }
    } catch (err) {
      return { text: String(err) }
    }
  })

  on('command.run', { command: 'favs' }, async ($, e) => {
    try {
      const { rows, gone } = await ordered($)
      const lead = gone.length ? goneNote(gone) + '\n\n' : ''
      if (rows.length === 0) return { text: lead + 'No favorites yet. Mark a session with /fav.' }
      const arg = e.args.trim()
      const surfaces = await $.session.surfaces()
      // The Desktop app and VS Code swap the conversation themselves; a session a terminal runs lets the mod do it, even while a phone also shows it.
      const canSwap = surfaces.includes('terminal')
      const where: Where = { canSwap, atDesk: e.origin?.kind === 'composer', surface: canSwap ? 'terminal' : surfaces[0] ?? null, platform: (await current($)).platform, closesCurrent }
      if (/^\d+$/.test(arg)) {
        const row = rows.find((r) => r.n === Number(arg))
        return { text: lead + (row ? await pick($, row, where) : noSuchNumber(arg)) }
      }
      const found = filtered(rows, arg)
      if (found.length === 0) return { text: lead + noMatch(arg) }
      if (arg && found.length === 1) return { text: lead + (await pick($, found[0]!, where)) }
      // A pane pays off where a pick can open the session; VS Code and claude -p get the text.
      if ((canSwap || where.surface === 'desktop') && (await showPane($, { rows, gone }, arg))) return {}
      // The list is shown to the person only: it names every project's folders and notes, which the model has no use for.
      return { text: listText({ rows: found, gone }, where.surface), isTextDisplayOnly: true }
    } catch (err) {
      return { text: String(err) }
    }
  })

  registerPane(on, closesCurrent)

  // Typed or run by another plugin; this mod's own renames pass untouched.
  on('command.run', { command: 'rename' }, async ($, e, next) => {
    if (e.origin?.kind === 'plugin' && e.origin.name === 'session-favorites') return next(e)
    const id = await $.session.id()
    const fav = await getFavorite($, id)
    const name = e.args.trim()
    if (!fav) return name.startsWith(PREFIX) ? next({ ...e, args: withoutPrefix(name) }) : next(e)
    // An empty /rename would generate a name, and the prefix could not be added to it.
    if (!name) return { text: 'This session is a favorite: give the name explicitly, /rename <name>.' }
    const result = await next({ ...e, args: withPrefix(name) })
    await updateFavorite($, id, { title: withPrefix(name) })
    closePane($)
    return result
  }).catch(($, e, next) => next(e))
}
