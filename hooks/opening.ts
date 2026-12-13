// Opening a favorite: in place, in a new Windows Terminal tab or terminal window, in the Desktop app, or by a copied command.
import type { EngineInterface as Api, RenderSurface } from 'claude-code'
import { seen } from './transcript'
import { nameOf, printable } from './favorites'
import type { Favorite } from './favorites'
import type { Row } from './listing'

// Where a pick happens: whether a terminal runs the session, which app the user picked in, and the OS.
// atDesk: the pick was made at the terminal itself, not from a phone or the web over Remote Control, so a window opened on this computer has someone in front of it.
// closesCurrent: the close_current option, to end this session once a favorite has opened in another terminal tab or window.
export type Where = { canSwap: boolean; atDesk: boolean; surface: RenderSurface | null; platform: string | undefined; closesCurrent: boolean }

// claude --resume <id> finds a session from any folder, so the cd is left out when the project's folder is gone.
// On Windows it is written for PowerShell, the default shell of Windows Terminal and VS Code, whose 5.1 has no &&; elsewhere for a POSIX shell, where single quotes keep $ and ` literal.
function resumeCommand(id: string, fav: Favorite, hasFolder: boolean, platform: string | undefined) {
  if (!hasFolder) return 'claude --resume ' + id
  // PowerShell also reads the typographic single quotes as quotes, so each of them is doubled as well.
  if (platform === 'windows') return "Set-Location -LiteralPath '" + fav.cwd.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&') + "'; claude --resume " + id
  return "cd '" + fav.cwd.replace(/'/g, "'\\''") + "' && claude --resume " + id
}
// Documented: claude-cli://open starts Claude Code in a new terminal window, in cwd, with q typed into the prompt and never sent.
const terminalLink = (id: string, fav: Favorite, hasFolder: boolean) => 'claude-cli://open?' + (hasFolder ? 'cwd=' + encodeURIComponent(fav.cwd) + '&' : '') + 'q=' + encodeURIComponent('/resume ' + id)
// Not documented: the Claude Desktop app opens a Claude Code session with this link, found in the app by the oxsean/fav project.
const desktopLink = (id: string) => 'claude://resume?session=' + encodeURIComponent(id)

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
  // WT_SESSION is inherited, so VS Code started from Windows Terminal passes it to its own terminal, which is not a Windows Terminal tab.
  if (!(await $.env.get('WT_SESSION')) || (await $.env.get('TERM_PROGRAM')) === 'vscode') return false
  // Windows Terminal starts the command without a shell, which finds only claude.exe; cmd also finds the claude.cmd an npm install puts on PATH.
  // cmd looks in the current folder first, the favorite's here, so the variable stops it from running a claude.cmd a project ships.
  // Windows Terminal splits its command line at an unescaped ; even inside one argument, and a folder may hold one.
  const argv = ['wt.exe', '-w', '0', 'new-tab', ...(hasFolder ? ['-d', fav.cwd.replace(/;/g, '\\;')] : []), 'cmd', '/d', '/c', 'set NoDefaultCurrentDirectoryInExePath=1&& claude --resume ' + id]
  try {
    return (await $.process.run(argv, { timeoutMs: 15000 })).exitCode === 0
  } catch {
    return false
  }
}

// $.session.load swaps the conversation the way /resume does, between turns, so it also runs once the hook returns.
function open($: Api, id: string, fav: Favorite, platform: string | undefined) {
  $.clock.after(0, async () => {
    try {
      await $.session.load({ id })
    } catch (err) {
      $.ui.log('could not open it here (' + String(err) + '). In a shell, run: ' + resumeCommand(id, fav, true, platform))
    }
  })
}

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

// Opens a favorite: in place for one of this project in a terminal, in a new terminal window for another project, in the Desktop app there.
// Where none of that works, it copies the command that opens the favorite from a terminal, as /resume does for another project.
export async function pick($: Api, row: Row, where: Where) {
  if (row.isHere) return 'That is this session.'
  const name = nameOf(row.id, row)
  if (row.isLocal && where.canSwap) {
    open($, row.id, row, where.platform)
    return 'Opening ' + name + '.'
  }
  const hasFolder = (await seen($, row.cwd)) !== undefined
  const closing = where.closesCurrent ? ' Closing this session.' : ''
  if (where.canSwap && where.atDesk && where.platform === 'windows' && (await openTab($, row.id, row, hasFolder))) {
    if (where.closesCurrent) closeCurrent($)
    return 'Opened ' + name + ' in a new Windows Terminal tab.' + closing
  }
  if (where.canSwap && where.atDesk && (await openUrl($, where.platform, terminalLink(row.id, row, hasFolder)))) {
    if (where.closesCurrent) closeCurrent($)
    return 'Opened a new terminal' + (hasFolder ? ' in ' + printable(row.cwd) : '') + ' with /resume typed in: press Enter there to open ' + name + '.' + closing
  }
  if (where.surface === 'desktop' && (await openUrl($, where.platform, desktopLink(row.id)))) return 'Opening ' + name + ' in Claude Desktop.'
  const cmd = resumeCommand(row.id, row, hasFolder, where.platform)
  const copied = (await $.ui.copy(where.surface ? { text: cmd, surface: where.surface } : { text: cmd }).catch(() => ({ isCopied: false }))).isCopied
  const why = where.canSwap ? ' is in another project, so it opens from a shell. ' : ' opens from this app\'s session list, or from a terminal. '
  const folderNote = hasFolder ? '' : 'Its folder ' + printable(row.cwd) + ' is gone, so the command opens it from any folder. '
  return name + why + folderNote + (copied ? 'Copied to the clipboard: ' : 'Run: ') + cmd
}
