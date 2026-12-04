// The main agent: one chat dispatches loop agents to several repos at once. A real server process, a scripted model,
// the stub CLI in place of Claude Code, the mock GitHub and throwaway local git repos as the "remotes".
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, TOK } from './mock.mjs';
import { startMock as startLlm, SCRIPTS } from './mock-llm.mjs';
import { CONF, CHECK } from './loop-fixture.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3941;
const data = mkdtempSync(join(tmpdir(), 'ghb-ag-'));

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false', ...args], { cwd, stdio: 'pipe' });
for (const repo of ['acme/timesheet', 'team/loop']) {
  const src = mkdtempSync(join(data, 'src-'));
  git(src, 'init', '--quiet');
  for (const [p, text] of Object.entries({ '.claude/delivery.conf': CONF, 'scripts/check.sh': CHECK })) { mkdirSync(dirname(join(src, p)), { recursive: true }); writeFileSync(join(src, p), text); }
  git(src, 'add', '-A'); git(src, 'commit', '--quiet', '-m', 'init');
  const bare = join(data, 'remotes', `${repo}.git`);
  mkdirSync(dirname(bare), { recursive: true });
  git(data, 'clone', '--quiet', '--bare', src, bare);
}
const cc = join(data, 'cc');
const install = join(cc, 'plugins', 'cache', 'delivery-loop');
mkdirSync(join(install, 'skills', 'delivery-tick'), { recursive: true });
writeFileSync(join(install, 'skills', 'delivery-tick', 'SKILL.md'), '---\nname: delivery-tick\n---\n');
writeFileSync(join(cc, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'delivery-loop@delivery-loop': [{ scope: 'user', installPath: install, version: '0.1.5' }] } }));
writeFileSync(join(cc, 'plugins', 'known_marketplaces.json'), JSON.stringify({ 'delivery-loop': { source: { source: 'github', repo: 'MordechaiNewmark/delivery-loop', ref: 'cost-aware-defaults' } } }));

const tick = (repo) => ({ repo, skill: 'delivery-tick' });
const REPOS = ['acme/timesheet', 'team/loop'];
SCRIPTS.dispatch = (step) => [
  { calls: [{ name: 'dispatch_agents', args: { tasks: [...REPOS.map(tick), tick('acme/missing')] } }] },
  { calls: [{ name: 'agent_status', args: { repos: REPOS, wait_seconds: 60 } }] },
  { calls: [{ name: 'agent_status', args: { repos: REPOS, wait_seconds: 60 } }] },
  { text: 'Both agents reported.' },
][step];
SCRIPTS.twice = (step) => [{ calls: [{ name: 'dispatch_agents', args: { tasks: [tick('team/loop'), tick('Team/Loop')] } }] }, { text: 'Understood.' }][step];

const mock = await startMock();
const KEY = 'sk-agents-MOCK-key-0123456789abcdWXYZ';
const llm = await startLlm({ key: KEY });
writeFileSync(join(data, '.gh-token'), TOK.alice);
const child = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT, stdio: 'ignore',
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ACCESS_KEY: '', ALLOWED_HOSTS: '', READ_ONLY: '', CHAT_MODE: '', GH_BOARD_DATA_DIR: data, GITHUB_API_URL: mock.base, ANTHROPIC_BASE_URL: mock.base,
    GITHUB_TOKEN: '', GH_TOKEN: '', GITHUB_CLIENT_ID: '', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '', CLAUDE_MODEL: '', CLAUDE_BIN: join(ROOT, 'test', 'stub-claude.mjs'), CLAUDE_CONFIG_DIR: cc,
    RUNNER_GIT_REMOTE_BASE: join(data, 'remotes'), RUNNER_WORKSPACES: '', RUNNER_RUNS: '', PROVIDERS_FILE: join(data, 'providers.json'), OPENAI_API_KEY: '', GEMINI_API_KEY: '', GOOGLE_API_KEY: '' },
});
test.after(async () => { child.kill(); await mock.close(); await llm.close(); rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
const url = (path) => `http://127.0.0.1:${PORT}${path}`;
const post = (path, body) => fetch(url(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
for (let i = 0; i < 100; i++) { try { await fetch(url('/api/auth/status')); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
await post('/api/auth/token', { token: TOK.bob });
await post('/api/providers/save', { id: 'openai', apiKey: KEY, baseUrl: `${llm.origin}/v1`, models: ['mock-gpt'] });

/** One chat turn with Auto-approve on; every approval card that still appears is accepted and returned. */
async function chat(script) {
  const res = await post('/api/chat', { repo: 'acme/timesheet', chatId: script, provider: 'openai', model: 'mock-gpt', autoApprove: true, message: `[[script:${script}]] go` });
  const events = []; let buf = '';
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    buf += chunk;
    for (let i; (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) {
      const e = JSON.parse(buf.slice(0, i).replace(/^data: /, ''));
      events.push(e);
      if (e.type === 'approval') await post('/api/approve', { id: e.id, ok: true });
    }
  }
  const results = llm.log.filter((x) => x.script === script).at(-1).body.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  return { events, results, approvals: events.filter((e) => e.type === 'approval') };
}

test('one approval dispatches agents to several repos; a refused repo does not hold back the rest', async () => {
  const { approvals, results } = await chat('dispatch');
  assert.deepEqual(approvals.map((a) => a.tool), ['dispatch_agents'], 'asked even with Auto-approve on, and only once');
  const [started, ...status] = results;
  for (const repo of REPOS) assert.match(started, new RegExp(`"repo":"${repo}","skill":"delivery-tick","started":true`));
  assert.match(started, /"repo":"acme\/missing","skill":"delivery-tick","started":false/);
  assert.match(status.at(-1), /"stillRunning":\[\]/);
  const { agents } = await (await fetch(url('/api/runner/agents'))).json();
  assert.deepEqual(agents.map((a) => [a.repo, a.status, !!a.endedAt]).sort(), REPOS.map((r) => [r, 'idle', true]));
  for (const repo of REPOS) {
    const st = await (await fetch(url(`/api/runner/status?repo=${repo}`))).json();
    assert.deepEqual([st.status, st.counters.ticks, st.lastTick.ok], ['idle', 1, true], repo);
  }
});

test('a repo cannot be given two agents in one dispatch', async () => {
  const { results } = await chat('twice');
  assert.match(results[0], /each repo may appear only once/);
});
