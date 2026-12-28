import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyEvent, createConversations, fileConversations, keepTurns, trim, vaultConversations } from '../conversations.mjs';
import { createVault } from '../vault.mjs';
import { startRedis } from './mock-redis.mjs';

const root = mkdtempSync(join(tmpdir(), 'ghb-conv-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const files = (o) => fileConversations(join(root, `s${++n}`), o);
const ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const say = (message, extra = {}) => ({ id: ID, repo: 'acme/app', message, messageId: `m-${message}`, turns: [], claude: true, ...extra });

test('a turn is saved when it starts, while it runs and when it ends', async () => {
  const store = files(); const c = createConversations({ everyMs: 20 });
  const r = await c.record(store, 'owner', say('Plan   the\nlogin page'));
  let saved = await c.read(store, ID);
  assert.equal(saved.title, 'Plan the login page');
  assert.equal(saved.messages[0].text, 'Plan   the\nlogin page');
  r.event({ type: 'session', sessionId: 's1' }); r.event({ type: 'text', text: 'One' });
  await new Promise((x) => setTimeout(x, 120));
  saved = await c.read(store, ID);
  assert.deepEqual([saved.sessionId, saved.messages[1].parts], ['s1', [{ type: 'text', text: 'One' }]]);
  r.event({ type: 'tool', id: 't1', name: 'create_issue', input: { title: 'x' } });
  r.event({ type: 'approval', id: 'ap', toolUseId: 't1', tool: 'create_issue', input: { title: 'x' } });
  c.approved('someone-else', 'ap', true); c.approved('owner', 'ap', false);
  await r.end(); r.event({ type: 'text', text: 'late' });
  saved = await c.read(store, ID);
  assert.equal(saved.messages[1].parts[1].approval.state, 'rejected');
  assert.equal(saved.messages[1].parts[1].result, 'Stopped', 'an unfinished tool call does not look like it is still running');
  assert.equal(saved.messages[1].parts.length, 2);
});

test('events build the same parts the browser shows', () => {
  const parts = [];
  for (const e of [{ type: 'delta', text: 'a' }, { type: 'delta', text: 'b' }, { type: 'text', text: 'c' }, { type: 'tool', id: 'x', name: 'generate_file', input: {} }, { type: 'file', name: 'a.md', size: 3 }, { type: 'tool_result', id: 'x' }, { type: 'done', error: 'boom' }]) applyEvent(parts, e);
  assert.equal(applyEvent(parts, { type: 'progress' }), false);
  assert.deepEqual(parts, [{ type: 'text', text: 'ab\n\nc' }, { type: 'tool-call', id: 'x', name: 'generate_file', args: {}, file: { name: 'a.md', size: 3 }, result: 'Done' }, { type: 'text', text: 'Error: boom' }]);
});

test('an edited or retried message replaces the turns after it', () => {
  const m = ['u1', 'a1', 'u2', 'a2', 'u3', 'a3'].map((id) => ({ id, role: id[0] === 'u' ? 'user' : 'assistant' }));
  const ids = (x) => x.map((y) => y.id).join();
  assert.equal(ids(keepTurns(m, ['u1', 'u2', 'u3'])), 'u1,a1,u2,a2,u3,a3');
  assert.equal(ids(keepTurns(m, ['u1'])), 'u1,a1');
  assert.equal(ids(keepTurns(m, [])), '');
  assert.equal(ids(keepTurns(m.slice(2), ['u1', 'u2'])), 'u2,a2', 'older turns may have been cut from the saved copy');
});

test('a very long chat keeps its newest messages and starts with the user', () => {
  const m = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'x'.repeat(100), i }));
  const t = trim(m, 500);
  assert.equal(t[0].role, 'user'); assert.equal(t.at(-1).i, 9); assert.ok(t.length < 10);
  assert.equal(trim(m).length, 10);
});

test('list, rename and delete; a chat deleted while it runs stays deleted', async () => {
  const store = files(); const c = createConversations({ everyMs: 5 });
  const r = await c.record(store, 'owner', say('first'));
  await c.rename(store, 'owner', ID, '  My chat ');
  r.event({ type: 'text', text: 'x' }); await r.end();
  assert.equal((await c.list(store))[0].title, 'My chat', 'a rename during a reply is kept');
  await assert.rejects(c.rename(store, 'owner', ID, '   '), /Type a name/);
  const again = await c.record(store, 'owner', say('second', { turns: ['m-first'] }));
  assert.equal((await c.read(store, ID)).messages.length, 4);
  await c.remove(store, 'owner', ID);
  again.event({ type: 'text', text: 'x' }); await again.end(); await new Promise((x) => setTimeout(x, 30));
  assert.deepEqual(await c.list(store), []);
  await assert.rejects(c.read(store, ID), /no longer exists/);
});

test('ids cannot name another file, and a damaged index is rebuilt', async () => {
  const dir = join(root, 'idx'); const c = createConversations();
  await (await c.record(fileConversations(dir), 'owner', say('hello'))).end();
  for (const bad of ['../x', '..\\..\\secret', 'index', '', null, 'a/b/c/d/e/f']) await assert.rejects(async () => c.read(fileConversations(dir), bad), /not a conversation/);
  writeFileSync(join(dir, 'index.json'), '{oops');
  assert.equal((await c.list(fileConversations(dir)))[0].title, 'hello');
});

test('a limit drops the oldest', async () => {
  const store = files({ max: 2 }); let t = 0; const c = createConversations({ now: () => ++t });
  for (const x of ['one', 'two', 'three']) await (await c.record(store, 'owner', say(x, { id: `chat-id-${x}` }))).end();
  assert.deepEqual((await c.list(store)).map((x) => x.title), ['three', 'two']);
});

test('a storage failure is reported once and does not stop the chat', async () => {
  const told = []; const c = createConversations({ everyMs: 1 });
  const r = await c.record({ get: async () => null, put: async () => { throw new Error('disk full'); } }, 'owner', say('x'), (e) => told.push(e));
  r.event({ type: 'text', text: 'y' }); await r.end();
  assert.deepEqual(told, ['disk full']);
});

test('hosted: encrypted, separate per user, unreadable under another access key', async () => {
  const db = await startRedis();
  const env = () => ({ KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
  const vault = createVault('access-key-number-one', env()); const c = createConversations();
  const owner = vaultConversations(vault, undefined); const bob = vaultConversations(vault, 7);
  await (await c.record(owner, 'owner', say('the secret plan'))).end();
  assert.equal((await c.list(owner)).length, 1);
  assert.deepEqual(await c.list(bob), []);
  await assert.rejects(c.read(bob, ID), /no longer exists/);
  assert.ok(!db.dump().includes('secret plan') && !db.dump().includes('acme/app'));
  assert.deepEqual(await c.list(vaultConversations(createVault('another-access-key', env()), undefined)), []);
  await c.remove(owner, 'owner', ID);
  assert.deepEqual(await c.list(owner), []);
  await db.close();
});
