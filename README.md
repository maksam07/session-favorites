# Session Favorites

Mark Claude Code sessions as favorites so they are easy to find later: star a session with `/fav`, find it in `/resume` by typing `*`, and open any favorite of any project with `/favs`.

Claude Code has no favorites in the `/resume` picker, so a session you want to return to gets buried under newer ones. This plugin marks favorites in their name and lists them by project.

![The /favs pane lists favorite sessions of every project, grouped by project, with notes; a favorite of another project is selected](assets/favs.png)

## Commands

| Command | What it does |
| :- | :- |
| `/fav [note]` | Adds the current session to favorites. Its name gets a `* ` prefix. A note, if you give one, shows in `/favs`; `/fav <note>` on a favorite changes its note. |
| `/unfav` | Removes the current session from favorites and takes the prefix off its name. |
| `/unfav <number>` | Removes the favorite with that `/favs` number without opening it. Its prefix comes off when you next open that session. |
| `/favs` | Opens a pane with your favorites from every project, grouped by project, the current one first. Move with the arrow keys and press Enter, or press a favorite's number. Esc closes it. Where no pane can open, it prints the same list as text. |
| `/favs <number>` | Opens that favorite. One of the current project opens in place of the current conversation, as `/resume` does. One of another project opens in a new tab of the current window in Windows Terminal, resumed at once; elsewhere in a new terminal window, in its folder, with `/resume <id>` typed in for you to press Enter. Once it has opened, this session ends with `/exit`, as opening one of this project replaces the conversation; turn that off with the plugin's `close_current` option in `/config`. |
| `/favs <text>` | Lists only the favorites whose name, note or folder contains the text, with their `/favs` numbers; when exactly one matches, opens it. |

A favorite of another project opens through Claude Code's documented [`claude-cli://` link](https://code.claude.com/docs/en/deep-links), which needs the link handler that Claude Code registers once you have sent a message in an interactive session. Where the link cannot open, the plugin copies `cd "<folder>" && claude --resume <id>` to the clipboard instead, or `claude --resume <id>` if that folder is gone.

`/favs` also tells you when Claude Code's cleanup is near: a favorite that `cleanupPeriodDays` (30 days unless set) will reach within a week is marked `(cleanup in N days)`, and favorites whose sessions the cleanup already deleted are named once and dropped from the list. Send a message in a session to keep it longer, or raise `cleanupPeriodDays`.

In the Claude Desktop app, only the app itself can switch the conversation, so `/favs` prints the list in the conversation, and `/favs <number>` asks the app to open the favorite through its `claude://resume` link. That link is not documented and may stop working after an app update; the command then copies the resume command instead. The VS Code extension gets the list and the copied command.

You can also find favorites in the built-in session picker: open `/resume`, or start with `claude -r`, and type `*`. The picker's search keeps only the sessions whose name contains it.

Renaming keeps a favorite marked. A typed `/rename new name` on a favorite becomes `* new name`, and a `/rename` with no name is refused on a favorite, because a generated name could not carry the prefix. A name changed elsewhere, such as with Ctrl+R in the `/resume` picker, gets its prefix back when you open the session. On a session that is not a favorite, a typed `* ` prefix is dropped, so the `*` search lists only real favorites.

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

Requires Claude Code 2.1.333 or later. Built for Windows, macOS, Linux and WSL; so far tested live on Windows, and the automated tests run on Windows, macOS and Linux. Mods must be allowed: they are off under `disableAllHooks`, `--safe-mode`, `--bare`, or an organization's `allowManagedModsOnly`.

The install may report that one option is not set yet: that is `close_current`, which already defaults to on, so nothing needs configuring.

## Update

Claude Code does not update plugins from third-party marketplaces on its own. To get a new version, run this in your shell:

```
claude plugin update session-favorites@session-favorites
```

Or open `/plugin`, select the `session-favorites` marketplace on the **Marketplaces** tab and choose **Update marketplace**, or turn on its auto-update there.

## What it does on your machine

The plugin is a mod: code that Claude Code runs in its own process. Everything it does is listed here.

- **Reads the session's name where `/resume` reads it.** To add or remove the prefix and to list favorites, it reads the last and the first 64 KiB of a favorite's transcript in `~/.claude/projects/` and the `custom-title.json` that `/rename` writes beside it, and takes the name records (`custom-title`, else the generated `ai-title`). It reads nothing else from the conversation and stores nothing from it.
- **Renames sessions through the built-in `/rename`**, and adjusts the name you type in `/rename` as described above. A `/rename` line appears in the conversation when the plugin renames.
- **Opens a favorite only when you pick one**: in place through the mods API that `/resume` uses, or by opening a `claude-cli://` or `claude://resume` link with the operating system's own handler. To open a link it runs one command: `Start-Process` in `powershell.exe` on Windows, with the link in the `SESSION_FAVORITES_URL` environment variable, `open` on macOS, and `xdg-open` on Linux and WSL. In Windows Terminal (where `WT_SESSION` is set) it runs `wt.exe -w 0 new-tab -d <folder> claude --resume <id>` instead. Otherwise it copies a resume command to the clipboard.
- **Ends the current session with `/exit`** once a favorite of another project has opened in a new tab or window, as opening one of this project replaces the conversation. The `close_current` option in `/config` turns this off.
- **Stores the favorites list** (session id, transcript path, session name, folder and your note) in the plugin's own store under the Claude Code configuration directory. `/favs` drops a favorite whose session was deleted, as `/resume` lists only sessions on disk.
- **Leaves Claude Code's session cleanup alone.** A favorite is deleted after `cleanupPeriodDays` like any other session; the plugin reads that setting and the transcript's file time only to warn you.
- **Makes no network requests.**

## Limits

- Favorites are not pinned to the top of `/resume`: the picker sorts by the time of the last message and has no setting for order. Type `*` to list them.
- The transcript name records are Claude Code internals, not a documented interface, and a future version may change them.

## Develop

The mod is `hooks/register.ts`, which Claude Code loads with no build step.

Run Claude Code once with `claude --plugin-dir .` and it writes the type declarations for your version into `.claude-plugin/types/`, so your editor can type-check the code.

```
claude plugin validate . --strict
claude plugin test
```

## Support

If the plugin saves you time, you can support its development: https://maksam07.github.io/donate/

## License

MIT
