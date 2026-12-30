// What the second security review found. The computer relay: a computer is answered only while its person is on the
// board, a pairing code dies with its person, a member's computer is counted, and its rows expire. An approval a
// member leaves unanswered gives their running place back. A member's saved entry does not grow through made-up
// repository choices.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { boot, sleep, HOST } from './open-harness.mjs';

const CALLS = 25;
const h = await boot({ GITHUB_SIGNUP: 'open', MEMBER_REQUESTS_PER_MINUTE: '100000', MEMBER_CHATS_PER_HOUR: '100000', GITHUB_SIGNINS_PER_ADDRESS: '100000', MEMBER_COMPUTER_CALLS_PER_MINUTE: String(CALLS), MEMBER_APPROVAL_SECONDS: '2' });
const { send, signIn, owner, db, mock, chat } = h;
test.after(() => h.close());
const J = JSON.stringify;
const rows = (text) => [...db.raw().keys()].filter((k) => k.includes(text)).sort();
const ok = async (s) => (await send('/api/auth/status', { cookie: s })).status;
const code = async (session) => (await send('/api/computer/code', { cookie: session, body: {} })).json.code;

/** A computer: its own key, paired with a code, and its signed calls. */
function computer(name) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  let id = ''; let last = 0;
  const signed = (path, body = {}) => {
    const raw = J(body); const ts = String((last = Math.max(Date.now(), last + 1)));
    const text = ['gh-board-connector/1', HOST, id, path, ts, createHash('sha256').update(raw).digest('hex')].join('\n');
    return send(path, { raw, origin: false, headers: { 'content-type': 'application/json', 'x-ghb-computer': id, 'x-ghb-time': ts, 'x-ghb-signature': sign(null, Buffer.from(text), privateKey).toString('base64url') } });
  };
  return {
    pair: async (c) => { const r = await send('/api/relay/pair', { body: { code: c, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), info: { name, folder: `C:/${name}`, repos: [] } }, origin: false }); id = r.json?.computer || ''; return r; },
    poll: () => signed('/api/relay/poll'), result: (job) => signed('/api/relay/result', { id: job, ok: true, data: {} }),
    get id() { return id; },
  };
}
const DAYS = 86_400_000;
let bob, dave, erin;

test('a paired computer: its rows are sealed and expire 90 days after it last asked, renewed by use', async () => {
  bob = (await signIn('bob')).session; dave = (await signIn('dave')).session; erin = (await signIn('erin')).session;
  const pc = computer('bob-pc');
  assert.equal((await pc.pair(await code(bob))).status, 200);
  assert.equal((await pc.poll()).status, 200);
  assert.equal((await send('/api/computer', { cookie: bob })).json.paired, true);
  const mine = [`gh-board:computer:${pc.id}`, `gh-board:computer-info:${pc.id}`, 'gh-board:computer-of:u:2'];
  for (const k of mine) { const x = db.raw().get(k).x; assert.ok(x > Date.now() + 89 * DAYS && x < Date.now() + 91 * DAYS, `${k} expires in 90 days`); }
  // Rows from before they had an expiry, or a day of use later: the next poll gives them the full time again.
  for (const k of mine) db.raw().get(k).x = 0;
  db.raw().delete(`gh-board:computer-fresh:${pc.id}`);
  assert.equal((await pc.poll()).status, 200);
  for (const k of mine) assert.ok(db.raw().get(k).x > Date.now() + 89 * DAYS, `${k} renewed`);
  const before = db.commands();
  assert.equal((await pc.poll()).status, 200);
  assert.ok(db.commands() - before <= 5, `an idle poll of a member's computer costs ${db.commands() - before} commands`);
  assert.equal((await send('/api/computer/unpair', { cookie: bob, body: {} })).status, 200);
  assert.deepEqual(rows('computer'), []);
});

test('a pairing code dies with its person: asked for before deleting or being blocked, it pairs nothing afterwards, nor after they join again', async () => {
  const [mine, theirs] = [await code(dave), await code(erin)];
  assert.deepEqual([rows('gh-board:pair:').length, rows('gh-board:pair-of:').length], [2, 2]);
  const kept = rows('gh-board:pair:').map((k) => [k, { ...db.raw().get(k) }]);
  assert.equal((await send('/api/account/delete', { cookie: dave, body: { confirm: 'dave' } })).status, 200);
  assert.equal((await send('/api/users/github/block', { cookie: owner, body: { id: 5 } })).status, 200);
  assert.deepEqual(rows('gh-board:pair:').concat(rows('gh-board:pair-of')), [], 'the codes are gone from the database');
  // And were a code's row still there (written by another instance as the person went), it pairs nothing: the person is asked for.
  for (const [k, v] of kept) db.raw().set(k, v);
  for (const c of [mine, theirs]) assert.equal((await computer('late-pc').pair(c)).status, 403);
  assert.deepEqual(rows('computer'), []);
  for (const [k] of kept) db.raw().delete(k);
  for (const c of [mine, theirs]) {
    const pc = computer('late-pc');
    const r = await pc.pair(c);
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error, 'That code is wrong or has expired. Get a new one from the hosted board.');
  }
  dave = (await signIn('dave')).session;
  assert.equal((await computer('late-pc').pair(mine)).status, 403, 'not for the new account either');
  assert.deepEqual(rows('computer'), []);
  // A new code replaces the one before it.
  const [first, second] = [await code(dave), await code(dave)];
  assert.equal((await computer('x').pair(first)).status, 403);
  const pc = computer('dave-pc');
  assert.equal((await pc.pair(second)).status, 200);
  assert.equal((await computer('y').pair(second)).status, 403, 'a code works once');
  assert.equal((await send('/api/computer/unpair', { cookie: dave, body: {} })).status, 200);
});

test('a computer whose person is no longer on the board is refused and forgotten, on every call, even if its rows were written back', async () => {
  for (const how of ['remove', 'block', 'delete']) {
    const session = how === 'delete' ? dave : (bob = (await signIn('bob')).session);
    const id = how === 'delete' ? 4 : 2;
    const pc = computer(`${how}-pc`);
    assert.equal((await pc.pair(await code(session))).status, 200);
    assert.equal((await pc.poll()).status, 200);
    // A code still out, pairing on another instance just as the person goes: the code is claimed, then the removal runs.
    const kept = [`gh-board:computer:${pc.id}`, `gh-board:computer-info:${pc.id}`, `gh-board:computer-of:u:${id}`].map((k) => [k, { ...db.raw().get(k) }]);
    const r = how === 'delete' ? await send('/api/account/delete', { cookie: session, body: { confirm: 'dave' } }) : await send(`/api/users/github/${how}`, { cookie: owner, body: { id } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(rows('computer'), [], `${how}: the computer goes with the person`);
    for (const [k, v] of kept) db.raw().set(k, v); // the pairing that finished a moment after
    const call = how === 'block' ? await pc.result('00000000-0000-4000-8000-000000000000') : await pc.poll();
    assert.equal(call.status, 410, `${how}: ${call.text}`);
    assert.equal(call.json.error, 'This computer is no longer paired with the hosted board.');
    assert.deepEqual(rows('computer'), [], `${how}: and its rows are forgotten`);
    assert.equal((await pc.poll()).status, 410);
    if (how === 'block') await send('/api/users/github/unblock', { cookie: owner, body: { id } });
  }
  bob = (await signIn('bob')).session; dave = (await signIn('dave')).session;
});

test('when the list of people cannot be asked, a member\'s computer is refused and nothing is forgotten; the owner\'s computer does not depend on it', async () => {
  const [pc, mine] = [computer('bob-pc'), computer('owner-pc')];
  assert.equal((await pc.pair(await code(bob))).status, 200);
  assert.equal((await mine.pair(await code(owner))).status, 200);
  const before = rows('computer');
  db.failFor(/gh-board:gh:users/);
  try {
    assert.equal((await pc.poll()).status, 503);
    assert.equal((await mine.poll()).status, 200);
  } finally { db.failFor(null); }
  assert.deepEqual(rows('computer').filter((k) => !k.includes('seen')), before.filter((k) => !k.includes('seen')));
  assert.equal((await pc.poll()).status, 200);
});

test('the calls of a member\'s computer are counted, with room for its normal once-a-second asking; the owner\'s are not', async () => {
  const [pc, mine] = [computer('dave-pc'), computer('owner-pc')];
  assert.equal((await pc.pair(await code(dave))).status, 200);
  assert.equal((await mine.pair(await code(owner))).status, 200);
  if (Date.now() % 60_000 > 50_000) await sleep(60_500 - (Date.now() % 60_000));
  const got = [];
  for (let i = 0; i < CALLS + 6; i++) got.push((await pc.poll()));
  const served = got.filter((r) => r.status === 200).length;
  assert.ok(served <= CALLS && served >= CALLS - 1, `${served} served`);
  const over = got.at(-1);
  assert.equal(over.status, 429);
  assert.match(over.json.error, /^This computer is asking too often\. It will try again in \d+ seconds?\.$/);
  for (let i = 0; i < CALLS + 6; i++) assert.equal((await mine.poll()).status, 200, 'the owner\'s computer');
  assert.equal(await ok(dave), 200, 'their own requests are counted apart');
  db.failFor(/gh-board:rl:pc:/);
  try { assert.equal((await computer('none').poll()).status, 401); assert.equal((await pc.poll()).status, 503, 'a count that cannot be kept refuses'); assert.equal((await mine.poll()).status, 200); } finally { db.failFor(null); }
  const { DEFAULTS } = await import('../limits.mjs');
  assert.ok(DEFAULTS.computerCalls >= 120, 'the default leaves room over one call a second');
});

test('an approval a member leaves unanswered is taken as no after the time allowed, said in the chat, and their running place is given back; the owner\'s waits', async () => {
  assert.equal((await send('/api/providers/save', { cookie: bob, body: { id: 'openai', apiKey: 'sk-BOB-OPENAI-KEY-000000000000b0b' } })).status, 200);
  const writes = mock.writes().length;
  const mine = chat(owner, { message: '[[script:mk]]', repo: 'shared/lib', provider: 'ai-gateway', model: 'openai/gpt-5', chatId: 'owner-wait-chat-001' });
  const ownerAsk = await mine.until((e) => e.type === 'approval');
  const c = chat(bob, { message: '[[script:mk]]', repo: 'shared/lib', provider: 'openai', model: 'gpt-5', chatId: 'bob-wait-chat-00001' });
  const ask = await c.until((e) => e.type === 'approval');
  const started = Date.now();
  assert.equal(rows('gh-board:rl:run:2').length, 1, 'the reply holds a place while it waits');
  const end = await Promise.race([c.done, sleep(9000).then(() => null)]);
  assert.ok(end, 'the reply ended by itself');
  assert.ok(Date.now() - started >= 1500, 'not before the time allowed');
  assert.match(J(end.events), /Nobody answered that request within 2 seconds, so it was taken as no and nothing was changed\. Ask again to do it\./);
  assert.ok(end.events.some((e) => e.type === 'done') || end.status === 200);
  assert.equal(mock.writes().length, writes, 'nothing was written');
  await sleep(300);
  assert.deepEqual(rows('gh-board:rl:run:2'), [], 'the place is free again');
  assert.notEqual((await send('/api/approve', { cookie: bob, body: { id: ask.id, ok: true } })).status, 200, 'a late yes is an answer to nothing');
  assert.equal(mock.writes().length, writes);
  // The owner's request has waited longer than that and is still there.
  assert.equal((await send('/api/approve', { cookie: owner, body: { id: ownerAsk.id, ok: true } })).status, 200);
  await mine.done;
  assert.equal(mock.writes().length, writes + 1);
});

test('a waiting approval ends at once when the reply is stopped: the person is blocked, or closes the page', async () => {
  const c = chat(bob, { message: '[[script:mk]]', repo: 'shared/lib', provider: 'openai', model: 'gpt-5', chatId: 'bob-wait-chat-00002' });
  await c.until((e) => e.type === 'approval');
  c.abort();
  await sleep(500);
  assert.deepEqual(rows('gh-board:rl:run:2'), [], 'closed page: place given back well before the time allowed');
  assert.equal((await send('/api/providers/save', { cookie: dave, body: { id: 'openai', apiKey: 'sk-DAVE-OPENAI-KEY-0000000000dave' } })).status, 200);
  const d = chat(dave, { message: '[[script:mk]]', repo: 'shared/lib', provider: 'openai', model: 'gpt-5', chatId: 'dave-wait-chat-0001' });
  const ask = await d.until((e) => e.type === 'approval');
  const writes = mock.writes().length;
  const at = Date.now();
  assert.equal((await send('/api/users/github/block', { cookie: owner, body: { id: 4 } })).status, 200);
  const end = await Promise.race([d.done, sleep(1500).then(() => null)]);
  assert.ok(end && Date.now() - at < 1500, 'blocked: the reply ended at once, not when the time ran out');
  assert.deepEqual(rows('gh-board:rl:run:4'), []);
  assert.equal(mock.writes().length, writes);
  assert.notEqual((await send('/api/approve', { cookie: owner, body: { id: ask.id, ok: true } })).status, 200);
  await send('/api/users/github/unblock', { cookie: owner, body: { id: 4 } });
});

test('a member\'s saved entry keeps at most 200 repository choices, the newest; the owner\'s are not capped', async () => {
  const size = () => db.raw().get('gh-board:state:u:2').v.length;
  for (let i = 0; i < 230; i++) {
    const r = await send('/api/repo/account', { cookie: bob, body: { repo: `open/${'r'.repeat(60)}${i}`, login: 'bob' } });
    assert.equal(r.status, 200, r.text);
    if (i === 199) var full = size();
  }
  const kept = Object.keys(h.stored(2).accounts.overrides);
  assert.equal(kept.length, 200);
  assert.ok(kept.includes(`open/${'r'.repeat(60)}229`) && !kept.includes(`open/${'r'.repeat(60)}0`) && !kept.includes(`open/${'r'.repeat(60)}29`), 'the oldest went');
  assert.ok(size() <= full + 200, `the entry stopped growing: ${full} then ${size()}`);
  // Choosing one again makes it the newest, not a second entry.
  await send('/api/repo/account', { cookie: bob, body: { repo: `open/${'r'.repeat(60)}30`, login: 'bob' } });
  assert.equal(Object.keys(h.stored(2).accounts.overrides).length, 200);
});
