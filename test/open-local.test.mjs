// Open sign-up on a board on your own computer: the list and the door are files, the limits are counted in the one
// process, and a member's things are a folder. Then a second server with GITHUB_SIGNUP=open and no OWNER_GITHUB_ID,
// which must stay closed and say why.
import { freePort } from './free-port.mjs';
import './browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, TOK } from './mock.mjs';
import { FULL } from '../github-users.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = 'access-key-for-the-owner-0123456789';
const PER_MINUTE = 30;
const mock = await startMock();
const github = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const send = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/login/oauth/access_token') { const t = TOK[new URLSearchParams(body).get('code')]; return send(t ? { access_token: t } : { error: 'bad_verification_code' }); }
  const r = await fetch(mock.base + req.url, { method: req.method, headers: { authorization: req.headers.authorization || '', 'content-type': 'application/json' }, ...(body && { body }) });
  const text = await r.text();
  res.writeHead(r.status, { 'Content-Type': 'application/json' }); res.end(r.status === 204 ? undefined : text);
});
await new Promise((r) => github.listen(0, '127.0.0.1', r));
const gh = `http://127.0.0.1:${github.address().port}`;

let child = null; let data = ''; let log = '';
async function start(env) {
  data = mkdtempSync(join(tmpdir(), 'ghb-open-local-'));
  writeFileSync(join(data, '.gh-token'), TOK.alice);
  log = '';
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ACCESS_KEY: KEY, ALLOWED_HOSTS: '', READ_ONLY: '', CHAT_MODE: '', HOSTED: '', VERCEL: '', GH_BOARD_DATA_DIR: data,
      GITHUB_API_URL: gh, GITHUB_OAUTH_URL: gh, GITHUB_CLIENT_ID: 'client-id', GITHUB_CLIENT_SECRET: 'oauth-secret', OWNER_GITHUB_LOGIN: 'alice', BLOCKED_GITHUB_LOGINS: '', LOGIN_METHODS: '',
      ANTHROPIC_BASE_URL: mock.base, GITHUB_TOKEN: '', GH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '', GOOGLE_API_KEY: '', CLAUDE_MODEL: '', PROVIDERS_FILE: join(data, 'providers.json'),
      MAX_MEMBERS: '', MEMBER_REQUESTS_PER_MINUTE: '', GITHUB_SIGNINS_PER_ADDRESS: '1000', PRIVACY_CONTACT: '', OWNER_GITHUB_ID: '', GITHUB_SIGNUP: '', ...env },
  });
  child.stdout.on('data', (c) => (log += c)); child.stderr.on('data', (c) => (log += c));
  for (let i = 0; i < 150; i++) { try { await fetch(BASE); return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  throw new Error(`the server did not start: ${log}`);
}
async function stop() {
  if (!child) return;
  const gone = new Promise((r) => child.once('exit', r));
  child.kill(); await gone; child = null;
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
test.after(async () => { await stop(); github.closeAllConnections(); github.close(); await mock.close(); });

const cookie = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0] || '';
const read = async (session, path, body) => {
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { cookie: session, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
  const text = await r.text();
  return { status: r.status, text, headers: r.headers, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};
async function signIn(login) {
  const begin = await fetch(`${BASE}/auth/github`, { redirect: 'manual' });
  const to = new URL(begin.headers.get('location'));
  const res = await fetch(`${BASE}/auth/github/callback?code=${login}&state=${to.searchParams.get('state')}`, { headers: { cookie: cookie(begin, 'ghbo') } });
  return { status: res.status, text: await res.text(), session: cookie(res, 'ghbs') };
}
const keyIn = async () => cookie(await fetch(`${BASE}/signin`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ key: KEY }) }), 'ghbs');
const folders = () => { try { return readdirSync(join(data, '.users')).sort(); } catch { return []; } };
const file = (name) => { try { return readFileSync(join(data, name), 'utf8'); } catch { return ''; } };
/** Every file under a folder with its bytes, to see that nothing changed. */
const bytes = (dir) => { const out = {}; const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else out[p.slice(dir.length)] = readFileSync(p).toString('base64'); } }; if (existsSync(dir)) walk(dir); return JSON.stringify(out); };

test('local, open: people join by themselves up to the cap, the list and the door are private files, and the pages say so', async () => {
  await start({ GITHUB_SIGNUP: 'open', OWNER_GITHUB_ID: '1', MAX_MEMBERS: '2', MEMBER_REQUESTS_PER_MINUTE: String(PER_MINUTE) });
  const owner = await keyIn();
  const page = await (await fetch(BASE)).text();
  assert.match(page, /Anyone with a GitHub account can join\./);
  assert.match(page, /kept on the computer that runs this board, apart from everyone else's/);
  const privacy = await fetch(`${BASE}/privacy`);
  const text = await privacy.text();
  assert.equal(privacy.status, 200);
  assert.ok(text.includes('On the computer that runs this board') && text.includes('not encrypted') && !/Redis|<script/i.test(text));
  assert.ok(text.includes('your newest 500 chats'));

  const bob = (await signIn('bob')).session; const dave = (await signIn('dave')).session;
  assert.ok(bob && dave);
  assert.deepEqual(folders(), ['2', '4']);
  const list = JSON.parse(file('.github-users.json'));
  assert.ok(JSON.stringify(list).includes('"by":"self"') || JSON.stringify(list).includes('by'), 'marked as having joined by themselves');
  const full = await signIn('erin');
  assert.deepEqual([full.status, full.session], [403, '']);
  assert.ok(full.text.includes(FULL));
  assert.deepEqual(folders(), ['2', '4']);
  const view = (await read(owner, '/api/users')).json.github;
  assert.deepEqual([view.signup.mode, view.signup.source, view.signup.cap, view.signup.pinned], ['open', 'default', 2, true]);
  assert.deepEqual(view.people.map((p) => [p.login, p.self]), [['bob', true], ['dave', true]]);

  // Requests a minute, counted in this process; never the owner.
  let served = 0, refused = null;
  for (let i = 0; i < PER_MINUTE + 5 && !refused; i++) { const r = await read(dave, '/api/auth/status'); if (r.status === 200) served += 1; else refused = r; }
  assert.equal(refused?.status, 429);
  assert.match(refused.json.error, /^Too many requests: this board takes 30 a minute from one person\. Try again in \d+ seconds?\.$/);
  assert.ok(Number(refused.headers.get('retry-after')) >= 1);
  assert.ok(served <= PER_MINUTE);
  for (let i = 0; i < PER_MINUTE + 5; i++) assert.equal((await read(owner, '/api/auth/status')).status, 200);
  assert.equal((await read(bob, '/api/auth/status')).status, 200, 'another member');

  // Block: the note is a file of its own, the person and their folder go, and they cannot come back.
  assert.equal((await read(owner, '/api/users/github/block', { id: 4 })).status, 200);
  assert.ok([401, 429].includes((await read(dave, '/api/auth/status')).status));
  assert.deepEqual(folders(), ['2']);
  assert.ok(file('.github-door.json').includes('"4"') && !file('.github-users.json').includes('dave'));
  assert.ok(mock.grants.includes(TOK.dave));
  assert.equal((await signIn('dave')).status, 403);
  if (process.platform !== 'win32') assert.equal(statSync(join(data, '.github-door.json')).mode & 0o777, 0o600);

  // Erin has room now. Then the owner closes sign-up: she stays, nobody new comes.
  const erin = (await signIn('erin')).session;
  assert.ok(erin);
  assert.equal((await read(erin, '/api/providers/save', { id: 'openai', apiKey: 'sk-ERIN-OPENAI-KEY-00000000000erin' })).status, 200);
  assert.equal((await read(owner, '/api/users/github/signup', { mode: 'invited' })).json.signup.mode, 'invited');
  assert.equal((await read(erin, '/api/auth/status')).status, 200);
  assert.equal((await read(owner, '/api/users/github/unblock', { id: 4 })).status, 200);
  assert.match((await signIn('dave')).text, /dave has not been added to this board/);
  assert.equal((await read(owner, '/api/users/github/signup', { mode: 'open' })).status, 200);

  // Delete my account: bob's folder and place go; erin's folder and the owner's files are the same bytes as before.
  const mine = await signIn('bob'); // signed in on a second browser
  const acct = await read(mine.session, '/api/account');
  assert.deepEqual(acct.json, { member: true, name: 'bob', kind: 'github', rejoin: true, hosted: false });
  const before = [bytes(join(data, '.users', '5')), file('.gh-token'), file('.github-door.json'), file('providers.json')];
  assert.equal((await read(mine.session, '/api/account/delete', { confirm: 'nope' })).status, 400);
  assert.equal((await read(owner, '/api/account/delete', { confirm: 'alice' })).status, 400);
  const gone = await read(mine.session, '/api/account/delete', { confirm: 'bob' });
  assert.equal(gone.status, 200, gone.text);
  assert.equal((await read(mine.session, '/api/auth/status')).status, 401);
  assert.equal((await read(bob, '/api/auth/status')).status, 401, 'his other browser too');
  assert.deepEqual(folders(), ['5']);
  assert.ok(!file('.github-users.json').includes('bob'));
  assert.ok(mock.grants.includes(TOK.bob));
  assert.deepEqual([bytes(join(data, '.users', '5')), file('.gh-token'), file('.github-door.json'), file('providers.json')], before);
  assert.equal((await read(erin, '/api/auth/status')).status, 200);
  await stop();
});

test('local: GITHUB_SIGNUP=open without OWNER_GITHUB_ID stays closed, in the log, on the page, at sign-in and in Settings', async () => {
  await start({ GITHUB_SIGNUP: 'open' });
  assert.match(log, /GITHUB_SIGNUP=open is ignored: set OWNER_GITHUB_ID/);
  const owner = await keyIn();
  assert.ok(!/Anyone with a GitHub account/.test(await (await fetch(BASE)).text()));
  const tried = await signIn('bob');
  assert.deepEqual([tried.status, tried.session], [403, '']);
  assert.match(tried.text, /This board is not taking new people yet/);
  assert.deepEqual(folders(), []);
  assert.ok(!file('.github-users.json').includes('bob'));
  const set = await read(owner, '/api/users/github/signup', { mode: 'open' });
  assert.equal(set.status, 400);
  assert.match(set.json.error, /^Set OWNER_GITHUB_ID first\./);
  assert.equal((await read(owner, '/api/users')).json.github.signup.pinned, false);
  // People the owner adds still come in, as before.
  assert.equal((await read(owner, '/api/users/github/add', { login: 'bob' })).status, 200);
  assert.ok((await signIn('bob')).session);
  await stop();
});
