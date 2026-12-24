# Session Favorites

Mark Claude Code sessions as favorites so they are easy to find later: star a session with `/fav`, find it in `/resume` by typing `*`, and open any favorite of any project with `/favs`.

The `/resume` picker has no favorites of its own, so a session you want to return to gets buried under newer ones.

![The /favs pane, with a search field at the top, lists favorite sessions of every project, grouped by project, with last message dates and notes; a favorite of another project is selected](assets/favs.png)

## Commands

| Command | What it does |
| :- | :- |
| `/fav [note]` | Adds this session to favorites and puts `* ` before its name, or does so later, once the session has a name. A note of up to 200 characters shows in `/favs`; run `/fav <note>` again to change it. |
| `/unfav` | Removes this session from favorites and takes the `* ` off its name. |
| `/unfav <number>` | Removes the favorite with that `/favs` number, after asking you to confirm. Its `* ` comes off when you next open that session. |
| `/favs` | Opens a pane with your favorites from every project. |
| `/favs <number>` | Opens that favorite. Numbers change as sessions are used, so take one from a list you have just opened. |
| `/favs <text>` | Lists the favorites whose name, note or folder contains the text, or opens the only one. Put a tag such as `#shop` in your notes, and `/favs #shop` finds them. |

## The `/favs` pane

This project comes first, then the project with the newest message. In a project the newest favorites come first, except that the current session leads. Each shows the date and time of its last message, as your computer's region writes them.

- **Search**: type a part of a name, note or folder, and Enter opens the first match. Type a number, and Enter opens the favorite with that number. Filtering does not change the numbers.
- **Open**: in a terminal, move down to the list with the arrow keys and press Enter, or a digit from 1 to 9. In the Desktop app, click a favorite.
- **Remove**: in a terminal, select a favorite and press Delete twice. In the Desktop app, press its `remove` twice.
- **Close**: press Esc.

Where no pane can open, as in the VS Code extension, you get the same list as text. It is shown to you and kept out of what the model reads.

## Where a favorite opens

| Favorite | Opens |
| :- | :- |
| Of this project, in a terminal | In place of the current conversation, as with `/resume`. |
| Of another project, in Windows Terminal | In a new tab of the same window, already resumed. |
| Of another project, in any other terminal or in WSL | In a new terminal window, in its folder, with `/resume <id>` typed in: press Enter there. |
| Any, in the Claude Desktop app | In the app. |

After a favorite of another project opens in a new tab or window, this session ends with `/exit`. To keep it open, turn off the plugin's `close_current` option in `/config`.

In the VS Code extension, when the tab, window or app does not open, and when you pick another project's favorite from a phone or the web over Remote Control, this session stays open and the plugin copies a command to the clipboard instead. Run it in a shell (PowerShell on Windows).

The new window opens through Claude Code's [`claude-cli://` link](https://code.claude.com/docs/en/deep-links), which works once you have sent anything, even `/help`, in an interactive session.

## Favorites in `/resume`

Open `/resume`, or start with `claude -r`, and type `*`. Or start with `claude -r "*"`; the quotes keep your shell from expanding the `*`. Favorites are not pinned to the top, because the picker has no setting for order. One you archived there with Ctrl+E is hidden from the picker but stays in `/favs`.

## `/favs` from a shell

`claude "/favs"` opens the pane straight from a shell, and leaves no empty session in `/resume`. For a short `favs` command, put this in PowerShell's `$PROFILE`:

```
function favs { claude "/favs" }
```

Or this in `~/.bashrc`, where the variable keeps Git Bash from turning `/favs` into a path:

```
alias favs='MSYS_NO_PATHCONV=1 claude "/favs"'
```

## When a session's name changes

- **`/rename new name`** on a favorite gives `* new name`. A `/rename` with no name is refused there, so give one.
- **A rename in the `/resume` picker** (Ctrl+R) drops the `* `; it comes back when you open the session.
- **On a session that is not a favorite**, `/rename` drops a `* ` you type, so `*` finds only real favorites.
- **A session that has the `* ` but is not in the list**, as after a reinstall, becomes a favorite when you open it.
- **`/clear`** keeps the old session in favorites. The new one is not a favorite and loses the `* `.
- **A `--fork-session` copy** keeps the `* ` and becomes a favorite of its own, at the latest when you next open it. A `/branch` is not a favorite.

## Cleanup warnings

Being a favorite does not protect a session from Claude Code's cleanup, which deletes it `cleanupPeriodDays` after its last use, 30 days unless set. In the last week before that, `/favs` marks it `(cleanup in N days)`. To keep it, send a message in it or raise `cleanupPeriodDays`. Favorites whose sessions are already deleted are named once and dropped from the list.

A session last used in the Desktop app has no mark, because the cleanup keeps it, unless `desktopSessionCleanupPeriodDays`, an organization's own `cleanupPeriodDays` or the HIPAA configuration limits it too.

## Install

In a Claude Code session (2.1.337 or later):

```
/plugin install maksam07/session-favorites
```

Or from your shell, without starting a session:

```
claude plugin install session-favorites --marketplace maksam07/session-favorites
```

<details>
<summary>Claude Code 2.1.333 to 2.1.336</summary>

Add the marketplace first, then install the plugin from it:

```
/plugin marketplace add maksam07/session-favorites
/plugin install session-favorites@session-favorites
```

</details>

Requires Claude Code 2.1.333 or later. Built for Windows, macOS, Linux and WSL, with automated tests on the first three; tried live only on Windows so far. Mods must be allowed: they are off under `disableAllHooks`, `--safe-mode`, `--bare`, or an organization's `allowManagedModsOnly` or `allowManagedHooksOnly`.

If the install reports that one option is not set yet, ignore it: that is `close_current`, which is on by default.

## Update

Claude Code does not update plugins from third-party marketplaces on its own. To get a new version, run this in your shell:

```
claude plugin update session-favorites@session-favorites
```

Or open `/plugin`, select the `session-favorites` marketplace on the **Marketplaces** tab and choose **Update marketplace**, or turn on its auto-update there.

## What it does on your machine

The plugin is a mod: code that Claude Code runs in its own process. Everything it does is listed here.

- **Reads session names** where `/resume` reads them: in the first and last 64 KiB of a transcript in `~/.claude/projects/`, and in the `custom-title.json` beside it. It does so for every session you open, favorite or not, for the session you run `/fav` or `/unfav` in, after each turn of a favorite that has no name yet, when a favorite moves with `/cd`, and for every favorite when it lists them.
- **Reads when a favorite's last message was sent and by which app**, when it lists them, from the last 64 KiB, or 256 KiB if those hold no message. If there is none there either, the date shown is the file's own.
- **Reads the cleanup settings and each favorite's file time** for the cleanup warning, and changes neither.
- **Stores the favorites list** in the plugin's own store under the Claude Code configuration directory: session id, transcript path, session name, folder and your note. A session you take out of favorites leaves only its id there, marked as removed, until you open it with its `* ` gone. A favorite whose session file is gone is dropped, unless the session has no name yet. One whose file cannot be read stays, and so does one whose file is found in a moved or copied configuration folder.
- **Renames sessions through the built-in `/rename`**, which adds a `/rename` line to the conversation, and changes the name given to `/rename` as described above.
- **Opens a favorite only when you pick one**: in place, as `/resume` does, or with one command. In Windows Terminal, which it knows by the `WT_SESSION` and `TERM_PROGRAM` variables, that is `wt.exe`, whose new tab runs `claude --resume <id>` through `cmd`. Elsewhere it opens a `claude-cli://` or `claude://resume` link with `powershell.exe` on Windows, `open` on macOS and `xdg-open` on Linux and WSL.
- **Copies a command to the clipboard** when it cannot open a favorite: `claude --resume <id>`, after a change to the favorite's folder if that still exists.
- **Ends the current session with `/exit`** after it opens another project's favorite in a new tab or window, unless `close_current` is off.
- **Makes no network requests**, though Claude Code itself sends a new session name to claude.ai while Remote Control is connected.

## Limits

- The transcript records it reads and the Desktop app's `claude://resume` link are not documented, and an update may break them. If the link stops working, the plugin copies the command instead.
- Another project's favorite counts as opened once Windows Terminal or the link handler accepts it. If the new tab or window then fails, this session has still ended: open it again with `/resume`, and turn `close_current` off if that happens to you.

## Develop

The mod is `hooks/register.ts` and the modules it imports from `hooks/`, which Claude Code loads with no build step.

Run Claude Code once with `claude --plugin-dir .` and it writes the type declarations for your version into `.claude-plugin/types/`, so your editor can type-check the code.

```
claude plugin validate . --strict
claude plugin test
```

## Support

If the plugin saves you time, you can support its development: https://maksam07.github.io/donate/

## License

MIT
