// Sign-in through a GitHub App (github-app.mjs) and the accounts that come from it (accounts.mjs): off without its own
// settings, the fewest permissions, tokens renewed once however many servers ask, and a repository list that holds
// only what the person chose. Against local stand-ins for GitHub and Redis; every token is fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startGithubApp, APP, OAUTH } from './mock-github-app.mjs';
import { startRedis } from './mock-redis.mjs';
import { TOK } from './mock.mjs';
import { createGithubApp, redisCells, appManifest, PERMISSIONS } from '../github-app.mjs';
import { createAccounts } from '../accounts.mjs';
import { createUsers } from '../users.mjs';
import { createVault } from '../vault.mjs';

const gh = await startGithubApp();
const db = await startRedis();
const vault = createVault('unit-test-access-key-0123456789', { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
const tmp = mkdtempSync(join(tmpdir(), 'ghb-app-'));
test.after(async () => { await gh.close(); await db.close(); rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const appEnv = () => ({ GITHUB_APP_CLIENT_ID: APP.clientId, GITHUB_APP_CLIENT_SECRET: APP.secret, GITHUB_APP_SLUG: APP.slug });
let clock = Date.now();
const HOUR = 3600_000;
/** One server instance: its own memory, the shared database. */
function instance({ stillHere } = {}) {
  const app = createGithubApp({ env: appEnv(), apiBase: gh.base, site: gh.base, now: () => clock, warn: () => {} });
  app.attach({ store: redisCells(vault.command, vault.seal, vault.open), stillHere });
  return app;
}
const accountsOf = (app) => { const dir = mkdtempSync(join(tmp, 'd-')); return createAccounts({ dir, apiBase: gh.base, app: () => app.cells(dir) }); };
const signIn = (app, code) => app.exchange(code, 'https://board.example/auth/github/callback', 'verifier-0123456789');

test('off unless its own three settings are there: the OAuth sign-in is as it was, and a half-set app says so once', () => {
  const warned = [];
  assert.equal(createGithubApp({ env: {}, warn: (w) => warned.push(w) }).enabled, false);
  assert.equal(warned.length, 0, 'nothing set: nothing said');
  const half = createGithubApp({ env: { GITHUB_APP_CLIENT_ID: 'x' }, warn: (w) => warned.push(w) });
  assert.deepEqual([half.enabled, half.manageUrl, half.sessionSecret], [false, '', '']);
  assert.match(warned[0], /stays off: GITHUB_APP_CLIENT_SECRET, GITHUB_APP_SLUG are not set\. Signing in works as before\./);
  assert.equal(createGithubApp({ env: { ...appEnv(), GITHUB_APP_SLUG: 'a/b' }, warn: () => {} }).enabled, false, 'a slug that is not one');

  const base = { LOGIN_METHODS: '', GITHUB_CLIENT_ID: OAUTH.clientId, GITHUB_CLIENT_SECRET: OAUTH.secret, OWNER_GITHUB_LOGIN: 'alice', OWNER_GITHUB_ID: '1' };
  const old = createUsers({ env: { ...base }, dataDir: tmp, apiBase: gh.base, warn: () => {} });
  const was = new URL(old.authorizeUrl('s', 'https://b/cb', 'v'));
  assert.deepEqual([old.app.enabled, was.searchParams.get('client_id'), was.searchParams.get('scope'), old.sessionSecret({ id: 2 })], [false, OAUTH.clientId, 'repo read:org', `github-oauth:${OAUTH.secret}`]);

  const env = { ...base, ...appEnv() };
  const now = createUsers({ env, dataDir: tmp, apiBase: gh.base, warn: () => {} });
  const to = new URL(now.authorizeUrl('s', 'https://b/cb', 'v'));
  assert.deepEqual([now.app.enabled, to.searchParams.get('client_id'), to.searchParams.get('scope'), to.searchParams.get('code_challenge_method')], [true, APP.clientId, null, 'S256']);
  assert.equal(env.GITHUB_APP_CLIENT_SECRET, undefined, 'the secret is taken out of the environment');
  assert.notEqual(now.sessionSecret({ id: 2 }), old.sessionSecret({ id: 2 }), 'sessions from before the switch end: everyone signs in once more');
  assert.equal(now.isOwner({ id: 1, login: 'renamed' }), true, 'the owner is still the pinned id');
  // Without the OAuth app's settings the App alone is enough.
  const alone = createUsers({ env: { OWNER_GITHUB_LOGIN: 'alice', ...appEnv() }, dataDir: tmp, apiBase: gh.base, warn: () => {} });
  assert.deepEqual([alone.enabled, alone.missing, alone.oauth], [true, [], false]);
});

test('the app asks for five repository permissions and nothing of an organization or an account', () => {
  assert.deepEqual(PERMISSIONS, { metadata: 'read', issues: 'write', pull_requests: 'write', contents: 'write', checks: 'read' });
  const m = appManifest({ url: 'https://board.example.com/', name: 'gh-board-ab12', redirect: 'http://127.0.0.1:5100/created' });
  assert.deepEqual(m.default_permissions, PERMISSIONS);
  assert.deepEqual([m.callback_urls, m.setup_url, m.setup_on_update, m.request_oauth_on_install, m.default_events, m.public], [['https://board.example.com/auth/github/callback'], 'https://board.example.com/auth/github/setup', true, false, [], true]);
  assert.equal(m.hook_attributes, undefined, 'no webhook: the board listens to nothing');
  assert.equal(appManifest({ url: 'http://localhost:3000', name: 'x', isPublic: false }).public, false);
  for (const url of ['', 'http://board.example.com', 'https://board.example.com/path', 'javascript:alert(1)']) assert.throws(() => appManifest({ url, name: 'x' }), /address of the board/, url);
});

test('a sign-in gives a token that is renewed before it runs out; the cell in the database is sealed and opens only in its own place', async () => {
  const app = instance();
  const got = await signIn(app, 'bob');
  assert.deepEqual(got.user, { id: 2, login: 'bob' });
  assert.match(got.token, /^ghu_/);
  const cells = app.cells('x');
  assert.equal(await cells.put(got.user, got.grant), '', 'nothing replaced');
  const raw = db.raw().get('gh-board:ghapp:2').v;
  assert.ok(!raw.includes('ghu_') && !raw.includes('ghr_') && !raw.includes('bob'), 'nothing readable in the database');
  db.raw().set('gh-board:ghapp:4', { v: raw, x: 0 });
  assert.equal(await instance().cells('x').peek(4), null, 'copied to another person, it opens as nothing');
  db.raw().delete('gh-board:ghapp:4');

  assert.equal(await cells.current(2), got.token);
  clock += 7 * HOUR;
  assert.equal(await cells.current(2), got.token, 'an hour left: still the same');
  assert.equal(gh.calls.refresh, 0);
  clock += 57 * 60_000;
  const next = await cells.current(2);
  assert.notEqual(next, got.token);
  assert.deepEqual([gh.calls.refresh, gh.alive(next), gh.alive(got.token)], [1, true, false]);
  assert.equal(await cells.current(2), next, 'and not again');
  assert.equal(gh.calls.refresh, 1);
});

test('two servers and several requests at the moment of renewal spend the refresh token once', async () => {
  const [a, b] = [instance(), instance()];
  const got = await signIn(a, 'dave');
  await a.cells('x').put(got.user, got.grant);
  assert.equal(await b.cells('x').current(4), got.token); // both hold it now
  clock += 8 * HOUR;
  const before = gh.calls.refresh;
  gh.hold(400); // the renewal is slow: everyone else arrives while it is under way
  const tokens = await Promise.all([a.cells('x').current(4), b.cells('x').current(4), a.cells('x').current(4), b.cells('y').current(4), b.cells('x').current(4)]);
  gh.hold(0);
  assert.equal(gh.calls.refresh - before, 1, 'one renewal');
  assert.equal(gh.calls.spent, 0, 'nobody offered a spent token');
  assert.equal(new Set(tokens).size, 1);
  assert.ok(gh.alive(tokens[0]) && tokens[0] !== got.token);
  assert.equal(db.raw().has('gh-board:ghapp-lock:4'), false, 'the lock is given back');
});

test('a renewed pair the database would not take is held and written at the next chance: the access does not end', async () => {
  const [a, b] = [instance(), instance()];
  const got = await signIn(a, 'dave');
  await a.cells('x').put(got.user, got.grant);
  clock += 8 * HOUR;
  const spent = gh.calls.spent; const before = gh.calls.refresh;
  db.failFor(/^\W*SET\W+gh-board:ghapp:4/);
  const token = await a.cells('x').current(4);
  assert.ok(token !== got.token && gh.alive(token));
  clock += 120_000;
  assert.equal(await a.cells('x').current(4), token, 'still down, a minute later: the same working token');
  db.failFor(null);
  clock += 120_000;
  assert.equal(await a.cells('x').current(4), token);
  assert.equal(await b.cells('x').current(4), token, 'written now: the other server has it too');
  assert.deepEqual([gh.calls.refresh - before, gh.calls.spent - spent], [1, 0]);
  // Removed while a pair is held: it does not come back.
  clock += 8 * HOUR; db.failFor(/^\W*SET\W+gh-board:ghapp:4/);
  await a.cells('x').current(4); db.failFor(null);
  await b.cells('x').forget(4); clock += 120_000;
  await assert.rejects(a.cells('x').current(4), /has ended/);
  assert.equal(db.raw().has('gh-board:ghapp:4'), false);
});

test('a server that still holds the old token after another renewed it takes the new one and asks again, without a second renewal', async () => {
  const [a, b] = [instance(), instance()];
  gh.install('erin', { 'erin/notes': 'admin' });
  const got = await signIn(a, 'erin');
  const [accA, accB] = [accountsOf(a), accountsOf(b)];
  await accA.addApp(got.user, got.grant);
  await accB.restore(accA.snapshot());
  assert.equal((await accB.listRepos()).length, 1); // b has the token in memory
  const renewed = await a.cells('x').current(5, { used: got.token }); // a renews, a moment later: b still trusts what it holds
  assert.ok(renewed !== got.token && !gh.alive(got.token));
  const before = { ...gh.calls };
  const issues = await (await accB.forRepo('erin/notes')).gh('/repos/erin/notes/issues');
  assert.equal(issues[0].title, 'first in erin/notes');
  assert.deepEqual([gh.calls.refresh - before.refresh, gh.calls.spent], [0, 0]);
  assert.equal((await accB.list()).accounts[0].status, 'ok');
});

test('the list of repositories is what the person chose: nothing at first, then only those, and a repository taken away says so', async () => {
  const app = instance();
  const acc = accountsOf(app);
  const got = await signIn(app, 'bob');
  const added = await acc.addApp(got.user, got.grant);
  assert.deepEqual([added.login, added.updated], ['bob', false]);
  assert.deepEqual(acc.snapshot().accounts.map((a) => [a.login, a.source, a.token, a.uid]), [['bob', 'app', '', 2]], 'no token in what is saved with the person');
  assert.ok(!JSON.stringify(acc.snapshot()).includes('gh'), 'nothing that looks like one either');
  const l = (await acc.list()).accounts[0];
  assert.deepEqual([l.source, l.sourceLabel, l.chosen, l.status], ['app', 'GitHub sign-in, for the repositories you chose', true, 'ok']);

  assert.deepEqual(await acc.listRepos(), [], 'nothing installed yet: an empty list, not an error');
  assert.deepEqual(await acc.access(), { chosen: true, login: 'bob', status: 'ok', places: [] });

  const own = gh.install('bob', { 'bob/tool': 'admin', 'bob/site': 'admin' });
  gh.install('acme', { 'acme/api': 'write', 'acme/secret': 'read' }, { type: 'Organization', people: ['bob'] });
  gh.install('someone-else', { 'someone-else/private': 'admin' }, { people: ['dave'] });
  const repos = await acc.listRepos();
  assert.deepEqual(repos.map((r) => r.name).sort(), ['acme/api', 'acme/secret', 'bob/site', 'bob/tool']);
  assert.deepEqual(repos.find((r) => r.name === 'acme/secret'), { name: 'acme/secret', private: true, issues: true, role: 'read', account: 'bob', accounts: [{ login: 'bob', role: 'read' }] });
  assert.deepEqual((await acc.access()).places, [{ id: own.id, account: 'bob', type: 'User', selection: 'selected', suspended: false }, { id: own.id + 1, account: 'acme', type: 'Organization', selection: 'selected', suspended: false }]);
  assert.equal(gh.asked('/user/repos').filter((e) => e.app).length, 0, 'the wide list is never asked for');

  // Reads and writes inside; outside, GitHub's answer with what to do about it.
  const { gh: call } = await acc.forRepo('bob/tool');
  assert.equal((await call('/repos/bob/tool/issues', { method: 'POST', body: { title: 'x' } })).number, 1);
  await assert.rejects(call('/repos/alice/app/issues'), /GitHub 404 .*may not be among the ones you let this board use\. Choose "Add or remove repositories"/);
  await assert.rejects(call('/repos/acme/secret/issues', { method: 'POST', body: { title: 'x' } }), /GitHub 403 .*not accessible by integration.*Add or remove repositories/);
  assert.equal((await call('/repos/open/thing')).full_name, 'open/thing', 'a public repository can still be read');

  // Taken away on GitHub later: gone from the list at the next look, and opening it explains.
  gh.uninstall(own.id);
  assert.deepEqual((await acc.listRepos()).map((r) => r.name).sort(), ['acme/api', 'acme/secret']);
  await assert.rejects(call('/repos/bob/tool/issues'), /may not be among the ones you let this board use/);
  assert.equal((await acc.list()).accounts[0].status, 'ok', 'the account itself is fine');
});

test('search and GraphQL work under these tokens, inside the chosen repositories', async () => {
  const app = instance();
  const acc = accountsOf(app);
  const got = await signIn(app, 'bob');
  await acc.addApp(got.user, got.grant);
  const { gh: call } = await acc.forRepo('acme/api');
  const { searchQuery } = await import('../chat-extras.mjs');
  const hits = await call(`/search/issues?q=${encodeURIComponent(searchQuery('crash', ['acme/api'], 'open'))}&per_page=20`);
  assert.equal(hits.items[0].title, 'hit in acme/api', 'the query the board sends carries is:issue, which these tokens need');
  await assert.rejects(call(`/search/issues?q=${encodeURIComponent('crash repo:acme/api')}`), /GitHub 422/, 'the stand-in refuses what GitHub refuses');
  await assert.rejects(call(`/search/issues?q=${encodeURIComponent(searchQuery('crash', ['alice/app'], 'open'))}`), /GitHub 422/, 'a repository that was not chosen cannot be searched');
  assert.equal((await call(`/search/code?q=${encodeURIComponent('needle repo:acme/api')}`)).items[0].path, 'app.js');
  const issue = await call('/repos/acme/api/issues/3');
  const r = await call('/graphql', { method: 'POST', body: { query: `mutation{deleteIssue(input:{issueId:"${issue.node_id}"}){clientMutationId}}` } });
  assert.match(r.errors[0].message, /not accessible by integration/, 'write access is not admin: GitHub says no, as a message the board shows');
});

test('access cancelled on GitHub: the account asks for a new sign-in and nothing is retried forever', async () => {
  const app = instance();
  const acc = accountsOf(app);
  const got = await signIn(app, 'erin');
  await acc.addApp(got.user, got.grant);
  gh.cancel('erin');
  const before = gh.calls.refresh;
  await assert.rejects(acc.listRepos(), /GitHub access for @erin has ended\. Sign out, then sign in with GitHub again\./);
  assert.equal(gh.calls.refresh - before, 1, 'one try with the refresh token');
  const a = (await acc.list()).accounts[0];
  assert.deepEqual([a.status, a.error], ['attention', 'GitHub access has ended.']);
  assert.deepEqual(await acc.access().then((x) => [x.chosen, x.status]), [true, 'ended']);
  // Signing in again repairs it.
  const again = await signIn(app, 'erin');
  await acc.addApp(again.user, again.grant);
  assert.equal((await acc.listRepos()).length, 1);
  assert.equal((await acc.list()).accounts[0].status, 'ok');
});

test('a renewal that finishes after the person was removed is taken out again, and its token taken back', async () => {
  let here = true;
  const app = instance({ stillHere: async () => here });
  const before = gh.tokensOf('dave');
  const got = await signIn(app, 'dave');
  await app.cells('x').put(got.user, got.grant);
  clock += 8 * HOUR;
  here = false; // removed while the renewal is on its way
  await assert.rejects(app.cells('x').current(4), /has ended/);
  assert.equal(db.raw().has('gh-board:ghapp:4'), false);
  assert.deepEqual(gh.tokensOf('dave'), before, 'no live token is left behind: not the one signed in with, not the renewed one');
});

test('signing in again replaces the pair, and hands back the old token to be cancelled; an older OAuth token for the same person goes too', async () => {
  const app = instance();
  const acc = accountsOf(app);
  await acc.addToken(TOK.bob, 'device'); // as the OAuth sign-in left it
  assert.deepEqual((await acc.listRepos()).map((r) => r.name), ['bob/everything']);
  const first = await signIn(app, 'bob');
  const one = await acc.addApp(first.user, first.grant, { replaceDevice: true });
  assert.ok(one.updated);
  assert.ok(one.gone.includes(TOK.bob), 'the wide token is given back to the caller to cancel');
  assert.deepEqual(acc.snapshot().accounts.map((a) => a.source), ['app']);
  assert.ok(!(await acc.listRepos()).some((r) => r.name === 'bob/everything'));
  const second = await signIn(app, 'bob');
  const two = await acc.addApp(second.user, second.grant, { replaceDevice: true });
  assert.ok(two.gone.includes(first.token) || two.gone.some((t) => /^ghu_/.test(t)), 'the pair before');
  assert.equal(await app.cells(join(tmp, 'never')).current(2), second.token);
});

test('saved accounts from before open as they did, and an app account survives a save without any token', async () => {
  const dir = mkdtempSync(join(tmp, 'old-'));
  writeFileSync(join(dir, '.gh-accounts.json'), JSON.stringify({ version: 1, default: 'alice', accounts: [{ login: 'alice', avatar: '', token: TOK.alice, source: 'token', addedAt: '2026-01-01T00:00:00.000Z' }, { login: 'bob', token: TOK.bob, source: 'device' }], overrides: { 'a/b': 'alice' }, ignored: [] }));
  const acc = createAccounts({ dir, apiBase: gh.base });
  await acc.init();
  assert.deepEqual(acc.snapshot().accounts.map((a) => [a.login, a.token, a.source, a.uid]), [['alice', TOK.alice, 'token', undefined], ['bob', TOK.bob, 'device', undefined]]);
  assert.deepEqual(await acc.access(), { chosen: false });
  // An app account in what was saved, on a board where the app is off again: listed, asking for a new sign-in, and nothing else breaks.
  await acc.restore({ ...acc.snapshot(), accounts: [...acc.snapshot().accounts, { login: 'dave', source: 'app', uid: 4, token: '' }, { login: 'bad', source: 'app', uid: 'x' }] });
  assert.deepEqual(acc.snapshot().accounts.map((a) => a.login), ['alice', 'bob', 'dave']);
  assert.deepEqual(await (await acc.forRepo('a/b')).gh('/repos/a/b'), [], 'the other accounts work');
  const checked = await acc.check();
  assert.deepEqual(checked.accounts.map((a) => [a.login, a.status]), [['alice', 'ok'], ['bob', 'ok'], ['dave', 'attention']]);
});

test('on your own computer the pair is a file in the person\'s own folder, and goes with the account', async () => {
  const app = createGithubApp({ env: appEnv(), apiBase: gh.base, site: gh.base, now: () => clock, warn: () => {} });
  const dir = mkdtempSync(join(tmp, 'local-'));
  const acc = createAccounts({ dir, apiBase: gh.base, app: () => app.cells(dir) });
  const got = await signIn(app, 'erin');
  await acc.addApp(got.user, got.grant);
  const file = join(dir, '.gh-app.json');
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))[5].token, got.token);
  assert.ok(!readFileSync(join(dir, '.gh-accounts.json'), 'utf8').includes('ghu_'));
  assert.equal(acc.scrub(`x ${got.token} y ${got.grant.refresh}`), 'x *** y ***', 'both are struck from anything shown');
  clock += 8 * HOUR;
  const [t1, t2] = await Promise.all([app.cells(dir).current(5), app.cells(dir).current(5)]);
  assert.ok(t1 === t2 && t1 !== got.token);
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))[5].token, t1);
  const out = await acc.remove('erin');
  assert.equal(out.appToken, t1, 'given to the caller to cancel at GitHub');
  assert.equal(existsSync(file), false);
});

test('the setup script: one button, GitHub\'s answer saved where the board reads it, and the secret printed nowhere', async () => {
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const dir = mkdtempSync(join(tmp, 'setup-'));
  const envFile = join(dir, '.env');
  writeFileSync(envFile, 'ACCESS_KEY=keep-me-0123456789\r\nGITHUB_APP_SLUG=old-one\r\nPORT=3000\r\n');
  const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/github-app-setup.mjs', import.meta.url)), '--url', 'http://localhost:3000', '--name', 'gh-board-test', '--no-open', '--env-file', envFile],
    { env: { ...process.env, GITHUB_OAUTH_URL: gh.base, GITHUB_API_URL: gh.base }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));
  const exited = new Promise((r) => child.on('exit', r));
  try {
    for (let i = 0; i < 100 && !/http:\/\/127\.0\.0\.1:\d+\//.test(out); i++) await new Promise((r) => setTimeout(r, 50));
    const start = /http:\/\/127\.0\.0\.1:\d+\//.exec(out)[0];
    const page = await (await fetch(start)).text();
    const action = /<form method="post" action="([^"]+)"/.exec(page)[1].replace(/&amp;/g, '&');
    assert.ok(action.startsWith(`${gh.base}/settings/apps/new?state=`), 'the form goes to GitHub and nowhere else');
    const manifest = JSON.parse(/name="manifest" value="([^"]+)"/.exec(page)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.deepEqual([manifest.name, manifest.default_permissions, manifest.redirect_url, manifest.callback_urls], ['gh-board-test', PERMISSIONS, `${start}created`, ['http://localhost:3000/auth/github/callback']]);
    assert.ok(!/<script/i.test(page));
    const state = new URL(action).searchParams.get('state');
    assert.equal((await fetch(`${start}created?code=good-code&state=wrong-state-wrong-state-wrong-st1`)).status, 400, 'an answer that is not to this run is refused');
    assert.equal(readFileSync(envFile, 'utf8').includes(APP.clientId), false);
    const done = await fetch(`${start}created?code=good-code&state=${state}`);
    assert.equal(done.status, 200);
    const shown = await done.text();
    assert.equal(await exited, 0);
    const saved = readFileSync(envFile, 'utf8');
    assert.equal(saved, `ACCESS_KEY=keep-me-0123456789\r\nPORT=3000\r\nGITHUB_APP_CLIENT_ID=${APP.clientId}\r\nGITHUB_APP_CLIENT_SECRET=${APP.secret}\r\nGITHUB_APP_SLUG=${APP.slug}\r\n`, 'the three settings, the old one replaced, every other line as it was');
    for (const secret of [APP.secret, 'whsec-FAKE-NEVER-KEPT', 'FAKE-NEVER-KEPT']) assert.ok(!out.includes(secret) && !shown.includes(secret), 'not printed, not shown');
    assert.ok(!saved.includes('NEVER-KEPT'), 'the private key and the webhook secret are thrown away');
    assert.match(out, /Restart the board\./);
    assert.match(out, /Everyone who signed in with GitHub before signs in once more\. Their chats, keys and place on the list stay\./);
  } finally { child.kill(); }
});
