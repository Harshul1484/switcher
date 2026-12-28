# AGENTS.md

Guide for AI coding agents (and humans) working on Switcher. Claude Code reads it through `CLAUDE.md`, Gemini CLI through `GEMINI.md`, Copilot through `.github/copilot-instructions.md`; Codex and Cursor read it directly. Read [CONTRIBUTING.md](CONTRIBUTING.md) for the process and [DESIGN.md](DESIGN.md) before touching the UI.

## What this is

An Electron desktop app (Windows, macOS, Linux) that stores several Claude Code logins and switches between them, shows each account's usage, and can keep a 5-hour session window running on every account. Plain JavaScript (CommonJS), no framework, no bundler, no TypeScript.

## Map

| File | Role |
|---|---|
| `core.js` | All credential, usage and session logic. Pure Node, no Electron imports; this is what the tests cover. |
| `main.js` | Electron main process: login-shell `PATH` fix (macOS/Linux), window, tray, global shortcut, notifications, start at login, the IPC allowlist (`api`), the session-manager and usage-watch timers, auto-update. |
| `preload.js` | Exposes `window.call(fn, arg)` over IPC, and `window.onEvent` for the `changed` and `quick-open` events. |
| `renderer.js` | The UI: renders accounts, polls usage and session status, card menu (rename, pin, colour, reorder), settings. |
| `quick.html`, `quick.js` | The quick switcher window opened by the global shortcut. |
| `tags.js` | `statusTag`: the one status tag an account shows, by priority (Expired, Weekly/Session used up, Weekly/Session almost out, Most left, Resets in, Fresh, Session running, Pinned). Pure; loaded by the pages and `main.js`; tested in `core.test.js`. |
| `release-notes.json` | The What's new panel's content, newest first: `{ id, date, title, items: [{ tag: New | Improved | Fixed, text }] }`. Add an entry (or items to the day's entry) with every user-visible change, as short plain lines. `core.test.js` checks the shape. |
| `tray.html`, `tray.js` | The tray popup: each account's session ring and weekly bar; click to switch. Opens on a tray click (Windows, macOS). Linux keeps a native menu (AppIndicator trays don't report clicks) with usage in its labels, and the tray icon itself is drawn with the active account's session ring and % (`ringIcon` in `main.js`; `Tray.setTitle` is macOS-only). |
| `assets/` | Shipped with the app: tray icons (`trayTemplate*.png` is the macOS menu-bar template image), `icon.png` (Linux window and notification icon), `logo.svg` (sidebar header). |
| `build/` | Installer and app icons: `icon.icns` (macOS), `icon.ico` (Windows), `icons/` (Linux). Not shipped inside the app. |
| `docs/logo/` | Logo masters; see DESIGN.md → Logo. |
| `llms.txt` | For AI assistants answering questions about Switcher or installing it: summary, install commands per OS, usage, links. |
| `docs/FAQ.md` | User questions, install problems, and every user-facing message with its fix. |
| `site/` | The website at harshul1484.github.io/switcher (copper hero, pixel wordmark, widget board, walkthrough, downloads, questions). `site/build.js` (no dependencies) fills `site/index.html` (`{{SITE}}`, `{{JSONLD}}`, `{{FAQ}}` from `docs/FAQ.md`) into `_site/` and publishes `llms.txt`, `llms-full.txt`, `faq.md`, `robots.txt` and `sitemap.xml` beside it; `.github/workflows/pages.yml` deploys it on pushes to `main`. FAQ entries must stay in `**Question?**` + answer form. Its only font (Tiny5, OFL, licence included) and all images are served from `site/assets`, never from a third party. The previous Orbit design is kept on the `backup/site-orbit` branch. |
| `index.html`, `styles.css` | Markup and the design tokens and components (see DESIGN.md). |
| `core.test.js` | `node:test` suite with a fake home directory, fake `fetch` and fake `child_process.spawn`. |
| `.github/workflows/ci.yml` | Branches and pull requests: test and package on all three systems. |
| `.github/workflows/release.yml` | Pushes to `main`: test, bump the version, build, publish. |

## Commands

```sh
npm install
npm start      # run the app
npm test       # node --test; must pass before any commit
npm run dist   # installers for the current OS into dist/
```

## How it works

- **Profiles**: `~/.claude-profiles/<name>/` is a `CLAUDE_CONFIG_DIR` holding that account's `.credentials.json` and `.claude.json`. Adding an account runs `claude auth login` with that directory.
- **Private sign-in**: so a browser already signed in to one Claude account can't hand it to a new sign-in, `openTerminal` sets `BROWSER` (which Claude Code uses to open the sign-in link) to `~/.claude-profiles/open-private.cmd|sh`. `privateScript` writes it for the default browser (`defaultBrowser`: the registry on Windows, LaunchServices on macOS, `xdg-settings` on Linux) with its private-window flag (Chrome, Edge, Firefox, Brave, Vivaldi, Opera, Chromium). Safari and unknown browsers get no script, so the normal tab opens as before.
- **Active login**: `~/.claude/.credentials.json` (`claudeAiOauth`) and `~/.claude.json` (`oauthAccount`). On macOS the credentials are the Keychain item `Claude Code-credentials` (account `claude-code-user`, falling back to `$USER`). A profile's own Keychain item is `Claude Code-credentials-<first 8 hex of sha256(dir)>`.
- **Which account a login is**: `accountUuid` in the login, or `oauthAccount` in the `.claude.json` next to it when the login has none (some Claude Code versions). On macOS, logins over ~2 KB (MCP sign-ins add up) go into the Keychain as `security` arguments instead of stdin, as Claude Code does.
- **Switching** (`use`): back up (plain, owner-only files in `~/.claude-profiles/.backups/`), save the outgoing account's rotated tokens to its profile, then replace only `claudeAiOauth` and `oauthAccount`, keeping every other key (MCP logins, settings, projects). The backup is removed once the switch worked and `syncBack` saved the outgoing login into its account; it stays when the switch throws or the login isn't any account (then it's the only copy). `pruneBackups` (also run at start) keeps at most 5 and none older than 7 days. Never keep extra plain copies of tokens.
- **Usage** (`usage`): `GET api.anthropic.com/api/oauth/usage`, at most every 10 minutes per account. Answers are cached in `~/.claude-profiles/.usage-cache.json` (numbers only); after a 429 it waits for `Retry-After`. The active account reuses Claude Code's own `cachedUsageUtilization` when fresh.
- **Session manager** (`keepSessions`): every 5 minutes, accounts with no running window and weekly limit left get the starting message via `claude -p --model haiku --tools ""`. The active account runs from the default location; others from their profile directory.
- **Config** lives in `~/.claude-profiles/.switcher.json`: session manager (`autoStart`, `message`), `settings` (`startAtLogin`, `notify`, `resetAlerts`, `autoUpdate`, `autoSwitch`, `autoSwitchSkip`, `seamless`, `trusted`, `shortcut`, `trayHintShown`), `accounts` (per-name `label`, `color`, `pinned`) and `order`. Labels are display only; the folder name stays the account's identity.
- **Folder accounts** (`projects` in the config: folder → account): VS Code's `claudeCode.claudeProcessWrapper` points at our launcher, which sets `CLAUDE_CONFIG_DIR` to the account's profile for the folder Claude starts in (the deepest match wins; `configDirFor`). Folders are added in Settings → Folder accounts (path + account; nothing is bound by default). An account can be both bound and active: then `configDirFor` and the launcher return no override, since a second live copy of one refresh token logs the other out (`use` rewrites the launcher via `refreshFolders`). Known gap: a VS Code window already running from the profile keeps its token when you switch to that account. On macOS/Linux the launcher is `~/.claude-profiles/claude-launcher.sh`, rewritten by `refreshFolders`; on Windows it's Switcher.exe itself (the branch at the top of `main.js`), since VS Code can't start a script there. `refreshFolders` also links the user's own `~/.claude` setup (the `SHARED` list) into bound profiles; never add account or organisation files to that list.
- **Tray and shortcut**: closing the window hides it to the tray; **Quit** is in the tray menu. The shortcut (an Electron accelerator, empty = off) opens the quick switcher. A single-instance lock brings the window back when the app is launched again.
- **Notifications** (`watchUsage`, every 5 minutes): `usageAlerts` compares the last two usage readings and fires only when a threshold is crossed. Reset reminders (Settings → General, off by default): `resetSoon` announces a full limit resetting within the hour, once per reset, and `weekReset` when the week is back. Sign-in expiry: `list()` reports each account's `signInExpiresAt` (Claude Code's `refreshTokenExpiresAt`; `refresh()` keeps the new one) and `expiryAlert` warns once, three days ahead; the card shows a Reconnect row and `tags.js` a **Sign-in expires in …** tag. `bestAccount` picks the account with the most left (lower of session and weekly headroom).
- **Seamless switching** (Settings → Seamless, off by default): Claude Code writes a `session-owner` line in each session and refuses to send it under another account. `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1` is its own opt-out, and running sessions re-read `env` in `~/.claude/settings.json` (about 0.7 s), so `syncSeamless` keeps it at `1` while a trusted account is active and `0` otherwise. A running process picks up a swapped login on its next request, so nothing restarts. Order matters: going to an untrusted account, `use` writes `0` and waits `SETTLE` *before* the swap; turning the feature off writes `0` first too, because a running session keeps a variable that merely disappears; the user's original value (`dialogBefore` in the config) then goes back. `launchArgs` (and the same rule in the shell launcher) passes `--settings` for folder accounts, whose trust can differ from the active account's. A swap that fails halfway puts the old login back.
- **Auto switch** (Settings → Auto switch, off by default; in `watchUsage`): when the active account's session or week is full, `autoSwitchTarget` picks the account with the most left among those taking part (`autoSwitchSkip` lists the accounts left out) and `main.js` runs a normal `use`. It never runs when the active account is left out or nobody has anything left.
- **Errors** are typed by name (`Offline`, `Expired`, `Limited`); the name survives IPC and the UI shows **Reconnect** for them.
- **What's new** (`release-notes.json`, via the `notes` IPC): a side panel over the right of the window, opened from the sidebar's What's new. It opens by itself once after an update (the last-seen note id is in `localStorage`; a first run only records it) and the sidebar link shows a dot while notes are unseen.
- **Updates**: electron-updater against GitHub Releases, like other desktop apps: checked at start and every hour, downloaded in the background, then "Restart to update" (also installs on quit). Settings → General shows the version and a Check for updates button. macOS builds aren't Developer-ID signed, so there the button opens the release page. **Download updates automatically** (Settings → General, on by default): when off, every platform behaves like that: `linkOnly()` in `main.js` makes Switcher announce an update and open its release page instead of downloading or installing it.

## Invariants (never break these)

1. **Tokens never leave the machine** except to `api.anthropic.com` and `platform.claude.com`. No logging, printing, telemetry or new endpoints.
2. **Never refresh the active login or a folder account's login.** Only Claude Code may refresh a login it's using; doing it here rotates the refresh token and logs Claude Code out. For the same reason a folder account can never be made the active login, and the active account can't get a folder.
3. **Back up before changing credentials**, and write credential files with `writeAtomic` (temporary file, then rename).
4. **Swap only `claudeAiOauth` and `oauthAccount`.** Every other key in those files belongs to Claude Code. Never edit session files (`projects/**/*.jsonl`), their `session-owner` line above all; use Claude Code's documented options. Seamless switching may only be on for accounts the user marked as trusted.
5. **Token-touching operations go through `serial()`**, so a refresh never races a switch.
6. **Refuse unknown formats.** If credentials aren't plain JSON (for example a macOS Keychain format Switcher doesn't know), throw and change nothing.
7. **Profile names are folder names**: validated by `checkName` (no separators, no leading or trailing dot, no Windows reserved names).
8. **IPC is an allowlist**: renderer calls only reach functions listed in `api` in `main.js`.

## Conventions

- Smallest change that solves the problem; no new dependencies without discussion.
- New logic in `core.js` gets a test in `core.test.js`. Tests never touch the real home directory or network: set `HOME`/`USERPROFILE` to a temp dir and replace `global.fetch` / `require('child_process').spawn`.
- Platform code branches on `process.platform` and must handle `win32`, `darwin` and `linux`.
- UI uses the tokens in `styles.css`; check light and dark mode.
- Comments explain *why*, in one line.
- Keep the user docs true: when behaviour, settings, messages or install steps change, update `README.md`, `docs/FAQ.md` (messages table: exact wording), `llms.txt` and the feature list in `site/index.html` in the same pull request. `node site/build.js` checks the FAQ and `llms.txt` still parse.
- Don't edit `version` in `package.json` or push version commits: release versions come from the `v*` tags, and `release.yml` stamps the version into each build.

## Helping someone use Switcher (no code changes)

If you're asked to install or set up Switcher for someone, use the per-OS commands in `llms.txt`. Check `claude --version` first. Signing in is always done by the person, in the terminal **Add Account** opens; never ask for, read, copy or move their tokens or credential files. To diagnose a message the app shows, look it up in `docs/FAQ.md`.

## Releasing

Merge to `main` (it's protected: pull requests need the maintainer's approval and green CI). The release workflow tests on all three systems, takes the newest `v*` tag and bumps the patch version, pushes only that new tag (never a commit, so `main` stays protected), builds every installer with that version into a draft, and publishes it only if all builds succeed. For a minor or major bump use **Actions → Release → Run workflow**. Pushes that only change docs (`*.md`, `docs/`, `llms.txt`, `site/`, `LICENSE`) don't release.
