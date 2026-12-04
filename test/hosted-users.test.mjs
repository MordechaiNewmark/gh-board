// Multi-user on the hosted board: a member's accounts and keys live in their own encrypted database entry.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock, TOK, GOOD_KEY } from './mock.mjs';

const mock = await startMock();
// A stand-in for the Redis REST API: GET and SET on an in-memory map.
const DB_TOKEN = 'db-token-MOCK-0123456789';
const rows = new Map();
const db = http.createServer((req, res) => {
  let text = ''; req.on('data', (c) => (text += c));
  req.on('end', () => {
    if (req.headers.authorization !== `Bearer ${DB_TOKEN}`) { res.writeHead(401); return res.end('{}'); }
    const [cmd, k, ...rest] = JSON.parse(text);
    let result = 'OK';
    if (cmd === 'SET') { if (!(rest.includes('NX') && rows.has(k))) rows.set(k, rest[0]); }
    else if (cmd === 'GET') result = rows.get(k) ?? null;
    else if (cmd === 'MGET') result = [k, ...rest].map((x) => rows.get(x) ?? null);
    else if (cmd === 'DEL') result = Number(rows.delete(k));
    else if (cmd === 'INCR') { result = Number(rows.get(k) || 0) + 1; rows.set(k, String(result)); }
    else result = null;
    res.end(JSON.stringify({ result }));
  });
});
await new Promise((r) => db.listen(0, '127.0.0.1', r));
// github.com and api.github.com in one: bob signs in, and the mock API's users gain an id.
const github = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const send = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/login/oauth/access_token') return send({ access_token: TOK.bob });
  const r = await fetch(mock.base + req.url, { method: req.method, headers: { authorization: req.headers.authorization || '' }, ...(body && { body }) });
  const json = await r.json();
  if (req.url === '/user' && r.ok) json.id = json.login === 'bob' ? 2 : 1;
  send(json, r.status);
});
await new Promise((r) => github.listen(0, '127.0.0.1', r));
const gh = `http://127.0.0.1:${github.address().port}`;
const data = mkdtempSync(join(tmpdir(), 'ghb-hu-'));
const KEY = 'hosted-test-access-key-0123456789';
for (const k of Object.keys(process.env)) if (/_API_KEY$/.test(k)) delete process.env[k];
Object.assign(process.env, { HOSTED: '1', ACCESS_KEY: KEY, GH_BOARD_DATA_DIR: data, GITHUB_TOKEN: TOK.alice, GH_TOKEN: '', GITHUB_API_URL: gh, GITHUB_OAUTH_URL: gh, ANTHROPIC_BASE_URL: mock.base, CLAUDE_CODE_OAUTH_TOKEN: '', READ_ONLY: '', CHAT_MODE: '', GITHUB_CLIENT_ID: 'client-id', GITHUB_CLIENT_SECRET: 'oauth-secret', OWNER_GITHUB_LOGIN: 'alice', BLOCKED_GITHUB_LOGINS: '' });
Object.assign(process.env, { KV_REST_API_URL: `http://127.0.0.1:${db.address().port}`, KV_REST_API_TOKEN: DB_TOKEN });
const { handler } = await import('../server.mjs');
const server = http.createServer(handler);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
test.after(async () => { db.close(); server.close(); github.closeAllConnections(); github.close(); await mock.close(); rmSync(data, { recursive: true, force: true }); });

const HOST = 'gh-board.example.vercel.app';
const send = (path, { cookie = '', body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method: body ? 'POST' : 'GET', headers: { host: HOST, 'x-forwarded-proto': 'https', cookie, ...(body && { 'content-type': 'application/json' }) } }, (res) => {
    let text = ''; res.on('data', (c) => (text += c));
    res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, json, text }); });
  });
  req.on('error', reject); req.end(body ? JSON.stringify(body) : undefined);
});
const cookieOf = (res, name) => res.headers['set-cookie']?.find((c) => c.startsWith(`${name}=`))?.split(';')[0] || '';

test('a member signs in, saves their own Claude key, and it is kept encrypted in their own entry', async () => {
  const start = await send('/auth/github');
  const to = new URL(start.headers.location);
  assert.equal(to.searchParams.get('redirect_uri'), `https://${HOST}/auth/github/callback`);
  const back = await send(`/auth/github/callback?code=x&state=${to.searchParams.get('state')}`, { cookie: cookieOf(start, 'ghbo') });
  assert.match(back.headers['set-cookie'].find((c) => c.startsWith('ghbs=')), /HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+; Secure$/);
  const bob = cookieOf(back, 'ghbs');
  assert.deepEqual([...rows.keys()].filter((k) => k.startsWith('gh-board:state')), ['gh-board:state:u:2']);

  const before = (await send('/api/auth/status', { cookie: bob })).json;
  assert.deepEqual([before.member, before.login, before.claude.tail], [true, 'bob', '']);
  const saved = await send('/api/settings/claude', { cookie: bob, body: { method: 'apikey', secret: GOOD_KEY } });
  assert.equal(saved.status, 200, saved.text);
  assert.equal((await send('/api/settings/claude/test', { cookie: bob, body: {} })).json.ok, true);
  const stored = rows.get('gh-board:state:u:2');
  assert.ok(stored && !stored.includes(GOOD_KEY) && !stored.includes(TOK.bob), 'ciphertext only');
  assert.equal(rows.has('gh-board:state'), false, 'the owner\'s entry was not touched');
  assert.equal((await send('/api/auth/status', { cookie: bob })).json.claude.tail, '••••abcd');
  assert.equal((await send('/api/runner/start', { cookie: bob, body: { repo: 'bob/tool' } })).status, 403);
});
