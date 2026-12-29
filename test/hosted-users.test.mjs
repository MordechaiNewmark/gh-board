// Multi-user on the hosted board: GitHub sign-in is closed until the owner adds someone, the list lives sealed in the
// database and is asked on every request, a member's accounts and keys live in their own encrypted entry, and the
// owner signing in repairs a lost GitHub connection without overwriting newer stored state.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock, TOK, GOOD_KEY } from './mock.mjs';
import { startRedis } from './mock-redis.mjs';
import { createVault } from '../vault.mjs';

const [mock, db] = [await startMock(), await startRedis()];
// github.com and api.github.com in one: the "code" names which mock account signed in.
let onUser = null; // runs while GitHub is asked whose the owner's new token is
const github = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  if (req.url === '/user' && req.headers.authorization === `Bearer ${TOK.alice2}`) await onUser?.();
  if (req.url === '/login/oauth/access_token') {
    const token = TOK[new URLSearchParams(body).get('code')];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(token ? { access_token: token } : { error: 'bad_verification_code' }));
  }
  const r = await fetch(mock.base + req.url, { method: req.method, headers: { authorization: req.headers.authorization || '', 'content-type': 'application/json' }, ...(body && { body }) });
  res.writeHead(r.status, { 'Content-Type': 'application/json' }); res.end(await r.text());
});
await new Promise((r) => github.listen(0, '127.0.0.1', r));
const gh = `http://127.0.0.1:${github.address().port}`;
const data = mkdtempSync(join(tmpdir(), 'ghb-hu-'));
const KEY = 'hosted-test-access-key-0123456789';
for (const k of Object.keys(process.env)) if (/_API_KEY$/.test(k)) delete process.env[k];
Object.assign(process.env, { HOSTED: '1', ACCESS_KEY: KEY, GH_BOARD_DATA_DIR: data, GITHUB_TOKEN: TOK.alice, GH_TOKEN: '', GITHUB_API_URL: gh, GITHUB_OAUTH_URL: gh, ANTHROPIC_BASE_URL: mock.base, CLAUDE_CODE_OAUTH_TOKEN: '', READ_ONLY: '', CHAT_MODE: '',
  LOGIN_METHODS: '', GITHUB_CLIENT_ID: 'client-id', GITHUB_CLIENT_SECRET: 'oauth-secret', GITHUB_SIGNINS_PER_ADDRESS: '1000', OWNER_GITHUB_LOGIN: 'alice', BLOCKED_GITHUB_LOGINS: '', GOOGLE_CLIENT_ID: 'google-client-id', GOOGLE_CLIENT_SECRET: 'google-secret', OWNER_GOOGLE_SUB: '',
  KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
// The same key and database as the board, to read what it sealed and to write as another server instance would.
const vault = createVault(KEY, { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
const { handler } = await import('../server.mjs');
const server = http.createServer(handler);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
test.after(async () => { server.closeAllConnections(); server.close(); github.closeAllConnections(); github.close(); await db.close(); await mock.close(); rmSync(data, { recursive: true, force: true }); });

const HOST = 'gh-board.example.vercel.app';
const send = (path, { cookie = '', body, form } = {}) => new Promise((resolve, reject) => {
  const text = form ? new URLSearchParams(form).toString() : body ? JSON.stringify(body) : undefined;
  const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method: text ? 'POST' : 'GET', headers: { host: HOST, 'x-forwarded-proto': 'https', cookie, ...(text && { origin: `https://${HOST}`, 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' }) } }, (res) => {
    let out = ''; res.on('data', (c) => (out += c));
    res.on('end', () => { let json = null; try { json = JSON.parse(out); } catch {} resolve({ status: res.statusCode, headers: res.headers, json, text: out }); });
  });
  req.on('error', reject); req.end(text);
});
const cookieOf = (res, name) => res.headers['set-cookie']?.find((c) => c.startsWith(`${name}=`))?.split(';')[0] || '';
async function signIn(code) {
  const start = await send('/auth/github');
  const to = new URL(start.headers.location);
  assert.equal(to.searchParams.get('redirect_uri'), `https://${HOST}/auth/github/callback`);
  const back = await send(`/auth/github/callback?code=${code}&state=${to.searchParams.get('state')}`, { cookie: cookieOf(start, 'ghbo') });
  return { ...back, session: cookieOf(back, 'ghbs') };
}
const keys = (text) => [...db.raw().keys()].filter((k) => k.includes(text)).sort();
const list = () => db.raw().get('gh-board:gh:users')?.v || new Map();
const stored = (user) => { const row = db.raw().get(user ? `gh-board:state:u:${user}` : 'gh-board:state'); return row ? vault.openState(row.v, user) : null; };

const owner = cookieOf(await send('/signin', { form: { key: KEY } }), 'ghbs');
assert.ok(owner);
let bob;

test('closed until the owner adds someone: a stranger gets no session, no entry and no folder', async () => {
  const page = await send('/');
  assert.equal(page.status, 401);
  assert.match(page.text, /class="btn primary gh" href="\/auth\/github"/);
  assert.ok(!/Google|type="email"/.test(page.text), 'Google is configured but not listed in LOGIN_METHODS');
  const sessions = keys('gh-board:session:').length;
  const refused = await signIn('bob');
  assert.deepEqual([refused.status, refused.session], [403, '']);
  assert.match(refused.text, /bob has not been added to this board\. Ask the owner of this board to add the GitHub username bob\./);
  assert.deepEqual([keys('gh-board:state'), keys('gh-board:gh:'), keys('gh-board:session:').length], [[], [], sessions]);
  assert.ok(mock.revocations.includes(TOK.bob));
  assert.ok(!db.dump().includes(TOK.bob));
});

test('the owner adds a person: one sealed entry by id, and nothing else in the database changes', async () => {
  const before = keys('gh-board:').filter((k) => !k.startsWith('gh-board:gh:'));
  const added = await send('/api/users/github/add', { cookie: owner, body: { login: 'Bob' } });
  assert.equal(added.status, 200, added.text);
  assert.deepEqual([added.json.person.id, added.json.person.login, added.json.already], [2, 'bob', false]);
  assert.deepEqual([...list().keys()], ['2']);
  assert.ok(!db.dump().includes('"login"') && !/"bob"/i.test(db.dump()), 'ciphertext only');
  assert.deepEqual(vault.open(list().get('2')), { t: 'github', id: 2, login: 'bob', avatar: 'https://avatars.githubusercontent.com/u/2?v=4', addedAt: vault.open(list().get('2')).addedAt });
  assert.deepEqual(keys('gh-board:').filter((k) => !k.startsWith('gh-board:gh:')), before);
  assert.equal(db.raw().has('gh-board:gh:lock'), false);
  const view = (await send('/api/users', { cookie: owner })).json;
  assert.deepEqual([view.password, view.github.ready, view.github.available, view.github.people.map((p) => p.login)], [false, true, true, ['bob']]);
  assert.equal((await send('/api/users/github/add', { cookie: owner, body: { login: 'acme' } })).status, 400);
});

test('a member signs in, saves their own Claude key, and it is kept encrypted in their own entry', async () => {
  const back = await signIn('bob');
  assert.match(back.headers['set-cookie'].find((c) => c.startsWith('ghbs=')), /HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+; Secure$/);
  bob = back.session;
  assert.deepEqual(keys('gh-board:state'), ['gh-board:state:u:2']);

  const before = (await send('/api/auth/status', { cookie: bob })).json;
  assert.deepEqual([before.member, before.login, before.claude.tail], [true, 'bob', '']);
  const saved = await send('/api/settings/claude', { cookie: bob, body: { method: 'apikey', secret: GOOD_KEY } });
  assert.equal(saved.status, 200, saved.text);
  assert.equal((await send('/api/settings/claude/test', { cookie: bob, body: {} })).json.ok, true);
  const sealed = db.raw().get('gh-board:state:u:2').v;
  assert.ok(sealed && !sealed.includes(GOOD_KEY) && !sealed.includes(TOK.bob), 'ciphertext only');
  assert.equal(db.raw().has('gh-board:state'), false, 'the owner\'s entry was not touched');
  assert.equal((await send('/api/auth/status', { cookie: bob })).json.claude.tail, '••••abcd');
  assert.equal((await send('/api/runner/start', { cookie: bob, body: { repo: 'bob/tool' } })).status, 403);
  for (const [path, body] of [['/api/users'], ['/api/users/github/add', { login: 'dave' }], ['/api/users/github/remove', { id: 2 }]]) assert.equal((await send(path, { cookie: bob, body })).status, 403, path);
});

test('while the database is down nobody is let in, and a member does not turn into the owner', async () => {
  db.fail(true);
  try {
    for (const path of ['/api/auth/status', '/api/users', '/api/tunnel', '/']) {
      const r = await send(path, { cookie: bob });
      assert.ok(r.status >= 500, `${path} ${r.status}`);
    }
    const tried = await signIn('bob');
    assert.deepEqual([tried.session, tried.status], ['', 503]);
    assert.ok(!/has not been added/.test(tried.text), 'not knowing is not the same as not being on the list');
    const add = await send('/api/users/github/add', { cookie: owner, body: { login: 'dave' } });
    assert.ok(add.status >= 500);
  } finally { db.fail(false); }
  assert.equal((await send('/api/auth/status', { cookie: bob })).json.member, true);
  assert.deepEqual([...list().keys()], ['2']);
});

test('each request reads the stored list: gone or altered in the database, the session is refused and no entry opens for another id', async () => {
  const second = (await signIn('bob')).session;
  const entry = list().get('2');
  // Someone who can write to the database copies bob's entry to dave's id: dave is still nobody.
  list().set('4', entry);
  const dave = await signIn('dave');
  assert.deepEqual([dave.status, dave.session], [403, '']);
  assert.deepEqual(keys('gh-board:state:u:'), ['gh-board:state:u:2']);
  list().delete('4');
  // Altered: nobody.
  list().set('2', `${entry.slice(0, -6)}AAAAAA`);
  assert.equal((await send('/api/auth/status', { cookie: second })).status, 401);
  list().set('2', entry);
  assert.equal((await send('/api/auth/status', { cookie: second })).status, 401, 'and that session was ended');
  // Another instance removed bob: this one does not go on serving him.
  list().delete('2');
  const gone = await send('/', { cookie: bob });
  assert.equal(gone.status, 401);
  assert.match(gone.text, /bob is no longer on this board/);
  list().set('2', entry);
  bob = (await signIn('bob')).session;
  assert.equal((await send('/api/auth/status', { cookie: bob })).json.member, true);
  assert.equal((await send('/api/auth/status', { cookie: owner })).status, 200, 'the access key session is its own thing');
});

test('removing someone deletes their entries and nobody else\'s', async () => {
  assert.equal((await send('/api/users/github/add', { cookie: owner, body: { login: 'erin' } })).status, 200);
  const erin = (await signIn('erin')).session;
  for (const who of [bob, erin]) {
    assert.equal((await send('/api/settings/claude', { cookie: who, body: { method: 'apikey', secret: GOOD_KEY } })).status, 200);
    assert.equal((await send('/api/computer/code', { cookie: who, body: {} })).status, 200);
  }
  // Chats, as the board stores them.
  const row = (k, v) => db.raw().set(k, { v, x: 0 });
  for (const id of [2, 5]) {
    row(`gh-board:chat:u:${id}:chat-0001`, 'sealed'); row(`gh-board:chat:u:${id}:chat-0002`, 'sealed');
    row(`gh-board:chats:u:${id}`, new Map([['chat-0001', 'sealed'], ['chat-0002', 'sealed']]));
  }
  row('gh-board:chat:owner:chat-0001', 'sealed'); row('gh-board:chats:owner', new Map([['chat-0001', 'sealed']]));
  const hers = (k) => /:u:5(:|$)/.test(k);
  const others = () => [...db.raw().keys()].filter((k) => !hers(k) && !/^gh-board:(session|tries|pair|epoch):/.test(k)).sort();
  const before = others();
  assert.ok([...db.raw().keys()].filter(hers).length >= 4);

  for (const id of [undefined, '', 0, -5, 'erin', '5/..', 'u:5', [5], '05']) assert.equal((await send('/api/users/github/remove', { cookie: owner, body: { id } })).status, 400, JSON.stringify(id));
  assert.deepEqual([...list().keys()].sort(), ['2', '5']);
  assert.deepEqual((await send('/api/users/github/remove', { cookie: owner, body: { id: 5 } })).json, { ok: true });
  assert.deepEqual([...db.raw().keys()].filter(hers), [], 'state, chats and pairing of the removed person');
  assert.deepEqual([...list().keys()], ['2']);
  assert.deepEqual(others(), before, 'everything of bob and of the owner is where it was');
  assert.equal((await send('/api/auth/status', { cookie: erin })).status, 401);
  assert.equal((await send('/api/auth/status', { cookie: bob })).json.claude.tail, '••••abcd');
  assert.equal((await send('/api/auth/status', { cookie: owner })).status, 200);
  const back = await signIn('erin');
  assert.deepEqual([back.status, back.session], [403, '']);
  assert.deepEqual([...db.raw().keys()].filter(hers), []);
});

test('the owner signing in repairs a lost GitHub connection, saved over the newest stored state', async () => {
  // The board runs on GITHUB_TOKEN from the environment, and the owner has added a second account in the UI.
  assert.equal((await send('/api/auth/token', { cookie: owner, body: { token: TOK.bob } })).status, 200);
  assert.deepEqual(stored().accounts.accounts.map((a) => a.login), ['bob']);
  // A healthy connection: signing in changes nothing in the database.
  const sealed = db.raw().get('gh-board:state').v;
  assert.ok((await signIn('alice2')).session);
  assert.equal(db.raw().get('gh-board:state').v, sealed);
  // Meanwhile another server instance saved something this one has not seen.
  const newer = stored();
  newer.accounts.overrides = { 'acme/api': 'bob' };
  await vault.write(vault.seal(newer));
  // GitHub now refuses the owner's token. Signing in with GitHub gives the board a working one.
  mock.revoke(TOK.alice);
  try {
    const mine = await signIn('alice2');
    assert.ok(mine.session);
    const s = stored();
    assert.deepEqual(s.accounts.accounts.map((a) => [a.login, a.token, a.source]), [['bob', TOK.bob, 'token'], ['alice', TOK.alice2, 'device']]);
    assert.deepEqual(s.accounts.overrides, { 'acme/api': 'bob' }, 'what the other instance saved is still there');
    assert.ok(!db.raw().get('gh-board:state').v.includes(TOK.alice2), 'sealed');
    const accounts = (await send('/api/auth/accounts?check=1', { cookie: mine.session })).json.accounts;
    assert.deepEqual(accounts.map((a) => [a.login, a.status]).sort(), [['alice', 'ok'], ['bob', 'ok']]);
    assert.ok((await send('/api/repos', { cookie: owner })).text.includes('alice/app'));
    assert.equal(db.raw().has('gh-board:state:u:1'), false, 'the owner has no member entry');
  } finally { mock.restore(TOK.alice); }
  // A member signing in changes only their own entry.
  const after = db.raw().get('gh-board:state').v;
  assert.ok((await signIn('bob')).session);
  assert.equal(db.raw().get('gh-board:state').v, after);
});

test('a save by another server while the owner signs in is not lost', async () => {
  await vault.write(vault.seal({ accounts: { version: 1, accounts: [], overrides: {}, defaultLogin: '' } }));
  mock.revoke(TOK.alice);
  let calls = 0;
  onUser = async () => {
    calls += 1;
    if (calls !== 2) return; // the first is the sign-in itself, the second is asked between reading the entry and writing it
    const other = stored(); other.accounts.accounts = [{ login: 'bob', avatar: '', token: TOK.bob, source: 'token', addedAt: new Date().toISOString() }]; other.accounts.overrides = { 'acme/api': 'bob' };
    await vault.write(vault.seal(other));
  };
  try {
    assert.ok((await signIn('alice2')).session);
    assert.ok(calls > 2, 'it started again from the newer state');
    assert.deepEqual(stored().accounts.accounts.map((a) => a.login), ['bob', 'alice']);
    assert.deepEqual(stored().accounts.overrides, { 'acme/api': 'bob' });
  } finally { onUser = null; mock.restore(TOK.alice); }
});

test('an entry sealed with another ACCESS_KEY survives the owner signing in, and the unused token is taken back', async () => {
  const foreign = createVault('some-other-access-key-0123456789', { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
  const sealed = foreign.seal({ accounts: { accounts: [{ login: 'bob', token: TOK.bob, source: 'token' }] } });
  const was = db.raw().get('gh-board:state').v;
  await vault.write(sealed);
  mock.revoke(TOK.alice);
  const taken = mock.revocations.filter((t) => t === TOK.alice2).length;
  try {
    assert.ok((await signIn('alice2')).session);
    assert.equal(db.raw().get('gh-board:state').v, sealed);
    assert.equal(mock.revocations.filter((t) => t === TOK.alice2).length, taken + 1);
  } finally { mock.restore(TOK.alice); await vault.write(was); }
});

test('removing someone takes back the token their sign-in gave the board', async () => {
  assert.equal((await send('/api/users/github/add', { cookie: owner, body: { login: 'erin' } })).status, 200);
  assert.ok((await signIn('erin')).session);
  const taken = mock.revocations.filter((t) => t === TOK.erin).length;
  assert.equal((await send('/api/users/github/remove', { cookie: owner, body: { id: 5 } })).status, 200);
  assert.equal(mock.revocations.filter((t) => t === TOK.erin).length, taken + 1);
  assert.equal(stored(5), null);
});
