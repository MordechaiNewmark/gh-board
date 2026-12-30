// Open sign-up on the hosted board: who can join is the owner's stored choice, closed until the owner opens it; a new
// person is written to the same sealed list by id, once, however many sign-ins race; the list has a cap; the owner can
// block and unblock; a member can delete their own account, and nothing of anyone else's changes by a byte.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { boot, TOK, sleep } from './open-harness.mjs';
import { FULL } from '../github-users.mjs';

const h = await boot({ MAX_MEMBERS: '3', MEMBER_REQUESTS_PER_MINUTE: '100000', GITHUB_SIGNINS_PER_ADDRESS: '100000', PRIVACY_CONTACT: 'privacy@example.com' });
const { send, signIn, owner, db, mock, vault, hash, stored, keys } = h;
test.after(() => h.close());

const setMode = (mode, cookie = owner) => send('/api/users/github/signup', { cookie, body: { mode } });
const view = async () => (await send('/api/users', { cookie: owner })).json.github;
const ok = async (session) => (await send('/api/auth/status', { cookie: session })).status;
const BOBKEY = 'sk-BOB-OPENAI-KEY-000000000000b0b';
let bob, dave, erin;
/** What the database holds under one person's id, the mark that ended their sessions and their request counts aside. */
const about = (id) => [...db.raw().keys()].filter((k) => new RegExp(`:${id}(:|$)`).test(k) && !/^gh-board:(epoch|rl|session):/.test(k)).sort();

test('closed unless the owner opens it: unset means only people the owner adds', async () => {
  assert.deepEqual((await view()).signup, { mode: 'invited', source: 'default', default: 'invited', cap: 3, storageMb: 5, pinned: true });
  const page = await send('/');
  assert.equal(page.status, 401);
  assert.ok(!/Anyone with a GitHub account/.test(page.text));
  const refused = await signIn('bob');
  assert.deepEqual([refused.status, refused.session], [403, '']);
  assert.match(refused.text, /bob has not been added to this board/);
  assert.equal(hash('gh').size, 0);
  assert.ok(mock.revocations.includes(TOK.bob), 'the token GitHub issued is taken back');
});

test('the owner opens sign-up in Settings: the choice is stored sealed, applies at once, and the sign-in page says what joining means', async () => {
  for (const mode of ['', 'everyone', 'OPEN ', null, 1]) assert.equal((await setMode(mode)).status, 400, String(mode));
  const r = await setMode('open');
  assert.deepEqual([r.status, r.json.signup.mode, r.json.signup.source], [200, 'open', 'saved']);
  const sealed = hash('gh-door').get('signup');
  assert.ok(!/open/.test(sealed), 'not readable in the database');
  assert.equal(vault.open(sealed).mode, 'open');
  const page = (await send('/')).text;
  assert.match(page, /Anyone with a GitHub account can join\./);
  assert.match(page, /read and write access to your repositories, private ones included/);
  assert.match(page, /stored encrypted, apart from everyone else's/);
  assert.match(page, /href="\/privacy"/);
  assert.ok(!/alice/i.test(page), 'the owner is not named');
});

test('a stranger joins at their first sign-in: recorded by id as having joined by themselves, with their own GitHub account and nothing of the owner\'s', async () => {
  const r = await signIn('bob');
  assert.equal(r.status, 200);
  bob = r.session;
  assert.ok(bob);
  const entry = vault.open(hash('gh').get('2'));
  assert.deepEqual({ ...entry, addedAt: 0 }, { t: 'github', id: 2, login: 'bob', avatar: 'https://avatars.githubusercontent.com/u/2?v=4', addedAt: 0, by: 'self' });
  assert.ok(Math.abs(Date.parse(entry.addedAt) - Date.now()) < 60_000 || Math.abs(entry.addedAt - Date.now()) < 60_000, 'with the date');
  const people = (await view()).people;
  assert.deepEqual(people.map((p) => [p.id, p.login, p.self]), [[2, 'bob', true]]);
  const s = (await send('/api/auth/status', { cookie: bob })).json;
  assert.deepEqual([s.member, s.connected, s.login, s.me, s.uid, s.runningChats], [true, true, 'bob', 'bob', '2', 2]);
  assert.ok(JSON.stringify(stored(2)).includes(TOK.bob) && !JSON.stringify(stored(2)).includes(TOK.alice));
  // A member can neither see the list nor change who can join.
  assert.equal((await send('/api/users', { cookie: bob })).status, 403);
  assert.equal((await setMode('invited', bob)).status, 403);
  assert.equal((await view()).signup.mode, 'open');
});

test('each request of a member asks the list about that one person: one field, never the whole list, and a known number of commands', async () => {
  await send('/api/repos', { cookie: bob }); // warm: the state is restored, the session touched
  const seen = db.record();
  const before = db.commands();
  assert.equal((await send('/api/repos', { cookie: bob })).status, 200);
  const cost = db.commands() - before;
  db.record(false);
  const onList = seen.filter((c) => c.includes('gh-board:gh:users'));
  assert.deepEqual(onList, ['["HMGET","gh-board:gh:users","2"]']);
  assert.ok(!seen.some((c) => /HVALS|HGETALL|HKEYS|HLEN/.test(c)), seen.join());
  assert.ok(cost >= 5 && cost <= 6, `commands for one request of a member: ${cost} (${seen.map((c) => JSON.parse(c)[0]).join(' ')})`);
  console.log(`# one request of a member: ${cost} database commands: ${seen.map((c) => JSON.parse(c)[0]).join(' ')}`);
});

test('sign-ins at the same moment lose nobody and write each person once', async () => {
  const got = await Promise.all([signIn('dave'), signIn('dave'), signIn('erin'), signIn('bob')]);
  assert.deepEqual(got.map((r) => r.status), [200, 200, 200, 200]);
  for (const r of got) assert.equal(await ok(r.session), 200);
  [dave, , erin] = got.map((r) => r.session);
  assert.deepEqual([...hash('gh').keys()].sort(), ['2', '4', '5']);
  assert.deepEqual((await view()).people.map((p) => [p.login, p.self]).sort(), [['bob', true], ['dave', true], ['erin', true]]);
  assert.ok(JSON.stringify(stored(4)).includes(TOK.dave) && JSON.stringify(stored(5)).includes(TOK.erin));
});

test('the list has a cap: the next person is told the board is full and nothing is kept; the owner can still add', async () => {
  const before = db.dump();
  const full = await signIn('carol');
  assert.deepEqual([full.status, full.session], [403, '']);
  assert.ok(full.text.includes(FULL.replace(/'/g, '&#39;')) || full.text.includes(FULL), full.text.slice(-600));
  assert.equal(hash('gh').size, 3);
  assert.equal(stored(3), null);
  assert.ok(!existsSync(join(h.data, '.users', '3')));
  assert.ok(mock.revocations.includes(TOK.carol));
  assert.deepEqual(about(3), []);
  assert.equal(JSON.parse(before).filter(([k]) => !/session|rl:|tries/.test(k)).length, JSON.parse(db.dump()).filter(([k]) => !/session|rl:|tries/.test(k)).length);
  const added = await send('/api/users/github/add', { cookie: owner, body: { login: 'carol-work' } });
  assert.equal(added.status, 200, added.text);
  assert.equal(hash('gh').size, 4);
  assert.ok(!(await view()).people.find((p) => p.id === 3).self, 'added by the owner');
  assert.equal((await send('/api/users/github/remove', { cookie: owner, body: { id: 3 } })).status, 200);
});

test('removing someone while sign-up is open: their data goes, and they may join again, empty', async () => {
  assert.equal((await send('/api/providers/save', { cookie: bob, body: { id: 'openai', apiKey: BOBKEY } })).status, 200);
  assert.ok(JSON.stringify(stored(2)).includes(BOBKEY));
  assert.equal((await send('/api/users/github/remove', { cookie: owner, body: { id: 2 } })).status, 200);
  assert.equal(await ok(bob), 401);
  assert.equal(stored(2), null);
  bob = (await signIn('bob')).session;
  assert.equal(await ok(bob), 200);
  const openai = (await send('/api/providers', { cookie: bob })).json.providers.find((p) => p.id === 'openai');
  assert.ok(!openai.hasKey, 'starts empty');
});

test('blocking: access ends on the next request, their data is deleted, only the id and name are kept, and they cannot join or be added again', async () => {
  for (const body of [{ id: 1 }, { login: 'alice' }, { login: 'Alice' }, {}, { id: 'x' }, { login: 'acme' }]) assert.equal((await send('/api/users/github/block', { cookie: owner, body })).status, 400, JSON.stringify(body));
  assert.equal((await view()).blocked.length, 0);
  const r = await send('/api/users/github/block', { cookie: owner, body: { id: 4 } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.person.id, r.json.person.login], [4, 'dave']);
  assert.equal(await ok(dave), 401);
  assert.ok(!hash('gh').has('4'));
  const note = vault.open(hash('gh-door').get('4'));
  assert.deepEqual(Object.keys(note).sort(), ['at', 'id', 'login', 't']);
  assert.deepEqual([note.t, note.id, note.login], ['blocked', 4, 'dave']);
  assert.equal(stored(4), null);
  assert.deepEqual(about(4), []);
  assert.ok(!existsSync(join(h.data, '.users', '4')));
  assert.ok(mock.grants.includes(TOK.dave), 'GitHub is asked to cancel what they gave the board');
  const again = await signIn('dave');
  assert.deepEqual([again.status, again.session], [403, '']);
  assert.match(again.text, /This account cannot use this board\./);
  assert.ok(!hash('gh').has('4'));
  const add = await send('/api/users/github/add', { cookie: owner, body: { login: 'dave' } });
  assert.equal(add.status, 400);
  assert.match(add.json.error, /blocked on this board\. Unblock them first/);
  // By username, someone who never came.
  const byName = await send('/api/users/github/block', { cookie: owner, body: { login: 'Carol-Work' } });
  assert.deepEqual([byName.status, byName.json.person.id], [200, 3]);
  assert.equal((await signIn('carol')).status, 403);
  assert.deepEqual((await view()).blocked.map((b) => [b.id, b.login]), [[4, 'dave'], [3, 'carol-work']]);
  assert.equal((await send('/api/users/github/block', { cookie: bob, body: { id: 5 } })).status, 403, 'not for members');
});

test('unblocking lets them join again; the note is gone', async () => {
  assert.equal((await send('/api/users/github/unblock', { cookie: owner, body: { id: 4 } })).status, 200);
  assert.ok(!hash('gh-door').has('4'));
  dave = (await signIn('dave')).session;
  assert.equal(await ok(dave), 200);
  assert.deepEqual((await view()).blocked.map((b) => b.id), [3]);
});

test('a block racing a sign-in: whichever comes first, the person ends up out, with nothing stored', async () => {
  for (let round = 0; round < 6; round++) {
    await send('/api/users/github/unblock', { cookie: owner, body: { id: 5 } });
    if (round % 2) await send('/api/users/github/remove', { cookie: owner, body: { id: 5 } }).catch(() => {});
    const [signed, blocked] = await Promise.all([signIn('erin'), sleep(round * 4).then(() => send('/api/users/github/block', { cookie: owner, body: { login: 'erin' } }))]);
    assert.equal(blocked.status, 200, blocked.text);
    for (const s of [signed.session, erin].filter(Boolean)) assert.equal(await ok(s), 401, `round ${round}`);
    assert.ok(!hash('gh').has('5'), `round ${round}`);
    assert.equal(stored(5), null, `round ${round}`);
    assert.ok(!existsSync(join(h.data, '.users', '5')), `round ${round}`);
  }
});

test('blocked while a reply is being written: the reply stops and what it would have saved is gone', async () => {
  await send('/api/users/github/unblock', { cookie: owner, body: { id: 5 } });
  erin = (await signIn('erin')).session;
  assert.equal((await send('/api/providers/save', { cookie: erin, body: { id: 'openai', apiKey: 'sk-ERIN-OPENAI-KEY-00000000000erin' } })).status, 200);
  const c = h.chat(erin, { message: 'ERIN WORDS [[script:slow]]', repo: 'open/thing', provider: 'openai', model: 'gpt-5', chatId: 'erin-chat-running-01' });
  await sleep(400); // the reply has started
  assert.equal((await send('/api/users/github/block', { cookie: owner, body: { id: 5 } })).status, 200);
  assert.ok(c.events.some((e) => e.type === 'delta'), `the reply was being written: ${JSON.stringify(c.events).slice(0, 200)}`);
  const end = await Promise.race([c.done, sleep(8000).then(() => 'still running')]);
  assert.notEqual(end, 'still running');
  await sleep(300);
  assert.equal(await ok(erin), 401);
  assert.equal(stored(5), null);
  assert.deepEqual(about(5), [], 'no chat, no state');
  assert.ok(!db.dump().includes('ERIN WORDS'));
  assert.ok(!existsSync(join(h.data, '.users', '5')));
});

test('closing sign-up keeps the people who joined and stops new ones; a choice that cannot be read, or a database that is down, is closed', async () => {
  await send('/api/users/github/unblock', { cookie: owner, body: { id: 3 } });
  const r = await setMode('invited');
  assert.deepEqual([r.json.signup.mode, r.json.signup.source], ['invited', 'saved']);
  assert.equal(await ok(bob), 200);
  assert.equal(await ok(dave), 200);
  const no = await signIn('carol');
  assert.deepEqual([no.status, no.session], [403, '']);
  assert.match(no.text, /carol-work has not been added to this board/);
  assert.ok(!/Anyone with a GitHub account/.test((await send('/')).text));
  // Open again, then the stored choice is damaged.
  await setMode('open');
  const good = hash('gh-door').get('signup');
  for (const bad of ['garbage', vault.seal({ t: 'signup', mode: 'everyone' }), vault.seal({ t: 'blocked', id: 3, login: 'x', at: 1 }), hash('gh').get('2')]) {
    hash('gh-door').set('signup', bad);
    const tried = await signIn('carol');
    assert.deepEqual([tried.status, tried.session], [403, ''], bad.slice(0, 12));
    assert.deepEqual([(await view()).signup.mode, (await view()).signup.source], ['invited', 'unreadable']);
    assert.equal(await ok(bob), 200, 'those on the list stay');
  }
  hash('gh-door').set('signup', good);
  db.fail(true);
  try { const down = await signIn('carol'); assert.equal(down.session, ''); assert.ok(down.status >= 400); } finally { db.fail(false); }
  assert.ok(!hash('gh').has('3'));
});

test('delete my account: everything of theirs goes, they are signed out, GitHub is asked to cancel the access, and nobody else\'s data changes by a byte', async () => {
  assert.equal((await send('/api/providers/save', { cookie: bob, body: { id: 'openai', apiKey: BOBKEY } })).status, 200);
  assert.equal((await send('/api/providers/save', { cookie: dave, body: { id: 'openai', apiKey: 'sk-DAVE-OPENAI-KEY-0000000000dave' } })).status, 200);
  for (const [who, id] of [[bob, 'bob-chat-0000000001'], [dave, 'dave-chat-000000001'], [owner, 'owner-chat-00000001']]) {
    const done = await h.chat(who, { message: `words of ${id} [[script:hello]]`, repo: 'open/thing', provider: who === owner ? 'ai-gateway' : 'openai', model: who === owner ? 'openai/gpt-5' : 'gpt-5', chatId: id }).done;
    assert.equal(done.status, 200, JSON.stringify(done.events).slice(0, 300));
  }
  const second = (await signIn('bob')).session; // signed in on another browser too
  assert.ok(about(2).length >= 3, about(2).join());
  assert.deepEqual((await send('/api/account', { cookie: bob })).json, { member: true, name: 'bob', kind: 'github', rejoin: true, hosted: true });
  assert.deepEqual((await send('/api/account', { cookie: owner })).json, { member: false });
  assert.equal((await send('/api/account/delete', { cookie: owner, body: { confirm: 'alice' } })).status, 400, 'the owner has no such thing');
  for (const confirm of [undefined, '', 'yes', 'dave', 'bo', ['bob']]) assert.equal((await send('/api/account/delete', { cookie: bob, body: { confirm } })).status, 400, String(confirm));
  assert.equal((await send('/api/account/delete', { cookie: bob, body: { confirm: 'bob' }, origin: 'https://evil.example' })).status, 403, 'another site cannot ask for them');
  assert.equal(await ok(bob), 200);

  const before = h.others(2);
  const daveFiles = existsSync(join(h.data, '.users', '4'));
  const r = await send('/api/account/delete', { cookie: bob, body: { confirm: ' Bob ' } });
  assert.equal(r.status, 200, r.text);
  assert.match(String(r.headers['set-cookie']), /ghbs=;.*Max-Age=0/);
  assert.equal(await ok(bob), 401);
  assert.equal(await ok(second), 401);
  assert.ok(!hash('gh').has('2'));
  assert.equal(stored(2), null);
  assert.deepEqual(about(2), []);
  assert.ok(!db.dump().includes('words of bob-chat'));
  assert.ok(!existsSync(join(h.data, '.users', '2')));
  assert.ok(mock.grants.includes(TOK.bob));
  assert.equal(h.others(2), before, 'everything else in the database is exactly as it was');
  assert.equal(existsSync(join(h.data, '.users', '4')), daveFiles);
  assert.equal(await ok(dave), 200);
  assert.ok((await send('/api/conversations', { cookie: dave })).text.includes('dave-chat-000000001'));
  assert.ok((await send('/api/conversations', { cookie: owner })).text.includes('owner-chat-00000001'));
  // Sign-up is open, so they can come back, as a new person.
  bob = (await signIn('bob')).session;
  assert.equal(await ok(bob), 200);
  assert.deepEqual((await send('/api/conversations', { cookie: bob })).json.conversations ?? (await send('/api/conversations', { cookie: bob })).json, []);
  assert.ok(!(await send('/api/providers', { cookie: bob })).json.providers.find((p) => p.id === 'openai').hasKey);
});

test('/privacy is public, has no script, does not name the owner, and says what the code does with this board\'s own numbers', async () => {
  const p = await send('/privacy');
  assert.equal(p.status, 200);
  assert.match(p.headers['content-type'], /text\/html/);
  assert.ok(!/<script/i.test(p.text));
  assert.ok(!/alice/i.test(p.text));
  for (const text of ['What this board stores', 'Delete my account', 'your newest 300 chats', 'at most 5 MB', 'after 12 hours without use', 'encrypted before they are written', 'github.com/settings/applications', 'href="mailto:privacy@example.com"', 'counts sign-ins from that network address for 15 minutes']) assert.ok(p.text.includes(text), text);
  assert.equal((await send('/privacy', { cookie: bob })).status, 200);
});

test('a race for the last places, the same people signing in twice at once: each is in or is told the board is full, never that they were not added or that the list could not be read', async () => {
  for (const id of [2, 3, 4, 5]) { await send('/api/users/github/unblock', { cookie: owner, body: { id } }); await send('/api/users/github/remove', { cookie: owner, body: { id } }); }
  assert.equal((await send('/api/users/github/signup', { cookie: owner, body: { mode: 'open' } })).status, 200);
  assert.equal((await send('/api/users/github/add', { cookie: owner, body: { login: 'bob' } })).status, 200);
  const said = new Set();
  try {
    for (let round = 0; round < 5; round++) {
      db.slow(/gh-board:gh:users/, 5 + round * 6);
      const got = await Promise.all(['dave', 'erin', 'carol', 'dave', 'erin', 'carol'].map((n, j) => sleep(j * round * 3).then(() => signIn(n))));
      assert.ok(hash('gh').size <= 3, `round ${round}: ${hash('gh').size} on the list`);
      for (const r of got) {
        if (r.session) { assert.equal(r.status, 200); continue; }
        said.add(`${r.status} ${r.text.includes(FULL) ? 'full' : (r.text.match(/role="alert">.*?<span>([^<]*)/s)?.[1] || r.text.slice(0, 300))}`);
      }
      db.slow(null);
      for (const id of [3, 4, 5]) await send('/api/users/github/remove', { cookie: owner, body: { id } });
    }
  } finally { db.slow(null); }
  assert.deepEqual([...said], ['403 full']);
});
