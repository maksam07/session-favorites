// Opening a favorite: in place, in a new Windows Terminal tab or terminal window, in the Desktop app, or by a copied command.
import type { EngineInterface as Api, RenderSurface } from 'claude-code'
import { seen } from './transcript'
import { later, nameOf, printable } from './favorites'
import type { Row } from './listing'

// canSwap: a terminal runs the session, so the mod can swap its conversation.
// atDesk: the pick was made at the terminal itself, not from a phone or the web over Remote Control, so a window opened on this computer has someone in front of it.
export type Where = { canSwap: boolean; atDesk: boolean; surface: RenderSurface | null; platform: string | undefined; closesCurrent: boolean }

// claude --resume <id> finds a session from any folder, so the cd is left out when the project's folder is gone.
// Windows Terminal and VS Code start PowerShell by default, whose 5.1 has no &&; in a POSIX shell single quotes keep $ and ` literal.
function resumeCommand({ id, cwd }: Row, hasFolder: boolean, platform: string | undefined) {
  if (!hasFolder) return 'claude --resume ' + id
  // PowerShell also reads the typographic single quotes as quotes, so each of them is doubled as well.
  if (platform === 'windows') return "Set-Location -LiteralPath '" + cwd.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&') + "'; claude --resume " + id
  return "cd '" + cwd.replace(/'/g, "'\\''") + "' && claude --resume " + id
}
// Documented: claude-cli://open starts Claude Code in a new terminal window, in cwd, with q typed into the prompt and never sent.
const terminalLink = ({ id, cwd }: Row, hasFolder: boolean) => 'claude-cli://open?' + (hasFolder ? 'cwd=' + encodeURIComponent(cwd) + '&' : '') + 'q=' + encodeURIComponent('/resume ' + id)
// Not documented; found in the Claude Desktop app by the oxsean/fav project.
const desktopLink = (id: string) => 'claude://resume?session=' + encodeURIComponent(id)

// Says whether the program ran and succeeded, so the caller can fall back to another way.
async function succeeds($: Api, argv: string[], env: Record<string, string> = {}) {
  try {
    return (await $.process.run(argv, { env, timeoutMs: 15000 })).exitCode === 0
  } catch {
    return false
  }
}

// The link goes through an environment variable, because on Windows its & would split a command line.
function openUrl($: Api, platform: string | undefined, url: string) {
  const argv = platform === 'windows' ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', 'Start-Process $env:SESSION_FAVORITES_URL'] : platform === 'macos' ? ['open', url] : ['xdg-open', url]
  return succeeds($, argv, { SESSION_FAVORITES_URL: url })
}

// A new tab of the window the user is in (-w 0) resumes at once, where the link opens a new window.
async function openTab($: Api, { id, cwd }: Row, hasFolder: boolean) {
  // WT_SESSION is inherited, so VS Code started from Windows Terminal passes it to its own terminal, which is not a Windows Terminal tab.
  if (!(await $.env.get('WT_SESSION')) || (await $.env.get('TERM_PROGRAM')) === 'vscode') return false
  // Windows Terminal starts the command without a shell, which finds only claude.exe; cmd also finds the claude.cmd an npm install puts on PATH.
  // cmd looks in the current folder first, the favorite's here, so the variable stops it from running a claude.cmd a project ships.
  // Windows Terminal splits its command line at an unescaped ; even inside one argument.
  return succeeds($, ['wt.exe', '-w', '0', 'new-tab', ...(hasFolder ? ['-d', cwd.replace(/;/g, '\\;')] : []), 'cmd', '/d', '/c', 'set NoDefaultCurrentDirectoryInExePath=1&& claude --resume ' + id])
}

// A swap that Claude Code or another plugin refuses resolves with the reason, thrown here so that it is told.
async function swapTo($: Api, id: string) {
  const { skip } = await $.session.load({ id })
  if (skip) throw new Error(skip)
}

export async function pick($: Api, row: Row, where: Where) {
  if (row.isHere) return 'That is this session.'
  const name = nameOf(row)
  if (!row.isSaved) return name + ' has nothing saved on disk, so it cannot be opened. If its session is still open, send a message there and run /favs again.'
  if (row.isLocal && where.canSwap) {
    later($, () => swapTo($, row.id), (err) => 'could not open it here (' + err + '). In a shell, run: ' + resumeCommand(row, true, where.platform))
    return 'Opening ' + name + '.'
  }
  const hasFolder = (await seen($, row.cwd)) !== undefined
  if (where.canSwap && where.atDesk) {
    const inTab = where.platform === 'windows' && (await openTab($, row, hasFolder))
    if (inTab || (await openUrl($, where.platform, terminalLink(row, hasFolder)))) {
      // A mod has no method that ends a session, so it runs the built-in /exit.
      if (where.closesCurrent) later($, () => $.command.run({ command: 'exit' }), (err) => 'could not close this session: ' + err)
      const opened = inTab ? 'Opened ' + name + ' in a new Windows Terminal tab.' : 'Opened a new terminal' + (hasFolder ? ' in ' + printable(row.cwd) : '') + ' with /resume typed in: press Enter there to open ' + name + '.'
      return opened + (where.closesCurrent ? ' Closing this session.' : '')
    }
  }
  if (where.surface === 'desktop' && (await openUrl($, where.platform, desktopLink(row.id)))) return 'Opening ' + name + ' in Claude Desktop.'
  const cmd = resumeCommand(row, hasFolder, where.platform)
  const copied = (await $.ui.copy(where.surface ? { text: cmd, surface: where.surface } : { text: cmd }).catch(() => ({ isCopied: false }))).isCopied
  const why = where.canSwap ? ' is in another project, so it opens from a shell. ' : ' opens from this app\'s session list, or from a terminal. '
  const folderNote = hasFolder ? '' : 'Its folder ' + printable(row.cwd) + ' is gone, so the command opens it from any folder. '
  return name + why + folderNote + (copied ? 'Copied to the clipboard: ' : 'Run: ') + cmd
}
