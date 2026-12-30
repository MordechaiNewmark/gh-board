// LOGIN_METHODS on a real server: one board, restarted with different settings over the same data. A way of signing in
// that is not listed is off even with everything it needs in place: no form, its addresses answer like any unknown
// one, the owner's side of it does nothing, and sessions made with it stop being valid. What it stored is kept, so
// listing it again brings the people back. The access key works throughout.
import { freePort } from './free-port.mjs';
import './browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, TOK } from './mock.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = 'access-key-for-the-owner-0123456789';
const PW = 'correct horse battery';
const data = mkdtempSync(join(tmpdir(), 'ghb-lm-'));
const mock = await startMock();
writeFileSync(join(data, '.gh-token'), TOK.alice);
let child = null; let output = '';

/** The board, started (again) with this LOGIN_METHODS. `undefined` leaves it unset. */
async function start(methods, extra = {}) {
  await stop();
  output = '';
  const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ACCESS_KEY: KEY, ALLOWED_HOSTS: '', READ_ONLY: '', CHAT_MODE: '', HOSTED: '', VERCEL: '', GH_BOARD_DATA_DIR: data,
    GITHUB_API_URL: mock.base, GITHUB_OAUTH_URL: mock.base, GITHUB_CLIENT_ID: 'client-id', GITHUB_CLIENT_SECRET: 'oauth-secret', GITHUB_SIGNINS_PER_ADDRESS: '1000', OWNER_GITHUB_LOGIN: 'alice', BLOCKED_GITHUB_LOGINS: '',
    GOOGLE_CLIENT_ID: 'google-client-id', GOOGLE_CLIENT_SECRET: 'google-secret', GOOGLE_OAUTH_URL: mock.base, OWNER_GOOGLE_SUB: '', ALLOWED_GOOGLE_ACCOUNTS: '', BLOCKED_GOOGLE_ACCOUNTS: '',
    ANTHROPIC_BASE_URL: mock.base, GITHUB_TOKEN: '', GH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '', CLAUDE_MODEL: '', PROVIDERS_FILE: join(data, 'providers.json'), OPENAI_API_KEY: '', GEMINI_API_KEY: '', GOOGLE_API_KEY: '', ...extra };
  delete env.LOGIN_METHODS;
  if (methods !== undefined) env.LOGIN_METHODS = methods;
  child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env });
  for (const s of [child.stdout, child.stderr]) s.on('data', (c) => { output += c; });
  for (let i = 0; i < 150; i++) { try { await fetch(BASE); return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  throw new Error(`The board did not start: ${output}`);
}
async function stop() {
  if (!child) return;
  const gone = new Promise((r) => child.once('exit', r));
  child.kill(); await gone; child = null;
}
test.after(async () => { await stop(); await mock.close(); rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

const cookie = (res, name = 'ghbs') => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0] || '';
const read = async (session, path, body) => {
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', redirect: 'manual', headers: { cookie: session, ...(body && { 'Content-Type': 'application/json', origin: BASE }) }, ...(body && { body: JSON.stringify(body) }) });
  const text = await r.text();
  return { status: r.status, text, location: r.headers.get('location'), json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};
let from = 0;
async function post(path, fields) {
  const res = await fetch(BASE + path, { method: 'POST', redirect: 'manual', headers: { origin: BASE, 'x-forwarded-for': `10.3.0.${++from}` }, body: new URLSearchParams(fields) });
  return { status: res.status, text: await res.text(), session: cookie(res) };
}
const keyIn = async () => cookie(await fetch(`${BASE}/signin`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ key: KEY }) }));
const page = async () => (await read('', '/')).text;
const has = (text) => ({ github: /href="\/auth\/github"/.test(text), google: /href="\/auth\/google"/.test(text), password: /action="\/auth\/password"/.test(text), key: /action="\/signin"/.test(text) });
/** How each way's own address answers someone who is not signed in. `password`: whether a wrong password is answered as one. */
const doors = async () => ({ github: (await read('', '/auth/github')).status, google: (await read('', '/auth/google')).status, setPassword: (await read('', `/auth/set-password?token=${'a'.repeat(43)}`)).status, password: /Wrong email or password/.test((await post('/auth/password', { email: 'dana@example.com', password: 'not the password!' })).text) });

let dana; let danaId; let link;

test('all three listed: each has its button or form, and the owner adds an email user', async () => {
  await start(' Password, github ,GOOGLE ');
  assert.deepEqual(has(await page()), { github: true, google: true, password: true, key: true });
  assert.deepEqual(await doors(), { github: 302, google: 302, setPassword: 410, password: true });
  assert.ok(!/LOGIN_METHODS/.test(output), 'nothing to warn about');
  const owner = await keyIn();
  const invited = await read(owner, '/api/users/invite', { email: 'dana@example.com' });
  assert.equal(invited.status, 200, invited.text);
  danaId = invited.json.user.id; link = new URL(invited.json.link).searchParams.get('token');
  const done = await post('/auth/set-password', { token: link, password: PW, confirm: PW });
  assert.equal(done.status, 303);
  dana = done.session;
  assert.equal((await read(dana, '/api/auth/status')).json.passwordUser, true);
  const view = (await read(owner, '/api/users')).json;
  assert.deepEqual([view.password, view.available, view.users.length, view.github.ready], [true, true, 1, true]);
});

test('not set: GitHub alone. Email sign-in is off though its users are stored, and their sessions are no longer valid', async () => {
  await start(undefined);
  const text = await page();
  assert.deepEqual(has(text), { github: true, google: false, password: false, key: true });
  assert.match(text, /class="btn primary gh"/);
  const unknown = (await read('', '/auth/no-such-thing')).status;
  assert.deepEqual(await doors(), { github: 302, google: unknown, setPassword: unknown, password: false });
  assert.equal(unknown, 401);
  // The session from before, the right password, and the link: none of them opens anything.
  assert.equal((await read(dana, '/api/auth/status')).status, 401);
  const tried = await post('/auth/password', { email: 'dana@example.com', password: PW });
  assert.deepEqual([tried.status, tried.session, /Wrong email or password/.test(tried.text)], [401, '', false]);
  const owner = await keyIn();
  assert.ok(owner, 'the access key always works');
  const fresh = (await read(owner, '/api/users/link', { id: danaId }));
  assert.ok(fresh.status >= 400 && !fresh.json.link);
  assert.match(fresh.json.error, /switched off on this board/);
  const view = (await read(owner, '/api/users')).json;
  assert.deepEqual([view.password, view.available, view.reason, view.users, view.me], [false, false, '', [], null]);
  assert.equal((await read(owner, '/api/account/password', { current: PW, password: 'another long password' })).status, 400);
  // Nothing was thrown away: the record is still on disk.
  assert.ok(Object.keys(JSON.parse(readFileSync(join(data, '.password-users.json'), 'utf8')).fields).includes(danaId));
});

test('listed again, the same person signs in with the same password; the old session stays ended', async () => {
  await start('password');
  assert.deepEqual(has(await page()), { github: false, google: false, password: true, key: true });
  const unknown = (await read('', '/auth/no-such-thing')).status;
  assert.deepEqual(await doors(), { github: unknown, google: unknown, setPassword: 410, password: true }, 'GitHub is off now, with its three settings still there');
  assert.equal((await read(dana, '/api/auth/status')).status, 401);
  const again = await post('/auth/password', { email: 'dana@example.com', password: PW });
  assert.equal(again.status, 303);
  assert.equal((await read(again.session, '/api/auth/status')).json.me, 'dana@example.com');
  const owner = await keyIn();
  const view = (await read(owner, '/api/users')).json;
  assert.deepEqual([view.password, view.users.map((u) => u.email), view.github], [true, ['dana@example.com'], null]);
  const add = await read(owner, '/api/users/github/add', { login: 'bob' });
  assert.deepEqual([add.status, /switched off on this board/.test(add.json.error)], [400, true]);
  assert.equal((await read(owner, '/api/users/github/remove', { id: 2 })).status, 400);
});

test('unknown words are ignored with one warning, and only the access key is left when nothing known remains', async () => {
  await start('gitub, pasword,gitub');
  assert.deepEqual(has(await page()), { github: false, google: false, password: false, key: true });
  assert.match(await page(), /Enter the access key of this board/, 'the key form is the main form');
  assert.equal(output.match(/LOGIN_METHODS/g)?.length, 1, output);
  assert.match(output, /LOGIN_METHODS: ignoring "gitub", "pasword"\. It takes github, google, password\./);
  for (const secret of ['oauth-secret', 'google-secret', KEY]) assert.ok(!output.includes(secret));
  const owner = await keyIn();
  assert.equal((await read(owner, '/api/auth/status')).status, 200);
  const view = (await read(owner, '/api/users')).json;
  assert.deepEqual([view.password, view.github, view.users], [false, null, []]);
});

test('GitHub listed but not set up: no button, the key form is the main one, and Settings says what is missing', async () => {
  await start('github', { GITHUB_CLIENT_SECRET: '', OWNER_GITHUB_LOGIN: '' });
  const text = await page();
  assert.deepEqual(has(text), { github: false, google: false, password: false, key: true });
  assert.match(text, /<button class="btn primary" type="submit">Sign in<\/button>/);
  assert.equal((await read('', '/auth/github')).status, 401);
  const owner = await keyIn();
  const view = (await read(owner, '/api/users')).json.github;
  assert.deepEqual([view.ready, view.missing, view.people], [false, ['GITHUB_CLIENT_SECRET', 'OWNER_GITHUB_LOGIN'], []]);
  const add = await read(owner, '/api/users/github/add', { login: 'bob' });
  assert.equal(add.status, 400);
  assert.match(add.json.error, /not set up yet.*Missing: GITHUB_CLIENT_SECRET, OWNER_GITHUB_LOGIN\./);
});
