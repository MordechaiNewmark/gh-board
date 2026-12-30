// /login: the Claude sign-in relayed from a stand-in CLI, and the OpenRouter exchange against a stand-in API.
import { freePort } from './free-port.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = await freePort();
const data = mkdtempSync(join(tmpdir(), 'ghb-l-'));
const dump = join(data, 'cli.json');
const signedIn = join(data, 'signed-in');
const cli = join(data, 'claude.mjs');
const URL_ = 'https://claude.ai/oauth/authorize?code=true&state=stub';
writeFileSync(cli, `
import { existsSync, writeFileSync } from 'node:fs';
const [, , , command, flag] = process.argv;
if (command === 'status') {
  const on = existsSync(${JSON.stringify(signedIn)});
  console.log(JSON.stringify({ loggedIn: on, authMethod: on ? 'claude.ai' : 'none', email: on ? 'someone@example.com' : undefined }));
  process.exit(on ? 0 : 1);
}
writeFileSync(${JSON.stringify(dump)}, JSON.stringify({ flag, env: Object.keys(process.env) }));
process.stdout.write('Opening browser to sign in\\u2026\\nIf the browser didn\\'t open, visit:\\n\\u001b]8;;${URL_}\\u0007${URL_}\\u001b]8;;\\u0007\\nPaste code here if prompted > ');
process.stdin.once('data', (d) => { if (String(d).trim() !== 'good-code#state') process.exit(1); writeFileSync(${JSON.stringify(signedIn)}, ''); process.exit(0); });
`);

const KEY = 'sk-or-v1-MOCK-0123456789abcdefWXYZ';
const exchanges = [];
const openrouter = http.createServer((req, res) => {
  let text = ''; req.on('data', (c) => (text += c));
  req.on('end', () => {
    const body = JSON.parse(text); exchanges.push({ url: req.url, body });
    if (body.code !== 'good-code') { res.writeHead(403); return res.end('{}'); }
    res.end(JSON.stringify({ key: KEY }));
  });
});
await new Promise((r) => openrouter.listen(0, '127.0.0.1', r));

const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ACCESS_KEY: '', ALLOWED_HOSTS: '', GH_BOARD_DATA_DIR: data, GITHUB_TOKEN: '', GH_TOKEN: '', PROVIDERS_FILE: join(data, 'p.json'), CLAUDE_BIN: cli, CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-MOCK-0123456789abcdef', ANTHROPIC_API_KEY: '', OPENROUTER_API_URL: `http://127.0.0.1:${openrouter.address().port}/api/v1` } });
test.after(() => { child.kill(); openrouter.close(); rmSync(data, { recursive: true, force: true }); });

const send = (path, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: PORT, path, method: body ? 'POST' : 'GET', headers: { host: `127.0.0.1:${PORT}`, ...(body && { 'sec-fetch-site': 'same-origin' }), ...headers } }, (res) => {
    let text = ''; res.on('data', (c) => (text += c));
    res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, json, text }); });
  });
  req.on('error', reject); req.end(body ? JSON.stringify(body) : undefined);
});
for (let i = 0; i < 100; i++) { try { await send('/api/session'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
const until = async (status) => { for (let i = 0; i < 100; i++) { const r = await send('/api/login/claude'); if (r.json.status === status) return r.json; await new Promise((x) => setTimeout(x, 50)); } throw new Error(`never became ${status}`); };

test('Claude sign-in: shows the address, takes the code, and gives the CLI no credential', async () => {
  const before = (await send('/api/login/claude?check=1')).json;
  assert.deepEqual([before.status, before.session.loggedIn], ['idle', false]);
  const started = (await send('/api/login/claude/start', { body: { console: false } })).json;
  assert.deepEqual([started.status, started.url], ['pending', URL_]);
  const run = JSON.parse(readFileSync(dump, 'utf8'));
  assert.equal(run.flag, '--claudeai');
  for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'ACCESS_KEY']) assert.ok(!run.env.includes(name), name);

  assert.equal((await send('/api/login/claude/code', { body: { code: 'two words' } })).status, 500);
  assert.equal((await send('/api/login/claude/code', { body: { code: 'good-code#state' } })).status, 200);
  await until('done');
  assert.equal((await send('/api/login/claude?check=1')).json.session.email, 'someone@example.com');
});

test('Claude sign-in can be cancelled, and nobody remote can run one', async () => {
  rmSync(signedIn, { force: true });
  await send('/api/login/claude/start', { body: { console: true } });
  assert.equal(JSON.parse(readFileSync(dump, 'utf8')).flag, '--console');
  assert.equal((await send('/api/login/claude/cancel', { body: {} })).json.status, 'idle');
  assert.equal((await send('/api/login/claude/code', { body: { code: 'good-code#state' } })).status, 500);
  rmSync(dump);
  const remote = await send('/api/login/claude/start', { body: {}, headers: { 'x-forwarded-for': '100.64.0.9' } });
  assert.notEqual(remote.status, 200);
  assert.ok(!existsSync(dump) && !existsSync(signedIn));
});

test('OpenRouter: the key is saved once and never sent to the browser', async () => {
  const verifier = 'v'.repeat(43);
  assert.equal((await send('/api/login/openrouter', { body: { code: 'good-code', verifier: 'short' } })).status, 500);
  assert.match((await send('/api/login/openrouter', { body: { code: 'stale', verifier } })).json.error, /refused the sign-in code/);
  for (let i = 0; i < 2; i++) {
    const r = await send('/api/login/openrouter', { body: { code: 'good-code', verifier } });
    assert.equal(r.status, 200, r.text);
    assert.ok(!r.text.includes(KEY));
    const found = r.json.providers.filter((p) => p.baseUrl === 'https://openrouter.ai/api/v1');
    assert.deepEqual([found.length, found[0].hasKey, found[0].status, found[0].id], [1, true, 'ready', r.json.id]);
  }
  assert.deepEqual(exchanges.at(-1), { url: '/api/v1/auth/keys', body: { code: 'good-code', code_verifier: verifier, code_challenge_method: 'S256' } });
});

test('a phone can fetch the app manifest and icons', async () => {
  const manifest = await send('/manifest.webmanifest');
  assert.deepEqual([manifest.status, manifest.json.display], [200, 'standalone']);
  for (const { src } of manifest.json.icons) assert.equal((await send(src)).status, 200, src);
});

test('the OpenRouter return page passes on only a well-formed code', async () => {
  assert.match((await send('/oauth/openrouter?code=abc-1&state=xyz_2', { headers: { 'sec-fetch-site': 'cross-site' } })).text, /url=\/\?openrouter_code=abc-1&amp;openrouter_state=xyz_2"/);
  const bad = (await send(`/oauth/openrouter?code=${encodeURIComponent('"><script>x</script>')}&state=s`)).text;
  assert.ok(!bad.includes('<script') && /url=\/"/.test(bad));
});
