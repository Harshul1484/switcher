const $ = (id) => document.getElementById(id);
const MAC = navigator.userAgent.includes('Mac');
const mod = MAC ? 'Cmd' : 'Ctrl';
const COLORS = ['coral', 'amber', 'green', 'teal', 'stone']; // same as core.LABEL_COLORS
// IPC errors arrive as "Error invoking remote method 'call': <Name>: <message>"; Name is Offline/Expired/Error.
function parseError(e) {
  const m = String(e.message).match(/^Error invoking remote method 'call': (\w+): ([\s\S]*)$/);
  return m ? { kind: m[1], text: m[2] } : { kind: 'Error', text: String(e.message) };
}
const clean = (e) => parseError(e).text;
let data = { activeEmail: null, profiles: [] };
const usage = {}; // name -> { at, data } | { at, error }
let loadingUsage = false;
let sessions = { autoStart: false, message: 'hi', status: {} };
let settings = {};
let best = null; // account with the most usage left
let openMenu = null, editing = null, draft = '', dragName = null;
const labelOf = (p) => p.label || p.name;
const tagBadge = (t) => (t ? el('span', { className: `badge ${t.kind}`, textContent: t.text }) : '');

function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

function say(text, err = false) {
  $('msg').textContent = text;
  $('msg').className = err ? 'err' : '';
}

async function run(fn, arg) {
  try { return await window.call(fn, arg); }
  catch (e) { say(clean(e), true); return false; }
}

const button = (label, onclick, className = '') => el('button', { type: 'button', textContent: label, onclick, className });

// Same wording as Claude's usage panel.
function resetText(iso, weekly) {
  if (!iso) return 'Starts with your first message';
  const t = new Date(iso);
  if (weekly) return `Resets ${t.toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit' })}`;
  const min = Math.max(0, Math.round((t - Date.now()) / 60e3));
  return `Resets in ${min >= 60 ? `${Math.floor(min / 60)} hr ` : ''}${min % 60} min`;
}

function meter(label, w, weekly) {
  return el('div', { className: 'meter' },
    el('div', {}, label, el('small', { textContent: resetText(w.resetsAt, weekly) })),
    el('progress', { max: 100, value: w.pct, className: w.pct >= 80 ? 'high' : '', ariaLabel: `${label} usage` }),
    el('span', { className: 'pct', textContent: `${Math.round(w.pct)}% used` }));
}

function usageBlock(name) {
  const u = usage[name];
  if (!u) return el('small', { className: 'usage', textContent: 'Loading usage...' });
  if (u.error) {
    return el('div', { className: 'usage problem' }, el('small', { className: 'err', textContent: u.error }),
      ['Offline', 'Expired', 'Limited'].includes(u.kind) ? button('Reconnect', () => reconnect(name, u.kind)) : '');
  }
  const asOf = u.data.stale && new Date(u.data.stale).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const p = data.profiles.find((x) => x.name === name), exp = p?.signInExpiresAt;
  const expiring = exp > Date.now() && exp - Date.now() <= 3 * 864e5; // same window as the notification and the tag
  const day = expiring && new Date(exp).toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit' });
  return el('div', { className: 'usage' }, meter('Current session', u.data.session, false), meter('This week', u.data.week, true),
    asOf ? el('div', { className: 'problem' },
      el('small', { textContent: `Updated ${asOf}` }),
      button('Reconnect', () => reconnect(name, 'Limited'))) : '',
    expiring ? el('div', { className: 'problem' },
      el('small', { textContent: p.active ? `Sign-in expires ${day}. Use Claude Code to keep it signed in.` : `Sign-in expires ${day}. Reconnect to keep it.` }),
      p.active ? '' : button('Reconnect', () => reconnect(name, 'Expired'))) : '');
}

function managerLine(name) {
  const st = sessions.status[name];
  if (!sessions.autoStart || !st || (st.error && st.error === usage[name]?.error)) return ''; // card already says it
  const time = new Date(st.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return st.error
    ? el('small', { className: 'manager err', textContent: `Session manager couldn't start a session (${time}): ${st.error}` })
    : el('small', { className: 'manager', textContent: `Session manager started a session at ${time}` });
}

// --- the ⋯ menu: rename, pin, colour, order, remove ---
function cardMenu(p, i) {
  const item = (text, onclick, disabled = false, cls = '') => el('button', {
    type: 'button', className: `menu-item ${cls}`, textContent: text, disabled, role: 'menuitem',
    onclick: (e) => { e.stopPropagation(); onclick(); },
  });
  const sameGroup = (j) => data.profiles[j] && data.profiles[j].pinned === p.pinned; // order moves within pinned / unpinned
  return el('div', { className: 'menu', role: 'menu', ariaLabel: `Actions for ${labelOf(p)}`, onclick: (e) => e.stopPropagation() },
    item('Rename', () => { editing = p.name; draft = labelOf(p); openMenu = null; render(); }),
    item(p.pinned ? 'Unpin' : 'Pin to top', () => meta({ name: p.name, pinned: !p.pinned })),
    el('div', { className: 'swatches', role: 'group', ariaLabel: 'Colour label' },
      ...['', ...COLORS].map((c) => el('button', {
        type: 'button', className: `swatch ${c || 'none'}${(p.color || '') === c ? ' on' : ''}`,
        title: c ? `${c[0].toUpperCase()}${c.slice(1)}` : 'No colour', ariaLabel: c ? `${c} label` : 'No colour label',
        ariaPressed: String((p.color || '') === c),
        onclick: (e) => { e.stopPropagation(); meta({ name: p.name, color: c }); },
      }))),
    item('Move up', () => move(i, -1), !sameGroup(i - 1)),
    item('Move down', () => move(i, 1), !sameGroup(i + 1)),
    item('Remove', () => remove(p.name), false, 'danger'));
}

// --- folder accounts: in a folder, Claude Code in VS Code uses the account picked in Settings; everywhere else, the active one ---
const baseName = (f) => f.split(/[\\/]/).filter(Boolean).pop() || f;
// The folder's parent path, shortened from the left so the part nearest the folder stays; the full path is the tooltip.
const shortPath = (f, max = 40) => {
  const p = f.slice(0, f.length - baseName(f).length).replace(/[\\/]+$/, '');
  if (p.length <= max) return p;
  const t = p.slice(-max), i = t.search(/[\\/]/);
  return '…' + (i < 0 ? t : t.slice(i));
};
const folderChip = (f) => el('span', { className: 'folder', title: f, textContent: baseName(f) });
// Cards show the first three folders, then "+N".
const folderChips = (fs) => [...fs.slice(0, 3).map(folderChip), ...(fs.length > 3 ? [el('span', { className: 'folder', title: fs.slice(3).join('\n'), textContent: `+${fs.length - 3}` })] : [])];

// Errors show inside the pane: the settings dialog is modal, so the sidebar message sits behind it.
async function folderCall(fn, arg) {
  try { await window.call(fn, arg); $('folderMsg').textContent = ''; return true; }
  catch (e) { $('folderMsg').textContent = clean(e); return false; }
  finally { refresh(); }
}
function folderPane() {
  const ready = data.profiles.filter((p) => p.ready);
  const options = (sel) => ready.map((p) => el('option', { value: p.name, textContent: labelOf(p), selected: p.name === sel }));
  const rows = data.profiles.flatMap((p) => p.folders.map((f) => [f, p])).sort(([a], [b]) => a.localeCompare(b));
  $('folderList').replaceChildren(...(rows.length ? rows.map(([f, p]) => {
    const pick = el('select', { ariaLabel: `Account for ${f}`, onchange: () => folderCall('bind', { folder: f, name: pick.value }) }, ...options(p.name));
    return el('div', { className: 'setting folder-row' }, el('div', { className: 'path', title: f }, baseName(f), el('small', { textContent: shortPath(f) })), pick,
      button('×', () => folderCall('unbind', f), 'link'));
  }) : [el('small', { className: 'empty', textContent: 'No folders yet. Claude Code uses the active account everywhere.' })]));
  $('folderAccount').replaceChildren(...options($('folderAccount').value));
  $('folderAdd').querySelector('[type=submit]').disabled = !ready.length;
}
$('folderChoose').onclick = async () => { const f = await window.call('pickFolder').catch(() => null); if (f) $('folderPath').value = f; };
$('folderAdd').onsubmit = async (e) => {
  e.preventDefault();
  if (await folderCall('bind', { folder: $('folderPath').value.trim(), name: $('folderAccount').value })) $('folderPath').value = '';
};

async function meta(m) {
  openMenu = null;
  await run('meta', m);
  refresh();
}

async function reorderTo(names) {
  await run('reorder', names);
  refresh();
}

function move(i, dir) {
  const names = data.profiles.map((x) => x.name);
  [names[i], names[i + dir]] = [names[i + dir], names[i]];
  openMenu = null;
  reorderTo(names);
}

async function saveRename(p) {
  if (editing !== p.name) return;
  editing = null;
  await run('meta', { name: p.name, label: draft });
  refresh();
}

function card(p, i) {
  const plan = usage[p.name]?.data?.plan;
  const title = editing === p.name
    ? el('input', {
      id: 'rename', className: 'rename', value: draft, maxLength: 40, ariaLabel: `Name for ${p.name}`,
      oninput: (e) => (draft = e.target.value),
      onkeydown: (e) => { if (e.key === 'Enter') saveRename(p); if (e.key === 'Escape') { editing = null; render(); } },
      onblur: () => saveRename(p),
    })
    : labelOf(p);
  const info = el('div', {},
    p.color ? el('span', { className: `dot ${p.color}`, ariaHidden: 'true' }) : '', title,
    plan ? el('span', { className: 'plan', textContent: plan }) : '',
    p.pinned ? el('span', { className: 'plan', textContent: 'pinned' }) : '',
    el('small', { textContent: p.ready ? [p.email, p.org].filter(Boolean).join(' · ') : 'Waiting for login in the terminal window...' }),
    p.folders.length ? el('div', { className: 'folders' }, 'Used in', ...folderChips(p.folders)) : '');
  const more = button('⋯', (e) => { e.stopPropagation(); openMenu = openMenu === p.name ? null : p.name; render(); }, 'link more');
  more.ariaLabel = `More actions for ${labelOf(p)}`;
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', String(openMenu === p.name));
  const li = el('li', { draggable: !editing },
    el('div', { className: 'row' }, info,
      tagBadge(statusTag({ usage: usage[p.name]?.data, error: usage[p.name]?.kind, active: p.active, best: p.name === best, expiresAt: p.signInExpiresAt, managed: sessions.autoStart })),
      p.active ? el('span', { className: 'badge', textContent: 'Active' }) : p.ready ? button('Use', () => use(p.name)) : '',
      more, openMenu === p.name ? cardMenu(p, i) : ''),
    p.ready ? usageBlock(p.name) : '',
    p.ready ? managerLine(p.name) : '');
  // Drag to reorder (within pinned / unpinned).
  li.ondragstart = (e) => { dragName = p.name; e.dataTransfer.effectAllowed = 'move'; li.classList.add('dragging'); };
  li.ondragend = () => { dragName = null; render(); };
  li.ondragover = (e) => {
    const from = data.profiles.find((x) => x.name === dragName);
    if (from && from.name !== p.name && from.pinned === p.pinned) { e.preventDefault(); li.classList.add('drop'); }
  };
  li.ondragleave = () => li.classList.remove('drop');
  li.ondrop = (e) => {
    e.preventDefault();
    const names = data.profiles.map((x) => x.name), from = names.indexOf(dragName);
    dragName = null;
    names.splice(from, 1);
    names.splice(i, 0, data.profiles[from].name);
    reorderTo(names);
  };
  return li;
}

function render() {
  if (dragName) return; // rebuilding the list would cancel the drag
  const act = data.profiles.find((p) => p.active);
  $('active').textContent = data.activeEmail
    ? `Active: ${act ? labelOf(act) : 'not saved in Switcher'} (${data.activeEmail})`
    : 'Active: not logged in';
  $('list').replaceChildren(...data.profiles.map(card));
  const input = $('rename');
  if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
}

async function loadSessions() {
  const s = await run('sessions');
  if (s === false) return;
  for (const [name, st] of Object.entries(s.status)) if (usage[name] && st.at > usage[name].at) usage[name].at = 0; // refetch
  sessions = s;
  $('autoStart').checked = s.autoStart;
  if (document.activeElement !== $('message')) $('message').value = s.message;
  render();
  loadUsage();
}

let updateTimer, updateState = {};
async function loadUpdate() {
  const u = await run('update');
  if (u !== false) showUpdate(u);
}
function showUpdate(u) {
  updateState = u;
  const down = u.state === 'downloading', ready = u.state === 'ready';
  const pct = Math.round(u.percent || 0);
  // Sidebar: only while an update downloads or waits for a restart.
  $('update').replaceChildren(
    down ? `Downloading ${u.version} · ${pct}%` : '',
    down ? el('progress', { max: 100, value: pct, ariaLabel: `Downloading version ${u.version}` }) : '',
    ready ? button('Restart to update', () => run('installUpdate'), 'primary') : '');
  // Settings → General: the version and a manual check.
  $('version').textContent = u.current || '';
  $('updateHint').textContent = { checking: 'Checking…', latest: "You're up to date.", error: "Couldn't check. Try again.",
    dev: 'Works in the installed app.', downloading: `Downloading ${u.version} · ${pct}%`, ready: `${u.version} is ready.` }[u.state] || '';
  $('updateHint').classList.toggle('err', u.state === 'error');
  $('checkUpdate').textContent = ready ? 'Restart to update' : 'Check for updates';
  $('checkUpdate').className = ready ? 'primary' : '';
  $('checkUpdate').disabled = ['checking', 'downloading', 'dev'].includes(u.state);
  clearTimeout(updateTimer);
  if (down || u.state === 'checking') updateTimer = setTimeout(loadUpdate, 1000); // follow closely, then back to the 30s poll
}
$('checkUpdate').onclick = async () => {
  if (updateState.state === 'ready') return run('installUpdate');
  const u = await run('checkUpdate');
  if (u !== false) showUpdate(u);
};

async function saveSessions() {
  const s = await run('setSessions', { autoStart: $('autoStart').checked, message: $('message').value });
  if (s !== false) { sessions = s; render(); }
}
$('autoStart').onchange = saveSessions;
$('message').onchange = saveSessions;

// --- settings: start at login, notifications, quick switcher shortcut ---
const prettyKey = (acc) => (acc
  ? acc.split('+').map((k) => ({ CommandOrControl: mod, Control: 'Ctrl', Alt: MAC ? 'Option' : 'Alt' }[k] || k)).join(' + ')
  : 'Off');
const KEYS = {
  Space: 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Backquote: '`', Minus: '-', Equal: '=',
  BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\',
};
const codeKey = (c) => (/^Key[A-Z]$/.test(c) ? c.slice(3) : /^Digit\d$/.test(c) ? c.slice(5) : /^F\d{1,2}$/.test(c) ? c : KEYS[c]);

// Auto switch: which accounts take part (all by default; folder accounts can't be switched to).
function autoList() {
  const skip = settings.autoSwitchSkip || [];
  $('autoList').replaceChildren(...data.profiles.filter((p) => p.ready).map((p) => {
    const box = el('input', { type: 'checkbox', className: 'switch', id: `auto-${p.name}`, checked: !skip.includes(p.name), disabled: !settings.autoSwitch });
    box.setAttribute('role', 'switch');
    box.onchange = () => saveSettings({ autoSwitchSkip: box.checked ? skip.filter((n) => n !== p.name) : [...skip, p.name] });
    return el('div', { className: 'setting' }, el('div', {}, el('label', { htmlFor: box.id, textContent: labelOf(p) }), el('small', { textContent: p.email || '' })), box);
  }));
}

// Seamless switching: the accounts that may continue open sessions (none until you pick them).
function trustList() {
  const on = settings.trusted || [];
  $('trustList').replaceChildren(...data.profiles.filter((p) => p.ready).map((p) => {
    const box = el('input', { type: 'checkbox', className: 'switch', id: `trust-${p.name}`, checked: on.includes(p.name), disabled: !settings.seamless });
    box.setAttribute('role', 'switch');
    box.onchange = () => saveSettings({ trusted: box.checked ? [...on, p.name] : on.filter((n) => n !== p.name) }, 'seamlessErr');
    return el('div', { className: 'setting' }, el('div', {}, el('label', { htmlFor: box.id, textContent: labelOf(p) }), el('small', { textContent: [p.email, p.org].filter(Boolean).join(' · ') })), box);
  }));
}

function showSettings() {
  $('seamless').checked = !!settings.seamless;
  trustList();
  $('autoSwitch').checked = !!settings.autoSwitch;
  autoList();
  $('startAtLogin').checked = settings.startAtLogin;
  $('startAtLogin').disabled = !settings.loginSupported;
  $('notify').checked = settings.notify;
  $('resetAlerts').checked = settings.resetAlerts;
  $('autoUpdate').checked = settings.autoUpdate;
  $('resetAlerts').disabled = !settings.notify;
  if (document.activeElement !== $('shortcut')) $('shortcut').value = prettyKey(settings.shortcut);
  $('launcher').value = settings.launcher || '';
  $('copyLauncher').disabled = !settings.launcher;
  if (!settings.launcher) $('launcherHint').textContent = 'Works in the installed app.';
}

async function loadSettings() {
  try { settings = await window.call('settings'); showSettings(); } catch {}
  $('loginHint').textContent = settings.loginSupported === false ? 'Works in the installed app.' : '';
}

const SHORTCUT_HINT = $('settingsHint').textContent;
const shortcutHint = (text = SHORTCUT_HINT, err = false) => { $('settingsHint').textContent = text; $('settingsHint').classList.toggle('err', err); };
async function saveSettings(patch, errId) {
  if (errId) $(errId).textContent = '';
  try {
    settings = await window.call('setSettings', patch);
    shortcutHint();
  } catch (e) {
    if (errId) $(errId).textContent = clean(e);
    else shortcutHint(clean(e), true);
  }
  showSettings();
}
$('startAtLogin').onchange = () => saveSettings({ startAtLogin: $('startAtLogin').checked });
$('seamless').onchange = () => saveSettings({ seamless: $('seamless').checked }, 'seamlessErr');
$('autoSwitch').onchange = () => saveSettings({ autoSwitch: $('autoSwitch').checked });
$('notify').onchange = () => saveSettings({ notify: $('notify').checked });
$('resetAlerts').onchange = () => saveSettings({ resetAlerts: $('resetAlerts').checked });
$('autoUpdate').onchange = () => saveSettings({ autoUpdate: $('autoUpdate').checked });
$('clearShortcut').onclick = () => saveSettings({ shortcut: '' });
$('copyLauncher').onclick = async () => {
  await navigator.clipboard.writeText($('launcher').value);
  $('copyLauncher').textContent = 'Copied';
  setTimeout(() => ($('copyLauncher').textContent = 'Copy'), 1500);
};
$('shortcut').onfocus = () => { $('shortcut').value = 'Press a key combination...'; };
$('shortcut').onblur = showSettings;
$('shortcut').onkeydown = (e) => {
  if (e.key === 'Tab') return; // keep keyboard navigation
  e.preventDefault();
  if (e.key === 'Escape') return $('shortcut').blur();
  const key = codeKey(e.code);
  if (!key) return; // only a modifier so far
  const mods = [(MAC ? e.metaKey : e.ctrlKey) && 'CommandOrControl', MAC && e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean);
  if (!mods.some((m) => m !== 'Shift')) return shortcutHint(`Include ${mod} or ${MAC ? 'Option' : 'Alt'} in the shortcut.`, true);
  saveSettings({ shortcut: [...mods, key].join('+') }).then(() => $('shortcut').blur());
};

// --- settings dialog: sections on the left, like Claude's ---
const dialog = $('settingsDialog');
function showPane(id) {
  for (const b of document.querySelectorAll('.nav-item')) {
    const on = b.dataset.pane === id;
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    $(b.dataset.pane).hidden = !on;
  }
  if (id !== 'paneFolders') guide.classList.remove('open');
  else firstGuide();
}
// --- Folder accounts: the "Set up VS Code" side panel. It opens by itself the first time the pane is shown. ---
const guide = $('guide');
for (const k of guide.querySelectorAll('[data-mod]')) k.textContent = mod; // Ctrl or Cmd
// On a Mac the pictures come from assets/guide/mac/ (same file names) when they exist; until then the Windows ones stay, with the note.
if (MAC) {
  $('guideShots').hidden = true;
  for (const pic of guide.querySelectorAll('picture')) {
    const img = pic.querySelector('img'), still = pic.querySelector('source');
    const win = [img.getAttribute('src'), still.getAttribute('srcset')];
    const mac = (u) => u.replace('assets/guide/', 'assets/guide/mac/');
    img.onerror = () => { img.onerror = null; [img.src, still.srcset] = win; $('guideShots').hidden = false; };
    [img.src, still.srcset] = win.map(mac);
  }
}
// One step at a time, with Back and Next; Next on the last step is Done.
const steps = [...guide.querySelectorAll('ol > li')];
let gStep = 0;
function showStep(i) {
  gStep = Math.min(Math.max(i, 0), steps.length - 1);
  steps.forEach((li, n) => (li.hidden = n !== gStep));
  guide.querySelectorAll('.dots i').forEach((d, n) => d.classList.toggle('on', n === gStep));
  $('guideCount').textContent = `Step ${gStep + 1} of ${steps.length}`;
  $('guideBack').hidden = gStep === 0;
  $('guideNext').textContent = gStep === steps.length - 1 ? 'Done' : 'Next';
  guide.querySelector('ol').scrollTop = 0;
}
$('guideBack').onclick = () => showStep(gStep - 1);
$('guideNext').onclick = () => (gStep === steps.length - 1 ? closeGuide() : showStep(gStep + 1));
function openGuide() { showStep(0); guide.classList.add('open'); $('guideNext').focus({ preventScroll: true }); }
function closeGuide() { guide.classList.remove('open'); $('guideOpen').focus({ preventScroll: true }); }
function firstGuide() {
  try { if (localStorage.getItem('folderGuide')) return; localStorage.setItem('folderGuide', '1'); } catch { return; } // can't remember: don't pop up every time
  openGuide();
}
$('guideOpen').onclick = openGuide;
$('guideClose').onclick = closeGuide;

function openSettings() {
  if (dialog.open) return;
  dialog.showModal();
  document.querySelector('.nav-item[aria-current]').focus(); // start on the section, not the close button
}
for (const b of document.querySelectorAll('.nav-item')) b.onclick = () => showPane(b.dataset.pane);
$('openSettings').onclick = openSettings;
$('closeSettings').onclick = () => dialog.close();
dialog.onclick = (e) => { if (e.target === dialog) dialog.close(); }; // a click on the backdrop
dialog.onclose = () => guide.classList.remove('open');
dialog.oncancel = (e) => {
  if (guide.classList.contains('open')) { e.preventDefault(); closeGuide(); } // Esc closes the guide first
  else if (document.activeElement === $('shortcut')) { e.preventDefault(); $('shortcut').blur(); }
}; // Esc while recording cancels only that
$('settingsKey').textContent = `${mod}+,`;
document.addEventListener('keydown', (e) => { if (e.key === ',' && (MAC ? e.metaKey : e.ctrlKey)) { e.preventDefault(); openSettings(); } });

async function refresh() {
  const d = await run('list');
  if (d === false) return;
  data = d;
  render();
  autoList();
  trustList();
  folderPane();
  loadUsage();
}

async function loadBest() {
  try { best = await window.call('best'); } catch { best = null; }
  render();
}

// One account at a time; each result renders as soon as it arrives.
async function loadUsage(force = false) {
  if (loadingUsage) return;
  loadingUsage = true;
  for (const { name } of data.profiles.filter((p) => p.ready)) {
    if (!force && usage[name] && Date.now() - usage[name].at < 10 * 60e3) continue; // core also enforces this gap
    try { usage[name] = { at: Date.now(), data: await window.call('usage', name) }; }
    catch (e) { const { kind, text } = parseError(e); usage[name] = { at: Date.now(), error: text, kind }; }
    render();
  }
  loadingUsage = false;
  loadBest();
}

async function use(name) {
  const r = await run('use', name);
  if (r === false) return;
  const p = data.profiles.find((x) => x.name === name);
  say(`Now using ${p ? labelOf(p) : name}. ${r.note}`);
  refresh();
}

// Linux has no standard terminal app, so also show the sign-in command for running by hand.
const LINUX = navigator.userAgent.includes('Linux');
const orRunIt = (r) => (LINUX && r?.manual ? `\nNo terminal? Run: ${r.manual}` : '');

// Offline: just try again. Expired: sign that account in again (the card waits for the new login).
async function reconnect(name, kind) {
  if (kind === 'Expired') {
    const r = await run('relogin', name);
    if (r === false) return;
    say(`Sign in to ${name} again in the terminal that opened.${orRunIt(r)}`);
  } else if ((await run('retryUsage', name)) === false) return;
  delete usage[name];
  refresh();
}

async function remove(name) {
  openMenu = null;
  const p = data.profiles.find((x) => x.name === name);
  if (!confirm(`Remove "${p ? labelOf(p) : name}"? Its saved login is deleted from this computer.`)) return render();
  await run('remove', name);
  delete usage[name];
  refresh();
}

$('add').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('name').value.trim();
  const r = await run('add', name);
  if (r !== false) {
    $('name').value = '';
    say(`Sign in to ${name} in the terminal that opened.${orRunIt(r)}`);
  }
  refresh();
};

// Close the ⋯ menu on an outside click or Escape.
document.addEventListener('click', () => { if (openMenu) { openMenu = null; render(); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openMenu) { openMenu = null; render(); } });
document.addEventListener('keydown', (e) => { // ← and → move through the guide's steps
  if (!guide.classList.contains('open') || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === 'ArrowRight' && gStep < steps.length - 1) showStep(gStep + 1);
  if (e.key === 'ArrowLeft' && gStep > 0) showStep(gStep - 1);
});

window.onEvent('changed', () => { refresh(); loadSettings(); }); // switched from the tray or quick switcher
setInterval(() => data.profiles.some((p) => !p.ready) && refresh(), 3000);
setInterval(render, 60e3); // keep "Resets in ..." countdowns current
setInterval(() => loadUsage(true), 5 * 60e3);
setInterval(() => { loadSessions(); loadUpdate(); }, 30e3);
window.addEventListener('focus', refresh);
// --- What's new: a side panel with the release notes (release-notes.json). It opens by itself once after an update. ---
const SEEN = 'whatsNewSeen';
const lsGet = () => { try { return localStorage.getItem(SEEN); } catch { return undefined; } };
let notes = [], unseen = new Set();
function renderNotes() {
  $('notesBody').replaceChildren(...notes.map((n) => el('article', { className: 'note' },
    el('h4', {}, n.title, unseen.has(n.id) ? el('i', { className: 'new-dot', title: 'New since you last looked' }) : ''),
    el('small', { textContent: new Date(`${n.date}T12:00:00`).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' }) }),
    ...n.items.map((i) => el('p', {}, el('span', { className: `note-tag ${i.tag.toLowerCase()}`, textContent: i.tag }), i.text)))));
}
function openNotes(byUser = true) { // byUser: a click opened it, so focus goes in; an update opening it must not grab focus
  renderNotes();
  $('notes').classList.add('open'); $('notesScrim').classList.add('open');
  if (byUser) $('notesClose').focus({ preventScroll: true });
  $('newDot').hidden = true;
  try { localStorage.setItem(SEEN, notes[0].id); } catch {}
}
function closeNotes() {
  $('notes').classList.remove('open'); $('notesScrim').classList.remove('open');
  unseen = new Set();
  $('openNotes').focus({ preventScroll: true });
}
async function loadNotes() {
  try { notes = await window.call('notes'); } catch { notes = []; }
  if (!notes.length) { $('openNotes').hidden = true; return; }
  const last = lsGet();
  if (last === null) { try { localStorage.setItem(SEEN, notes[0].id); } catch {} return; } // first run: nothing is "new" yet
  const i = notes.findIndex((n) => n.id === last);
  unseen = new Set(notes.slice(0, i < 0 ? notes.length : i).map((n) => n.id));
  if (unseen.size) { $('newDot').hidden = false; openNotes(false); } // an update brought notes the user hasn't seen
}
$('openNotes').onclick = () => openNotes(true);
$('notesClose').onclick = closeNotes;
$('notesScrim').onclick = closeNotes;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('notes').classList.contains('open') && !dialog.open) closeNotes(); });
loadNotes();

refresh();
loadSessions();
loadUpdate();
loadSettings();
