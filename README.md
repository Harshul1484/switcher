<div align="center">

<img src="docs/logo/logo.png" alt="Switcher logo: a white disc and a yellow-to-red disc trading places on one orbit" width="128">

# Switcher

**One click between Claude Code accounts.**<br>
See every account's session and weekly usage, and keep a 5-hour window running on all of them.

[![Release build](https://github.com/Harshul1484/switcher/actions/workflows/release.yml/badge.svg)](https://github.com/Harshul1484/switcher/actions/workflows/release.yml)
[![Platforms: Windows, macOS, Linux](docs/badges/platforms.svg)](#install)
[![License: MIT](docs/badges/license.svg)](LICENSE)

[Website](https://harshul1484.github.io/switcher/) · [FAQ](docs/FAQ.md)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/switcher-dark.png">
  <img alt="Switcher with three accounts, each showing current-session and weekly usage" src="docs/screenshots/switcher-light.png" width="880">
</picture>

<br><br>

### Download

[![Download for Windows](docs/badges/windows.svg)](https://github.com/Harshul1484/switcher/releases/latest/download/Switcher-Setup.exe)
[![Download for macOS (Apple Silicon)](docs/badges/macos-apple-silicon.svg)](https://github.com/Harshul1484/switcher/releases/latest/download/Switcher-arm64.dmg)
[![Download for macOS (Intel)](docs/badges/macos-intel.svg)](https://github.com/Harshul1484/switcher/releases/latest/download/Switcher-x64.dmg)

[![Download for Ubuntu, Debian, Kali (.deb)](docs/badges/linux-deb.svg)](https://github.com/Harshul1484/switcher/releases/latest/download/switcher_amd64.deb)
[![Download for Arch (.pacman)](docs/badges/linux-pacman.svg)](https://github.com/Harshul1484/switcher/releases/latest/download/switcher.pacman)
[![Download for Fedora (.rpm)](docs/badges/linux-rpm.svg)](https://github.com/Harshul1484/switcher/releases/latest/download/switcher.x86_64.rpm)
[![Download AppImage (any Linux)](docs/badges/linux-appimage.svg)](https://github.com/Harshul1484/switcher/releases/latest/download/Switcher-x86_64.AppImage)

<sub>Unofficial. Not affiliated with or endorsed by Anthropic. Requires the <a href="https://docs.anthropic.com/en/docs/claude-code">Claude Code</a> CLI.</sub>

</div>

<br>

## Features

- **One-click switching.** Save each account once; **Use** makes it the one Claude Code runs as. Only the login changes; your settings, MCP servers and project history stay put.
- **Usage at a glance.** Every account shows its current-session and weekly usage, with live reset countdowns.
- **Session manager.** Optionally keeps a 5-hour session window running on every account that still has weekly limit left, so the clock is already ticking when you need it.
- **Quick switcher.** Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>S</kbd> (<kbd>⌘</kbd>+<kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>S</kbd> on macOS) anywhere, type, press Enter. The shortcut is configurable in Settings.
- **Lives in the tray.** Closing the window keeps Switcher in the system tray (menu bar on macOS). Its popup shows every account's session (a ring with the % used) and this week (a bar), and switches with one click. Optionally starts when you log in.
- **Notifications.** A heads-up when an account reaches 80% of its weekly limit, runs out, or gets its session back, three days before a sign-in expires, and when one has. Optional reset reminders tell you an hour before a full limit resets.
- **Most left.** The account with the most usage left is marked, so you know which one to switch to.
- **Seamless switching.** Optional: open Claude Code sessions carry on when you switch to an account you trust. Same session, and running commands, background tasks and subagents keep going. [What it can and can't do](docs/FAQ.md#questions).
- **Folder accounts.** Give a project folder its own account: Claude Code in VS Code uses it there, whichever account is active.
- **Yours to arrange.** Rename accounts, give them a colour, pin them to the top, and drag to reorder.
- **Safe by design.** Credentials never leave your machine except to Anthropic, are never logged, and Switcher keeps no stray copies of them. [Exactly what it reads, writes and sends](#what-switcher-does-with-your-tokens) is listed below.
- **Updates itself.** New versions download in the background; one click installs them.

## Install

<details>
<summary><b>Windows</b></summary>

Run `Switcher-Setup.exe`. It installs for your user only, no admin rights needed. The installer isn't code-signed, so SmartScreen may warn: choose **More info → Run anyway**.
</details>

<details>
<summary><b>macOS</b></summary>

Open the `.dmg` for your Mac (**Apple Silicon** for M-series chips, **Intel** otherwise) and drag Switcher to Applications. The app isn't notarized by Apple, so the first launch needs one approval: **System Settings → Privacy & Security → Open Anyway**, or run

```sh
xattr -dr com.apple.quarantine /Applications/Switcher.app
```

On macOS, the **Update** button opens the download page, because macOS only lets apps signed with an Apple Developer ID update themselves.
</details>

<details>
<summary><b>Linux</b></summary>

| Distribution | Install |
|---|---|
| Ubuntu, Debian, Kali, Mint, Pop!_OS | `sudo apt install ./switcher_amd64.deb` |
| Arch, Manjaro, EndeavourOS | `sudo pacman -U switcher.pacman` |
| Fedora, RHEL, openSUSE | `sudo dnf install ./switcher.x86_64.rpm` |
| Anything else | `chmod +x Switcher-x86_64.AppImage && ./Switcher-x86_64.AppImage` |

On Ubuntu 24.04 and later, prefer the `.deb`: AppArmor can stop AppImages from starting. If your terminal app isn't one Switcher knows, **Add Account** shows the sign-in command to run yourself.
</details>

You also need the [Claude Code](https://docs.anthropic.com/en/docs/claude-code) CLI: `claude` should work in a terminal.

## Using it

1. **Add Account**: type a name (an email works). A terminal opens running `claude auth login` in an isolated profile; sign in there.
2. **Use**: makes that account the one Claude Code runs as. Sessions that are already open continue on it if you turn on **Settings → Seamless** and trust the account.
3. **Session manager**: open **Settings** (bottom left, or <kbd>Ctrl</kbd>+<kbd>,</kbd>), turn on *Keep a 5-hour session running*, and choose the starting message it sends (with Haiku, no tools) to accounts that have no window running.

If a card can't load usage, **Reconnect** retries, or reopens sign-in when the login has expired. Each card's **⋯** menu renames, pins, colours, moves or removes the account.

**Folder accounts**: in **Settings → Folder accounts** add the project folder and pick its account. Then, once, copy the launcher (the **?** icon on that page walks you through each step, one at a time) from **Settings → Folder accounts** into VS Code's *Claude Process Wrapper* setting (`claudeCode.claudeProcessWrapper`) and reload the window. The account stays usable everywhere else too, including as the active account (inside its folder the active login is simply used as is, so there are never two live copies). `claude` in a terminal keeps using the active account. One catch: switching to an account that a VS Code window is already running in its folder can sign that window out until you reload it.

**Settings** also has start at login (installed app only), notifications, and the quick switcher shortcut: click the field and press the new combination, or **Turn off**.

## How it works

- Each account lives in `~/.claude-profiles/<name>/`, with its own `.credentials.json` and `.claude.json`.
- Switching replaces only the login (`claudeAiOauth` in `~/.claude/.credentials.json`, or the `Claude Code-credentials` Keychain item on macOS) and the account info (`oauthAccount` in `~/.claude.json`).
- Switching: the outgoing login is backed up first, saved into its account, and then the backup is deleted. A backup stays only if the switch fails or that login wasn't saved as an account (then it is the only copy); at most five are kept, none older than a week.
- Updates come from GitHub Releases. **Settings → General → Download updates automatically** can be turned off: Switcher then only tells you an update exists, and you install it yourself.
- A folder account runs from its profile folder. Your own setup in `~/.claude` (settings, `CLAUDE.md`, agents, commands, skills, plugins, hooks and session history) is linked into it, so nothing goes missing; the login, policy limits and remote settings stay per account. Switcher never refreshes a folder account's login: Claude Code does that.
- Usage comes from Anthropic, using each account's own token, at most every 10 minutes per account. Switcher remembers the last answer, and backs off when Anthropic asks it to.

## Privacy

Switcher talks only to Anthropic (`api.anthropic.com` for usage, `platform.claude.com` to refresh an inactive account's login) and to GitHub for updates. No telemetry, no analytics, no third parties. It never refreshes the login Claude Code is currently using.

## What Switcher does with your tokens

Nothing here needs trust: every line can be checked in the code.

**It reads**
- Your current login: `~/.claude/.credentials.json` (on macOS the Keychain item `Claude Code-credentials`) and `oauthAccount` in `~/.claude.json`.
- Each saved account's folder, `~/.claude-profiles/<name>/`.

**It writes**
- Its own data lives only in `~/.claude-profiles/`: each account's login, a usage cache (numbers only), its settings, and small helper scripts.
- When you switch, only the two keys `claudeAiOauth` and `oauthAccount` in Claude Code's own files (the Keychain item on macOS). Everything else there is left alone.
- With **Seamless Session Switching** on, one value in `~/.claude/settings.json`: `env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`. Turning it off puts back what was there.
- A backup of the outgoing login while a switch is in progress. A switch that works deletes it; it stays only if the switch failed or that login wasn't saved as an account.

**It sends**
- Your access token to `api.anthropic.com`, to read each account's usage.
- An inactive account's refresh token to `platform.claude.com`, only to renew that login. It never refreshes the login Claude Code is using.
- GitHub is contacted for updates; no tokens go there. No telemetry, no analytics, no other hosts.

**How they are stored.** As plain files that only your user can read, the same as Claude Code's own `~/.claude/.credentials.json` on Windows and Linux. They are not encrypted at rest, because Claude Code has to read these files to use an account. Anyone or anything running as you can read them, so turn on full-disk encryption and keep malware off the machine.

**Check it yourself**
```sh
grep -n "fetch(" *.js        # one line: the only function that makes requests (core.js)
grep -n "TOKEN_URL\|USAGE_URL" core.js   # the two Anthropic addresses it is used with
grep -n "autoUpdater" main.js           # the update check, the only other network use
cat package.json | grep -A4 '"dependencies"'
```

**Updates and downloads.** Updates come from this repository's GitHub Releases. The Windows and macOS installers aren't code-signed (that costs money), so Windows shows a SmartScreen warning and macOS asks you to allow the first launch. If you'd rather decide yourself, turn off **Settings → General → Download updates automatically**: Switcher then only tells you an update exists and opens its release page. You can also build from source ([Development](#development)).

## Ask an AI about Switcher

ChatGPT, Claude, Gemini and other assistants can answer questions about Switcher, or install it for you, from one file. Paste this into your assistant:

```text
Read https://raw.githubusercontent.com/Harshul1484/switcher/main/llms.txt and help me with Switcher: <your question, or "install it on my computer">
```

Coding agents (Claude Code, Codex, Gemini CLI, Copilot, Cursor) working in this repository pick up [AGENTS.md](AGENTS.md) automatically. Questions and error messages are answered in the [FAQ](docs/FAQ.md).

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: every pull request is reviewed by the maintainer before it's merged, and merging into `main` ships a release. Please also follow the [Code of Conduct](CODE_OF_CONDUCT.md).

| | |
|---|---|
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to contribute, and the rules for pull requests |
| [DESIGN.md](DESIGN.md) | The design system: colours, type, components |
| [AGENTS.md](AGENTS.md) | Guide for AI coding agents working on this repo |
| [docs/FAQ.md](docs/FAQ.md) | Questions, install problems and every message with its fix |
| [llms.txt](llms.txt) | Everything an AI assistant needs to answer questions or install Switcher |
| [SECURITY.md](SECURITY.md) | How to report a vulnerability privately |

## Development

```sh
npm install
npm start      # run the app
npm test       # core tests (fake home dir, fake network)
npm run dist   # build installers for your system into dist/
```

Pushes to any branch build and test on Windows, macOS and Linux ([ci.yml](.github/workflows/ci.yml)). Every push to `main` is tested, tagged with the next version, and released for all three systems once every build succeeds ([release.yml](.github/workflows/release.yml)).

## Caveats

- Built against Claude Code 2.1.332. It relies on Claude Code's file formats and undocumented endpoints, which can change.
- Used day to day on Windows. Linux passes the full test suite in CI; the macOS Keychain switching isn't covered by automated tests yet.
- Seamless switching was tested on Windows with Claude Code 2.1.357 and a simulated Anthropic server. macOS (where the login is in the Keychain) and Linux use the same Claude Code option, but haven't been tried with live sessions.
- Folder accounts on Windows: VS Code starts Claude through Switcher.exe, which adds about half a second. Clear the *Claude Process Wrapper* setting before uninstalling Switcher. User-scope MCP servers (`claude mcp add --scope user`) aren't shared into folder accounts; project `.mcp.json` servers work.
- Use it with your own accounts and within Anthropic's terms.

## License

[MIT](LICENSE)
