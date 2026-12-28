// All credential logic. Local files, (macOS) the local Keychain via `security`, and network calls only to
// Anthropic's own endpoints (usage + token refresh), each account using its own token, as Claude Code does.
//
// Where Claude Code keeps a login (verified against Claude Code 2.1.332):
//   Windows/Linux: <configDir>/.credentials.json -> { claudeAiOauth, mcpOAuth }
//   macOS:         Keychain item, service "Claude Code-credentials", account "claude-code-user" (older CLIs: $USER)
//   Account info:  ~/.claude.json -> oauthAccount   (with CLAUDE_CONFIG_DIR: <configDir>/.claude.json)
// With CLAUDE_CONFIG_DIR set, the Keychain service gets "-" + sha256(configDir).slice(0, 8) appended.
// Switching swaps only claudeAiOauth + oauthAccount, so MCP logins, settings and project history stay put.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');

const MAC = process.platform === 'darwin';
// Becomes a folder name: no path separators, no leading dot (hidden/reserved), no trailing dot (Windows drops it).
const NAME_RE = /^[\w-](?:[\w.@+-]{0,62}[\w@+-])?$/;
const WIN_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
// Claude Code's production OAuth config (from its 2.1.332 binary).
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage?skip_spend=1';
const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
const CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const KC_ACCOUNTS = ['claude-code-user', os.userInfo().username];

const root = () => path.join(os.homedir(), '.claude-profiles');
const profileDir = (name) => path.join(root(), name);
const activeCredsFile = () => path.join(os.homedir(), '.claude', '.credentials.json');
const activeConfigFile = () => path.join(os.homedir(), '.claude.json');
const keyOf = (o) => (o?.accountUuid ? `${o.accountUuid}|${o.organizationUuid}` : null);
// Which account a login belongs to. Some Claude Code versions leave accountUuid out of the login itself; the account
// info next to it in .claude.json (oauthAccount) always has it.
const accountKey = (oauth, configFile) => (oauth ? keyOf(oauth) || keyOf(readJson(configFile)?.oauthAccount) : null);
const activeKey = () => accountKey(activeOauth(), activeConfigFile());
const profileKey = (name, oauth) => accountKey(oauth, path.join(profileDir(name), '.claude.json'));
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

function parseObj(raw, what) {
  let o;
  try { o = JSON.parse(raw); } catch {}
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error(`${what} is not plain JSON; nothing was changed.`);
  return o;
}

function checkName(name) {
  if (!NAME_RE.test(name || '') || WIN_RESERVED.test(name)) {
    throw new Error('Name must be 1-64 letters, numbers or . _ - @ + (an email works), not starting or ending with a dot.');
  }
}

function writeAtomic(f, data) {
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.switcher-${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  try { fs.renameSync(tmp, f); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

// --- macOS Keychain ---
const serviceFor = (configDir) => 'Claude Code-credentials' +
  (configDir ? '-' + crypto.createHash('sha256').update(configDir.normalize('NFC')).digest('hex').slice(0, 8) : '');

function kcRead(service) {
  for (const account of KC_ACCOUNTS) {
    try {
      const raw = cp.execFileSync('security', ['find-generic-password', '-a', account, '-s', service, '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return { raw, account };
    } catch {} // exit 44 = no such item
  }
  return null;
}

function kcWrite(service, account, json) {
  // Exactly as Claude Code writes it: hex on stdin, so the secret stays out of the process list; `security -i` only reads
  // lines up to ~4KB, so a bigger login (MCP sign-ins add up fast) goes in as arguments instead, as Claude Code does too.
  const hex = Buffer.from(json).toString('hex');
  const line = `add-generic-password -U -a "${account}" -s "${service}" -X "${hex}"\n`;
  if (line.length <= 4032) cp.execFileSync('security', ['-i'], { input: line, stdio: ['pipe', 'ignore', 'pipe'] });
  else cp.execFileSync('security', ['add-generic-password', '-U', '-a', account, '-s', service, '-X', hex], { stdio: ['ignore', 'ignore', 'pipe'] });
  if (kcRead(service)?.raw !== json) throw new Error('Keychain write did not stick; restore from the latest backup if needed.');
}

// --- active login ---
function readActiveCreds() {
  if (MAC) return kcRead(serviceFor());
  const f = activeCredsFile();
  return fs.existsSync(f) ? { raw: fs.readFileSync(f, 'utf8') } : null;
}

function activeOauth() {
  try { return parseObj(readActiveCreds().raw, 'x').claudeAiOauth ?? null; } catch { return null; }
}

function writeActiveCreds(json, account) {
  if (MAC) kcWrite(serviceFor(), account || KC_ACCOUNTS[0], json);
  else writeAtomic(activeCredsFile(), json);
}

// --- profiles ---
const names = () => fs.readdirSync(root(), { withFileTypes: true })
  .filter((d) => d.isDirectory() && NAME_RE.test(d.name)).map((d) => d.name);

function loadProfile(name) {
  const dir = profileDir(name);
  const f = path.join(dir, '.credentials.json');
  if (MAC && !fs.existsSync(f)) { // the isolated login landed in the Keychain; keep a file copy in the profile
    const r = kcRead(serviceFor(dir));
    if (r && readJsonStr(r.raw)?.claudeAiOauth) writeAtomic(f, r.raw);
  }
  const oauth = readJson(f)?.claudeAiOauth;
  return oauth ? { oauth, account: readJson(path.join(dir, '.claude.json'))?.oauthAccount } : null;
}
const readJsonStr = (s) => { try { return JSON.parse(s); } catch { return null; } };

function list() {
  fs.mkdirSync(root(), { recursive: true, mode: 0o700 });
  const current = activeKey();
  const liveExpiry = activeOauth()?.refreshTokenExpiresAt;
  const { accounts = {}, order = [], projects = {} } = readConfig();
  const profiles = names().map((name) => {
    const p = loadProfile(name);
    const m = accounts[name] || {};
    const out = {
      name,
      label: m.label || '',
      color: m.color || '',
      pinned: !!m.pinned,
      folders: foldersOf(name, projects),
      ready: !!p,
      email: p?.account?.emailAddress || '',
      org: p?.account?.organizationName || '',
      active: !!p && current !== null && profileKey(name, p.oauth) === current,
    };
    out.signInExpiresAt = (out.active ? liveExpiry : p?.oauth?.refreshTokenExpiresAt) || null; // when the sign-in itself runs out
    return out;
  });
  // Pinned first, then the user's order, then new accounts by name.
  const rank = (n) => (order.includes(n) ? order.indexOf(n) : Infinity);
  profiles.sort((a, b) => b.pinned - a.pinned || rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
  const activeEmail = current && (readJson(activeConfigFile())?.oauthAccount?.emailAddress || 'unknown account');
  return { activeEmail, profiles };
}

function startLogin(name) {
  checkName(name);
  if (loadProfile(name)) throw new Error(`"${name}" already exists.`);
  const dir = profileDir(name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return openTerminal(dir, 'claude auth login');
}

// --- sign-in in a private window ---
// A browser already signed in to one Claude account would hand that account to the new sign-in. Claude Code opens the sign-in
// link with $BROWSER when it's set, so we point it at a script that opens the default browser's private window.
// Safari has no command-line private mode, and an unknown browser gets no script: both keep the normal tab.
const PRIVATE_FLAGS = [[/edge/i, '--inprivate'], [/firefox|librewolf|waterfox/i, '-private-window'], [/opera/i, '--private'],
  [/chrome|chromium|brave|vivaldi/i, '--incognito']];
const privateFlag = (s) => PRIVATE_FLAGS.find(([re]) => re.test(s))?.[1] || null;
const MAC_BROWSERS = { 'com.google.chrome': 'Google Chrome', 'com.brave.browser': 'Brave Browser', 'com.microsoft.edgemac': 'Microsoft Edge',
  'org.mozilla.firefox': 'Firefox', 'com.vivaldi.vivaldi': 'Vivaldi', 'org.chromium.chromium': 'Chromium', 'com.operasoftware.opera': 'Opera' };

// browser: the exe path (Windows), bundle id (macOS) or .desktop Exec line (Linux). Returns the opener script, or null.
function privateScript(platform, browser) {
  if (!browser) return null;
  if (platform === 'win32') {
    const flag = privateFlag(path.win32.basename(browser));
    return flag && `@echo off\r\nstart "" "${browser}" ${flag} "%~1"\r\n`;
  }
  if (platform === 'darwin') {
    const app = MAC_BROWSERS[browser.toLowerCase()], flag = app && privateFlag(app);
    return flag && `#!/bin/sh\nexec open -na ${shq(app)} --args ${flag} "$1"\n`;
  }
  const flag = privateFlag(browser), cmd = browser.replace(/\s+(%[a-zA-Z]|@@u?)(?=\s|$)/g, '').trim(); // drop field codes and flatpak's @@ markers
  return flag && cmd && `#!/bin/sh\nexec ${cmd} ${flag} "$1"\n`;
}

// The default web browser, in the form privateScript takes. Throws when it can't tell.
function defaultBrowser() {
  const run = (c, a) => cp.execFileSync(c, a, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
  if (process.platform === 'win32') {
    const prog = /ProgId\s+REG_SZ\s+(\S+)/.exec(run('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId']))[1];
    const open = /REG_SZ\s+(.+)/.exec(run('reg', ['query', `HKCR\\${prog}\\shell\\open\\command`, '/ve']))[1].trim();
    return /^"([^"]+)"/.exec(open)?.[1] || open.split(/\s/)[0];
  }
  if (MAC) {
    const block = run('defaults', ['read', 'com.apple.LaunchServices/com.apple.launchservices.secure', 'LSHandlers']).split('}')
      .find((b) => /LSHandlerURLScheme = https;/.test(b));
    return /LSHandlerRoleAll = "?([\w.-]+)"?;/.exec(block)[1];
  }
  const desktop = run('xdg-settings', ['get', 'default-web-browser']).trim();
  const dirs = [process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'),
    ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')];
  for (const d of dirs) {
    const f = path.join(d, 'applications', desktop);
    if (fs.existsSync(f)) return /^Exec=(.*)$/m.exec(fs.readFileSync(f, 'utf8'))[1];
  }
  return null;
}

function privateOpener() {
  try {
    const script = privateScript(process.platform, defaultBrowser());
    if (!script) return null;
    const f = path.join(root(), process.platform === 'win32' ? 'open-private.cmd' : 'open-private.sh');
    fs.mkdirSync(root(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(f, script, { mode: 0o755 });
    return f;
  } catch { return null; } // no default browser we can read: the normal window, as before
}

// Opens a terminal running `cmd` for this profile. Returns the same command for running by hand
// (shown on Linux, where there may be no terminal app we know).
const shq = (s) => `'${s.replace(/'/g, `'\\''`)}'`; // POSIX shell single-quoting
function openTerminal(configDir, cmd) {
  const browser = privateOpener();
  const manual = `${browser ? `BROWSER=${shq(browser)} ` : ''}CLAUDE_CONFIG_DIR=${shq(configDir)} ${cmd}`;
  if (process.platform === 'win32') {
    // `start` opens a new console window; it inherits CLAUDE_CONFIG_DIR (and BROWSER) from env.
    cp.spawn('cmd.exe', ['/c', 'start', '"Claude login"', 'cmd', '/c', `"${cmd} & pause"`],
      { env: { ...process.env, CLAUDE_CONFIG_DIR: configDir, ...(browser && { BROWSER: browser }) }, windowsVerbatimArguments: true, windowsHide: true, detached: true, stdio: 'ignore' }).unref();
    return { manual: `set CLAUDE_CONFIG_DIR=${configDir} && ${cmd}` };
  }
  const line = `${manual}; echo; echo 'Done. You can close this window.'`;
  if (MAC) {
    cp.spawn('osascript', ['-e', `tell application "Terminal" to do script "${line.replace(/[\\"]/g, '\\$&')}"`,
      '-e', 'tell application "Terminal" to activate'], { stdio: 'ignore' });
    return { manual };
  }
  const pick = 'if command -v x-terminal-emulator; then exec x-terminal-emulator -e sh -c "$0";' +
    ' elif command -v gnome-terminal; then exec gnome-terminal -- sh -c "$0";' +
    ' elif command -v konsole; then exec konsole -e sh -c "$0";' +
    ' elif command -v qterminal; then exec qterminal -e sh -c "$0";' + // Kali's default
    ' elif command -v xfce4-terminal; then exec xfce4-terminal -x sh -c "$0";' +
    ' elif command -v kitty; then exec kitty sh -c "$0";' +
    ' elif command -v alacritty; then exec alacritty -e sh -c "$0";' +
    ' else exec xterm -e sh -c "$0"; fi';
  cp.spawn('sh', ['-c', pick, `${line}; read x`], { detached: true, stdio: 'ignore' }).unref();
  return { manual };
}

// A backup of the outgoing login exists while a switch is in progress (plain files, owner-only: they hold tokens). A switch that
// worked removes its own (see use); what's left is a failed switch or a login that wasn't saved as an account, so keep at most
// the newest few, and none older than a week.
const KEEP_BACKUPS = 5, BACKUP_DAYS = 7;
function pruneBackups(now = Date.now()) {
  const dir = path.join(root(), '.backups');
  try {
    // Names are ISO timestamps (colons and the dot replaced by dashes), so a plain sort is oldest-first; anything else is left alone.
    const names = fs.readdirSync(dir).filter((n) => /^\d{4}-\d\d-\d\dT/.test(n)).sort().reverse();
    const at = (n) => Date.parse(n.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d+)Z$/, 'T$1:$2:$3.$4Z'));
    for (const [i, n] of names.entries()) if (i >= KEEP_BACKUPS || now - at(n) > BACKUP_DAYS * 864e5) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
  } catch {} // nothing to prune, or it can't be read: never block a switch over housekeeping
}

function backup(rawCreds) {
  const dir = path.join(root(), '.backups', new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (rawCreds != null) fs.writeFileSync(path.join(dir, '.credentials.json'), rawCreds, { mode: 0o600 });
  if (fs.existsSync(activeConfigFile())) fs.copyFileSync(activeConfigFile(), path.join(dir, '.claude.json'));
  pruneBackups();
  return dir;
}

// Refresh tokens rotate, so the outgoing account's newest tokens must go back into its profile.
function syncBack(oauth, k) {
  let kept = false; // true once the login is safely stored in an account, so a backup of it is redundant
  if (!oauth || !k) return kept;
  for (const name of names()) {
    const f = path.join(profileDir(name), '.credentials.json');
    const saved = readJson(f);
    if (profileKey(name, saved?.claudeAiOauth) === k) { writeAtomic(f, JSON.stringify({ ...saved, claudeAiOauth: oauth })); kept = true; }
  }
  return kept;
}

async function use(name) {
  checkName(name);
  if (!loadProfile(name)) throw new Error(`"${name}" has no saved login yet.`);
  // Going to an account that isn't trusted: Claude Code must be asking again before the login changes, or open sessions would
  // send their history to it. Going to a trusted one: allowed only once the login has changed (syncSeamless below).
  switching = true;
  try {
    if (seamlessOn() && !isTrusted(name) && writeAccountDialog('0')) settleAt = Date.now() + SETTLE;
    if (settleAt > Date.now() && !(seamlessOn() && isTrusted(name))) await new Promise((r) => setTimeout(r, settleAt - Date.now()));
    return { ...swap(name), note: switchNote(name) };
  } finally {
    switching = false;
    try { syncSeamless(); } catch {} // follows the login that is active now, also after a failed switch
  }
}

function swap(name) {
  const cur = readActiveCreds();
  const curCreds = cur ? parseObj(cur.raw, 'Current credentials') : {};
  if (MAC && cur && !curCreds.claudeAiOauth) throw new Error('Keychain credentials are in a format Switcher does not know; nothing was changed.');
  const config = fs.existsSync(activeConfigFile()) ? parseObj(fs.readFileSync(activeConfigFile(), 'utf8'), '~/.claude.json') : {};

  const backupDir = backup(cur?.raw);
  const kept = syncBack(curCreds.claudeAiOauth, activeKey());
  const target = loadProfile(name); // re-read: syncBack may have just refreshed it
  if (target.account) config.oauthAccount = target.account;
  else delete config.oauthAccount; // Claude Code refetches it; a stale one would show the wrong email
  try {
    writeActiveCreds(JSON.stringify({ ...curCreds, claudeAiOauth: target.oauth }), cur?.account);
    writeAtomic(activeConfigFile(), JSON.stringify(config, null, 2));
  } catch (e) { // half a switch would pair one account's login with the other's name: put the login back
    if (cur) try { writeActiveCreds(cur.raw, cur.account); } catch {}
    throw e;
  }
  try { refreshFolders(); } catch {} // the folders' launcher depends on which account is active
  // It worked, and the outgoing login now lives in its account, so the backup is only another plain copy of tokens: remove it.
  // If the outgoing login wasn't saved as an account, the backup is the only copy and stays; a failed switch threw before here.
  if (kept || !curCreds.claudeAiOauth) { fs.rmSync(backupDir, { recursive: true, force: true }); return { backupDir: null }; }
  return { backupDir };
}

// --- seamless switching (Settings; off by default) ---
// Claude Code records which account started a session and refuses to send it under another one. It documents a way to turn that
// prompt off, CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG, and re-reads `env` in the user's settings.json in running sessions. So while a
// trusted account is active we set it there, and open sessions carry on in the same process with the same id; on any other account
// it is "0" and Claude Code asks as usual. Session files are never touched. Trusted = may receive conversations started elsewhere.
const DIALOG = 'CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG';
const SETTLE = 2500; // running sessions notice a settings change after about 0.7 s
let switching = false, settleAt = 0; // settleAt: when running sessions will have noticed the last "0"
const seamlessOn = () => getSettings().seamless;
const isTrusted = (name) => getSettings().trusted.includes(name);

// Sets the variable (null puts back what was there before us). Returns whether the file changed. Throws, changing nothing, when
// settings.json isn't plain JSON.
function writeAccountDialog(value) {
  const { dialogBefore } = readConfig(); // { value } once we've written it: what the user had, if anything
  if (value === null && !dialogBefore) return false;
  let f = path.join(os.homedir(), '.claude', 'settings.json');
  const st = fs.statSync(f, { throwIfNoEntry: false });
  if (st) f = fs.realpathSync(f); // often a link into a dotfiles folder: change the file, keep the link
  const raw = st ? fs.readFileSync(f, 'utf8') : '';
  const o = raw.trim() ? parseObj(raw, '~/.claude/settings.json') : {};
  if (o.env !== undefined && (!o.env || typeof o.env !== 'object' || Array.isArray(o.env))) throw new Error('"env" in ~/.claude/settings.json is not an object; nothing was changed.');
  const was = o.env?.[DIALOG], next = value === null ? dialogBefore.value : value;
  if (!dialogBefore) writeConfig({ dialogBefore: { value: was } });
  if (was !== next) {
    o.env = { ...o.env, [DIALOG]: next };
    if (next === undefined) delete o.env[DIALOG];
    if (!Object.keys(o.env).length) delete o.env;
    const json = JSON.stringify(o, null, /^\{\r?\n([ \t]+)/.exec(raw)?.[1] || 2) + '\n';
    if (st?.nlink > 1) fs.writeFileSync(f, json); // hard-linked into folder accounts (see shareSetup): a rename would cut the link
    else { writeAtomic(f, json); if (st) fs.chmodSync(f, st.mode); }
  }
  if (value === null) writeConfig({ dialogBefore: undefined });
  return was !== next;
}

// Match the variable to the settings and the active login. Also run on a timer, for a login changed outside Switcher.
function syncSeamless() {
  if (switching) return;
  if (!seamlessOn()) {
    if (!readConfig().dialogBefore) return;
    // Running sessions keep a variable that merely disappears from the file, so tell them "0" first and restore the file after.
    if (writeAccountDialog('0')) {
      settleAt = Date.now() + SETTLE;
      setTimeout(() => { try { syncSeamless(); } catch {} }, SETTLE + 50).unref();
    } else if (Date.now() >= settleAt) writeAccountDialog(null);
    return;
  }
  const active = names().find(isActive);
  writeAccountDialog(active && isTrusted(active) ? '1' : '0');
}

// What a switch means for open sessions, shown after "Now using X."
function switchNote(name) {
  if (!seamlessOn()) return 'Open sessions may stop sending. Seamless switching in Settings keeps them going.';
  if (!isTrusted(name)) return "It isn't trusted, so open sessions won't send. Run /fork in them to continue in a copy.";
  try { switching = false; syncSeamless(); } catch (e) { return `Open sessions won't continue: ${e.message}`; }
  return 'Open sessions continue on it.';
}

// A folder account's session can differ from the active account, so the launcher overrides the variable for it (--settings beats the
// user's file). Only for VS Code's chat runs (--input-format), and never on top of a --settings already there.
const folderDialog = (name) => (seamlessOn() ? JSON.stringify({ env: { [DIALOG]: isTrusted(name) ? '1' : '0' } }) : null);
function launchArgs(cwd, args) {
  const dir = configDirFor(cwd), s = dir && folderDialog(path.basename(dir));
  const has = (flag) => args.some((a) => a === flag || a.startsWith(`${flag}=`));
  return s && has('--input-format') && !has('--settings') ? [...args, '--settings', s] : args;
}

function kcDelete(service) {
  for (const a of KC_ACCOUNTS) {
    try { cp.execFileSync('security', ['delete-generic-password', '-a', a, '-s', service], { stdio: 'ignore' }); } catch {}
  }
}

function remove(name) {
  checkName(name);
  if (MAC) kcDelete(serviceFor(profileDir(name)));
  fs.rmSync(profileDir(name), { recursive: true, force: true });
  delete sessionStatus[name];
  delete usageCache[name];
  delete lastSeen[name];
  saveUsageCache();
  const { accounts = {}, order = [], projects = {} } = readConfig();
  delete accounts[name];
  for (const f of foldersOf(name, projects)) delete projects[f];
  writeConfig({ accounts, order: order.filter((n) => n !== name), projects });
  if (isTrusted(name)) writeConfig({ settings: { ...getSettings(), trusted: getSettings().trusted.filter((n) => n !== name) } }); // a new account may reuse the name
  try { syncSeamless(); } catch {}
  refreshFolders();
}

// Sign an existing account in again. The dead login is dropped first, so the card waits for the new one.
function relogin(name) {
  checkName(name);
  const dir = profileDir(name);
  if (!fs.existsSync(dir)) throw new Error(`"${name}" doesn't exist.`);
  if (MAC) kcDelete(serviceFor(dir));
  fs.rmSync(path.join(dir, '.credentials.json'), { force: true });
  delete usageCache[name];
  saveUsageCache();
  return openTerminal(dir, 'claude auth login');
}

const expired = (oauth) => oauth.expiresAt < Date.now() + 60e3;
// Typed failures: the name survives IPC ("Offline: ...", "Expired: ...") so the UI can offer the right Reconnect.
const fail = (name, message) => Object.assign(new Error(message), { name });
const EXPIRED = 'Login expired. Reconnect to sign in again.';
const call = (url, opts) => fetch(url, opts).catch(() => { throw fail('Offline', "Couldn't reach Anthropic. Check your internet connection."); });
const usageWindow = (w) => ({ pct: w?.utilization ?? 0, resetsAt: w?.resets_at ?? null });
const shapeUsage = (u, oauth) => ({ plan: oauth.subscriptionType || '', session: usageWindow(u?.five_hour), week: usageWindow(u?.seven_day) });

async function refresh(oauth) {
  const res = await call(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(30e3),
    body: JSON.stringify({
      grant_type: 'refresh_token', refresh_token: oauth.refreshToken, client_id: CLIENT_ID,
      ...(oauth.scopes?.length && { scope: oauth.scopes.join(' ') }),
    }),
  });
  if (res.status === 400 || res.status === 401) throw fail('Expired', EXPIRED);
  const t = res.ok ? await res.json() : {};
  if (!t.access_token) throw new Error(`Couldn't refresh login (HTTP ${res.status}).`);
  return { ...oauth, accessToken: t.access_token, refreshToken: t.refresh_token || oauth.refreshToken, expiresAt: Date.now() + (t.expires_in || 3600) * 1000,
    ...(t.refresh_token_expires_in && { refreshTokenExpiresAt: Date.now() + Number(t.refresh_token_expires_in) * 1000 }) }; // else the expiry warning goes stale
}

// Anthropic rate-limits the usage endpoint per account (HTTP 429). To stay well under it: ask at most every
// 10 minutes, keep the answers on disk so restarts (and update installs) don't re-ask, reuse Claude Code's own
// numbers for the active account, and after a 429 wait as long as Anthropic says while showing the last numbers.
const USAGE_GAP = 10 * 60e3;
const usageCacheFile = () => path.join(root(), '.usage-cache.json');
const usageCache = readJson(usageCacheFile()) || {}; // name -> { data, at, retryAt } (usage numbers only, no tokens)
const saveUsageCache = () => { try { writeAtomic(usageCacheFile(), JSON.stringify(usageCache)); } catch {} };
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function staleOrThrow(c) {
  if (c.data) return { ...c.data, stale: c.at };
  throw fail('Limited', `Anthropic is limiting usage checks for this account. Next try at ${clock(c.retryAt)}.`);
}
// Reconnect for a lost connection or a rate limit: forget our wait so the next check asks Anthropic right away.
function retryUsage(name) {
  checkName(name);
  if (usageCache[name]) Object.assign(usageCache[name], { at: 0, retryAt: 0 });
  saveUsageCache();
}

// The latest reading per account from any source (cache, Claude Code, Anthropic), for the best-account hint.
const lastSeen = {};
async function usage(name) {
  try { return (lastSeen[name] = await fetchUsage(name)); } catch (e) { delete lastSeen[name]; throw e; }
}

async function fetchUsage(name) {
  checkName(name);
  const f = path.join(profileDir(name), '.credentials.json');
  const saved = readJson(f);
  let oauth = saved?.claudeAiOauth;
  if (!oauth) throw new Error(`"${name}" has no saved login yet.`);
  const active = activeOauth();
  const mine = profileKey(name, oauth);
  const isActive = mine !== null && mine === activeKey();
  const inFolders = foldersOf(name).length > 0; // Claude Code runs this login from its profile and refreshes it there
  if (inFolders && MAC) oauth = readJsonStr(kcRead(serviceFor(profileDir(name)))?.raw)?.claudeAiOauth || oauth; // its live copy
  if (isActive) {
    // Claude Code owns the active login: use its freshest token and never refresh it ourselves (that would log it out).
    // Claude Code also keeps this account's usage on disk; reuse it when fresh instead of asking Anthropic again.
    oauth = active;
    const cc = readJson(activeConfigFile())?.cachedUsageUtilization;
    const ccMine = !!cc?.accountUuid && mine.startsWith(`${cc.accountUuid}|`) && cc.utilization; // mine = "<accountUuid>|<org>"
    if (ccMine && (expired(oauth) || Date.now() - cc.fetchedAtMs < USAGE_GAP)) return shapeUsage(cc.utilization, oauth);
    if (expired(oauth)) throw new Error('Usage shows once Claude Code runs again.');
  }
  const now = Date.now();
  const c = usageCache[name];
  if (c?.data && now - c.at < USAGE_GAP) return c.data;
  if (c?.retryAt > now) return staleOrThrow(c);
  if (!isActive && expired(oauth)) {
    if (inFolders) { // refreshing here would log out the Claude Code sessions using it
      if (c?.data) return { ...c.data, stale: c.at };
      throw new Error('Usage shows once Claude Code runs in its folder again.');
    }
    oauth = await refresh(oauth);
    writeAtomic(f, JSON.stringify({ ...saved, claudeAiOauth: oauth })); // the old refresh token is now dead; save at once
  }
  const res = await call(USAGE_URL, {
    headers: { Authorization: `Bearer ${oauth.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20' },
    signal: AbortSignal.timeout(15e3),
  });
  if (res.status === 401) throw fail('Expired', EXPIRED);
  if (res.status === 429) {
    usageCache[name] = { ...c, retryAt: now + (Number(res.headers.get('retry-after')) || 600) * 1000 };
    saveUsageCache();
    return staleOrThrow(usageCache[name]);
  }
  if (!res.ok) throw new Error(`Couldn't load usage (HTTP ${res.status}).`);
  const data = shapeUsage(await res.json(), oauth);
  usageCache[name] = { data, at: now };
  saveUsageCache();
  return data;
}

// Which account to suggest: the most usage left right now (the smaller of session and weekly headroom).
// Null with fewer than two accounts to compare; ties go to the active account (no switch needed).
function leftOf(u) {
  const now = Date.now(), live = (w) => !!w.resetsAt && Date.parse(w.resetsAt) > now;
  return Math.min(live(u.session) ? 100 - u.session.pct : 100, u.week.resetsAt && !live(u.week) ? 100 : 100 - u.week.pct);
}
function bestAccount(pool) { // pool: only consider these names
  const scored = list().profiles.filter((p) => p.ready && lastSeen[p.name] && (!pool || pool.includes(p.name))).map((p) => ({ p, left: leftOf(lastSeen[p.name]) }));
  if (scored.length < 2) return null;
  scored.sort((a, b) => b.left - a.left || b.p.active - a.p.active);
  return scored[0].left > 0 ? scored[0].p.name : null;
}

// Auto switch: when the active account has nothing left (session or week full), the account with the most left among those
// taking part. Null when it's off, the active account isn't taking part, or no other account has anything left.
function autoSwitchTarget() {
  const s = getSettings();
  if (!s.autoSwitch) return null;
  const pool = list().profiles.filter((p) => p.ready && !s.autoSwitchSkip.includes(p.name));
  const active = pool.find((p) => p.active), u = active && lastSeen[active.name];
  if (!u || leftOf(u) > 0) return null;
  const best = bestAccount(pool.map((p) => p.name));
  return best && best !== active.name ? best : null;
}

// What changed between two readings of one account that's worth a desktop notification.
function usageAlerts(label, prev, next) {
  if (!prev || !next) return []; // first reading after start: nothing to compare yet
  const day = (iso) => (iso ? new Date(iso).toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit' }) : 'the weekly reset');
  const inTime = (iso) => {
    if (!iso) return 'soon';
    const min = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60e3));
    return `in ${min >= 60 ? `${Math.floor(min / 60)} hr ` : ''}${min % 60} min`;
  };
  const out = [];
  if (prev.week.pct < 80 && next.week.pct >= 80 && next.week.pct < 100) out.push({ kind: 'week80', text: `${label} has used ${Math.round(next.week.pct)}% of this week's limit.` });
  if (prev.week.pct < 100 && next.week.pct >= 100) out.push({ kind: 'weekFull', text: `${label} is out of weekly usage until ${day(next.week.resetsAt)}.` });
  if (prev.session.pct < 100 && next.session.pct >= 100) out.push({ kind: 'sessionFull', text: `${label} reached its session limit. It resets ${inTime(next.session.resetsAt)}.` });
  if (prev.session.pct >= 100 && next.session.pct < 100) out.push({ kind: 'sessionReset', text: `${label}'s session has reset.` });
  if (prev.week.pct >= 100 && next.week.pct < 100) out.push({ kind: 'weekReset', text: `${label}'s weekly limit is back.` });
  return out;
}

// Reset reminders (opt-in): a full limit that resets within the hour. key is stable per reset, so it's announced once.
function resetSoon(label, u, now = Date.now()) {
  return [['week', 'weekly limit'], ['session', 'session']].flatMap(([k, name]) => {
    const w = u?.[k], left = w?.resetsAt ? Date.parse(w.resetsAt) - now : NaN;
    if (!(w?.pct >= 100) || !(left > 0 && left <= 60 * 60e3)) return [];
    const min = Math.max(1, Math.round(left / 60e3));
    return [{ kind: `${k}Soon`, key: `${label}|${k}|${w.resetsAt}`, text: `${label}'s ${name} resets in ${min >= 60 ? '1 hr' : `${min} min`}.` }];
  });
}

// A sign-in that runs out within three days. The active one is kept alive by using Claude Code; others need Reconnect.
const EXPIRY_WARN = 3 * 864e5;
function expiryAlert(label, expiresAt, active, now = Date.now()) {
  const left = expiresAt - now;
  if (!(left > 0 && left <= EXPIRY_WARN)) return null;
  const days = Math.ceil(left / 864e5), when = days <= 1 ? 'within a day' : `in ${days} days`;
  return { key: `${label}|${expiresAt}`, text: active ? `${label}'s sign-in expires ${when}. Use Claude Code to keep it signed in.`
    : `${label}'s sign-in expires ${when}. Open Switcher to reconnect.` };
}

// --- config: ~/.claude-profiles/.switcher.json holds the session manager, app settings and account labels ---
const configFile = () => path.join(root(), '.switcher.json');
const readConfig = () => readJson(configFile()) || {};
const writeConfig = (patch) => writeAtomic(configFile(), JSON.stringify({ ...readConfig(), ...patch }, null, 2));

const DEFAULT_SETTINGS = { startAtLogin: false, notify: true, resetAlerts: false, autoUpdate: true, autoSwitch: false, autoSwitchSkip: [], seamless: false, trusted: [], shortcut: 'CommandOrControl+Shift+Alt+S', trayHintShown: false };
const getSettings = () => ({ ...DEFAULT_SETTINGS, ...readConfig().settings });
function setSettings(patch = {}) {
  const next = getSettings();
  for (const k of ['startAtLogin', 'notify', 'resetAlerts', 'autoUpdate', 'autoSwitch', 'seamless', 'trayHintShown']) if (k in patch) next[k] = !!patch[k];
  if ('autoSwitchSkip' in patch) next.autoSwitchSkip = [...new Set([].concat(patch.autoSwitchSkip).map(String))].slice(0, 200); // accounts left out
  if ('trusted' in patch) next.trusted = [...new Set([].concat(patch.trusted).map(String))].slice(0, 200); // may continue open sessions
  if ('shortcut' in patch) {
    const s = String(patch.shortcut ?? '');
    if (s.length > 60 || !/^[\w+\-=[\];',./\\`]*$/.test(s)) throw new Error("That shortcut isn't valid.");
    next.shortcut = s;
  }
  const prev = readConfig().settings;
  writeConfig({ settings: next });
  if ('seamless' in patch || 'trusted' in patch) {
    try { syncSeamless(); } catch (e) { writeConfig({ settings: prev }); throw e; } // e.g. settings.json isn't JSON: the switch stays as it was
    try { refreshFolders(); } catch {} // the launcher carries each folder account's trust
  }
  return next;
}

// Display name, colour label and pin per account. The folder name never changes, so logins and bindings stay put.
const LABEL_COLORS = ['coral', 'amber', 'green', 'teal', 'stone'];
function setAccountMeta({ name, label, color, pinned } = {}) {
  checkName(name);
  if (!fs.existsSync(profileDir(name))) throw new Error(`"${name}" doesn't exist.`);
  const accounts = readConfig().accounts || {};
  const m = { ...accounts[name] };
  if (label !== undefined) {
    const l = String(label).trim().slice(0, 40);
    if (l && l !== name) m.label = l; else delete m.label;
  }
  if (color !== undefined) {
    if (color && !LABEL_COLORS.includes(color)) throw new Error('Unknown colour label.');
    if (color) m.color = color; else delete m.color;
  }
  if (pinned !== undefined) { if (pinned) m.pinned = true; else delete m.pinned; }
  writeConfig({ accounts: { ...accounts, [name]: m } });
}
function reorder(order) {
  if (!Array.isArray(order)) throw new Error('Order must be a list of account names.');
  order.forEach(checkName);
  writeConfig({ order: [...new Set(order)] });
}

// --- folder accounts: Claude Code for VS Code uses one account in a folder and everything inside it ---
// VS Code starts Claude through our launcher (its claudeCode.claudeProcessWrapper setting), which sets CLAUDE_CONFIG_DIR
// from the folder Claude starts in. That makes the profile's login live, so a folder account can't also be the active
// login (two live copies of one refresh token log each other out), and Switcher never refreshes it.
const norm = (p) => (process.platform === 'linux' ? p : p.toLowerCase()); // Windows and macOS ignore case by default
const foldersOf = (name, projects = readConfig().projects || {}) => Object.keys(projects).filter((f) => projects[f] === name);

// The profile folder for a working directory, or null for the active login. The deepest matching folder wins.
// A folder whose account is the active login needs no override: Claude Code already runs that login from ~/.claude, and a second
// live copy of one refresh token would log the other out.
function isActive(name) {
  const p = loadProfile(name), cur = activeKey();
  return !!(p && cur && profileKey(name, p.oauth) === cur);
}
function configDirFor(cwd) {
  const projects = readConfig().projects || {};
  const here = norm(path.resolve(cwd));
  const hit = Object.keys(projects).sort((a, b) => b.length - a.length)
    .find((f) => here === norm(f) || here.startsWith(norm(f) + path.sep));
  return hit && !isActive(projects[hit]) ? profileDir(projects[hit]) : null;
}

function bind(folder, name) {
  checkName(name);
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('Choose a folder.');
  const f = path.resolve(folder);
  if (path.parse(f).root === f) throw new Error('Choose a project folder, not a whole drive.');
  if (!fs.statSync(f, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${f} isn't a folder.`);
  const p = loadProfile(name);
  if (!p) throw new Error(`"${name}" has no saved login yet.`);
  const projects = readConfig().projects || {};
  for (const k of Object.keys(projects)) if (norm(k) === norm(f)) delete projects[k]; // a folder has one account
  projects[f] = name;
  writeConfig({ projects });
  refreshFolders();
  return f;
}

function unbind(folder) {
  const projects = readConfig().projects || {};
  for (const k of Object.keys(projects)) if (norm(k) === norm(String(folder))) delete projects[k];
  writeConfig({ projects });
  refreshFolders();
}

// Your own Claude Code setup and session history, linked into folder accounts' profiles so nothing goes missing there and
// VS Code still lists their sessions. Login, policy limits and remote settings belong to an account or organisation: not shared.
const SHARED = ['settings.json', 'CLAUDE.md', 'keybindings.json', 'agents', 'commands', 'skills', 'plugins', 'hooks', 'output-styles',
  'projects', 'history.jsonl', 'file-history', 'todos', 'plans', 'session-env', 'shell-snapshots', 'paste-cache', 'sessions', 'ide'];
function shareSetup(dir) {
  for (const e of SHARED) {
    const from = path.join(os.homedir(), '.claude', e), to = path.join(dir, e);
    const st = fs.statSync(from, { throwIfNoEntry: false });
    if (!st || fs.lstatSync(to, { throwIfNoEntry: false })) continue; // never replace what's already there
    // shortcut: without Windows Developer Mode a file gets a hard link, which goes stale if Claude Code replaces the file; upgrade if that bites
    try { fs.symlinkSync(from, to, st.isDirectory() ? 'junction' : 'file'); } catch (err) { if (!st.isFile()) throw err; fs.linkSync(from, to); }
  }
}

// Re-links the shared setup (new files in ~/.claude) and rewrites the macOS/Linux launcher: a shell script with the folders
// baked in. Windows can't start a script from VS Code, so there Switcher.exe itself is the launcher (see main.js).
const launcherFile = () => path.join(root(), 'claude-launcher.sh');
function refreshFolders() {
  const projects = readConfig().projects || {};
  for (const name of new Set(Object.values(projects))) if (fs.existsSync(profileDir(name))) shareSetup(profileDir(name));
  if (process.platform === 'win32') return;
  const cases = Object.keys(projects).filter((f) => !isActive(projects[f])).sort((a, b) => b.length - a.length)
    .map((f) => `  ${shq(f)}|${shq(f)}/*) CLAUDE_CONFIG_DIR=${shq(profileDir(projects[f]))}; export CLAUDE_CONFIG_DIR${seamlessOn() ? `; s=${shq(folderDialog(projects[f]))}` : ''} ;;`);
  const pass = seamlessOn() ? ['case "${s:+ $* }" in *" --settings"*) ;; *" --input-format"*) set -- "$@" --settings "$s" ;; esac'] : []; // = launchArgs
  writeAtomic(launcherFile(), ['#!/bin/sh', '# Written by Switcher: starts Claude Code with the account set for the folder it runs in.',
    's=', 'case "$PWD" in', ...cases, 'esac', ...pass, 'exec "$@"', ''].join('\n'));
  fs.chmodSync(launcherFile(), 0o755);
}

// --- session manager: keeps a 5-hour window running on every account ---
const sessionStatus = {}; // name -> { at, error? } for the last start attempt
const getSessions = () => { const c = readConfig(); return { autoStart: !!c.autoStart, message: c.message || 'hi', status: sessionStatus }; };

function setSessions({ autoStart, message } = {}) {
  writeConfig({ autoStart: !!autoStart, message: String(message ?? '').trim().slice(0, 500) || 'hi' });
  if (autoStart) keepSessions();
  return getSessions();
}

// Smallest Claude Code run that still counts as usage: Haiku, no tools, MCP servers, plugins or user hooks.
// shell on Windows so claude.cmd (npm installs) works too; every arg is a constant and the message goes in on stdin.
const WIN = process.platform === 'win32';
const PING_ARGS = ['-p', '--model', 'haiku', '--tools', WIN ? '""' : '', '--strict-mcp-config', '--disable-slash-commands',
  '--setting-sources', 'project', '--no-session-persistence'];

function runClaude(message, env) {
  return new Promise((resolve, reject) => {
    const opts = { env, cwd: root(), shell: WIN, windowsHide: true, timeout: 120e3 };
    const p = WIN ? cp.spawn(`claude ${PING_ARGS.join(' ')}`, opts) : cp.spawn('claude', PING_ARGS, opts);
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.stdout.resume();
    p.on('error', (e) => reject(e.code === 'ENOENT' ? new Error('Could not find the claude command.') : e));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`claude exited with code ${code}. ${err.trim().slice(0, 200)}`))));
    p.stdin.end(message);
  });
}

async function startSession(name) {
  const dir = profileDir(name);
  const f = path.join(dir, '.credentials.json');
  const p = loadProfile(name);
  if (!p) throw new Error(`"${name}" has no saved login yet.`);
  const mine = profileKey(name, p.oauth);
  const active = mine !== null && mine === activeKey();
  const env = { ...process.env };
  delete env.CLAUDECODE;
  // The active login lives in Claude Code's default location and only Claude Code may refresh it; others run from their profile.
  if (active) delete env.CLAUDE_CONFIG_DIR;
  else env.CLAUDE_CONFIG_DIR = dir;
  if (MAC && !active) kcWrite(serviceFor(dir), KC_ACCOUNTS[0], fs.readFileSync(f, 'utf8')); // macOS Claude Code reads the Keychain first
  try {
    await runClaude(getSessions().message, env);
  } finally {
    if (MAC && !active) { const r = kcRead(serviceFor(dir)); if (readJsonStr(r?.raw)?.claudeAiOauth) writeAtomic(f, r.raw); }
  }
}

let keeping = false;
async function keepSessions() {
  if (keeping || !getSessions().autoStart || !fs.existsSync(root())) return;
  keeping = true;
  try {
    for (const name of names()) {
      // 30-min cool-down per account, so a failing or not-yet-counted start never loops.
      if (!loadProfile(name) || Date.now() - (sessionStatus[name]?.at ?? 0) < 30 * 60e3) continue;
      try {
        const { session, week } = await api.usage(name);
        if (session.resetsAt && Date.parse(session.resetsAt) > Date.now()) continue; // a window is already running
        // Weekly limit used up: a start message can't run until the week resets (unless that reset already passed).
        if (week.pct >= 100 && !(week.resetsAt && Date.parse(week.resetsAt) <= Date.now())) continue;
        await api.startSession(name);
        sessionStatus[name] = { at: Date.now() };
        if (usageCache[name]) { usageCache[name].at = 0; saveUsageCache(); } // next check shows the new window (still honours a 429 wait)
      } catch (e) {
        sessionStatus[name] = { at: Date.now(), error: e.message };
      }
    }
  } finally {
    keeping = false;
  }
}

// One token-touching operation at a time, so a refresh never races a switch copying the same profile.
let lock = Promise.resolve();
const serial = (fn) => (arg) => (lock = lock.then(() => fn(arg), () => fn(arg)));
const api = { use: serial(use), remove: serial(remove), relogin: serial(relogin), usage: serial(usage), startSession: serial(startSession) };

module.exports = {
  list, startLogin, ...api, retryUsage, getSessions, setSessions, keepSessions,
  syncSeamless, launchArgs,
  bind, unbind, configDirFor, refreshFolders, launcherFile,
  getSettings, setSettings, setAccountMeta, reorder, bestAccount, autoSwitchTarget, usageAlerts, resetSoon, expiryAlert, LABEL_COLORS,
  kcWrite, privateScript, pruneBackups, // for the tests; the app only calls kcWrite on macOS
};
