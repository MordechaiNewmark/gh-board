// The parts of client pages and the feedback button that are plain functions, and the whole of it on a board that
// keeps files (your own computer), with a clock the test moves: end dates, pages that go out of date, the hourly
// refresh, the limits and what is removed from what a visitor sends.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createShare, fileHashes, shareFiles, localSecret, handles, scrubAddress, scrubSecrets, browserName, cleanOrigin, cleanConf, excerpt, buildSnapshot, unreachable, LIMITS } from '../share.mjs';
import { memoryCounters } from '../limits.mjs';

const TOKEN = 'a'.repeat(43); const KEY = 'b'.repeat(22);

test('only whole, exact addresses are public, each with its one method', () => {
  const yes = [['GET', '/feedback.js'], ['GET', `/c/${TOKEN}`], ['POST', `/c/${TOKEN}/say`], ['POST', `/c/${TOKEN}/unlock`], ['GET', `/fb/${KEY}/start`], ['POST', `/fb/${KEY}`], ['OPTIONS', `/fb/${KEY}`]];
  for (const [m, p] of yes) assert.equal(handles(m, p), true, `${m} ${p}`);
  const no = [['POST', '/feedback.js'], ['HEAD', '/feedback.js'], ['GET', '/feedback.js/'], ['POST', `/c/${TOKEN}`], ['GET', `/c/${TOKEN}/say`], ['GET', `/c/${TOKEN}/`], ['GET', `/c/${TOKEN}a`], ['GET', `/c/${TOKEN.slice(1)}`],
    ['GET', `/c/${TOKEN}/api/repos`], ['GET', `/c/${'a'.repeat(42)}.`], ['GET', `/c/${TOKEN}\n`], ['GET', `/C/${TOKEN}`], ['GET', `/x/c/${TOKEN}`], ['GET', `/fb/${KEY}`], ['POST', `/fb/${KEY}/start`], ['POST', `/fb/${KEY}/`],
    ['GET', '/api/repos'], ['GET', '/'], ['GET', '/c'], ['GET', '/fb'], ['PUT', `/fb/${KEY}`], ['DELETE', `/c/${TOKEN}`], ['GET', `/c/${TOKEN}/unlock`], ['OPTIONS', `/c/${TOKEN}/say`]];
  for (const [m, p] of no) assert.equal(handles(m, p), false, `${m} ${JSON.stringify(p)}`);
});

test('an address is kept without its query, its fragment and anything that looks like a secret', () => {
  assert.equal(scrubAddress('https://app.example/orders/42?token=abc&x=1#top'), 'https://app.example/orders/42');
  assert.equal(scrubAddress('https://user:pw@app.example/a'), 'https://app.example/a', 'no name or password');
  assert.equal(scrubAddress('https://app.example/reset/8f14e45fceea167a5a36dedd4bea2543'), 'https://app.example/reset/[removed]');
  assert.equal(scrubAddress('https://app.example/invite/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcDEF123456'), 'https://app.example/invite/[removed]');
  assert.equal(scrubAddress('https://app.example/u/dana@example.com/edit'), 'https://app.example/u/[removed]/edit');
  assert.equal(scrubAddress('https://app.example/s/3f2b9c1e-7a4d-4c1b-9e2f-1a2b3c4d5e6f'), 'https://app.example/s/[removed]');
  assert.equal(scrubAddress('https://app.example/blog/how-to-build-a-great-product-page'), 'https://app.example/blog/how-to-build-a-great-product-page', 'ordinary words stay');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'not an address', '', null, 'data:text/html,x']) assert.equal(scrubAddress(bad), '');
  assert.ok(scrubAddress(`https://app.example/${'a/'.repeat(400)}`).length <= LIMITS.address);
});

test('what looks like a secret is taken out of a visitor\'s words', () => {
  const cases = {
    'my key is ghp_abcdefghijklmnopqrstuvwxyz0123456789': 'my key is [removed]',
    'sk-ant-api03-ABCDEFGHIJKLMNOP1234 fails': '[removed] fails',
    'password: hunter2, then crash': 'password: [removed], then crash',
    'Authorization: Bearer abc.def.ghijklmnop123': 'Authorization: [removed] [removed]',
    'see https://x.example/a/b?reset=123#x please': 'see https://x.example/a/b please',
    'AKIAIOSFODNN7EXAMPLE': '[removed]',
    'hash 5d41402abc4b2a76b9719d911017c592 shown': 'hash [removed] shown',
    'The export button does nothing.': 'The export button does nothing.',
  };
  for (const [given, kept] of Object.entries(cases)) assert.equal(scrubSecrets(given), kept);
});

test('the browser is kept as a name; a web origin is https, or this computer', () => {
  assert.equal(browserName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15'), 'Safari 17 on macOS');
  assert.equal(browserName('Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0'), 'Firefox 127 on Linux');
  assert.equal(browserName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0'), 'Edge 126 on Windows');
  assert.equal(browserName('curl/8.0 <script>'), 'Unknown browser');
  assert.equal(browserName(undefined), 'Unknown browser');
  assert.equal(cleanOrigin('MyApp.example'), 'https://myapp.example');
  assert.equal(cleanOrigin('https://myapp.example:8443/path?x=1'), 'https://myapp.example:8443');
  assert.equal(cleanOrigin('http://localhost:3000/'), 'http://localhost:3000');
  for (const bad of ['http://myapp.example', 'ftp://x.example', 'https://a:b@x.example', '', 'https://']) assert.throws(() => cleanOrigin(bad), /web address|https|name or password/);
});

test('what a person chose is cleaned; nothing chosen means nothing shown', () => {
  assert.throws(() => cleanConf({ title: '  ' }), /title/);
  assert.throws(() => cleanConf({ title: 'T', mode: 'labels', labels: [] }), /at least one label/);
  assert.throws(() => cleanConf({ title: 'T', mode: 'issues', issues: ['x', -1, 0] }), /at least one issue/);
  const c = cleanConf({ title: ' A\u0000 title\n here ', intro: 'one\r\ntwo', mode: 'issues', issues: [3, '4', 3, 1.5], labels: ['ignored'], showLabels: ['Bug', 'bug', ''], showText: 'yes', names: { 3: ' Plain  words ', x: 'no', 4: '' } });
  assert.deepEqual(c, { title: 'A title here', intro: 'one\ntwo', mode: 'issues', labels: [], issues: [3, 4], showLabels: ['Bug'], showText: false, names: { 3: 'Plain words' } });
  assert.equal(cleanConf({ title: 'T', labels: Array.from({ length: 30 }, (_, i) => `l${i}`) }).labels.length, LIMITS.labels);
});

test('an issue\'s own text, when asked for, comes without code, usernames and secrets', () => {
  const body = '## Context\nSee `src/secret.ts:12` and ask @alice-dev or @acme/team.\n```js\nconst key = "sk-live-1234567890abcdefgh";\n```\n<!-- hidden note -->\n> quoted\nDocs: [the spec](https://internal.example/spec?id=9)\nmail me@x.example';
  const t = excerpt(body);
  for (const gone of ['src/secret', 'alice', 'acme/team', 'sk-live', 'hidden note', 'internal.example', '```', '##']) assert.ok(!t.includes(gone), `${gone} in: ${t}`);
  assert.match(t, /Context\nSee and ask someone or someone\./);
  assert.match(t, /the spec/);
  assert.ok(excerpt('word '.repeat(500)).length <= LIMITS.body + 1);
  assert.equal(excerpt(null), '');
});

const issue = (number, title, labels = [], o = {}) => ({ number, title, state: o.closed ? 'closed' : 'open', labels: labels.map((name) => ({ name })), assignees: [{ login: 'alice' }], user: { login: 'bob' }, body: `Body of ${number} by @carol with \`code\``, updated_at: `2026-01-${String(10 + number).padStart(2, '0')}T00:00:00Z`, ...(o.pr && { pull_request: {} }) });
const WORLD = [issue(1, 'Sign-in page', ['client', 'status:In progress']), issue(2, 'Invoices', ['client', 'internal']), issue(3, 'Old thing', ['client'], { closed: true }), issue(4, 'Secret work', ['internal']), issue(5, 'A pull request', ['client'], { pr: true }), issue(6, 'Loop task', ['client', 'status:in-review']), issue(7, 'Todo one', ['client', 'status:Todo']), issue(8, 'Finished by column', ['client', 'status:Done'])];
const fakeGithub = (world = WORLD, log = []) => async (repo) => ({
  paged: async (path) => { log.push(path); if (!world) throw new Error(`GitHub 404 on GET ${path} (as @bob): Not Found`); return world; }, // like a careless server: everything, whatever label was asked
  gh: async (path) => { log.push(path); const n = Number(path.split('/').pop()); const i = (world || []).find((x) => x.number === n); if (!i) throw new Error(`GitHub 404 on GET ${path} (as @bob): Not Found`); return i; },
});
const COLUMNS = ['Backlog', 'Todo', 'In progress', 'Review', 'Done'];

test('a snapshot holds only chosen issues, in three plain groups, and none of their private parts', async () => {
  const conf = cleanConf({ title: 'T', mode: 'labels', labels: ['Client'] });
  const snap = await buildSnapshot(conf, 'a/b', await fakeGithub()('a/b'), { columns: COLUMNS, prefix: 'status:', keyOf: (n) => `k${n * 7}`, now: () => 1000 });
  assert.deepEqual(snap.items.map((i) => [i.n, i.group, i.text]), [[6, 'doing', 'Loop task'], [1, 'doing', 'Sign-in page'], [2, 'next', 'Invoices'], [7, 'next', 'Todo one'], [8, 'done', 'Finished by column'], [3, 'done', 'Old thing']]);
  assert.ok(!snap.items.some((i) => i.n === 4 || i.n === 5), 'an issue without the label, and a pull request, are left out even when GitHub sends them');
  assert.ok(snap.items.every((i) => i.body === '' && i.labels.length === 0));
  assert.doesNotMatch(JSON.stringify(snap), /alice|bob|carol|internal|status:|Body of/);
  const shown = await buildSnapshot(cleanConf({ title: 'T', mode: 'issues', issues: [2, 99], showLabels: ['client'], showText: true }), 'a/b', await fakeGithub()('a/b'), { columns: COLUMNS, keyOf: String });
  assert.deepEqual(shown.items, [{ k: '2', n: 2, group: 'next', text: 'Invoices', labels: ['client'], body: 'Body of 2 by someone with' }], 'a label and the text only when chosen; an issue that is gone is skipped');
  assert.equal(unreachable(new Error('GitHub 404 on GET /repos/a/b/issues (as @bob): Not Found')), true);
  assert.equal(unreachable(new Error('GitHub 403 on GET /x (as @bob): API rate limit exceeded')), false);
  assert.equal(unreachable(new Error('GitHub 502 on GET /x')), false);
  assert.equal(unreachable(new Error('Could not reach GitHub as @bob: timeout')), false);
});

/* ---- the whole of it with files and a clock ---- */
async function world({ limits, aliveOf = () => true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ghb-share-'));
  let t = Date.parse('2026-06-01T10:00:00Z');
  const clock = { now: () => t, add: (ms) => { t += ms; } };
  const share = createShare({ store: fileHashes(shareFiles((who) => (who === 'owner' ? dir : join(dir, '.users', who.slice(2))))), counters: memoryCounters(clock.now), secret: localSecret(dir), columns: COLUMNS, now: clock.now, limits, alive: async (who) => aliveOf(who), wait: async () => {} });
  let hostOk = true;
  const server = http.createServer((req, res) => share.handle(req, res, new URL(req.url, 'http://x'), { hostOk, address: req.headers['x-ip'] || '1.1.1.1' }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ask = (path, { form, body, headers = {}, ip } = {}) => new Promise((resolve, reject) => {
    const text = form ? new URLSearchParams(form).toString() : body;
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method: text !== undefined ? 'POST' : 'GET', headers: { ...(ip && { 'x-ip': ip }), ...headers } }, (res) => { let out = ''; res.on('data', (c) => (out += c)); res.on('end', () => { let json = null; try { json = JSON.parse(out); } catch { /* a page */ } resolve({ status: res.statusCode, headers: res.headers, text: out, json }); }); });
    req.on('error', reject); req.end(text);
  });
  const close = async () => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); };
  return { dir, clock, share, ask, close, host: (ok) => { hostOk = ok; } };
}
const CONF = { repo: 'a/b', title: 'Progress', mode: 'labels', labels: ['client'] };
const publish = async (w, who = 'owner', conf = CONF, github = fakeGithub()) => { const { page } = await w.share.preview(who, conf, github); const { path } = await w.share.publish(who, { id: page.id }); return { id: page.id, path }; };
const HOUR = 3600e3; const DAY = 24 * HOUR;

test('on a board that keeps files: each person\'s pages are in their own folder, the link nowhere, and removal deletes them', async () => {
  const w = await world();
  try {
    assert.deepEqual((await w.share.list('owner', '')).pages, [], 'a board that never used this has nothing, and makes no file');
    assert.deepEqual(readdirSync(w.dir).filter((f) => f.startsWith('.share') && f !== '.share-secret'), []);
    const mine = await publish(w, 'owner'); const theirs = await publish(w, 'u:7');
    assert.ok(existsSync(join(w.dir, '.share.json')) && existsSync(join(w.dir, '.users', '7', '.share.json')));
    for (const f of [join(w.dir, '.share.json'), join(w.dir, '.share-index.json'), join(w.dir, '.users', '7', '.share.json')]) assert.ok(!readFileSync(f, 'utf8').includes(theirs.path.slice(3)) && !readFileSync(f, 'utf8').includes(mine.path.slice(3)), 'only the hash of a link is kept');
    assert.equal((await w.ask(theirs.path)).status, 200);
    await assert.rejects(w.share.show('owner', theirs.id), /not one of yours/);
    await assert.rejects(w.share.show('u:8', mine.id), /not one of yours/);
    await assert.rejects(w.share.show('u:../x', mine.id), /Not a place/, 'a name that is no person\'s reaches no file');
    w.host(false);
    assert.equal((await w.ask(mine.path)).status, 403, 'asked at an address that is not this board\'s');
    w.host(true);
    await w.share.forget('u:7');
    assert.equal((await w.ask(theirs.path)).status, 404);
    assert.ok(!existsSync(join(w.dir, '.users', '7', '.share.json')));
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(w.dir, '.share-index.json'), 'utf8'))).length, 1);
    assert.equal((await w.ask(mine.path)).status, 200);
  } finally { await w.close(); }
});

test('a page ends on its end date, and stops by itself when it was not refreshed for a week', async () => {
  const w = await world();
  try {
    const { id, path } = await publish(w);
    await w.share.set('owner', { id, until: '2026-06-03' });
    w.clock.add(2 * DAY);
    assert.equal((await w.ask(path)).status, 200, 'through its last day');
    assert.match((await w.ask(path)).text, /Updated 2 days ago \(1 Jun 2026, 10:00 UTC\)/, 'it says how old the copy is');
    w.clock.add(DAY);
    assert.equal((await w.ask(path)).status, 404);
    assert.equal((await w.share.list('owner', 'a/b')).pages[0].ended, true);
    await w.share.set('owner', { id, until: '' });
    assert.equal((await w.ask(path)).status, 200);
    w.clock.add(4 * DAY + HOUR);
    const stale = await w.ask(path);
    assert.equal(stale.status, 404, 'seven days without a refresh');
    assert.doesNotMatch(stale.text, /Progress|Invoices/);
    assert.equal((await w.share.list('owner', 'a/b')).pages[0].stale, true);
    await w.share.refresh('owner', { id }, fakeGithub());
    assert.match((await w.ask(path)).text, /Updated just now/);
  } finally { await w.close(); }
});

test('pages are kept up to date only when their person asks, hourly at most, two at a time, and only those switched on', async () => {
  const w = await world();
  try {
    const log = []; const gh = fakeGithub(WORLD, log);
    const a = await publish(w); const b = await publish(w); const c = await publish(w); const off = await publish(w);
    await w.share.set('owner', { id: off.id, auto: false });
    log.length = 0;
    for (let i = 0; i < 50; i++) await w.ask(a.path, { ip: `9.9.9.${i}` });
    assert.equal(log.length, 0, 'a visitor never causes a read of GitHub');
    assert.deepEqual(await w.share.refreshDue('owner', gh), { refreshed: 0 }, 'not before an hour has passed');
    w.clock.add(HOUR + 1000);
    assert.deepEqual(await w.share.refreshDue('owner', gh), { refreshed: 2 });
    assert.deepEqual(await w.share.refreshDue('owner', gh), { refreshed: 1 }, 'the third on the next call; the one switched off never');
    assert.deepEqual(await w.share.refreshDue('owner', gh), { refreshed: 0 });
    assert.equal(log.length, 3);
    assert.deepEqual(await w.share.refreshDue('u:7', gh), { refreshed: 0 }, 'and only their own');
    // GitHub in trouble: the last copy stays, and it is not asked again at once.
    w.clock.add(HOUR + 1000);
    const down = async () => ({ paged: async () => { throw new Error('GitHub 502 on GET /x'); }, gh: async () => { throw new Error('GitHub 502'); } });
    assert.deepEqual(await w.share.refreshDue('owner', down), { refreshed: 2 });
    assert.equal((await w.ask(a.path)).status, 200);
    assert.match((await w.share.list('owner', '')).pages.find((p) => p.id === a.id).error, /still shows the last copy/);
    assert.equal((await w.share.refreshDue('owner', down)).refreshed, 1, 'only the one not yet tried');
    // The repository gone: the page stops, and its copy is deleted.
    await assert.rejects(w.share.refresh('owner', { id: b.id }, fakeGithub(null)), /was stopped/);
    assert.equal((await w.ask(b.path)).status, 404);
    assert.equal((await w.ask(c.path)).status, 200);
  } finally { await w.close(); }
});

test('visitors: stamps age, the inbox has a ceiling, and a day\'s public requests have one too', async () => {
  const w = await world({ limits: { inbox: 3, publicPerDay: 40 } });
  try {
    const { path } = await publish(w);
    const t = /name="t" value="([^"]+)"/.exec((await w.ask(path)).text)[1];
    const say = (text, ip, stamp = t) => w.ask(`${path}/say`, { form: { t: stamp, act: 'comment', text }, ip, headers: { 'sec-fetch-site': 'same-origin' } });
    assert.equal((await say('too early', '2.0.0.1')).status, 303);
    assert.equal((await w.share.inbox('owner', '')).items.length, 0, 'sent within two seconds of the page: not kept');
    w.clock.add(3000);
    for (let i = 0; i < 3; i++) assert.equal((await say(`comment ${i}`, `2.0.0.${i + 2}`)).status, 303);
    const full = await say('one more', '2.0.0.9');
    assert.equal(full.status, 429);
    assert.match(full.text, /inbox of this page is full/);
    assert.deepEqual((await w.share.inbox('owner', '')).total, 3);
    const first = (await w.share.inbox('owner', 'a/b')).items[0];
    await w.share.dismiss('owner', { id: first.id });
    assert.equal((await say('room again', '2.0.0.10')).status, 303);
    w.clock.add(13 * HOUR);
    assert.equal((await say('from a page left open overnight', '2.0.0.11')).status, 400);
    // The whole board answers a fixed number of public requests a day; past it, the store is not asked.
    let refused = 0;
    for (let i = 0; i < 60; i++) if ((await w.ask(path, { ip: `3.0.${i}.1` })).status === 429) refused += 1;
    assert.ok(refused >= 20, `${refused} refused`);
    w.clock.add(DAY);
    assert.equal((await w.ask(path, { ip: '3.1.0.1' })).status, 200, 'the next day it answers again');
  } finally { await w.close(); }
});

test('a passcode typed once lasts twelve hours in that browser, and a person who is gone takes their page with them', async () => {
  let gone = false;
  const w = await world({ aliveOf: (who) => !(gone && who === 'u:7') });
  try {
    const { id, path } = await publish(w, 'u:7');
    await w.share.set('u:7', { id, passcode: 'correct horse' });
    const t = /name="t" value="([^"]+)"/.exec((await w.ask(path)).text)[1];
    const ok = await w.ask(`${path}/unlock`, { form: { t, passcode: 'correct horse' } });
    const cookie = ok.headers['set-cookie'][0].split(';')[0];
    assert.doesNotMatch(ok.headers['set-cookie'][0], /Secure/, 'over plain http on this computer');
    assert.equal((await w.ask(path, { headers: { cookie } })).status, 200);
    w.clock.add(12 * HOUR + 1000);
    assert.equal((await w.ask(path, { headers: { cookie } })).status, 401);
    await w.share.set('u:7', { id, passcode: '' });
    assert.equal((await w.ask(path)).status, 200);
    gone = true;
    assert.equal((await w.ask(path)).status, 404);
    assert.ok(!existsSync(join(w.dir, '.users', '7', '.share.json')), 'found gone at a view: their entries were deleted then');
  } finally { await w.close(); }
});
