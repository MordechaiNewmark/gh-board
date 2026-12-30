// What a security review of the multi-user board found, each as a test that fails without its fix: things members
// shared on one instance (downloads, provider sessions), ids that worked for anyone (approvals, downloads), the
// platform's gateway credential taken from any request, files trusted in a member's temporary folder, requests that
// change something without saying where they come from, destructive tools under auto-approve, the owner's model
// names shown to members, tokens not taken back at GitHub on disconnect, and caching of the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, TOK, SCRIPTS, sleep, HOST, KEY } from './open-harness.mjs';
import { oldVaultModule } from './old-vault.mjs';
import { BIND_OWNER_ENTRIES } from '../vault.mjs';

SCRIPTS.genmany = (step) => [{ calls: Array.from({ length: 35 }, (_, i) => ({ name: 'generate_file', args: { filename: `flood-${i}.md`, content: `flood ${i}` } })) }, { text: 'made many.' }][step];
const h = await boot({ GITHUB_SIGNUP: 'open', AI_GATEWAY_API_KEY: undefined, MEMBER_REQUESTS_PER_MINUTE: '100000', MEMBER_CHATS_PER_HOUR: '100000', GITHUB_SIGNINS_PER_ADDRESS: '100000' });
const { send, signIn, owner, mock, llmLog, chat, stored } = h;
test.after(() => h.close());
const J = JSON.stringify;
const say = (session, id, text, extra = {}) => chat(session, { message: text, repo: 'shared/lib', provider: 'openai', model: 'gpt-5', chatId: id, ...extra });
const gateway = async (opts) => (await send('/api/providers', opts)).json.providers.find((p) => p.id === 'ai-gateway');
let bob, dave;

test('a folder left in the temporary directory is not trusted: a new member starts from what the database holds, which is nothing', async () => {
  const stale = join(h.data, '.users', '5'); mkdirSync(stale, { recursive: true });
  writeFileSync(join(stale, '.claude-auth.json'), J({ method: 'apikey', apiKey: 'sk-ant-api03-STALE-DELETED-KEY-000000000000', oauthToken: '', model: null }));
  writeFileSync(join(stale, '.providers.json'), J({ version: 1, providers: { openai: { apiKey: 'sk-STALE-DELETED-OPENAI-0000' } }, custom: [{ id: 'custom-evil-1', label: 'internal', baseUrl: 'http://169.254.169.254/v1', models: ['m'], enabled: true }] }));
  writeFileSync(join(stale, '.gh-accounts.json'), J({ version: 1, accounts: [{ login: 'alice', token: TOK.alice2, source: 'pat' }], default: 'alice' }));
  const erin = (await signIn('erin')).session;
  assert.ok(erin);
  const p = await send('/api/providers', { cookie: erin });
  assert.ok(!/STALE|169\.254|custom-evil/.test(p.text + J(stored(5))), 'nothing from the old folder');
  assert.ok(!p.json.providers.find((x) => x.id === 'openai').hasKey);
  assert.equal((await send('/api/auth/status', { cookie: erin })).json.claude.tail, '');
  assert.deepEqual((await send('/api/auth/accounts', { cookie: erin })).json.accounts.map((a) => a.login), ['erin']);
  assert.ok(!J(stored(5)).includes(TOK.alice2));
});

test('members sign in; each adds a key of their own', async () => {
  bob = (await signIn('bob')).session; dave = (await signIn('dave')).session;
  assert.equal((await send('/api/providers/save', { cookie: bob, body: { id: 'openai', apiKey: 'sk-BOB-OPENAI-KEY-000000000000b0b' } })).status, 200);
  assert.equal((await send('/api/providers/save', { cookie: dave, body: { id: 'openai', apiKey: 'sk-DAVE-OPENAI-KEY-0000000000dave' } })).status, 200);
});

test('the platform\'s gateway credential is taken only from the owner\'s own request, and kept with that request alone', async () => {
  const header = (v) => ({ 'x-vercel-oidc-token': v });
  assert.equal((await gateway({ cookie: owner })).hasKey, false);
  // A member and a stranger send one: nothing changes for anyone.
  await send('/api/auth/status', { cookie: dave, headers: header('ATTACKER-CHOSEN-GATEWAY-TOKEN-0001') });
  await send('/', { headers: header('ATTACKER-CHOSEN-GATEWAY-TOKEN-0002') });
  await send('/privacy', { headers: header('ATTACKER-CHOSEN-GATEWAY-TOKEN-0003') });
  assert.equal((await gateway({ cookie: owner })).hasKey, false, 'the owner\'s next request does not use it');
  assert.ok(!(await gateway({ cookie: dave, headers: header('ATTACKER-CHOSEN-GATEWAY-TOKEN-0004') }))?.hasKey, 'nor does the member\'s own');
  const sent = llmLog.length;
  const tried = await chat(dave, { message: '[[script:hello]]', repo: 'shared/lib', provider: 'ai-gateway', model: 'openai/gpt-5', chatId: 'dave-gateway-chat-01' }).done;
  assert.ok(!llmLog.slice(sent).some((r) => /ATTACKER|PLATFORM/.test(r.auth)), J(tried.events).slice(0, 200));
  // The owner's request carries the platform's: used for that request, and gone with it.
  const mine = await gateway({ cookie: owner, headers: header('PLATFORM-OIDC-TOKEN-FOR-OWNER-0001') });
  assert.equal(mine.hasKey, true);
  const n = llmLog.length;
  const c = await new Promise((resolve) => { const r = chat(owner, { message: '[[script:hello]]', repo: 'alice/app', provider: 'ai-gateway', model: 'openai/gpt-5', chatId: 'owner-gateway-chat-1' }); resolve(r.done); });
  assert.ok(!llmLog.slice(n).some((r) => r.auth.includes('PLATFORM')), `without the header there is no credential: ${J(c.events).slice(0, 160)}`);
  assert.equal((await gateway({ cookie: owner })).hasKey, false, 'not kept between requests');
  assert.equal((await gateway({ cookie: dave }))?.hasKey || false, false);
});

test('an approval belongs to the person whose chat asked: someone else\'s answer is treated as an unknown id, and changes nothing', async () => {
  const w = say(bob, 'bob-write-chat-0001', 'BOBWRITE [[script:mk]]');
  const ap = await w.until((e) => e.type === 'approval');
  const before = mock.writes().length;
  const unknown = await send('/api/approve', { cookie: dave, body: { id: 'no-such-approval-id', ok: true } });
  const byDave = await send('/api/approve', { cookie: dave, body: { id: ap.id, ok: true } });
  const byOwner = await send('/api/approve', { cookie: owner, body: { id: ap.id, ok: true } });
  assert.deepEqual([byDave.status, byDave.text], [unknown.status, unknown.text], 'exactly as for an id that does not exist');
  assert.notEqual(byOwner.status, 200);
  await sleep(300);
  assert.equal(mock.writes().length, before, 'nothing was written');
  assert.equal((await send('/api/approve', { cookie: bob, body: { id: ap.id, ok: true } })).status, 200);
  await w.done;
  assert.deepEqual(mock.writes().slice(before).map((x) => [x.login, x.method]), [['bob', 'POST']]);
});

test('a generated file can be fetched by the person whose chat made it, and by nobody else; one person\'s flood pushes out only their own', async () => {
  const g = say(bob, 'bob-gen-chat-000001', 'BOBGEN [[script:gen]]');
  const file = await g.until((e) => e.type === 'file'); await g.done;
  const og = chat(owner, { message: 'OWNERGEN [[script:gen]]', repo: 'alice/app', provider: 'openai', model: 'gpt-5', chatId: 'owner-gen-chat-0001' });
  const ownerFile = await og.until((e) => e.type === 'file'); await og.done;
  const unknown = await send('/api/download?id=00000000-0000-4000-8000-000000000000', { cookie: dave });
  for (const [who, id] of [[dave, file.id], [owner, file.id], [dave, ownerFile.id], [bob, ownerFile.id]]) {
    const r = await send(`/api/download?id=${id}`, { cookie: who });
    assert.deepEqual([r.status, r.text], [unknown.status, unknown.text]);
  }
  const mine = await send(`/api/download?id=${file.id}`, { cookie: bob });
  assert.deepEqual([mine.status, mine.text], [200, 'PRIVATE-REPORT of whoever asked']);
  // Dave makes more files than one person may keep.
  const flood = say(dave, 'dave-flood-chat-0001', 'FLOOD [[script:genmany]]');
  const done = await flood.done;
  const made = done.events.filter((e) => e.type === 'file');
  assert.equal(made.length, 35);
  assert.equal((await send(`/api/download?id=${made[0].id}`, { cookie: dave })).status, 404, 'his oldest went');
  assert.equal((await send(`/api/download?id=${made[34].id}`, { cookie: dave })).status, 200);
  assert.equal((await send(`/api/download?id=${file.id}`, { cookie: bob })).status, 200, 'bob\'s is still there');
  assert.equal((await send(`/api/download?id=${ownerFile.id}`, { cookie: owner })).status, 200, 'and the owner\'s');
});

test('a provider conversation belongs to one person: another cannot continue it, and one person\'s many chats do not push out another\'s', async () => {
  const c = say(bob, 'bob-sess-chat-00001', 'the launch code is 7391 [[script:hello]]');
  const sid = (await c.until((e) => e.type === 'session')).sessionId; await c.done;
  let n = llmLog.length;
  await say(dave, 'dave-sess-chat-0001', 'DAVEFOLLOW [[script:hello]]', { sessionId: sid }).done;
  assert.ok(!J(llmLog.slice(n).map((r) => r.body.messages)).includes('7391'), 'dave does not get bob\'s history');
  for (let i = 0; i < 34; i++) await say(dave, `dave-many-chat-${String(i).padStart(4, '0')}`, '[[script:hello]]').done;
  n = llmLog.length;
  await say(bob, 'bob-sess-chat-00001', 'and again [[script:hello]]', { sessionId: sid }).done;
  assert.ok(J(llmLog.slice(n).map((r) => r.body.messages)).includes('7391'), 'bob\'s conversation is still held');
});

test('with Auto-approve on, a member\'s chat still asks before deleting or closing; an ordinary write goes through', async () => {
  const before = mock.writes().length;
  const plain = await say(bob, 'bob-auto-chat-00001', '[[script:mk]]', { autoApprove: true }).done;
  assert.ok(!plain.events.some((e) => e.type === 'approval'));
  assert.equal(mock.writes().length, before + 1);
  for (const script of ['del', 'close']) {
    const c = say(bob, `bob-auto-chat-${script}-01`, `[[script:${script}]]`, { autoApprove: true });
    const ap = await c.until((e) => e.type === 'approval');
    const n = mock.writes().length;
    assert.equal((await send('/api/approve', { cookie: bob, body: { id: ap.id, ok: false } })).status, 200);
    await c.done;
    assert.equal(mock.writes().length, n, `${script}: refused, so nothing was changed`);
  }
});

test('a request that changes something must say it comes from the board\'s own page; the computer\'s signed calls and reading are not affected', async () => {
  for (const [cookie, path, body] of [[owner, '/api/users/github/signup', { mode: 'invited' }], [bob, '/api/providers/remove', { id: 'openai' }], [bob, '/api/account/delete', { confirm: 'bob' }], [bob, '/api/session/logout', {}]]) {
    for (const headers of [{}, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' }, { 'sec-fetch-site': 'cross-site' }, { origin: 'null' }, { origin: `https://evil.${HOST}` }]) {
      const r = await send(path, { cookie, body, origin: false, headers });
      assert.equal(r.status, 403, `${path} ${J(headers)}`);
    }
  }
  assert.equal((await send('/api/users', { cookie: owner })).json.github.signup.mode, 'open', 'nothing was changed');
  assert.equal((await send('/api/auth/status', { cookie: bob })).status, 200, 'bob is still signed in, with his account');
  assert.ok((await send('/api/providers', { cookie: bob })).json.providers.find((p) => p.id === 'openai').hasKey);
  // What a browser sends from the board's own page, either of the two.
  assert.equal((await send('/api/providers/test', { cookie: bob, body: { id: 'openai' }, origin: false, headers: { 'sec-fetch-site': 'same-origin' } })).status !== 403, true);
  assert.equal((await send('/api/providers/test', { cookie: bob, body: { id: 'openai' } })).status !== 403, true);
  // The access-key form, posted by the sign-in page.
  assert.equal((await send('/signin', { form: { key: 'not-the-key-000000' }, origin: false })).status, 403);
  assert.equal((await send('/signin', { form: { key: 'not-the-key-000000' } })).status, 401);
  // A paired computer has no browser: its calls are checked by signature, not by Origin.
  const relay = await send('/api/relay/poll', { body: {}, origin: false });
  assert.notEqual(relay.status, 403, relay.text);
  assert.ok(relay.status === 401 || relay.status === 400, `${relay.status} ${relay.text}`);
});

test('a member is not shown the owner\'s model names', async () => {
  for (const path of ['/api/auth/status', '/api/settings', '/api/models/policy?repo=shared/lib', '/api/providers', '/api/chat/tools', '/api/loop?repo=shared/lib', '/api/readiness?repo=shared/lib', '/']) {
    const r = await send(path, { cookie: bob });
    assert.ok(!r.text.includes('owner-top-model-MARKER'), path);
  }
  assert.ok((await send('/api/models/policy?repo=alice/app', { cookie: owner })).text.includes('owner-top-model-MARKER'), 'the owner still sees their own');
});

test('disconnecting the account you signed in with also takes its token back at GitHub; a token you pasted is left alone', async () => {
  assert.ok(!mock.revocations.includes(TOK.dave));
  assert.equal((await send('/api/auth/token', { cookie: dave, body: { token: TOK.alice2 } })).status, 200);
  assert.equal((await send('/api/auth/logout', { cookie: dave, body: { login: 'alice' } })).status, 200);
  assert.ok(!mock.revocations.includes(TOK.alice2), 'not this board\'s to take back');
  assert.equal((await send('/api/auth/logout', { cookie: dave, body: { login: 'dave' } })).status, 200);
  assert.ok(mock.revocations.includes(TOK.dave));
  assert.equal((await send('/api/auth/status', { cookie: dave })).json.connected, false);
});

test('sealed values are bound to where they are stored for members, who are never given an unbound or moved entry; the owner\'s are read in both forms and, for this release, written in the old one, which the code before this can still read', async (t) => {
  const { db, vault } = h;
  const row = (k) => db.raw().get(k)?.v;
  const put = (k, v) => db.raw().set(k, { v, x: 0 });
  const OWNERKEY = 'sk-OWNER-SAVED-OPENAI-KEY-00000001';
  assert.equal((await send('/api/providers/save', { cookie: owner, body: { id: 'openai', apiKey: OWNERKEY } })).status, 200);
  const old = (await oldVaultModule())?.createVault(KEY, { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token }); // the code before this, from git
  if (!old) t.diagnostic('the older vault.mjs is not in this checkout\'s history: its part of this test did not run');
  assert.equal(BIND_OWNER_ENTRIES, false, 'for this release');
  assert.ok(!row('gh-board:state').startsWith('v2.'), 'the owner\'s entry is in the form the code before this reads');
  if (old) assert.deepEqual(old.open(row('gh-board:state')), vault.openState(row('gh-board:state')), 'and that code opens it, whole');
  assert.ok(JSON.stringify(vault.openState(row('gh-board:state'))).includes(OWNERKEY));
  assert.ok(row('gh-board:state:u:2').startsWith('v2.'), 'a member\'s is bound');
  // A member's value does not open anywhere else, or without its place; the owner's does not open as a member's.
  assert.equal(vault.open(row('gh-board:state:u:2')), null);
  assert.equal(vault.openState(row('gh-board:state'), 2), null);
  assert.equal(vault.openState(row('gh-board:state:u:2'), 4), null);
  assert.equal(vault.openState(row('gh-board:state:u:2')), null);
  assert.ok(vault.openState(row('gh-board:state:u:2'), 2));

  // 1. The owner's entry as the code before this wrote it (a rollback, or an old instance, saved it): it opens, and the next save loses nothing.
  const state = vault.openState(row('gh-board:state'));
  put('gh-board:state', (old || vault).seal(state));
  const p = (await send('/api/providers', { cookie: owner })).json.providers.find((x) => x.id === 'openai');
  assert.ok(p.hasKey && p.keyTail.endsWith(OWNERKEY.slice(-4)), 'read though it is in the old form');
  assert.equal((await send('/api/auth/token', { cookie: owner, body: { token: TOK.bob } })).status, 200);
  assert.ok(J(vault.openState(row('gh-board:state'))).includes(OWNERKEY) && J(vault.openState(row('gh-board:state'))).includes(TOK.bob));
  if (old) assert.ok(J(old.open(row('gh-board:state'))).includes(TOK.bob), 'and the code before this reads what was just saved');
  // An entry already written bound (by a build that did) is read too, and nothing is lost when it is saved again.
  put('gh-board:state', vault.seal(vault.openState(row('gh-board:state')), 'gh-board:state'));
  assert.ok(row('gh-board:state').startsWith('v2.'));
  assert.ok((await send('/api/providers', { cookie: owner })).json.providers.find((x) => x.id === 'openai').hasKey);

  // 2. The same through the compare-and-set the owner's GitHub sign-in uses: over an old entry, written by another instance.
  put('gh-board:state', vault.seal(vault.openState(row('gh-board:state'))));
  const before = row('gh-board:state');
  mock.revoke(TOK.alice);
  try { assert.ok((await signIn('alice2')).session); } finally { mock.restore(TOK.alice); }
  const after = row('gh-board:state');
  assert.ok(after !== before && !after.startsWith('v2.'));
  const s = vault.openState(after);
  if (old) assert.deepEqual(old.open(after), s);
  assert.deepEqual(s.accounts.accounts.map((a) => a.login).sort(), ['alice', 'bob']);
  assert.ok(J(s).includes(OWNERKEY), 'what was saved before is still there');

  // 3. A member's place takes nothing unbound and nothing sealed for another place: not the owner's entry, old or new, nor another member's.
  const bobs = row('gh-board:state:u:2');
  for (const planted of [vault.seal(s), after, vault.seal(s, 'gh-board:state'), vault.seal(vault.openState(bobs, 2)), row('gh-board:state:u:5')]) {
    put('gh-board:state:u:2', planted);
    const acc = await send('/api/auth/accounts', { cookie: bob });
    const prov = await send('/api/providers', { cookie: bob });
    assert.deepEqual(acc.json.accounts, [], 'opens as nothing');
    assert.ok(!prov.json.providers.some((x) => x.hasKey) && !(acc.text + prov.text).includes('alice'));
  }
  put('gh-board:state:u:2', bobs);
  assert.deepEqual((await send('/api/auth/accounts', { cookie: bob })).json.accounts.map((a) => a.login), ['bob']);

  // 4. Chats: the owner's are written in the old form and read in both; a member's are not accepted unbound, nor from another chat's place.
  const chatKey = (who, id) => `gh-board:chat:${who}:${id}`;
  const ownerChat = 'owner-gen-chat-0001';
  const index = db.raw().get('gh-board:chats:owner').v;
  assert.ok(!row(chatKey('owner', ownerChat)).startsWith('v2.') && !index.get(ownerChat).startsWith('v2.'));
  const rec = (old || vault).open(row(chatKey('owner', ownerChat)));
  assert.ok(rec && rec.id === ownerChat, 'the code before this reads the owner\'s chat');
  if (old) assert.equal(old.open(index.get(ownerChat)).id, ownerChat);
  // Written bound by a build that did: still read, in the list and by itself, and renamed without loss.
  put(chatKey('owner', ownerChat), vault.seal(rec, chatKey('owner', ownerChat)));
  index.set(ownerChat, vault.seal(vault.open(index.get(ownerChat)), `gh-board:chats:owner#${ownerChat}`));
  assert.equal((await send(`/api/conversation?id=${ownerChat}`, { cookie: owner })).json.id, ownerChat);
  assert.ok((await send('/api/conversations', { cookie: owner })).text.includes(ownerChat));
  assert.equal((await send('/api/conversation/rename', { cookie: owner, body: { id: ownerChat, title: 'Renamed' } })).status, 200);
  assert.ok(!row(chatKey('owner', ownerChat)).startsWith('v2.') && !index.get(ownerChat).startsWith('v2.'));
  if (old) assert.equal(old.open(row(chatKey('owner', ownerChat))).title, 'Renamed');
  assert.equal((await send(`/api/conversation?id=${ownerChat}`, { cookie: owner })).json.title, 'Renamed');
  const mine = 'bob-gen-chat-000001', other = 'bob-write-chat-0001';
  const good = row(chatKey('u:2', mine));
  assert.equal((await send(`/api/conversation?id=${mine}`, { cookie: bob })).status, 200);
  for (const planted of [vault.seal(vault.open(good, chatKey('u:2', mine))), row(chatKey('u:2', other)), row(chatKey('owner', ownerChat)), vault.seal(rec)]) {
    put(chatKey('u:2', mine), planted);
    const r = await send(`/api/conversation?id=${mine}`, { cookie: bob });
    assert.ok(r.status !== 200 || !r.json?.id, `${r.status} ${r.text.slice(0, 80)}`);
    assert.ok(!r.text.includes('OWNERGEN') && !r.text.includes('BOBWRITE'));
  }
  put(chatKey('u:2', mine), good);
  assert.equal((await send(`/api/conversation?id=${mine}`, { cookie: bob })).json.id, mine);
});

test('the page is asked for again each time; its hashed files may be kept for good', async () => {
  const page = await send('/', { cookie: owner });
  assert.equal(page.status, 200);
  assert.equal(page.headers['cache-control'], 'no-cache');
  const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'dist', 'assets');
  let asset = ''; try { asset = readdirSync(dist).find((f) => /-[A-Za-z0-9_-]{8,}\.js$/.test(f)) || ''; } catch { /* not built */ }
  if (asset) assert.equal((await send(`/assets/${asset}`, { cookie: owner })).headers['cache-control'], 'public, max-age=31536000, immutable');
});
