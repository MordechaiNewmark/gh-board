// Multi-user: a real server with GitHub sign-in turned on, a stand-in for github.com's OAuth pages and the mock GitHub
// API. "alice" owns the board; "bob" signs in as a member and must reach nothing of hers.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, TOK, GOOD_KEY } from './mock.mjs';
import { startMock as startLlm, SCRIPTS } from './mock-llm.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3942;
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = 'access-key-for-the-owner-0123456789';
const OWNER_LLM_KEY = 'sk-owner-MOCK-key-0123456789abcdWXYZ';
const data = mkdtempSync(join(tmpdir(), 'ghb-users-'));

const mock = await startMock();
const llm = await startLlm({ key: OWNER_LLM_KEY });
// github.com: the "code" names which mock account signed in. The API mock gives users no id, so a proxy adds one.
const IDS = { alice: 1, bob: 2 };
const github = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const send = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/login/oauth/access_token') {
    const form = new URLSearchParams(body);
    return send(form.get('client_secret') === 'oauth-secret' && TOK[form.get('code')] ? { access_token: TOK[form.get('code')] } : { error: 'bad_verification_code' });
  }
  const r = await fetch(mock.base + req.url, { method: req.method, headers: { authorization: req.headers.authorization || '' }, ...(body && { body }) });
  const json = await r.json();
  if (req.url === '/user' && r.ok) json.id = IDS[json.login];
  send(json, r.status);
});
await new Promise((r) => github.listen(0, '127.0.0.1', r));
const gh = `http://127.0.0.1:${github.address().port}`;

writeFileSync(join(data, '.gh-token'), TOK.alice);
const child = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT, stdio: 'ignore',
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ACCESS_KEY: KEY, ALLOWED_HOSTS: '', READ_ONLY: '', CHAT_MODE: '', HOSTED: '', VERCEL: '', GH_BOARD_DATA_DIR: data,
    GITHUB_API_URL: gh, GITHUB_OAUTH_URL: gh, GITHUB_CLIENT_ID: 'client-id', GITHUB_CLIENT_SECRET: 'oauth-secret', OWNER_GITHUB_LOGIN: 'Alice', BLOCKED_GITHUB_LOGINS: '',
    ANTHROPIC_BASE_URL: mock.base, GITHUB_TOKEN: '', GH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '', CLAUDE_MODEL: '', PROVIDERS_FILE: join(data, 'providers.json'),
    OPENAI_API_KEY: OWNER_LLM_KEY, OPENAI_BASE_URL: `${llm.origin}/v1`, GEMINI_API_KEY: '', GOOGLE_API_KEY: '' },
});
test.after(async () => { child.kill(); github.closeAllConnections(); github.close(); await mock.close(); await llm.close(); rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

const cookie = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0] || '';
const api = (session, path, body) => fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { cookie: session, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
const read = async (session, path, body) => { const r = await api(session, path, body); const text = await r.text(); return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() }; };

async function githubSignIn(login, { state } = {}) {
  const start = await fetch(`${BASE}/auth/github`, { redirect: 'manual' });
  const to = new URL(start.headers.get('location'));
  assert.equal(to.searchParams.get('redirect_uri'), `${BASE}/auth/github/callback`);
  const res = await fetch(`${BASE}/auth/github/callback?code=${login}&state=${state ?? to.searchParams.get('state')}`, { headers: { cookie: cookie(start, 'ghbo') } });
  return { status: res.status, text: await res.text(), session: cookie(res, 'ghbs') };
}

const form = await fetch(`${BASE}/signin`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ key: KEY }) });
const owner = cookie(form, 'ghbs');
// The owner saves a provider and a Claude key that a member must not be able to use.
await api(owner, '/api/providers/save', { id: 'openai', models: ['mock-gpt'] });
await api(owner, '/api/settings/claude', { method: 'apikey', secret: GOOD_KEY });

let bob;

test('the sign-in page offers GitHub, and a forged or replayed answer signs nobody in', async () => {
  const page = await read('', '/');
  assert.equal(page.status, 401);
  assert.match(page.text, /Continue with GitHub/);
  const forged = await githubSignIn('bob', { state: 'x'.repeat(32) });
  assert.equal(forged.session, '');
  assert.equal(forged.status, 401);
  assert.equal((await githubSignIn('nobody')).session, '');
});

test('anyone can sign in, and gets their own GitHub account and none of the owner\'s credentials', async () => {
  bob = (await githubSignIn('bob')).session;
  assert.ok(bob);
  const mine = await read(bob, '/api/auth/status');
  assert.deepEqual([mine.json.member, mine.json.me, mine.json.login, mine.json.claude.tail], [true, 'bob', 'bob', '']);
  const accounts = await read(bob, '/api/auth/accounts');
  assert.deepEqual(accounts.json.accounts.map((a) => a.login), ['bob']);
  const providers = await read(bob, '/api/providers');
  assert.deepEqual(providers.json.providers.map((p) => [p.id, p.hasKey || false]), [['claude', false], ['openai', false], ['gemini', false]]);
  assert.equal(providers.json.providers[1].baseUrl, 'https://api.openai.com/v1', 'not the owner\'s address either');
  assert.equal((await read(bob, '/api/settings')).json.claude.saved.apikey, null);
  const repos = await read(bob, '/api/repos');
  assert.ok(repos.text.includes('bob/tool') && !repos.text.includes('alice/app'));
  assert.equal((await read(bob, '/api/issues?repo=alice/app')).status >= 400, true);
  assert.equal(mock.last('/repos/alice/app')?.token ?? TOK.bob, TOK.bob, 'only ever asked with bob\'s token');

  const hers = await read(owner, '/api/auth/status');
  assert.deepEqual([hers.json.member, hers.json.login], [undefined, 'alice']);
});

test('the loop, remote access, local sign-ins and provider addresses stay with the owner', async () => {
  for (const [path, body] of [
    ['/api/runner/start', { repo: 'bob/tool', confirm: true }], ['/api/runner/log?repo=bob/tool'], ['/api/runner/stop-all', {}],
    ['/api/tunnel/start', {}], ['/api/login/claude/start', {}], ['/api/auth/device', {}], ['/api/models/test', { repo: 'bob/tool' }],
    ['/api/providers/add', { label: 'x', baseUrl: 'http://127.0.0.1:1' }],
  ]) assert.equal((await read(bob, path, body)).status, 403, path);
  assert.match((await read(bob, '/api/providers/save', { id: 'openai', baseUrl: 'http://127.0.0.1:9/v1' })).text, /Only the owner/);
  assert.match((await read(bob, '/api/settings/claude', { method: 'login' })).text, /your own Anthropic API key/);
  assert.match((await read(bob, '/api/settings/claude/test', {})).text, /Save your Anthropic API key first/);
  assert.deepEqual((await read(bob, '/api/runner/agents')).json, { agents: [] });
  assert.match((await read(bob, '/api/runner?repo=bob/tool')).text, /only for the owner/);
});

test('a member cannot chat on the owner\'s keys, and their own keys stay theirs', async () => {
  const claude = await read(bob, '/api/chat', { repo: 'bob/tool', chatId: 'a', message: 'hi' });
  assert.match(claude.text, /Add your own Anthropic API key/);
  const calls = llm.log.length;
  const openai = await read(bob, '/api/chat', { repo: 'bob/tool', chatId: 'a', provider: 'openai', model: 'mock-gpt', message: '[[script:hello]] hi' });
  assert.match(openai.text, /no API key/);
  assert.equal(llm.log.length, calls, 'nothing was sent on the owner\'s key');

  const bobKey = 'sk-bob-MOCK-key-0123456789abcdefghij';
  assert.equal((await read(bob, '/api/providers/save', { id: 'openai', apiKey: bobKey })).status, 200);
  assert.ok(!(await read(owner, '/api/providers')).text.includes('ghij'));
  assert.ok(readFileSync(join(data, '.users', '2', '.providers.json'), 'utf8').includes(bobKey));
  assert.ok(!readFileSync(join(data, 'providers.json'), 'utf8').includes(bobKey));
});

test("a member's chat works on their own key and token, without the checkout or loop tools", async () => {
  const key = 'sk-bob-MOCK-key-0123456789abcdefghij';
  const mine = await startLlm({ key });
  // Written to disk directly: the board itself never lets a member choose an address.
  writeFileSync(join(data, '.users', '2', '.providers.json'), JSON.stringify({ version: 1, providers: { openai: { apiKey: key, baseUrl: `${mine.origin}/v1`, models: ['mock-gpt'] } }, custom: [] }));
  SCRIPTS.mine = (step) => [{ calls: [{ name: 'list_issues', args: { repo: 'bob/tool' } }] }, { text: 'Done.' }][step];
  const res = await read(bob, '/api/chat', { repo: 'bob/tool', chatId: 'b', provider: 'openai', model: 'mock-gpt', message: '[[script:mine]] go' });
  assert.match(res.text, /"type":"done"/);
  assert.equal(mock.last('/repos/bob/tool/issues').token, TOK.bob);
  const offered = mine.log.at(-1).body.tools.map((t) => t.function.name);
  assert.ok(offered.includes('list_issues'));
  for (const name of ['sync_repo', 'run_loop_skill', 'dispatch_agents', 'agent_status', 'stop_agent']) assert.ok(!offered.includes(name), name);
  await mine.close();
});

test('sign out ends only your own sessions', async () => {
  const second = (await githubSignIn('bob')).session;
  assert.equal((await read(bob, '/api/session/logout-all', {})).status, 200);
  assert.equal((await read(bob, '/api/auth/status')).status, 401);
  assert.equal((await read(second, '/api/auth/status')).status, 401);
  assert.equal((await read(owner, '/api/auth/status')).status, 200);
});

test('the owner can sign in with GitHub too and gets the whole board', async () => {
  const mine = (await githubSignIn('alice')).session;
  const s = await read(mine, '/api/auth/status');
  assert.deepEqual([s.json.member, s.json.me, s.json.claude.method], [undefined, 'alice', 'apikey']);
  assert.equal((await read(mine, '/api/tunnel')).status, 200);
});
