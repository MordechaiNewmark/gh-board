// The pure parts of round 3 "build": which links may be shown as "a link to try", the story of one piece of work,
// "Undo this" against a scripted GitHub client, and the time and cost guess from a person's own finished runs.
// Nothing here talks to a network: `gh` is a function over a small in-memory GitHub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { safeLink, previewLinks, NO_PREVIEW } from '../loop/preview.mjs';
import { tell, createPath } from '../loop/path.mjs';
import { createUndo, undoes, whyNot } from '../loop/undo.mjs';
import { guess, accuracy, range, cleanHistory, fileHistory, fromLogs, nextSize, lastModel, MAX_RUNS } from '../runner/estimate.mjs';
import { previewCmd } from '../runner/try.mjs';
import { sizeOfWork, BUILD_MEMBER_ROUTES } from '../build.mjs';
import { MEMBER_ROUTES } from '../users.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'ghb-bu-'));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

/* ------------------------------ a link to try ------------------------------ */

test('only an https link to a public host name is ever shown, with its host', () => {
  assert.deepEqual(safeLink('https://my-app-git-fix.vercel.app/x?y=1'), { url: 'https://my-app-git-fix.vercel.app/x?y=1', host: 'my-app-git-fix.vercel.app' });
  for (const bad of ['http://my-app.vercel.app', 'javascript:alert(1)', 'data:text/html,<script>', 'https://user:pw@evil.example.com', 'https://localhost/x', 'https://127.0.0.1/', 'https://[::1]/', 'https://192.168.1.4/',
    'https://intranet/', 'https://box.local/', 'https://a.internal/', 'https://ok.example.org:8443/', 'ftp://files.example.org', ' https://x.example.org', 'https://x.example.org/\n', '', null, 42, `https://x.example.org/${'a'.repeat(700)}`]) assert.equal(safeLink(bad), null, String(bad).slice(0, 40));
  assert.equal(safeLink('https://аррӏе.com/').host.startsWith('xn--'), true, 'a look-alike name is shown in its plain ASCII form');
});

test('links come from deployments, and from a preview service\'s status or check; dashboards and log pages are not "a link to try"', () => {
  const dep = (environment, state, environment_url, extra = {}) => ({ environment, ...extra, statuses: [{ state, environment_url }, { state: 'pending' }] });
  const ready = previewLinks({ deployments: [dep('Preview', 'success', 'https://app-pr-7.vercel.app')], statuses: [{ context: 'Vercel', state: 'success', target_url: 'https://vercel.com/acme/app/8xYz' }] });
  assert.deepEqual(ready, { state: 'ready', links: [{ url: 'https://app-pr-7.vercel.app/', host: 'app-pr-7.vercel.app', name: 'Preview', from: 'deployment', production: false }], service: true, production: false });
  const netlify = previewLinks({ statuses: [{ context: 'netlify/site/deploy-preview', state: 'success', target_url: 'https://deploy-preview-7--site.netlify.app' }, { context: 'ci/build', state: 'success', target_url: 'https://ci.example.org/1' }] });
  assert.deepEqual(netlify.links.map((l) => [l.host, l.from]), [['deploy-preview-7--site.netlify.app', 'status']], 'an ordinary CI status is not a preview');
  assert.equal(previewLinks({ runs: [{ name: 'Cloudflare Pages', status: 'completed', conclusion: 'success', details_url: 'https://dash.cloudflare.com/x/pages' }] }).state, 'none', 'a link to the service\'s dashboard is not shown as the preview');
  assert.equal(previewLinks({ deployments: [dep('Preview', 'in_progress', '')] }).state, 'pending');
  assert.equal(previewLinks({ deployments: [dep('Preview', 'failure', '')] }).state, 'failed');
  assert.equal(previewLinks({ deployments: [dep('Preview', 'inactive', 'https://gone.vercel.app')] }).state, 'none', 'a deployment that was taken down is not offered');
  assert.equal(previewLinks({ deployments: [dep('Preview', 'success', 'http://insecure.example.org')] }).links.length, 0);
  assert.equal(previewLinks({ deployments: [dep('Preview', 'success', 'javascript:alert(1)')] }).links.length, 0);
  assert.deepEqual([previewLinks({}).state, previewLinks({ unknown: true }).state], ['none', 'unknown'], 'when GitHub would not say, "no preview service" is not claimed');
  assert.equal(previewLinks({ deployments: [dep('Production', 'success', 'https://app.example.org')] }).production, true);
  assert.equal(previewLinks({ deployments: [dep('x\u0000<b>y', 'success', 'https://a.example.org')] }).links[0].name, 'x <b>y', 'a name is kept as text');
  assert.match(NO_PREVIEW, /no preview service/);
});

/* ------------------------------ the story ------------------------------ */

const marks = (t) => t.steps.map((s) => `${s.id}:${s.state}`).join(' ');
const owner = { ok: true, running: false, reason: '' };
const memberBuild = { ok: false, running: false, reason: 'Building is not offered here.' };

test('the story of a piece of work says only what the facts say', () => {
  const task = (state, o = {}) => ({ number: 5, state, open: true, blockedBy: [], pr: null, ...o });
  let t = tell({ task: task('ready'), build: owner });
  assert.equal(marks(t), 'planned:now building:todo checking:todo ready:todo live:todo');
  assert.equal(t.stop, '');
  t = tell({ task: task('ready'), build: memberBuild });
  assert.equal(t.stop, 'Building is not offered here.', 'a member sees the path up to where it stops for them, with the reason');
  assert.match(tell({ task: task('blocked', { blockedBy: [{}, {}] }), build: owner }).line, /waits for 2 other tasks/);
  assert.equal(marks(tell({ task: task('claimed'), build: owner })), 'planned:done building:now checking:todo ready:todo live:todo');
  const pr = { number: 9, state: 'open', draft: false, base: 'main' };
  assert.equal(marks(tell({ task: task('in-review'), pr, ci: 'pending', build: owner })), 'planned:done building:done checking:now ready:todo live:todo');
  assert.equal(marks(tell({ task: task('in-review'), pr, ci: 'failure', build: owner })), 'planned:done building:done checking:failed ready:todo live:todo');
  assert.equal(marks(tell({ task: task('needs-human'), pr, build: owner })), 'planned:done building:done checking:stopped ready:todo live:todo');
  t = tell({ task: task('changes-requested', { pr: { iteration: 2, of: 3 } }), pr, build: owner });
  assert.equal(t.at, 'building'); assert.match(t.line, /goes back to an agent to fix \(try 2 of 3\)/);
  assert.match(tell({ task: task('changes-requested'), pr, build: { ok: true, running: true, reason: '' } }).line, /An agent is fixing it/, 'only said while a run is really going');
  assert.equal(tell({ task: task('changes-requested'), pr, build: memberBuild }).stop, 'Building is not offered here.');
  assert.match(tell({ pr, ci: 'none' }).line, /No automatic checks ran/, 'passing checks are never claimed where none ran');
  assert.match(tell({ pr, ci: 'success' }).line, /Checks passed/);
  assert.equal(tell({ task: task('approved'), pr, ci: 'pending', build: owner }).at, 'checking', 'approved, but checks still run: not ready yet');
  t = tell({ task: task('approved'), pr, ci: 'success', preview: { state: 'ready', links: [{}] }, build: memberBuild });
  assert.equal(marks(t), 'planned:done building:done checking:done ready:now live:todo');
  assert.equal(t.stop, '', 'what a member can do themselves (ship, change) is not stopped');
  const merged = { number: 9, state: 'merged', base: 'main' };
  t = tell({ pr: merged, after: null });
  assert.equal(marks(t), 'planned:done building:done checking:done ready:done live:done');
  assert.match(t.line, /Merged into main\. No hosting service reported back/, 'merged is not called "on the site" without a hosting service saying so');
  assert.match(tell({ pr: merged, after: { ci: 'success', deploy: { state: 'ready', production: true, service: true } } }).line, /on the site/);
  t = tell({ pr: merged, after: { ci: 'failure', deploy: { state: 'none', service: false } } });
  assert.deepEqual([t.mark, t.line], ['failed', 'Merged into main, and a check failed there afterwards.']);
  assert.equal(tell({ pr: merged, after: { ci: 'success', deploy: { state: 'failed', service: true } } }).mark, 'failed');
  assert.match(tell({ issue: { number: 3, state: 'open' } }).line, /not a task for the agents yet/);
  assert.match(tell({ issue: { number: 3, state: 'closed' } }).line, /No merged pull request was found/);
});

/** A small GitHub: what one account sees. `calls` counts requests. */
function github({ pulls = {}, closed = [], deployments = {}, depStatuses = {}, statuses = {}, checks = {}, refuseDeployments = false, issues = {} } = {}) {
  const calls = [];
  const gh = async (path) => {
    calls.push(path);
    let m;
    if ((m = /\/pulls\/(\d+)$/.exec(path))) { if (!pulls[m[1]]) throw new Error(`GitHub 404 on GET ${path}`); return pulls[m[1]]; }
    if (/\/pulls\?state=closed/.test(path)) return closed;
    if ((m = /\/issues\/(\d+)$/.exec(path))) { if (!issues[m[1]]) throw new Error(`GitHub 404 on GET ${path}`); return issues[m[1]]; }
    if ((m = /\/deployments\?sha=([0-9a-f]+)/.exec(path))) { if (refuseDeployments) throw new Error('GitHub 403'); return deployments[m[1]] || []; }
    if ((m = /\/deployments\/(\d+)\/statuses/.exec(path))) return depStatuses[m[1]] || [];
    if ((m = /\/commits\/([0-9a-f]+)\/status$/.exec(path))) return { state: 'success', statuses: statuses[m[1]] || [] };
    if ((m = /\/commits\/([0-9a-f]+)\/check-runs/.exec(path))) return { check_runs: checks[m[1]] || [] };
    throw new Error(`GitHub 404 on GET ${path}`);
  };
  return { gh, calls };
}
const A = 'a'.repeat(40), M = 'c'.repeat(40);
const card = (number, state, o = {}) => ({ number, title: `Task ${number}`, state, open: state !== 'done', blockedBy: [], size: 'S', pr: null, ...o });

test('one story from GitHub: a task with a pull request, its checks and the link its preview service posted', async () => {
  const path = createPath();
  const world = github({
    pulls: { 9: { number: 9, title: 'Export button (#5)', state: 'open', html_url: 'https://github.com/o/r/pull/9', head: { sha: A, repo: { full_name: 'o/r' } }, base: { ref: 'main', repo: { full_name: 'o/r' } }, body: 'Closes #5' } },
    deployments: { [A]: [{ id: 41, environment: 'Preview' }] }, depStatuses: { 41: [{ state: 'success', environment_url: 'https://r-pr-9.vercel.app' }] },
    checks: { [A]: [{ name: 'gate', status: 'completed', conclusion: 'success' }] },
  });
  const snapshot = async () => ({ cards: [card(5, 'approved', { pr: { number: 9, iteration: 0, of: 3 } })] });
  const s = await path.story('owner', 'o/r', { issue: 5 }, { gh: world.gh, snapshot, build: owner });
  assert.equal(s.at, 'ready');
  assert.deepEqual(s.preview, { state: 'ready', links: [{ url: 'https://r-pr-9.vercel.app/', host: 'r-pr-9.vercel.app', name: 'Preview', from: 'deployment', production: false }], hint: '' });
  assert.deepEqual(s.can, { ship: true, change: true, undo: false, build: false });
  const next = await createPath().story('owner', 'o/r', { issue: 5 }, { gh: world.gh, snapshot: async () => ({ cards: [card(5, 'changes-requested', { pr: { number: 9, iteration: 1, of: 3 } })] }), build: owner });
  assert.deepEqual([next.at, next.can.build, 'agents' in next], ['building', true, false], 'sent back: the owner is offered the next round');
  assert.deepEqual([s.issue.number, s.pr.number, s.pr.state], [5, 9, 'open']);
  const n = world.calls.length;
  assert.equal((await path.story('owner', 'o/r', { pr: 9 }, { gh: world.gh, snapshot, build: owner })).at, 'ready', 'asked by its pull request: the same story');
  assert.equal(world.calls.length, n, 'a second look soon after asks GitHub nothing more');
  await path.story('owner', 'o/r', { issue: 5 }, { gh: world.gh, snapshot, build: owner, fresh: true });
  assert.ok(world.calls.length > n, 'unless a fresh look is asked for');
});

test('what is kept between two looks is kept per person: nobody is answered from another\'s', async () => {
  const path = createPath();
  const pull = { number: 9, title: 'x', state: 'open', head: { sha: A }, base: { ref: 'main' }, body: '' };
  const theirs = github({ pulls: { 9: pull }, deployments: { [A]: [{ id: 1, environment: 'Preview' }] }, depStatuses: { 1: [{ state: 'success', environment_url: 'https://secret-preview.example.org' }] } });
  const snapshot = async () => ({ cards: [] });
  const first = await path.story('7', 'o/private', { pr: 9 }, { gh: theirs.gh, snapshot });
  assert.equal(first.preview.links[0].host, 'secret-preview.example.org');
  const stranger = github({}); // this account cannot see the repository at all
  await assert.rejects(path.story('8', 'o/private', { pr: 9 }, { gh: stranger.gh, snapshot }), /GitHub 404/, 'the other person is asked of GitHub with their own client, and refused');
  await assert.rejects(path.story('8', 'O/Private', { pr: 9 }, { gh: stranger.gh, snapshot }), /GitHub 404/);
  assert.ok(stranger.calls.length >= 2);
  path.forget('7');
  const n = theirs.calls.length;
  await path.story('7', 'o/private', { pr: 9 }, { gh: theirs.gh, snapshot });
  assert.ok(theirs.calls.length > n, 'after forget() nothing of the person is held');
});

test('no preview service: said in plain words how to get one; refused by GitHub: not claimed', async () => {
  const pull = { number: 9, title: 'x', state: 'open', head: { sha: A }, base: { ref: 'main' }, body: '' };
  const snapshot = async () => ({ cards: [] });
  const none = await createPath().story('owner', 'o/r', { pr: 9 }, { gh: github({ pulls: { 9: pull } }).gh, snapshot });
  assert.deepEqual([none.preview.state, none.preview.hint], ['none', NO_PREVIEW]);
  const refused = await createPath().story('owner', 'o/r', { pr: 9 }, { gh: github({ pulls: { 9: pull }, refuseDeployments: true }).gh, snapshot });
  assert.deepEqual([refused.preview.state, refused.preview.hint], ['unknown', '']);
});

test('finished work: the merged pull request is found for its task, and a failure on the main branch afterwards is told', async () => {
  const merged = { number: 9, title: 'Export button (#5)', state: 'closed', merged_at: '2026-01-02T00:00:00Z', merge_commit_sha: M, head: { sha: A }, base: { ref: 'main' }, body: 'Closes #5' };
  const world = github({ pulls: { 9: merged }, closed: [{ number: 12, merged_at: null, title: 'other', body: 'Closes #5' }, merged], checks: { [M]: [{ name: 'deploy', status: 'completed', conclusion: 'failure' }] } });
  const s = await createPath().story('owner', 'o/r', { issue: 5 }, { gh: world.gh, snapshot: async () => ({ cards: [card(5, 'done')] }), build: owner });
  assert.deepEqual([s.at, s.mark, s.troubled, s.can.undo, s.can.ship], ['live', 'failed', true, true, false]);
  assert.equal(s.line, 'Merged into main, and a check failed there afterwards.');
  const fine = await createPath().story('owner', 'o/r', { issue: 5 }, { gh: github({ pulls: { 9: merged }, closed: [merged] }).gh, snapshot: async () => ({ cards: [card(5, 'done')] }), build: owner });
  assert.deepEqual([fine.mark, fine.troubled], ['done', false]);
  await assert.rejects(createPath().story('owner', 'o/r', {}, { gh: world.gh, snapshot: async () => ({ cards: [] }) }), /which issue or pull request/);
});

/* ------------------------------ undo ------------------------------ */

/** GitHub for undo: one merged pull request, and a revertPullRequest that behaves as told. */
function undoWorld({ mode = 'ok', push = true, base = 'main', merged = true, list = [], ahead = 2 } = {}) {
  const calls = []; const made = [];
  const pull = { number: 21, node_id: 'PR_21', title: 'Add the CSV export', state: merged ? 'closed' : 'open', merged_at: merged ? '2026-03-01T10:00:00Z' : null, merge_commit_sha: M, base: { ref: base }, head: { ref: 'task/4-csv' }, body: 'Closes #4' };
  const gh = async (path, o = {}) => {
    calls.push(`${o.method || 'GET'} ${path}`);
    if (path === '/graphql') {
      if (mode === 'conflict') return { data: { revertPullRequest: null }, errors: [{ type: 'UNPROCESSABLE', message: 'Sorry, this pull request couldn\'t be reverted automatically. It may have already been reverted, or the content may have changed since it was merged.' }] };
      if (mode === 'forbidden') return { data: null, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by personal access token' }] };
      await new Promise((r) => setTimeout(r, 20));
      const pr = { number: 40 + made.length, state: 'open', merged_at: null, created_at: '2026-03-02T00:00:00Z', html_url: `https://github.com/o/r/pull/${40 + made.length}`, body: o.body.variables.body, head: { ref: 'revert-21-task/4-csv' } };
      made.push(pr);
      if (mode === 'lost') throw new Error('GitHub 502 on POST /graphql: Bad Gateway');
      return { data: { revertPullRequest: { revertPullRequest: { number: pr.number, url: pr.html_url } } } };
    }
    if (/\/pulls\/21$/.test(path)) return pull;
    if (/\/pulls\?state=all/.test(path)) return [...made, ...list];
    if (/\/compare\//.test(path)) return { ahead_by: ahead };
    if (path === '/repos/o/r') return { default_branch: 'main', permissions: { push, pull: true } };
    throw new Error(`GitHub 404 on ${path}`);
  };
  return { gh, calls, made, writes: () => calls.filter((c) => !c.startsWith('GET')) };
}

test('undo prepares one new pull request that reverses a merged one, and never merges', async () => {
  const w = undoWorld(); const undo = createUndo();
  const at = await undo.look('o/r', 21, { gh: w.gh });
  assert.deepEqual([at.state, at.base, at.otherBranch, at.later, at.existing], ['can', 'main', false, 2, null]);
  assert.equal(w.writes().length, 0, 'looking changes nothing');
  await assert.rejects(async () => undo.make('owner', 'o/r', { number: 21 }, { gh: w.gh, login: 'alice' }), /Confirmation required/);
  assert.equal(w.writes().length, 0);
  const made = await undo.make('owner', 'o/r', { number: 21, confirm: true }, { gh: w.gh, login: 'alice' });
  assert.deepEqual(made, { number: 40, url: 'https://github.com/o/r/pull/40', undoOf: 21, already: false, as: 'alice' });
  assert.deepEqual(w.writes(), ['POST /graphql'], 'the one write is the new pull request: no merge, no label, no comment');
  assert.match(w.made[0].body, /^Reverts #21\n/);
  assert.match(w.made[0].body, /Data that was changed in the meantime, and later work built on top of it, are not undone/);
});

test('pressing twice opens one pull request, whether the presses overlap or follow each other', async () => {
  const w = undoWorld(); const undo = createUndo();
  const [a, b] = await Promise.all([undo.make('owner', 'o/r', { number: 21, confirm: true }, { gh: w.gh, login: 'alice' }), undo.make('owner', 'o/r', { number: 21, confirm: true }, { gh: w.gh, login: 'alice' })]);
  assert.deepEqual([a.number, b.number, w.made.length], [40, 40, 1]);
  const again = await undo.make('owner', 'o/r', { number: 21, confirm: true }, { gh: w.gh, login: 'alice' });
  assert.deepEqual([again.number, again.already, w.made.length], [40, true, 1], 'the undo that is already open is the answer');
  assert.equal((await undo.look('o/r', 21, { gh: w.gh })).state, 'prepared');
});

test('undo refuses, in plain words: not merged, already undone, no permission, and later work in the way', async () => {
  const undo = createUndo(); const who = { login: 'alice' };
  let w = undoWorld({ merged: false });
  await assert.rejects(undo.make('owner', 'o/r', { number: 21, confirm: true }, { gh: w.gh, ...who }), /not merged yet, so there is nothing to undo/);
  w = undoWorld({ list: [{ number: 30, state: 'closed', merged_at: '2026-03-03T00:00:00Z', created_at: '2026-03-02T00:00:00Z', body: 'Reverts o/r#21', head: { ref: 'x' } }] });
  await assert.rejects(undo.make('owner', 'o/r', { number: 21, confirm: true }, { gh: w.gh, ...who }), /already undone by pull request #30/);
  w = undoWorld({ list: [{ number: 31, state: 'closed', merged_at: null, created_at: '2026-03-02T00:00:00Z', body: 'Reverts #21', head: { ref: 'x' } }] });
  assert.equal((await undo.look('o/r', 21, { gh: w.gh })).state, 'can', 'an undo that was closed without merging does not count');
  w = undoWorld({ push: false });
  await assert.rejects(undo.make('owner', 'o/r', { number: 21, confirm: true }, { gh: w.gh, ...who }), /can read this repository but not change it/);
  assert.equal(w.writes().length, 0, 'GitHub is not even asked');
  w = undoWorld({ mode: 'forbidden' });
  await assert.rejects(undo.make('owner', 'o/r', { number: 21, confirm: true }, { gh: w.gh, ...who }), /not allowed to change this repository/);
  w = undoWorld({ mode: 'conflict' });
  await assert.rejects(undo.make('owner', 'o/r', { number: 21, confirm: true }, { gh: w.gh, ...who }), /could not undo this by itself, because later work changed the same lines\. Nothing was changed/);
  assert.equal(w.made.length, 0);
  assert.match(whyNot('something <b>odd</b>'), /It said: something <b>odd<\/b>$/);
});

test('merged into another branch than the main one: said so; an answer that was lost is found instead of made twice', async () => {
  const undo = createUndo();
  const at = await undo.look('o/r', 21, { gh: undoWorld({ base: 'release-2' }).gh });
  assert.deepEqual([at.state, at.base, at.mainBranch, at.otherBranch], ['can', 'release-2', 'main', true]);
  const w = undoWorld({ mode: 'lost' });
  const made = await undo.make('owner', 'o/r', { number: 21, confirm: true }, { gh: w.gh, login: 'alice' });
  assert.deepEqual([made.number, made.already, w.made.length], [40, true, 1], 'GitHub carried it out but the answer was lost: the pull request is found');
  assert.equal(undoes({ body: 'Reverts #210' }, 21), false);
  assert.equal(undoes({ body: '', head: { ref: 'revert-21-x' } }, 21), true);
  await assert.rejects(undo.make('owner', 'o/r', { number: 21, confirm: true }, { gh: async (p, o) => { if (o?.method === 'POST') throw new Error('Read-only mode (READ_ONLY=1): writes to GitHub are disabled.'); return undoWorld().gh(p, o); }, login: 'alice' }), /Read-only mode/);
});

/* ------------------------------ the guess ------------------------------ */

const run = (o = {}) => ({ at: '2026-05-01T00:00:00Z', repo: 'o/r', kind: 'tick', par: 1, model: 'm1', size: 'S', ms: 300000, usd: 0.5, billing: 'api', ok: true, ...o });

test('too little history: no number at all', () => {
  const want = { repo: 'o/r', kind: 'tick', par: 1, model: 'm1', size: 'S' };
  assert.deepEqual(guess([], want), { basis: 'none', n: 0, ms: null, usd: null });
  assert.equal(guess([run(), run()], want).basis, 'none', 'two runs are not enough');
  assert.equal(guess([run({ ok: false }), run({ ok: false }), run({ ok: false }), run({ ok: false })], want).basis, 'none', 'failed runs say nothing about how long a finished one takes');
  assert.equal(guess([run({ repo: 'o/other' }), run({ repo: 'o/other' }), run({ repo: 'o/other' }), run({ repo: 'o/other' })], want).basis, 'none', 'four runs elsewhere are not enough for even a rough guess');
});

test('the guess is the range of this person\'s own finished runs of the same size and model; otherwise it is marked rough', () => {
  const want = { repo: 'O/R', kind: 'tick', par: 1, model: 'm1', size: 'S' };
  const mine = [run({ ms: 240000, usd: 0.4 }), run({ ms: 300000, usd: 0.5 }), run({ ms: 420000, usd: 0.9 }), run({ size: 'L', ms: 3000000, usd: 9 }), run({ model: 'm2', ms: 60000, usd: 0.05 })];
  assert.deepEqual(guess(mine, want), { basis: 'same', n: 3, ms: [240000, 420000], usd: [0.4, 0.9] });
  assert.deepEqual(guess(mine, { ...want, size: 'M' }), { basis: 'repo', n: 5, ms: [60000, 3000000], usd: [0.05, 9] }, 'no run of this size: every run of this kind here, which the screen calls rough');
  assert.equal(guess(mine, { ...want, par: 3 }).basis, 'repo');
  assert.equal(guess(mine, { ...want, kind: 'init' }).basis, 'none', 'another kind of run is never mixed in');
  assert.deepEqual(guess([...mine], { ...want, repo: 'o/new' }), { basis: 'kind', n: 5, ms: [60000, 3000000], usd: [0.05, 9] });
  assert.equal(guess([run({ usd: null }), run({ usd: null }), run({ usd: null })], want).usd, null, 'no reported usage: no cost guess, the time guess stays');
  assert.deepEqual(range([1, 2, 3, 4, 5, 6, 7, 8, 9, 100]).map(Math.round), [2, 18], 'with more runs the odd one out does not set the range');
  assert.equal(lastModel(mine, { repo: 'o/r', kind: 'tick' }), 'm2');
});

test('how close past guesses were is counted from the guesses the runs were started with', () => {
  const told = [run({ ms: 300000, guess: { ms: [240000, 420000], usd: [0.4, 0.9], basis: 'same' } }), run({ ms: 900000, usd: 2, guess: { ms: [240000, 420000], usd: [0.4, 0.9], basis: 'same' } }), run({ guess: { ms: [1, 2], usd: null, basis: 'repo' }, ok: false }), run()];
  assert.deepEqual(accuracy(told), { time: { of: 2, hit: 1 }, cost: { of: 2, hit: 1 } });
  assert.deepEqual(accuracy([]), { time: { of: 0, hit: 0 }, cost: { of: 0, hit: 0 } });
});

test('the history is small, holds numbers and short words only, and opens whatever is in the file', async () => {
  const many = Array.from({ length: MAX_RUNS + 50 }, (_, i) => run({ at: new Date(1.7e12 + i * 1000).toISOString() }));
  assert.equal(cleanHistory({ runs: many }).runs.length, MAX_RUNS);
  assert.deepEqual(cleanHistory({ runs: [{ at: 'never', ms: 1 }, null, 'x', { at: '2026-01-01', ms: -5 }, run({ token: 'ghp_x', text: 'the prompt', size: 'S'.repeat(99), billing: 'weird', guess: { ms: [5, 1] } })] }).runs,
    [{ at: '2026-05-01T00:00:00.000Z', repo: 'o/r', kind: 'tick', par: 1, model: 'm1', size: 'SSSSSSSSSSSS', ms: 300000, usd: 0.5, billing: '', ok: true }]);
  assert.deepEqual(cleanHistory(null), { version: 1, runs: [] });
  const file = join(tmp, 'h', '.run-history.json');
  const h = fileHistory(file);
  assert.deepEqual((await h.get()).runs, []);
  await Promise.all([h.add(run({ ms: 1 })), h.add(run({ ms: 2 })), h.add({ junk: true })]);
  assert.deepEqual((await h.get()).runs.map((r) => r.ms), [1, 2], 'runs added together are both kept');
  writeFileSync(file, '{not json');
  assert.deepEqual((await h.get()).runs, [], 'a broken file reads as no history');
  await h.clear();
  assert.equal(existsSync(file), false);
});

test('the first history comes from the runner\'s own logs: finished sessions only, with what they took and used', async () => {
  const root = join(tmp, 'runs'); const dir = join(root, 'acme__timesheet'); mkdirSync(dir, { recursive: true });
  const log = (id, events) => writeFileSync(join(dir, `${id}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n'));
  log('2026-01-01T00-00-00-000Z', [{ t: '2026-01-01T00:00:00.000Z', type: 'note', text: 'Tick started as @alice in supervised mode: /delivery-loop:delivery-tick' }, { t: '2026-01-01T00:00:01.000Z', type: 'init', model: 'claude-x' }, { t: '2026-01-01T00:06:00.000Z', type: 'result', isError: false, costUsd: 0.42, turns: 9 }, { t: '2026-01-01T00:06:01.000Z', type: 'note', text: 'Tick finished.' }]);
  log('2026-01-02T00-00-00-000Z', [{ t: '2026-01-02T00:00:00.000Z', type: 'note', text: 'Skill run started as @alice in supervised mode: /delivery-loop:review-task 21' }, { t: '2026-01-02T00:02:00.000Z', type: 'result', isError: false, costUsd: 0.1 }]);
  log('2026-01-03T00-00-00-000Z', [{ t: '2026-01-03T00:00:00.000Z', type: 'note', text: 'Tick started as @alice in supervised mode: x' }, { t: '2026-01-03T00:00:09.000Z', type: 'result', isError: true, costUsd: 0.01 }]);
  log('2026-01-04T00-00-00-000Z', [{ t: '2026-01-04T00:00:00.000Z', type: 'note', text: 'Tick started as @alice in supervised mode: x' }]); // killed: no result
  writeFileSync(join(dir, 'junk.jsonl'), 'not json\n');
  const seeded = await fromLogs(root);
  assert.deepEqual(seeded.map((r) => [r.repo, r.kind, r.model, r.ms, r.usd, r.size]), [['acme/timesheet', 'tick', 'claude-x', 361000, 0.42, ''], ['acme/timesheet', 'skill:review-task', '', 120000, 0.1, '']]);
  assert.deepEqual(await fromLogs(join(tmp, 'nothing-here')), []);
  const file = join(tmp, 'seeded', '.run-history.json');
  const h = fileHistory(file, { seed: () => fromLogs(root) });
  assert.equal((await h.get()).runs.length, 2);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).runs.length, 2, 'and it is saved, so the logs are read once');
});

test('the size a guess goes by is the first task an agent could start; PREVIEW_CMD is read as text, never run', async () => {
  const cards = [{ number: 9, open: true, state: 'ready', size: 'M', lint: { problems: [] } }, { number: 4, open: true, state: 'ready', size: 'L', lint: { problems: [{ level: 'error' }] } }, { number: 2, open: true, state: 'claimed', size: 'S', pr: { number: 30 } }];
  assert.equal(nextSize({ cards }), 'M');
  assert.equal(nextSize({ cards: [] }), 'none');
  assert.equal(await sizeOfWork(async () => ({ cards }), { kind: 'skill', args: '#2' }), 'S');
  assert.equal(await sizeOfWork(async () => ({ cards }), { kind: 'skill', args: '30' }), 'S', 'a pull request number finds its task');
  assert.equal(await sizeOfWork(async () => ({ cards }), { kind: 'external', issue: 9 }), 'M');
  assert.equal(await sizeOfWork(async () => { throw new Error('never asked'); }, { kind: 'init' }), '-');
  assert.equal(previewCmd('GATE_CMD="x"\nPREVIEW_CMD="npm run dev -- --port $PORT" # dev\n'), 'npm run dev -- --port $PORT');
  assert.equal(previewCmd('export PREVIEW_CMD=node server.js  # c'), 'node server.js');
  assert.equal(previewCmd('# PREVIEW_CMD="x"\nGATE_CMD=y'), '');
});

test('members get the story and undo, with their own token; everything of the runner stays the owner\'s', () => {
  assert.deepEqual(BUILD_MEMBER_ROUTES, ['GET /api/path', 'GET /api/undo', 'POST /api/undo']);
  for (const r of BUILD_MEMBER_ROUTES) assert.ok(MEMBER_ROUTES.has(r));
  for (const r of ['GET /api/runner/estimate', 'GET /api/runner/try', 'POST /api/runner/try', 'POST /api/runner/try/stop']) assert.equal(MEMBER_ROUTES.has(r), false, r);
});
