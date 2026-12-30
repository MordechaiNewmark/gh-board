// A member's request limit covers the inbox routes like every other route: over it, the answer is 429, nothing is read
// from GitHub and nothing is saved; the owner and the other member are not slowed by it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './open-harness.mjs';

const PER_MINUTE = 6;
const h = await boot({ GITHUB_SIGNUP: 'open', AI_GATEWAY_API_KEY: undefined, MEMBER_REQUESTS_PER_MINUTE: String(PER_MINUTE), GITHUB_SIGNINS_PER_ADDRESS: '100000' });
const { send, signIn, owner, mock, keys } = h;
test.after(() => h.close());

test('the inbox routes count against a member\'s requests a minute, and stop at the limit', async () => {
  const bob = (await signIn('bob')).session; const dave = (await signIn('dave')).session;
  const got = [];
  for (let i = 0; i < PER_MINUTE + 4; i++) got.push((await send('/api/inbox?repo=team/loop&fresh=1', { cookie: bob })).status);
  assert.ok(got.includes(200), `some were served: ${got}`);
  assert.equal(got.at(-1), 429, `the ones over the limit were refused: ${got}`);
  const calls = mock.log.length;
  assert.equal((await send('/api/inbox?repo=team/loop&fresh=1', { cookie: bob })).status, 429);
  assert.equal((await send('/api/inbox/pin', { cookie: bob, body: { repo: 'team/loop' } })).status, 429);
  assert.equal((await send('/api/inbox/dismiss', { cookie: bob, body: { id: 'setup:team/loop:abc' } })).status, 429);
  assert.equal(mock.log.length, calls, 'a refused request reads nothing from GitHub');
  assert.deepEqual(keys('gh-board:inbox:'), [], 'and saves nothing');
  assert.equal((await send('/api/inbox', { cookie: dave })).status, 200, 'another member is not affected');
  assert.equal((await send('/api/inbox?repo=team/loop', { cookie: owner })).status, 200, 'nor is the owner');
});
