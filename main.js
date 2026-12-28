const { app, BrowserWindow, ipcMain, nativeTheme, shell, Tray, Menu, nativeImage, Notification, globalShortcut, screen, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('./core');
const { statusTag } = require('./tags');

// Windows launcher for folder accounts: VS Code's claudeCode.claudeProcessWrapper runs `Switcher.exe <claude> <args>`.
// Start Claude with the account set for the folder it runs in, hand it our pipes, and exit with its code.
const launch = process.argv.slice(process.defaultApp ? 2 : 1);
if (process.platform === 'win32' && path.isAbsolute(launch[0] || '') && /^claude(\.exe)?$/i.test(path.basename(launch[0]))) {
  app.disableHardwareAcceleration();
  app.setPath('userData', path.join(os.tmpdir(), 'switcher-launcher')); // stay out of the running app's browser profile
  const dir = core.configDirFor(process.cwd());
  const child = cp.spawn(launch[0], core.launchArgs(process.cwd(), launch.slice(1)), { stdio: 'inherit', windowsHide: true, env: dir ? { ...process.env, CLAUDE_CONFIG_DIR: dir } : process.env });
  child.on('error', (e) => { process.stderr.write(`Switcher couldn't start Claude Code: ${e.message}\n`); app.exit(1); });
  child.on('exit', (code) => app.exit(code ?? 1));
  return; // CommonJS module: skip the app below
}

// Apps started from the macOS Dock/Finder or a Linux app menu don't get the login shell's PATH, so `claude`
// (in ~/.local/bin, Homebrew, npm's bin...) wouldn't be found. Ask the user's shell once, plus the usual install dirs.
if (process.platform !== 'win32') {
  try {
    const out = cp.execFileSync(process.env.SHELL || '/bin/sh', ['-ilc', 'echo __PATH__; printenv PATH'],
      { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    const found = out.split('__PATH__\n')[1]?.split('\n')[0].trim();
    if (found) process.env.PATH = found;
  } catch {}
  const home = os.homedir();
  process.env.PATH = [process.env.PATH, `${home}/.local/bin`, `${home}/.claude/local`, '/opt/homebrew/bin', '/usr/local/bin'].join(path.delimiter);
}

// shortcut: macOS only installs updates into apps signed with an Apple Developer ID, which these builds aren't,
// so there the Update button opens the release page; sign the mac build to use quitAndInstall there too.
const LINK_ONLY = process.platform === 'darwin';
// Settings → General → Download updates automatically: off means Switcher only says an update exists and opens its release page.
const linkOnly = () => LINK_ONLY || !core.getSettings().autoUpdate;
let downloaded = false; // an update is on disk, ready for quitAndInstall
const RELEASE_PAGE = 'https://github.com/Harshul1484/switcher/releases/tag/v';
const MAC = process.platform === 'darwin';
const preload = path.join(__dirname, 'preload.js');
// Windows and macOS take the app icon from the installed app (build/icon.ico, build/icon.icns); Linux windows and
// notifications need it passed in.
const linuxIcon = process.platform === 'linux' ? { icon: path.join(__dirname, 'assets', 'icon.png') } : {};
const bg = () => (nativeTheme.shouldUseDarkColors ? '#181715' : '#faf9f5');
const labelOf = (p) => p.label || p.name;
const pretty = (acc) => acc.split('+').map((k) => ({ CommandOrControl: MAC ? 'Cmd' : 'Ctrl', Alt: MAC ? 'Option' : 'Alt' }[k] || k)).join('+');

let win, quick, tray, trayPop, trayClosedAt = 0, quitting = false;
let update = {}; // { state: 'checking' | 'latest' | 'error' | 'downloading' | 'ready', version, percent }
const BUSY = ['checking', 'downloading', 'ready']; // no new check while one of these is under way

// --- windows ---
function createWindow(show) {
  win = new BrowserWindow({
    width: 1080, height: 700, minWidth: 420, minHeight: 480, show, autoHideMenuBar: true, title: 'Switcher',
    backgroundColor: bg(), webPreferences: { preload }, ...linuxIcon,
  });
  win.loadFile('index.html');
  // Closing hides to the tray, so the session manager and notifications keep running. Quit is in the tray menu.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!MAC && !core.getSettings().trayHintShown) {
      notify('Still running in the tray. Quit from there.');
      core.setSettings({ trayHintShown: true });
    }
  });
}

function showWindow() {
  quick?.hide();
  trayPop?.hide();
  if (!win || win.isDestroyed()) return createWindow(true);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function openQuick() {
  if (!quick || quick.isDestroyed()) {
    quick = new BrowserWindow({
      width: 560, height: 440, show: false, frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true,
      fullscreenable: false, backgroundColor: bg(), webPreferences: { preload },
    });
    quick.loadFile('quick.html');
    quick.on('blur', () => quick.hide());
  }
  if (MAC) app.focus({ steal: true }); // a background app can't take focus otherwise
  quick.center();
  quick.show();
  quick.focus();
  quick.webContents.send('quick-open');
}

// Tray popup (Windows, macOS): every account with a session ring and a weekly bar, which a native menu can't draw.
function openTrayPopup() {
  if (Date.now() - trayClosedAt < 300) return; // this click is the one that just closed it
  if (!trayPop || trayPop.isDestroyed()) {
    trayPop = new BrowserWindow({
      width: 340, height: 460, show: false, frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true,
      fullscreenable: false, backgroundColor: bg(), webPreferences: { preload },
    });
    trayPop.loadFile('tray.html');
    trayPop.on('blur', () => { trayPop.hide(); trayClosedAt = Date.now(); });
  }
  placeTrayPopup();
  if (MAC) app.focus({ steal: true });
  trayPop.show();
  trayPop.focus();
  trayPop.webContents.send('tray-open');
}
// Windows: pinned to the corner by the clock, just off the taskbar, like Windows' own flyouts (the icon may sit in the
// hidden-icons flyout, which closes as soon as the popup takes focus). macOS: under the menu-bar icon; kept on screen.
function placeTrayPopup() {
  let b = tray.getBounds();
  if (!b.width) { const p = screen.getCursorScreenPoint(); b = { x: p.x, y: p.y, width: 0, height: 0 }; }
  const { bounds: full, workArea: area } = screen.getDisplayNearestPoint({ x: b.x, y: b.y });
  const [w, h] = trayPop.getSize();
  if (process.platform === 'win32') {
    const gap = 12, left = area.x > full.x, top = area.y > full.y; // where the taskbar is: the clock sits at its far end
    trayPop.setPosition(left ? area.x + gap : area.x + area.width - w - gap, top ? area.y + gap : area.y + area.height - h - gap);
    return;
  }
  const below = b.y < area.y + area.height / 2;
  const x = b.x + b.width / 2 - w / 2, y = below ? b.y + b.height + 6 : b.y - h - 6;
  const clamp = (v, lo, hi) => Math.round(Math.min(Math.max(v, lo), hi));
  trayPop.setPosition(clamp(x, area.x + 8, area.x + area.width - w - 8), clamp(y, area.y + 8, area.y + area.height - h - 8));
}

// Something changed (switch, label, settings): refresh every window and the tray menu.
function changed() {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('changed');
  rebuildTray();
}

// --- notifications ---
const showing = new Set(); // keep them referenced, or their click handler can be garbage-collected
function notify(body) {
  if (!core.getSettings().notify || !Notification.isSupported()) return;
  const n = new Notification({ title: 'Switcher', body, ...linuxIcon });
  showing.add(n);
  n.on('click', showWindow);
  n.on('close', () => showing.delete(n));
  n.show();
}

async function useAccount(name) {
  const r = await core.use(name);
  changed();
  if (!win?.isFocused()) {
    const p = core.list().profiles.find((x) => x.name === name);
    notify(`Now using ${p ? labelOf(p) : name}. ${r.note}`);
  }
  return r;
}

// Every 5 minutes: compare each account's usage with the last reading and announce crossed thresholds.
// core.usage serves its cache, so this asks Anthropic at most every 10 minutes per account.
const lastUsage = {};
const expiredSeen = new Set();
const announced = new Set(); // reset reminders and expiry warnings already shown (each key is one reset or one expiry)
async function watchUsage() {
  try { core.syncSeamless(); } catch {} // the login may have changed outside Switcher (/login)
  let profiles = [];
  try { profiles = core.list().profiles.filter((p) => p.ready); } catch { return; }
  for (const p of profiles) {
    try {
      const u = await core.usage(p.name);
      expiredSeen.delete(p.name);
      const resets = core.getSettings().resetAlerts;
      for (const a of resets ? core.resetSoon(labelOf(p), u) : []) if (!announced.has(a.key)) { announced.add(a.key); notify(a.text); }
      for (const a of core.usageAlerts(labelOf(p), lastUsage[p.name], u)) {
        if (a.kind === 'weekReset' && !resets) continue;
        const best = p.active && (a.kind === 'sessionFull' || a.kind === 'weekFull') && core.bestAccount();
        const bestP = best && best !== p.name && profiles.find((x) => x.name === best);
        notify(a.text + (bestP ? ` Most left: ${labelOf(bestP)}.` : ''));
      }
      lastUsage[p.name] = u;
    } catch (e) {
      if (e.name === 'Expired' && !expiredSeen.has(p.name)) {
        expiredSeen.add(p.name);
        notify(`${labelOf(p)}'s login expired. Open Switcher to reconnect.`);
      }
    }
  }
  for (const p of profiles) { // a sign-in about to run out: warn once, three days ahead
    const w = core.expiryAlert(labelOf(p), p.signInExpiresAt, p.active);
    if (w && !announced.has(w.key)) { announced.add(w.key); notify(w.text); }
  }
  await autoSwitch();
  rebuildTray();
}

// Auto switch (Settings): the active account ran out, so move to the one with the most left. r.note says what that means for open sessions.
let autoSwitchErr = '';
async function autoSwitch() {
  const to = core.autoSwitchTarget();
  if (!to) return;
  const all = core.list().profiles, from = all.find((p) => p.active), next = all.find((p) => p.name === to);
  try {
    const r = await core.use(to);
    autoSwitchErr = '';
    changed();
    notify(`Switched to ${labelOf(next)}: ${labelOf(from)} hit its limit. ${r.note}`);
  } catch (e) {
    if (e.message !== autoSwitchErr) notify(`Couldn't switch to ${labelOf(next)}. ${e.message}`); // once per distinct error, not every 5 minutes
    autoSwitchErr = e.message;
  }
}

// --- tray / menu bar ---
function trayIcon() {
  const dir = path.join(__dirname, 'assets');
  if (MAC) {
    const i = nativeImage.createFromPath(path.join(dir, 'trayTemplate.png')); // macOS tints template images itself
    i.setTemplateImage(true);
    return i;
  }
  return nativeImage.createFromPath(path.join(dir, process.platform === 'win32' ? 'tray.png' : 'tray@2x.png'));
}

// Linux: Tray.setTitle (text beside the icon) is macOS-only, so the icon itself carries the active account's session ring and %.
let iconPage, ringShown;
async function ringIcon(p) {
  iconPage ??= (async () => { const w = new BrowserWindow({ show: false }); await w.loadURL('about:blank'); return w; })();
  const url = await (await iconPage).webContents.executeJavaScript(`(() => {
    const p = ${p}, c = document.createElement('canvas'), g = c.getContext('2d');
    c.width = c.height = 44; g.lineWidth = 5; g.lineCap = 'round';
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.beginPath(); g.arc(22, 22, 18, 0, 7); g.stroke();
    if (p > 0) { g.strokeStyle = p >= 80 ? '#e57373' : '#cc785c'; g.beginPath(); g.arc(22, 22, 18, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(p, 100) / 100); g.stroke(); }
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '600 ' + (p > 99 ? 15 : 20) + 'px sans-serif';
    g.fillText(String(p), 22, 23);
    return c.toDataURL();
  })()`);
  return nativeImage.createFromBuffer(Buffer.from(url.split(',')[1], 'base64'), { scaleFactor: 2 });
}

function rebuildTray() {
  if (!tray) return;
  let profiles = [], best = null;
  try { profiles = core.list().profiles.filter((p) => p.ready); best = core.bestAccount(); } catch {}
  const s = core.getSettings();
  const active = profiles.find((p) => p.active);
  const managed = core.getSessions().autoStart;
  const tagOf = (p) => statusTag({ usage: lastUsage[p.name], error: expiredSeen.has(p.name) ? 'Expired' : null, active: p.active, best: p.name === best, expiresAt: p.signInExpiresAt, managed, pinned: p.pinned });
  const tagText = (p) => tagOf(p)?.text;
  const usageText = (u) => (u ? `${Math.round(u.session.pct)}% session · ${Math.round(u.week.pct)}% week` : '');
  const au = active && usageText(lastUsage[active.name]);
  tray.setToolTip(active ? `Switcher · ${labelOf(active)}${au ? ` · ${au}` : ''}` : 'Switcher');
  // Windows and macOS open the popup on a click; Linux trays (AppIndicator) only show a menu, so usage goes in its labels
  // and in the icon itself.
  if (process.platform !== 'linux') return;
  const pct = lastUsage[active?.name] ? Math.round(lastUsage[active.name].session.pct) : null;
  if (pct !== ringShown) { ringShown = pct; (pct == null ? Promise.resolve(trayIcon()) : ringIcon(pct)).then((i) => tray.setImage(i)).catch(() => {}); }
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: profiles.length ? 'Use account' : 'No accounts yet', enabled: false },
    ...profiles.map((p) => ({
      label: labelOf(p) + (lastUsage[p.name] ? `   ${usageText(lastUsage[p.name])}` : '') + (tagText(p) ? `  (${tagText(p)})` : ''),
      type: 'radio', checked: p.active,
      click: () => useAccount(p.name).catch((e) => { notify(e.message); rebuildTray(); }),
    })),
    { type: 'separator' },
    { label: s.shortcut ? `Quick switcher    ${pretty(s.shortcut)}` : 'Quick switcher', click: openQuick },
    { label: 'Open Switcher', click: showWindow },
    { type: 'separator' },
    { label: 'Start at login', type: 'checkbox', checked: s.startAtLogin, enabled: app.isPackaged,
      click: (i) => applySettings({ startAtLogin: i.checked }).catch(rebuildTray) },
    { label: 'Quit Switcher', click: () => { quitting = true; app.quit(); } },
  ]));
}

// --- settings that touch the OS: global shortcut, start at login ---
function registerShortcut(acc) {
  globalShortcut.unregisterAll();
  if (!acc) return true;
  try { return globalShortcut.register(acc, openQuick); } catch { return false; }
}

function setLoginItem(on) {
  if (!app.isPackaged) return; // a dev run would register the bare Electron binary
  if (process.platform === 'linux') {
    const f = path.join(os.homedir(), '.config', 'autostart', 'switcher.desktop');
    if (!on) return fs.rmSync(f, { force: true });
    fs.mkdirSync(path.dirname(f), { recursive: true });
    // An AppImage runs from a temporary mount, so point at the .AppImage file itself.
    fs.writeFileSync(f, `[Desktop Entry]\nType=Application\nName=Switcher\nExec="${process.env.APPIMAGE || process.execPath}" --hidden\nX-GNOME-Autostart-enabled=true\n`);
    return;
  }
  app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
}

// The value for VS Code's claudeCode.claudeProcessWrapper; empty in a Windows dev run (the bare Electron binary can't be it).
const launcher = () => (process.platform !== 'win32' ? core.launcherFile() : app.isPackaged ? process.execPath : '');
const settingsForUI = () => ({ ...core.getSettings(), loginSupported: app.isPackaged, launcher: launcher() });
async function applySettings(patch) {
  const prev = core.getSettings();
  const next = core.setSettings(patch); // validates
  if (next.shortcut !== prev.shortcut && !registerShortcut(next.shortcut)) {
    core.setSettings({ shortcut: prev.shortcut });
    registerShortcut(prev.shortcut);
    throw new Error(`${pretty(next.shortcut)} is already used by another app. Try a different shortcut.`);
  }
  if (next.startAtLogin !== prev.startAtLogin) setLoginItem(next.startAtLogin);
  if (next.autoUpdate !== prev.autoUpdate && !downloaded && update.state === 'ready') update = {}; // an "available" notice from the other mode
  rebuildTray();
  return settingsForUI();
}

// --- IPC: the only functions the windows can call ---
const api = {
  list: core.list, add: core.startLogin, use: useAccount, relogin: core.relogin, usage: core.usage, retryUsage: core.retryUsage,
  remove: async (name) => { await core.remove(name); changed(); },
  meta: (m) => { core.setAccountMeta(m); changed(); },
  reorder: (order) => { core.reorder(order); changed(); },
  pickFolder: async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a folder', buttonLabel: 'Use this folder', properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0] || null;
  },
  bind: ({ folder, name } = {}) => { core.bind(folder, name); changed(); },
  unbind: (folder) => { core.unbind(folder); changed(); },
  best: core.bestAccount,
  sessions: core.getSessions, setSessions: core.setSessions,
  settings: settingsForUI, setSettings: applySettings,
  hideQuick: () => quick?.hide(),
  openQuick: () => { trayPop?.hide(); openQuick(); },
  hideTray: () => trayPop?.hide(),
  fitTray: (h) => { if (!trayPop || !Number.isFinite(h)) return; trayPop.setSize(340, Math.round(Math.min(Math.max(h, 120), 640))); placeTrayPopup(); },
  quit: () => { quitting = true; app.quit(); },
  showMain: showWindow,
  notes: () => require('./release-notes.json'),
  update: () => ({ current: app.getVersion(), ...update }),
  checkUpdate: () => { // Settings → Check for updates
    if (!app.isPackaged) return { current: app.getVersion(), state: 'dev' };
    if (!BUSY.includes(update.state)) {
      update = { state: 'checking' };
      autoUpdater.autoDownload = !linkOnly();
      autoUpdater.checkForUpdates().catch(() => { if (update.state === 'checking') update = { state: 'error' }; });
    }
    return { current: app.getVersion(), ...update };
  },
  installUpdate: () => (linkOnly() || !downloaded ? shell.openExternal(RELEASE_PAGE + update.version) : autoUpdater.quitAndInstall(true, true)), // silent install, then relaunch
};
ipcMain.handle('call', (_e, fn, arg) => {
  if (!Object.hasOwn(api, fn)) throw new Error(`Unknown call ${fn}`);
  return api[fn](arg);
});

// --- start-up ---
if (!app.requestSingleInstanceLock()) app.quit(); // already running: the first copy shows its window instead
else {
  app.on('second-instance', showWindow);
  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('local.switcher.app'); // Windows files notifications under this ID
    // Launched by "Start at login": stay in the tray.
    const hidden = process.argv.includes('--hidden') || (MAC && app.getLoginItemSettings().wasOpenedAtLogin);
    createWindow(!hidden);
    tray = new Tray(trayIcon());
    if (process.platform === 'win32') tray.on('click', showWindow); // left click opens; right click shows the popup
    if (process.platform !== 'linux') tray.on('right-click', openTrayPopup);
    if (MAC) tray.on('click', openTrayPopup);
    const s = core.getSettings();
    registerShortcut(s.shortcut);
    setLoginItem(s.startAtLogin); // re-applied each start, so the path stays right after updates
    try { core.refreshFolders(); } catch {} // links setup files added to ~/.claude since, rewrites the launcher
    rebuildTray();
    setInterval(rebuildTray, 60e3); // picks up accounts added in the main window
    core.keepSessions();
    setInterval(core.keepSessions, 5 * 60e3);
    watchUsage();
    try { core.pruneBackups(); } catch {} // old installs piled up one backup per switch
    setInterval(watchUsage, 5 * 60e3);
    app.on('activate', showWindow); // macOS: clicking the Dock icon

    // Updates come from GitHub Releases (latest.yml / latest-mac.yml / latest-linux.yml); a downloaded update also installs on quit.
    if (!app.isPackaged) return;
    autoUpdater.autoDownload = !linkOnly();
    autoUpdater.autoInstallOnAppQuit = !linkOnly();
    autoUpdater.on('update-available', (i) => {
      update = linkOnly() ? { state: 'ready', version: i.version } : { state: 'downloading', version: i.version, percent: 0 };
      if (linkOnly()) notify(`Switcher ${i.version} is available.`); // clicking it opens Switcher
    });
    autoUpdater.on('download-progress', (p) => (update = { ...update, state: 'downloading', percent: p.percent }));
    autoUpdater.on('update-downloaded', (i) => {
      downloaded = true;
      update = { state: 'ready', version: i.version };
      notify(`Switcher ${i.version} is ready. Restart to update.`);
    });
    autoUpdater.on('update-not-available', () => (update = { state: 'latest' }));
    autoUpdater.on('error', () => { if (update.state !== 'ready') update = update.state === 'checking' ? { state: 'error' } : {}; }); // offline: retry next round
    // Like other desktop apps: check at start and every hour, download in the background, then offer "Restart to update".
    const check = () => {
      if (BUSY.includes(update.state)) return;
      autoUpdater.autoDownload = !linkOnly(); // the setting can change while running
      autoUpdater.autoInstallOnAppQuit = !linkOnly();
      autoUpdater.checkForUpdates().catch(() => {});
    };
    check();
    setInterval(check, 3600e3);
  });
}
app.on('before-quit', () => { quitting = true; }); // also covers Cmd+Q and quitAndInstall
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { if (!MAC) app.quit(); });
