// The hosted board with sign-in through a GitHub App switched on: people choose single repositories, the board shows
// only those, what people had before the switch is still theirs, the owner is never shut out, and leaving takes the
// access back at GitHub. The real handler, a mock Redis and a stand-in for GitHub; every token is fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, TOK, KEY } from './open-harness.mjs';
import { startGithubApp, APP } from './mock-github-app.mjs';

const gh = await startGithubApp();
const h = await boot({ GITHUB_API_URL: gh.base, GITHUB_OAUTH_URL: gh.base, GITHUB_APP_CLIENT_ID: APP.clientId, GITHUB_APP_CLIENT_SECRET: APP.secret, GITHUB_APP_SLUG: APP.slug,
  MEMBER_REQUESTS_PER_MINUTE: '100000', GITHUB_SIGNINS_PER_ADDRESS: '100000' });
const { send, signIn, owner, db, vault, hash, stored } = h;
test.after(async () => { await h.close(); await gh.close(); });

const cellOf = (id) => { const row = db.raw().get(`gh-board:ghapp:${id}`); return row ? vault.open(row.v, `gh-board:ghapp:${id}`) : null; };
const repos = async (cookie) => (await send('/api/repos', { cookie })).json;
const access = async (cookie) => (await send('/api/github/access', { cookie })).json;
let bob, dave;

test('the sign-in and privacy pages say what is asked now: chosen repositories, and what in them', async () => {
  const page = (await send('/')).text;
  assert.match(page, /You then choose, on GitHub's own page, which repositories this board may use: all of them or single ones/);
  assert.match(page, /issues, pull requests and code \(read and change\), and check results \(read only\)/);
  assert.match(page, /It cannot open your other private repositories\./);
  assert.ok(!/read and write access to your repositories, private ones included/.test(page), 'not the words of the wide access');
  const privacy = (await send('/privacy')).text;
  assert.match(privacy, /two tokens GitHub gives the board/);
  assert.match(privacy, /only in the repositories you chose on GitHub/);
  assert.match(privacy, /github\.com\/settings\/installations/);
  assert.match(privacy, /The board cannot take its app off your GitHub account/);
  assert.match(privacy, /asks GitHub to cancel it\./, 'the OAuth app is still set up here, so the old wide access can be cancelled');
  const start = await send('/auth/github');
  const to = new URL(start.headers.location);
  assert.deepEqual([to.pathname, to.searchParams.get('client_id'), to.searchParams.get('scope'), to.searchParams.get('redirect_uri')], ['/login/oauth/authorize', APP.clientId, null, 'https://gh-board.example.vercel.app/auth/github/callback']);
});

test('the owner is never shut out: the access key works, and signing in with GitHub is still the owner by id', async () => {
  assert.equal((await send('/api/users', { cookie: owner })).status, 200);
  const r = await signIn('alice');
  assert.equal(r.status, 200);
  const s = (await send('/api/auth/status', { cookie: r.session })).json;
  assert.deepEqual([s.member, s.me], [undefined, 'alice']);
  assert.equal((await send('/api/users', { cookie: r.session })).status, 200, 'an owner route');
  // The owner's working account (GITHUB_TOKEN) is not replaced by the sign-in, and its token is not kept.
  assert.equal(cellOf(1), null);
  assert.equal(gh.tokensOf('alice').length, 0, 'taken back at GitHub');
  assert.deepEqual((await repos(owner)).map((x) => x.name), ['alice/everything']);
  assert.deepEqual(await access(owner), { chosen: false, manageUrl: `${gh.base}/apps/${APP.slug}/installations/new` });
});

test('someone joins with nothing chosen yet: a session, an empty list, and where to choose', async () => {
  assert.equal((await send('/api/users/github/signup', { cookie: owner, body: { mode: 'open' } })).status, 200);
  const r = await signIn('bob');
  assert.equal(r.status, 200);
  bob = r.session;
  assert.deepEqual(await repos(bob), []);
  assert.deepEqual(await access(bob), { chosen: true, login: 'bob', status: 'ok', places: [], manageUrl: `${gh.base}/apps/${APP.slug}/installations/new` });
  const saved = JSON.stringify(stored(2));
  assert.ok(!/gh[ur]_/.test(saved), 'no token in what is saved with the person');
  assert.deepEqual(stored(2).accounts.accounts.map((a) => [a.login, a.source, a.uid]), [['bob', 'app', 2]]);
  const cell = cellOf(2);
  assert.match(cell.token, /^ghu_/); assert.match(cell.refresh, /^ghr_/);
  assert.ok(!db.dump().includes(cell.token) && !db.dump().includes(cell.refresh), 'sealed in the database');
  const s = (await send('/api/auth/status', { cookie: bob })).json;
  assert.deepEqual([s.connected, s.member, s.accounts[0].chosen, JSON.stringify(s).includes('ghu_')], [true, true, true, false]);
});

test('after choosing on GitHub the list holds those repositories and no others; each person sees their own', async () => {
  gh.install('bob', { 'bob/tool': 'admin' });
  gh.install('acme', { 'acme/api': 'write' }, { type: 'Organization', people: ['bob', 'dave'] });
  gh.install('dave', { 'dave/diary': 'admin' });
  dave = (await signIn('dave')).session;
  assert.deepEqual((await repos(bob)).map((r) => r.name).sort(), ['acme/api', 'bob/tool']);
  assert.deepEqual((await repos(dave)).map((r) => r.name).sort(), ['acme/api', 'dave/diary']);
  assert.deepEqual((await access(bob)).places.map((p) => [p.account, p.type, p.selection]), [['bob', 'User', 'selected'], ['acme', 'Organization', 'selected']]);
  assert.equal((await send('/api/issues?repo=bob/tool', { cookie: bob })).json.issues[0].title, 'first in bob/tool');
  // Another person's repository, and the owner's: GitHub's own refusal, with what to do about it.
  for (const repo of ['dave/diary', 'alice/everything']) {
    const no = await send(`/api/issues?repo=${repo}`, { cookie: bob });
    assert.equal(no.status, 500, repo);
    assert.match(no.json.error, /may not be among the ones you let this board use\. Choose "Add or remove repositories"/, repo);
  }
  assert.equal(gh.asked('/user/repos').filter((e) => e.app).length, 0);
  // Each request went out with that person's own token.
  const sent = gh.log.filter((e) => e.path === '/repos/dave/diary/issues');
  assert.ok(sent.length && sent.every((e) => e.login === 'bob'));
});

test('where GitHub sends people back after choosing: a page that trusts nothing in the address', async () => {
  const done = await send('/auth/github/setup?installation_id=999999&setup_action=install');
  assert.equal(done.status, 200);
  assert.match(done.text, /url=\/\?access=changed/);
  const asked = await send('/auth/github/setup?installation_id=1&setup_action=request');
  assert.match(asked.text, /Waiting for approval/);
  assert.match(asked.text, /asked an owner of that organization to approve/);
  assert.ok(!/http-equiv/.test(asked.text), 'it stays, to be read');
  const odd = await send('/auth/github/setup?setup_action=%3Cscript%3E&installation_id=%22%3E%3Cb%3E');
  assert.ok(!/<script|<b>/.test(odd.text));
  assert.equal(db.raw().has('gh-board:ghapp:999999'), false);
});

test('at the switch nobody loses anything: a person from the OAuth sign-in keeps their place, keys and chats, and the wide access is cancelled', async () => {
  // Erin as the OAuth sign-in left her: added by the owner, a saved state with that token and a key, and a chat.
  assert.equal((await send('/api/users/github/add', { cookie: owner, body: { login: 'erin' } })).status, 200);
  const place = hash('gh').get('5');
  assert.equal((await send('/api/providers/save', { cookie: dave, body: { id: 'openai', apiKey: 'sk-SEED-OPENAI-KEY-000000000seed' } })).status, 200);
  const providers = JSON.parse(JSON.stringify(stored(4).providers).replace('sk-SEED-OPENAI-KEY-000000000seed', 'sk-ERIN-OPENAI-KEY-00000000000erin'));
  await vault.command(['SET', 'gh-board:state:u:5', vault.sealState({ accounts: { version: 1, default: 'erin', accounts: [{ login: 'erin', avatar: '', token: TOK.erin, source: 'device', addedAt: '2026-01-01T00:00:00.000Z' }], overrides: {}, ignored: [] }, providers }, 5)]);
  const chat = 'chat-before-switch-0001';
  await vault.command(['HSET', 'gh-board:chats:u:5', chat, vault.seal({ id: chat, title: 'Before the switch', repo: '', createdAt: 1, updatedAt: 2 }, `gh-board:chats:u:5#${chat}`)]);
  const chatsBefore = db.raw().get('gh-board:chats:u:5').v.get(chat);

  const r = await signIn('erin');
  assert.equal(r.status, 200);
  assert.equal(hash('gh').get('5'), place, 'her place on the list, to the byte');
  const state = stored(5);
  assert.deepEqual(state.accounts.accounts.map((a) => [a.login, a.source, a.token]), [['erin', 'app', '']], 'the wide token is no longer kept');
  assert.ok(JSON.stringify(state.providers).includes('sk-ERIN-OPENAI-KEY-00000000000erin'), 'her key');
  assert.equal(db.raw().get('gh-board:chats:u:5').v.get(chat), chatsBefore, 'her chats');
  assert.deepEqual((await send('/api/conversations', { cookie: r.session })).json.conversations.map((c) => c.title), ['Before the switch']);
  assert.ok(gh.grants.includes(TOK.erin), 'GitHub was asked to cancel what the OAuth sign-in gave');
  assert.ok(!db.dump().includes(TOK.erin));
  assert.deepEqual(await repos(r.session), [], 'from now on only what she chooses');
  assert.equal((await send('/api/account/delete', { cookie: r.session, body: { confirm: 'erin' } })).status, 200);
});

test('disconnecting the account takes the token back and removes its cell; signing in again brings it back', async () => {
  const token = cellOf(4).token;
  const out = await send('/api/auth/logout', { cookie: dave, body: { login: 'dave' } });
  assert.equal(out.status, 200);
  assert.deepEqual([cellOf(4), gh.alive(token), out.json.connected], [null, false, false]);
  assert.ok(gh.revocations.includes(token));
  dave = (await signIn('dave')).session;
  assert.deepEqual((await repos(dave)).map((r) => r.name).sort(), ['acme/api', 'dave/diary']);
});

test('the owner removes a person: sessions end, the cell is gone and the token is taken back', async () => {
  const token = cellOf(4).token;
  assert.equal((await send('/api/users/github/remove', { cookie: owner, body: { id: 4 } })).status, 200);
  assert.equal(cellOf(4), null);
  assert.equal(gh.alive(token), false);
  assert.equal((await send('/api/repos', { cookie: dave })).status, 401);
  assert.ok(![...db.raw().keys()].some((k) => k.startsWith('gh-board:ghapp') && k.endsWith(':4')));
});

test('delete my account: the whole authorization is cancelled at GitHub and nothing of the access is left here', async () => {
  const token = cellOf(2).token;
  const before = gh.grants.length;
  assert.equal((await send('/api/account/delete', { cookie: bob, body: { confirm: 'bob' } })).status, 200);
  assert.ok(gh.grants.slice(before).some((t) => /^ghu_FAKEbob/.test(t)), 'the grant, not only one token');
  assert.equal(gh.tokensOf('bob').length, 0);
  assert.equal(cellOf(2), null);
  assert.equal(stored(2), null);
  assert.ok(!db.dump().includes(token));
  assert.equal(hash('gh').has('2'), false);
  // The owner's own things did not move.
  assert.equal((await send('/signin', { form: { key: KEY } })).status, 303);
});
