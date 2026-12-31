// Both ends of the connector against an in-memory database. No network beyond this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createRelay, signedText, RelayError, IDLE_POLL_S } from '../relay.mjs';
import { createConnector, boardOrigin } from '../connector.mjs';
import { createVault } from '../vault.mjs';
import { startRedis } from './mock-redis.mjs';

const db = await startRedis();
const vault = createVault('hosted-access-key', { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
const relay = createRelay({ vault, waitMs: 6000 });
const server = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (!relay.handles(req.url)) return send(404, {});
  try { send(200, await relay.handle(req.url, { host: req.headers.host, path: req.url, headers: req.headers, raw, address: 'a' })); }
  catch (e) { send(e instanceof RelayError ? e.status : 500, { error: e.message }); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const host = `127.0.0.1:${server.address().port}`; const address = `http://${host}`;
const root = mkdtempSync(join(tmpdir(), 'ghb-conn-'));
const open = [];
test.after(async () => { for (const c of open) c.stop(); server.closeAllConnections(); server.close(); await db.close(); rmSync(root, { recursive: true, force: true }); });

let n = 0;
function computer(actions = {}) {
  const dir = mkdtempSync(join(root, 'c'));
  const c = createConnector({ dir, actions, info: () => ({ folder: 'D:\\code', repos: [{ repo: `acme/r${++n && 1}`, path: 'D:\\code\\acme\\r1', state: 'linked' }] }) });
  open.push(c);
  return { c, dir };
}
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 40)); } };

test('the board address must be https', () => {
  assert.equal(boardOrigin('my-board.vercel.app/x?y'), 'https://my-board.vercel.app');
  for (const bad of ['http://my-board.vercel.app', 'https://u:p@x.test', 'ftp://x.test', '']) assert.throws(() => boardOrigin(bad));
});

test('pair, ask, answer; unknown actions and errors stay contained', async () => {
  const seen = [];
  const { c, dir } = computer({ search: (a) => { seen.push(a); return `found ${a.pattern}`; }, read: () => { throw new Error('acme/x is not cloned on this computer.'); }, clone: () => 'x'.repeat(800_000) });
  assert.deepEqual(await relay.status(), { paired: false, database: true });
  const { code } = await relay.newCode();
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal((await c.pair({ address, code: code.toLowerCase() })).paired, true);
  const s = await until(async () => { const x = await relay.status(); return x.online && x; });
  assert.deepEqual([s.folder, s.repos[0].repo], ['D:\\code', 'acme/r1']);
  assert.equal(await relay.ask(undefined, 'search', { pattern: 'TODO' }), 'found TODO');
  assert.deepEqual(seen, [{ pattern: 'TODO' }]);
  await assert.rejects(relay.ask(undefined, 'read', {}), /not cloned on this computer/);
  await assert.rejects(relay.ask(undefined, 'clone', {}), /too large/);
  await assert.rejects(relay.ask(undefined, 'status', {}), /does not do that/, 'the computer has the last word');
  await assert.rejects(relay.ask(undefined, 'shell', { cmd: 'dir' }), /not something the connector can do/);
  await assert.rejects(relay.ask(7, 'search', {}), /No computer is connected/, "another user cannot use it");
  assert.ok(!/TODO|D:\\\\code|acme/.test(db.dump()), 'the database holds ciphertext only');

  // Requests nobody else can make, or repeat.
  const saved = JSON.parse(readFileSync(join(dir, '.connector.json'), 'utf8'));
  const { privateKey } = generateKeyPairSync('ed25519');
  const { createPrivateKey } = await import('node:crypto');
  const mine = createPrivateKey({ key: Buffer.from(saved.privateKey, 'base64url'), format: 'der', type: 'pkcs8' });
  const poll = (key, { ts = Date.now() + 2000, h = host, body = '{}', sent = body } = {}) => fetch(`${address}/api/relay/poll`, { method: 'POST', body: sent, headers: { 'x-ghb-computer': saved.computer, 'x-ghb-time': String(ts), 'x-ghb-signature': sign(null, Buffer.from(signedText({ host: h, computer: saved.computer, path: '/api/relay/poll', ts: String(ts), body })), key).toString('base64url') } });
  c.stop();
  assert.equal((await poll(privateKey)).status, 401, 'another key');
  assert.equal((await poll(mine, { h: 'other.test' })).status, 401, 'signed for another host');
  assert.equal((await poll(mine, { sent: '{"info":{}}' })).status, 401, 'changed body');
  assert.equal((await poll(mine, { ts: Date.now() - 120_000 })).status, 401, 'too old');
  const ts = Date.now() + 5000;
  assert.equal((await poll(mine, { ts })).status, 200);
  assert.equal((await poll(mine, { ts })).status, 401, 'replayed');
});

test('codes work once, expire, and cannot be guessed at speed', async () => {
  const a = computer().c; const b = computer().c;
  const { code } = await relay.newCode(5);
  await a.pair({ address, code });
  await assert.rejects(b.pair({ address, code }), /wrong or has expired/);
  const late = await relay.newCode(6);
  db.advance(601_000);
  await assert.rejects(b.pair({ address, code: late.code }), /wrong or has expired/);
  await assert.rejects(b.pair({ address, code: 'short' }), /12-character/);
  let last; for (let i = 0; i < 25; i++) last = await b.pair({ address, code: 'AAAABBBBCCCC' }).catch((e) => e);
  assert.match(last.message, /Too many attempts/);
  db.advance(901_000);
});

test('either side can end it, and a new computer replaces the old one', async () => {
  const a = computer(); const b = computer();
  await a.c.pair({ address, code: (await relay.newCode(8)).code });
  await b.c.pair({ address, code: (await relay.newCode(8)).code });
  a.c.start();
  await until(() => !a.c.view().paired);
  assert.match(a.c.view().error, /removed this computer/);
  assert.equal(existsSync(join(a.dir, '.connector.json')), false);
  await b.c.unpair();
  assert.equal((await relay.status(8)).paired, false);
});

test('an idle computer costs two database commands per poll', async () => {
  const { c } = computer();
  await c.pair({ address, code: (await relay.newCode(9)).code });
  await until(() => c.view().connected);
  c.stop(); db.advance(121_000); // nobody is at the hosted board any more
  // A poll that was on its way when it stopped still finishes: count only once the database is quiet.
  for (let n = -1; n !== db.commands();) { n = db.commands(); await new Promise((r) => setTimeout(r, 200)); }
  const before = db.commands();
  c.start(); await new Promise((r) => setTimeout(r, 300)); c.stop();
  assert.equal(db.commands() - before, 2);
  assert.equal(IDLE_POLL_S, 20);
});
