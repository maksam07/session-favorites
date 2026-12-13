// Session Favorites: /fav and /unfav mark a Claude Code session as a favorite, /favs lists and opens favorites.
// A favorite's name starts with "* ", so typing * in the /resume picker lists the favorites.
import type { EngineInterface as Api, Register, RenderSurface } from 'claude-code'
import { sessionTitle } from './transcript'
import { NOTE_MAX, PREFIX, current, followMove, getFavorite, nameOf, printable, rename, sync, unfavorite, withPrefix, withoutPrefix } from './favorites'
import { KEEP_HINT, filtered, goneNote, listText, marks, noteOf, ordered, projectName } from './listing'
import type { Listing, Row } from './listing'
import { pick } from './opening'
import type { Where } from './opening'

const PANE = 'session-favorites'
// What the open /favs pane shows; filled by the command, read by the pane's ui.render hook.
// The list lives in this module, so a reload of the plugin (an update, a /config change) empties it while the pane stays open: isFilled tells that apart from a list emptied by removals.
let pane: Listing & { isFilled: boolean } = { rows: [], gone: [], isFilled: false }
// The pane's search text; the key of the element holding the pane's focus ring; the favorite whose removal was asked once and waits for the second ask.
let query = ''
let focused: string | undefined
let armed: string | undefined
// How long a first ask to remove a favorite waits for the second.
const ARM_MS = 10_000
// Closes the /favs pane, whose list a typed /fav or /unfav, or /cd, has made stale.
const closePane = ($: Api) => $.clock.after(0, () => $.ui.close({ id: PANE }).catch(() => {}))
const noSuchNumber = (arg: string) => 'There is no favorite number ' + arg + '. Run /favs to see the list.'

// A favorite picked in the pane: by a press, a hotkey, or Enter in the search.
// In the Desktop app only the app switches the conversation, so a favorite of this project opens through its link there too.
async function openFromPane($: Api, row: Row, surface: RenderSurface, closesCurrent: boolean) {
  const canSwap = (await $.session.surfaces()).includes('terminal')
  const message = await pick($, row, { canSwap, atDesk: surface === 'terminal', surface, platform: (await current($)).platform, closesCurrent })
  await $.ui.close({ id: PANE })
  if (!row.isLocal || !canSwap) $.ui.toast(message)
}

// Removes a favorite from the open pane, asked twice by the Delete key in a terminal or by its remove button elsewhere.
async function removeFromPane($: Api, row: Row) {
  try {
    await unfavorite($, row.id)
    pane = { ...pane, rows: pane.rows.filter((r) => r.id !== row.id) }
    $.ui.invalidate('ui.render')
    $.ui.toast('Removed ' + nameOf(row.id, row) + ' from favorites.')
  } catch (err) {
    $.ui.log('could not remove ' + nameOf(row.id, row) + ': ' + String(err))
  }
}

// Asks to remove a favorite from the pane: the first ask arms it, the next one in a row removes it.
function askRemove($: Api, row: Row) {
  if (armed !== row.id) {
    armed = row.id
    $.ui.invalidate('ui.render')
    // A first ask left waiting expires, so a second one much later asks again rather than removing.
    $.clock.after(ARM_MS, () => {
      if (armed !== row.id) return
      armed = undefined
      $.ui.invalidate('ui.render')
    })
    return
  }
  armed = undefined
  // A key hook gets 50 ms, so the removal runs on a timer.
  $.clock.after(0, () => removeFromPane($, row))
}

export const register: Register = (on, options) => {
  // The close_current option, passed to each pick.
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

  // /cd moves the transcript at once, and the session may end before any turn runs, which would leave the favorite pointing at a file that is gone.
  on('command.run', { command: 'cd' }, async ($, e, next) => {
    const result = await next(e)
    $.clock.after(0, () => followMove($))
    // The pane's marks (this project) belong to the project it was opened in.
    closePane($)
    return result
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'fav' }, async ($, e) => {
    try {
      const s = await current($)
      if (!s.path) return { text: 'This session is not saved to disk, so it cannot be a favorite.' }
      // Cut by code point: a cut by UTF-16 unit can split an emoji and store half of it.
      const note = Array.from(e.args.trim()).slice(0, NOTE_MAX).join('') || (await getFavorite($, s.id))?.note
      const title = await sessionTitle($, s.path)
      await $.store.set(s.id, { path: s.path, cwd: await $.session.root(), title: title ? withPrefix(title) : '', ...(note ? { note } : {}) })
      const saved = note ? ' Note: ' + note : ''
      if (!title) return { text: 'Added to favorites.' + saved + ' The session has no name yet: name it with /rename <name> and the "* " prefix is added.' }
      if (!title.startsWith(PREFIX)) rename($, withPrefix(title))
      closePane($)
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
          const name = nameOf(row.id, row)
          // Numbers move when the list changes after the last /favs, so the person sees which favorite the number means now before it goes.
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
      let listing = await ordered($)
      const { rows, gone } = listing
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
      if (arg) {
        const found = filtered(rows, arg)
        if (found.length === 0) return { text: lead + 'No favorite has "' + arg + '" in its name, note or folder.' }
        if (found.length === 1) return { text: lead + (await pick($, found[0]!, where)) }
        listing = { rows: found, gone }
      }
      // The list is shown to the person only: it names every project's folders and notes, which the model has no use for.
      const asText = { text: listText(listing, where.surface), isTextDisplayOnly: true as const }
      // A pane pays off where a pick opens the session: in a terminal in place, in the Desktop app through its link; VS Code and claude -p get the text.
      if (!canSwap && where.surface !== 'desktop') return asText
      pane = { ...listing, isFilled: true }
      query = ''
      focused = undefined
      armed = undefined
      // A pane left open by an earlier /favs keeps its old drawing until it is asked to draw again.
      $.ui.invalidate('ui.render')
      const opened = await $.ui.open({ id: PANE, title: 'Favorites', focus: true, closeOnEscape: true })
      if (opened.isPlaced) return {}
      // An open pane nobody can see would wait for a surface; the text shows the list now instead.
      await $.ui.close({ id: PANE })
      return asText
    } catch (err) {
      return { text: String(err) }
    }
  })

  // The /favs pane: one group per project with a bold name and a dim folder, one button per favorite.
  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const children = []
    if (!pane.isFilled) return Box({ flexDirection: 'column', children: [Text({ dimColor: true, children: ['The plugin reloaded since this list was drawn. Run /favs again. Esc: close'] })] })
    if (pane.gone.length) children.push(Text({ dimColor: true, children: [goneNote(pane.gone)] }), Text({ children: [' '] }))
    // Typing filters at once, by name, note or folder as /favs <text> does; the numbers stay those of the whole list.
    const shown = query ? filtered(pane.rows, query) : pane.rows
    children.push(
      Input({
        key: 'search',
        placeholder: 'Search by name, note or folder, or type a number',
        value: query,
        submitLabel: 'open first',
        autoFocus: true,
        onInput: (value) => {
          query = value
          armed = undefined
          $.ui.invalidate('ui.render')
        },
        // Enter opens the favorite with that number, as /favs <number> does, which reaches 10 and up too; after other text, the first favorite shown.
        onSubmit: async (value, press) => {
          const first = /^\d+$/.test(value.trim()) ? pane.rows.find((r) => r.n === Number(value.trim())) : (value ? filtered(pane.rows, value) : pane.rows).find((r) => !r.isHere)
          if (first && !first.isHere) await openFromPane($, first, press.surface, closesCurrent)
        },
      }),
      Text({ children: [' '] }),
    )
    if (pane.rows.length === 0) children.push(Text({ dimColor: true, children: ['No favorites left.'] }))
    else if (shown.length === 0) children.push(Text({ dimColor: true, children: ['No favorite has "' + printable(query) + '" in its name, note or folder.'] }))
    let group: string | undefined
    for (const row of shown) {
      if (row.cwd !== group) {
        if (group !== undefined) children.push(Text({ children: [' '] }))
        children.push(Text({ bold: true, wrap: 'truncate', children: [printable(projectName(row.cwd)) + (row.isLocal ? '  (this project)' : '')] }))
        // Folders of one parent differ at their tail, so a narrow pane cuts the start (Desktop and VS Code always cut the end).
        children.push(Text({ dimColor: true, wrap: 'truncate-start', children: [printable(row.cwd)] }))
        group = row.cwd
      }
      const label = nameOf(row.id, row) + noteOf(row) + marks(row)
      const byKey = e.surface === 'terminal'
      const open = Button({
        key: 'fav-' + row.id,
        // A plain Button shows its number only through a hotkey, and hotkeys stop at 9.
        label: (row.n > 9 ? row.n + ': ' : '') + label + (byKey && armed === row.id ? '  · Delete again to remove' : ''),
        plain: true,
        ...(row.n <= 9 ? { hotkey: String(row.n) } : {}),
        onPress: (press) => (row.isHere ? $.ui.toast('That is this session.') : openFromPane($, row, press.surface, closesCurrent)),
      })
      if (byKey) {
        children.push(open)
        continue
      }
      // The first press arms the button and the second removes, so one stray press removes nothing.
      const remove = Button({
        key: 'unfav-' + row.id,
        label: armed === row.id ? 'press again to remove' : 'remove',
        plain: true,
        onPress: () => askRemove($, row),
      })
      children.push(Box({ flexDirection: 'row', gap: 2, children: [open, remove] }))
    }
    children.push(Text({ children: [' '] }))
    if (pane.rows.some((r) => r.daysLeft !== undefined)) children.push(Text({ dimColor: true, children: [KEEP_HINT] }))
    const how = e.surface === 'terminal' ? 'Type to search, or a number and Enter · arrows to the list, where a number opens · Delete twice: remove' : 'Type to search, or a number and Enter · click to open'
    children.push(Text({ dimColor: true, children: [how + ' · Esc: close'] }))
    return Box({ flexDirection: 'column', children })
  }).catch(($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    // A pane has no drawing of its own to fall back to: without this it would open blank.
    return $.ui.resolve(e).Text({ dimColor: true, children: ['The favorites could not be drawn here. Close this pane with Esc.'] })
  })

  // Which element holds the pane's focus ring, for the Delete key; moving off an armed favorite disarms it.
  on('ui.focus', async ($, e, next) => {
    if (e.requestId === PANE) {
      focused = e.element
      if (armed && focused !== 'fav-' + armed && focused !== 'unfav-' + armed) {
        armed = undefined
        $.ui.invalidate('ui.render')
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // Delete (or Backspace) on a selected favorite asks to remove it, and a second one removes it; in the search it edits the text as usual.
  on('ui.key', { component: 'Pane', requestId: PANE, key: ['delete', 'backspace'] }, async ($, e, next) => {
    const row = focused?.startsWith('fav-') ? pane.rows.find((r) => 'fav-' + r.id === focused) : undefined
    if (!row) return next(e)
    askRemove($, row)
    return {}
  }).catch(($, e, next) => next(e))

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
