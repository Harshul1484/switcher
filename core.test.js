// Runs against a fake home dir and a fake network; never touches real credentials. File storage only (skipped on macOS).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-test-'));
process.env.HOME = process.env.USERPROFILE = home;
const core = require('./core');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const fileOnly = { skip: process.platform === 'darwin' };
const j = (f) => JSON.parse(fs.readFileSync(path.join(home, f), 'utf8'));
const put = (f, o) => { fs.mkdirSync(path.dirname(path.join(home, f)), { recursive: true }); fs.writeFileSync(path.join(home, f), JSON.stringify(o)); };
const oauth = (id, token, extra = {}) => ({ accountUuid: id, organizationUuid: 'org', accessToken: token, refreshToken: token, ...extra });

test('switch swaps only the account, keeps MCP logins, backs up, syncs rotated tokens', fileOnly, async () => {
  put('.claude-profiles/a/.credentials.json', { claudeAiOauth: oauth('A', 'a-old') });
  put('.claude-profiles/a/.claude.json', { oauthAccount: { emailAddress: 'a@x' } });
  put('.claude-profiles/b/.credentials.json', { claudeAiOauth: oauth('B', 'b1') });
  put('.claude-profiles/b/.claude.json', { oauthAccount: { emailAddress: 'b@x' } });
  fs.mkdirSync(path.join(home, '.claude-profiles/pending'));
  // A is active and its token has rotated since it was saved
  put('.claude/.credentials.json', { claudeAiOauth: oauth('A', 'a-new'), mcpOAuth: { srv: 1 } });
  put('.claude.json', { oauthAccount: { emailAddress: 'a@x' }, projects: { p: 1 } });

  const l = core.list();
  assert.equal(l.activeEmail, 'a@x');
  assert.deepEqual(l.profiles.map((p) => [p.name, p.ready, p.active]), [['a', true, true], ['b', true, false], ['pending', false, false]]);

  const { backupDir } = await core.use('b');
  assert.equal(j('.claude/.credentials.json').claudeAiOauth.accessToken, 'b1');
  assert.deepEqual(j('.claude/.credentials.json').mcpOAuth, { srv: 1 });
  assert.deepEqual(j('.claude.json'), { oauthAccount: { emailAddress: 'b@x' }, projects: { p: 1 } });
  assert.equal(j('.claude-profiles/a/.credentials.json').claudeAiOauth.accessToken, 'a-new');
  assert.equal(backupDir, null, 'a switch that worked leaves no extra copy of the tokens: A is saved in its account');
  assert.ok(!fs.existsSync(path.join(home, '.claude-profiles', '.backups')) || fs.readdirSync(path.join(home, '.claude-profiles', '.backups')).length === 0);
  assert.equal(core.list().profiles.find((p) => p.active).name, 'b');
});

test('refuses to write when current credentials are unreadable', fileOnly, async () => {
  fs.writeFileSync(path.join(home, '.claude/.credentials.json'), 'garbage');
  await assert.rejects(core.use('a'), /not plain JSON/);
  assert.equal(fs.readFileSync(path.join(home, '.claude/.credentials.json'), 'utf8'), 'garbage');
});

test('rejects unsafe names and unknown profiles', async () => {
  for (const bad of ['../x', '..', '.hidden', 'trailing.', 'a/b', 'a\\b', 'nul', 'COM1.txt', 'x'.repeat(65), '']) {
    await assert.rejects(core.use(bad), /Name must be/, bad);
  }
  await assert.rejects(core.remove('..'), /Name must be/);
  // Emails and the old allowed names pass validation (and then fail only because no such profile exists).
  for (const ok of ['nope', 'harshul@example.in', 'first.last+work@mail.co', '_legacy', 'my-account_2']) {
    await assert.rejects(core.use(ok), /no saved login/, ok);
  }
});

test('usage refreshes an expired inactive login and saves the new tokens; never refreshes the active one', fileOnly, async () => {
  put('.claude/.credentials.json', { claudeAiOauth: oauth('B', 'b-live', { expiresAt: 0 }) });
  put('.claude.json', { cachedUsageUtilization: { accountUuid: 'B', utilization: { five_hour: { utilization: 7, resets_at: null }, seven_day: { utilization: 3, resets_at: '2030-01-01T00:00:00Z' } } } });
  put('.claude-profiles/b/.credentials.json', { claudeAiOauth: oauth('B', 'b1', { expiresAt: 0 }) });
  put('.claude-profiles/c/.credentials.json', { claudeAiOauth: oauth('C', 'c-old', { expiresAt: 0, scopes: ['user:inference', 'user:profile'], subscriptionType: 'pro' }) });
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url.includes('/oauth/token')) return new Response(JSON.stringify({ access_token: 'c-new', refresh_token: 'c-new-r', expires_in: 3600 }));
    return new Response(JSON.stringify({ five_hour: { utilization: 42, resets_at: '2030-01-01T05:00:00Z' }, seven_day: { utilization: 12, resets_at: '2030-01-04T09:30:00Z' } }));
  };

  assert.deepEqual(await core.usage('c'), { plan: 'pro', session: { pct: 42, resetsAt: '2030-01-01T05:00:00Z' }, week: { pct: 12, resetsAt: '2030-01-04T09:30:00Z' } });
  assert.equal(calls[0].url, 'https://platform.claude.com/v1/oauth/token');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { grant_type: 'refresh_token', refresh_token: 'c-old', client_id: '9d1c250a-e61b-44d9-88ed-5944d1962f5e', scope: 'user:inference user:profile' });
  assert.equal(calls[1].opts.headers.Authorization, 'Bearer c-new');
  const saved = j('.claude-profiles/c/.credentials.json').claudeAiOauth;
  assert.equal(saved.refreshToken, 'c-new-r');
  assert.ok(saved.expiresAt > Date.now());

  calls.length = 0;
  assert.deepEqual((await core.usage('b')).session, { pct: 7, resetsAt: null });
  assert.equal(calls.length, 0, 'active login must not be refreshed or used while expired');
  assert.equal(j('.claude-profiles/b/.credentials.json').claudeAiOauth.refreshToken, 'b1');
});

test('session manager starts a window only where none is running, active account from the default location', fileOnly, async () => {
  const { PassThrough } = require('stream');
  const EventEmitter = require('events');
  const spawns = [];
  require('child_process').spawn = (cmd, args, opts) => {
    if (!Array.isArray(args)) { opts = args; [cmd, ...args] = cmd.split(' '); } // Windows: one shell command string
    const p = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    let input = '';
    p.stdin.on('data', (d) => (input += d));
    p.stdin.on('finish', () => { spawns.push({ cmd, args, dir: opts.env.CLAUDE_CONFIG_DIR, input }); setImmediate(() => p.emit('close', 0)); });
    return p;
  };
  fs.rmSync(path.join(home, '.claude-profiles'), { recursive: true, force: true });
  const live = { expiresAt: Date.now() + 36e5 };
  put('.claude/.credentials.json', { claudeAiOauth: oauth('B', 'b-live', { expiresAt: 0 }) }); // active, expired: uses cached usage
  put('.claude.json', { cachedUsageUtilization: { accountUuid: 'B', utilization: { five_hour: { utilization: 0, resets_at: null } } } });
  put('.claude-profiles/b/.credentials.json', { claudeAiOauth: oauth('B', 'b1', live) });
  put('.claude-profiles/c/.credentials.json', { claudeAiOauth: oauth('C', 'c-tok', live) });
  put('.claude-profiles/e/.credentials.json', { claudeAiOauth: oauth('E', 'e-tok', live) });
  put('.claude-profiles/w/.credentials.json', { claudeAiOauth: oauth('W', 'w-tok', live) }); // weekly limit used up
  put('.claude-profiles/x/.credentials.json', { claudeAiOauth: oauth('X', 'x-tok', live) }); // 100%, but that week already reset
  const at = (ms) => new Date(Date.now() + ms).toISOString();
  const byToken = {
    'c-tok': { five_hour: { utilization: 5, resets_at: at(36e5) } }, // window running
    'w-tok': { five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: 100, resets_at: at(864e5) } },
    'x-tok': { five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: 100, resets_at: at(-6e4) } },
  };
  global.fetch = async (_url, opts) => new Response(JSON.stringify(byToken[opts.headers.Authorization.slice(7)] ?? { five_hour: { utilization: 5, resets_at: null } }));

  assert.equal(core.setSessions({ autoStart: false, message: '   ' }).message, 'hi');
  put('.claude-profiles/.switcher.json', { autoStart: true, message: 'start please' });
  await core.keepSessions();

  const dir = (n) => path.join(home, '.claude-profiles', n);
  assert.deepEqual(spawns.map((s) => s.dir), [undefined, dir('e'), dir('x')], 'skips c (window running) and w (weekly limit reached)');
  assert.ok(spawns.every((s) => s.cmd === 'claude' && s.input === 'start please' && s.args.includes('haiku')));
  assert.deepEqual(Object.keys(core.getSessions().status).sort(), ['b', 'e', 'x']);
  assert.ok(!core.getSessions().status.b.error);

  await core.keepSessions(); // cool-down: no second start
  assert.equal(spawns.length, 3);
});

test('usage asks at most every 10 minutes and backs off on HTTP 429, keeping the last numbers', fileOnly, async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  put('.claude-profiles/r/.credentials.json', { claudeAiOauth: oauth('R', 'r-tok', { expiresAt: Date.now() + 864e5 }) });
  put('.claude-profiles/q/.credentials.json', { claudeAiOauth: oauth('Q', 'q-tok', { expiresAt: Date.now() + 864e5 }) });
  let calls = 0, status = 200;
  global.fetch = async () => {
    calls++;
    return status === 200
      ? new Response(JSON.stringify({ five_hour: { utilization: 30, resets_at: null } }))
      : new Response('{}', { status, headers: { 'retry-after': '120' } });
  };

  assert.equal((await core.usage('r')).session.pct, 30);
  await core.usage('r');
  assert.equal(calls, 1, 'within 10 minutes the last answer is reused');

  t.mock.timers.tick(10 * 60e3);
  status = 429;
  const stale = await core.usage('r');
  assert.equal(calls, 2);
  assert.equal(stale.session.pct, 30, 'a 429 keeps the last numbers');
  assert.ok(stale.stale);

  t.mock.timers.tick(60e3);
  await core.usage('r');
  assert.equal(calls, 2, 'no request while Retry-After is pending');

  t.mock.timers.tick(61e3);
  status = 200;
  await core.usage('r');
  assert.equal(calls, 3, 'asks again once the wait is over');

  status = 429;
  await assert.rejects(core.usage('q'), (e) => e.name === 'Limited' && /limiting usage checks/.test(e.message),
    'no numbers yet: clear, typed message instead of "HTTP 429"');

  // Reconnect: forget the wait and ask right away.
  const before = calls;
  core.retryUsage('q');
  status = 200;
  assert.equal((await core.usage('q')).session.pct, 30);
  assert.equal(calls, before + 1, 'Reconnect asks immediately, even inside the Retry-After wait');
});

test('usage answers survive a restart, and the active account reuses Claude Code\'s own numbers', fileOnly, async () => {
  put('.claude-profiles/p/.credentials.json', { claudeAiOauth: oauth('P', 'p-tok', { expiresAt: Date.now() + 864e5 }) });
  let calls = 0;
  global.fetch = async () => { calls++; return new Response(JSON.stringify({ five_hour: { utilization: 12, resets_at: null } })); };
  await core.usage('p');
  assert.equal(calls, 1);

  // A restart (or an update install) loads a fresh copy of the code: it must not ask Anthropic again.
  delete require.cache[require.resolve('./core')];
  const restarted = require('./core');
  assert.equal((await restarted.usage('p')).session.pct, 12);
  assert.equal(calls, 1, 'answer came from the saved cache');
  const saved = fs.readFileSync(path.join(home, '.claude-profiles', '.usage-cache.json'), 'utf8');
  assert.ok(!/tok|refresh|access/i.test(saved), 'the saved cache holds usage numbers only, never tokens');

  // Active account: Claude Code's fresh numbers are reused, no request at all.
  put('.claude/.credentials.json', { claudeAiOauth: oauth('A2', 'a2-tok', { expiresAt: Date.now() + 864e5 }) });
  put('.claude.json', { cachedUsageUtilization: { accountUuid: 'A2', fetchedAtMs: Date.now(), utilization: { five_hour: { utilization: 9, resets_at: null } } } });
  put('.claude-profiles/a2/.credentials.json', { claudeAiOauth: oauth('A2', 'a2-old', { expiresAt: Date.now() + 864e5 }) });
  assert.equal((await restarted.usage('a2')).session.pct, 9);
  assert.equal(calls, 1, 'active account served from Claude Code\'s cache');
});

test('lost connection and dead logins are typed for Reconnect; relogin drops the dead login and reopens sign-in', fileOnly, async () => {
  const dir = path.join(home, '.claude-profiles', 'z');
  put('.claude-profiles/z/.credentials.json', { claudeAiOauth: oauth('Z', 'z-tok', { expiresAt: Date.now() + 864e5 }) });
  global.fetch = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(core.usage('z'), (e) => e.name === 'Offline' && /Couldn't reach Anthropic/.test(e.message));
  global.fetch = async () => new Response('{}', { status: 401 });
  await assert.rejects(core.usage('z'), (e) => e.name === 'Expired');

  const spawned = [];
  require('child_process').spawn = (...args) => { spawned.push(args); return { unref() {} }; };
  await core.relogin('z');
  assert.ok(!fs.existsSync(path.join(dir, '.credentials.json')), 'dead login removed, card shows "waiting"');
  const launched = JSON.stringify(spawned[0]);
  assert.ok(launched.includes('claude auth login') && launched.includes(JSON.stringify(dir).slice(1, -1)), 'sign-in opened for this profile');
  await assert.rejects(core.relogin('nope'), /doesn't exist/);
});

test('a rejected refresh leaves the saved login untouched', fileOnly, async () => {
  put('.claude-profiles/d/.credentials.json', { claudeAiOauth: oauth('D', 'd-old', { expiresAt: 0 }) });
  global.fetch = async () => new Response('{}', { status: 400 });
  await assert.rejects(core.usage('d'), /Login expired/);
  assert.equal(j('.claude-profiles/d/.credentials.json').claudeAiOauth.refreshToken, 'd-old');
});

// --- labels, settings, best-account hint, notification triggers ---
const fresh = () => { // a clean profiles folder and a fresh copy of core (no cached readings from earlier tests)
  fs.rmSync(path.join(home, '.claude-profiles'), { recursive: true, force: true });
  delete require.cache[require.resolve('./core')];
  return require('./core');
};

test('labels, colours, pins and order show in the list, are validated, and are cleaned up on remove', fileOnly, async () => {
  const c = fresh();
  const live = { expiresAt: Date.now() + 864e5 };
  for (const [n, id] of [['alpha', 'A1'], ['beta', 'B1'], ['gamma', 'G1']]) put(`.claude-profiles/${n}/.credentials.json`, { claudeAiOauth: oauth(id, n, live) });
  put('.claude-profiles/.switcher.json', { autoStart: false, message: 'keep me' });

  c.reorder(['gamma', 'alpha', 'beta']);
  c.setAccountMeta({ name: 'beta', label: 'Work', color: 'teal', pinned: true });
  const l = c.list().profiles;
  assert.deepEqual(l.map((p) => p.name), ['beta', 'gamma', 'alpha'], 'pinned first, then the saved order');
  assert.deepEqual([l[0].label, l[0].color, l[0].pinned], ['Work', 'teal', true]);
  assert.throws(() => c.setAccountMeta({ name: 'beta', color: 'neon' }), /Unknown colour/);
  assert.throws(() => c.setAccountMeta({ name: 'nope', label: 'x' }), /doesn't exist/);

  c.setAccountMeta({ name: 'beta', label: '  ', color: '', pinned: false });
  assert.deepEqual(c.list().profiles.map((p) => [p.name, p.label, p.color, p.pinned]),
    [['gamma', '', '', false], ['alpha', '', '', false], ['beta', '', '', false]]);
  assert.equal(c.getSessions().message, 'keep me', 'label changes keep the session manager settings');

  await c.remove('alpha');
  const cfg = j('.claude-profiles/.switcher.json');
  assert.ok(!cfg.order.includes('alpha') && !cfg.accounts.alpha);
  assert.equal(cfg.message, 'keep me');
});

test('settings have defaults, are validated, and live alongside the session manager config', fileOnly, () => {
  const c = fresh();
  assert.deepEqual(c.getSettings(), { startAtLogin: false, notify: true, resetAlerts: false, autoUpdate: true, autoSwitch: false, autoSwitchSkip: [], seamless: false, trusted: [], shortcut: 'CommandOrControl+Shift+Alt+S', trayHintShown: false });
  c.setSettings({ notify: false, shortcut: 'CommandOrControl+Alt+K' });
  assert.deepEqual([c.getSettings().notify, c.getSettings().shortcut], [false, 'CommandOrControl+Alt+K']);
  assert.throws(() => c.setSettings({ shortcut: 'Ctrl+<script>' }), /isn't valid/);
  c.setSessions({ autoStart: false, message: 'hello' });
  assert.equal(c.getSettings().notify, false, 'saving the session manager keeps the settings');
  assert.equal(c.getSessions().message, 'hello');
});

test('best-account hint: most headroom wins, ties go to the active account, needs two to compare', fileOnly, async () => {
  const c = fresh();
  const live = { expiresAt: Date.now() + 864e5 };
  put('.claude-profiles/x/.credentials.json', { claudeAiOauth: oauth('X', 'x-old', live) });
  put('.claude-profiles/y/.credentials.json', { claudeAiOauth: oauth('Y', 'y-tok', live) });
  put('.claude/.credentials.json', { claudeAiOauth: oauth('X', 'x-tok', live) }); // x is active
  put('.claude.json', {});
  const at = (ms) => new Date(Date.now() + ms).toISOString();
  const reply = {
    'x-tok': { five_hour: { utilization: 70, resets_at: at(36e5) }, seven_day: { utilization: 20, resets_at: at(864e5) } }, // 30 left
    'y-tok': { five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: 90, resets_at: at(864e5) } }, // 10 left
  };
  global.fetch = async (_url, opts) => new Response(JSON.stringify(reply[opts.headers.Authorization.slice(7)]));

  await c.usage('x');
  assert.equal(c.bestAccount(), null, 'one account: nothing to compare');
  await c.usage('y');
  assert.equal(c.bestAccount(), 'x');

  reply['y-tok'].seven_day.utilization = 70; // 30 left too: a tie goes to the active account
  c.retryUsage('y');
  await c.usage('y');
  assert.equal(c.bestAccount(), 'x');

  reply['y-tok'].seven_day.utilization = 0; // y is completely free
  c.retryUsage('y');
  await c.usage('y');
  assert.equal(c.bestAccount(), 'y');
});

test('notifications fire only when a threshold is crossed', () => {
  const r = (s, w) => ({ session: { pct: s, resetsAt: new Date(Date.now() + 65 * 60e3).toISOString() }, week: { pct: w, resetsAt: new Date(Date.now() + 864e5).toISOString() } });
  const kinds = (a, b) => core.usageAlerts('work', a, b).map((x) => x.kind);
  assert.deepEqual(kinds(undefined, r(100, 100)), [], 'no alerts for the first reading after start');
  assert.deepEqual(kinds(r(50, 70), r(60, 85)), ['week80']);
  assert.deepEqual(kinds(r(50, 85), r(60, 90)), [], 'already past 80%: no repeat');
  assert.deepEqual(kinds(r(90, 95), r(100, 100)), ['weekFull', 'sessionFull']);
  assert.deepEqual(kinds(r(100, 50), r(3, 50)), ['sessionReset']);
  assert.match(core.usageAlerts('work', r(90, 50), r(100, 50))[0].text, /^work reached its session limit\. It resets in 1 hr \d+ min\.$/);
});

test('folder accounts: the deepest folder wins, the active account works in folders too, whole drives are refused, remove cleans up', fileOnly, async () => {
  const c = fresh();
  const live = { expiresAt: Date.now() + 864e5 };
  for (const [n, id] of [['work', 'W'], ['client', 'C'], ['me', 'M']]) put(`.claude-profiles/${n}/.credentials.json`, { claudeAiOauth: oauth(id, n, live) });
  put('.claude/.credentials.json', { claudeAiOauth: oauth('M', 'me', live) }); // "me" is active
  const proj = path.join(home, 'code', 'proj'), inner = path.join(proj, 'vendor', 'sdk');
  fs.mkdirSync(inner, { recursive: true });
  const dirOf = (n) => path.join(home, '.claude-profiles', n);

  assert.equal(c.bind(proj, 'work'), proj);
  c.bind(inner, 'client');
  assert.equal(c.configDirFor(path.join(proj, 'src')), dirOf('work'));
  assert.equal(c.configDirFor(path.join(inner, 'lib')), dirOf('client'), 'the deepest folder wins');
  assert.equal(c.configDirFor(proj + '-other'), null, 'a sibling with the same prefix is not inside');
  assert.equal(c.configDirFor(home), null, 'elsewhere: the active login');
  if (process.platform === 'win32') assert.equal(c.configDirFor(proj.toUpperCase()), dirOf('work'), 'Windows paths ignore case');

  assert.throws(() => c.bind(path.parse(home).root, 'work'), /not a whole drive/);
  assert.throws(() => c.bind(path.join(home, 'missing'), 'work'), /isn't a folder/);
  assert.throws(() => c.bind('relative', 'work'), /Choose a folder/);
  assert.deepEqual(c.list().profiles.find((p) => p.name === 'work').folders, [proj]);

  // The account can still be the active login. Then its folders need no override: one live copy of the login, not two.
  await c.use('work');
  assert.equal(c.configDirFor(path.join(proj, 'src')), null, 'work is active: Claude Code runs it from ~/.claude');
  assert.equal(c.configDirFor(path.join(inner, 'lib')), dirOf('client'), 'client is not active: its own profile');
  await c.use('me');
  assert.equal(c.configDirFor(path.join(proj, 'src')), dirOf('work'), 'switched away: the folder runs it from its profile again');

  c.bind(proj, 'client'); // a folder has one account
  assert.deepEqual(c.list().profiles.find((p) => p.name === 'work').folders, []);
  c.unbind(inner);
  assert.equal(c.configDirFor(inner), dirOf('client'), 'still inside proj');
  await c.remove('client');
  assert.equal(c.configDirFor(proj), null);
  assert.deepEqual(j('.claude-profiles/.switcher.json').projects, {});
});

test('folder accounts share your Claude Code setup, never the login or org files; removing one keeps the originals', fileOnly, async () => {
  const c = fresh();
  put('.claude-profiles/work/.credentials.json', { claudeAiOauth: oauth('W', 'w', { expiresAt: Date.now() + 864e5 }) });
  put('.claude/.credentials.json', { claudeAiOauth: oauth('M', 'me') });
  put('.claude/settings.json', { theme: 'dark' });
  put('.claude/policy-limits.json', { org: 'someone else' });
  put('.claude/projects/p/session.jsonl', { keep: true });
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'mine');
  const prof = path.join(home, '.claude-profiles', 'work');
  c.bind(fs.mkdtempSync(path.join(home, 'proj-')), 'work');

  assert.equal(fs.readFileSync(path.join(prof, 'CLAUDE.md'), 'utf8'), 'mine');
  assert.deepEqual(j('.claude-profiles/work/settings.json'), { theme: 'dark' });
  assert.ok(fs.existsSync(path.join(prof, 'projects', 'p', 'session.jsonl')), 'sessions are shared, so VS Code still lists them');
  assert.ok(!fs.existsSync(path.join(prof, 'policy-limits.json')), 'organisation files stay per account');
  assert.equal(j('.claude-profiles/work/.credentials.json').claudeAiOauth.accessToken, 'w', 'its own login is untouched');

  await c.remove('work');
  assert.ok(!fs.existsSync(prof));
  assert.deepEqual(j('.claude/projects/p/session.jsonl'), { keep: true }, 'removing the profile drops only the links');
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'), 'mine');
});

test("usage never refreshes a folder account's login (Claude Code does that in its folder)", fileOnly, async () => {
  const c = fresh();
  put('.claude-profiles/work/.credentials.json', { claudeAiOauth: oauth('W', 'w-old', { expiresAt: 0 }) });
  put('.claude/.credentials.json', { claudeAiOauth: oauth('M', 'me', { expiresAt: Date.now() + 864e5 }) });
  c.bind(fs.mkdtempSync(path.join(home, 'proj-')), 'work');
  const calls = [];
  global.fetch = async (url) => { calls.push(url); return new Response('{}'); };
  await assert.rejects(c.usage('work'), /once Claude Code runs in its folder/);
  assert.deepEqual(calls, [], 'no token refresh, no usage call with a dead token');
  assert.equal(j('.claude-profiles/work/.credentials.json').claudeAiOauth.refreshToken, 'w-old');
});

test('the shell launcher (macOS/Linux) sets CLAUDE_CONFIG_DIR only inside a folder account', { skip: process.platform !== 'linux' }, async () => {
  const c = fresh();
  put('.claude-profiles/work/.credentials.json', { claudeAiOauth: oauth('W', 'w', { expiresAt: Date.now() + 864e5 }) });
  put('.claude/.credentials.json', { claudeAiOauth: oauth('M', 'me') });
  const proj = fs.mkdtempSync(path.join(home, "it's a proj-")); // a quote in the path
  fs.mkdirSync(path.join(proj, 'src'));
  c.bind(proj, 'work');
  const env = { ...process.env };
  delete env.CLAUDE_CONFIG_DIR;
  const run = (cwd) => require('child_process').execFileSync(c.launcherFile(), ['sh', '-c', 'printf %s "${CLAUDE_CONFIG_DIR:-none}"'],
    { cwd, env: { ...env, PWD: cwd }, encoding: 'utf8' });
  assert.equal(run(path.join(proj, 'src')), path.join(home, '.claude-profiles', 'work'));
  assert.equal(run(home), 'none');
  // seamless switching: a VS Code chat in the folder gets that account's own answer; other runs and an existing --settings are left alone
  c.setSettings({ seamless: true, trusted: ['work'] });
  const args = (cwd, ...a) => require('child_process').execFileSync(c.launcherFile(), ['printf', '%s\\n', ...a], { cwd, env: { ...env, PWD: cwd }, encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(args(proj, 'x', '--input-format', 'y'), ['x', '--input-format', 'y', '--settings', '{"env":{"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG":"1"}}']);
  assert.deepEqual(args(proj, 'auth', 'status'), ['auth', 'status']);
  assert.deepEqual(args(proj, '--input-format', 'y', '--settings', 'z'), ['--input-format', 'y', '--settings', 'z']);
  assert.deepEqual(args(home, 'x', '--input-format', 'y'), ['x', '--input-format', 'y']);
  c.setSettings({ seamless: false });
  await c.use('work');
  assert.equal(run(path.join(proj, 'src')), 'none', 'its account is the active one: no override');
});

test('accounts are told apart by .claude.json when the login has no accountUuid (some Claude Code versions)', fileOnly, async () => {
  const c = fresh();
  const bare = (token, extra = {}) => ({ accessToken: token, refreshToken: token, expiresAt: Date.now() + 864e5, ...extra });
  const who = (id, email) => ({ oauthAccount: { accountUuid: id, organizationUuid: 'org', emailAddress: email } });
  put('.claude-profiles/a/.credentials.json', { claudeAiOauth: bare('a-old') });
  put('.claude-profiles/a/.claude.json', who('A', 'a@x'));
  put('.claude-profiles/b/.credentials.json', { claudeAiOauth: bare('b1', { expiresAt: 0 }) });
  put('.claude-profiles/b/.claude.json', who('B', 'b@x'));
  put('.claude/.credentials.json', { claudeAiOauth: bare('a-new'), mcpOAuth: { srv: 1 } }); // a is active; its token has rotated
  put('.claude.json', who('A', 'a@x'));

  const l = c.list();
  assert.equal(l.activeEmail, 'a@x');
  assert.deepEqual(l.profiles.map((p) => [p.name, p.active]), [['a', true], ['b', false]]);

  await c.use('b');
  assert.equal(j('.claude-profiles/a/.credentials.json').claudeAiOauth.accessToken, 'a-new', 'the outgoing rotated tokens are saved');
  assert.deepEqual(j('.claude/.credentials.json').mcpOAuth, { srv: 1 });
  assert.deepEqual(c.list().profiles.map((p) => [p.name, p.active]), [['a', false], ['b', true]]);

  // b is now the active login, with an expired token: refreshing it here would log Claude Code out.
  const calls = [];
  global.fetch = async (url) => { calls.push(url); return new Response('{}'); };
  await assert.rejects(c.usage('b'), /once Claude Code runs again/);
  assert.ok(!calls.some((u) => u.includes('/oauth/token')), 'the active login is never refreshed');
});

test('macOS Keychain writes go through stdin while short and as arguments for big logins, like Claude Code; read back after', () => {
  const cp = require('child_process');
  const real = cp.execFileSync;
  let stored = null;
  const calls = [];
  cp.execFileSync = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, input: opts.input });
    if (args[0] === '-i') stored = Buffer.from(/-X "([0-9a-f]+)"/.exec(opts.input)[1], 'hex').toString();
    else if (args[0] === 'add-generic-password') stored = Buffer.from(args[args.indexOf('-X') + 1], 'hex').toString();
    else if (args[0] === 'find-generic-password') return stored;
    return '';
  };
  try {
    const small = JSON.stringify({ claudeAiOauth: { accessToken: 'x'.repeat(300) } });
    core.kcWrite('Claude Code-credentials', 'claude-code-user', small);
    assert.deepEqual([calls[0].cmd, calls[0].args], ['security', ['-i']], 'a short login goes in on stdin');
    assert.equal(stored, small);

    calls.length = 0;
    const big = JSON.stringify({ claudeAiOauth: { accessToken: 'x'.repeat(300) }, mcpOAuth: { srv: 'y'.repeat(11000) } }); // 26 MCP sign-ins is ~11 KB
    core.kcWrite('Claude Code-credentials', 'claude-code-user', big);
    assert.equal(calls[0].args[0], 'add-generic-password', 'too long for one stdin line: passed as arguments');
    assert.equal(calls[0].input, undefined);
    assert.equal(stored, big);

    stored = 'something else'; // a write that doesn't stick is reported, not ignored
    cp.execFileSync = (cmd, args) => (args[0] === 'find-generic-password' ? 'something else' : '');
    assert.throws(() => core.kcWrite('Claude Code-credentials', 'claude-code-user', small), /did not stick/);
  } finally {
    cp.execFileSync = real;
  }
});

test('status tag: one tag per account, by priority', () => {
  const { statusTag } = require('./tags');
  const now = Date.parse('2026-12-01T12:00:00Z');
  const at = (min) => new Date(now + min * 60e3).toISOString();
  const u = (session, week, sMin = 120, wMin = 3000) => ({ session: { pct: session, resetsAt: at(sMin) }, week: { pct: week, resetsAt: at(wMin) } });
  const text = (o) => statusTag({ now, ...o })?.text;

  assert.equal(text({ usage: u(100, 50, 125), best: true, pinned: true, error: 'Expired' }), 'Expired', 'an expired login beats everything');
  assert.equal(text({ usage: u(100, 50, 125), best: true }), 'Session used up · 2h 5m', 'a full session says so, with its reset time');
  assert.equal(text({ usage: u(10, 100, 120, 3000) }), 'Weekly used up · 2d', 'a full week says so');
  assert.equal(text({ usage: u(100, 100, 125, 3000), best: true }), 'Weekly used up · 2d', 'both full: the week blocks longer, so it is the one named');
  assert.equal(text({ usage: u(85, 10), best: true }), 'Session almost out');
  assert.equal(text({ usage: u(10, 85), best: true }), 'Weekly almost out');
  assert.equal(text({ usage: u(30, 30), best: true, pinned: true }), 'Most left');
  assert.equal(text({ usage: u(30, 30, 20), pinned: true }), 'Resets in 20m');
  assert.equal(text({ usage: { session: { pct: 0, resetsAt: null }, week: { pct: 0, resetsAt: at(3000) } }, managed: true }), 'Fresh');
  assert.equal(text({ usage: u(30, 30), managed: true, pinned: true }), 'Session running');
  assert.equal(text({ usage: u(30, 30), managed: false, pinned: true }), 'Pinned');
  assert.equal(text({ usage: u(30, 30) }), undefined);
  assert.equal(text({ pinned: true }), 'Pinned', 'no usage yet');
  assert.equal(text({ usage: u(100, 50, -5) , best: false }), undefined, 'a session whose reset has passed is empty again');

  // The active account keeps its Active badge and only gets the urgent tags next to it.
  assert.equal(text({ usage: u(30, 30, 20), active: true, pinned: true }), undefined);
  assert.equal(text({ usage: u(85, 30), active: true }), 'Session almost out');
});

test('auto switch: only when the active account is out, to the best account taking part', fileOnly, async () => {
  const c = fresh();
  const live = { expiresAt: Date.now() + 864e5 };
  for (const [n, id] of [['x', 'X'], ['y', 'Y'], ['z', 'Z']]) put(`.claude-profiles/${n}/.credentials.json`, { claudeAiOauth: oauth(id, `${n}-tok`, live) });
  put('.claude/.credentials.json', { claudeAiOauth: oauth('X', 'x-tok', live) }); // x is active
  put('.claude.json', {});
  const at = (ms) => new Date(Date.now() + ms).toISOString();
  const use = (s, w = 10) => ({ five_hour: { utilization: s, resets_at: at(36e5) }, seven_day: { utilization: w, resets_at: at(864e5) } });
  const reply = { 'x-tok': use(100), 'y-tok': use(40), 'z-tok': use(5) };
  global.fetch = async (_url, opts) => new Response(JSON.stringify(reply[opts.headers.Authorization.slice(7)]));
  const refresh = async () => { for (const n of ['x', 'y', 'z']) { c.retryUsage(n); await c.usage(n); } };

  await refresh();
  assert.equal(c.autoSwitchTarget(), null, 'off by default');
  c.setSettings({ autoSwitch: true });
  assert.equal(c.autoSwitchTarget(), 'z', 'active is out: the one with the most left');
  c.setSettings({ autoSwitchSkip: ['z'] });
  assert.equal(c.autoSwitchTarget(), 'y', 'an account left out is never chosen');
  c.setSettings({ autoSwitchSkip: ['x'] });
  assert.equal(c.autoSwitchTarget(), null, 'the active account is left out: stay');
  c.setSettings({ autoSwitchSkip: [] });

  reply['x-tok'] = use(60); // still has room
  await refresh();
  assert.equal(c.autoSwitchTarget(), null);
  reply['x-tok'] = use(10, 100); // a full week counts as out
  reply['y-tok'] = use(100);
  reply['z-tok'] = use(10, 100);
  await refresh();
  assert.equal(c.autoSwitchTarget(), null, 'nobody has anything left: stay');
});

test('release notes: unique ids, newest first, short tagged lines (the What’s new panel relies on it)', () => {
  const notes = require('./release-notes.json');
  assert.ok(notes.length > 0);
  assert.equal(new Set(notes.map((n) => n.id)).size, notes.length, 'ids are unique');
  const dates = notes.map((n) => n.date);
  assert.deepEqual([...dates].sort().reverse(), dates, 'newest first');
  for (const n of notes) {
    assert.match(n.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(n.title && n.items?.length, `${n.id} needs a title and items`);
    for (const i of n.items) {
      assert.ok(['New', 'Improved', 'Fixed'].includes(i.tag), `${n.id}: tag must be New, Improved or Fixed`);
      assert.ok(i.text && i.text.length <= 160, `${n.id}: one short line per item`);
    }
  }
});

test('sign-in opens the default browser in a private window; unknown browsers and Safari keep the normal tab', () => {
  const s = core.privateScript;
  const chrome = String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`;
  assert.equal(s('win32', chrome), `@echo off\r\nstart "" "${chrome}" --incognito "%~1"\r\n`);
  assert.match(s('win32', String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`), / --inprivate "%~1"/);
  assert.match(s('win32', String.raw`C:\Program Files\Mozilla Firefox\firefox.exe`), / -private-window "%~1"/);
  assert.match(s('win32', String.raw`C:\Users\you\AppData\Local\BraveSoftware\Brave-Browser\Application\brave.exe`), / --incognito /);
  assert.equal(s('darwin', 'com.google.chrome'), `#!/bin/sh\nexec open -na 'Google Chrome' --args --incognito "$1"\n`);
  assert.match(s('darwin', 'org.mozilla.firefox'), /open -na 'Firefox' --args -private-window "\$1"/);
  assert.equal(s('darwin', 'com.apple.safari'), null, 'Safari has no private flag: normal tab');
  assert.equal(s('linux', '/usr/bin/google-chrome-stable %U'), '#!/bin/sh\nexec /usr/bin/google-chrome-stable --incognito "$1"\n');
  assert.equal(s('linux', '/usr/bin/flatpak run --branch=stable --command=firefox --file-forwarding org.mozilla.firefox @@u %u @@'),
    '#!/bin/sh\nexec /usr/bin/flatpak run --branch=stable --command=firefox --file-forwarding org.mozilla.firefox -private-window "$1"\n', 'flatpak markers dropped');
  assert.equal(s('win32', String.raw`C:\Apps\somebrowser.exe`), null, 'unknown browser: normal tab');
  assert.equal(s('linux', null), null);
});

test('Add Account points Claude Code at the private-window opener when the default browser is known', fileOnly, () => {
  const cp = require('child_process');
  const realExec = cp.execFileSync, realSpawn = cp.spawn, spawned = [];
  const xdg = fs.mkdtempSync(path.join(home, 'xdg-'));
  fs.mkdirSync(path.join(xdg, 'applications'));
  fs.writeFileSync(path.join(xdg, 'applications', 'test-chrome.desktop'), '[Desktop Entry]\nName=Chrome\nExec=/usr/bin/google-chrome-stable %U\n');
  const oldXdg = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = xdg;
  cp.execFileSync = (cmd, args) => {
    if (cmd === 'reg') return args.includes('/v') ? '    ProgId    REG_SZ    ChromeHTML\r\n' : String.raw`    (Default)    REG_SZ    "C:\Chrome\chrome.exe" --single-argument %1` + '\r\n';
    if (cmd === 'defaults') return '(\n    {\n        LSHandlerRoleAll = "com.google.chrome";\n        LSHandlerURLScheme = https;\n    }\n)\n';
    if (cmd === 'xdg-settings') return 'test-chrome.desktop\n';
    throw new Error('unexpected ' + cmd);
  };
  cp.spawn = (...a) => { spawned.push(a); return { unref() {} }; };
  try {
    core.startLogin('private-test');
    const opener = path.join(home, '.claude-profiles', process.platform === 'win32' ? 'open-private.cmd' : 'open-private.sh');
    assert.match(fs.readFileSync(opener, 'utf8'), /--incognito/);
    const [, args, opts] = spawned[0];
    if (process.platform === 'win32') assert.equal(opts.env.BROWSER, opener);
    else assert.ok(args.join(' ').includes(`BROWSER='${opener}'`), 'the terminal line sets BROWSER for claude auth login');
  } finally {
    cp.execFileSync = realExec; cp.spawn = realSpawn;
    if (oldXdg === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = oldXdg;
  }
});

test('reset reminders: a full limit resetting within the hour is announced once per reset; the week coming back too', () => {
  const now = Date.parse('2026-12-04T10:00:00Z');
  const at = (min) => new Date(now + min * 60e3).toISOString();
  const u = (s, w, sMin, wMin) => ({ session: { pct: s, resetsAt: at(sMin) }, week: { pct: w, resetsAt: at(wMin) } });
  assert.deepEqual(core.resetSoon('Work', u(40, 100, 200, 45), now).map((a) => a.text), ["Work's weekly limit resets in 45 min."]);
  assert.deepEqual(core.resetSoon('Work', u(100, 100, 60, 50), now).map((a) => a.kind), ['weekSoon', 'sessionSoon']);
  assert.equal(core.resetSoon('Work', u(100, 30, 60, 999), now)[0].text, "Work's session resets in 1 hr.");
  assert.deepEqual(core.resetSoon('Work', u(100, 30, 61, 999), now), [], 'more than an hour away: not yet');
  assert.deepEqual(core.resetSoon('Work', u(90, 99, 10, 10), now), [], 'not full: nothing to wait for');
  assert.deepEqual(core.resetSoon('Work', u(100, 100, -5, -5), now), [], 'already reset');
  const [a] = core.resetSoon('Work', u(40, 100, 200, 45), now), [b] = core.resetSoon('Work', u(40, 100, 200, 45), now + 60e3);
  assert.equal(a.key, b.key, 'same reset, same key: announced once');
  const r = (s, w) => ({ session: { pct: s, resetsAt: at(60) }, week: { pct: w, resetsAt: at(3000) } });
  assert.deepEqual(core.usageAlerts('Work', r(10, 100), r(10, 4)).map((x) => x.text), ["Work's weekly limit is back."]);
});

test('sign-in expiry: warned within three days; the active account is told to use Claude Code, others to reconnect', () => {
  const now = Date.parse('2026-12-04T10:00:00Z'), day = 864e5;
  assert.equal(core.expiryAlert('Work', now + 2 * day, false, now).text, "Work's sign-in expires in 2 days. Open Switcher to reconnect.");
  assert.equal(core.expiryAlert('Me', now + 5 * 3600e3, true, now).text, "Me's sign-in expires within a day. Use Claude Code to keep it signed in.");
  assert.equal(core.expiryAlert('Work', now + 4 * day, false, now), null, 'more than three days away');
  assert.equal(core.expiryAlert('Work', now - 1, false, now), null, 'already expired: the Expired error handles it');
  assert.equal(core.expiryAlert('Work', undefined, false, now), null, 'no expiry known');
  assert.equal(core.expiryAlert('Work', now + day, false, now).key, core.expiryAlert('Work', now + day, false, now + 3600e3).key, 'one warning per expiry');
});

test('a refresh keeps the new sign-in expiry, and list() reports it', fileOnly, async () => {
  const c = fresh();
  put('.claude-profiles/x/.credentials.json', { claudeAiOauth: oauth('X', 'x-old', { expiresAt: 0, refreshTokenExpiresAt: 1 }) });
  put('.claude/.credentials.json', { claudeAiOauth: oauth('M', 'me', { expiresAt: Date.now() + 864e5, refreshTokenExpiresAt: 12345 }) });
  put('.claude.json', {});
  global.fetch = async (url) => (String(url).includes('token')
    ? new Response(JSON.stringify({ access_token: 'x-new', refresh_token: 'xr-new', expires_in: 3600, refresh_token_expires_in: 30 * 86400 }))
    : new Response(JSON.stringify({ five_hour: { utilization: 1, resets_at: null }, seven_day: { utilization: 1, resets_at: null } })));
  const before = Date.now();
  await c.usage('x');
  const saved = j('.claude-profiles/x/.credentials.json').claudeAiOauth.refreshTokenExpiresAt;
  assert.ok(saved >= before + 30 * 864e5 - 5000, 'the refreshed expiry replaces the stale one');
  const ps = c.list().profiles;
  assert.equal(ps.find((p) => p.name === 'x').signInExpiresAt, saved);
});

test('status tag: a sign-in about to run out is flagged before usage tags', () => {
  const { statusTag } = require('./tags');
  const now = Date.parse('2026-12-04T10:00:00Z');
  const full = { session: { pct: 100, resetsAt: new Date(now + 36e5).toISOString() }, week: { pct: 10, resetsAt: null } };
  assert.equal(statusTag({ now, expiresAt: now + 2 * 864e5, usage: full }).text, 'Sign-in expires in 2d');
  assert.equal(statusTag({ now, expiresAt: now + 2 * 864e5, active: true }).kind, 'warn', 'shown on the active account too');
  assert.equal(statusTag({ now, expiresAt: now + 5 * 864e5 }), null, 'far off: nothing');
  assert.equal(statusTag({ now, expiresAt: now + 864e5, error: 'Expired' }).text, 'Expired');
});

test('backups: removed after a good switch, kept when it fails or when the login was not saved anywhere', fileOnly, async () => {
  const c = fresh();
  const live = { expiresAt: Date.now() + 864e5 };
  const dir = path.join(home, '.claude-profiles', '.backups');
  const left = () => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
  put('.claude-profiles/a/.credentials.json', { claudeAiOauth: oauth('A', 'a-tok', live) });
  put('.claude-profiles/b/.credentials.json', { claudeAiOauth: oauth('B', 'b-tok', live) });
  put('.claude.json', {});

  put('.claude/.credentials.json', { claudeAiOauth: oauth('A', 'a-tok', live) }); // A is a saved account
  assert.equal((await c.use('b')).backupDir, null);
  assert.deepEqual(left(), [], 'saved login: no leftover backup');

  put('.claude/.credentials.json', { claudeAiOauth: oauth('Z', 'z-tok', live) }); // Z is not saved in Switcher: the backup is its only copy
  const { backupDir } = await c.use('a');
  assert.equal(left().length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(backupDir, '.credentials.json'))).claudeAiOauth.accessToken, 'z-tok');

  put('.claude/.credentials.json', { claudeAiOauth: oauth('A', 'a-tok', live) }); // a failing switch keeps its backup
  const realRename = fs.renameSync;
  fs.renameSync = (from, to) => { if (String(to).endsWith(path.join('.claude', '.credentials.json'))) throw new Error('disk full'); return realRename(from, to); };
  try { await assert.rejects(c.use('b'), /disk full/); } finally { fs.renameSync = realRename; }
  assert.equal(left().length, 2, 'the failed switch left its backup: the way back');
});

test('backups: at most five, none older than a week, nothing else in the folder touched', fileOnly, () => {
  const c = fresh();
  const dir = path.join(home, '.claude-profiles', '.backups');
  const iso = (agoMs) => new Date(Date.now() - agoMs).toISOString().replace(/[:.]/g, '-');
  const recent = [1, 2, 3, 4, 5, 6, 7, 8].map((h) => iso(h * 3600e3)), old = iso(10 * 864e5);
  for (const n of [...recent, old]) { fs.mkdirSync(path.join(dir, n), { recursive: true }); fs.writeFileSync(path.join(dir, n, '.credentials.json'), '{}'); }
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine');
  c.pruneBackups();
  assert.deepEqual(fs.readdirSync(dir).sort(), [...recent.slice(0, 5), 'notes.txt'].sort(), 'the five newest stay; the extra recent ones and the 10-day-old one go');
  fs.rmSync(path.join(dir, recent[0]), { recursive: true });
  fs.mkdirSync(path.join(dir, old), { recursive: true });
  c.pruneBackups();
  assert.ok(!fs.existsSync(path.join(dir, old)), 'old goes even when under the cap');
  fs.rmSync(dir, { recursive: true, force: true });
  assert.doesNotThrow(() => c.pruneBackups(), 'no folder is fine');
});

// --- seamless switching ---
const DIALOG = 'CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG';
const settingsFile = path.join(home, '.claude', 'settings.json');
const dialog = () => j('.claude/settings.json').env?.[DIALOG];
function seamlessSetup(settings) {
  const c = fresh();
  for (const n of ['a', 'b', 'x']) {
    put(`.claude-profiles/${n}/.credentials.json`, { claudeAiOauth: oauth(n, `${n}-tok`) });
    put(`.claude-profiles/${n}/.claude.json`, { oauthAccount: { emailAddress: `${n}@x` } });
  }
  put('.claude/.credentials.json', { claudeAiOauth: oauth('a', 'a-tok') });
  put('.claude.json', { oauthAccount: { emailAddress: 'a@x' } });
  fs.rmSync(settingsFile, { force: true });
  if (settings !== undefined) fs.writeFileSync(settingsFile, settings);
  return c;
}

test('seamless: off by default and leaves settings.json alone', fileOnly, async () => {
  const mine = '{\n    "theme": "dark"\n}';
  const c = seamlessSetup(mine);
  assert.equal((await c.use('b')).note, 'Open sessions may stop sending. Seamless switching in Settings keeps them going.');
  c.syncSeamless();
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), mine);
});

test('seamless: open sessions may continue only while a trusted account is active; turning it off restores the file', fileOnly, async () => {
  const c = seamlessSetup('{\n    "theme": "dark",\n    "env": {\n        "FOO": "1"\n    }\n}\n');
  const before = fs.readFileSync(settingsFile, 'utf8');
  c.setSettings({ seamless: true });
  assert.equal(dialog(), '0', 'nobody is trusted until picked');
  c.setSettings({ trusted: ['a', 'b'] });
  assert.equal(dialog(), '1');
  assert.deepEqual([j('.claude/settings.json').theme, j('.claude/settings.json').env.FOO], ['dark', '1'], 'other settings stay');

  assert.equal((await c.use('b')).note, 'Open sessions continue on it.');
  assert.equal(dialog(), '1');

  // to an untrusted account: Claude Code must be asking again, with time to notice, before the login changes
  const p = c.use('x');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(dialog(), '0');
  c.syncSeamless(); // the timer firing meanwhile must not turn it back on
  assert.equal(dialog(), '0');
  assert.equal(j('.claude/.credentials.json').claudeAiOauth.accessToken, 'b-tok', 'the login has not changed yet');
  assert.match((await p).note, /isn't trusted.*\/fork/);
  assert.equal(j('.claude/.credentials.json').claudeAiOauth.accessToken, 'x-tok');
  assert.equal(dialog(), '0');

  await c.use('a');
  assert.equal(dialog(), '1');
  put('.claude/.credentials.json', { claudeAiOauth: oauth('stranger', 's') }); // /login outside Switcher
  c.syncSeamless();
  assert.equal(dialog(), '0', 'an unknown login is never trusted');

  await c.use('a');
  c.setSettings({ seamless: false });
  assert.equal(dialog(), '0', 'running sessions keep a variable that just disappears, so they are told first');
  await c.use('b'); // waits until they have noticed
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), before, 'then the file is exactly as it was');
});

test('seamless: the user\'s own value comes back; no file is fine; a file that is not JSON is refused and nothing changes', fileOnly, async () => {
  let c = seamlessSetup(JSON.stringify({ env: { [DIALOG]: 'mine' } }));
  c.setSettings({ seamless: true, trusted: ['a'] });
  assert.equal(dialog(), '1');
  c.setSettings({ seamless: false });
  await new Promise((r) => setTimeout(r, 2700));
  assert.equal(dialog(), 'mine');

  c = seamlessSetup();
  c.setSettings({ seamless: true, trusted: ['a'] });
  assert.equal(dialog(), '1');

  c = seamlessSetup('{ // comment\n}');
  assert.throws(() => c.setSettings({ seamless: true }), /settings.json is not plain JSON/);
  assert.equal(c.getSettings().seamless, false, 'the toggle stays off');
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), '{ // comment\n}');
});

test('seamless: a switch to an untrusted account stops if the prompt can not be turned back on', fileOnly, async () => {
  const c = seamlessSetup('{}');
  c.setSettings({ seamless: true, trusted: ['a'] });
  fs.writeFileSync(settingsFile, 'broken');
  await assert.rejects(c.use('x'), /nothing was changed/);
  assert.equal(j('.claude/.credentials.json').claudeAiOauth.accessToken, 'a-tok');
});

test('seamless: a hard-linked settings.json stays linked; removing an account removes its trust', fileOnly, async () => {
  const c = seamlessSetup('{}');
  fs.linkSync(settingsFile, path.join(home, '.claude-profiles', 'b', 'settings.json'));
  c.setSettings({ seamless: true, trusted: ['a', 'b'] });
  assert.equal(j('.claude-profiles/b/settings.json').env[DIALOG], '1');
  await c.remove('b');
  assert.deepEqual(c.getSettings().trusted, ['a']);
});

test('a switch that fails halfway puts the old login back', fileOnly, async () => {
  const c = seamlessSetup('{}');
  const real = fs.renameSync;
  fs.renameSync = (a, b) => { if (b === path.join(home, '.claude.json')) throw new Error('disk full'); return real(a, b); };
  try { await assert.rejects(c.use('b'), /disk full/); } finally { fs.renameSync = real; }
  assert.equal(j('.claude/.credentials.json').claudeAiOauth.accessToken, 'a-tok');
  assert.equal(j('.claude.json').oauthAccount.emailAddress, 'a@x');
});

test('seamless: the launcher gives a folder account its own answer, only for VS Code chats without --settings', fileOnly, async () => {
  const c = seamlessSetup('{}');
  const proj = fs.mkdtempSync(path.join(home, 'proj-')), chat = ['--input-format', 'stream-json', '--setting-sources=user'];
  c.bind(proj, 'x');
  assert.deepEqual(c.launchArgs(proj, chat), chat, 'off: untouched');
  c.setSettings({ seamless: true, trusted: ['a'] });
  const said = (cwd, args) => { const r = c.launchArgs(cwd, args); return r.length === args.length ? null : JSON.parse(r.at(-1)).env[DIALOG]; };
  assert.equal(said(proj, chat), '0', 'x is not trusted, though the active account is');
  c.setSettings({ trusted: ['a', 'x'] });
  assert.equal(said(proj, chat), '1');
  assert.equal(said(home, chat), null, 'outside the folder settings.json decides');
  assert.equal(said(proj, ['auth', 'status']), null);
  assert.equal(said(proj, [...chat, '--settings', '{}']), null);
});
