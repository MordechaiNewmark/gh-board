// Email and password users on a real server on your own computer: the owner adds people with a one-time link, they are
// members and reach nothing of the owner's, and turning off, removing or a new password ends the right sessions.
import { freePort } from './free-port.mjs';
import { bare } from './browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, TOK, GOOD_KEY } from './mock.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = 'access-key-for-the-owner-0123456789';
const data = mkdtempSync(join(tmpdir(), 'ghb-pwu-'));
const mock = await startMock();
writeFileSync(join(data, '.gh-token'), TOK.alice);
let output = '';
const child = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ACCESS_KEY: KEY, ALLOWED_HOSTS: '', READ_ONLY: '', CHAT_MODE: '', HOSTED: '', VERCEL: '', GH_BOARD_DATA_DIR: data,
    LOGIN_METHODS: 'password', GITHUB_API_URL: mock.base, GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '', OWNER_GITHUB_LOGIN: 'bob@example.com', BLOCKED_GITHUB_LOGINS: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', OWNER_GOOGLE_SUB: '',
    ANTHROPIC_BASE_URL: mock.base, GITHUB_TOKEN: '', GH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '', CLAUDE_MODEL: '', PROVIDERS_FILE: join(data, 'providers.json'), OPENAI_API_KEY: '', GEMINI_API_KEY: '', GOOGLE_API_KEY: '' },
});
for (const s of [child.stdout, child.stderr]) s.on('data', (c) => { output += c; });
test.after(async () => { child.kill(); await mock.close(); rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

const cookie = (res, name = 'ghbs') => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0] || '';
const api = (session, path, body) => fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { cookie: session, ...(body && { 'Content-Type': 'application/json', origin: BASE }) }, ...(body && { body: JSON.stringify(body) }) });
const read = async (session, path, body) => { const r = await api(session, path, body); const text = await r.text(); return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() }; };
// Each sign-in comes from an address of its own unless a test says otherwise: tries are counted per address.
let from = 0;
const address = () => `10.1.${Math.floor(++from / 250)}.${from % 250 + 1}`;
/** A form posted by the board's own page (a browser says so in Origin), or as `headers` say. */
async function post(path, fields, { headers = { origin: BASE }, session = '', ip = address() } = {}) {
  const res = await bare(BASE + path, { method: 'POST', redirect: 'manual', headers: { ...headers, cookie: session, 'x-forwarded-for': ip }, body: new URLSearchParams(fields) }); // exactly these headers: this is where the refusals are tested
  return { status: res.status, text: await res.text(), session: cookie(res), location: res.headers.get('location'), setCookie: res.headers.getSetCookie().join('\n') };
}
const signIn = (email, password, o) => post('/auth/password', { email, password }, o);
const tokenOf = (link) => new URL(link).searchParams.get('token');
const stored = () => JSON.parse(readFileSync(join(data, '.password-users.json'), 'utf8'));
const secrets = []; // every password and link used here: none may reach the log or the disk

const owner = cookie(await fetch(`${BASE}/signin`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ key: KEY }) }));
const PW = 'correct horse battery'; secrets.push(PW);
let bob; let bobId; let bobPw; let carol; let carolId;

async function add(email, password) {
  const invited = await read(owner, '/api/users/invite', { email });
  assert.equal(invited.status, 200, invited.text);
  secrets.push(invited.json.link, tokenOf(invited.json.link), password);
  const done = await post('/auth/set-password', { token: tokenOf(invited.json.link), password, confirm: password });
  assert.equal(done.status, 303, done.text);
  return { id: invited.json.user.id, session: done.session };
}

test('the sign-in page has the email form, and the access key still opens the board', async () => {
  const page = await read('', '/');
  assert.equal(page.status, 401);
  assert.match(page.text, /<form[^>]*action="\/auth\/password"/);
  assert.match(page.text, /name="email"/);
  assert.match(page.text, /name="password"/);
  assert.match(page.text, /<form[^>]*action="\/signin"/);
  assert.match(page.text, /name="key"/);
  const s = await read(owner, '/api/auth/status');
  assert.deepEqual([s.status, s.json.member, s.json.passwordUser, s.json.login], [200, undefined, undefined, 'alice']);
  assert.deepEqual((await read(owner, '/api/users')).json, { available: true, reason: '', me: null, users: [], password: true, github: null });
});

test('the owner adds someone and gets a one-time link; looking at it does not use it up', async () => {
  const invited = await read(owner, '/api/users/invite', { email: ' Bob@Example.com ' });
  assert.equal(invited.status, 200, invited.text);
  const { user, link, expiresAt } = invited.json;
  bobId = user.id;
  assert.match(bobId, /^p-[0-9a-f]{24}$/);
  assert.deepEqual([user.email, user.status, user.lastSignInAt], ['bob@example.com', 'invited', null]);
  assert.match(link, new RegExp(`^${BASE}/auth/set-password\\?token=[A-Za-z0-9_-]{43}$`));
  assert.ok(Math.abs(Date.parse(expiresAt) - Date.now() - 72 * 3600e3) < 60e3);
  secrets.push(link, tokenOf(link));
  const again = await read(owner, '/api/users/invite', { email: 'bob@example.com' });
  assert.deepEqual([again.status, /already here/.test(again.json.error)], [400, true]);
  assert.equal((await read(owner, '/api/users/invite', { email: 'nope' })).status, 400);

  for (let i = 0; i < 3; i++) {
    const page = await fetch(link); // a chat app's preview, then the person
    const text = await page.text();
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(page.headers.getSetCookie().length, 0);
    assert.match(text, /<form[^>]*action="\/auth\/set-password"/);
    assert.ok(text.includes(`name="token" value="${tokenOf(link)}"`) || text.includes(`value="${tokenOf(link)}" name="token"`));
    assert.match(text, /name="password"/);
    assert.match(text, /name="confirm"/);
    assert.ok(text.includes('bob@example.com'));
  }
  assert.equal((await fetch(`${BASE}/auth/set-password?token=${'A'.repeat(43)}`)).status, 410);
  assert.equal((await fetch(`${BASE}/auth/set-password`)).status, 410);

  const token = tokenOf(link);
  // Another site cannot post the form, with or without saying where it comes from; nor does a mistake use the link up.
  for (const headers of [{ origin: 'https://evil.example' }, {}, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'null' }]) {
    assert.equal((await post('/auth/set-password', { token, password: PW, confirm: PW }, { headers })).status, 403, JSON.stringify(headers));
  }
  const differ = await post('/auth/set-password', { token, password: PW, confirm: `${PW}!` });
  assert.deepEqual([differ.status, differ.session], [400, '']);
  assert.ok(differ.text.includes(`value="${token}"`), 'the form again, with the link kept');
  const short = await post('/auth/set-password', { token, password: 'short', confirm: 'short' });
  assert.deepEqual([short.status, short.session], [400, '']);
  assert.match(short.text, /12 to 200 characters/);
  assert.equal((await read(owner, '/api/users')).json.users[0].status, 'invited');

  // A browser that says only "same-origin" (no Origin) is this board's page too.
  const done = await post('/auth/set-password', { token, password: PW, confirm: PW }, { headers: { 'sec-fetch-site': 'same-origin' } });
  assert.deepEqual([done.status, done.location], [303, '/']);
  assert.match(done.setCookie, /^ghbs=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+$/);
  bob = done.session;
  const reuse = await post('/auth/set-password', { token, password: 'another password!', confirm: 'another password!' });
  assert.deepEqual([reuse.status, reuse.session], [410, '']);
  assert.ok(!reuse.text.includes('name="password"'), 'no form for a link that is used up');
  assert.equal((await fetch(link)).status, 410);
  const listed = (await read(owner, '/api/users')).json.users;
  assert.deepEqual(listed.map((u) => [u.id, u.email, u.status]), [[bobId, 'bob@example.com', 'active']]);
  assert.match(listed[0].lastSignInAt, /^\d{4}-/);
});

test('a password user is a member: their own things, and no owner route, though the owner is named like their address', async () => {
  const s = await read(bob, '/api/auth/status');
  assert.deepEqual([s.status, s.json.member, s.json.passwordUser, s.json.me, s.json.connected, s.json.claude.tail], [200, true, true, 'bob@example.com', false, '']);
  assert.ok(!(await read(bob, '/api/repos')).text.includes('alice/app'), 'not the owner\'s GitHub account');
  for (const [path, body] of [
    ['/api/users'], ['/api/users/invite', { email: 'x@example.com' }], ['/api/users/link', { id: bobId }], ['/api/users/disable', { id: bobId, disabled: false }],
    ['/api/users/remove', { id: bobId }], ['/api/users/me', { email: 'bob@example.com', password: PW }], ['/api/users/me/remove', {}],
    ['/api/runner/start', { repo: 'alice/app', confirm: true }], ['/api/tunnel/start', {}], ['/api/login/claude/start', {}], ['/api/providers/add', { label: 'x', baseUrl: 'http://127.0.0.1:1' }], ['/api/notify', {}],
  ]) {
    const r = await read(bob, path, body);
    assert.deepEqual([r.status, r.json.error], [403, 'Only the owner of this board can do that.'], path);
  }
  assert.deepEqual((await read(owner, '/api/users')).json.me, null, 'and no owner login appeared');
  assert.equal((await read(bob, '/api/session')).json.signedIn, true);
  // Their own keys go to their own folder.
  assert.equal((await read(bob, '/api/settings/claude', { method: 'apikey', secret: GOOD_KEY })).status, 200);
  assert.ok(existsSync(join(data, '.users', bobId, '.claude-auth.json')));
  assert.ok(!existsSync(join(data, '.claude-auth.json')));
});

test('signing in: one answer for every failure, no cookie, and other sites cannot do it for you', async () => {
  const good = await signIn('BOB@example.com', PW);
  assert.deepEqual([good.status, good.location], [303, '/']);
  assert.match(good.setCookie, /^ghbs=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+$/);
  assert.equal((await read(good.session, '/api/auth/status')).json.me, 'bob@example.com');
  assert.notEqual(good.session, bob, 'a new session each time');

  const wrong = await signIn('bob@example.com', 'wrong password!');
  const stranger = await signIn('nobody@example.com', PW);
  for (const r of [wrong, stranger]) {
    assert.deepEqual([r.status, r.session, r.setCookie], [401, '', '']);
    assert.ok(r.text.includes('Wrong email or password.'));
    assert.match(r.text, /name="email"/);
  }
  assert.ok(wrong.text.includes('value="bob@example.com"'), 'the email is kept');
  assert.equal(wrong.text, stranger.text.replace('nobody@example.com', 'bob@example.com'), 'the same page whether or not the address is someone');
  const odd = await signIn('"><script>alert(1)</script>', 'x');
  assert.equal(odd.status, 401);
  assert.ok(!odd.text.includes('<script>alert(1)'));

  // Login CSRF: a page elsewhere posts its own account's email and password.
  for (const headers of [{ origin: 'https://evil.example' }, {}, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'null' }, { origin: `http://127.0.0.1:${PORT + 1}` }]) {
    const r = await signIn('bob@example.com', PW, { headers });
    assert.deepEqual([r.status, r.session], [403, ''], JSON.stringify(headers));
  }
  // The password is never taken from an address.
  const inUrl = await fetch(`${BASE}/auth/password?email=bob@example.com&password=${encodeURIComponent(PW)}`, { redirect: 'manual' });
  assert.equal(cookie(inUrl), '');
});

test('too many tries from one address, or at one account, are refused for a while', async () => {
  const ip = '10.9.9.9';
  for (let i = 0; i < 10; i++) assert.equal((await signIn(`guess${i}@example.com`, 'wrong password!', { ip })).status, 401);
  const locked = await signIn('bob@example.com', PW, { ip });
  assert.deepEqual([locked.status, locked.session], [429, '']);
  assert.ok(locked.text.includes('Too many attempts. Try again in 15 minutes.'));
  assert.equal((await signIn('bob@example.com', PW)).status, 303, 'bob, elsewhere, is not affected');

  // Twenty addresses guessing at one account: it then refuses everyone for the rest of the quarter hour, the same for an address nobody has.
  await add('target@example.com', 'the target password');
  for (const email of ['target@example.com', 'nobody-at-all@example.com']) {
    const tries = await Promise.all(Array.from({ length: 20 }, () => signIn(email, 'wrong password!')));
    assert.deepEqual([...new Set(tries.map((r) => r.status))], [401], email);
    const r = await signIn(email, 'the target password');
    assert.deepEqual([r.status, r.session], [429, ''], email);
  }
  assert.equal((await read(owner, '/api/auth/status')).status, 200, 'the access key session is untouched');
  const key = await fetch(`${BASE}/signin`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ key: KEY }) });
  assert.equal(key.status, 303, 'and the key itself has its own count');
});

test('changing your password asks for the current one, ends your other sessions and keeps this one', async () => {
  const other = (await signIn('bob@example.com', PW)).session;
  const NEW = 'a much newer password'; secrets.push(NEW);
  const wrong = await read(bob, '/api/account/password', { current: 'wrong password!', password: NEW });
  assert.deepEqual([wrong.status, wrong.json.error], [400, 'That is not your current password.']);
  assert.equal((await read(bob, '/api/account/password', { current: PW, password: 'short' })).status, 400);
  assert.equal((await read(other, '/api/auth/status')).status, 200);
  const notMine = await read(owner, '/api/account/password', { current: KEY, password: NEW });
  assert.deepEqual([notMine.status, /email and password/.test(notMine.json.error)], [400, true]);

  assert.deepEqual((await read(bob, '/api/account/password', { current: PW, password: NEW })).json, { ok: true });
  assert.equal((await read(bob, '/api/auth/status')).status, 200, 'this session stays');
  assert.equal((await read(other, '/api/auth/status')).status, 401, 'the others end');
  assert.equal((await signIn('bob@example.com', PW)).status, 401);
  assert.equal((await signIn('bob@example.com', NEW)).status, 303);

  // Ten wrong tries, then even the right one is refused for a while.
  for (let i = 0; i < 10; i++) assert.equal((await read(bob, '/api/account/password', { current: `guess number ${i}!!`, password: 'never mind this one' })).status, 400);
  const locked = await read(bob, '/api/account/password', { current: NEW, password: 'never mind this one' });
  assert.deepEqual([locked.status, locked.json.error], [429, 'Too many attempts. Try again in 15 minutes.']);
  assert.equal((await signIn('bob@example.com', NEW)).status, 303, 'nothing changed');
});

test('sign out everywhere ends only your own sessions', async () => {
  const NEW = 'a much newer password';
  const [a, b] = [(await signIn('bob@example.com', NEW)).session, (await signIn('bob@example.com', NEW)).session];
  carol = await add('carol@example.com', 'carol has a password'); carolId = carol.id;
  assert.equal((await read(a, '/api/session/logout-all', {})).status, 200);
  for (const s of [a, b, bob]) assert.equal((await read(s, '/api/auth/status')).status, 401);
  assert.equal((await read(carol.session, '/api/auth/status')).status, 200);
  assert.equal((await read(owner, '/api/auth/status')).status, 200);
  bob = (await signIn('bob@example.com', NEW)).session;
  const one = (await signIn('bob@example.com', NEW)).session;
  assert.equal((await read(one, '/api/session/logout', {})).status, 200);
  assert.equal((await read(one, '/api/auth/status')).status, 401);
  assert.equal((await read(bob, '/api/auth/status')).status, 200);
});

test('a new link resets a password: the old one works until it is used, then the older sessions end', async () => {
  const NEW = 'a much newer password';
  const first = (await read(owner, '/api/users/link', { id: bobId })).json;
  const second = (await read(owner, '/api/users/link', { id: bobId })).json;
  secrets.push(first.link, second.link, tokenOf(first.link), tokenOf(second.link));
  assert.match(second.link, new RegExp(`^${BASE}/auth/set-password\\?token=[A-Za-z0-9_-]{43}$`));
  assert.equal((await fetch(first.link)).status, 410, 'the link before stops working');
  assert.equal((await signIn('bob@example.com', NEW)).status, 303, 'the old password still works');
  assert.equal((await read(bob, '/api/auth/status')).status, 200);
  // Two posts of the same link at the same moment: one person comes in.
  const RESET = 'the password after reset'; secrets.push(RESET, 'the other simultaneous one');
  const posts = await Promise.all([RESET, 'the other simultaneous one'].map((password) => post('/auth/set-password', { token: tokenOf(second.link), password, confirm: password })));
  assert.deepEqual(posts.map((r) => r.status).sort(), [303, 410]);
  const won = posts.find((r) => r.status === 303);
  assert.equal((await read(bob, '/api/auth/status')).status, 401, 'sessions from the old password end');
  assert.equal((await read(won.session, '/api/auth/status')).json.me, 'bob@example.com');
  assert.equal((await signIn('bob@example.com', NEW)).status, 401);
  bob = won.session;
  bobPw = posts[0].status === 303 ? RESET : 'the other simultaneous one';
  assert.equal((await signIn('bob@example.com', bobPw)).status, 303);
  assert.equal((await read(owner, '/api/users/link', { id: 'p-0123456789abcdef01234567' })).status, 400);
});

test('turning someone off ends their sessions at once and kills their link; back on, they sign in again', async () => {
  const link = (await read(owner, '/api/users/link', { id: bobId })).json.link; secrets.push(link, tokenOf(link));
  const off = await read(owner, '/api/users/disable', { id: bobId, disabled: true });
  assert.deepEqual([off.status, off.json.user.status], [200, 'disabled']);
  assert.equal((await read(bob, '/api/auth/status')).status, 401);
  const r = await signIn('bob@example.com', bobPw);
  assert.deepEqual([r.status, r.text.includes('Wrong email or password.')], [401, true], 'and it does not say why');
  assert.equal((await fetch(link)).status, 410);
  assert.equal((await post('/auth/set-password', { token: tokenOf(link), password: PW, confirm: PW })).status, 410);
  assert.equal((await read(owner, '/api/users/link', { id: bobId })).status, 400);
  assert.equal((await read(carol.session, '/api/auth/status')).status, 200, 'nobody else');
  assert.equal((await read(owner, '/api/users/disable', { id: bobId })).status, 400, 'on or off must be said');

  assert.equal((await read(owner, '/api/users/disable', { id: bobId, disabled: false })).json.user.status, 'active');
  assert.equal((await read(bob, '/api/auth/status')).status, 401, 'the old session stays ended');
  assert.equal((await fetch(link)).status, 410, 'and the old link stays dead');
  bob = (await signIn('bob@example.com', bobPw)).session;
  assert.equal((await read(bob, '/api/auth/status')).status, 200);
});

test('removing someone deletes their record, link and saved things, and only theirs', async () => {
  assert.equal((await read(carol.session, '/api/settings/claude', { method: 'apikey', secret: GOOD_KEY })).status, 200);
  const link = (await read(owner, '/api/users/link', { id: bobId })).json.link; secrets.push(link, tokenOf(link));
  const before = readdirSync(data).filter((f) => f !== '.users' && f !== '.sessions.json' && f !== '.password-users.json').sort();
  // Ids that are not a password user's reach nothing.
  for (const id of ['owner', '', '..', `${bobId}/../${carolId}`, `../${carolId}`, 'p-..', 2, 'g-1', null, [bobId], { id: bobId }, `${bobId}\n`]) {
    assert.equal((await read(owner, '/api/users/remove', { id })).status, 400, JSON.stringify(id));
  }
  assert.ok(existsSync(join(data, '.users', bobId)) && existsSync(join(data, '.users', carolId)));

  assert.deepEqual((await read(owner, '/api/users/remove', { id: bobId })).json, { ok: true });
  assert.equal((await read(bob, '/api/auth/status')).status, 401);
  assert.equal((await signIn('bob@example.com', bobPw)).status, 401);
  assert.equal((await fetch(link)).status, 410);
  assert.ok(!existsSync(join(data, '.users', bobId)), 'their folder is gone');
  assert.ok(existsSync(join(data, '.users', carolId, '.claude-auth.json')), 'carol\'s is not');
  assert.deepEqual(readdirSync(data).filter((f) => f !== '.users' && f !== '.sessions.json' && f !== '.password-users.json').sort(), before, 'nor anything of the owner\'s');
  assert.equal((await read(carol.session, '/api/auth/status')).json.claude.tail, '••••abcd');
  assert.ok(!(await read(owner, '/api/users')).json.users.some((u) => u.id === bobId));
  assert.ok(!JSON.stringify(stored()).includes(bobId), 'nothing of theirs in the users file');
  assert.deepEqual((await read(owner, '/api/users/remove', { id: bobId })).json, { ok: true }, 'again: nothing happens');

  // The same address again is a new person, with nothing of the old one.
  const back = await add('bob@example.com', 'bob came back later!');
  assert.notEqual(back.id, bobId);
  assert.equal((await read(back.session, '/api/auth/status')).json.claude.tail, '');
});

test('the owner can make an email login of their own: the whole board, kept apart from the people', async () => {
  const MINE = 'the owner has a password'; secrets.push(MINE);
  assert.equal((await read(owner, '/api/users/me', { email: 'carol@example.com', password: MINE })).status, 400, 'not an address someone has');
  assert.equal((await read(owner, '/api/users/me', { email: 'me@example.com', password: 'short' })).status, 400);
  assert.deepEqual((await read(owner, '/api/users/me', { email: 'Me@Example.com', password: MINE })).json, { me: { email: 'me@example.com' } });
  const view = (await read(owner, '/api/users')).json;
  assert.deepEqual(view.me, { email: 'me@example.com' });
  assert.ok(!view.users.some((u) => u.email === 'me@example.com'), 'never listed among the people');
  const mine = Object.entries(stored().fields).map(([k, v]) => { try { return [k, JSON.parse(v)]; } catch { return [k, {}]; } }).filter(([, v]) => v.t === 'user' && v.owner === true).map(([k]) => k);
  assert.equal(mine.length, 1, 'one owner record');
  for (const path of ['/api/users/link', '/api/users/disable', '/api/users/remove']) assert.equal((await read(owner, path, { id: mine[0], disabled: true })).status, 400, path);

  const me = await signIn('me@example.com', MINE);
  assert.equal(me.status, 303);
  const s = (await read(me.session, '/api/auth/status')).json;
  assert.deepEqual([s.member, s.passwordUser, s.me, s.login], [undefined, true, 'me@example.com', 'alice']);
  assert.equal((await read(me.session, '/api/tunnel')).status, 200);
  assert.equal((await read(me.session, '/api/users')).json.me.email, 'me@example.com');
  // Their own password changes like anyone's; a new email and password from Settings keeps this session and ends the rest.
  const second = (await signIn('me@example.com', MINE)).session;
  const NEXT = 'the owner changed it once'; secrets.push(NEXT);
  assert.deepEqual((await read(me.session, '/api/users/me', { email: 'me2@example.com', password: NEXT })).json, { me: { email: 'me2@example.com' } });
  assert.equal((await read(me.session, '/api/auth/status')).json.me, 'me2@example.com');
  assert.equal((await read(second, '/api/auth/status')).status, 401);
  assert.equal((await signIn('me@example.com', MINE)).status, 401);
  // Set from the access-key session: every session of that login ends.
  assert.equal((await read(owner, '/api/users/me', { email: 'me2@example.com', password: MINE })).status, 200);
  assert.equal((await read(me.session, '/api/auth/status')).status, 401);
  const again = (await signIn('me2@example.com', MINE)).session;
  assert.equal((await read(again, '/api/auth/status')).status, 200);

  // Removed while signed in with it: that session ends, the key still works, and the people are untouched.
  const gone = await api(again, '/api/users/me/remove', {});
  assert.equal(gone.status, 200);
  assert.match(gone.headers.getSetCookie().join(), /ghbs=; .*Max-Age=0/);
  assert.equal((await read(again, '/api/auth/status')).status, 401);
  assert.equal((await signIn('me2@example.com', MINE)).status, 401);
  assert.deepEqual((await read(owner, '/api/users')).json.me, null);
  assert.equal((await read(carol.session, '/api/auth/status')).status, 200);
  assert.equal((await read(carol.session, '/api/users/me', { email: 'carol@example.com', password: 'carol has a password' })).status, 403);
});

test('a session whose record is gone or altered is refused, and never becomes the owner', async () => {
  const dave = await add('dave@example.com', 'dave has a password!');
  const file = join(data, '.password-users.json');
  const kept = readFileSync(file, 'utf8');
  const d = JSON.parse(kept);
  // The file cannot be read: nobody with a password gets in, the owner's key still does.
  writeFileSync(file, '{ not json');
  const broken = await read(dave.session, '/api/auth/status');
  assert.ok(broken.status >= 500, 'refused, not let through');
  assert.equal((await read(dave.session, '/api/users')).status >= 500, true);
  assert.equal((await signIn('dave@example.com', 'dave has a password!')).status, 503);
  assert.equal((await read(owner, '/api/auth/status')).status, 200);
  assert.equal((await read(owner, '/api/users')).status, 500);
  // The record is missing.
  const { [dave.id]: _, ...rest } = d.fields;
  writeFileSync(file, JSON.stringify({ ...d, fields: rest }));
  assert.equal((await read(dave.session, '/api/auth/status')).status, 401);
  writeFileSync(file, kept);
  assert.equal((await read(dave.session, '/api/auth/status')).status, 401, 'that session was ended');
});

test('"sign out everywhere" by the owner ends password sessions too, and nothing secret was logged or stored', async () => {
  const eve = await add('eve@example.com', 'eve has a password!!');
  assert.equal((await read(eve.session, '/api/auth/status')).status, 200);
  assert.equal((await read(owner, '/api/session/logout-all', {})).status, 200);
  assert.equal((await read(eve.session, '/api/auth/status')).status, 401);
  assert.equal((await read(owner, '/api/auth/status')).status, 401);
  const disk = readFileSync(join(data, '.password-users.json'), 'utf8') + readFileSync(join(data, '.sessions.json'), 'utf8');
  assert.ok(secrets.length > 15);
  for (const s of secrets) { assert.ok(!output.includes(s), 'in the log'); assert.ok(!disk.includes(s), 'on disk'); }
  assert.ok(!output.includes('@example.com'));
});

test('a link cannot be made for an address that is not this board\'s', async () => {
  // The handler refuses the request before any link is built.
  const res = await new Promise((resolve, reject) => {
    const body = JSON.stringify({ email: 'x@example.com' });
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/users/invite', method: 'POST', headers: { host: 'evil.example', 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (r) => { r.resume(); r.on('end', () => resolve(r.statusCode)); });
    req.on('error', reject); req.end(body);
  });
  assert.equal(res, 403);
});
