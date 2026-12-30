// The inbox routes over the real handler on the hosted board, with the owner and two members: each reads with their
// own GitHub token, keeps their own pins and dismissals, never sees another's, and none of it writes to GitHub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './open-harness.mjs';

const h = await boot({ GITHUB_SIGNUP: 'open', AI_GATEWAY_API_KEY: undefined, MEMBER_REQUESTS_PER_MINUTE: '100000', MEMBER_CHATS_PER_HOUR: '100000', GITHUB_SIGNINS_PER_ADDRESS: '100000' });
const { send, signIn, owner, mock, db, keys } = h;
test.after(() => h.close());
const J = JSON.stringify;
const github = () => mock.log.filter((e) => e.method === 'GET' && /^\/repos\//.test(e.path || '')).length;
let bob, dave;

test('a member reads the inbox of a repository of theirs, with the repository on every row', async () => {
  bob = (await signIn('bob')).session; dave = (await signIn('dave')).session;
  const before = github(); const writes = mock.writes().length;
  const r = await send('/api/inbox?repo=team/loop', { cookie: bob });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.repos, [{ repo: 'team/loop', ok: true, error: '', count: 4, pinned: false }]);
  assert.deepEqual(r.json.items.map((i) => [i.kind, i.repo]), [['needs-human', 'team/loop'], ['merge', 'team/loop'], ['ci-failed', 'team/loop'], ['stale-claim', 'team/loop']]);
  assert.ok(r.json.suggestions.every((s) => s.repo === 'team/loop' && s.action !== 'run'), 'a member is never offered a run');
  const cold = github() - before;
  console.log(`# one repository, read cold: ${cold} GitHub requests`);
  assert.ok(cold > 0 && cold <= 20, `one repository cost ${cold} GitHub requests`);
  assert.ok(mock.log.slice(-cold).every((e) => e.login === 'bob'), 'all of them with bob\'s own token');
  await send('/api/inbox?repo=team/loop', { cookie: bob });
  assert.equal(github() - before, cold, 'asked again within a minute: no further GitHub request');
  assert.equal(mock.writes().length, writes, 'reading the inbox changes nothing on GitHub');
});

test('another member asking for the same repository gets only what their own account can see', async () => {
  const r = await send('/api/inbox?repo=team/loop', { cookie: dave });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.items, [], 'nothing of what bob just read');
  assert.equal(r.json.repos[0].ok, false);
  assert.equal(r.json.repos[0].error, 'GitHub could not find it, or this account cannot see it.');
  assert.doesNotMatch(r.text, /Timezone|needs-human|\/repos\//);
  // The owner's repository, asked for by a member: the same.
  const o = await send('/api/inbox?repo=acme/timesheet', { cookie: bob });
  assert.deepEqual([o.json.items.length, o.json.repos[0].ok], [0, false]);
  assert.equal((await send('/api/inbox?repo=../../etc', { cookie: bob })).status, 500, 'a name that is not owner/name is refused');
});

test('pins and dismissals belong to the person who made them', async () => {
  const sugg = (await send('/api/inbox?repo=team/loop', { cookie: bob })).json.suggestions;
  assert.ok(sugg.length > 0, 'the fixture has something to suggest');
  assert.equal((await send('/api/inbox/pin', { cookie: bob, body: { repo: 'team/loop' } })).status, 200);
  assert.equal((await send('/api/inbox/dismiss', { cookie: bob, body: { id: sugg[0].id } })).status, 200);
  const mine = (await send('/api/inbox', { cookie: bob })).json;
  assert.deepEqual(mine.pins, ['team/loop']);
  assert.deepEqual(mine.repos.map((r) => [r.repo, r.pinned]), [['team/loop', true]], 'a pinned repository is gathered without being asked for');
  assert.ok(!mine.suggestions.some((s) => s.id === sugg[0].id), 'dismissed for bob');
  // The owner can read team/loop too: the suggestion is still there for them, and nothing is pinned.
  const theirs = (await send('/api/inbox?repo=team/loop', { cookie: owner })).json;
  assert.ok(theirs.suggestions.some((s) => s.id === sugg[0].id), J(theirs.suggestions));
  assert.deepEqual(theirs.pins, []);
  const { at, ...none } = (await send('/api/inbox', { cookie: dave })).json;
  assert.deepEqual(none, { repos: [], items: [], suggestions: [], pins: [] }, 'dave has pinned nothing and is shown nothing');
  assert.deepEqual(keys('gh-board:inbox:'), ['gh-board:inbox:u:2'], 'one sealed row, bob\'s');
  assert.doesNotMatch(String(db.raw().get('gh-board:inbox:u:2').v), /team|loop/);
});

test('a stored row moved under another person opens as nothing; bad input is refused', async () => {
  db.raw().set('gh-board:inbox:u:4', { v: db.raw().get('gh-board:inbox:u:2').v, x: 0 });
  assert.deepEqual((await send('/api/inbox', { cookie: dave })).json.pins, []);
  db.raw().delete('gh-board:inbox:u:4');
  assert.equal((await send('/api/inbox/pin', { cookie: bob, body: { repo: 'not a repo' } })).status, 500);
  assert.equal((await send('/api/inbox/dismiss', { cookie: bob, body: { id: '<img src=x>' } })).status, 500);
  assert.equal((await send('/api/inbox/pin', { cookie: bob, body: { repo: 'team/loop', pinned: false } })).json.pins.length, 0);
  assert.equal((await send('/api/inbox/pin', { cookie: '', body: { repo: 'team/loop' } })).status, 401, 'nobody signed in, nothing saved');
});

test('the walkthrough is shown once to each person: it survives signing out and in again, and pinning', async () => {
  const shown = async (cookie) => (await send('/api/tour', { cookie })).json.shown;
  assert.deepEqual([await shown(bob), await shown(dave)], [false, false]);
  assert.equal((await send('/api/tour', { cookie: bob, body: {} })).json.shown, true);
  await send('/api/inbox/pin', { cookie: bob, body: { repo: 'team/loop' } });
  await send('/api/session/logout', { cookie: bob, body: {} });
  bob = (await signIn('bob')).session;
  assert.deepEqual([await shown(bob), await shown(dave), await shown(owner)], [true, false, false], 'only bob has seen it');
  assert.equal((await send('/api/tour', { cookie: '' })).status, 401);
});

test('a member who deletes their account leaves no inbox row behind', async () => {
  await send('/api/inbox/pin', { cookie: bob, body: { repo: 'team/loop' } });
  assert.deepEqual(keys('gh-board:inbox:'), ['gh-board:inbox:u:2']);
  assert.equal((await send('/api/account/delete', { cookie: bob, body: { confirm: 'bob' } })).status, 200);
  assert.deepEqual(keys('gh-board:inbox:'), []);
});

test('many dismissals at once: none is lost', async () => {
  bob = (await signIn('bob')).session; // he deleted his account above
  const ids = Array.from({ length: 30 }, (_, i) => `lint:team/loop:x${i}`);
  const r = await Promise.all(ids.map((id) => send('/api/inbox/dismiss', { cookie: bob, body: { id } })));
  assert.ok(r.every((x) => x.status === 200), r[0].text);
  const pins = await Promise.all(['acme/a1', 'acme/a2', 'acme/a3'].map((repo) => send('/api/inbox/pin', { cookie: bob, body: { repo, pinned: true } })));
  assert.ok(pins.every((x) => x.status === 200));
  const now = (await send('/api/inbox?only=1&repo=team/loop', { cookie: bob })).json.pins;
  for (const p of ['acme/a1', 'acme/a2', 'acme/a3']) assert.ok(now.includes(p), J(now));
});

test('a note and a pin still being written while the account is deleted leave nothing behind', async () => {
  db.slow(/^\W*H?SET\W+gh-board:(notes|inbox):/, 1500); // written only after the deletion is through
  const held = [send('/api/notes', { cookie: bob, body: { repo: 'team/loop', text: 'late note' } }), send('/api/inbox/pin', { cookie: bob, body: { repo: 'acme/late', pinned: true } })];
  await new Promise((r) => setTimeout(r, 100));
  const gone = await send('/api/account/delete', { cookie: bob, body: { confirm: 'bob' } });
  assert.equal(gone.status, 200, gone.text);
  const late = await Promise.all(held); db.slow(null);
  assert.ok(late.every((r) => r.status === 401), J(late.map((r) => r.status)));
  assert.deepEqual(keys().filter((k) => /^gh-board:(notes|inbox):u:2$/.test(k)), []);
});
