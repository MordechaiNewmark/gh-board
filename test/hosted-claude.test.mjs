// Hosted Claude on a subscription (opt-in): the chat goes to Claude Code, which gets the token and nothing else secret.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock, TOK } from './mock.mjs';
import { hostedClaude } from '../hosted.mjs';

const mock = await startMock();
const rows = new Map();
const db = http.createServer((req, res) => {
  let text = ''; req.on('data', (c) => (text += c));
  req.on('end', () => {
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
const data = mkdtempSync(join(tmpdir(), 'ghb-hc-'));
const dump = join(data, 'agent.json');
const stub = join(data, 'claude.mjs');
writeFileSync(stub, `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(dump)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env, cwd: process.cwd() }));
process.exit(1);
`);
const KEY = 'hosted-test-access-key-0123456789';
const OAUTH = 'sk-ant-oat-MOCK-0123456789abcdef';
const SECRETS = { REDIS_URL: 'redis://user:redis-secret-MOCK@db', KV_URL: 'redis://kv-secret-MOCK@db', KV_REST_API_READ_ONLY_TOKEN: 'kv-read-secret-MOCK' };
for (const k of Object.keys(process.env)) if (/_API_KEY$/.test(k)) delete process.env[k];
Object.assign(process.env, { HOSTED: '1', ACCESS_KEY: KEY, GH_BOARD_DATA_DIR: data, GITHUB_TOKEN: TOK.alice, GH_TOKEN: '', GITHUB_API_URL: mock.base, READ_ONLY: '', CHAT_MODE: '', CLAUDE_MODEL: '', CLAUDE_CODE_OAUTH_TOKEN: OAUTH, HOSTED_CLAUDE_BIN: stub, ...SECRETS });
Object.assign(process.env, { KV_REST_API_URL: `http://127.0.0.1:${db.address().port}`, KV_REST_API_TOKEN: 'db-token-MOCK-0123456789' });
const { handler } = await import('../server.mjs');
const server = http.createServer(handler);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
test.after(async () => { db.close(); server.close(); await mock.close(); rmSync(data, { recursive: true, force: true, maxRetries: 5 }); });

const HOST = 'gh-board.example.vercel.app';
const send = (path, { headers = {}, body, form } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method: body || form ? 'POST' : 'GET', headers: { host: HOST, 'x-forwarded-proto': 'https', ...(form && { 'content-type': 'application/x-www-form-urlencoded' }), ...((body || form) && { 'sec-fetch-site': 'same-origin' }), ...headers } }, (res) => {
    let text = ''; res.on('data', (c) => (text += c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
  });
  req.on('error', reject); req.end(form || (body ? JSON.stringify(body) : undefined));
});

test('nothing changes without a token', () => {
  assert.equal(hostedClaude({}), null);
  assert.deepEqual(hostedClaude({ CLAUDE_CODE_OAUTH_TOKEN: OAUTH, HOSTED_CLAUDE_BIN: join(data, 'missing') }), { bin: '' });
});

test('a Claude chat runs Claude Code with the token, no other secret and no file tools', async () => {
  const cookie = (await send('/signin', { form: new URLSearchParams({ key: KEY }).toString() })).headers['set-cookie'][0].split(';')[0];
  const status = JSON.parse((await send('/api/auth/status', { headers: { cookie } })).text);
  assert.deepEqual([status.hostedClaude, status.claude.method, status.claude.tail], ['subscription', 'oauth', '••••cdef']);

  const chat = await send('/api/chat', { headers: { cookie }, body: { message: 'hi', repo: 'acme/timesheet', sessionId: 'from-another-server' } });
  assert.doesNotMatch(chat.text, /AI Gateway/);
  assert.match(chat.text, /without the earlier messages/);
  const replayed = await send('/api/chat', { headers: { cookie }, body: { message: 'again', repo: 'acme/timesheet', sessionId: 'from-another-server', history: [{ role: 'user', text: 'hi' }] } });
  assert.doesNotMatch(replayed.text, /without the earlier messages/);
  assert.ok(!chat.text.includes(OAUTH));
  assert.ok(existsSync(dump), chat.text);
  const run = JSON.parse(readFileSync(dump, 'utf8'));
  assert.equal(run.env.CLAUDE_CODE_OAUTH_TOKEN, OAUTH);
  const seen = JSON.stringify(run.env);
  for (const secret of [KEY, TOK.alice, 'db-token-MOCK', ...Object.values(SECRETS)]) assert.ok(!seen.includes(secret), secret);
  assert.ok(run.env.HOME.startsWith(data) && run.env.CLAUDE_CONFIG_DIR.startsWith(data));
  // A value is passed as the next argument, or joined with "=".
  const flag = (name) => { const i = run.argv.findIndex((x) => x === name || x.startsWith(`${name}=`)); assert.ok(i >= 0, name); return run.argv[i] === name ? run.argv[i + 1] : run.argv[i].slice(name.length + 1); };
  assert.equal(flag('--tools'), '');
  assert.match(flag('--allowedTools'), /mcp__gh__list_issues/);
  assert.doesNotMatch(flag('--allowedTools'), /sync_repo|(^|,)(Read|Glob|Grep)(,|$)/);
});
