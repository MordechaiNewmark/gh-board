// Round 3 "build", the runner's side, with nothing real: the stub in place of Claude Code, the mock GitHub, throwaway
// git repositories as remotes. The guess a run is started with and what it really took; the place a session runs in;
// and "Try it on this computer", which runs a branch's code only after an explicit confirmation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAccounts } from '../accounts.mjs';
import { createClaudeAuth } from '../claude-auth.mjs';
import { createRunner } from '../runner/index.mjs';
import { localPlace } from '../runner/place.mjs';
import { NO_CMD } from '../runner/try.mjs';
import { startMock, TOK, GOOD_KEY } from './mock.mjs';
import { CONF, CHECK } from './loop-fixture.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const STUB = join(HERE, 'stub-claude.mjs');
const mock = await startMock();
const root = mkdtempSync(join(tmpdir(), 'ghb-br-'));
const runners = [];
test.after(async () => { for (const r of runners) { r.stopAll(); await r.tryStop().catch(() => {}); } await mock.close(); await sleep(400); rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting'); await sleep(50); } };

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false', ...args], { cwd, stdio: 'pipe' }).toString().trim();
const put = (dir, files) => { for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), text); } };
/** A bare "remote" with a main branch and, when asked, one more branch on top of it. Returns the branch's commit. */
function remote(repo, files, branch) {
  const src = mkdtempSync(join(root, 'src-'));
  git(src, 'init', '--quiet'); put(src, files); git(src, 'add', '-A'); git(src, 'commit', '--quiet', '-m', 'init');
  let sha = '';
  if (branch) { git(src, 'checkout', '--quiet', '-b', branch.name); put(src, branch.files); git(src, 'add', '-A'); git(src, 'commit', '--quiet', '-m', 'the change'); sha = git(src, 'rev-parse', 'HEAD'); git(src, 'checkout', '--quiet', 'main'); }
  const bare = join(root, 'remotes', `${repo}.git`);
  mkdirSync(dirname(bare), { recursive: true });
  git(root, 'clone', '--quiet', '--bare', src, bare);
  return sha;
}
// The branch's own program: answers on the port it is given, and writes down what it was started with.
const SERVE = `import http from 'node:http';
import { writeFileSync } from 'node:fs';
writeFileSync(process.env.TRY_DUMP, JSON.stringify({ env: process.env, cwd: process.cwd() }));
http.createServer((q, s) => s.end('hello from the branch')).listen(Number(process.env.PORT), '127.0.0.1', () => console.log('listening, token ' + (process.env.GH_TOKEN || 'none')));
`;
const base = { 'README.md': '# t\n', '.claude/delivery.conf': CONF.replace('WORKTREE_SETUP_CMD="npm ci"', 'WORKTREE_SETUP_CMD=""'), 'scripts/check.sh': CHECK };
const SHA = remote('acme/timesheet', { ...base, '.claude/delivery.conf': `${base['.claude/delivery.conf']}PREVIEW_CMD="node serve.mjs"\n` }, { name: 'task/4-csv', files: { 'serve.mjs': SERVE } });
remote('acme/nogate', base, { name: 'task/4-csv', files: { 'serve.mjs': SERVE } });
// The mock's pull request 21 is that branch, in the repository itself; 22 comes from someone else's copy.
for (const w of [mock.worlds['acme/timesheet'], mock.worlds['acme/nogate']]) {
  Object.assign(w.pulls.find((p) => p.number === 21).head, { ref: 'task/4-csv', sha: SHA, repo: { full_name: 'acme/timesheet' } });
  Object.assign(w.pulls.find((p) => p.number === 22).head, { repo: { full_name: 'stranger/timesheet' } });
}
mock.worlds['acme/nogate'].pulls.find((p) => p.number === 21).head.repo.full_name = 'acme/nogate';

function claudeConfig() {
  const dir = mkdtempSync(join(root, 'cc-'));
  const install = join(dir, 'plugins', 'cache', 'delivery-loop', 'delivery-loop', '0.1.5');
  mkdirSync(join(install, 'skills', 'delivery-tick'), { recursive: true });
  writeFileSync(join(install, 'skills', 'delivery-tick', 'SKILL.md'), '---\nname: delivery-tick\n---\n');
  writeFileSync(join(dir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'delivery-loop@delivery-loop': [{ scope: 'user', installPath: install, version: '0.1.5', gitCommitSha: 'abc123' }] } }));
  writeFileSync(join(dir, 'plugins', 'known_marketplaces.json'), JSON.stringify({ 'delivery-loop': { source: { source: 'github', repo: 'MordechaiNewmark/delivery-loop', ref: 'cost-aware-defaults' } } }));
  return dir;
}
const CC = claudeConfig();

async function make({ readOnly = false, env = {}, place, sizeHint, history } = {}) {
  const dir = mkdtempSync(join(root, 'data-'));
  if (history) writeFileSync(join(dir, '.run-history.json'), JSON.stringify({ version: 1, runs: history }));
  const accounts = createAccounts({ dir, apiBase: mock.base, readOnly });
  await accounts.addToken(TOK.alice);
  const claudeAuth = createClaudeAuth({ dir, env: {} });
  claudeAuth.update({ method: 'apikey', secret: GOOD_KEY });
  const dump = join(dir, 'try-dump.json');
  const runner = createRunner({
    dataDir: dir, workRoot: join(dir, '.workspaces'), runsRoot: join(dir, '.runs'), accounts, claudeAuth, readOnly, ...(place && { place }), ...(sizeHint && { sizeHint }),
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, GITHUB_TOKEN: TOK.bob, GH_TOKEN: TOK.bob, ANTHROPIC_API_KEY: 'sk-ant-FAKEambient0000000000000000',
      CLAUDE_BIN: STUB, CLAUDE_CONFIG_DIR: CC, RUNNER_GIT_REMOTE_BASE: join(root, 'remotes'), STUB_API: mock.base, STUB_REPO: 'acme/timesheet', TRY_DUMP: dump, ...env },
  });
  runners.push(runner);
  const idle = (repo) => until(() => runner.status(repo).status === 'idle' && runner.status(repo));
  return { dir, runner, idle, dump: () => JSON.parse(readFileSync(dump, 'utf8')), history: () => JSON.parse(readFileSync(join(dir, '.run-history.json'), 'utf8')).runs };
}
const R = 'acme/timesheet';
const past = (o = {}) => ({ at: '2026-05-01T00:00:00Z', repo: R, kind: 'tick', par: 1, model: 'stub-model', size: 'S', ms: 300000, usd: 0.5, billing: 'api', ok: true, ...o });

/* ------------------------------ the guess ------------------------------ */

test('with no finished runs there is no guess; each finished run is kept, and after three there is a range', async () => {
  const r = await make({ sizeHint: async () => 'S' });
  const none = await r.runner.estimate(R);
  assert.deepEqual([none.basis, none.ms, none.usd, none.known, none.last], ['none', null, null, 0, null], 'no number is invented');
  assert.equal(none.billing, 'api');
  for (let i = 0; i < 3; i++) { await r.runner.start(R, { mode: 'once', confirm: true }); const st = await r.idle(R); assert.equal(st.lastTick.ok, true); assert.equal(st.lastTick.guess, null, 'a run started without a guess says so'); assert.ok(st.lastTick.ms >= 0); }
  const runs = r.history();
  assert.deepEqual(runs.map((x) => [x.repo, x.kind, x.par, x.model, x.size, x.usd, x.billing, x.ok]), Array(3).fill([R, 'tick', 1, 'stub-model', 'S', 0.42, 'api', true]));
  assert.ok(runs.every((x) => !('guess' in x)));
  const g = await r.runner.estimate(R);
  assert.deepEqual([g.basis, g.n, g.usd, g.size, g.model], ['same', 3, [0.42, 0.42], 'S', 'stub-model'], 'the model is the one the last run here was served');
  assert.ok(g.ms[0] <= g.ms[1] && g.ms[0] >= 0);
  assert.deepEqual([g.last.usd, g.last.ok], [0.42, true]);
  // The fourth run is started with that guess, shows it while it runs, and keeps it beside what it really took.
  await r.runner.start(R, { mode: 'once', confirm: true });
  const st = await r.idle(R);
  assert.deepEqual([st.lastTick.guess.basis, st.lastTick.guess.usd], ['same', [0.42, 0.42]]);
  assert.deepEqual(r.history()[3].guess.usd, [0.42, 0.42]);
  assert.deepEqual((await r.runner.estimate(R)).accuracy.cost, { of: 1, hit: 1 }, 'and counts toward how close the guesses were');
  assert.doesNotMatch(readFileSync(join(r.dir, '.run-history.json'), 'utf8'), /ghp_|sk-ant|delivery-tick|alice/, 'the history holds no token, prompt or name');
});

test('the guess uses runs of the same size and model; a different size falls back to a rough one; a stopped or failed run is not a finished run', async () => {
  const r = await make({ sizeHint: async (repo, what) => (what.kind === 'tick' ? 'L' : '-'), history: [past({ ms: 240000, usd: 0.4 }), past({ ms: 300000, usd: 0.5 }), past({ ms: 420000, usd: 0.9 })] });
  const rough = await r.runner.estimate(R);
  assert.deepEqual([rough.basis, rough.size, rough.ms, rough.usd], ['repo', 'L', [240000, 420000], [0.4, 0.9]]);
  assert.equal((await r.runner.estimate(R, { kind: 'init' })).basis, 'none', 'setup has never run here: no idea yet');
  await assert.rejects(r.runner.estimate(R, { kind: 'whatever' }), /kind must be/);
  const failing = await make({ env: { STUB_MODE: 'fail' }, sizeHint: async () => 'S', history: [past(), past(), past()] });
  await failing.runner.start(R, { mode: 'once', confirm: true });
  assert.equal((await failing.idle(R)).lastTick.ok, false);
  assert.deepEqual([failing.history().length, failing.history()[3].ok], [4, false]);
  assert.equal((await failing.runner.estimate(R)).n, 3, 'the failed run is kept but no guess is made from it');
  const hung = await make({ env: { STUB_MODE: 'hang' }, history: [past()] });
  await hung.runner.start(R, { mode: 'once', confirm: true });
  await until(() => hung.runner.status(R).status === 'running');
  hung.runner.stop(R);
  await hung.idle(R);
  assert.equal(hung.history().length, 1, 'a run the person stopped is not kept');
});

test('a slow or broken size lookup never holds a start up, and an old history file opens as before', async () => {
  const r = await make({ sizeHint: () => new Promise(() => {}), history: [{ at: '2025-01-01T00:00:00Z', ms: 5, extra: 'ignored' }, 'junk'] });
  const t0 = Date.now();
  await r.runner.start(R, { mode: 'once', confirm: true });
  await r.idle(R);
  assert.ok(Date.now() - t0 < 20000);
  assert.equal(r.history().at(-1).size, '');
  const broken = await make({ sizeHint: async () => { throw new Error('GitHub is down'); } });
  assert.equal((await broken.runner.estimate(R)).size, '');
});

/* ------------------------------ the place ------------------------------ */

test('every session is started through the runner\'s place, which can refuse; today that place is this computer', async () => {
  const seen = []; const local = localPlace(); let open = true;
  const place = { id: 'test-place', label: 'A test place', check: () => (open ? { ok: true, reason: '' } : { ok: false, reason: 'This place is closed.' }), spawn: (c, a, o) => { seen.push({ args: a, cwd: o.cwd }); return local.spawn(c, a, o); }, kill: local.kill };
  const r = await make({ place });
  assert.deepEqual(r.runner.status(R).place, { id: 'test-place', label: 'A test place' });
  await r.runner.start(R, { mode: 'once', confirm: true });
  await r.idle(R);
  assert.equal(seen.length, 1);
  assert.ok(seen[0].args.includes('/delivery-loop:delivery-tick'));
  open = false;
  await assert.rejects(r.runner.start(R, { mode: 'once', confirm: true }), /This place is closed\./);
  assert.equal(seen.length, 1, 'refused before anything was started');
  assert.deepEqual((await make()).runner.status(R).place, { id: 'local', label: 'This computer' });
});

/* ------------------------------ try it on this computer ------------------------------ */

test('trying a pull request needs its own confirmation, and is refused on a read-only board, for a fork and without a start command', async () => {
  const r = await make();
  await assert.rejects(r.runner.tryStart(R, { pr: 21 }), /Confirmation required: trying a pull request runs the code of its branch on this computer/);
  await assert.rejects(r.runner.tryStart(R, { pr: 21, confirm: 'yes' }), /Confirmation required/);
  await assert.rejects(r.runner.tryStart(R, { pr: 0, confirm: true }), /which pull request/);
  assert.equal(r.runner.tryStatus(), null);
  assert.equal(existsSync(join(r.dir, '.workspaces')), false, 'nothing was cloned or run');
  await assert.rejects(r.runner.tryStart(R, { pr: 22, confirm: true }), /owned by someone else\. Its code is not run here/);
  await assert.rejects(r.runner.tryStart('acme/nogate', { pr: 21, confirm: true }), new RegExp(NO_CMD.slice(0, 50)));
  assert.equal(r.runner.tryStatus().status, 'failed');
  assert.equal(existsSync(join(r.dir, 'try-dump.json')), false, 'the branch\'s program never ran');
  const ro = await make({ readOnly: true });
  await assert.rejects(ro.runner.tryStart(R, { pr: 21, confirm: true }), /READ_ONLY=1/);
});

test('a confirmed try runs the branch on a free local port with no GitHub token and no Claude key, and Stop ends it', async () => {
  const r = await make(); const writes = mock.writes().length;
  const first = await r.runner.tryStart(R, { pr: 21, confirm: true });
  assert.deepEqual([first.repo, first.pr, first.sha, first.url], [R, 21, SHA, ''], 'no link is given before something answers');
  const ready = await until(() => { const s = r.runner.tryStatus(); if (s.status === 'failed') throw new Error(`${s.error} ${s.tail.join(' | ')}`); return s.status === 'ready' && s; });
  assert.match(ready.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(await (await fetch(ready.url)).text(), 'hello from the branch');
  const d = r.dump();
  assert.equal(d.cwd.toLowerCase(), join(r.dir, '.workspaces', 'acme', 'timesheet', '.worktrees', 'try-21').toLowerCase(), 'in its own folder, not in the main checkout');
  const env = JSON.stringify(d.env);
  for (const secret of [TOK.alice, TOK.bob, GOOD_KEY, 'sk-ant-FAKEambient']) assert.ok(!env.includes(secret), 'a credential reached the branch\'s program');
  assert.deepEqual([d.env.GH_TOKEN, d.env.ANTHROPIC_API_KEY, d.env.HOST], [undefined, undefined, '127.0.0.1']);
  assert.ok(ready.tail.some((l) => /listening, token none/.test(l)));
  await assert.rejects(r.runner.tryStart(R, { pr: 21, confirm: true }), /is being tried on this computer\. Stop that one first/);
  const stopped = await r.runner.tryStop();
  assert.deepEqual([stopped.status, stopped.url], ['stopped', '']);
  await until(async () => { try { await fetch(ready.url); return false; } catch { return true; } });
  await until(() => !existsSync(d.cwd));
  assert.equal(mock.writes().length, writes, 'trying changes nothing on GitHub');
});
