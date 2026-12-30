// Round 3 "build" over the real handler on the hosted board, with the owner and two members: the story of a piece of
// work and "Undo this" go out with each person's own GitHub token and nobody is answered from another's; the runner's
// new routes stay closed to members and to the hosted board; nothing is written without confirm: true.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './open-harness.mjs';
import { startBuildMock } from './mock-build.mjs';
import { WHY_NOT } from '../build.mjs';

const gh = await startBuildMock();
const h = await boot({ GITHUB_API_URL: gh.url, GITHUB_SIGNUP: 'open', AI_GATEWAY_API_KEY: undefined, MEMBER_REQUESTS_PER_MINUTE: '100000', MEMBER_CHATS_PER_HOUR: '100000', GITHUB_SIGNINS_PER_ADDRESS: '100000' });
gh.setUpstream(h.gh);
const { send, signIn, owner, mock } = h;
test.after(async () => { await h.close(); await gh.close(); });
const writes = () => mock.writes().length + gh.state.graphql.length;
const SHA21 = 'a1'.repeat(20), MERGE = 'c'.repeat(40);
let bob, dave;

// bob's repository team/loop: its pull request 21 has a preview, and pull request 50 was merged for task 3.
gh.state.deployments[`team/loop@${SHA21}`] = [{ id: 7, environment: 'Preview' }];
gh.state.depStatuses[7] = [{ state: 'success', environment_url: 'https://loop-pr-21.vercel.app' }];
gh.mergedPull('team/loop', 50, { title: 'Scaffold the export module (#3)', body: 'Closes #3', mergeSha: MERGE });
gh.mergedPull('acme/timesheet', 50, { title: 'Scaffold the export module (#3)', body: 'Closes #3', mergeSha: MERGE });

test('a member sees the story of their own work, read with their own token, up to where it stops for them', async () => {
  bob = (await signIn('bob')).session; dave = (await signIn('dave')).session;
  const before = mock.log.length; const w = writes();
  const r = await send('/api/path?repo=team/loop&issue=4', { cookie: bob });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.at, r.json.issue.number, r.json.pr.number, r.json.pr.state], ['ready', 4, 21, 'open']);
  assert.deepEqual(r.json.steps.map((s) => s.state), ['done', 'done', 'done', 'now', 'todo']);
  assert.deepEqual(r.json.preview.links.map((l) => [l.url, l.host]), [['https://loop-pr-21.vercel.app/', 'loop-pr-21.vercel.app']]);
  assert.deepEqual([r.json.can.ship, r.json.can.change, r.json.can.build, r.json.tryLocal, r.json.trying], [true, true, false, false, null], 'a member is never offered a build or a run on someone\'s computer');
  const asked = mock.log.slice(before).filter((e) => e.path?.startsWith('/repos/'));
  assert.ok(asked.length > 0 && asked.every((e) => e.login === 'bob'), 'every GitHub request went out as bob');
  // A task nobody is building: the path stops for a member at "building", with the reason in plain words.
  const waiting = await send('/api/path?repo=team/loop&issue=8', { cookie: bob });
  assert.deepEqual([waiting.json.at, waiting.json.stop, waiting.json.can.build], ['planned', WHY_NOT.member, false]);
  assert.match(waiting.json.stop, /needs a safe, paid place/);
  assert.equal(writes(), w, 'reading a story changes nothing');
});

test('nobody is answered from another person\'s story, and the owner\'s repositories stay the owner\'s', async () => {
  const d = await send('/api/path?repo=team/loop&issue=4', { cookie: dave });
  assert.equal(d.status, 500);
  assert.doesNotMatch(d.text, /vercel\.app|CSV|export/i, 'nothing of what bob was just shown');
  const o = await send('/api/path?repo=acme/timesheet&issue=4', { cookie: bob });
  assert.equal(o.status, 500);
  assert.doesNotMatch(o.text, /vercel|CSV/i);
  for (const cookie of [bob, dave]) assert.equal((await send('/api/undo?repo=acme/timesheet&number=50', { cookie })).status, 500, 'the owner\'s merged work cannot even be looked at');
  assert.equal((await send('/api/path?repo=../../etc&issue=1', { cookie: bob })).status, 500);
  const mine = await send('/api/path?repo=acme/timesheet&issue=4', { cookie: owner });
  assert.deepEqual([mine.status, mine.json.at, mine.json.preview.state], [200, 'ready', 'none'], 'the owner reads their own, where no preview service has spoken');
  assert.match(mine.json.preview.hint, /no preview service/);
  assert.equal(mine.json.tryLocal, false, 'on the hosted board nothing is run, for the owner either');
  assert.equal((await send('/api/path?repo=acme/timesheet&issue=8', { cookie: owner })).json.stop, WHY_NOT.hosted);
});

test('the runner\'s new routes are the owner\'s alone, and on the hosted board they start nothing', async () => {
  const w = writes();
  for (const cookie of [bob, dave]) {
    for (const p of ['/api/runner/estimate?repo=team/loop', '/api/runner/try?repo=team/loop&pr=21']) { const r = await send(p, { cookie }); assert.deepEqual([r.status, r.json.error], [403, 'Only the owner of this board can do that.'], p); }
    for (const p of ['/api/runner/try', '/api/runner/try/stop']) assert.equal((await send(p, { cookie, body: { repo: 'team/loop', pr: 21, confirm: true } })).status, 403, p);
  }
  for (const p of ['/api/runner/try', '/api/runner/try/stop']) { const r = await send(p, { cookie: owner, body: { repo: 'acme/timesheet', pr: 21, confirm: true } }); assert.equal(r.status, 403, p); assert.match(r.json.error, /Not available on the hosted board/); }
  const est = await send('/api/runner/estimate?repo=acme/timesheet', { cookie: owner });
  assert.deepEqual([est.status, est.json.basis, est.json.ms, est.json.usd], [200, 'none', null, null], 'no runs here: no number');
  assert.equal(writes(), w);
});

test('a member finds the finished work of their task and can prepare an undo of it, once, as themselves', async () => {
  const done = await send('/api/path?repo=team/loop&issue=3', { cookie: bob });
  assert.deepEqual([done.status, done.json.at, done.json.pr.number, done.json.pr.state, done.json.can.undo, done.json.can.ship], [200, 'live', 50, 'merged', true, false]);
  const look = await send('/api/undo?repo=team/loop&number=50', { cookie: bob });
  assert.deepEqual([look.json.state, look.json.base, look.json.otherBranch, look.json.existing, look.json.id], ['can', 'main', false, null, undefined]);
  const w = writes(); const rest = mock.writes().length;
  for (const body of [{ repo: 'team/loop', number: 50 }, { repo: 'team/loop', number: 50, confirm: 'true' }]) { const r = await send('/api/undo', { cookie: bob, body }); assert.equal(r.status, 500); assert.match(r.json.error, /Confirmation required/); }
  assert.equal(writes(), w, 'without confirm: true nothing is written');
  const [a, b] = await Promise.all([send('/api/undo', { cookie: bob, body: { repo: 'team/loop', number: 50, confirm: true } }), send('/api/undo', { cookie: bob, body: { repo: 'team/loop', number: 50, confirm: true } })]);
  assert.deepEqual([a.status, b.status, a.json.number, b.json.number, a.json.as], [200, 200, 900, 900, 'bob'], 'pressed twice: one pull request');
  assert.deepEqual(gh.state.graphql.map((g) => [g.login, g.repo]), [['bob', 'team/loop']], 'one request to GitHub, with bob\'s token');
  assert.equal(mock.writes().length, rest, 'and nothing else: no merge, no label, no comment');
  const again = await send('/api/undo', { cookie: bob, body: { repo: 'team/loop', number: 50, confirm: true } });
  assert.deepEqual([again.json.number, again.json.already, gh.state.graphql.length], [900, true, 1]);
  assert.deepEqual((await send('/api/undo?repo=team/loop&number=50', { cookie: bob })).json.existing, { number: 900, url: 'https://github.com/team/loop/pull/900', merged: false });
  // The undo is an ordinary pull request: it has a story of its own and is merged the normal way, by a person.
  const undo = await send('/api/path?repo=team/loop&pr=900', { cookie: bob });
  assert.deepEqual([undo.json.pr.state, undo.json.can.ship], ['open', true]);
});

test('undo refuses where it cannot help: an open pull request, a read-only account, and later work in the way', async () => {
  const open = await send('/api/undo', { cookie: bob, body: { repo: 'team/loop', number: 21, confirm: true } });
  assert.equal(open.status, 500); assert.match(open.json.error, /not merged yet, so there is nothing to undo/);
  // The owner (alice) can read team/loop but not change it.
  const n = gh.state.graphql.length;
  const ro = await send('/api/undo?repo=team/loop&number=50', { cookie: owner });
  assert.equal(ro.json.state, 'prepared', 'the undo bob prepared is found by anyone who can read the repository');
  gh.state.merged['team/loop'] = gh.state.merged['team/loop'].filter((p) => p.number !== 900);
  assert.equal((await send('/api/undo?repo=team/loop&number=50', { cookie: owner })).json.state, 'no-permission');
  const refused = await send('/api/undo', { cookie: owner, body: { repo: 'team/loop', number: 50, confirm: true } });
  assert.match(refused.json.error, /can read this repository but not change it/);
  assert.equal(gh.state.graphql.length, n, 'GitHub was not asked to change anything');
  gh.state.revert = 'conflict';
  const stuck = await send('/api/undo', { cookie: bob, body: { repo: 'team/loop', number: 50, confirm: true } });
  assert.equal(stuck.status, 500);
  assert.match(stuck.json.error, /could not undo this by itself, because later work changed the same lines\. Nothing was changed/);
  gh.state.revert = 'lost';
  const lost = await send('/api/undo', { cookie: bob, body: { repo: 'team/loop', number: 50, confirm: true } });
  assert.deepEqual([lost.status, lost.json.already], [200, true], 'GitHub did it but the answer was lost: found, not made twice');
  gh.state.revert = 'ok';
});

test('a check that failed on the main branch after the merge is told, and only then is undo suggested', async () => {
  const fine = await send('/api/path?repo=acme/timesheet&issue=3&fresh=1', { cookie: owner });
  assert.deepEqual([fine.json.at, fine.json.mark, fine.json.troubled], ['live', 'done', false]);
  gh.state.checks[MERGE] = [{ name: 'deploy', status: 'completed', conclusion: 'failure' }];
  const bad = await send('/api/path?repo=acme/timesheet&issue=3&fresh=1', { cookie: owner });
  assert.deepEqual([bad.json.mark, bad.json.troubled, bad.json.line], ['failed', true, 'Merged into main, and a check failed there afterwards.']);
  delete gh.state.checks[MERGE];
  gh.state.deployments[MERGE] = [{ id: 9, environment: 'Production', production_environment: true }];
  gh.state.depStatuses[9] = [{ state: 'success', environment_url: 'https://timesheet.example.org' }];
  const live = await send('/api/path?repo=acme/timesheet&issue=3&fresh=1', { cookie: owner });
  assert.deepEqual([live.json.mark, live.json.line, live.json.preview.links[0].host], ['done', 'Merged into main and on the site.', 'timesheet.example.org']);
});

test('a person who deletes their account leaves nothing of this behind', async () => {
  const asked = () => mock.log.filter((e) => e.login === 'bob' && /^\/repos\/team\/loop\/pulls\/21$/.test(e.path || '')).length;
  await send('/api/path?repo=team/loop&issue=4', { cookie: bob });
  const kept = asked();
  await send('/api/path?repo=team/loop&issue=4', { cookie: bob });
  assert.equal(asked(), kept, 'a second look is answered from what is kept for bob');
  assert.equal((await send('/api/account/delete', { cookie: bob, body: { confirm: 'bob' } })).status, 200);
  assert.equal(h.keys(':u:2').filter((k) => /path|undo|run-history/.test(k)).length, 0, 'nothing of it was ever stored for them');
  bob = (await signIn('bob')).session; // they join again: nothing from before is still held
  assert.equal((await send('/api/path?repo=team/loop&issue=4', { cookie: bob })).status, 200);
  assert.equal(asked(), kept + 1, 'GitHub is asked again');
});
