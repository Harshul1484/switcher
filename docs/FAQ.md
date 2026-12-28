# Switcher FAQ and troubleshooting

Short answers to the questions people ask, and every message Switcher shows with what to do about it. For install steps see the [README](../README.md#install); AI assistants can also read [llms.txt](../llms.txt).

## Questions

**What is Switcher?**
A free, open-source (MIT) desktop app for Windows, macOS and Linux that saves several Claude Code accounts and switches the one Claude Code runs as with one click. It also shows each account's session and weekly usage. It's unofficial: not affiliated with or endorsed by Anthropic.

**How do I switch Claude Code accounts?**
Add each account once with **Add Account** (a terminal opens running `claude auth login`; sign in there), then press **Use** on the one you want. New `claude` runs use it straight away. Sessions that are already open need [seamless switching](#questions) to continue on it. You can also switch from the tray popup or the quick switcher (Ctrl+Shift+Alt+S, or Cmd+Shift+Option+S on macOS).

**Why does sign-in open in a private window?**
So the browser can't reuse an account it's already signed in to. **Add Account** and **Reconnect** open the Claude sign-in in your default browser's incognito or private window (Chrome, Edge, Firefox, Brave, Vivaldi, Opera, Chromium). Safari has no way to do this from an app, so there it opens a normal tab: sign out of claude.ai first, or copy the link from the terminal into a private window.

**Do I lose my settings, MCP servers or history when I switch?**
No. Switcher replaces only the login (`claudeAiOauth`) and the account info (`oauthAccount`). Every other setting in `~/.claude` and `~/.claude.json` stays as it is, including MCP servers and project history.

**Is it safe? Where do my tokens go?**
Logins stay on your machine, in `~/.claude-profiles/<name>/` (and the Keychain on macOS). Switcher only talks to Anthropic (`api.anthropic.com` for usage, `platform.claude.com` to refresh an inactive account's login) and to GitHub for updates. It never logs tokens and has no telemetry. Before a switch the outgoing login is backed up, and the backup is deleted once the switch works (it stays only if the switch fails, or that login wasn't saved as an account; at most five, none older than a week). The README lists [exactly what it reads, writes and sends](https://github.com/Harshul1484/switcher#what-switcher-does-with-your-tokens).

**Can I switch accounts and keep working in the same session?**
Yes, with **Settings → Seamless**. Turn on **Seamless Session Switching** and pick the accounts you trust. When you switch to a trusted account, open Claude Code sessions carry on by themselves: same window, same session, same history, and running commands, background tasks and subagents keep going. The next message (and the result of anything still running) goes out on the new account. It uses Claude Code's own option, `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`, set under `env` in `~/.claude/settings.json`, and never edits session files. Turning it off puts your settings file back.

**What does trusting an account mean?**
That account receives the earlier messages of the sessions you continue on it, and its organization's admins may be able to read them. On an account you don't trust, Claude Code refuses to send, as it does without this setting; run `/fork` there to continue in a copy. Trust follows the account Switcher last saw: if you sign in with `/login` instead, Switcher notices within 5 minutes.

**What can't seamless switching do?**
A reply being written at the moment you switch finishes on the old account. If the old account's limit already stopped a reply, it isn't restarted: send a message (for example "continue") and the session goes on from its history. A session you closed, or one that crashed, is only restored when you resume it: the conversation comes back, but commands and subagents that were running then don't. It doesn't apply to sessions using an API key, or where an organization's policy forbids using its conversations elsewhere. The first message after a switch can use more of the new account's limit, because the conversation isn't cached there yet.

**Will switching log Claude Code out?**
No. Switcher never refreshes the login Claude Code is currently using, because that would rotate its refresh token and sign Claude Code out. It saves the outgoing account's latest tokens before switching.

**What does the session manager do?**
When it's on (**Settings → Keep a 5-hour session running**), every 5 minutes it sends a short starting message (with Haiku, no tools) to accounts that have no session window running and still have weekly limit left. The 5-hour clock is then already ticking when you need that account.

**What is auto switch?**
Off by default. When it's on (**Settings → Auto switch**), Switcher moves to the account with the most left as soon as the active account's session or week runs out. You can leave accounts out. With **Seamless** on, open sessions continue on the new account if you trust it.

**Can one project always use one account?**
Yes, with folder accounts: **Settings → Folder accounts**, add the folder and pick the account, then set VS Code's *Claude Process Wrapper* (`claudeCode.claudeProcessWrapper`) to the launcher shown there and reload the window. `claude` in a terminal keeps using the active account.

**Does it work with the Claude Code VS Code extension?**
Yes. After a switch, new chats use the new account. Chats that are already open continue on it with [seamless switching](#questions). If the extension still shows the old account's name, run **Developer: Reload Window**.

**Which Claude Code version does it need?**
It was built against Claude Code 2.1.332; seamless switching was tested with 2.1.357. It relies on Claude Code's file formats and undocumented endpoints, which can change.

**Does it cost anything?**
No. It's free and MIT-licensed. Use it with your own accounts and within Anthropic's terms.

**How do I update it?**
It checks GitHub at start and every hour, downloads updates in the background and asks you to restart. If you'd rather install updates yourself, turn off **Settings → General → Download updates automatically**: Switcher then only tells you an update exists and opens its download page. On macOS the builds aren't Developer-ID signed, so it always works that way there.

**How do I uninstall it?**
Uninstall the app the usual way for your system. Your accounts stay in `~/.claude-profiles/`; delete that folder too if you don't want them. Turn off **Settings → Seamless** first if you used it. If you used folder accounts, clear VS Code's *Claude Process Wrapper* setting first.

## Install problems

| Problem | Fix |
|---|---|
| Windows SmartScreen warns about the installer | The installer isn't code-signed. Choose **More info → Run anyway**. |
| macOS says the app can't be opened | It isn't notarized. Use **System Settings → Privacy & Security → Open Anyway**, or run `xattr -dr com.apple.quarantine /Applications/Switcher.app`. |
| The AppImage won't start on Ubuntu 24.04 or later | AppArmor blocks it. Install the `.deb` instead. |
| **Add Account** doesn't open a terminal on Linux | Switcher knows the common terminal apps. **Add Account** also shows the sign-in command; if no terminal opened, run it yourself. |
| "Could not find the claude command." | Install the Claude Code CLI and check that `claude --version` works in a terminal, then restart Switcher. |

## Messages and what to do

| Message | Meaning and fix |
|---|---|
| Login expired. Reconnect to sign in again. | That account's login can't be refreshed any more. Press **Reconnect** on its card and sign in. |
| Couldn't reach Anthropic. Check your internet connection. | Offline or blocked. Check the connection, then press **Reconnect** to retry. |
| Anthropic is limiting usage checks for this account. Next try at … | Anthropic rate-limited the usage check. Switcher shows the last numbers and tries again at that time; **Reconnect** retries now. |
| Usage shows once Claude Code runs again. | The active account's token has expired, and only Claude Code may refresh it (Switcher doing so would log it out). Run `claude` once. |
| Usage shows once Claude Code runs in its folder again. | Same, for a folder account: run Claude Code in that folder once. |
| "<name>" has no saved login yet. | The account was added but sign-in never finished. Remove it from the card's **⋯** menu and add it again. |
| Name must be 1-64 letters, numbers or . _ - @ + … | Account names become folder names. Use letters, numbers and `. _ - @ +` (an email works). |
| "<name>" already exists. | Pick another name, or use the existing account. |
| … is not plain JSON; nothing was changed. | A credential file is in a format Switcher doesn't know. Nothing was touched; sign in again with `claude` and retry. |
| Keychain credentials are in a format Switcher does not know; nothing was changed. | macOS only, same as above. |
| Keychain write did not stick; restore from the latest backup if needed. | macOS refused the Keychain write. Backups are in `~/.claude-profiles/.backups/`. |
| … is already used by another app. Try a different shortcut. | Pick another quick-switcher shortcut in Settings, or turn it off. |
| Choose a project folder, not a whole drive. | Folder accounts need a project folder, not `C:\` or `/`. |
| claude exited with code … | The session manager's `claude -p` run failed; the rest of the message is Claude Code's own error. |
| <name>'s sign-in expires in … days. Open Switcher to reconnect. | That account's sign-in runs out soon. Press **Reconnect** on its card and sign in again before it does. |
| <name>'s sign-in expires … Use Claude Code to keep it signed in. | The active account's sign-in is running out; using Claude Code renews it. |
| <name>'s weekly limit resets in … / <name>'s weekly limit is back. | Reset reminders (**Settings → General**, off by default). Turn them off there. |
| Now using <name>. Open sessions may stop sending. Seamless switching in Settings keeps them going. | The switch worked. Claude Code ties a session to the account that started it: turn on **Settings → Seamless**, switch back, or run `/fork` in the session. |
| Now using <name>. Open sessions continue on it. | Seamless switching is on and this account is trusted. Just keep working. |
| Now using <name>. It isn't trusted, so open sessions won't send. Run /fork in them to continue in a copy. | Trust the account in **Settings → Seamless**, switch back, or run `/fork`. |
| Nothing was sent: this session can't continue on your current sign-in. … | Claude Code's own message: the session was started on another account. Turn on **Settings → Seamless** and trust the account you're on, then send again. Or switch back, or run `/fork`. |
| ~/.claude/settings.json is not plain JSON; nothing was changed. | Seamless switching needs to set one value in that file. Fix the JSON (comments aren't allowed), then try again. |
| Still running in the tray. Quit from there. | Closing the window hides it. **Quit** is in the tray (menu bar) menu. |
