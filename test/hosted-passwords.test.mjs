// Email and password users on the hosted board: everything sealed in the database, no stale copy served, nobody let
// in while the database is down, and a removal that deletes that person's entries and nobody else's.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock, TOK, GOOD_KEY } from './mock.mjs';
import { startRedis } from './mock-redis.mjs';

const [mock, db] = [await startMock(), await startRedis()];
const data = mkdtempSync(join(tmpdir(), 'ghb-hp-'));
const KEY = 'hosted-test-access-key-0123456789';
for (const k of Object.keys(process.env)) if (/_API_KEY$/.test(k)) delete process.env[k];
Object.assign(process.env, { HOSTED: '1', ACCESS_KEY: KEY, GH_BOARD_DATA_DIR: data, GITHUB_TOKEN: TOK.alice, GH_TOKEN: '', GITHUB_API_URL: mock.base, ANTHROPIC_BASE_URL: mock.base, CLAUDE_CODE_OAUTH_TOKEN: '', READ_ONLY: '', CHAT_MODE: '',
  LOGIN_METHODS: 'password', GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '', OWNER_GITHUB_LOGIN: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', OWNER_GOOGLE_SUB: '', KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
const { handler } = await import('../server.mjs');
const server = http.createServer(handler);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
test.after(async () => { server.closeAllConnections(); server.close(); await db.close(); await mock.close(); rmSync(data, { recursive: true, force: true }); });

const HOST = 'gh-board.example.vercel.app';
const ORIGIN = `https://${HOST}`;
let from = 0;
/** `body`: JSON from the app. `form`: a form posted by the board's own page. */
const send = (path, { cookie = '', body, form, host = HOST, origin = ORIGIN } = {}) => new Promise((resolve, reject) => {
  const text = form ? new URLSearchParams(form).toString() : body ? JSON.stringify(body) : undefined;
  const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method: text ? 'POST' : 'GET', headers: { host, 'x-forwarded-proto': 'https', 'x-real-ip': `10.2.0.${++from}`, cookie, ...(text && { ...(origin && { origin }), 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' }) } }, (res) => {
    let out = ''; res.on('data', (c) => (out += c));
    res.on('end', () => { let json = null; try { json = JSON.parse(out); } catch {} resolve({ status: res.statusCode, headers: res.headers, json, text: out, session: res.headers['set-cookie']?.find((c) => c.startsWith('ghbs='))?.split(';')[0] || '' }); });
  });
  req.on('error', reject); req.end(text);
});
const tokenOf = (link) => new URL(link).searchParams.get('token');
const keysWith = (text) => [...db.raw().keys()].filter((k) => k.includes(text)).sort();
const fields = () => db.raw().get('gh-board:pw:users').v;

const owner = (await send('/signin', { form: { key: KEY } })).session;
assert.ok(owner);
async function add(email, password) {
  const invited = await send('/api/users/invite', { cookie: owner, body: { email } });
  assert.equal(invited.status, 200, invited.text);
  const done = await send('/auth/set-password', { form: { token: tokenOf(invited.json.link), password, confirm: password } });
  assert.equal(done.status, 303, done.text);
  return { id: invited.json.user.id, session: done.session, link: invited.json.link };
}
let bob; let carol;

test('the link is an https address of this deployment, the cookie is Secure, and the database holds ciphertext only', async () => {
  assert.deepEqual((await send('/api/users', { cookie: owner })).json, { available: true, reason: '', me: null, users: [], password: true, github: null });
  // A Host that is not a plain name never ends up in a link, whatever the platform let through.
  for (const host of ['gh-board.example.vercel.app/@evil.example', 'evil.example#', 'a b', 'user@evil.example']) {
    const bad = await send('/api/users/invite', { cookie: (await send('/signin', { form: { key: KEY }, host, origin: `https://${host}` })).session || owner, body: { email: 'x@example.com' }, host, origin: `https://${host}` }).catch(() => ({ status: 400 }));
    assert.ok(bad.status >= 400 && !bad.json?.link, host);
    if (host === 'user@evil.example') assert.match(bad.json.error, /link cannot be made/);
  }
  assert.deepEqual((await send('/api/users', { cookie: owner })).json.users, [], 'and nobody was added on the way');
  bob = await add('bob@example.com', 'correct horse battery');
  assert.match(bob.link, new RegExp(`^https://${HOST.replaceAll('.', '\\.')}/auth/set-password\\?token=[A-Za-z0-9_-]{43}$`));
  const again = await send('/auth/password', { form: { email: 'bob@example.com', password: 'correct horse battery' } });
  assert.equal(again.status, 303);
  assert.match(again.headers['set-cookie'].find((c) => c.startsWith('ghbs=')), /HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+; Secure$/);
  const s = (await send('/api/auth/status', { cookie: bob.session })).json;
  assert.deepEqual([s.member, s.passwordUser, s.me, s.connected], [true, true, 'bob@example.com', false]);
  const dump = db.dump();
  for (const secret of ['bob@example.com', 'correct horse battery', tokenOf(bob.link), '"owner"', '"email"']) assert.ok(!dump.includes(secret), secret);
  assert.equal((await send('/api/users', { cookie: bob.session })).status, 403);
  assert.equal((await send('/api/users/me', { cookie: bob.session, body: { email: 'bob@example.com', password: 'correct horse battery' } })).status, 403);
});

test('login CSRF: a form from another site, or from nowhere, signs nobody in', async () => {
  for (const origin of ['https://evil.example', `http://${HOST}.evil.example`, 'null', '']) {
    const r = await send('/auth/password', { form: { email: 'bob@example.com', password: 'correct horse battery' }, origin });
    assert.deepEqual([r.status, r.session], [403, ''], String(origin));
  }
});

test('while the database is down nobody is let in, and a member does not turn into the owner', async () => {
  db.fail(true);
  try {
    for (const path of ['/api/auth/status', '/api/users', '/api/tunnel', '/']) {
      const r = await send(path, { cookie: bob.session });
      assert.ok(r.status >= 500, `${path} ${r.status}`);
    }
    const invite = await send('/api/users/invite', { cookie: bob.session, body: { email: 'x@example.com' } });
    assert.ok(invite.status >= 500 && !invite.json?.link);
    const tried = await send('/auth/password', { form: { email: 'bob@example.com', password: 'correct horse battery' } });
    assert.deepEqual([tried.status, tried.session], [503, '']);
    const link = await send(`/auth/set-password?token=${tokenOf(bob.link)}`);
    assert.equal(link.status, 503);
    const set = await send('/auth/set-password', { form: { token: tokenOf(bob.link), password: 'correct horse battery', confirm: 'correct horse battery' } });
    assert.deepEqual([set.status, set.session], [503, '']);
  } finally { db.fail(false); }
  assert.equal((await send('/api/auth/status', { cookie: bob.session })).json.member, true);
});

test('each request reads the stored record: gone, altered or turned off in the database, the session is refused', async () => {
  const dave = await add('dave@example.com', 'dave has a password!');
  const me = (await send('/api/users/me', { cookie: owner, body: { email: 'me@example.com', password: 'the owner has a password' } })).json;
  assert.deepEqual(me, { me: { email: 'me@example.com' } });
  const mine = await send('/auth/password', { form: { email: 'me@example.com', password: 'the owner has a password' } });
  assert.deepEqual([(await send('/api/auth/status', { cookie: mine.session })).json.member, (await send('/api/users', { cookie: mine.session })).status], [undefined, 200]);
  const ownerId = [...fields().keys()].find((k) => /^p-/.test(k) && k !== bob.id && k !== dave.id);
  assert.equal((await send('/api/auth/status', { cookie: dave.session })).status, 200);
  // Someone who can write to the database puts the owner's record under dave's id: dave is nobody, not the owner.
  const kept = fields().get(dave.id);
  fields().set(dave.id, fields().get(ownerId));
  const swapped = await send('/api/users', { cookie: dave.session });
  assert.equal(swapped.status, 401);
  fields().set(dave.id, kept);
  assert.equal((await send('/api/auth/status', { cookie: dave.session })).status, 401, 'and that session was ended');
  // Another instance turned eve off: this one does not go on serving her.
  const eve = await add('eve@example.com', 'eve has a password!!');
  assert.equal((await send('/api/auth/status', { cookie: eve.session })).status, 200);
  fields().set(`off:${eve.id}`, 'x');
  assert.equal((await send('/api/auth/status', { cookie: eve.session })).status, 401);
  fields().delete(`off:${eve.id}`);
  // And the owner's own login, removed elsewhere, is no longer the owner here.
  fields().delete(ownerId);
  assert.equal((await send('/api/users', { cookie: mine.session })).status, 401);
  assert.equal((await send('/api/auth/status', { cookie: owner })).status, 200, 'the access key session is its own thing');
});

test('removing someone deletes their entries and nobody else\'s', async () => {
  carol = await add('carol@example.com', 'carol has a password');
  for (const who of [bob, carol]) {
    assert.equal((await send('/api/settings/claude', { cookie: who.session, body: { method: 'apikey', secret: GOOD_KEY } })).status, 200);
    assert.equal((await send('/api/computer/code', { cookie: who.session, body: {} })).status, 200);
  }
  assert.equal((await send('/api/auth/token', { cookie: owner, body: { token: TOK.alice } })).status, 200);
  // Chats and a paired computer, as the board stores them.
  const row = (k, v) => db.raw().set(k, { v, x: 0 });
  for (const id of [bob.id, carol.id]) {
    row(`gh-board:chat:u:${id}:chat-0001`, 'sealed'); row(`gh-board:chat:u:${id}:chat-0002`, 'sealed');
    row(`gh-board:chats:u:${id}`, new Map([['chat-0001', 'sealed'], ['chat-0002', 'sealed']]));
  }
  row('gh-board:chat:owner:chat-0001', 'sealed'); row('gh-board:chats:owner', new Map([['chat-0001', 'sealed']]));
  const link = (await send('/api/users/link', { cookie: owner, body: { id: bob.id } })).json.link;
  const others = () => [...db.raw().keys()].filter((k) => !k.includes(bob.id) && !/^gh-board:(session|tries|pw:link|pair):/.test(k)).sort();
  const before = others();
  const carolFields = [...fields().keys()].filter((k) => k.includes(carol.id)).sort();
  assert.ok(keysWith(bob.id).length >= 4, keysWith(bob.id).join());

  for (const id of ['owner', '', '*', `${carol.id}`.replace('p-', 'u:p-'), `${bob.id}:x`, 2, 'g-1', null]) assert.equal((await send('/api/users/remove', { cookie: owner, body: { id } })).status, 400, String(id));
  assert.deepEqual((await send('/api/users/remove', { cookie: owner, body: { id: bob.id } })).json, { ok: true });
  // Beside it, only the count of their requests in the last minute, which holds a number and expires by itself.
  assert.deepEqual(keysWith(bob.id).filter((k) => !k.startsWith('gh-board:rl:')), [`gh-board:epoch:${bob.id}`], 'only the mark that ended their sessions stays');
  for (const k of keysWith(bob.id).filter((k) => k.startsWith('gh-board:rl:'))) assert.ok(db.raw().get(k).x > 0 && /^\d+$/.test(String(db.raw().get(k).v)), `${k} is a number that expires`);
  assert.ok(![...fields().keys()].some((k) => k.includes(bob.id)));
  assert.deepEqual(others().filter((k) => k !== `gh-board:epoch:${bob.id}`), before, 'everything else is where it was');
  assert.deepEqual([...fields().keys()].filter((k) => k.includes(carol.id)).sort(), carolFields);
  assert.equal((await send('/api/auth/status', { cookie: bob.session })).status, 401);
  assert.equal((await send('/auth/password', { form: { email: 'bob@example.com', password: 'correct horse battery' } })).status, 401);
  assert.equal((await send(`/auth/set-password?token=${tokenOf(link)}`)).status, 410);
  assert.equal((await send('/api/auth/status', { cookie: carol.session })).json.claude.tail, '••••abcd');
  assert.equal((await send('/api/auth/status', { cookie: owner })).json.login, 'alice');
});

test('one link, posted twice at the same moment, lets one person in', async () => {
  const link = (await send('/api/users/link', { cookie: owner, body: { id: carol.id } })).json.link;
  const posts = await Promise.all(['first of two passwords', 'second of two passwords'].map((password) => send('/auth/set-password', { form: { token: tokenOf(link), password, confirm: password } })));
  assert.deepEqual(posts.map((r) => r.status).sort(), [303, 410]);
  assert.equal((await send('/api/auth/status', { cookie: carol.session })).status, 401, 'the sessions from before end');
  assert.equal((await send('/api/auth/status', { cookie: posts.find((r) => r.status === 303).session })).json.me, 'carol@example.com');
});
