// Sign in with Google on the hosted board: https redirect address, Secure cookies, and a database entry per Google id.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock, TOK, GOOD_KEY } from './mock.mjs';
import { startRedis } from './mock-redis.mjs';
import { startGoogle, CLIENT_ID, CLIENT_SECRET } from './mock-google.mjs';

const [mock, db, google] = [await startMock(), await startRedis(), await startGoogle()];
const data = mkdtempSync(join(tmpdir(), 'ghb-hg-'));
for (const k of Object.keys(process.env)) if (/_API_KEY$/.test(k)) delete process.env[k];
Object.assign(process.env, { HOSTED: '1', ACCESS_KEY: 'hosted-test-access-key-0123456789', GH_BOARD_DATA_DIR: data, GITHUB_TOKEN: TOK.alice, GH_TOKEN: '', GITHUB_API_URL: mock.base, ANTHROPIC_BASE_URL: mock.base, CLAUDE_CODE_OAUTH_TOKEN: '', READ_ONLY: '', CHAT_MODE: '',
  GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '', OWNER_GITHUB_LOGIN: '', LOGIN_METHODS: 'google', GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: CLIENT_SECRET, GOOGLE_OAUTH_URL: google.base, OWNER_GOOGLE_SUB: '', BLOCKED_GOOGLE_ACCOUNTS: '', ALLOWED_GOOGLE_ACCOUNTS: '',
  KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
const { handler } = await import('../server.mjs');
const server = http.createServer(handler);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
test.after(async () => { server.closeAllConnections(); server.close(); google.close(); await db.close(); await mock.close(); rmSync(data, { recursive: true, force: true }); });

const HOST = 'gh-board.example.vercel.app';
const send = (path, { cookie = '', body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method: body ? 'POST' : 'GET', headers: { host: HOST, 'x-forwarded-proto': 'https', cookie, ...(body && { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }) } }, (res) => {
    let text = ''; res.on('data', (c) => (text += c));
    res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, json, text }); });
  });
  req.on('error', reject); req.end(body ? JSON.stringify(body) : undefined);
});
const setCookie = (res, name) => res.headers['set-cookie']?.find((c) => c.startsWith(`${name}=`)) || '';
async function signIn(sub) {
  const start = await send('/auth/google');
  assert.match(setCookie(start, 'ghbg'), /HttpOnly; SameSite=Lax; .*; Secure$/);
  const to = new URL(start.headers.location);
  assert.equal(to.searchParams.get('redirect_uri'), `https://${HOST}/auth/google/callback`);
  const back = await send(`/auth/google/callback?${new URLSearchParams({ state: to.searchParams.get('state'), code: google.agree(to, { sub, email: `p${sub.at(-1)}@example.com` }) })}`, { cookie: setCookie(start, 'ghbg').split(';')[0] });
  assert.match(setCookie(back, 'ghbs'), /HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+; Secure$/);
  return setCookie(back, 'ghbs').split(';')[0];
}

test('Google members keep their own encrypted entry, even when their ids differ only in the last digit', async () => {
  const [a, b] = [await signIn('112233445566778899001'), await signIn('112233445566778899002')];
  const first = (await send('/api/auth/status', { cookie: a })).json;
  assert.deepEqual([first.member, first.connected], [true, false]);
  assert.equal((await send('/api/auth/token', { cookie: a, body: { token: TOK.bob } })).status, 200);
  assert.equal((await send('/api/settings/claude', { cookie: a, body: { method: 'apikey', secret: GOOD_KEY } })).status, 200);
  assert.match(db.dump(), /gh-board:state:u:g-112233445566778899001"/);
  assert.ok(!db.dump().includes(TOK.bob) && !db.dump().includes(GOOD_KEY), 'ciphertext only');
  assert.equal((await send('/api/auth/status', { cookie: a })).json.login, 'bob');
  const second = (await send('/api/auth/status', { cookie: b })).json;
  assert.deepEqual([second.connected, second.claude.tail], [false, '']);
});
