// The /favs pane: what it shows, its search, its drawing, and opening or removing a favorite from it.
import type { EngineInterface as Api, On, RenderSurface } from 'claude-code'
import { current, nameOf, printable, unfavorite } from './favorites'
import { KEEP_HINT, filtered, goneNote, headingOf, labelOf, noMatch, numbered } from './listing'
import type { Listing, Row } from './listing'
import { pick } from './opening'

const PANE = 'session-favorites'
// rows holds every favorite, since a removal numbers them all anew, and text is what /favs <text> narrowed the pane to.
// A reload of the plugin (an update, a /config change) resets this while the pane stays open: isFilled tells that apart from a list emptied by removals.
let pane: Listing & { text: string; isFilled: boolean } = { rows: [], gone: [], text: '', isFilled: false }
let query = ''
let focused: string | undefined
// The favorite whose removal was asked once and waits for the second ask, until expiry ends the wait.
let armed: string | undefined
let expiry: { cancel: () => void } | undefined
// Set while a picked favorite opens, which can take seconds: a second press would open it twice.
let isOpening = false
const ARM_MS = 10_000

// For whatever makes the list or its marks (this session, this project) stale.
export function closePane($: Api) {
  $.clock.after(0, () => $.ui.close({ id: PANE }).catch(() => {}))
}

// Says whether an app shows the pane.
export async function showPane($: Api, listing: Listing, text: string) {
  pane = { ...listing, text, isFilled: true }
  query = ''
  focused = undefined
  armed = undefined
  // A pane left open by an earlier /favs keeps its old drawing until it is asked to draw again.
  $.ui.invalidate('ui.render')
  const opened = await $.ui.open({ id: PANE, title: 'Favorites', focus: true, closeOnEscape: true })
  if (opened.isPlaced) return true
  // Left open, a pane nobody can see would wait for a surface.
  await $.ui.close({ id: PANE })
  return false
}

async function openFromPane($: Api, row: Row, surface: RenderSurface, closesCurrent: boolean) {
  if (isOpening) return
  isOpening = true
  try {
    const canSwap = (await $.session.surfaces()).includes('terminal')
    const message = await pick($, row, { canSwap, atDesk: surface === 'terminal', surface, platform: (await current($)).platform, closesCurrent })
    await $.ui.close({ id: PANE })
    if (!row.isLocal || !canSwap || !row.isSaved) $.ui.toast(message)
  } finally {
    isOpening = false
  }
}

async function removeFromPane($: Api, row: Row) {
  try {
    await unfavorite($, row.id)
    pane = { ...pane, rows: numbered(pane.rows.filter((r) => r.id !== row.id)) }
    $.ui.invalidate('ui.render')
    $.ui.toast('Removed ' + nameOf(row) + ' from favorites.')
  } catch (err) {
    $.ui.log('could not remove ' + nameOf(row) + ': ' + String(err))
  }
}

// The first ask arms the favorite, the next one in a row removes it.
function askRemove($: Api, row: Row) {
  expiry?.cancel()
  if (armed !== row.id) {
    armed = row.id
    $.ui.invalidate('ui.render')
    // A second ask much later asks again rather than removing.
    expiry = $.clock.after(ARM_MS, () => {
      armed = undefined
      $.ui.invalidate('ui.render')
    })
    return
  }
  armed = undefined
  // A key hook gets 50 ms, so the removal runs on a timer.
  $.clock.after(0, () => removeFromPane($, row))
}

export function registerPane(on: On, closesCurrent: boolean) {
  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const dim = (text: string) => Text({ dimColor: true, children: [text] })
    const blank = () => Text({ children: [' '] })
    const byKey = e.surface === 'terminal'
    if (!pane.isFilled) return Box({ flexDirection: 'column', children: [dim('The plugin reloaded since this list was drawn. Run /favs again. Esc: close')] })
    const children = []
    if (pane.gone.length) children.push(dim(goneNote(pane.gone)), blank())
    const listed = filtered(pane.rows, pane.text)
    const shown = filtered(listed, query)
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
        // A number opens that favorite even when the filter hides it; other text, or a number no favorite has, the first favorite shown.
        onSubmit: async (value, press) => {
          const first = pane.rows.find((r) => String(r.n) === value.trim()) ?? filtered(listed, value).find((r) => !r.isHere)
          if (first && !first.isHere) await openFromPane($, first, press.surface, closesCurrent)
        },
      }),
      blank(),
    )
    if (listed.length === 0) children.push(dim('No favorites left in this list.'))
    else if (shown.length === 0) children.push(dim(noMatch(query)))
    let group: string | undefined
    for (const row of shown) {
      if (row.cwd !== group) {
        if (group !== undefined) children.push(blank())
        children.push(Text({ bold: true, wrap: 'truncate', children: [headingOf(row)] }))
        // Folders of one parent differ at their tail, so a narrow pane cuts the start (Desktop and VS Code always cut the end).
        children.push(Text({ dimColor: true, wrap: 'truncate-start', children: [printable(row.cwd)] }))
        group = row.cwd
      }
      const open = Button({
        key: 'fav-' + row.id,
        // A plain Button shows its number only through a hotkey, and hotkeys stop at 9.
        label: (row.n > 9 ? row.n + ': ' : '') + labelOf(row) + (byKey && armed === row.id ? '  · Delete again to remove' : ''),
        plain: true,
        ...(row.n <= 9 ? { hotkey: String(row.n) } : {}),
        onPress: (press) => (row.isHere ? $.ui.toast('That is this session.') : openFromPane($, row, press.surface, closesCurrent)),
      })
      if (byKey) children.push(open)
      else children.push(Box({ flexDirection: 'row', gap: 2, children: [open, Button({ key: 'unfav-' + row.id, label: armed === row.id ? 'press again to remove' : 'remove', plain: true, onPress: () => askRemove($, row) })] }))
    }
    children.push(blank())
    if (listed.some((r) => r.daysLeft !== undefined)) children.push(dim(KEEP_HINT))
    children.push(dim('Type to search, or a number and Enter · ' + (byKey ? 'arrows to the list, where 1-9 open at once · Delete twice: remove' : 'click to open') + ' · Esc: close'))
    return Box({ flexDirection: 'column', children })
  }).catch(($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    // A pane has no drawing of its own to fall back to: without this it would open blank.
    return $.ui.resolve(e).Text({ dimColor: true, children: ['The favorites could not be drawn here. Close this pane with Esc.'] })
  })

  // Tells the Delete key below which favorite is selected.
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

  // In the search these keys edit the text as usual.
  on('ui.key', { component: 'Pane', requestId: PANE, key: ['delete', 'backspace'] }, async ($, e, next) => {
    const row = pane.rows.find((r) => 'fav-' + r.id === focused)
    if (!row) return next(e)
    askRemove($, row)
    return {}
  }).catch(($, e, next) => next(e))
}
