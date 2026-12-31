// Multi-user: a real server with GitHub sign-in turned on, a stand-in for github.com's OAuth pages and the mock GitHub
// API. "alice" owns the board; "bob" signs in as a member, once she has added him, and must reach nothing of hers.
// Nobody else comes in: "dave" was never added, "erin" is added and removed, "carol-work" is blocked.
// LOGIN_METHODS is not set, so GitHub is the one way in beside the access key, though Google's settings are there.
import { freePort } from './free-port.mjs';
import './browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, TOK, GOOD_KEY } from './mock.mjs';
import { startMock as startLlm, SCRIPTS } from './mock-llm.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = 'access-key-for-the-owner-0123456789';
const OWNER_LLM_KEY = 'sk-owner-MOCK-key-0123456789abcdWXYZ';
const data = mkdtempSync(join(tmpdir(), 'ghb-users-'));

const mock = await startMock();
const llm = await startLlm({ key: OWNER_LLM_KEY });
// github.com: the "code" names which mock account signed in. Everything else is the mock API.
const exchanges = []; // what the board sent to exchange each code
const github = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const send = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/login/oauth/access_token') {
    const form = new URLSearchParams(body);
    exchanges.push(Object.fromEntries(form));
    return send(form.get('client_secret') === 'oauth-secret' && TOK[form.get('code')] ? { access_token: TOK[form.get('code')] } : { error: 'bad_verification_code' });
  }
  const r = await fetch(mock.base + req.url, { method: req.method, headers: { authorization: req.headers.authorization || '', 'content-type': 'application/json' }, ...(body && { body }) });
  res.writeHead(r.status, { 'Content-Type': 'application/json' }); res.end(await r.text());
});
await new Promise((r) => github.listen(0, '127.0.0.1', r));
const gh = `http://127.0.0.1:${github.address().port}`;

writeFileSync(join(data, '.gh-token'), TOK.alice);
const child = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT, stdio: 'ignore',
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ACCESS_KEY: KEY, ALLOWED_HOSTS: '', READ_ONLY: '', CHAT_MODE: '', HOSTED: '', VERCEL: '', GH_BOARD_DATA_DIR: data,
    GITHUB_API_URL: gh, GITHUB_OAUTH_URL: gh, GITHUB_CLIENT_ID: 'client-id', GITHUB_CLIENT_SECRET: 'oauth-secret', GITHUB_SIGNINS_PER_ADDRESS: '1000', OWNER_GITHUB_LOGIN: 'Alice', BLOCKED_GITHUB_LOGINS: 'Carol-Work',
    LOGIN_METHODS: '', GOOGLE_CLIENT_ID: 'google-client-id', GOOGLE_CLIENT_SECRET: 'google-secret', OWNER_GOOGLE_SUB: '', ALLOWED_GOOGLE_ACCOUNTS: '', BLOCKED_GOOGLE_ACCOUNTS: '',
    ANTHROPIC_BASE_URL: mock.base, GITHUB_TOKEN: '', GH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '', CLAUDE_MODEL: '', PROVIDERS_FILE: join(data, 'providers.json'),
    OPENAI_API_KEY: OWNER_LLM_KEY, OPENAI_BASE_URL: `${llm.origin}/v1`, GEMINI_API_KEY: '', GOOGLE_API_KEY: '' },
});
test.after(async () => { child.kill(); github.closeAllConnections(); github.close(); await mock.close(); await llm.close(); rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

const cookie = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0] || '';
const api = (session, path, body) => fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { cookie: session, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
const read = async (session, path, body) => { const r = await api(session, path, body); const text = await r.text(); return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() }; };

async function githubSignIn(login, { state, kept, query = '' } = {}) {
  const start = await fetch(`${BASE}/auth/github`, { redirect: 'manual' });
  const to = new URL(start.headers.get('location'));
  assert.equal(to.searchParams.get('redirect_uri'), `${BASE}/auth/github/callback`);
  const res = await fetch(`${BASE}/auth/github/callback?code=${login}&state=${state ?? to.searchParams.get('state')}${query}`, { headers: { cookie: kept ?? cookie(start, 'ghbo') } });
  return { status: res.status, text: await res.text(), session: cookie(res, 'ghbs'), to, stateCookie: cookie(start, 'ghbo'), cleared: res.headers.getSetCookie().some((c) => /^ghbo=;.*Max-Age=0/.test(c)) };
}
const folders = () => { try { return readdirSync(join(data, '.users')).sort(); } catch { return []; } };
const people = async () => (await read(owner, '/api/users')).json.github.people;

const form = await fetch(`${BASE}/signin`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ key: KEY }) });
const owner = cookie(form, 'ghbs');
// The owner saves a provider and a Claude key that a member must not be able to use.
await api(owner, '/api/providers/save', { id: 'openai', models: ['mock-gpt'] });
await api(owner, '/api/settings/claude', { method: 'apikey', secret: GOOD_KEY });

let bob;

test('the sign-in page offers GitHub alone, with the access key below; what is not listed in LOGIN_METHODS is off', async () => {
  const page = await read('', '/');
  assert.equal(page.status, 401);
  assert.match(page.text, /<a class="btn primary gh" href="\/auth\/github"><svg[^>]*>.*<\/svg>Continue with GitHub<\/a>/);
  assert.match(page.text, /Only people added by the owner of this board can sign in\./);
  assert.match(page.text, /<details><summary>Use an access key instead<\/summary><form method="post" action="\/signin">/);
  assert.ok(page.text.indexOf('Continue with GitHub') < page.text.indexOf('Use an access key instead'));
  assert.ok(!/Google|type="email"|\/auth\/password|role="alert"|New here/.test(page.text), 'no Google button and no email form, though Google is configured');
  // Their addresses answer exactly as an address that does not exist: the sign-in page, no redirect, no cookie.
  const nothing = await fetch(`${BASE}/auth/nothing`, { redirect: 'manual' });
  for (const path of ['/auth/google', '/auth/google/callback?code=x&state=y', '/auth/set-password?token=' + 'a'.repeat(43), '/auth/password']) {
    const r = await fetch(BASE + path, { redirect: 'manual' });
    assert.deepEqual([r.status, r.headers.get('location'), r.headers.getSetCookie(), await r.text()], [401, null, [], await nothing.clone().text()], path);
  }
  const posted = await fetch(`${BASE}/auth/password`, { method: 'POST', redirect: 'manual', headers: { origin: BASE }, body: new URLSearchParams({ email: 'a@example.com', password: 'correct horse battery' }) });
  assert.deepEqual([posted.status, posted.headers.getSetCookie()], [401, []]);
  assert.ok(!/Wrong email or password/.test(await posted.text()));
  // And the owner's side of them does nothing.
  const list = (await read(owner, '/api/users')).json;
  assert.deepEqual([list.password, list.available, list.users, list.me], [false, false, [], null]);
  for (const [path, body] of [['/api/users/invite', { email: 'x@example.com' }], ['/api/users/me', { email: 'me@example.com', password: 'correct horse battery' }], ['/api/users/remove', { id: 'p-0123456789abcdef01234567' }], ['/api/users/link', { id: 'p-0123456789abcdef01234567' }]]) {
    const r = await read(owner, path, body);
    assert.ok(r.status >= 400, path);
    assert.match(r.json.error, /switched off on this board/, path);
  }
  assert.equal(existsSync(join(data, '.password-users.json')), false);
});

test('a forged, replayed, cancelled or half-made answer signs nobody in, and the exchange is bound to the browser by PKCE', async () => {
  const forged = await githubSignIn('alice', { state: 'x'.repeat(32) });
  assert.deepEqual([forged.session, forged.status, forged.cleared], ['', 401, true]);
  assert.match(forged.text, /That sign-in expired/);
  for (const kept of ['', 'ghbo=', `ghbo=${'x'.repeat(32)}`, 'ghbo=..', 'ghbo=.']) assert.equal((await githubSignIn('alice', { kept })).session, '', kept);
  assert.equal((await githubSignIn('nobody')).session, '', 'a code GitHub does not know');
  const cancelled = await githubSignIn('alice', { query: '&error=access_denied' });
  assert.deepEqual([cancelled.session, cancelled.status], ['', 401]);
  assert.match(cancelled.text, /GitHub sign-in was cancelled/);
  // The address sent to GitHub carries only the challenge; the verifier stays in the cookie and goes with the code.
  const before = exchanges.length;
  const ok = await githubSignIn('alice');
  assert.ok(ok.session);
  assert.equal(exchanges.length, before + 1);
  const { code_verifier: verifier } = exchanges.at(-1);
  assert.deepEqual([ok.to.searchParams.get('code_challenge_method'), ok.to.searchParams.get('code_challenge')], ['S256', createHash('sha256').update(verifier).digest('base64url')]);
  assert.ok(ok.stateCookie.endsWith(`.${verifier}`) && !ok.to.search.includes(verifier));
  assert.ok(ok.cleared, 'one answer per attempt');
});

test('someone the owner has not added is refused by name: no session, nothing made for them, and their token is not kept', async () => {
  const dave = await githubSignIn('dave');
  assert.deepEqual([dave.status, dave.session, dave.cleared], [403, '', true]);
  assert.match(dave.text, /role="alert"[^>]*>.*dave has not been added to this board\. Ask the owner of this board to add the GitHub username dave\./);
  assert.match(dave.text, /Continue with GitHub/, 'on the sign-in page');
  assert.deepEqual(folders(), [], 'no folder');
  assert.ok(mock.revocations.includes(TOK.dave), 'the token GitHub gave was taken back');
  for (const file of readdirSync(data)) { try { assert.ok(!readFileSync(join(data, file), 'utf8').includes(TOK.dave), file); } catch (e) { if (e.code !== 'EISDIR') throw e; } }
  // bob is not in yet either: closed by default.
  assert.equal((await githubSignIn('bob')).status, 403);
  assert.deepEqual(folders(), []);
});

test('the owner adds people by username: resolved by GitHub to an id, personal accounts only', async () => {
  const empty = (await read(owner, '/api/users')).json.github;
  assert.deepEqual(empty, { ready: true, missing: [], owner: 'alice', available: true, reason: '', people: [], blocked: [], choosesRepos: false, signup: { mode: 'invited', source: 'default', default: 'invited', cap: 20, storageMb: 5, pinned: false } });
  for (const [login, why] of [['', /Enter a GitHub username/], ['bob smith', /Enter a GitHub username/], ['../bob', /Enter a GitHub username/], [{ a: 1 }, /Enter a GitHub username/], ['nobody-here', /GitHub has no user named nobody-here/],
    ['acme', /acme is an organization/], ['Alice', /That is you/], ['carol-work', /BLOCKED_GITHUB_LOGINS/]]) {
    const r = await read(owner, '/api/users/github/add', { login });
    assert.equal(r.status, 400, JSON.stringify(login));
    assert.match(r.json.error, why);
  }
  assert.deepEqual(await people(), []);
  const added = await read(owner, '/api/users/github/add', { login: ' @Bob ' });
  assert.equal(added.status, 200, added.text);
  assert.deepEqual([added.json.person.id, added.json.person.login, added.json.person.avatar, added.json.already], [2, 'bob', 'https://avatars.githubusercontent.com/u/2?v=4', false]);
  assert.ok(Math.abs(Date.parse(added.json.person.addedAt) - Date.now()) < 60000);
  assert.equal(mock.log.findLast((e) => e.lookup).token, TOK.alice, 'asked with the owner\'s account');
  assert.equal((await read(owner, '/api/users/github/add', { login: 'https://github.com/bob' })).json.already, true);
  assert.deepEqual(await people(), [added.json.person]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(data, '.github-users.json'), 'utf8')).fields), ['2'], 'kept by id');
});

test('once added, a person signs in, and gets their own GitHub account and none of the owner\'s credentials', async () => {
  assert.equal((await people())[0].signedIn, undefined, 'invited, not here yet');
  const revoked = mock.revocations.length;
  bob = (await githubSignIn('bob')).session;
  assert.ok(bob);
  assert.equal(mock.revocations.length, revoked, 'their token is kept, not taken back');
  assert.deepEqual(folders(), ['2']);
  assert.equal((await people())[0].signedIn, true, 'the owner sees that they came in');
  for (const [path, body] of [['/api/users'], ['/api/users/github/add', { login: 'dave' }], ['/api/users/github/remove', { id: 2 }], ['/api/users/invite', { email: 'x@example.com' }]]) {
    const r = await read(bob, path, body);
    assert.deepEqual([r.status, r.json], [403, { error: 'Only the owner of this board can do that.' }], path);
  }
  assert.deepEqual((await people()).map((p) => p.id), [2], 'and nothing changed');
  const mine = await read(bob, '/api/auth/status');
  assert.deepEqual([mine.json.member, mine.json.me, mine.json.login, mine.json.claude.tail], [true, 'bob', 'bob', '']);
  const accounts = await read(bob, '/api/auth/accounts');
  assert.deepEqual(accounts.json.accounts.map((a) => a.login), ['bob']);
  const providers = await read(bob, '/api/providers');
  assert.deepEqual(providers.json.providers.map((p) => [p.id, p.hasKey || false]), [['claude', false], ['openai', false], ['gemini', false]]);
  assert.equal(providers.json.providers[1].baseUrl, 'https://api.openai.com/v1', 'not the owner\'s address either');
  assert.equal((await read(bob, '/api/settings')).json.claude.saved.apikey, null);
  const repos = await read(bob, '/api/repos');
  assert.ok(repos.text.includes('bob/tool') && !repos.text.includes('alice/app'));
  assert.equal((await read(bob, '/api/issues?repo=alice/app')).status >= 400, true);
  assert.equal(mock.last('/repos/alice/app')?.token ?? TOK.bob, TOK.bob, 'only ever asked with bob\'s token');

  const hers = await read(owner, '/api/auth/status');
  assert.deepEqual([hers.json.member, hers.json.login], [undefined, 'alice']);
});

test('the loop, remote access, local sign-ins and provider addresses stay with the owner', async () => {
  for (const [path, body] of [
    ['/api/runner/start', { repo: 'bob/tool', confirm: true }], ['/api/runner/log?repo=bob/tool'], ['/api/runner/stop-all', {}],
    ['/api/tunnel/start', {}], ['/api/login/claude/start', {}], ['/api/auth/device', {}], ['/api/models/test', { repo: 'bob/tool' }],
    ['/api/providers/add', { label: 'x', baseUrl: 'http://127.0.0.1:1' }],
  ]) assert.equal((await read(bob, path, body)).status, 403, path);
  assert.match((await read(bob, '/api/providers/save', { id: 'openai', baseUrl: 'http://127.0.0.1:9/v1' })).text, /Only the owner/);
  assert.match((await read(bob, '/api/settings/claude', { method: 'login' })).text, /your own Anthropic API key/);
  assert.match((await read(bob, '/api/settings/claude/test', {})).text, /Save your Anthropic API key first/);
  assert.deepEqual((await read(bob, '/api/runner/agents')).json, { agents: [] });
  assert.match((await read(bob, '/api/runner?repo=bob/tool')).text, /only for the owner/);
});

test('a member cannot chat on the owner\'s keys, and their own keys stay theirs', async () => {
  const claude = await read(bob, '/api/chat', { repo: 'bob/tool', chatId: 'a', message: 'hi' });
  assert.match(claude.text, /Add your own Anthropic API key/);
  const calls = llm.log.length;
  const openai = await read(bob, '/api/chat', { repo: 'bob/tool', chatId: 'a', provider: 'openai', model: 'mock-gpt', message: '[[script:hello]] hi' });
  assert.match(openai.text, /no API key/);
  assert.equal(llm.log.length, calls, 'nothing was sent on the owner\'s key');

  const bobKey = 'sk-bob-MOCK-key-0123456789abcdefghij';
  assert.equal((await read(bob, '/api/providers/save', { id: 'openai', apiKey: bobKey })).status, 200);
  assert.ok(!(await read(owner, '/api/providers')).text.includes('ghij'));
  assert.ok(readFileSync(join(data, '.users', '2', '.providers.json'), 'utf8').includes(bobKey));
  assert.ok(!readFileSync(join(data, 'providers.json'), 'utf8').includes(bobKey));
});

test("a member's chat works on their own key and token, without the checkout or loop tools", async () => {
  const key = 'sk-bob-MOCK-key-0123456789abcdefghij';
  const mine = await startLlm({ key });
  // Written to disk directly: the board itself never lets a member choose an address.
  writeFileSync(join(data, '.users', '2', '.providers.json'), JSON.stringify({ version: 1, providers: { openai: { apiKey: key, baseUrl: `${mine.origin}/v1`, models: ['mock-gpt'] } }, custom: [] }));
  SCRIPTS.mine = (step) => [{ calls: [{ name: 'list_issues', args: { repo: 'bob/tool' } }] }, { text: 'Done.' }][step];
  const res = await read(bob, '/api/chat', { repo: 'bob/tool', chatId: 'b', provider: 'openai', model: 'mock-gpt', message: '[[script:mine]] go' });
  assert.match(res.text, /"type":"done"/);
  assert.equal(mock.last('/repos/bob/tool/issues').token, TOK.bob);
  const offered = mine.log.at(-1).body.tools.map((t) => t.function.name);
  assert.ok(offered.includes('list_issues'));
  for (const name of ['sync_repo', 'run_loop_skill', 'dispatch_agents', 'agent_status', 'stop_agent']) assert.ok(!offered.includes(name), name);
  await mine.close();
});

test('sign out ends only your own sessions', async () => {
  const second = (await githubSignIn('bob')).session;
  assert.equal((await read(bob, '/api/session/logout-all', {})).status, 200);
  assert.equal((await read(bob, '/api/auth/status')).status, 401);
  assert.equal((await read(second, '/api/auth/status')).status, 401);
  assert.equal((await read(owner, '/api/auth/status')).status, 200);
});

test('the owner can sign in with GitHub too and gets the whole board', async () => {
  const mine = (await githubSignIn('alice')).session;
  const s = await read(mine, '/api/auth/status');
  assert.deepEqual([s.json.member, s.json.me, s.json.claude.method], [undefined, 'alice', 'apikey']);
  assert.equal((await read(mine, '/api/tunnel')).status, 200);
  assert.equal((await read(mine, '/api/users')).status, 200);
  assert.deepEqual(folders(), ['2'], 'the owner has no member folder');
  // Signed in with GitHub, the owner cannot take themself off by their own id; nothing is signed out.
  const self = await read(mine, '/api/users/github/remove', { id: 1 });
  assert.deepEqual([self.status, self.json.error], [400, 'That is you. The owner cannot be removed.']);
  assert.equal((await read(mine, '/api/auth/status')).status, 200);
});

test('the owner signing in repairs a lost GitHub connection, and never replaces a working one', async () => {
  const saved = () => JSON.parse(readFileSync(join(data, '.gh-accounts.json'), 'utf8')).accounts.map((a) => [a.login, a.token, a.source]);
  assert.deepEqual(saved(), [['alice', TOK.alice, 'token']]);
  // Healthy: the token from this sign-in is dropped, and taken back at GitHub.
  let taken = mock.revocations.filter((t) => t === TOK.alice2).length;
  assert.ok((await githubSignIn('alice2')).session);
  assert.deepEqual(saved(), [['alice', TOK.alice, 'token']]);
  assert.equal(mock.revocations.filter((t) => t === TOK.alice2).length, taken + 1);
  // Revoked at GitHub, before the board has noticed: signing in saves the new token, and the board works again.
  mock.revoke(TOK.alice);
  try {
    taken = mock.revocations.filter((t) => t === TOK.alice2).length;
    const mine = (await githubSignIn('alice2')).session;
    assert.ok(mine);
    assert.deepEqual(saved(), [['alice', TOK.alice2, 'device']]);
    assert.equal(mock.revocations.filter((t) => t === TOK.alice2).length, taken, 'kept this time');
    const accounts = (await read(mine, '/api/auth/accounts?check=1')).json.accounts;
    assert.deepEqual(accounts.map((a) => [a.login, a.status, a.sourceLabel]), [['alice', 'ok', 'GitHub sign-in']]);
    assert.ok((await read(owner, '/api/repos')).text.includes('alice/app'));
  } finally { mock.restore(TOK.alice); }
  // A member signing in never touches the owner's accounts.
  assert.ok((await githubSignIn('bob')).session);
  assert.deepEqual(saved(), [['alice', TOK.alice2, 'device']]);
});

test('removing someone ends their access on their next request and deletes what they stored, and only theirs', async () => {
  bob = (await githubSignIn('bob')).session;
  assert.equal((await read(owner, '/api/users/github/add', { login: 'erin' })).status, 200);
  const erin = (await githubSignIn('erin')).session;
  const second = (await githubSignIn('erin')).session;
  assert.equal((await read(erin, '/api/providers/save', { id: 'openai', apiKey: 'sk-erin-MOCK-key-0123456789abcdefgh' })).status, 200);
  assert.deepEqual(folders(), ['2', '5']);
  assert.ok(readFileSync(join(data, '.users', '5', '.gh-accounts.json'), 'utf8').includes(TOK.erin));

  // Ids that are not a person's change nothing and sign nobody out, least of all everybody.
  for (const id of [undefined, null, '', 0, -5, 5.5, 'erin', '5/..', '../2', 'g-5', [5], { id: 5 }, '05', true]) {
    const r = await read(owner, '/api/users/github/remove', { id });
    assert.deepEqual([r.status, r.json.error], [400, 'That is not one of the people added here.'], JSON.stringify(id));
  }
  assert.deepEqual([(await read(owner, '/api/auth/status')).status, (await read(bob, '/api/auth/status')).status, (await read(erin, '/api/auth/status')).status], [200, 200, 200]);
  assert.deepEqual(folders(), ['2', '5']);

  // Every request asks the stored list, not the session: off the list by any route (another server, a removal that
  // stopped half way), the very next request is refused and that session is ended for good.
  const file = join(data, '.github-users.json');
  const listed = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...listed, fields: { 2: listed.fields[2] } }));
  const page = await fetch(BASE, { headers: { cookie: second } });
  assert.equal(page.status, 401);
  assert.match(await page.text(), /role="alert"[^>]*>.*erin is no longer on this board\. Ask the owner of this board to add the GitHub username erin\./);
  writeFileSync(file, JSON.stringify(listed));
  assert.equal((await read(second, '/api/auth/status')).status, 401, 'back on the list, the ended session stays ended');
  assert.equal((await read(erin, '/api/auth/status')).status, 200, 'their other session is fine again');
  assert.equal((await read(bob, '/api/auth/status')).status, 200);

  assert.deepEqual((await read(owner, '/api/users/github/remove', { id: 5 })).json, { ok: true });
  const after = await fetch(BASE, { headers: { cookie: erin } });
  assert.equal(after.status, 401);
  assert.match(await after.text(), /Continue with GitHub/);
  assert.equal((await read(erin, '/api/auth/status')).status, 401);
  assert.deepEqual(folders(), ['2'], 'their folder is gone, bob\'s is not');
  assert.ok(readFileSync(join(data, '.users', '2', '.gh-accounts.json'), 'utf8').includes(TOK.bob));
  assert.deepEqual((await people()).map((p) => p.login), ['bob']);
  assert.equal((await read(bob, '/api/auth/status')).status, 200);
  assert.equal((await read(owner, '/api/auth/status')).status, 200);
  const back = await githubSignIn('erin');
  assert.deepEqual([back.status, back.session], [403, '']);
  assert.deepEqual(folders(), ['2']);
  assert.deepEqual((await read(owner, '/api/users/github/remove', { id: 5 })).json, { ok: true }, 'again, for a removal that stopped half way');
});

test('a sign-in racing a removal never leaves a way in, or anything stored', async () => {
  for (let round = 0; round < 6; round++) {
    assert.equal((await read(owner, '/api/users/github/add', { login: 'erin' })).status, 200);
    const early = round % 2 ? (await githubSignIn('erin')).session : '';
    const [signedIn] = await Promise.all([githubSignIn('erin'), new Promise((r) => setTimeout(r, round * 3)).then(() => read(owner, '/api/users/github/remove', { id: 5 }))]);
    for (const session of [signedIn.session, early].filter(Boolean)) assert.equal((await read(session, '/api/auth/status')).status, 401, `round ${round}`);
    assert.deepEqual(folders(), ['2'], `round ${round}`);
    assert.deepEqual((await people()).map((p) => p.id), [2]);
  }
  // Added back afterwards, they start from nothing and it works.
  assert.equal((await read(owner, '/api/users/github/add', { login: 'erin' })).status, 200);
  const erin = (await githubSignIn('erin')).session;
  assert.deepEqual((await read(erin, '/api/auth/accounts')).json.accounts.map((a) => a.login), ['erin']);
  assert.equal((await read(erin, '/api/providers')).json.providers[1].hasKey || false, false);
  assert.equal((await read(owner, '/api/users/github/remove', { id: '5' })).status, 200);
});

test('a blocked account is refused though it has a GitHub account, and nothing is made for it', async () => {
  const carol = await githubSignIn('carol');
  assert.deepEqual([carol.status, carol.session], [403, '']);
  assert.match(carol.text, /This account cannot use this board/);
  assert.ok(mock.revocations.includes(TOK.carol));
  assert.deepEqual(folders(), ['2']);
});

test('membership follows the account, not the name: renamed, bob stays in; whoever takes the name "bob" stays out', async () => {
  mock.rename(2, 'robert'); mock.rename(4, 'bob'); // dave's account is now called bob
  try {
    const pretender = await githubSignIn('dave');
    assert.deepEqual([pretender.status, pretender.session], [403, '']);
    assert.match(pretender.text, /bob has not been added to this board/);
    assert.equal((await read(bob, '/api/auth/status')).status, 200, 'the session from before the rename');
    const robert = (await githubSignIn('bob')).session;
    const s = (await read(robert, '/api/auth/status')).json;
    assert.deepEqual([s.member, s.me], [true, 'robert']);
    assert.deepEqual(folders(), ['2']);
  } finally { mock.rename(2, 'bob'); mock.rename(4, 'dave'); }
});

test('a list that cannot be read lets nobody but the owner in', async () => {
  const file = join(data, '.github-users.json');
  const good = readFileSync(file, 'utf8');
  writeFileSync(file, '{ not json');
  try {
    const r = await read(bob, '/api/auth/status');
    assert.equal(r.status, 500);
    assert.match(r.json.error, /could not be read, so only the owner can sign in with GitHub/);
    const tried = await githubSignIn('bob');
    assert.equal(tried.session, '');
    assert.match(tried.text, /could not be read/);
    assert.equal((await read(owner, '/api/auth/status')).status, 200);
    assert.ok((await githubSignIn('alice')).session, 'the owner does not depend on the list');
  } finally { writeFileSync(file, good); }
  assert.equal((await read(bob, '/api/auth/status')).status, 200);
});
