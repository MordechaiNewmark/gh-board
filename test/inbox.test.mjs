// The inbox across repositories and its suggestions (loop/inbox.mjs, loop/suggest.mjs): the rules, the cap and the
// batches, and above all that nothing one person read or saved is ever handed to another.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suggest } from '../loop/suggest.mjs';
import { createInbox, cleanPrefs, pickRepos, pinRepo, dismiss, filePrefs, vaultPrefs, MAX_REPOS, MAX_PINS, BATCH } from '../loop/inbox.mjs';
import { createVault } from '../vault.mjs';
import { MEMBER_ROUTES } from '../users.mjs';

const card = (number, state, o = {}) => ({ number, title: `task ${number}`, open: state !== 'done', state, lint: { problems: [] }, claim: null, pr: null, ...o });
const snap = (o = {}) => ({ repo: 'acme/app', cards: [], epics: [], unqueued: [], inbox: [], ...o });
const gap = { lint: { problems: [{ level: 'error', code: 'criteria', message: 'No checklist' }] } };

test('suggestions: tasks that cannot start, ready tasks with nobody working, finished epics, a repository with no tasks', () => {
  const s = suggest(snap({
    cards: [card(1, 'ready', gap), card(2, 'blocked', gap), card(3, 'ready'), card(4, 'ready'), card(5, 'done'), card(6, 'ready', { lint: { problems: [{ level: 'warn' }] } })],
    epics: [{ number: 9, title: 'Epic: Export', open: true, total: 3, closed: 3 }, { number: 10, title: 'Epic: Half', open: true, total: 3, closed: 1 }, { number: 11, title: 'Epic: Closed', open: false, total: 2, closed: 2 }, { number: 12, title: 'Epic: Empty', open: true, total: 0, closed: 0 }],
  }), { canRun: true });
  assert.deepEqual(s.map((x) => [x.kind, x.issues, x.action]), [['not-ready', [1, 2], 'ask'], ['ready-no-run', [3, 4, 6], 'run'], ['epic-done', [9], 'issue']]);
  assert.match(s[2].title, /"Export" is done/);
  assert.deepEqual(suggest(snap({ unqueued: [{ number: 1 }] })).map((x) => [x.kind, x.action]), [['setup', 'setup']]);
  assert.deepEqual(suggest(snap()), [], 'an empty repository suggests nothing');
});

test('a run is offered only where one can be started, and not while an agent is working', () => {
  const ready = snap({ cards: [card(3, 'ready')] });
  assert.equal(suggest(ready, { canRun: false })[0].action, null);
  assert.doesNotMatch(suggest(ready, { canRun: false })[0].detail, /Start/);
  assert.equal(suggest(ready, { canRun: true })[0].action, 'run');
  const busy = snap({ cards: [card(3, 'ready'), card(4, 'claimed', { claim: { kind: 'agent', stale: false } })] });
  assert.deepEqual(suggest(busy, { canRun: true }), []);
  const quiet = snap({ cards: [card(3, 'ready'), card(4, 'claimed', { claim: { kind: 'agent', stale: true } })] });
  assert.equal(suggest(quiet, { canRun: true }).length, 1, 'a claim that went quiet does not count as working');
});

test('a suggestion keeps its id while the facts are the same, and gets a new one when they change', () => {
  const a = suggest(snap({ cards: [card(1, 'ready', gap)] }))[0].id;
  assert.equal(suggest(snap({ cards: [card(1, 'ready', gap)] }))[0].id, a);
  assert.notEqual(suggest(snap({ cards: [card(1, 'ready', gap), card(2, 'ready', gap)] }))[0].id, a);
  assert.notEqual(suggest(snap({ repo: 'acme/other', cards: [card(1, 'ready', gap)] }))[0].id, a, 'another repository is another suggestion');
  assert.doesNotThrow(() => dismiss(cleanPrefs({}), a));
});

test('what is stored is cleaned: only repository names and suggestion ids, capped', () => {
  const p = cleanPrefs({ pins: ['acme/app', 'ACME/App', '../etc', 'x', 7, 'a/b/c', 'ok/one'], dismissed: ['setup:acme/app:abc', '<script>', 'not an id', 'setup:acme/app:abc'] });
  assert.deepEqual(p, { pins: ['acme/app', 'ok/one'], dismissed: ['setup:acme/app:abc'] });
  assert.equal(cleanPrefs({ pins: Array.from({ length: 50 }, (_, i) => `o/r${i}`) }).pins.length, MAX_PINS);
  assert.throws(() => pinRepo(cleanPrefs({}), 'nope', true), /owner\/name/);
  assert.throws(() => dismiss(cleanPrefs({}), 'x'.repeat(400)), /not a suggestion/);
  let full = cleanPrefs({ pins: Array.from({ length: MAX_PINS }, (_, i) => `o/r${i}`) });
  assert.throws(() => pinRepo(full, 'o/more', true), /Unpin one/);
  assert.equal(pinRepo(full, 'O/R3', false).pins.length, MAX_PINS - 1, 'unpinning ignores case');
});

test('the repositories gathered: pinned, the one on screen, then recent ones; never more than the cap', () => {
  assert.deepEqual(pickRepos({ pins: ['p/one'], current: 'c/now', recent: ['r/a', 'P/One', '', undefined, 'bad name', 'r/b'] }), ['p/one', 'c/now', 'r/a', 'r/b']);
  assert.equal(pickRepos({ recent: Array.from({ length: 40 }, (_, i) => `o/r${i}`) }).length, MAX_REPOS);
});

test('repositories are read a few at a time, a failure stays with its own repository, and the rest still answer', async () => {
  let live = 0; let most = 0; const asked = [];
  const snapshot = async (repo) => {
    asked.push(repo); live += 1; most = Math.max(most, live);
    await new Promise((r) => setTimeout(r, 5)); live -= 1;
    if (repo === 'o/r2') throw new Error('GitHub 404 on GET /repos/o/r2/issues (as @bob): {"message":"Not Found"}');
    return snap({ repo, inbox: [{ id: `merge-1-2`, kind: 'merge', rank: 1, issue: 1, pr: 2, title: `in ${repo}`, at: '2026-01-01T00:00:00Z', detail: '' }] });
  };
  const out = await createInbox().gather('bob', Array.from({ length: 14 }, (_, i) => `o/r${i}`), { snapshot });
  assert.equal(asked.length, MAX_REPOS, 'never more than the cap, whatever is asked for');
  assert.ok(most <= BATCH, `at most ${BATCH} at a time, saw ${most}`);
  assert.equal(out.items.length, MAX_REPOS - 1);
  assert.ok(out.items.every((i) => i.title === `in ${i.repo}`), 'each row carries its repository');
  const bad = out.repos.find((r) => r.repo === 'o/r2');
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'GitHub could not find it, or this account cannot see it.');
  assert.doesNotMatch(JSON.stringify(out), /@bob|Not Found|\/repos\//, 'the raw GitHub text stays out of the list');
});

test('what was read for one person is never answered to another, and is asked again after a minute', async () => {
  let t = 1_000_000; const calls = [];
  const inbox = createInbox({ now: () => t });
  const reader = (who, secret) => async (repo) => { calls.push(who); return snap({ repo, inbox: [{ id: 'merge-1-2', kind: 'merge', rank: 1, issue: 1, pr: 2, title: secret, at: '', detail: '' }] }); };
  const a1 = await inbox.gather('2', ['team/loop'], { snapshot: reader('bob', 'BOB-ONLY') });
  const d1 = await inbox.gather('4', ['team/loop'], { snapshot: async () => { calls.push('dave'); throw new Error('GitHub 404'); } });
  assert.equal(a1.items[0].title, 'BOB-ONLY');
  assert.deepEqual(d1.items, [], 'dave asked for the same repository and got nothing of bob\'s');
  assert.deepEqual(calls, ['bob', 'dave']);
  await inbox.gather('2', ['TEAM/Loop'], { snapshot: reader('bob', 'BOB-ONLY') });
  assert.deepEqual(calls, ['bob', 'dave'], 'within the minute bob is answered from his own copy');
  t += 10_001;
  await inbox.gather('2', ['team/loop'], { snapshot: reader('bob', 'BOB-ONLY'), fresh: true });
  assert.equal(calls.length, 3, 'fresh asks again');
  t += 61_000;
  await inbox.gather('2', ['team/loop'], { snapshot: reader('bob', 'BOB-ONLY') });
  assert.equal(calls.length, 4, 'and so does a minute later');
  inbox.forget('2');
  await inbox.gather('2', ['team/loop'], { snapshot: reader('bob', 'BOB-ONLY') });
  assert.equal(calls.length, 5, 'forgotten: nothing of theirs is kept');
});

test('dismissed suggestions are left out for the person who dismissed them, and pins are marked', async () => {
  const snapshot = async (repo) => snap({ repo, cards: [card(1, 'ready', gap)] });
  const inbox = createInbox();
  const first = await inbox.gather('2', ['a/b'], { snapshot });
  const prefs = pinRepo(dismiss(cleanPrefs({}), first.suggestions[0].id), 'a/b', true);
  assert.deepEqual((await inbox.gather('2', ['a/b'], { snapshot, prefs })).suggestions, []);
  assert.equal((await inbox.gather('2', ['a/b'], { snapshot, prefs })).repos[0].pinned, true);
  assert.equal((await inbox.gather('2', ['a/b'], { snapshot })).suggestions.length, 1, 'without their choices it is still there');
});

test('saved on your own computer: one file per folder, read back cleaned', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ghb-inbox-'));
  try {
    const a = filePrefs(join(dir, 'a', '.inbox.json')); const b = filePrefs(join(dir, 'b', '.inbox.json'));
    assert.deepEqual(await a.get(), { pins: [], dismissed: [] });
    await a.put(pinRepo(await a.get(), 'acme/app', true));
    assert.deepEqual((await a.get()).pins, ['acme/app']);
    assert.deepEqual((await b.get()).pins, [], 'another folder is another person');
    await a.clear();
    assert.deepEqual((await a.get()).pins, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('saved on the hosted board: sealed, and bound to the person it was saved for', async () => {
  const rows = new Map();
  const vault = createVault('k'.repeat(32), {});
  Object.assign(vault, { configured: true, needDb: () => {}, command: async ([op, key, value]) => (op === 'GET' ? rows.get(key) ?? null : op === 'SET' ? (rows.set(key, value), 'OK') : rows.delete(key)) });
  await vaultPrefs(vault, 2).put(pinRepo(cleanPrefs({}), 'bob/tool', true));
  assert.deepEqual([...rows.keys()], ['gh-board:inbox:u:2']);
  assert.doesNotMatch(rows.get('gh-board:inbox:u:2'), /bob|tool/, 'only ciphertext is stored');
  assert.deepEqual((await vaultPrefs(vault, 2).get()).pins, ['bob/tool']);
  rows.set('gh-board:inbox:u:4', rows.get('gh-board:inbox:u:2')); rows.set('gh-board:inbox:owner', rows.get('gh-board:inbox:u:2'));
  assert.deepEqual((await vaultPrefs(vault, 4).get()).pins, [], 'a row copied to another person opens as nothing');
  assert.deepEqual((await vaultPrefs(vault, null).get()).pins, [], 'nor does it open as the owner\'s');
  await vaultPrefs(vault, 2).clear();
  assert.ok(!rows.has('gh-board:inbox:u:2'));
});

test('members may call the three inbox routes, on purpose', () => {
  for (const r of ['GET /api/inbox', 'POST /api/inbox/pin', 'POST /api/inbox/dismiss']) assert.ok(MEMBER_ROUTES.has(r), r);
});

test('a fresh answer is read once for many who ask at once, and not again within ten seconds, unless something changed', async () => {
  let at = 1_000_000; let reads = 0; let open; const gate = new Promise((r) => { open = r; });
  const inbox = createInbox({ now: () => at });
  const snapshot = async () => { reads += 1; await gate; return { inbox: [], cards: [], epics: [], unqueued: [], columns: [], counts: {} }; };
  const ask = (who = 'u') => inbox.gather(who, ['acme/app'], { snapshot, fresh: true });
  const many = Array.from({ length: 20 }, () => ask()); open(); await Promise.all(many);
  assert.equal(reads, 1, 'twenty at once share one read');
  await ask(); assert.equal(reads, 1, 'again at once: the answer just read');
  await ask('other'); assert.equal(reads, 2, 'another person never gets it');
  inbox.forget('u', 'acme/app'); await ask(); assert.equal(reads, 3, 'after a change it is read again');
  at += 10_001; await ask(); assert.equal(reads, 4, 'and after ten seconds');
});

test('a read still under way when its person is let go of is not kept', async () => {
  let open; const gate = new Promise((r) => { open = r; }); let reads = 0;
  const inbox = createInbox();
  const snapshot = async () => { reads += 1; await gate; return { inbox: [], cards: [], epics: [], unqueued: [], columns: [], counts: {} }; };
  const p = inbox.gather('u', ['acme/app'], { snapshot }); inbox.forget('u'); open(); await p;
  await inbox.gather('u', ['acme/app'], { snapshot }); assert.equal(reads, 2);
});
