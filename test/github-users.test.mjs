// Who may sign in with GitHub (github-users.mjs), on both stores: the file of a board on your own computer, and the
// hosted board's database, sealed, with two server instances working on it at once. Also LOGIN_METHODS (users.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGithubUsers, cleanLogin, githubId, isGithubId } from '../github-users.mjs';
import { fileUsers, redisUsers, createPasswords } from '../passwords.mjs';
import { createSessions, fileStore } from '../session.mjs';
import { createVault } from '../vault.mjs';
import { createUsers, loginMethods, MEMBER_ROUTES } from '../users.mjs';
import { createAccounts } from '../accounts.mjs';
import { startRedis } from './mock-redis.mjs';
import { startMock, TOK } from './mock.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ghb-gu-'));
const [db, mock] = [await startRedis(), await startMock()];
test.after(async () => { await db.close(); await mock.close(); rmSync(dir, { recursive: true, force: true }); });

const VAULT_KEY = 'unit-test-access-key-0123456789';
// GitHub as the tests know it: who a username is right now.
const WORLD = { bob: { id: 2, login: 'bob', type: 'User', avatar_url: 'https://avatars.githubusercontent.com/u/2?v=4' }, carol: { id: 3, login: 'Carol', type: 'User', avatar_url: 'http://evil.example/a.png' }, acme: { id: 90, login: 'acme', type: 'Organization' }, robot: { id: 91, login: 'robot', type: 'Bot' }, alice: { id: 1, login: 'alice', type: 'User' }, mallory: { id: 66, login: 'mallory', type: 'User' }, odd: { id: 'x', login: 'odd', type: 'User' } };
const asked = [];
const lookup = async (login) => { asked.push(login); return WORLD[login.toLowerCase()] || null; };
const rules = { lookup, isOwner: (u) => u.login.toLowerCase() === 'alice', isBlocked: (u) => u.login.toLowerCase() === 'mallory' };
let n = 0;

function local() {
  let t = 1_800_000_000_000;
  const file = join(dir, `people-${++n}.json`);
  const make = () => createGithubUsers({ store: fileUsers(file, () => t, 'The saved list of people could not be read.'), ...rules, now: () => t });
  return { g: make(), again: make, file, pass: (s) => { t += s * 1000; }, stored: () => readFileSync(file, 'utf8') };
}
function hosted(secret = `${VAULT_KEY}-${++n}`) {
  let t = 1_800_000_000_000;
  const vault = createVault(secret, { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
  const make = () => createGithubUsers({ store: redisUsers((a) => vault.command(a), 'gh'), seal: vault.seal, open: vault.open, ...rules, now: () => t });
  return { g: make(), again: make, vault, pass: (s) => { t += s * 1000; }, stored: () => db.dump() };
}
const fresh = (kind) => { if (kind === hosted) db.raw().clear(); return kind(); };
const both = (name, fn) => { for (const kind of [local, hosted]) test(`${kind.name}: ${name}`, () => fn(fresh(kind), kind)); };
const rejects = (promise, pattern, http) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); if (http) assert.equal(e.http, http); return true; });

test('ids and usernames: only the exact shapes pass', () => {
  for (const id of [1, 2, 583231, Number.MAX_SAFE_INTEGER]) assert.ok(isGithubId(id), String(id));
  for (const id of [0, -1, 1.5, NaN, Infinity, '2', 'g-2', 'p-0123456789abcdef01234567', '', null, undefined, [2], {}, true, 2n, Number.MAX_SAFE_INTEGER + 1]) assert.ok(!isGithubId(id), String(id));
  assert.deepEqual([githubId(2), githubId('2'), githubId('583231')], [2, 2, 583231]);
  for (const id of ['02', '2 ', ' 2', '2.0', '1e3', '0x10', '-2', '2/..', '../2', '', 'g-2', '99999999999999999', null, undefined, true, [2], { id: 2 }, 0, -3, 2.5]) assert.equal(githubId(id), null, String(id));
  assert.deepEqual(['bob', ' Bob ', '@bob', 'https://github.com/bob', 'github.com/bob/', 'http://www.github.com/a-b', 'a'.repeat(39)].map(cleanLogin), ['bob', 'Bob', 'bob', 'bob', 'bob', 'a-b', 'a'.repeat(39)]);
  for (const bad of ['', ' ', '-bob', 'bob-', 'bo--b', 'bob smith', 'bob/repo', 'https://github.com/bob/repo', 'https://evil.example/bob', 'bob@example.com', 'b_b', 'bo\nb', '<b>', '../bob', 'a'.repeat(40), null, undefined, 5, ['bob'], {}]) assert.equal(cleanLogin(bad), '', String(bad));
});

both('nobody is on the list until added; adding resolves the username to an id and keeps id, name, avatar and date', async ({ g, again, stored, pass }, kind) => {
  assert.deepEqual(await g.list(), []);
  assert.equal(await g.has(2), null, 'closed by default');
  asked.length = 0;
  const { person, already } = await g.add(' @Bob ');
  assert.deepEqual(asked, ['Bob']);
  assert.deepEqual([person, already], [{ id: 2, login: 'bob', avatar: 'https://avatars.githubusercontent.com/u/2?v=4', addedAt: '2027-01-15T08:00:00.000Z' }, false]);
  assert.deepEqual(await g.has(2), person);
  assert.deepEqual(await again().has(2), person, 'another instance, or the board after a restart, reads the same');
  assert.deepEqual(await g.list(), [person]);
  // Only the number is the person: nothing that merely looks like it, and nobody by name.
  for (const id of ['2', 'bob', 3, 0, -2, 2.5, null, undefined, [2], '2 ', { id: 2 }]) assert.equal(await g.has(id), null, String(id));
  // An avatar from anywhere but GitHub's own host is not kept: the page may only load pictures from there.
  pass(60);
  const carol = (await g.add('carol')).person;
  assert.deepEqual([carol.login, carol.avatar], ['Carol', 'https://avatars.githubusercontent.com/u/3?v=4']);
  assert.deepEqual((await g.list()).map((p) => p.id), [2, 3], 'in the order they were added');
  // Adding someone again changes nothing but what is shown, and says so.
  pass(60);
  const again2 = await g.add('https://github.com/bob');
  assert.deepEqual([again2.already, again2.person.addedAt], [true, person.addedAt]);
  assert.equal((await g.list()).length, 2);
  if (kind === hosted) assert.ok(!stored().includes('bob') && !stored().includes('"login"'), 'sealed: the database holds ciphertext only');
  else assert.ok(stored().includes('bob'));
});

both('only personal accounts that exist, never the owner or someone blocked', async ({ g }) => {
  await rejects(g.add(''), /Enter a GitHub username/, 400);
  await rejects(g.add('not a name'), /Enter a GitHub username/, 400);
  await rejects(g.add('bob/../alice'), /Enter a GitHub username/, 400);
  await rejects(g.add({ login: 'bob' }), /Enter a GitHub username/, 400);
  await rejects(g.add('nobody-here'), /GitHub has no user named nobody-here/, 400);
  await rejects(g.add('acme'), /acme is an organization\. Add the people in it one by one/, 400);
  await rejects(g.add('robot'), /not a personal account/, 400);
  await rejects(g.add('Alice'), /That is you/, 400);
  await rejects(g.add('mallory'), /BLOCKED_GITHUB_LOGINS/, 400);
  await rejects(g.add('odd'), /GitHub did not say who that is/);
  assert.deepEqual(await g.list(), []);
});

both('removing takes one person off, by id; a removed person is refused at once on every instance', async ({ g, again }) => {
  const other = again();
  await g.add('bob'); await g.add('carol');
  assert.ok(await other.has(2));
  assert.equal(await g.remove('2'), 2, 'the id comes back as a number, whatever the request carried');
  assert.equal(await other.has(2), null, 'no cached copy anywhere');
  assert.ok(await other.has(3), 'and nobody else was touched');
  assert.equal(await g.remove(2), 2, 'again for someone already gone: a removal that stopped half way can be finished');
  for (const id of ['', 0, -1, 1.5, 'bob', '2/..', '../3', null, undefined, [3], { id: 3 }, 'g-3', '03', '3 ']) await rejects(g.remove(id), /not one of the people added here/, 400);
  assert.deepEqual((await g.list()).map((p) => p.id), [3]);
  // Added back, they are a new entry with a new date.
  assert.equal((await g.add('bob')).already, false);
});

both('membership is the id, not the name: a renamed account stays in, and whoever takes the old name stays out', async ({ g }) => {
  await g.add('bob');
  const [was, taker] = [WORLD.bob, { id: 77, login: 'bob', type: 'User' }];
  WORLD.robert = { ...was, login: 'robert' }; WORLD.bob = taker; // bob renamed the account; a stranger registered "bob"
  try {
    assert.ok(await g.has(2), 'the account that was added');
    assert.equal(await g.has(77), null, 'the stranger now called bob');
    // The owner adding "bob" now adds the stranger, as a different person, and it shows.
    const { person, already } = await g.add('bob');
    assert.deepEqual([person.id, already], [77, false]);
    // Adding the renamed account again brings its shown name up to date and keeps its date.
    const renamed = await g.add('robert');
    assert.deepEqual([renamed.person.id, renamed.person.login, renamed.already], [2, 'robert', true]);
    assert.deepEqual((await g.list()).map((p) => [p.id, p.login]).sort(), [[2, 'robert'], [77, 'bob']]);
  } finally { WORLD.bob = was; delete WORLD.robert; }
});

both('adding and removing from two instances at once never undo each other', async ({ g, again }) => {
  const other = again();
  for (let round = 0; round < 5; round++) {
    WORLD[`u${round}`] = { id: 1000 + round, login: `u${round}`, type: 'User' };
    await Promise.all([g.add('bob'), other.add('carol'), g.add(`u${round}`), other.add(`u${round}`)]);
    assert.deepEqual((await g.list()).map((p) => p.id).sort((a, b) => a - b), [2, 3, 1000 + round], `round ${round}`);
    await Promise.all([g.remove(2), other.remove(1000 + round), other.add('carol')]);
    assert.deepEqual((await other.list()).map((p) => p.id), [3], `round ${round}`);
    delete WORLD[`u${round}`];
  }
});

test('local: the file is private and written whole, and a damaged one lets nobody in', async () => {
  const { g, again, file } = local();
  await g.add('bob');
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8')).fields), ['2']);
  for (const text of ['{', '[]', 'null', '{"fields":5,"links":{}}', '']) {
    writeFileSync(file, text);
    await assert.rejects(again().has(2), /could not be read/, JSON.stringify(text));
    await assert.rejects(again().list(), /could not be read/);
    await assert.rejects(again().add('carol'), /could not be read/);
  }
  // An entry edited by hand to another id, or without a name, is nobody.
  writeFileSync(file, JSON.stringify({ fields: { 3: JSON.stringify({ t: 'github', id: 2, login: 'bob', addedAt: 1 }), 4: JSON.stringify({ t: 'github', id: 4, addedAt: 1 }), 5: JSON.stringify({ t: 'user', id: 5, login: 'eve' }), 6: 'x' }, links: {} }));
  assert.deepEqual([await g.has(2), await g.has(3), await g.has(4), await g.has(5), await g.has(6)], [null, null, null, null, null]);
  assert.deepEqual(await g.list(), []);
});

test('hosted: an entry moved to another id, altered, or sealed with another key reads as nobody', async () => {
  const { g, vault } = fresh(hosted);
  await g.add('bob'); await g.add('carol');
  const hash = db.raw().get('gh-board:gh:users').v;
  const [bob, carol] = [hash.get('2'), hash.get('3')];
  hash.set('5', bob); // copied to an id nobody added
  assert.equal(await g.has(5), null);
  hash.set('3', bob); // carol's field now holds bob's entry
  assert.equal(await g.has(3), null);
  hash.set('3', `${carol.slice(0, -4)}AAAA`);
  assert.equal(await g.has(3), null);
  hash.set('3', vault.seal({ t: 'user', id: 3, login: 'carol' })); // a password user's kind of entry
  assert.equal(await g.has(3), null);
  const stranger = createVault('another-key-0123456789', { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
  hash.set('3', stranger.seal({ t: 'github', id: 3, login: 'carol', addedAt: 1 }));
  assert.equal(await g.has(3), null);
  assert.deepEqual((await g.list()).map((p) => p.id), [2]);
  // And the password users' hash is another place altogether.
  assert.deepEqual([...db.raw().keys()].filter((k) => k.includes(':pw:')), []);
});

test('hosted: when the database does not answer, nobody is let in and nothing is assumed', async () => {
  const { g } = fresh(hosted);
  await g.add('bob');
  db.fail(true);
  try {
    await assert.rejects(g.has(2));
    await assert.rejects(g.list());
    await assert.rejects(g.add('carol'));
    await assert.rejects(g.remove(2));
  } finally { db.fail(false); }
  assert.ok(await g.has(2));
  assert.equal(await g.has(3), null);
});

test('hosted: two instances adding at once never pass the limit of people, and one lock serves them', async () => {
  const { g, again } = fresh(hosted);
  const results = await Promise.allSettled([g.add('bob'), again().add('bob'), again().add('carol')]);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'fulfilled', 'fulfilled']);
  assert.deepEqual((await g.list()).map((p) => p.id).sort(), [2, 3]);
  assert.equal(db.raw().has('gh-board:gh:lock'), false, 'the lock is let go');
});

test('where people cannot be kept, nobody is on the list and nothing can be added', async () => {
  const g = createGithubUsers({ store: fileUsers(join(dir, 'never.json')), ...rules, available: false, reason: 'No database is connected.' });
  assert.equal(await g.has(2), null);
  await rejects(g.list(), /No database is connected/);
  await rejects(g.add('bob'), /No database is connected/);
  await rejects(g.remove(2), /No database is connected/);
});

test('LOGIN_METHODS: GitHub alone unless said otherwise, unknown words ignored with one warning', () => {
  const warned = [];
  const of = (v) => [...loginMethods(v === undefined ? {} : { LOGIN_METHODS: v }, (m) => warned.push(m))].sort();
  assert.deepEqual([of(undefined), of(''), of('  '), of(' , ')], [['github'], ['github'], ['github'], ['github']]);
  assert.deepEqual([of('github'), of('Google, GITHUB'), of('password,google,github,password'), of('password')], [['github'], ['github', 'google'], ['github', 'google', 'password'], ['password']]);
  assert.equal(warned.length, 0);
  assert.deepEqual(of('github, gogle, email, gogle'), ['github']);
  assert.equal(warned.length, 1, 'one warning for all of them');
  assert.match(warned[0], /LOGIN_METHODS: ignoring "gogle", "email"\. It takes github, google, password\./);
  assert.deepEqual(of('none'), [], 'only unknown words: nothing but the access key');
});

test('a way that is not listed is off though its credentials are set, and its sessions stop being valid', async () => {
  const data = mkdtempSync(join(dir, 'm-'));
  const creds = { GITHUB_CLIENT_ID: 'a', GITHUB_CLIENT_SECRET: 'b', OWNER_GITHUB_LOGIN: 'alice', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 'd', OWNER_GOOGLE_SUB: '9' };
  const store = fileStore(join(data, 's.json'));
  const board = (methods) => {
    const env = { ...creds, ...(methods !== undefined && { LOGIN_METHODS: methods }) };
    const on = loginMethods(env, () => {}).has('password');
    const passwords = createPasswords({ store: fileUsers(join(data, 'pw.json')), limiter: { tried: async () => 1, forgive: async () => {} }, available: on, cost: { N: 1024, r: 8, p: 1 } });
    const users = createUsers({ env, dataDir: data, apiBase: 'http://127.0.0.1:1', passwordKey: () => passwords.sessionSecret, warn: () => {} });
    assert.equal(env.GITHUB_CLIENT_SECRET, undefined, 'the secrets leave the environment whether the way is on or off');
    assert.equal(env.GOOGLE_CLIENT_SECRET, undefined);
    return { users, passwords, sessions: createSessions({ store, keys: () => ['the-access-key-0123456789'], userKey: users.sessionSecret }) };
  };
  const all = board('github,google,password');
  assert.deepEqual([all.users.enabled, all.users.google.enabled, all.passwords.available], [true, true, true]);
  const { user: pw, token: link } = await all.passwords.invite('p@example.com');
  await all.passwords.useLink(link, 'correct horse battery');
  const people = { hub: { id: 2, login: 'bob' }, goog: { id: 'g-2', login: 'b@example.com' }, pass: { id: pw.id } };
  const tokens = {};
  for (const [k, u] of Object.entries(people)) tokens[k] = (await all.sessions.signInUser(u)).token;
  const key = (await all.sessions.signIn('the-access-key-0123456789', 'a')).token;
  const valid = async (b) => Object.fromEntries(await Promise.all([...Object.entries(tokens), ['key', key]].map(async ([k, t]) => [k, !!(await b.sessions.check(t))])));
  assert.deepEqual(await valid(all), { hub: true, goog: true, pass: true, key: true });

  // Unset: GitHub alone. Google and password are off with their credentials still set.
  const def = board(undefined);
  assert.deepEqual([def.users.enabled, def.users.google.enabled, def.passwords.available, def.passwords.sessionSecret], [true, false, false, '']);
  assert.deepEqual(await valid(def), { hub: true, goog: false, pass: false, key: true });
  assert.equal(await def.passwords.active(pw.id), null);
  assert.deepEqual(await def.passwords.signIn('p@example.com', 'correct horse battery', 'a'), {});
  assert.equal(await def.passwords.peek(link), null);
  await assert.rejects(def.passwords.invite('q@example.com'));
  await assert.rejects(def.passwords.list());
  // A session is deleted when it is refused, so it does not come back when the way is switched on again.
  assert.deepEqual(await valid(board('github,google,password')), { hub: true, goog: false, pass: false, key: true });

  const fresh2 = board('github,google,password');
  for (const [k, u] of Object.entries(people)) tokens[k] = (await fresh2.sessions.signInUser(u)).token;
  assert.deepEqual(await valid(board('password')), { hub: false, goog: false, pass: true, key: true });
  for (const [k, u] of Object.entries(people)) tokens[k] = (await fresh2.sessions.signInUser(u)).token;
  assert.deepEqual(await valid(board('nothing')), { hub: false, goog: false, pass: false, key: true }, 'the access key always works');

  // GitHub sign-in still needs its three settings, and says which are missing.
  const half = createUsers({ env: { GITHUB_CLIENT_ID: 'a', OWNER_GITHUB_LOGIN: '' }, dataDir: data, apiBase: 'http://127.0.0.1:1' });
  assert.deepEqual([half.enabled, half.missing], [false, ['GITHUB_CLIENT_SECRET', 'OWNER_GITHUB_LOGIN']]);
  assert.equal(half.sessionSecret({ id: 2, login: 'bob' }), '');
});

test('the owner is the GitHub login with a GitHub id, and nothing else that carries the name', () => {
  const users = createUsers({ env: { GITHUB_CLIENT_ID: 'a', GITHUB_CLIENT_SECRET: 'b', OWNER_GITHUB_LOGIN: 'Alice', BLOCKED_GITHUB_LOGINS: 'Mallory' }, dataDir: dir, apiBase: 'http://127.0.0.1:1' });
  assert.equal(users.isOwner({ id: 1, login: 'ALICE' }), true);
  for (const u of [{ login: 'alice' }, { id: '1', login: 'alice' }, { id: 0, login: 'alice' }, { id: 'g-1', login: 'alice' }, { id: 'p-0123456789abcdef01234567', login: 'alice' }, { id: 1, login: 'alice2' }, { id: 1 }, null, undefined]) assert.equal(users.isOwner(u), false, JSON.stringify(u));
  assert.deepEqual([users.isOwnerLogin('alice'), users.isOwnerLogin('bob'), users.isOwnerLogin(undefined)], [true, false, false]);
  assert.deepEqual([users.isBlocked({ id: 66, login: 'mallory' }), users.isBlocked({ login: 'MALLORY' }), users.isBlocked({ id: 2, login: 'bob' }), users.isBlocked({ id: 1, login: 'alice' })], [true, true, false, false]);
  for (const route of ['GET /api/users', 'POST /api/users/github/add', 'POST /api/users/github/remove', 'POST /api/users/invite', 'POST /api/users/remove']) assert.ok(!MEMBER_ROUTES.has(route), route);
});

test('the sign-in address carries state and a PKCE challenge, and the exchange sends the verifier', async () => {
  const sent = [];
  const fetchImpl = async (url, init = {}) => {
    sent.push({ url: String(url), body: init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : null, method: init.method || 'GET', auth: init.headers?.Authorization || '' });
    if (String(url).endsWith('/login/oauth/access_token')) return new Response(JSON.stringify({ access_token: 'gho_FAKE' }));
    if (String(url).endsWith('/user')) return new Response(JSON.stringify({ id: 2, login: 'bob' }));
    return new Response(null, { status: 204 });
  };
  const users = createUsers({ env: { GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'sec', OWNER_GITHUB_LOGIN: 'alice', GITHUB_OAUTH_URL: 'https://gh.example' }, dataDir: dir, apiBase: 'https://api.example', fetchImpl });
  const [state, verifier] = [users.newState(), users.newVerifier()];
  assert.ok(verifier.length >= 43 && /^[A-Za-z0-9_-]+$/.test(verifier) && verifier !== users.newVerifier());
  const to = new URL(users.authorizeUrl(state, 'https://board.example/auth/github/callback', verifier));
  const { createHash } = await import('node:crypto');
  assert.deepEqual([to.origin + to.pathname, to.searchParams.get('state'), to.searchParams.get('code_challenge_method'), to.searchParams.get('code_challenge'), to.searchParams.get('redirect_uri'), to.searchParams.get('allow_signup')],
    ['https://gh.example/login/oauth/authorize', state, 'S256', createHash('sha256').update(verifier).digest('base64url'), 'https://board.example/auth/github/callback', 'false']);
  assert.ok(!to.search.includes(verifier), 'the verifier itself never leaves with the browser');
  assert.deepEqual(await users.exchange('the-code', 'https://board.example/auth/github/callback', verifier), { user: { id: 2, login: 'bob' }, token: 'gho_FAKE' });
  assert.deepEqual([sent[0].body.code, sent[0].body.code_verifier, sent[0].body.client_secret], ['the-code', verifier, 'sec']);
  await users.revoke('gho_FAKE');
  const last = sent.at(-1);
  assert.deepEqual([last.url, last.method, last.auth], ['https://api.example/applications/cid/token', 'DELETE', `Basic ${Buffer.from('cid:sec').toString('base64')}`]);
});

test('the owner signing in: the token is kept only when the board has no working account of theirs', async () => {
  const make = (name, extra = {}) => { const d = mkdtempSync(join(dir, `${name}-`)); return { d, a: createAccounts({ dir: d, apiBase: mock.base, ...extra }) }; };
  const saved = (d) => { try { return JSON.parse(readFileSync(join(d, '.gh-accounts.json'), 'utf8')).accounts.map((x) => [x.login, x.token, x.source]); } catch { return []; } };
  // No account for that login: saved.
  const none = make('none');
  assert.deepEqual(await none.a.adopt(TOK.alice, 'Alice'), { login: 'alice', updated: false });
  assert.deepEqual(saved(none.d), [['alice', TOK.alice, 'device']]);
  // A healthy one is never replaced.
  assert.equal(await none.a.adopt(TOK.alice2, 'alice'), null);
  assert.deepEqual(saved(none.d), [['alice', TOK.alice, 'device']]);
  // Another account being there changes nothing for this login, and a token of someone else is never saved under it.
  const other = make('other'); await other.a.addToken(TOK.bob);
  assert.equal(await other.a.adopt(TOK.bob, 'alice'), null);
  assert.equal(await other.a.adopt('ghp_not-a-token', 'alice'), null);
  assert.deepEqual(saved(other.d).map((x) => x[0]), ['bob']);
  assert.ok(await other.a.adopt(TOK.alice, 'alice'));
  assert.deepEqual(saved(other.d).map((x) => x[0]), ['bob', 'alice']);
  // Expired or revoked, known or not yet noticed: the new token takes its place.
  mock.revoke(TOK.alice);
  try {
    assert.deepEqual(await none.a.adopt(TOK.alice2, 'alice'), { login: 'alice', updated: true }, 'not yet noticed by this process');
    assert.deepEqual(saved(none.d), [['alice', TOK.alice2, 'device']]);
    assert.equal((await none.a.list()).accounts[0].status, 'ok');
    const marked = make('marked'); writeFileSync(join(marked.d, '.gh-accounts.json'), JSON.stringify({ version: 1, default: 'alice', accounts: [{ login: 'alice', token: TOK.alice, source: 'token' }] }));
    assert.equal((await marked.a.check()).accounts[0].status, 'attention');
    assert.ok(await marked.a.adopt(TOK.alice2, 'alice'));
    assert.deepEqual([saved(marked.d)[0][1], (await marked.a.list()).accounts[0].status], [TOK.alice2, 'ok']);
    // A token from the environment that GitHub refuses is not an account at all: the sign-in gives the board one.
    const env = make('env', { envToken: TOK.alice });
    assert.ok(await env.a.adopt(TOK.alice2, 'alice'));
    assert.deepEqual(saved(env.d), [['alice', TOK.alice2, 'device']]);
  } finally { mock.restore(TOK.alice); }
  // A healthy token from the environment counts as the account.
  const env2 = make('env2', { envToken: TOK.alice });
  assert.equal(await env2.a.adopt(TOK.alice2, 'alice'), null);
  assert.deepEqual(saved(env2.d), []);
  // GitHub unreachable: nothing is concluded, nothing replaced.
  const down = make('down'); await down.a.addToken(TOK.alice);
  const offline = createAccounts({ dir: down.d, apiBase: 'http://127.0.0.1:9' });
  assert.equal(await offline.adopt(TOK.alice2, 'alice'), null);
  assert.deepEqual(saved(down.d), [['alice', TOK.alice, 'token']]);
});

test('looking a username up: as the connected account, as nobody when there is none or its token is dead', async () => {
  const d = mkdtempSync(join(dir, 'look-'));
  const a = createAccounts({ dir: d, apiBase: mock.base });
  assert.deepEqual(await a.lookupUser('bob'), { id: 2, login: 'bob', type: 'User', avatar_url: 'https://avatars.githubusercontent.com/u/2?v=4' });
  assert.equal(mock.log.at(-1).token, '', 'asked without a token');
  assert.equal(await a.lookupUser('nobody-here'), null);
  assert.equal((await a.lookupUser('acme')).type, 'Organization');
  await a.addToken(TOK.alice);
  await a.lookupUser('bob');
  assert.equal(mock.log.at(-1).token, TOK.alice);
  mock.revoke(TOK.alice);
  try { assert.equal((await a.lookupUser('bob')).id, 2); assert.equal(mock.log.at(-1).token, ''); } finally { mock.restore(TOK.alice); }
  mock.failLookups(true);
  try { await rejects(a.lookupUser('bob'), /rate limit/); } finally { mock.failLookups(false); }
  await rejects(createAccounts({ dir: d, apiBase: 'http://127.0.0.1:9' }).lookupUser('bob'), /Could not reach GitHub/);
});

test('with OWNER_GITHUB_ID the owner is that account, whatever it is called, and nobody who takes the name', () => {
  const make = (id) => createUsers({ env: { GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'sec', OWNER_GITHUB_LOGIN: 'alice', OWNER_GITHUB_ID: id }, dataDir: '.', apiBase: 'https://api.example' });
  const pinned = make('1');
  assert.deepEqual([{ id: 1, login: 'alice' }, { id: 1, login: 'renamed' }, { id: 9, login: 'alice' }, { id: 'g-1', login: 'alice' }].map((u) => pinned.isOwner(u)), [true, true, false, false]);
  assert.equal(make('not a number').isOwner({ id: 1, login: 'alice' }), false, 'a wrong value lets nobody in as the owner');
  assert.equal(make('').isOwner({ id: 9, login: 'alice' }), true);
});
