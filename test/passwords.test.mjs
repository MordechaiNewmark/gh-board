// Email and password users (passwords.mjs) on both stores: the file of a board on your own computer, and the hosted
// board's database, sealed, with two server instances working on it at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPasswords, fileUsers, redisUsers, isPasswordUser, cleanEmail, checkPassword, PASSWORD_ID, ACCOUNT_TRIES, LINK_S } from '../passwords.mjs';
import { createSessions, fileStore, redisStore, TRIES, WINDOW_S } from '../session.mjs';
import { createVault } from '../vault.mjs';
import { createUsers } from '../users.mjs';
import { startRedis } from './mock-redis.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ghb-pw-'));
const db = await startRedis();
test.after(async () => { await db.close(); rmSync(dir, { recursive: true, force: true }); });

const COST = { N: 1024, r: 8, p: 1 }; // the real setting takes a fifth of a second a time
const PW = 'correct horse battery';
const VAULT_KEY = 'unit-test-access-key-0123456789';
let n = 0;

/** A board on your own computer. `again()` is the same board after a restart, or a second reader of the file. */
function local() {
  let t = 1_800_000_000_000;
  const file = join(dir, `users-${++n}.json`);
  const sessions = createSessions({ store: fileStore(join(dir, `sessions-${n}.json`), () => t), keys: () => [], now: () => t });
  const make = () => createPasswords({ store: fileUsers(file, () => t), limiter: sessions, now: () => t, cost: COST });
  return { p: make(), again: make, file, pass: (s) => { t += s * 1000; }, stored: () => readFileSync(file, 'utf8') };
}
/** The hosted board: `again()` is another server instance on the same database. Each test gets its own key space by its own vault key. */
let skew = 0; // one clock for the mock database and every hosted board
function hosted(secret = `${VAULT_KEY}-${++n}`) {
  const now = () => Date.now() + skew;
  const vault = createVault(secret, { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
  const sessions = createSessions({ store: redisStore((a) => vault.command(a)), keys: () => [], now });
  const make = () => createPasswords({ store: redisUsers((a) => vault.command(a)), seal: vault.seal, open: vault.open, limiter: sessions, now, cost: COST });
  return { p: make(), again: make, vault, pass: (s) => { skew += s * 1000; db.advance(s * 1000); }, stored: () => db.dump() };
}
// The mock database is one hash for every hosted test, so each starts from nothing.
const fresh = (kind) => { if (kind === hosted) db.raw().clear(); return kind(); };
const both = (name, fn) => { for (const kind of [local, hosted]) test(`${kind.name}: ${name}`, () => fn(fresh(kind), kind)); };
const rejects = (promise, pattern) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });
async function added(p, email = 'bob@example.com', password = PW) {
  const { user, token } = await p.invite(email);
  assert.ok((await p.useLink(token, password)).user);
  return user;
}

test('ids, addresses and passwords: only the exact shapes pass', () => {
  for (const id of ['p-0123456789abcdef01234567']) assert.ok(isPasswordUser({ id }));
  for (const id of [1, 123, 'g-123', 'p-', 'p-0123456789ABCDEF01234567', 'p-0123456789abcdef0123456', 'p-0123456789abcdef012345678', 'p-../../../etc/passwd0000', 'p-0123456789abcdef01234567/..', 'p-0123456789abcdef01234567\n', ' p-0123456789abcdef01234567', ['p-0123456789abcdef01234567'], null, undefined]) assert.ok(!isPasswordUser({ id }), String(id));
  assert.ok(!PASSWORD_ID.test('g-0123456789abcdef01234567'));
  assert.equal(cleanEmail('  Bob.Smith+x@Example.COM '), 'bob.smith+x@example.com');
  for (const bad of ['', 'bob', 'bob@', '@example.com', 'bob@example', 'a b@example.com', 'bob@exa mple.com', '<b>@example.com', 'bob@exam\nple.com', 'bob"@example.com', 'b\u00f6b@example.com', `${'a'.repeat(65)}@example.com`, `a@${'b'.repeat(250)}.com`, null, 5, {}, ['bob@example.com']]) assert.equal(cleanEmail(bad), '', String(bad));
  assert.equal(checkPassword('x'.repeat(12)), '');
  assert.equal(checkPassword('x'.repeat(200)), '');
  for (const bad of ['x'.repeat(11), 'x'.repeat(201), 'x'.repeat(5000), '', null, undefined, 123456789012, ['x'.repeat(12)]]) assert.match(checkPassword(bad), /12 to 200 characters/);
});

test('a password user is never the owner or blocked by the environment, and gets a folder of their own', () => {
  const data = mkdtempSync(join(dir, 'u-'));
  // Even a board whose owner is named exactly like the address.
  const users = createUsers({ env: { GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'y', OWNER_GITHUB_LOGIN: 'bob@example.com', BLOCKED_GITHUB_LOGINS: 'bob@example.com', OWNER_GOOGLE_SUB: '1' }, dataDir: data, apiBase: 'http://127.0.0.1:1', passwordKey: () => 'k' });
  const bob = { id: 'p-0123456789abcdef01234567', login: 'bob@example.com' };
  assert.equal(users.isOwner(bob), false);
  assert.equal(users.isBlocked(bob), false);
  assert.equal(users.sessionSecret(bob), 'k');
  assert.equal(users.isOwner({ id: 7, login: 'bob@example.com' }), true, 'the GitHub owner is still the owner');
  const m = users.member(bob);
  assert.equal(m.dir, join(data, '.users', bob.id));
  for (const id of ['p-../x', 'p-0123456789abcdef01234567/../1', '../1', 'g-1/..', '1', -1, 1.5]) assert.throws(() => users.member({ id, login: 'x' }), /not a valid user id/, String(id));
  // Removing takes that folder and no other.
  users.member({ id: 2, login: 'carol' }); users.member({ id: 'g-22', login: 'c@example.com' });
  writeFileSync(join(m.dir, '.providers.json'), '{}');
  users.remove(bob.id);
  assert.deepEqual(readdirSync(join(data, '.users')).sort(), ['2', 'g-22']);
  for (const id of ['g-', 'g-../x', '..', 'p-..', '', undefined, null, 0, -2, 1.5, '2', '2/..', NaN, Infinity, [2]]) assert.throws(() => users.remove(id), /not a valid user id/);
  assert.deepEqual(readdirSync(join(data, '.users')).sort(), ['2', 'g-22']);
  // Someone added for GitHub sign-in can be removed too (github-users.mjs), by their number and nothing that looks like it.
  users.remove(2);
  assert.deepEqual(readdirSync(join(data, '.users')).sort(), ['g-22']);
  users.remove('g-22'); // and a Google member, who deletes their own account
  assert.deepEqual(readdirSync(join(data, '.users')), []);
});

both('an invitation makes a member with a one-time link, and only hashes are kept', async ({ p, again, stored }, kind) => {
  const { user, token, expiresAt } = await p.invite(' Bob@Example.com ');
  assert.ok(isPasswordUser(user));
  assert.deepEqual([user.email, user.status, user.lastSignInAt], ['bob@example.com', 'invited', null]);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/, '32 random bytes');
  assert.ok(Math.abs(Date.parse(expiresAt) - Date.parse(user.createdAt) - LINK_S * 1000) < 5000, '72 hours');
  assert.equal(await p.active(user.id), null, 'no password yet: nobody to be');
  assert.deepEqual(await p.signIn('bob@example.com', PW, 'a'), {});

  // Looking at the link, any number of times, does not use it up.
  for (let i = 0; i < 3; i++) assert.deepEqual(await again().peek(token), { id: user.id, email: 'bob@example.com', owner: false, createdAt: Date.parse(user.createdAt) });
  await rejects(p.useLink(token, 'short'), /12 to 200/);
  assert.ok(await p.peek(token), 'a refused password does not use it up either');
  assert.deepEqual(await p.useLink(token, PW), { user: { id: user.id, login: 'bob@example.com' } });
  assert.equal(await p.peek(token), null);
  assert.deepEqual(await p.useLink(token, 'another password!'), { expired: true });

  assert.deepEqual(await again().active(user.id), { id: user.id, email: 'bob@example.com', owner: false, createdAt: Date.parse(user.createdAt) });
  assert.deepEqual((await p.signIn('BOB@example.com', PW, 'a')).user, { id: user.id, login: 'bob@example.com' });
  const listed = (await p.list()).users;
  assert.deepEqual(listed.map((u) => [u.id, u.email, u.status]), [[user.id, 'bob@example.com', 'active']]);
  assert.match(listed[0].lastSignInAt, /^\d{4}-\d\d-\d\dT/);

  const kept = stored();
  assert.ok(!kept.includes(token) && !kept.includes(PW), 'neither the link nor the password');
  if (kind === hosted) assert.ok(!kept.includes('bob@example.com') && !kept.includes('"owner"') && !/"N":/.test(kept), 'hosted: ciphertext only');
});

test('local: the file is private, written whole, and a damaged one lets nobody in', async () => {
  const { p, again, file } = local();
  const bob = await added(p);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!readdirSync(dir).some((f) => f.endsWith('.tmp')), 'no half-written file is left');
  assert.ok((await again().active(bob.id)), 'survives a restart');
  writeFileSync(file, '{"fields": {');
  const broken = again();
  await rejects(broken.active(bob.id), /could not be read/);
  await rejects(broken.signIn('bob@example.com', PW, 'a'), /could not be read/);
  await rejects(broken.invite('new@example.com'), /could not be read/);
  await rejects(broken.list(), /could not be read/);
  assert.equal(readFileSync(file, 'utf8'), '{"fields": {', 'and it is not overwritten');
});

both('the same address cannot be added twice, in any spelling', async ({ p }) => {
  await p.invite('bob@example.com');
  await rejects(p.invite('BOB@example.com'), /already here/);
  await rejects(p.invite('not an address'), /Enter an email address/);
  assert.equal((await p.list()).users.length, 1);
});

both('sign-in says the same thing for a wrong password, a stranger, an invited and a disabled person', async ({ p }) => {
  const bob = await added(p);
  await p.invite('invited@example.com');
  const off = await added(p, 'off@example.com');
  await p.setDisabled(off.id, true);
  for (const [email, password] of [['bob@example.com', 'wrong password!'], ['nobody@example.com', PW], ['invited@example.com', PW], ['off@example.com', PW], ['bob@example.com', ''], ['', PW], [null, null], ['bob@example.com', 'x'.repeat(5000)], [['bob@example.com'], PW], ['bob@example.com', [PW]]]) {
    assert.deepEqual(await p.signIn(email, password, `addr-${Math.random()}`), {}, `${email} ${String(password).slice(0, 20)}`);
  }
  assert.equal((await p.signIn('bob@example.com', PW, 'me')).user.id, bob.id);
});

test('a stranger costs the same work as a wrong password (real hashing cost)', async () => {
  let t = 1_800_000_000_000;
  const sessions = createSessions({ store: fileStore(join(dir, `sessions-${++n}.json`), () => t), keys: () => [], now: () => t });
  const p = createPasswords({ store: fileUsers(join(dir, `users-${n}.json`), () => t), limiter: sessions, now: () => t });
  await added(p);
  const time = async (email) => { const from = process.hrtime.bigint(); assert.deepEqual(await p.signIn(email, 'wrong password!', `t-${Math.random()}`), {}); return Number(process.hrtime.bigint() - from) / 1e6; };
  const known = []; const unknown = [];
  for (let i = 0; i < 3; i++) { known.push(await time('bob@example.com')); unknown.push(await time('nobody@example.com')); }
  const [k, u] = [known.sort((a, b) => a - b)[1], unknown.sort((a, b) => a - b)[1]];
  assert.ok(u > 20, `a stranger is hashed against too (${u.toFixed(1)} ms)`);
  assert.ok(u > k * 0.5 && u < k * 2, `known ${k.toFixed(1)} ms, unknown ${u.toFixed(1)} ms`);
});

both('tries are limited per address, counted before the password is looked at', async ({ p, pass }) => {
  await added(p);
  for (let i = 0; i < TRIES; i++) assert.deepEqual(await p.signIn(`someone${i}@example.com`, 'wrong password!', 'evil'), {});
  assert.deepEqual(await p.signIn('bob@example.com', PW, 'evil'), { locked: true }, 'even with the right password');
  assert.ok((await p.signIn('bob@example.com', PW, 'home')).user, 'another address is not affected');
  pass(WINDOW_S + 1);
  assert.ok((await p.signIn('bob@example.com', PW, 'evil')).user);
  // A success does not hand out a fresh allowance: a member could use theirs to keep guessing at others.
  for (let i = 0; i < TRIES - 1; i++) await p.signIn('bob@example.com', PW, 'evil');
  assert.deepEqual(await p.signIn('bob@example.com', PW, 'evil'), { locked: true });
});

both('tries are limited per account across addresses, the same for an address nobody has', async ({ p, pass }) => {
  await added(p);
  for (const email of ['bob@example.com', 'nobody@example.com']) {
    for (let i = 0; i < ACCOUNT_TRIES; i++) assert.deepEqual(await p.signIn(email, 'wrong password!', `${email}-bot-${i}`), {}, `${email} ${i}`);
    assert.deepEqual(await p.signIn(email, PW, 'home'), { locked: true }, email);
  }
  pass(WINDOW_S + 1);
  assert.ok((await p.signIn('bob@example.com', PW, 'home')).user, 'and it lifts by itself');
});

both('one address alone cannot lock a person out, however long it tries', async ({ p }) => {
  await added(p);
  for (let i = 0; i < ACCOUNT_TRIES * 3; i++) await p.signIn('bob@example.com', 'wrong password!', 'evil');
  assert.ok((await p.signIn('bob@example.com', PW, 'home')).user);
  // Their own success cleared the account's count: it can take a full round of tries again.
  for (let i = 0; i < ACCOUNT_TRIES - 1; i++) await p.signIn('bob@example.com', 'wrong password!', `bot-${i}`);
  assert.ok((await p.signIn('bob@example.com', PW, 'home')).user);
});

both('parallel guesses cannot slip past the limit', async ({ p }) => {
  await added(p);
  const results = await Promise.all(Array.from({ length: TRIES + 15 }, () => p.signIn('bob@example.com', PW, 'evil')));
  assert.equal(results.filter((r) => r.user).length, TRIES);
  assert.equal(results.filter((r) => r.locked).length, 15);
});

both('a link works once, even for two requests at the same moment', async ({ p, again }) => {
  const { user, token } = await p.invite('bob@example.com');
  const results = await Promise.all([p.useLink(token, 'first password!!'), again().useLink(token, 'second password!'), again().useLink(token, 'third password!!')]);
  assert.equal(results.filter((r) => r.user).length, 1, JSON.stringify(results));
  assert.equal(results.filter((r) => r.expired).length, 2);
  const won = ['first password!!', 'second password!', 'third password!!'][results.findIndex((r) => r.user)];
  for (const password of ['first password!!', 'second password!', 'third password!!']) assert.equal(!!(await p.signIn('bob@example.com', password, `a-${password}`)).user, password === won, password);
  assert.ok(await p.active(user.id));
});

both('a link expires after 72 hours', async ({ p, pass }) => {
  const { token } = await p.invite('bob@example.com');
  pass(LINK_S - 60);
  assert.ok(await p.peek(token));
  pass(61);
  assert.equal(await p.peek(token), null);
  assert.deepEqual(await p.useLink(token, PW), { expired: true });
  assert.equal((await p.list()).users[0].status, 'invited');
});

both('a newer link replaces the one before, and the old password works until it is used', async ({ p, again }) => {
  const { user, token: first } = await p.invite('bob@example.com');
  const { token: second } = await again().newLink(user.id);
  assert.equal(await p.peek(first), null);
  assert.deepEqual(await p.useLink(first, PW), { expired: true });
  assert.ok((await p.useLink(second, PW)).user);

  const { token: reset } = await p.newLink(user.id);
  assert.ok((await p.signIn('bob@example.com', PW, 'a')).user, 'still the old password');
  // Two new links asked for at once: exactly one of them works.
  const [a, b] = await Promise.all([p.newLink(user.id), again().newLink(user.id)]);
  assert.equal(await p.peek(reset), null);
  const alive = (await Promise.all([a.token, b.token].map((t) => p.peek(t)))).filter(Boolean);
  assert.equal(alive.length, 1);
  const winner = (await p.peek(a.token)) ? a.token : b.token;
  assert.ok((await p.useLink(winner, 'a brand new password')).user);
  assert.deepEqual(await p.signIn('bob@example.com', PW, 'b'), {});
  assert.ok((await p.signIn('bob@example.com', 'a brand new password', 'c')).user);
});

both('a disabled person is out at once on every instance, and their link is dead for good', async ({ p, again }) => {
  const other = again();
  const bob = await added(p);
  const { token } = await p.newLink(bob.id);
  assert.ok(await other.active(bob.id));
  assert.equal((await p.setDisabled(bob.id, true)).status, 'disabled');
  assert.equal(await other.active(bob.id), null, 'no instance serves an old copy');
  assert.deepEqual(await other.signIn('bob@example.com', PW, 'a'), {});
  assert.equal(await other.peek(token), null);
  assert.deepEqual(await other.useLink(token, 'another password!'), { expired: true });
  await rejects(p.newLink(bob.id), /back on first/);
  await rejects(p.setDisabled(bob.id, 'yes'), /off or on/);
  assert.equal((await other.setDisabled(bob.id, false)).status, 'active');
  assert.ok(await p.active(bob.id));
  assert.equal(await p.peek(token), null, 'turning them back on does not revive the link');
  assert.ok((await p.signIn('bob@example.com', PW, 'b')).user);
});

both('a removed person is gone: sessions, sign-in and link, and their address can be added again as someone new', async ({ p, again }) => {
  const other = again();
  const bob = await added(p);
  const carol = await added(p, 'carol@example.com');
  const { token } = await p.newLink(bob.id);
  await p.remove(bob.id);
  assert.equal(await other.active(bob.id), null);
  assert.deepEqual(await other.signIn('bob@example.com', PW, 'a'), {});
  assert.equal(await other.peek(token), null);
  assert.deepEqual(await other.useLink(token, PW), { expired: true });
  await rejects(p.newLink(bob.id), /no longer here/);
  await rejects(p.setDisabled(bob.id, false), /no longer here/);
  await p.remove(bob.id); // again: nothing happens
  assert.ok(await other.active(carol.id), 'nobody else was touched');
  assert.deepEqual((await p.list()).users.map((u) => u.email), ['carol@example.com']);
  const back = await added(p, 'bob@example.com', 'a different password');
  assert.notEqual(back.id, bob.id);
  assert.equal(await p.active(bob.id), null);
  for (const bad of ['', 'owner', 1, 'g-1', '*', 'p-*', null, { id: bob.id }]) await rejects(p.remove(bad), /not one of the people/);
});

both('changes from two instances at once do not undo each other or bring anyone back', async ({ p, again }, kind) => {
  const other = again();
  for (let round = 0; round < 5; round++) {
    const email = `u${round}@example.com`;
    const u = await added(p, email);
    // Disabled on one instance while the other records a sign-in and a password change: still disabled.
    const { token } = await p.newLink(u.id);
    await Promise.all([p.setDisabled(u.id, true), other.signIn(email, PW, `a${round}`), other.change(u.id, PW, 'changed password!').catch(() => {}), other.useLink(token, 'linked password!!')]);
    assert.equal((await p.list()).users.find((x) => x.id === u.id).status, 'disabled', `round ${round}`);
    assert.equal(await other.active(u.id), null);
    await p.setDisabled(u.id, false);
    // Removed on one instance while the other signs in, changes the password, asks for a link and uses one.
    const { token: again2 } = await p.newLink(u.id);
    await Promise.all([p.remove(u.id), other.signIn(email, PW, `b${round}`), other.signIn(email, 'changed password!', `c${round}`), other.change(u.id, 'changed password!', 'changed once more!').catch(() => {}), other.newLink(u.id).catch(() => {}), other.useLink(again2, 'linked password!!'), other.setDisabled(u.id, true).catch(() => {})]);
    assert.equal(await p.active(u.id), null, `round ${round}`);
    assert.deepEqual((await other.list()).users, []);
    for (const pw of [PW, 'changed password!', 'changed once more!', 'linked password!!']) assert.deepEqual(await p.signIn(email, pw, `d${round}${pw}`), {});
    if (kind === hosted) assert.ok(!db.dump().includes(u.id), 'nothing of theirs is left behind');
  }
});

test('hosted: two instances inviting the same address make exactly one person', async () => {
  const { p, again } = fresh(hosted);
  const results = await Promise.allSettled([p.invite('bob@example.com'), again().invite('bob@example.com'), again().invite('BOB@example.com'), again().setOwner('bob@example.com', PW)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, JSON.stringify(results.map((r) => r.reason?.message)));
  const { me, users } = await p.list();
  assert.equal(users.length + (me ? 1 : 0), 1);
});

both('the owner can make one login of their own; nothing else is ever an owner', async ({ p, again }) => {
  const bob = await added(p);
  assert.deepEqual((await p.list()).me, null);
  await rejects(p.setOwner('bob@example.com', PW), /already here/);
  await rejects(p.setOwner('me@example.com', 'short'), /12 to 200/);
  await rejects(p.setOwner('nope', PW), /Enter an email address/);
  const me = await p.setOwner('Me@Example.com', 'the owner password');
  assert.ok(isPasswordUser(me));
  assert.equal((await again().active(me.id)).owner, true);
  assert.equal((await again().active(bob.id)).owner, false);
  assert.deepEqual((await p.signIn('me@example.com', 'the owner password', 'a')).user, { id: me.id, login: 'me@example.com' });
  const { me: shown, users } = await p.list();
  assert.deepEqual(shown, { email: 'me@example.com' });
  assert.deepEqual(users.map((u) => u.id), [bob.id], 'never listed among the people');
  await rejects(p.invite('me@example.com'), /already here/);
  // The routes for people do not reach it.
  await rejects(p.newLink(me.id), /no longer here/);
  await rejects(p.setDisabled(me.id, true), /no longer here/);
  await rejects(p.remove(me.id), /your own login/);
  assert.ok(await p.active(me.id));
  // Setting it again changes the one record.
  const again2 = await again().setOwner('new@example.com', 'another owner password');
  assert.equal(again2.id, me.id);
  assert.deepEqual(await p.signIn('me@example.com', 'the owner password', 'b'), {});
  assert.ok((await p.signIn('new@example.com', 'another owner password', 'c')).user);
  assert.deepEqual(await p.removeOwner(), [me.id]);
  assert.equal(await p.active(me.id), null);
  assert.deepEqual(await p.signIn('new@example.com', 'another owner password', 'd'), {});
  assert.deepEqual(await p.removeOwner(), []);
  assert.equal((await p.active(bob.id)).owner, false);
});

both('changing your own password asks for the current one, and tries are limited', async ({ p }) => {
  const bob = await added(p);
  await rejects(p.change(bob.id, 'wrong password!', 'a new password!!'), /not your current password/);
  await rejects(p.change(bob.id, PW, 'short'), /12 to 200/);
  await p.change(bob.id, PW, 'a new password!!');
  assert.deepEqual(await p.signIn('bob@example.com', PW, 'a'), {});
  assert.ok((await p.signIn('bob@example.com', 'a new password!!', 'b')).user);
  for (let i = 0; i < TRIES; i++) await rejects(p.change(bob.id, `guess number ${i}!!`, 'never mind this one'), /not your current password/);
  const locked = await p.change(bob.id, 'a new password!!', 'never mind this one').catch((e) => e);
  assert.deepEqual([locked.http, locked.message], [429, 'Too many attempts. Try again in 15 minutes.']);
  assert.ok((await p.signIn('bob@example.com', 'a new password!!', 'c')).user, 'nothing changed');
  await rejects(p.change('p-0123456789abcdef01234567', PW, 'a new password!!'), /not your current password/);
  await rejects(p.change('owner', PW, 'a new password!!'), /not one of the people/);
});

both('the same password typed on another keyboard is the same password', async ({ p }) => {
  await added(p, 'bob@example.com', 'caf\u00e9 au lait 12345'); // one code point
  assert.ok((await p.signIn('bob@example.com', 'cafe\u0301 au lait 12345', 'a')).user); // letter and accent
});

test('hosted: an entry moved to another person, altered, or sealed with another key reads as nobody', async () => {
  const { p, vault } = fresh(hosted);
  const bob = await added(p);
  const me = await p.setOwner('me@example.com', 'the owner password');
  const hash = db.raw().get('gh-board:pw:users').v;
  const mine = hash.get(bob.id);
  // Someone who can write to the database gives bob the owner's record, and the owner's password hash.
  hash.set(bob.id, hash.get(me.id));
  assert.equal(await p.active(bob.id), null);
  hash.set(bob.id, mine);
  const own = hash.get(`h:${bob.id}`);
  hash.set(`h:${bob.id}`, hash.get(`h:${me.id}`));
  assert.equal(await p.active(bob.id), null);
  assert.deepEqual(await p.signIn('bob@example.com', 'the owner password', 'a'), {});
  // An absurd cost is not run.
  hash.set(`h:${bob.id}`, vault.seal({ t: 'hash', id: bob.id, N: 2 ** 24, r: 8, p: 1, s: 'AAAA', h: 'AAAA' }));
  assert.deepEqual(await p.signIn('bob@example.com', PW, 'b'), {});
  hash.set(`h:${bob.id}`, own);
  assert.ok(await p.active(bob.id));
  // A record written in plain text by hand is not one.
  hash.set('p-00000000000000000000beef', JSON.stringify({ t: 'user', id: 'p-00000000000000000000beef', email: 'evil@example.com', owner: true }));
  assert.equal(await p.active('p-00000000000000000000beef'), null);
  // After ACCESS_KEY changes nothing can be read: nobody exists, and nobody is let in.
  const rekeyed = hosted('a-different-access-key-0123456789').p;
  assert.equal(await rekeyed.active(bob.id), null);
  assert.equal(await rekeyed.active(me.id), null);
  assert.deepEqual(await rekeyed.signIn('bob@example.com', PW, 'c'), {});
  assert.deepEqual(await rekeyed.list(), { me: null, users: [] });
});

test('hosted: when the database does not answer, nobody is let in and nothing is assumed', async () => {
  const { p } = fresh(hosted);
  const bob = await added(p);
  const { token } = await p.newLink(bob.id);
  db.fail(true);
  try {
    await assert.rejects(p.active(bob.id));
    await assert.rejects(p.signIn('bob@example.com', PW, 'a'));
    await assert.rejects(p.peek(token));
    await assert.rejects(p.useLink(token, PW));
    await assert.rejects(p.list());
  } finally { db.fail(false); }
  assert.ok(await p.active(bob.id));
});

test('where users cannot be kept, nothing works and nobody signs in', async () => {
  const { file } = local();
  const sessions = createSessions({ store: fileStore(join(dir, `sessions-${++n}.json`)), keys: () => [] });
  const p = createPasswords({ store: fileUsers(file), limiter: sessions, available: false, reason: 'Nowhere to keep them.', cost: COST });
  assert.equal(p.sessionSecret, '');
  await rejects(p.invite('bob@example.com'), /Nowhere to keep them/);
  await rejects(p.setOwner('me@example.com', PW), /Nowhere to keep them/);
  assert.deepEqual(await p.signIn('bob@example.com', PW, 'a'), {});
  assert.equal(await p.active('p-0123456789abcdef01234567'), null);
  assert.equal(await p.peek('x'.repeat(43)), null);
});
