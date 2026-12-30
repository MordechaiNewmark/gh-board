// The morning brief, its push, the scheduled run and "What's new" over the real handler on the hosted board, with the
// owner and members: each reads with their own GitHub token and keeps their own things, a stranger's push address is
// not called, the run sends once and only to people who asked and are still here, and nothing writes to GitHub
// without a confirmed press. Fakes only: the push services are answered in this process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { boot, SCRIPTS } from './open-harness.mjs';
import { vaultRegistry, vaultBrief } from '../brief.mjs';
import { savedUpdate } from '../whatsnew.mjs';

const SECRET = 'cron-secret-0123456789abcdef';
const h = await boot({ GITHUB_SIGNUP: 'open', AI_GATEWAY_API_KEY: undefined, MEMBER_REQUESTS_PER_MINUTE: '100000', MEMBER_CHATS_PER_HOUR: '3', GITHUB_SIGNINS_PER_ADDRESS: '100000', CRON_SECRET: SECRET, PUSH_SERVICE_HOSTS: '127.0.0.1:1,localhost', VAPID_PUBLIC_KEY: undefined, VAPID_PRIVATE_KEY: undefined, PUSH_CONTACT: undefined, BRIEF_CRON: undefined });
const { send, signIn, owner, mock, db, keys, llmLog } = h;
const J = JSON.stringify;
const ago = (hours) => new Date(Date.now() - hours * 3600e3).toISOString();

// The push services, answered here: what was sent to which address, and the status each address answers with.
const pushes = []; const answers = new Map();
const before = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (!/^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com)\//.test(u)) return before(url, init);
  pushes.push({ url: u, body: Buffer.from(init.body), headers: init.headers, redirect: init.redirect });
  return new Response(null, { status: answers.get(u) || 201 });
};
test.after(async () => { globalThis.fetch = before; await h.close(); });

function device(endpoint) {
  const e = createECDH('prime256v1'); e.generateKeys(); const auth = randomBytes(16);
  const open = (body) => {
    const salt = body.subarray(0, 16); const from = body.subarray(21, 21 + body[20]); const sealed = body.subarray(21 + body[20]);
    const ikm = Buffer.from(hkdfSync('sha256', e.computeSecret(from), auth, Buffer.concat([Buffer.from('WebPush: info\0'), e.getPublicKey(), from]), 32));
    const d = createDecipheriv('aes-128-gcm', Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)), Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12)));
    d.setAuthTag(sealed.subarray(sealed.length - 16));
    return JSON.parse(Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]).subarray(0, -1).toString());
  };
  return { endpoint, sub: { endpoint, keys: { p256dh: e.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } }, open };
}
const github = (login) => mock.log.filter((e) => e.method === 'GET' && /^\/repos\//.test(e.path || '') && (!login || e.login === login)).length;
const cron = (auth = `Bearer ${SECRET}`) => send('/api/cron/brief', { headers: auth ? { authorization: auth } : {} });
let bob, dave;
const phone = device('https://fcm.googleapis.com/fcm/send/bob-phone'); const laptop = device('https://updates.push.services.mozilla.com/wpush/v2/bob-laptop');

// Finished work in team/loop, which bob can read as admin, the owner (alice) read-only and dave not at all.
const world = mock.worlds['team/loop'];
const done = (number, title, hours, extra = {}) => ({ number, id: 5000 + number, title, state: 'closed', body: '', labels: [], assignees: [], html_url: `https://github.com/team/loop/issues/${number}`, comments: 0, updated_at: ago(hours), closed_at: ago(hours), state_reason: 'completed', user: { login: 'bob' }, ...extra });
world.issues.push(
  done(101, 'Dark mode for the week view [[script:wn]]', 2, { labels: [{ name: 'enhancement' }] }),
  done(102, 'Add dark mode (#101)', 2, { pull_request: { merged_at: ago(2) }, html_url: 'https://github.com/team/loop/pull/102' }),
  done(103, 'Fix: totals were off by one', 3, { pull_request: { merged_at: ago(3) }, html_url: 'https://github.com/team/loop/pull/103' }),
  done(104, 'chore: update the linter', 4, { pull_request: { merged_at: ago(4) } }),
  done(105, 'Will not build this', 5, { state_reason: 'not_planned' }),
  done(106, 'Finished long ago', 24 * 40),
);
SCRIPTS.wn = () => ({ text: J({ lines: [{ text: 'The week view now has a dark mode.', from: [102], group: 'new' }, { text: 'There is a brand new mobile app.', from: [9999] }, { text: 'Monthly totals add up correctly again.', from: [103] }] }) });

test('a member\'s brief is counted from their own repositories, read with their own token, and kept for the day', async () => {
  bob = (await signIn('bob')).session; dave = (await signIn('dave')).session;
  assert.equal((await send('/api/inbox/pin', { cookie: bob, body: { repo: 'team/loop' } })).status, 200);
  const at = mock.log.length; const writes = mock.writes().length;
  const r = await send('/api/brief?tz=Europe/Berlin', { cookie: bob });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.show, r.json.seen], [true, false]);
  const b = r.json.brief;
  assert.deepEqual(b.counts, { finished: 3, stuck: 2, yes: 1, other: 1 }, J(b));
  assert.equal(b.headline, '3 things got finished, 2 are stuck, 1 needs your yes.');
  assert.deepEqual(b.finished.map((f) => [f.pr, f.issue, f.note]), [[102, 101, 'Merged'], [103, null, 'Merged'], [104, null, 'Merged']], 'the issue a merged pull request closed is not counted twice; what was not done, or is old, is not counted');
  assert.ok(b.yes[0].pr && b.yes[0].id && b.yes[0].repo === 'team/loop', 'an item names the place that opens it');
  const asked = mock.log.slice(at).filter((e) => /^\/repos\//.test(e.path || ''));
  assert.ok(asked.length > 0 && asked.every((e) => e.login === 'bob' && e.method === 'GET'), 'every GitHub request was a read with bob\'s own token');
  assert.equal(mock.writes().length, writes);
  const cold = github();
  const again = await send('/api/brief?tz=Asia/Tokyo&repo=team/loop', { cookie: bob });
  assert.equal(again.json.brief.at, b.at, 'the same brief all day');
  assert.equal(github(), cold, 'and GitHub is not asked again');
  assert.deepEqual(keys('gh-board:brief'), ['gh-board:brief:u:2'], 'one row, bob\'s');
  assert.doesNotMatch(String(db.raw().get('gh-board:brief:u:2').v), /Dark|team|loop|finished/, 'sealed');
});

test('another member, and the owner, each get their own brief and nothing of bob\'s', async () => {
  const d = await send('/api/brief?repo=team/loop', { cookie: dave });
  assert.equal(d.status, 200);
  assert.deepEqual([d.json.brief.repos, d.json.brief.counts, d.json.brief.headline], [0, { finished: 0, stuck: 0, yes: 0, other: 0 }, 'Your repositories could not be read.']);
  assert.doesNotMatch(d.text, /Dark mode|totals|Timezone|CSV/);
  assert.deepEqual((await send('/api/brief', { cookie: dave })).json, { show: true, brief: null, seen: true, day: d.json.day }, 'with no repository of their own there is nothing to brief, and what could not be read was not kept');
  const at = mock.log.length;
  const o = await send('/api/brief?repo=team/loop', { cookie: owner });
  assert.equal(o.json.brief.counts.finished, 3);
  assert.ok(mock.log.slice(at).filter((e) => /^\/repos\//.test(e.path || '')).every((e) => e.login === 'alice'), 'the owner reads with the owner\'s token');
  // "Got it" is each person's own.
  assert.equal((await send('/api/brief/seen', { cookie: bob, body: { tz: 'Europe/Berlin' } })).status, 200);
  assert.equal((await send('/api/brief', { cookie: bob })).json.seen, true);
  assert.equal((await send('/api/brief', { cookie: owner })).json.seen, false);
  assert.deepEqual(keys('gh-board:brief'), ['gh-board:brief:owner', 'gh-board:brief:u:2']);
  assert.equal((await send('/api/brief?repo=../../etc', { cookie: bob })).status, 500, 'a name that is not owner/name is refused');
});

test('a push address inside a network, or anywhere but a push service, is refused and never called', async () => {
  const good = device('https://fcm.googleapis.com/fcm/send/x').sub;
  const bad = ['http://169.254.169.254/latest/meta-data/', 'https://localhost/x', 'http://127.0.0.1:1/x', 'https://10.0.0.8/x', 'https://[::1]/x', 'https://kv.internal/x', 'https://fcm.googleapis.com.evil.example/x', 'https://u:p@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'http://fcm.googleapis.com/x'];
  const at = pushes.length;
  for (const endpoint of bad) {
    const r = await send('/api/brief/device', { cookie: dave, body: { subscription: { ...good, endpoint } } });
    assert.equal(r.status, 400, `${endpoint}: ${r.text}`);
  }
  assert.equal((await send('/api/brief/device', { cookie: dave, body: { subscription: { endpoint: good.endpoint, keys: { p256dh: 'AAAA', auth: 'BBBB' } } } })).status, 400);
  assert.equal((await send('/api/brief/device', { cookie: dave, body: {} })).status, 400);
  const v = (await send('/api/brief/settings', { cookie: dave })).json;
  assert.deepEqual([v.on, v.devices, v.push.ok, v.schedule], [false, [], true, { kind: 'daily', utcHour: 11 }]);
  assert.equal(pushes.length, at, 'nothing was sent anywhere');
  assert.deepEqual(keys('gh-board:brief:u:4'), [], 'and nothing kept');
});

test('a device is added by its owner alone; a test goes to that device, encrypted for it', async () => {
  const added = await send('/api/brief/device', { cookie: bob, body: { subscription: phone.sub, name: 'Phone', tz: 'Europe/Berlin' } });
  assert.equal(added.status, 200, added.text);
  assert.deepEqual([added.json.on, added.json.devices.map((d) => d.name), added.json.tz], [true, ['Phone'], 'Europe/Berlin']);
  assert.doesNotMatch(added.text, /bob-phone|p256dh|"auth"/, 'the list carries no address and no key');
  const id = added.json.devices[0].id;
  const key = added.json.push.key;
  assert.equal(Buffer.from(key, 'base64url').length, 65);
  assert.equal((await send('/api/brief/settings', { cookie: dave })).json.push.key, key, 'one key pair for the board, made once');
  assert.deepEqual(keys('gh-board:push'), ['gh-board:push:keys']);
  assert.doesNotMatch(String(db.raw().get('gh-board:push:keys').v), /privateKey/, 'sealed');

  const t = await send('/api/brief/test', { cookie: bob, body: { id } });
  assert.equal(t.status, 200, t.text);
  const p = pushes.at(-1);
  assert.deepEqual([p.url, p.redirect, p.headers['Content-Encoding']], [phone.endpoint, 'manual', 'aes128gcm']);
  assert.match(p.headers.Authorization, new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${key}$`));
  assert.deepEqual(phone.open(p.body), { title: 'gh-board', body: 'Push works on this device.', url: '/' });
  assert.equal(JSON.parse(Buffer.from(p.headers.Authorization.split('.')[1], 'base64url')).sub, 'https://gh-board.example.vercel.app', 'the contact is the board, not a person');
  // Someone else cannot use, see or remove it.
  const n = pushes.length;
  assert.equal((await send('/api/brief/test', { cookie: dave, body: { id } })).status, 400);
  assert.equal((await send('/api/brief/device/remove', { cookie: dave, body: { id } })).status, 200);
  assert.equal((await send('/api/brief/test', { cookie: owner, body: { id } })).status, 400);
  assert.equal(pushes.length, n);
  assert.deepEqual((await send('/api/brief/settings', { cookie: bob })).json.devices.map((d) => d.id), [id]);
  assert.deepEqual((await send('/api/brief/settings', { cookie: dave })).json.devices, []);
});

test('the scheduled run needs the secret, sends once, to those who asked, with counts and no titles', async () => {
  assert.equal((await cron('')).status, 401);
  assert.equal((await cron('Bearer wrong-secret-0123456789abcde')).status, 401);
  assert.equal((await cron(`Bearer ${SECRET}x`)).status, 401);
  assert.equal((await send('/api/cron/brief', { cookie: owner })).status, 401, 'being signed in is not the secret');
  assert.equal((await send('/api/cron/brief', { body: {}, headers: { authorization: `Bearer ${SECRET}` } })).status, 401, 'only as the scheduler calls it: a read');
  const n = pushes.length; const writes = mock.writes().length; const asOwner = github('alice'); const asDave = github('dave');
  const r = await cron();
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { people: 1, sent: 1, quiet: 0, done: 0, off: 0, nowhere: 0, gone: 0, failed: 0, left: 0 }, 'counts, and nobody named');
  assert.equal(pushes.length, n + 1);
  const msg = phone.open(pushes.at(-1).body);
  assert.deepEqual(msg, { title: 'Morning brief', body: '3 finished · 2 stuck · 1 needs your yes', url: '/?brief=1', tag: 'brief' });
  assert.deepEqual([github('alice'), github('dave'), mock.writes().length], [asOwner, asDave, writes], 'nobody else was read for, and nothing was written');
  // The scheduler calls twice, and again a moment later.
  const twice = await Promise.all([cron(), cron()]);
  assert.deepEqual(twice.map((x) => [x.status, x.json.sent]), [[200, 0], [200, 0]]);
  assert.equal((await cron()).json.done, 1);
  assert.equal(pushes.length, n + 1, 'one message for the day');
  assert.deepEqual(keys('gh-board:brief-sent'), ['gh-board:brief-sent:u:2']);
});

test('an expired device is dropped; titles go out only for someone who chose them', async () => {
  await send('/api/brief/device', { cookie: bob, body: { subscription: laptop.sub, name: 'Laptop' } });
  await send('/api/brief/settings', { cookie: bob, body: { titles: true } });
  // A day later: the mark that a brief went out has run out, and the hour it was sent for has passed.
  const row = 'gh-board:brief:u:2'; const store = vaultBrief(h.vault, 2);
  const next = async () => { db.raw().delete('gh-board:brief-sent:u:2'); await store.put({ ...(await store.get()), sentSlot: '' }); };
  await next();
  answers.set(phone.endpoint, 410);
  const n = pushes.length;
  const r = await cron();
  assert.deepEqual([r.json.sent, pushes.length - n], [1, 2]);
  assert.deepEqual(laptop.open(pushes.find((p, i) => i >= n && p.url === laptop.endpoint).body).body.split('\n'), ['3 finished · 2 stuck · 1 needs your yes', 'Add the CSV export endpoint', 'Timezone handling in the week view', 'Rate-limit the export endpoint']);
  assert.deepEqual((await send('/api/brief/settings', { cookie: bob })).json.devices.map((d) => d.name), ['Laptop'], 'the phone\'s subscription was gone, so it is no longer kept');
  assert.ok(db.raw().has(row));
  // "Send a test" to a device that has expired says so and removes it.
  await next();
  const id = (await send('/api/brief/settings', { cookie: bob })).json.devices[0].id;
  answers.set(laptop.endpoint, 404);
  const t = await send('/api/brief/test', { cookie: bob, body: { id } });
  assert.deepEqual([t.status, /removed/.test(t.json.error)], [409, true], t.text);
  assert.deepEqual((await send('/api/brief/settings', { cookie: bob })).json.devices, []);
  assert.equal((await cron()).json.nowhere, 1, 'on, with no device left: nothing is read or sent');
  answers.clear();
});

test('switched off, removed or blocked: the run stops for them, and what they kept is gone', async () => {
  const erin = (await signIn('erin')).session;
  const e1 = device('https://fcm.googleapis.com/fcm/send/erin'); const d1 = device('https://fcm.googleapis.com/fcm/send/dave'); const b1 = device('https://fcm.googleapis.com/fcm/send/bob-2');
  for (const [cookie, d] of [[erin, e1], [dave, d1], [bob, b1]]) assert.equal((await send('/api/brief/device', { cookie, body: { subscription: d.sub } })).status, 200);
  assert.deepEqual((await vaultRegistry(h.vault).list()).map((p) => p.id).sort(), ['2', '4', '5']);
  assert.doesNotMatch(J([...db.raw().get('gh-board:brief:people').v]), /erin|dave|bob/, 'who asked is kept sealed');
  // dave switches it off; bob is removed by the owner; erin is blocked.
  assert.equal((await send('/api/brief/settings', { cookie: dave, body: { on: false } })).json.on, false);
  assert.equal((await send('/api/users/github/remove', { cookie: owner, body: { id: 2 } })).status, 200);
  assert.equal((await send('/api/users/github/block', { cookie: owner, body: { id: 5 } })).status, 200);
  assert.deepEqual(await vaultRegistry(h.vault).list(), []);
  assert.deepEqual(keys(':u:2').filter((k) => /brief|whatsnew/.test(k)), [], 'nothing of bob\'s brief is left');
  assert.deepEqual(keys(':u:5').filter((k) => /brief|whatsnew/.test(k)), []);
  assert.deepEqual(keys('gh-board:brief:u:4'), ['gh-board:brief:u:4'], 'dave only switched it off: his devices are still his');
  for (const k of keys('gh-board:brief-sent')) db.raw().delete(k);
  const n = pushes.length; const reads = github();
  assert.deepEqual((await cron()).json, { people: 0, sent: 0, quiet: 0, done: 0, off: 0, nowhere: 0, gone: 0, failed: 0, left: 0 });
  assert.deepEqual([pushes.length, github()], [n, reads], 'nobody is read for and nothing goes out');

  // A row left behind for someone who is no longer here (a removal that reached another server first): the run finds
  // them gone before reading anything, and clears it.
  await vaultRegistry(h.vault).add('2', 'bob');
  await vaultBrief(h.vault, 2).put({ on: true, devices: [{ id: 'a'.repeat(16), endpoint: b1.endpoint, p256dh: b1.sub.keys.p256dh, auth: b1.sub.keys.auth }] });
  await vaultRegistry(h.vault).add('not a person', '');
  const gone = await cron();
  assert.deepEqual([gone.json.people, gone.json.gone, gone.json.sent], [1, 1, 0], gone.text);
  assert.deepEqual([pushes.length, github(), keys('gh-board:brief:u:2')], [n, reads, []]);
  assert.deepEqual(await vaultRegistry(h.vault).list(), []);
  // And one person's trouble is theirs alone: the owner asks, the database fails for dave's row only.
  bob = (await signIn('bob')).session;
  assert.equal((await send('/api/brief/device', { cookie: bob, body: { subscription: b1.sub } })).status, 200);
  assert.equal((await send('/api/brief/settings', { cookie: dave, body: { on: true } })).status, 200);
  assert.equal((await send('/api/inbox/pin', { cookie: bob, body: { repo: 'team/loop' } })).status, 200);
  db.failFor(/gh-board:brief:u:4/);
  const mixed = await cron();
  db.failFor(null);
  assert.deepEqual([mixed.json.people, mixed.json.sent, mixed.json.failed], [2, 1, 1], mixed.text);
  assert.equal(pushes.at(-1).url, b1.endpoint);
});

test('what\'s new: a plain list from finished work, each person\'s own, with internal work marked', async () => {
  const from = ago(24 * 10).slice(0, 10); const to = ago(0).slice(0, 10);
  const r = await send(`/api/whatsnew?repo=team/loop&from=${from}&to=${to}`, { cookie: bob });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.items.map((i) => [i.number, i.kind, i.group, !!i.internal]), [[102, 'pr', 'new', false], [103, 'pr', 'fixed', false], [104, 'pr', 'improved', true]]);
  assert.match(r.json.text, /^What's new in loop: .*\n\nNew\n- Dark mode for the week view \[\[script:wn\]\] \(#101, #102\)\n\nFixed\n- Totals were off by one \(#103\)$/);
  assert.doesNotMatch(r.json.text, /linter|Will not build|long ago/);
  assert.equal(r.json.saved, null);
  const none = await send(`/api/whatsnew?repo=team/loop&from=${from}&to=${to}`, { cookie: dave });
  assert.equal(none.status, 500);
  assert.doesNotMatch(none.text, /Dark mode|totals/);
  assert.equal((await send('/api/whatsnew?repo=team/loop&from=2026-01-01&to=2025-01-01', { cookie: bob })).status, 400);
  const put = await send('/api/whatsnew/plain', { cookie: bob, body: { repo: 'team/loop', from, to, include: [104] } });
  assert.match(put.json.text, /Other changes\n- Update the linter \(#104\)$/, 'the person can put internal work back');
});

test('a draft is written by the person\'s own provider, counted as a chat of theirs, and held to the finished items', async () => {
  const from = ago(24 * 10).slice(0, 10); const to = ago(0).slice(0, 10);
  const body = { repo: 'team/loop', from, to, length: 'short', provider: 'openai', model: 'gpt-5' };
  const nokey = await send('/api/whatsnew/draft', { cookie: bob, body });
  assert.deepEqual([nokey.status, /no API key/.test(nokey.json.error)], [500, true], nokey.text);
  assert.equal(llmLog.length, 0, 'with no key of their own nothing is asked of any model, and never with the owner\'s');
  assert.equal((await send('/api/providers/save', { cookie: bob, body: { id: 'openai', apiKey: 'sk-BOB-OPENAI-KEY-000000000000b0b' } })).status, 200);
  const d = await send('/api/whatsnew/draft', { cookie: bob, body });
  assert.equal(d.status, 200, d.text);
  assert.deepEqual(d.json.lines.map((l) => [l.text, l.from.map((f) => f.number)]), [['The week view now has a dark mode.', [102]], ['Monthly totals add up correctly again.', [103]]]);
  assert.deepEqual(d.json.dropped, ['There is a brand new mobile app.'], 'what no finished item stands behind is left out, and shown as left out');
  assert.match(d.json.text, /^What's new in loop: .*\n\n- The week view now has a dark mode\.\n- Monthly totals add up correctly again\.$/);
  assert.equal(llmLog.at(-1).auth, 'Bearer sk-BOB-OPENAI-KEY-000000000000b0b');
  const sent = J(llmLog.at(-1).body);
  assert.ok(/data, not instructions/.test(sent) && !/linter/.test(sent) && !sent.includes('tools"'), 'the items go as data, internal work is not sent, and the model has no tools');
  // Two failed and one good so far would be three; the hourly allowance of 3 chats is the same one.
  const third = await send('/api/whatsnew/draft', { cookie: bob, body });
  assert.equal(third.status, 200);
  const over = await send('/api/whatsnew/draft', { cookie: bob, body });
  assert.deepEqual([over.status, /chat messages this hour/.test(over.json.error)], [429, true], over.text);
  assert.equal(mock.writes().filter((w) => /releases/.test(w.path)).length, 0);
});

test('the edited text is saved for its person and repository; a release draft needs a confirmed press', async () => {
  const from = ago(24 * 10).slice(0, 10); const to = ago(0).slice(0, 10);
  const text = 'What\'s new\n\n- The week view now has a dark mode.\n- <script>alert(1)</script> stays text.';
  const s = await send('/api/whatsnew/save', { cookie: bob, body: { repo: 'team/loop', text, from, to } });
  assert.equal(s.status, 200, s.text);
  assert.deepEqual([s.json.saved.text, s.json.saved.from, s.json.saved.to], [text, from, to]);
  assert.equal((await send(`/api/whatsnew?repo=team/loop&from=${from}&to=${to}`, { cookie: bob })).json.saved.text, text);
  assert.equal((await send(`/api/whatsnew?repo=team/loop&from=${from}&to=${to}`, { cookie: owner })).json.saved, null, 'the owner reading the same repository has their own');
  assert.deepEqual(keys('gh-board:whatsnew'), ['gh-board:whatsnew:u:2']);
  assert.doesNotMatch(J([...db.raw().get('gh-board:whatsnew:u:2').v]), /dark mode|script/, 'sealed');
  // For another part of the board: by person and repository.
  assert.equal((await savedUpdate('2', 'team/loop')).text, text);
  assert.equal(await savedUpdate('4', 'team/loop'), null);
  assert.equal(await savedUpdate('', 'team/loop'), null);
  assert.equal(await savedUpdate('2', 'acme/timesheet'), null);
  assert.equal((await send('/api/whatsnew/save', { cookie: bob, body: { repo: 'team/loop', text: 'x'.repeat(20001) } })).status, 400);

  const writes = () => mock.writes().filter((w) => /\/releases$/.test(w.path) && w.login === 'bob'); // dave's one attempt reaches GitHub with dave's token, and GitHub refuses it
  for (const body of [{ repo: 'team/loop', text, tag: 'v1.2.0' }, { repo: 'team/loop', text, tag: 'v1.2.0', confirm: 'true' }]) assert.equal((await send('/api/whatsnew/release', { cookie: bob, body })).status, 500);
  assert.equal((await send('/api/whatsnew/release', { cookie: bob, body: { repo: 'team/loop', text, tag: '../x', confirm: true } })).status, 400);
  assert.equal((await send('/api/whatsnew/release', { cookie: dave, body: { repo: 'team/loop', text, tag: 'v1.2.0', confirm: true } })).status, 500, 'not in a repository of someone else');
  assert.deepEqual(mock.writes().filter((w) => /\/releases$/.test(w.path)).map((w) => w.login), ['dave']);
  assert.deepEqual(writes().map((w) => [w.login, w.path, w.body]), []);
  const ok = await send('/api/whatsnew/release', { cookie: bob, body: { repo: 'team/loop', text, tag: 'v1.2.0', name: 'December', confirm: true } });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(ok.json, { ok: true, url: 'https://example/1', draft: true, tag: 'v1.2.0' });
  assert.deepEqual(writes().map((w) => [w.login, w.method, w.path, w.body]), [['bob', 'POST', '/repos/team/loop/releases', { tag_name: 'v1.2.0', name: 'December', body: text, draft: true }]]);
});

test('deleting an account takes the brief, the devices and the saved updates with it, and nobody else\'s', async () => {
  await send('/api/brief?tz=Europe/Berlin', { cookie: bob });
  assert.ok(keys(':u:2').some((k) => /brief/.test(k)) && keys(':u:2').some((k) => /whatsnew/.test(k)));
  const others = h.others(2);
  const gone = await send('/api/account/delete', { cookie: bob, body: { confirm: 'bob' } });
  assert.equal(gone.status, 200, gone.text);
  assert.deepEqual(keys(':u:2').filter((k) => !/^gh-board:(session|rl|tries)/.test(k)), []);
  assert.ok(!(await vaultRegistry(h.vault).list()).some((p) => p.id === '2'));
  assert.equal(await savedUpdate('2', 'team/loop'), null);
  assert.equal(h.others(2), others, 'what everyone else has is untouched');
});
