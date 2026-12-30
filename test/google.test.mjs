// Sign in with Google on a real server that has no GitHub sign-in: the protocol checks, members, the owner rule, sign-out.
import { freePort } from './free-port.mjs';
import './browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, TOK } from './mock.mjs';
import { startGoogle, CLIENT_ID, CLIENT_SECRET } from './mock-google.mjs';
import { createUsers } from '../users.mjs';
import { createSessions, fileStore } from '../session.mjs';
import { createGoogle } from '../google.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = await freePort();
const BASE = `http://localhost:${PORT}`;
const KEY = 'access-key-for-the-owner-0123456789';
const OWNER_SUB = '109876543210987654321';
// Two real-length ids that are the same number once they lose precision.
const [SUB, NEAR] = ['112233445566778899001', '112233445566778899002'];
assert.equal(Number(SUB), Number(NEAR));
const data = mkdtempSync(join(tmpdir(), 'ghb-google-'));
const mock = await startMock();
const google = await startGoogle();
const child = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT, stdio: 'ignore',
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ACCESS_KEY: KEY, ALLOWED_HOSTS: '', READ_ONLY: '', CHAT_MODE: '', HOSTED: '', VERCEL: '', GH_BOARD_DATA_DIR: data,
    GITHUB_API_URL: mock.base, GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '', OWNER_GITHUB_LOGIN: '', GITHUB_TOKEN: TOK.alice, GH_TOKEN: '',
    LOGIN_METHODS: 'google', GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: CLIENT_SECRET, GOOGLE_OAUTH_URL: google.base, OWNER_GOOGLE_SUB: OWNER_SUB, BLOCKED_GOOGLE_ACCOUNTS: 'Banned@example.com, 555', ALLOWED_GOOGLE_ACCOUNTS: '',
    ANTHROPIC_BASE_URL: mock.base, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '', CLAUDE_MODEL: '', PROVIDERS_FILE: join(data, 'providers.json'), OPENAI_API_KEY: '', GEMINI_API_KEY: '', GOOGLE_API_KEY: '' },
});
test.after(async () => { child.kill(); google.close(); await mock.close(); rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

const setCookie = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) || '';
const cookie = (res, name) => setCookie(res, name).split(';')[0];
const api = (session, path, body) => fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { cookie: session, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
const start = async () => { const r = await fetch(`${BASE}/auth/google`, { redirect: 'manual' }); return { res: r, to: new URL(r.headers.get('location')), kept: cookie(r, 'ghbg') }; };
async function answer(params, kept) {
  const res = await fetch(`${BASE}/auth/google/callback?${new URLSearchParams(params)}`, { headers: { cookie: kept }, redirect: 'manual' });
  return { status: res.status, text: await res.text(), session: cookie(res, 'ghbs'), cleared: /Max-Age=0/.test(setCookie(res, 'ghbg')) };
}
async function signIn(claims, { state, forged } = {}) {
  const s = await start();
  return answer({ state: state ?? s.to.searchParams.get('state'), code: google.agree(s.to, claims, { forged }) }, s.kept);
}
const refused = (r, why, name) => { assert.deepEqual([r.status, r.session, r.cleared], [401, '', true], name); assert.match(r.text, why, name); };
const person = { sub: SUB, email: 'Pat@example.com' };

test('the sign-in page offers Google only, and asks for identity scopes with state, nonce and PKCE', async () => {
  const page = await (await fetch(BASE)).text();
  assert.match(page, /Continue with Google/);
  assert.ok(!page.includes('Continue with GitHub'));
  const { res, to } = await start();
  const q = to.searchParams;
  assert.deepEqual([q.get('scope'), q.get('response_type'), q.get('code_challenge_method'), q.get('redirect_uri')], ['openid email profile', 'code', 'S256', `${BASE}/auth/google/callback`]);
  assert.ok(q.get('state').length >= 32 && q.get('nonce').length >= 32 && q.get('code_challenge').length === 43);
  assert.ok(!to.href.includes(CLIENT_SECRET));
  assert.match(setCookie(res, 'ghbg'), /; HttpOnly; SameSite=Lax; Path=\/auth\/google; Max-Age=600$/);
});

test('a sign-in started on 127.0.0.1 continues on localhost, the address Google knows', async () => {
  const r = await fetch(`http://127.0.0.1:${PORT}/auth/google`, { redirect: 'manual' });
  assert.deepEqual([r.status, r.headers.get('location'), r.headers.getSetCookie()], [302, `${BASE}/auth/google`, []]);
});

test('a wrong or missing state signs nobody in', async () => {
  refused(await signIn(person, { state: 'x'.repeat(32) }), /expired/);
  const s = await start();
  refused(await answer({ state: s.to.searchParams.get('state'), code: google.agree(s.to, person) }, ''), /expired/);
  refused(await answer({}, ''), /expired/);
});

test('an ID token that is not exactly ours is refused', async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const [name, claims, opts] of [
    ['nonce', { nonce: 'someone-elses' }], ['no nonce', { nonce: undefined }], ['audience', { aud: 'another-app' }], ['issuer', { iss: 'https://accounts.example.com' }],
    ['expired', { iat: now - 7200, exp: now - 3600 }], ['signature', {}, { forged: true }],
  ]) refused(await signIn({ ...person, ...claims }, opts), /did not accept/, name);
  refused(await signIn({ ...person, sub: '../../x' }), /did not say who/);
  refused(await signIn({ ...person, sub: undefined }), /did not say who/);
});

test('an unverified email, a cancel and a provider error are each explained', async () => {
  refused(await signIn({ ...person, email_verified: false }), /Verify the email address/);
  const s = await start(); const state = s.to.searchParams.get('state');
  refused(await answer({ state, error: 'access_denied' }, s.kept), /cancelled/);
  const odd = await answer({ state, error: '<b>server_error</b>', error_description: 'zzz' }, s.kept);
  refused(odd, /could not complete/);
  assert.ok(!odd.text.includes('server_error') && !odd.text.includes('zzz'), 'nothing from the address is shown');
  refused(await answer({ state, code: 'made-up' }, s.kept), /did not accept/);
});

test('a new person is a member with no GitHub account, and can add one in the app', async () => {
  const r = await signIn(person);
  assert.deepEqual([r.status, r.cleared], [200, true]);
  const me = await (await api(r.session, '/api/auth/status')).json();
  assert.deepEqual([me.member, me.connected, me.me, me.googleId, me.login ?? ''], [true, false, 'pat@example.com', SUB, '']);
  assert.deepEqual((await (await api(r.session, '/api/auth/accounts')).json()).accounts, []);
  assert.equal((await api(r.session, '/')).status, 200);
  assert.ok(!(await (await api(r.session, '/api/repos')).text()).includes('alice/'), 'not the owner\'s repositories');
  assert.equal((await api(r.session, '/api/runner/start', { repo: 'alice/app' })).status, 403);

  assert.equal((await api(r.session, '/api/auth/token', { token: TOK.bob })).status, 200);
  assert.match(await (await api(r.session, '/api/repos')).text(), /bob\/tool/);
  assert.ok(existsSync(join(data, '.users', `g-${SUB}`)));

  // An id one digit away is somebody else.
  const other = await signIn({ sub: NEAR, email: 'near@example.com' });
  assert.deepEqual((await (await api(other.session, '/api/auth/accounts')).json()).accounts, []);
  assert.deepEqual(readdirSync(join(data, '.users')).sort(), [`g-${SUB}`, `g-${NEAR}`]);
});

test('the owner is only the pinned Google id, whatever the email or address in the token says', async () => {
  const owner = await signIn({ sub: OWNER_SUB, email: 'owner@example.com' });
  const s = await (await api(owner.session, '/api/auth/status')).json();
  assert.deepEqual([s.member, s.login], [undefined, 'alice']);
  assert.equal((await api(owner.session, '/api/tunnel')).status, 200);
  const twin = await signIn({ sub: '42', email: 'owner@example.com' });
  assert.equal((await (await api(twin.session, '/api/auth/status')).json()).member, true);
});

test('blocked accounts are refused by email or id', async () => {
  refused(await signIn({ sub: '7', email: 'banned@example.com' }), /cannot use this board/);
  refused(await signIn({ sub: '555', email: 'fine@example.com' }), /cannot use this board/);
});

test('sign out ends the session, and everywhere ends only your own', async () => {
  const [a, b, other] = [(await signIn(person)).session, (await signIn(person)).session, (await signIn({ sub: NEAR, email: 'near@example.com' })).session];
  const status = async (s) => (await api(s, '/api/auth/status')).status;
  assert.equal((await api(a, '/api/session/logout', {})).status, 200);
  assert.deepEqual([await status(a), await status(b)], [401, 200]);
  await api(b, '/api/session/logout-all', {});
  assert.deepEqual([await status(b), await status(other)], [401, 200]);
  assert.ok(!readFileSync(join(data, '.sessions.json'), 'utf8').includes(CLIENT_SECRET));
});

test('off unless both settings are there, and the secret leaves the environment', () => {
  assert.equal(createGoogle({}).enabled, false);
  assert.equal(createGoogle({ GOOGLE_CLIENT_ID: 'x' }).enabled, false);
  const env = { GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y' };
  assert.equal(createGoogle(env).enabled, true);
  assert.equal(env.GOOGLE_CLIENT_SECRET, undefined);
});

test('an allow list lets in only those named, and the owner', () => {
  const g = createGoogle({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', OWNER_GOOGLE_SUB: '1', ALLOWED_GOOGLE_ACCOUNTS: 'a@example.com,3' });
  const blocked = (sub, login) => g.isBlocked({ id: `g-${sub}`, login });
  assert.deepEqual([blocked('1', 'o@example.com'), blocked('2', 'a@example.com'), blocked('3', 'x@example.com'), blocked('4', 'x@example.com')], [false, false, false, true]);
});

test('beside GitHub sign-in, the two stay separate people with separate sessions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ghb-both-'));
  const both = { LOGIN_METHODS: 'github,google', GITHUB_CLIENT_ID: 'a', GITHUB_CLIENT_SECRET: 'b', OWNER_GITHUB_LOGIN: 'alice', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 'd' };
  const make = (env) => createUsers({ env: { ...env }, dataDir: dir, apiBase: mock.base });
  const users = make(both);
  const [hub, goog] = [{ id: 2, login: 'bob' }, { id: 'g-2', login: 'bob' }];
  assert.notEqual(users.member(hub).dir, users.member(goog).dir);
  assert.equal(users.member(hub).dir, join(dir, '.users', '2'), 'where GitHub members always were');
  assert.deepEqual([users.isOwner({ id: 1, login: 'Alice' }), users.isOwner({ id: 'g-1', login: 'alice' })], [true, false]);
  for (const id of ['g-../x', '../x', 'g-', 1.5]) assert.throws(() => users.member({ id, login: 'x' }), /valid user id/);

  const store = fileStore(join(dir, 's.json'));
  const sessions = (u) => createSessions({ store, keys: () => [], userKey: u.sessionSecret });
  const tokens = [(await sessions(users).signInUser(hub)).token, (await sessions(users).signInUser(goog)).token];
  assert.deepEqual(await sessions(users).check(tokens[0]), hub);
  assert.deepEqual(await sessions(users).check(tokens[1]), goog);
  const off = sessions(make({ ...both, GOOGLE_CLIENT_SECRET: '' }));
  assert.deepEqual([await off.check(tokens[0]), await off.check(tokens[1])], [hub, false], 'turning Google off ends only its sessions');
  rmSync(dir, { recursive: true, force: true });
});
