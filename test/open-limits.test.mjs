// What every member is held to on the hosted board, counted in the shared database: requests a minute, chat messages
// an hour, replies at once (per person, and for all members on one instance), stored chats, the size of a request,
// sign-ins from one address. Never the owner. When the count cannot be kept, the request is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, sleep } from './open-harness.mjs';

const PER_MINUTE = 40, PER_HOUR = 6;
const h = await boot({ GITHUB_SIGNUP: 'open', MEMBER_REQUESTS_PER_MINUTE: String(PER_MINUTE), MEMBER_CHATS_PER_HOUR: String(PER_HOUR), MEMBER_RUNNING_CHATS_PER_INSTANCE: '3', MEMBER_STORAGE_MB: '1', GITHUB_SIGNINS_PER_ADDRESS: '4' });
const { send, signIn, owner, db, llmLog, chat } = h;
test.after(() => h.close());
const minute = () => Math.floor(Date.now() / 60_000);
/** Start early in a minute, so a count is not split over two. */
const freshMinute = async (need = 20_000) => { const left = 60_000 - (Date.now() % 60_000); if (left < need) await sleep(left + 50); };
const key = (session, name) => send('/api/providers/save', { cookie: session, body: { id: 'openai', apiKey: `sk-${name}-OPENAI-KEY-0000000000000000` } });
const say = (session, id, script = 'hello', extra = {}) => chat(session, { message: `[[script:${script}]]`, repo: 'open/thing', provider: 'openai', model: 'gpt-5', chatId: id, ...extra });
let bob, dave, erin, carol;

test('GITHUB_SIGNUP=open opens the board until the owner chooses; then the stored choice wins over it', async () => {
  const before = (await send('/api/users', { cookie: owner })).json.github.signup;
  assert.deepEqual([before.mode, before.source, before.default, before.cap], ['open', 'default', 'open', 200]);
  bob = (await signIn('bob')).session;
  assert.ok(bob);
  await send('/api/users/github/signup', { cookie: owner, body: { mode: 'invited' } });
  assert.equal((await signIn('dave')).status, 403, 'the owner closed it, whatever the variable says');
  await send('/api/users/github/signup', { cookie: owner, body: { mode: 'open' } });
  dave = (await signIn('dave')).session; erin = (await signIn('erin')).session; carol = (await signIn('carol')).session;
  assert.ok(dave && erin && carol);
  for (const [s, n] of [[bob, 'BOB'], [dave, 'DAVE'], [erin, 'ERIN'], [carol, 'CAROL']]) assert.equal((await key(s, n)).status, 200);
});

test('sign-ins from one address are limited, whoever they are for; another address is not affected', async () => {
  const ip = '203.0.113.7';
  const got = [];
  for (let i = 0; i < 6; i++) got.push(await signIn(i % 2 ? 'bob' : 'nobody-with-this-code', { ip }));
  assert.deepEqual(got.map((r) => r.status), [401, 200, 401, 200, 429, 429]);
  assert.match(got[4].text, /Too many sign-ins from your network\. Try again in \d+ (seconds|minutes)\./);
  assert.ok(Number(got[4].headers['retry-after']) >= 1);
  assert.equal(got[5].session, '');
  assert.equal((await signIn('bob', { ip: '203.0.113.8' })).status, 200);
  assert.ok(!db.dump().includes(ip), 'the address itself is not stored');
});

test('requests a minute: the one over the limit gets a plain 429 saying when to try again, costs less than a served one, and touches nobody else', async () => {
  await freshMinute();
  const at = minute();
  await sleep(50);
  let served = 0, refused = null;
  for (let i = 0; i < PER_MINUTE + 5 && !refused; i++) { const r = await send('/api/auth/status', { cookie: erin }); if (r.status === 200) served += 1; else refused = r; }
  assert.equal(refused?.status, 429);
  assert.match(refused.json.error, new RegExp(`^Too many requests: this board takes ${PER_MINUTE} a minute from one person\\. Try again in \\d+ seconds?\\.$`));
  assert.ok(Number(refused.headers['retry-after']) >= 1 && Number(refused.headers['retry-after']) <= 60);
  if (minute() === at) assert.ok(served <= PER_MINUTE && served >= PER_MINUTE - 12, `served ${served}`); // the requests of the test above count too
  const page = await send('/', { cookie: erin });
  assert.equal(page.status, 429);
  assert.match(page.headers['content-type'], /text\/plain/);
  const before = db.commands();
  await send('/api/repos', { cookie: erin });
  assert.ok(db.commands() - before <= 3, `a refused request costs ${db.commands() - before} commands`);
  assert.equal((await send('/api/auth/status', { cookie: dave })).status, 200, 'another member');
  for (let i = 0; i < PER_MINUTE + 10; i++) assert.equal((await send('/api/auth/status', { cookie: owner })).status, 200, 'never the owner');
});

test('when the count cannot be kept nothing is let through for a member, and the owner is not affected', async () => {
  const sent = llmLog.length;
  db.failFor(/gh-board:rl:/);
  try {
    const r = await send('/api/repos', { cookie: dave });
    assert.equal(r.status, 503);
    assert.equal(r.json.error, 'The board could not check its limits just now, so it did not carry this out. Try again in a moment.');
    assert.equal((await send('/api/providers/save', { cookie: dave, body: { id: 'openai', apiKey: 'sk-CHANGED-DURING-OUTAGE-000000000' } })).status, 503);
    assert.equal((await say(dave, 'dave-outage-chat-01').done).status, 503);
    const tried = await signIn('bob');
    assert.deepEqual([tried.status, tried.session], [503, '']);
    assert.equal((await send('/api/repos', { cookie: owner })).status, 200);
    assert.equal((await send('/api/users', { cookie: owner })).status, 200);
  } finally { db.failFor(null); }
  assert.equal(llmLog.length, sent, 'no model was called');
  assert.equal((await send('/api/repos', { cookie: dave })).status, 200);
  assert.ok(!JSON.stringify(h.stored(4)).includes('CHANGED-DURING-OUTAGE'));
});

test('the size of a request: 256 KB for a member, 4 MB for a chat message; the owner keeps the old allowance', async () => {
  const big = 'x'.repeat(300_000);
  const r = await send('/api/issue/create', { cookie: dave, body: { repo: 'open/thing', title: 't', body: big } });
  assert.equal(r.status, 413);
  assert.equal(r.json.error, 'That is too much to send at once. The most this board takes in one request here is 256 KB.');
  const c = await say(dave, 'dave-big-chat-00001', 'hello', { message: 'y'.repeat(4_100_000) }).done;
  assert.equal(c.status, 413);
  assert.match(c.json.error, /is 4 MB\.$/);
  // Not said in Content-Length: counted as it comes.
  const chunked = await send('/api/issue/create', { cookie: dave, body: { repo: 'open/thing', title: 't', body: big }, headers: { 'transfer-encoding': 'chunked' } });
  assert.equal(chunked.status, 413);
  const mine = await send('/api/conversation/rename', { cookie: owner, body: { id: 'no-such-chat-000001', title: big } });
  assert.notEqual(mine.status, 413);
});

test('chat messages an hour: the one over the limit is refused before any model is called', async () => {
  for (let i = 0; i < PER_HOUR; i++) assert.equal((await say(bob, `bob-hour-chat-0000${i}`).done).status, 200);
  const sent = llmLog.length;
  const over = await say(bob, 'bob-hour-chat-over1').done;
  assert.equal(over.status, 429);
  assert.match(over.json.error, new RegExp(`^You have sent ${PER_HOUR} chat messages this hour, the most this board takes from one person\\. Try again in \\d+ (seconds|minutes)\\.$`));
  assert.ok(Number(over.headers['retry-after']) >= 1);
  assert.equal(llmLog.length, sent);
  assert.equal((await say(dave, 'dave-hour-chat-0001').done).status, 200, 'another member');
});

test('replies at once: two for one person; all members together stay under the instance ceiling, which never stops the owner', async () => {
  const a = say(carol, 'carol-run-chat-0001', 'slow'); const b = say(carol, 'carol-run-chat-0002', 'slow');
  await Promise.all([a.until((e) => e.type === 'delta'), b.until((e) => e.type === 'delta')]);
  const third = await say(carol, 'carol-run-chat-0003').done;
  assert.equal(third.status, 429);
  assert.equal(third.json.error, '2 of your chats are already being answered, the most this board runs for one person at once. Wait for one to finish, or stop it, then send again.');
  // Dave takes the third and last place on this instance; erin's minute may still be used up, so dave again.
  const d = say(dave, 'dave-run-chat-00001', 'slow');
  await d.until((e) => e.type === 'delta');
  const fourth = await say(dave, 'dave-run-chat-00002').done;
  assert.equal(fourth.status, 429);
  assert.equal(fourth.json.error, 'This board is answering as many chats as it can right now. Try again in a minute.');
  const mine = await chat(owner, { message: '[[script:hello]]', repo: 'open/thing', provider: 'ai-gateway', model: 'openai/gpt-5', chatId: 'owner-run-chat-0001' }).done;
  assert.equal(mine.status, 200, 'the owner has room');
  assert.ok(mine.events.some((e) => e.type === 'delta'));
  // A stopped reply gives its place back at once.
  a.abort(); d.abort();
  await sleep(400);
  const next = await say(carol, 'carol-run-chat-0004').done;
  assert.equal(next.status, 200, JSON.stringify(next.json));
  b.abort();
  await sleep(300);
  assert.deepEqual([...db.raw().keys()].filter((k) => k.startsWith('gh-board:rl:run:')), [], 'no place is left taken');
});

test('stored chats: the total size is capped per person, the oldest go first, and nobody else\'s are touched', async () => {
  const mine = () => [...db.raw()].filter(([k]) => /chat|conv/.test(k) && /:u:3(:|$)/.test(k) && !k.includes(':rl:'));
  const size = () => mine().reduce((n, [, r]) => n + (typeof r.v === 'string' ? r.v.length : 0), 0);
  const others = () => JSON.stringify([...db.raw()].filter(([k]) => /chat|conv/.test(k) && !/:u:3(:|$)/.test(k) && !k.includes(':rl:')).map(([k, r]) => [k, r.v instanceof Map ? [...r.v] : r.v]));
  const before = others();
  await send('/api/users/github/signup', { cookie: owner, body: { mode: 'open' } });
  // Carol has sent three messages this hour; three more are allowed.
  for (let i = 0; i < 3; i++) assert.equal((await say(carol, `carol-big-chat-0000${i}`, 'hello', { message: `${'z'.repeat(350_000)} [[script:hello]]` }).done).status, 200);
  assert.ok(size() <= 1_000_000, `kept ${size()} bytes`);
  const list = (await send('/api/conversations', { cookie: carol })).text;
  assert.ok(list.includes('carol-big-chat-00002') && !list.includes('carol-big-chat-00000'), 'the newest stay, the oldest went');
  assert.ok(!db.raw().has([...db.raw().keys()].find((k) => k.includes('carol-big-chat-00000')) || 'none'));
  assert.equal(others(), before);
});
