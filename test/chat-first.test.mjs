// Over HTTP: chats that are saved, the folder repositories are cloned into, and a hosted board reading a paired computer.
// Two real servers run on fakes: a local one, and the hosted one in front of an in-memory database.
import { freePort } from './free-port.mjs';
import './browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, TOK } from './mock.mjs';
import { startMock as startLlm } from './mock-llm.mjs';
import { startRedis } from './mock-redis.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const W = realpathSync.native(mkdtempSync(join(tmpdir(), 'ghb-chat-')));
const PORT = await freePort(); const LOCAL = `http://127.0.0.1:${PORT}`;
const LLM_KEY = 'sk-MOCK-key-0123456789abcdWXYZ'; const ACCESS = 'hosted-test-access-key-0123456789';
const dir = (n) => { const d = join(W, n); mkdirSync(d, { recursive: true }); return d; };
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'ignore' });
const seed = dir('seed'); const remotes = dir('remotes'); const repos = join(W, 'repos');
git(seed, 'init', '-q', '-b', 'main'); writeFileSync(join(seed, 'app.js'), 'export const needle = 42;\n'); git(seed, 'add', '-A'); git(seed, 'commit', '-qm', 'one');
for (const r of ['alice/app', 'acme/api']) { mkdirSync(dirname(join(remotes, r)), { recursive: true }); git(W, 'clone', '-q', '--bare', seed, join(remotes, `${r}.git`)); }

const mock = await startMock(); const llm = await startLlm({ key: LLM_KEY }); const redis = await startRedis();
const data = dir('data'); writeFileSync(join(data, '.gh-token'), TOK.alice);
const base = { GITHUB_API_URL: mock.base, GITHUB_TOKEN: '', GH_TOKEN: '', ALLOWED_HOSTS: '', READ_ONLY: '', CHAT_MODE: '', VERCEL: '', HOSTED: '', ACCESS_KEY: '',
  CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '', ANTHROPIC_BASE_URL: mock.base, OPENAI_API_KEY: LLM_KEY, OPENAI_BASE_URL: `${llm.origin}/v1`, GEMINI_API_KEY: '', GOOGLE_API_KEY: '' };
const start = () => spawn(process.execPath, ['server.mjs'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, ...base, PORT: String(PORT), HOST: '127.0.0.1', GH_BOARD_DATA_DIR: data, PROVIDERS_FILE: join(data, 'providers.json'),
  RUNNER_GIT_REMOTE_BASE: remotes, GH_BOARD_CACHE_DIR: dir('cache'), RUNNER_WORKSPACES: join(W, 'ws'), RUNNER_RUNS: join(W, 'runs') } });
const up = async () => { for (let i = 0; i < 100; i++) { try { await fetch(LOCAL); return; } catch { await sleep(100); } } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = start();

Object.assign(process.env, base, { HOSTED: '1', ACCESS_KEY: ACCESS, GITHUB_TOKEN: TOK.alice, GH_BOARD_DATA_DIR: dir('hosted'), KV_REST_API_URL: redis.url, KV_REST_API_TOKEN: redis.token });
const { handler } = await import('../server.mjs');
const hosted = http.createServer(handler); await new Promise((r) => hosted.listen(0, '127.0.0.1', r));
const HOSTED = `http://127.0.0.1:${hosted.address().port}`;
await up();
test.after(async () => {
  child.kill(); hosted.closeAllConnections(); hosted.close(); await mock.close(); await llm.close(); await redis.close();
  await sleep(200); rmSync(W, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

let cookie = '';
async function call(origin, path, body, headers = {}) {
  const r = await fetch(origin + path, { method: body ? 'POST' : 'GET', headers: { ...(origin === HOSTED && { cookie }), ...(body && { 'Content-Type': 'application/json' }), ...headers }, ...(body && { body: JSON.stringify(body) }) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}
const local = (path, body, headers) => call(LOCAL, path, body, headers);
const online = (path, body) => call(HOSTED, path, body);
async function chat(origin, body, onEvent) {
  const ac = new AbortController(); const events = [];
  const r = await fetch(`${origin}/api/chat`, { method: 'POST', signal: ac.signal, headers: { 'Content-Type': 'application/json', cookie: origin === HOSTED ? cookie : '' }, body: JSON.stringify({ repo: 'alice/app', provider: 'openai', model: 'mock-gpt', turns: [], ...body }) });
  let buf = ''; const dec = new TextDecoder();
  try {
    for await (const c of r.body) {
      buf += dec.decode(c, { stream: true });
      for (let i; (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) { const ev = JSON.parse(buf.slice(0, i).replace(/^data: /, '')); events.push(ev); if (onEvent?.(ev) === 'stop') ac.abort(); }
    }
  } catch (e) { if (!ac.signal.aborted) throw e; }
  return events;
}
const until = async (fn, ms = 15000) => { for (const end = Date.now() + ms; ;) { const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail(`timed out: ${fn}`); await sleep(100); } };
const saved = async (id) => (await local(`/api/conversation?id=${id}`)).json;
const A = 'chat-aaaaaaaa-1'; const B = 'chat-bbbbbbbb-2';

test('the folder is chosen on this computer only', async () => {
  const far = { 'x-forwarded-for': '203.0.113.5' };
  assert.notEqual((await local('/api/workspace/root', { path: repos, create: true }, far)).status, 200);
  assert.notEqual((await local('/api/workspace/browse?path=', undefined, far)).status, 200);
  assert.equal(existsSync(repos), false);
  assert.match((await local('/api/workspace/root', { path: repos })).json.error, /does not exist yet/);
  assert.equal((await local('/api/workspace/root', { path: repos, create: true })).json.root, repos);
});

test('a first message saves the chat and clones the repository', async () => {
  await local('/api/providers/save', { id: 'openai', models: ['mock-gpt'] });
  await chat(LOCAL, { chatId: A, messageId: 'm1', message: 'Plan the export' });
  const c = await saved(A);
  assert.deepEqual([c.repo, c.title, c.messages.map((m) => m.role)], ['alice/app', 'Plan the export', ['user', 'assistant']]);
  await until(async () => (await local('/api/workspace')).json.repos.find((r) => r.repo === 'alice/app')?.state === 'linked');
  assert.ok(existsSync(join(repos, 'alice', 'app', '.git')));
});

test('an edited message replaces what followed it', async () => {
  await chat(LOCAL, { chatId: A, messageId: 'm2', turns: ['m1'], message: 'Second' });
  assert.equal((await saved(A)).messages.length, 4);
  await chat(LOCAL, { chatId: A, messageId: 'm3', turns: [], message: 'Different question' });
  assert.deepEqual((await saved(A)).messages.filter((m) => m.role === 'user').map((m) => m.text), ['Different question']);
});

test('a stopped reply keeps what had arrived, and survives a restart', async () => {
  let words = 0;
  await chat(LOCAL, { chatId: B, messageId: 'b1', message: '[[script:slow]] go' }, (e) => (e.type === 'delta' && ++words > 5 ? 'stop' : ''));
  await until(async () => /word0/.test(JSON.stringify((await saved(B)).messages[1]?.parts ?? '')));
  child.kill(); await sleep(400); child = start(); await up();
  assert.deepEqual((await local('/api/conversations')).json.conversations.map((c) => c.id), [B, A]);
  assert.match(JSON.stringify(await saved(B)), /word0/);
});

test('rename and delete', async () => {
  assert.equal((await local('/api/conversation/rename', { id: A, title: 'Export' })).json.title, 'Export');
  await local('/api/conversation/delete', { id: B });
  assert.deepEqual((await local('/api/conversations')).json.conversations.map((c) => c.title), ['Export']);
  assert.notEqual((await local('/api/conversation?id=../../server')).status, 200);
});

test('the hosted board has no folder routes and needs a sign-in for everything else', async () => {
  for (const p of ['/api/conversations', '/api/computer']) assert.equal((await online(p)).status, 401, p);
  assert.equal((await online('/api/computer/code', {})).status, 401);
  const r = await fetch(`${HOSTED}/signin`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ key: ACCESS }) });
  cookie = r.headers.getSetCookie().find((c) => c.startsWith('ghbs=')).split(';')[0];
  assert.deepEqual((await online('/api/workspace')).json, { hosted: true, repos: [] });
  assert.notEqual((await online('/api/workspace/root', { path: repos, create: true })).status, 200);
  assert.notEqual((await online('/api/connector/pair', { address: LOCAL, code: 'x' })).status, 200);
});

test('a paired computer: online, searchable from a hosted chat, and gone once disconnected', async () => {
  const { code } = (await online('/api/computer/code', {})).json;
  assert.notEqual((await local('/api/connector/pair', { address: HOSTED, code }, { 'x-forwarded-for': '203.0.113.5' })).status, 200, 'not from a remote browser');
  assert.equal((await local('/api/connector/pair', { address: HOSTED, code })).json.paired, true);
  const seen = await until(async () => { const c = (await online('/api/computer')).json; return c.online && c.repos?.length ? c : null; });
  assert.deepEqual(seen.repos.map((r) => [r.repo, r.state]), [['alice/app', 'linked']]);
  await online('/api/providers/save', { id: 'openai', models: ['mock-gpt'] });
  const { SCRIPTS } = await import('./mock-llm.mjs');
  SCRIPTS.computer = (step, { repo }) => [{ calls: [{ name: 'search_computer', args: { repo, pattern: 'needle' } }] }, { text: 'Found it.' }][step];
  const events = await chat(HOSTED, { chatId: 'chat-hosted-1', messageId: 'h1', message: '[[script:computer]] search' });
  assert.equal(events.find((e) => e.type === 'tool_result').isError, false);
  assert.match(JSON.stringify(llm.log.at(-1).body.messages.filter((m) => m.role === 'tool')), /app\.js.*needle = 42/, 'the model got the match from the computer');
  assert.equal((await online('/api/conversations')).json.conversations[0].id, 'chat-hosted-1');
  assert.ok(!redis.dump().includes('needle'), 'nothing readable in the database');
  await online('/api/computer/unpair', {});
  assert.equal((await online('/api/computer')).json.paired, false);
});
