// The parts open sign-up is made of, each on its own: the list and the door (github-users.mjs) on the file store and
// on the database with two server instances at once; the limits (limits.mjs) in memory and in the database; and the
// size cap of a member's saved chats (conversations.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGithubUsers, signupDefault, memberCap, MAX_MEMBERS } from '../github-users.mjs';
import { fileUsers, redisUsers } from '../passwords.mjs';
import { createVault } from '../vault.mjs';
import { createLimits, memoryCounters, redisCounters, readLimits, wait, DEFAULTS, SIGNIN_WINDOW_S } from '../limits.mjs';
import { createConversations, fileConversations, vaultConversations } from '../conversations.mjs';
import { startRedis } from './mock-redis.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ghb-ou-'));
const db = await startRedis();
test.after(async () => { await db.close(); rmSync(dir, { recursive: true, force: true }); });
const WORLD = { bob: { id: 2, login: 'bob', type: 'User' }, carol: { id: 3, login: 'carol', type: 'User' }, acme: { id: 90, login: 'acme', type: 'Organization' } };
const rules = { lookup: async (login) => WORLD[login.toLowerCase()] || null, isOwner: (u) => String(u.login).toLowerCase() === 'alice', isBlocked: () => false };
let n = 0;
/** Two "server instances" over one store: each its own object, as two processes would have. */
const STORES = {
  file: (o = {}) => {
    const [list, door] = [join(dir, `list-${++n}.json`), join(dir, `door-${n}.json`)];
    const make = () => createGithubUsers({ store: fileUsers(list, Date.now, 'unreadable'), door: fileUsers(door, Date.now, 'unreadable'), ...rules, ...o });
    return { a: make(), b: make(), damage: () => writeFileSync(door, '{ not json') };
  },
  database: (o = {}) => {
    const vault = createVault(`unit-test-access-key-0123456789-${++n}`, { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
    const cmd = (a) => vault.command(a);
    const make = () => createGithubUsers({ store: redisUsers(cmd, `gh${n}`), door: redisUsers(cmd, `door${n}`), seal: vault.seal, open: vault.open, ...rules, ...o });
    const name = `gh-board:door${n}:users`;
    return { a: make(), b: make(), damage: () => db.raw().get(name).v.set('signup', 'garbage') };
  },
};
const person = (i) => ({ id: 1000 + i, login: `user-${i}` });

for (const [kind, store] of Object.entries(STORES)) {
  test(`${kind}: someone the owner added counts as arrived only after signing in, and never after being removed`, async () => {
    const { a, b } = store({ mode: 'open' });
    const here = async () => [...await b.arrivals()].sort();
    await a.arrived(2); assert.deepEqual(await here(), [], 'not on the list: nothing is kept');
    await a.add('bob'); await a.add('carol'); assert.deepEqual(await here(), []);
    await a.arrived(2); await b.arrived(2); assert.deepEqual(await here(), [2]);
    assert.deepEqual(await b.blocked(), [], 'the note is not a blocked person');
    assert.equal((await b.gate(2)).blocked, false);
    await a.add('bob'); assert.deepEqual(await here(), [2], 'adding them again changes nothing');
    await a.remove(2); assert.deepEqual(await here(), []);
    await a.add('bob'); assert.deepEqual(await here(), [], 'invited afresh');
    await a.arrived(2); await a.block({ id: 2 }); assert.deepEqual(await here(), []);
    await a.join({ id: 1001, login: 'user-1' }); await a.arrived(1001); assert.deepEqual(await here(), [], 'joined by themselves: shown by that already');
    for (const id of ['2', null, 0, 'signup']) await a.arrived(id);
    assert.deepEqual(await here(), []);
  });

  test(`${kind}: who can join is GITHUB_SIGNUP until the owner chooses; then the stored choice, on every instance at once; unreadable is closed`, async () => {
    const closed = store();
    assert.deepEqual(await closed.a.signup(), { mode: 'invited', source: 'default' });
    const { a, b, damage } = store({ mode: 'open' });
    assert.deepEqual(await b.signup(), { mode: 'open', source: 'default' });
    assert.deepEqual(await a.setSignup('invited'), { mode: 'invited', source: 'saved' });
    assert.deepEqual(await b.signup(), { mode: 'invited', source: 'saved' }, 'the other instance reads it at once');
    assert.deepEqual(await b.gate(2), { mode: 'invited', blocked: false });
    await b.setSignup('open');
    assert.deepEqual(await a.gate(2), { mode: 'open', blocked: false });
    for (const bad of ['', 'everyone', null, undefined, 'OPEN', {}]) await assert.rejects(a.setSignup(bad), /Choose who can join/);
    damage();
    if (kind === 'file') { await assert.rejects(a.signup(), 'a damaged file cannot be read, and the caller keeps the door shut'); await assert.rejects(b.gate(2)); }
    else assert.deepEqual(await a.signup(), { mode: 'invited', source: 'unreadable' });
  });

  test(`${kind}: joining writes each person once, and two instances at once lose nobody`, async () => {
    const { a, b } = store({ mode: 'open', cap: 50 });
    const first = await a.join({ id: 2, login: 'bob' });
    assert.deepEqual([first.joined, first.person.self, first.person.login], [true, true, 'bob']);
    const again = await b.join({ id: 2, login: 'bob-renamed' });
    assert.deepEqual([again.joined, again.person.login, again.person.addedAt], [false, 'bob', first.person.addedAt], 'the first entry stands');
    const made = await Promise.all(Array.from({ length: 30 }, (_, i) => (i % 2 ? a : b).join(person(i % 20)))); // 20 people, ten of them twice
    assert.equal(made.filter((m) => m.joined).length, 20);
    assert.equal((await a.list()).length, 21);
    assert.equal(await b.count(), 21);
    for (let i = 0; i < 20; i++) assert.equal((await a.has(1000 + i)).login, `user-${i}`);
    assert.deepEqual([...(await b.which([2, 1003, 77, 'x', 1019]))].sort(), [1003, 1019, 2]);
    for (const bad of [{ id: 0, login: 'x' }, { id: 5 }, { id: '5', login: 'x' }, { id: 5, login: 'a b' }, null]) await assert.rejects(a.join(bad));
  });

  test(`${kind}: the cap holds when many arrive together on two instances; the owner can still add`, async () => {
    const { a, b } = store({ mode: 'open', cap: 5 });
    const made = await Promise.all(Array.from({ length: 16 }, (_, i) => (i % 2 ? a : b).join(person(i))));
    const count = await a.count();
    assert.ok(count <= 5, `${count} on the list`);
    assert.equal(made.filter((m) => m.joined).length, count);
    assert.equal(made.filter((m) => m.full).length, 16 - count);
    while ((await a.count()) < 5) assert.ok((await a.join(person(100 + (await a.count())))).joined); // those who stepped back left room
    assert.deepEqual(await b.join(person(50)), { full: true });
    assert.equal((await a.add('bob')).user?.login ?? (await a.has(2)).login, 'bob');
    assert.equal(await a.count(), 6);
  });

  test(`${kind}: a block keeps only the id and the name, takes the person off the list, and stops joining and adding until unblocked`, async () => {
    const { a, b } = store({ mode: 'open' });
    await a.join({ id: 2, login: 'bob' });
    for (const bad of [{}, { id: 9 }, { id: 'x' }, { login: 'alice' }, { login: 'acme' }, { login: 'nobody-here' }, { login: 'a b' }]) await assert.rejects(a.block(bad), JSON.stringify(bad));
    const blocked = await b.block({ id: 2 });
    assert.deepEqual([blocked.person.id, blocked.person.login], [2, 'bob']);
    assert.equal(await a.has(2), null);
    assert.deepEqual(await a.gate(2), { mode: 'open', blocked: true });
    assert.deepEqual((await a.blocked()).map((p) => [p.id, p.login]), [[2, 'bob']]);
    await assert.rejects(a.add('bob'), /bob is blocked on this board\. Unblock them first/);
    assert.equal((await b.block({ login: 'Carol' })).person.id, 3, 'by username, someone who never came');
    assert.equal((await b.block({ id: 2 })).person.blockedAt, blocked.person.blockedAt, 'again: the same note');
    assert.equal(await a.unblock('2'), 2);
    assert.deepEqual(await b.gate(2), { mode: 'open', blocked: false });
    assert.ok((await b.join({ id: 2, login: 'bob' })).joined);
    await assert.rejects(a.unblock('x'));
  });

  test(`${kind}: a block and a join at the same moment: the join's own second look finds the note`, async () => {
    for (let round = 0; round < 12; round++) {
      const { a, b } = store({ mode: 'open' });
      await a.join({ id: 3, login: 'carol' }); // so the block finds them on the list by id in half the rounds
      if (round % 2) await a.remove(3);
      // What the server does at a sign-in: join, then look at the door again and step back if blocked.
      const signIn = async () => {
        if ((await b.gate(3)).blocked) return 'refused';
        const made = await b.join({ id: 3, login: 'carol' });
        if (made.joined && (await b.gate(3)).blocked) { await b.remove(3); return 'stepped back'; }
        return made.joined ? 'joined' : 'was there';
      };
      const [how] = await Promise.all([signIn(), new Promise((r) => setTimeout(r, round % 4)).then(() => a.block(round % 2 ? { login: 'carol' } : { id: 3 }))]);
      assert.equal(await a.has(3), null, `round ${round}: ${how}`);
      assert.deepEqual((await a.gate(3)).blocked, true);
    }
  });
}

test('GITHUB_SIGNUP and MAX_MEMBERS: unset is closed and 20; anything else is closed, with a warning', () => {
  const warned = [];
  const warn = (m) => warned.push(m);
  assert.equal(signupDefault({}, warn), 'invited');
  assert.equal(signupDefault({ GITHUB_SIGNUP: ' Open ' }, warn), 'open');
  assert.equal(signupDefault({ GITHUB_SIGNUP: 'invited' }, warn), 'invited');
  assert.equal(warned.length, 0);
  for (const v of ['yes', 'true', '1', 'public', 'opened']) assert.equal(signupDefault({ GITHUB_SIGNUP: v }, warn), 'invited', v);
  assert.equal(warned.length, 5);
  assert.match(warned[0], /GITHUB_SIGNUP: "yes" is not a choice/);
  assert.equal(memberCap({}, warn), MAX_MEMBERS);
  assert.equal(MAX_MEMBERS, 20);
  assert.equal(memberCap({ MAX_MEMBERS: '25' }, warn), 25);
  for (const v of ['0', '-1', 'many', '1.5', '99999999']) assert.equal(memberCap({ MAX_MEMBERS: v }, warn), 20, v);
  assert.equal(warned.length, 10);
});

test('limits: the defaults, and the variables that change them', () => {
  assert.deepEqual(DEFAULTS, { requestsPerMinute: 120, chatsPerHour: 60, runningChats: 2, storageMb: 5, chatBody: 4_000_000, body: 256_000, signInsPerAddress: 20, computerCalls: 180 });
  const warned = [];
  assert.deepEqual(readLimits({}, (m) => warned.push(m)), DEFAULTS);
  const set = readLimits({ MEMBER_REQUESTS_PER_MINUTE: '30', MEMBER_CHATS_PER_HOUR: '5', MEMBER_RUNNING_CHATS: '1', MEMBER_STORAGE_MB: '2', GITHUB_SIGNINS_PER_ADDRESS: '3' }, (m) => warned.push(m));
  assert.deepEqual([set.requestsPerMinute, set.chatsPerHour, set.runningChats, set.storageMb, set.signInsPerAddress, set.body], [30, 5, 1, 2, 3, 256_000]);
  assert.equal(warned.length, 0);
  assert.equal(readLimits({ MEMBER_REQUESTS_PER_MINUTE: '0', MEMBER_CHATS_PER_HOUR: 'lots' }, (m) => warned.push(m)).requestsPerMinute, 120);
  assert.equal(warned.length, 2);
  assert.deepEqual([wait(0), wait(1), wait(40), wait(89), wait(90), wait(700)], ['in 1 second', 'in 1 second', 'in 40 seconds', 'in 89 seconds', 'in 2 minutes', 'in 12 minutes']);
});

for (const kind of ['memory', 'database']) {
  test(`limits, ${kind}: counted per person in fixed windows; over the limit is a 429 that says when; the next window starts clean`, async () => {
    let t = 1_800_000_000_000 - (1_800_000_000_000 % 3_600_000) + 10_000; // ten seconds into an hour
    const now = () => t;
    const vault = createVault(`limits-unit-key-0123456789-${++n}`, { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
    const counters = kind === 'memory' ? memoryCounters(now) : redisCounters((a) => vault.command(a));
    const make = () => createLimits({ counters, limits: { ...DEFAULTS, requestsPerMinute: 5, chatsPerHour: 3, signInsPerAddress: 2 }, now });
    const [a, b] = [make(), make()]; // two instances on the same counts
    const who = `p${n}`;
    for (let i = 0; i < 5; i++) await (i % 2 ? a : b).request(who);
    const over = await a.request(who).catch((e) => e);
    assert.deepEqual([over.http, over.retryAfter, over.message], [429, 50, 'Too many requests: this board takes 5 a minute from one person. Try again in 50 seconds.']);
    await b.request(`other${n}`); // someone else is not affected
    t += 50_000;
    await a.request(who); // the next minute
    for (let i = 0; i < 3; i++) await a.message(who);
    const chat = await b.message(who).catch((e) => e);
    assert.equal(chat.http, 429);
    assert.match(chat.message, /^You have sent 3 chat messages this hour, the most this board takes from one person\. Try again in 59 minutes\.$/);
    await a.signIn(`addr${n}`); await b.signIn(`addr${n}`);
    const sign = await a.signIn(`addr${n}`).catch((e) => e);
    assert.equal(sign.http, 429);
    assert.ok(sign.retryAfter <= SIGNIN_WINDOW_S);
    assert.match(sign.message, /^Too many sign-ins from your network\. Try again in \d+ (seconds|minutes)\.$/);
  });

  test(`limits, ${kind}: running chats hold a place each, given back when they end, on every instance together`, async () => {
    const vault = createVault(`limits-unit-key-0123456789-${++n}`, { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
    const counters = kind === 'memory' ? memoryCounters() : redisCounters((a) => vault.command(a));
    const [a, b] = [createLimits({ counters }), createLimits({ counters })];
    const who = `r${n}`;
    const one = await a.startChat(who); const two = await b.startChat(who);
    const third = await a.startChat(who).catch((e) => e);
    assert.deepEqual([third.http, third.message], [429, '2 of your chats are already being answered, the most this board runs for one person at once. Wait for one to finish, or stop it, then send again.']);
    const other = await b.startChat(`s${n}`);
    await one.end(); await one.end(); // twice does no harm
    const next = await b.startChat(who);
    await assert.rejects(a.startChat(who));
    await Promise.all([two.end(), next.end(), other.end()]);
    if (kind === 'database') {
      assert.deepEqual([...db.raw().keys()].filter((k) => k.includes(`:run:${who}`)), []);
      // A place whose server died is not held for ever: it has an expiry.
      const held = await a.startChat(who);
      const key = [...db.raw().keys()].find((k) => k.includes(`:run:${who}`));
      assert.ok(db.raw().get(key).x > Date.now() && db.raw().get(key).x < Date.now() + 160_000);
      await held.end();
    }
  });
}

test('limits, database: when it cannot count, every method throws something that is not a 429, and no key is left without an expiry', async () => {
  const vault = createVault(`limits-unit-key-0123456789-${++n}`, { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
  const l = createLimits({ counters: redisCounters((a) => vault.command(a)) });
  await l.request('q1');
  db.fail(true);
  try {
    for (const run of [() => l.request('q1'), () => l.message('q1'), () => l.signIn('q-address'), () => l.startChat('q1')]) {
      const e = await run().catch((x) => x);
      assert.ok(e instanceof Error && e.http !== 429, String(e));
    }
  } finally { db.fail(false); }
  for (const [k, r] of db.raw()) if (k.startsWith('gh-board:rl:') && k.includes(':q')) assert.ok(r.x > 0, `${k} expires`);
});

test('limits, database: a count is made with its expiry before it is added to, so none is ever left without one, whatever fails; and the making is not repeated', async () => {
  const vault = createVault(`limits-unit-key-0123456789-${++n}`, { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
  const mine = () => [...db.raw()].filter(([k]) => k.startsWith('gh-board:rl:') && k.includes(':n7-'));
  const seen = db.record();
  const l = createLimits({ counters: redisCounters((a) => vault.command(a)) });
  await l.request('n7-a'); await l.request('n7-a'); await l.request('n7-a');
  const cmds = seen.map((c) => JSON.parse(c)).filter((c) => String(c[1]).includes(':n7-a'));
  db.record(false);
  assert.deepEqual(cmds.map((c) => c[0]), ['SET', 'INCR', 'INCR', 'INCR'], 'two commands for the first of a window, one after');
  assert.deepEqual(cmds[0].slice(2), ['0', 'EX', '65', 'NX']);
  assert.equal(mine().find(([k]) => k.includes('n7-a'))[1].v, '3');
  // Every command but the one that makes the key fails, then every command but the INCR: no key without an expiry either way.
  for (const [who, failing] of [['n7-b', /"INCR"|"EXPIRE"/], ['n7-c', /"SET"|"EXPIRE"/]]) {
    db.failFor(failing);
    try { await assert.rejects(createLimits({ counters: redisCounters((a) => vault.command(a)) }).request(who)); } finally { db.failFor(null); }
  }
  assert.ok(mine().length >= 2);
  for (const [k, r] of mine()) assert.ok(r.x > 0, `${k} has an expiry`);
  // A second instance on the same count does not start it again.
  const other = createLimits({ counters: redisCounters((a) => vault.command(a)) });
  await other.request('n7-a');
  assert.equal(mine().find(([k]) => k.includes('n7-a'))[1].v, '4');
});

for (const [kind, store] of Object.entries(STORES)) {
  test(`${kind}: sign-ins racing for the last place, the same people twice on two instances: each is on the list or told it is full, never anything else`, async () => {
    for (let round = 0; round < 8; round++) {
      const { a, b } = store({ mode: 'open', cap: 2 });
      await a.join(person(0));
      const made = await Promise.allSettled([1, 2, 3, 1, 2, 3].map((i, j) => new Promise((r) => setTimeout(r, (j * round) % 5)).then(() => (j % 2 ? a : b).join(person(i)))));
      assert.deepEqual(made.filter((m) => m.status === 'rejected').map((m) => String(m.reason?.message)), [], `round ${round}`);
      assert.ok(made.every((m) => m.value.full === true || m.value.person), JSON.stringify(made));
      assert.ok((await a.count()) <= 2);
    }
  });
}

test('joining: the person\'s place taken and given back by their other sign-in between two commands is "full"; an entry that is there and cannot be read is still an error', async () => {
  const file = join(dir, `list-${++n}.json`);
  const real = fileUsers(file, Date.now, 'unreadable');
  let vanish = true;
  // The other sign-in wrote the entry just before this putNew, and stepped back just after it.
  const store = { ...real, putNew: async (f, v) => { await real.putNew(f, v); if (vanish) await real.drop([f]); return false; } };
  const g = createGithubUsers({ store, door: fileUsers(join(dir, `door-${n}.json`), Date.now, 'unreadable'), ...rules, mode: 'open', cap: 2 });
  assert.deepEqual(await g.join(person(1)), { full: true });
  assert.equal(await g.count(), 0);
  vanish = false;
  const made = await g.join(person(1));
  assert.equal(made.joined, false, 'there already, by the other sign-in: in, and not written twice');
  assert.equal(made.person.id, 1001);
  const bad = createGithubUsers({ store: { ...real, putNew: async () => false, fields: async () => ['not a sealed entry'] }, door: fileUsers(join(dir, `door-${n}.json`), Date.now, 'unreadable'), ...rules, mode: 'open', cap: 2 });
  await assert.rejects(bad.join(person(2)), /could not be read/);
});

test('the code before sealed values were bound reads what this code writes for the owner, and this code reads what that wrote; members\' entries are bound and strict', async (t) => {
  const { oldVaultModule } = await import('./old-vault.mjs');
  const mod = await oldVaultModule();
  if (!mod) return t.skip('the older vault.mjs is not in this checkout\'s history');
  const env = () => ({ KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token }); // a vault takes the token out of what it is given
  const secret = `rollback-unit-key-0123456789-${++n}`;
  const [old, now] = [mod.createVault(secret, env()), createVault(secret, env())];
  const state = { accounts: { accounts: [{ login: 'alice', token: 'ghp_x' }] }, providers: { providers: { openai: { apiKey: 'sk-x' } } } };
  // The owner's state, both ways.
  assert.deepEqual(old.open(now.sealState(state)), state, 'old code reads the new code\'s owner entry');
  assert.deepEqual(now.openState(old.seal(state)), state, 'new code reads the old code\'s owner entry');
  // Through the database, with the save each side really does.
  await now.write(now.sealState(state));
  assert.deepEqual(old.open(await old.read()), state);
  await old.write(old.seal({ ...state, later: 1 }));
  assert.deepEqual(now.openState(await now.read()), { ...state, later: 1 });
  assert.equal(await now.swap(now.sealState(state), await now.read()), true, 'compare-and-set over an entry the old code wrote');
  assert.deepEqual(old.open(await old.read()), state);
  // The owner's chats: written by this code, every row and index entry opens with the old code, and the reverse.
  const c = createConversations();
  const owner = vaultConversations(now, undefined);
  const r = await c.record(owner, 'owner', { id: 'chat-rollback-1', repo: 'o/r', message: 'hello', messageId: 'm1', turns: [], claude: false }); r.event({ type: 'text', text: 'answer' }); await r.end();
  const rowsOf = [...db.raw()].filter(([k]) => k.startsWith('gh-board:chat:owner:') || k === 'gh-board:chats:owner');
  assert.equal(old.open(db.raw().get('gh-board:chat:owner:chat-rollback-1').v).messages[0].text, 'hello');
  assert.equal(old.open(db.raw().get('gh-board:chats:owner').v.get('chat-rollback-1')).id, 'chat-rollback-1');
  assert.ok(rowsOf.length >= 2);
  const made = { id: 'chat-rollback-2', repo: 'o/r', title: 'from before', createdAt: 1, updatedAt: 2, messages: [{ role: 'user', text: 'old words' }] };
  await old.command(['SET', 'gh-board:chat:owner:chat-rollback-2', old.seal(made)]);
  await old.command(['HSET', 'gh-board:chats:owner', 'chat-rollback-2', old.seal({ id: made.id, repo: made.repo, title: made.title, updatedAt: 2 })]);
  assert.equal((await c.read(owner, 'chat-rollback-2')).messages[0].text, 'old words');
  assert.deepEqual((await c.list(owner)).map((m) => m.id).sort(), ['chat-rollback-1', 'chat-rollback-2']);
  // A member: bound, so the old code sees nothing of it (they sign in again after a rollback), and nothing unbound is taken for them.
  const theirs = now.sealState(state, 7);
  assert.ok(theirs.startsWith('v2.'));
  assert.equal(old.open(theirs), null);
  assert.equal(now.openState(old.seal(state), 7), null);
  assert.equal(now.openState(now.sealState(state), 7), null, 'nor the owner\'s own entry');
  assert.deepEqual(now.openState(theirs, 7), state);
});

test('saved chats of a member: capped in number and in total size, the oldest go first; no cap, nothing goes', async () => {
  const c = createConversations();
  const say = (id, size) => ({ id, repo: 'o/r', message: 'm'.repeat(size), messageId: `m-${id}`, turns: [], claude: false });
  const sizes = async (store) => (await c.list(store)).map((m) => m.id).sort();
  const add = async (store, id, size) => { const r = await c.record(store, 'who', say(id, size)); r.event({ type: 'text', text: 'answer' }); await r.end(); await new Promise((x) => setTimeout(x, 5)); };
  // Files: three chats of ~40 KB under a 100 KB cap leave the two newest.
  const fdir = join(dir, 'chats-file');
  const files = fileConversations(fdir, { max: 500, maxBytes: 100_000 });
  for (const id of ['chat-aaaaaaa1', 'chat-aaaaaaa2', 'chat-aaaaaaa3']) await add(files, id, 40_000);
  assert.deepEqual(await sizes(files), ['chat-aaaaaaa2', 'chat-aaaaaaa3']);
  assert.deepEqual(readdirSync(fdir).filter((f) => f.startsWith('chat-')).sort(), ['chat-aaaaaaa2.json', 'chat-aaaaaaa3.json']);
  const byCount = fileConversations(join(dir, 'chats-count'), { max: 2, maxBytes: 100_000_000 });
  for (const id of ['chat-bbbbbbb1', 'chat-bbbbbbb2', 'chat-bbbbbbb3']) await add(byCount, id, 100);
  assert.deepEqual(await sizes(byCount), ['chat-bbbbbbb2', 'chat-bbbbbbb3']);
  // The chat being written is never the one that goes, however large.
  const one = fileConversations(join(dir, 'chats-one'), { max: 500, maxBytes: 10_000 });
  await add(one, 'chat-ccccccc1', 40_000);
  assert.deepEqual(await sizes(one), ['chat-ccccccc1']);
  // Database: the same, for one person, and another person's chats are not counted or touched.
  const vault = createVault(`chat-unit-key-0123456789-${++n}`, { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
  const mine = () => vaultConversations(vault, 7, { max: 300, maxBytes: 150_000 });
  const theirs = vaultConversations(vault, 8, { max: 300, maxBytes: 150_000 });
  await add(theirs, 'chat-ddddddd0', 60_000);
  for (const id of ['chat-ddddddd1', 'chat-ddddddd2', 'chat-ddddddd3']) await add(mine(), id, 40_000);
  assert.deepEqual(await sizes(mine()), ['chat-ddddddd2', 'chat-ddddddd3']);
  assert.deepEqual(await sizes(theirs), ['chat-ddddddd0']);
  const kept = [...db.raw()].filter(([k]) => k.startsWith('gh-board:chat:u:7:')).reduce((sum, [, r]) => sum + r.v.length, 0);
  assert.ok(kept <= 150_000, `${kept} bytes kept`);
  // The owner's store has no size cap.
  const owner = vaultConversations(vault, undefined);
  for (const id of ['chat-eeeeeee1', 'chat-eeeeeee2', 'chat-eeeeeee3', 'chat-eeeeeee4', 'chat-eeeeeee5']) await add(owner, id, 60_000);
  assert.equal((await sizes(owner)).length, 5);
});

test('someone who joined by themselves and is then invited by name is not shown as missing; one removed while signing in leaves no note', async () => {
  const list = fileUsers(join(dir, `arr-${++n}.json`), Date.now, 'unreadable'), real = fileUsers(join(dir, `arr-door-${n}.json`), Date.now, 'unreadable');
  const g = createGithubUsers({ store: list, door: real, ...rules, mode: 'open' });
  await g.join({ id: 2, login: 'bob' }); await g.add('bob');
  assert.deepEqual([...await g.arrivals()], [2]);
  await g.add('carol');
  const slow = createGithubUsers({ store: list, door: { ...real, put: async (...x) => { await list.drop(['3']); return real.put(...x); } }, ...rules });
  await slow.arrived(3);
  assert.deepEqual([...await g.arrivals()], [2]);
  assert.equal(await g.has(3), null, 'and they are not put back on the list');
});
