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
import { createHash, randomBytes } from 'node:crypto';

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
  assert.equal(scrubAddress('https://app.example/reset/8f14e45fceea167a5a36dedd4bea2543'), 'https://app.example/reset/-removed-');
  assert.equal(scrubAddress('https://app.example/invite/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcDEF123456'), 'https://app.example/invite/-removed-');
  assert.equal(scrubAddress('https://app.example/u/dana@example.com/edit'), 'https://app.example/u/-removed-/edit');
  assert.equal(scrubAddress('https://app.example/s/3f2b9c1e-7a4d-4c1b-9e2f-1a2b3c4d5e6f'), 'https://app.example/s/-removed-');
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
  // Every question to the store and every count is counted here, with the names of the counts.
  let calls = 0; const counted = [];
  const tally = (o, note) => Object.fromEntries(Object.entries(o).map(([k, f]) => [k, (...a) => { calls += 1; note?.(a); return f(...a); }]));
  const share = createShare({ store: tally(fileHashes(shareFiles((who) => (who === 'owner' ? dir : join(dir, '.users', who.slice(2)))))), counters: tally(memoryCounters(clock.now), (a) => counted.push(String(a[0]))), secret: localSecret(dir), columns: COLUMNS, now: clock.now, limits, alive: async (who) => aliveOf(who), wait: async () => {} });
  let hostOk = true;
  const server = http.createServer((req, res) => share.handle(req, res, new URL(req.url, 'http://x'), { hostOk, address: req.headers['x-ip'] || '1.1.1.1' }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ask = (path, { form, body, headers = {}, ip } = {}) => new Promise((resolve, reject) => {
    const text = form ? new URLSearchParams(form).toString() : body;
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method: text !== undefined ? 'POST' : 'GET', headers: { ...(ip && { 'x-ip': ip }), ...headers } }, (res) => { let out = ''; res.on('data', (c) => (out += c)); res.on('end', () => { let json = null; try { json = JSON.parse(out); } catch { /* a page */ } resolve({ status: res.statusCode, headers: res.headers, text: out, json }); }); });
    req.on('error', reject); req.end(text);
  });
  const close = async () => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); };
  return { dir, clock, share, ask, close, host: (ok) => { hostOk = ok; }, calls: () => calls, counted, port: () => server.address().port };
}
const CONF = { repo: 'a/b', title: 'Progress', mode: 'labels', labels: ['client'] };
const publish = async (w, who = 'owner', conf = CONF, github = fakeGithub()) => { const { page } = await w.share.preview(who, conf, github); const { path } = await w.share.publish(who, { id: page.id }); return { id: page.id, path }; };
const HOUR = 3600e3; const DAY = 24 * HOUR;
const SITE = 'https://myapp.example';
const button = async (w, who = 'owner') => (await w.share.saveProject(who, { repo: 'a/b', name: 'My app', origins: [SITE] })).project;
/** A report as the widget sends it: a stamp first, a few seconds, then the words. */
const report = async (w, f, text, { ip = '5.0.0.1', origin = SITE, extra = {} } = {}) => {
  const s = await w.ask(`/fb/${f.key}/start`, { ip, headers: { origin } });
  w.clock.add(3000);
  return w.ask(`/fb/${f.key}`, { ip, headers: { origin, 'content-type': 'text/plain' }, body: JSON.stringify({ t: s.json.t, text, ...extra }) });
};
/** A request whose body is announced but arrives as `send` decides: answers with the status, or 'no answer' after `ms`. */
const trickle = (w, path, { headers = {}, send = () => {}, ms = 1500 } = {}) => new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port: w.port(), path, method: 'POST', headers });
  const timer = setTimeout(() => { req.destroy(); resolve('no answer'); }, ms);
  req.on('response', (res) => { clearTimeout(timer); res.resume(); resolve(res.statusCode); req.destroy(); });
  req.on('error', () => {});
  req.flushHeaders(); send(req);
});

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

test('visitors: stamps age, the inbox has a ceiling, and a day\'s requests for one link have one too', async () => {
  const w = await world({ limits: { inbox: 3, viewsPerPageDay: 40 } });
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
    assert.match(full.text, /as many comments waiting as it can hold/);
    assert.deepEqual((await w.share.inbox('owner', '')).total, 3);
    const first = (await w.share.inbox('owner', 'a/b')).items[0];
    await w.share.dismiss('owner', { id: first.id });
    assert.equal((await say('room again', '2.0.0.10')).status, 303);
    w.clock.add(13 * HOUR);
    assert.equal((await say('from a page left open overnight', '2.0.0.11')).status, 400);
    // One link is answered a fixed number of times a day; past it, the store is not asked.
    let refused = 0;
    for (let i = 0; i < 60; i++) if ((await w.ask(path, { ip: `3.0.${i}.1` })).status === 429) refused += 1;
    assert.ok(refused >= 20, `${refused} refused`);
    w.clock.add(DAY);
    assert.equal((await w.ask(path, { ip: '3.1.0.1' })).status, 200, 'the next day it answers again');
  } finally { await w.close(); }
});

test('a passcode typed once lasts seven days in that browser, and a person who is gone takes their page with them', async () => {
  let gone = false;
  const w = await world({ aliveOf: (who) => !(gone && who === 'u:7'), limits: { triesPerPageDay: 12, viewsPerPageDay: 30 } });
  try {
    const { id, path } = await publish(w, 'u:7');
    await w.share.set('u:7', { id, passcode: 'correct horse' });
    const t = /name="t" value="([^"]+)"/.exec((await w.ask(path)).text)[1];
    const ok = await w.ask(`${path}/unlock`, { form: { t, passcode: 'correct horse' } });
    const cookie = ok.headers['set-cookie'][0].split(';')[0];
    // A day's guesses at one page have an end, wherever they come from. They do not use up the views of whoever is in.
    for (let i = 0; i < 40; i++) await w.ask(`${path}/unlock`, { form: { t, passcode: `guess ${i}` }, ip: `4.4.${i}.1` });
    assert.equal((await w.ask(`${path}/unlock`, { form: { t, passcode: 'correct horse' }, ip: '4.5.0.1' })).status, 429, 'nobody new gets in for the rest of the day');
    assert.equal((await w.ask(path, { headers: { cookie } })).status, 200, 'who is in stays in');
    w.clock.add(DAY);
    assert.equal((await w.ask(`${path}/unlock`, { form: { t: /name="t" value="([^"]+)"/.exec((await w.ask(path)).text)[1], passcode: 'correct horse' }, ip: '4.5.0.1' })).status, 303, 'the next day they do');
    assert.doesNotMatch(ok.headers['set-cookie'][0], /Secure/, 'over plain http on this computer');
    assert.equal((await w.ask(path, { headers: { cookie } })).status, 200);
    w.clock.add(5 * DAY);
    assert.equal((await w.ask(path, { headers: { cookie } })).status, 200, 'who got in stays in');
    await w.share.refresh('u:7', { id }, fakeGithub());
    w.clock.add(DAY + 1000);
    assert.equal((await w.ask(path, { headers: { cookie } })).status, 401);
    await w.share.set('u:7', { id, passcode: '' });
    assert.equal((await w.ask(path)).status, 200);
    gone = true;
    assert.equal((await w.ask(path)).status, 404);
    assert.ok(!existsSync(join(w.dir, '.users', '7', '.share.json')), 'found gone at a view: their entries were deleted then');
  } finally { await w.close(); }
});

/* ------------------------------ after the review ------------------------------ */

test('a made-up link or key is turned away without asking the store; a flood of one link closes that link and no other', async () => {
  const w = await world({ limits: { viewsPerPageDay: 10, postsPerKeyDay: 10 } });
  try {
    const a = await publish(w, 'owner'); const b = await publish(w, 'u:7'); const f = await button(w, 'u:7'); const g = await button(w, 'u:8');
    const before = w.calls();
    for (let i = 0; i < 300; i++) assert.equal((await w.ask(`/c/${randomBytes(32).toString('base64url')}`, { ip: `7.${i % 250}.0.1` })).status, 404);
    for (let i = 0; i < 60; i++) assert.equal((await w.ask(`/fb/${randomBytes(16).toString('base64url')}`, { ip: `7.${i}.1.1`, headers: { origin: SITE, 'content-type': 'text/plain' }, body: '{"t":"x","text":"x"}' })).status, 403);
    // A real link with its last character changed, and the same link written in another way that decodes to the same bytes.
    const last = a.path.at(-1); const near = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    assert.equal((await w.ask(a.path.slice(0, -1) + (last === 'A' ? 'B' : 'A'), { ip: '7.0.2.1' })).status, 404);
    assert.equal((await w.ask(a.path.slice(0, -1) + near[near.indexOf(last) ^ 1], { ip: '7.0.2.2' })).status, 404);
    assert.equal(w.calls(), before, 'none of them asked the store or was counted');
    assert.equal((await w.ask(a.path)).status, 200, 'the real page is as it was');
    // A flood of the one real link.
    let refused = 0;
    for (let i = 0; i < 40; i++) if ((await w.ask(a.path, { ip: `8.${i}.0.1` })).status === 429) refused += 1;
    assert.ok(refused >= 29, `${refused} refused`);
    const mid = w.calls();
    for (let i = 0; i < 100; i++) assert.equal((await w.ask(a.path, { ip: `8.${i}.1.1` })).status, 429);
    assert.equal(w.calls(), mid, 'past its limit the link costs nothing more');
    assert.equal((await w.ask(b.path)).status, 200, 'another person\'s page is untouched');
    assert.equal((await report(w, f, 'The first report')).status, 200, 'and so is their button');
    // The same for a key: sent to with an origin that is not listed, it closes for the day, alone.
    for (let i = 0; i < 20; i++) await w.ask(`/fb/${f.key}`, { ip: `9.${i}.0.1`, headers: { origin: 'https://evil.example', 'content-type': 'text/plain' }, body: '{}' });
    assert.equal((await report(w, f, 'After the flood', { ip: '9.0.9.1' })).status, 429);
    assert.equal((await report(w, g, 'Another person\'s button', { ip: '9.0.9.2' })).status, 200);
    assert.equal((await w.ask(b.path)).status, 200);
  } finally { await w.close(); }
});

test('all the links of one person together have a day\'s limit of their own; nobody else pays for it', async () => {
  const w = await world({ limits: { publicPerPersonDay: 20 } });
  try {
    const a1 = await publish(w, 'u:7'); const a2 = await publish(w, 'u:7', { ...CONF, title: 'Second' }); const b = await publish(w, 'owner');
    for (let i = 0; i < 15; i++) { await w.ask(a1.path, { ip: `6.${i}.0.1` }); await w.ask(a2.path, { ip: `6.${i}.0.2` }); }
    assert.equal((await w.ask(a1.path)).status, 429);
    assert.equal((await w.ask(b.path)).status, 200);
  } finally { await w.close(); }
});

test('the worst text for every pattern that reads outside text is answered at once', () => {
  const N = 65536; const fill = (unit) => unit.repeat(Math.ceil(N / unit.length));
  const worst = ['[', '![', '[a](', '[a](b', '<!--', '```a', '~~~\n', '`', '@a-', '@a/', 'http://a', 'https://a?', 'aA1-', 'aA1', 'pass=', 'pass ', 'password is ', 'password\n', 'eyJ-', 'eyJa.', 'bearer ', 'a:b@', 'x://a:', 'login a/', 'login a / ', '1 ', '1-', '4111 ', 'sk_live_', '-----BEGIN PRIVATE KEY-----', ' ', '\n', '#>', 'passphrase:', 'ab12', '%41', ';', '/a1b2'];
  for (const unit of worst) {
    const text = fill(unit);
    for (const [name, fn] of [['excerpt', () => excerpt(text)], ['scrubSecrets', () => scrubSecrets(text)], ['scrubAddress', () => scrubAddress(`https://a.example/${text}`)], ['cleanOrigin', () => { try { cleanOrigin(text); } catch { /* refused */ } }], ['browserName', () => browserName(text)]]) {
      const t = performance.now(); fn(); const ms = performance.now() - t;
      assert.ok(ms < 250, `${name} of ${JSON.stringify(unit)} x ${text.length}: ${Math.round(ms)} ms`);
    }
  }
  assert.equal(excerpt(`${'x'.repeat(7000)} never read`).includes('never'), false, 'only the start of an issue is looked at');
  assert.equal(excerpt('See [the plan](https://x.example/p) and ![shot](a.png) by @alice'), 'See the plan and shot by someone', 'links, pictures and names as before');
});

test('more of what looks like a secret is taken out, and ordinary talk about passwords stays', () => {
  const gone = {
    'my password is hunter2': 'hunter2', 'pwd: hunter2': 'hunter2', 'pw=hunter2': 'hunter2', 'passphrase: correct horse battery': 'correct', 'login bob / hunter2': 'hunter2', 'PASSWORD\nhunter2': 'hunter2',
    'see https://bob:hunter2@myapp.example/x': 'hunter2', 'ftp bob:hunter2@files.example.com': 'hunter2', 'card 4111 1111 1111 1111 declined': '4111', 'card 4111-1111-1111-1111': '1111',
    'key AIzaSyA1234567890abcdefghijklmnopqrstu': 'AIza', 'sk_live_51Habcdefghijklmnop': '51H', 'glpat-abcdefghij1234567890': 'abcdefghij', 'ssn 123-45-6789': '6789', 'session=abc123': 'abc123',
    'cookie: sid=s%3Aabcdef': 'abcdef', 'token is ghp_short123': 'short123', 'otp 493021': '493021', 'my pin is 4821': '4821', 'reset code abc123def456ghi789jkl0 failed': 'abc123', 'api key = "two words"': 'two',
    '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n-----END PRIVATE KEY-----': 'MIIE',
  };
  for (const [given, secret] of Object.entries(gone)) { const kept = scrubSecrets(given); assert.ok(!kept.includes(secret) && kept.includes('[removed]') || !kept.includes(secret) && /^see https:\/\/myapp/.test(kept), `${JSON.stringify(given)} => ${JSON.stringify(kept)}`); }
  for (const plain of ['my password is not accepted', 'the token is missing from the page', 'The login page is slow', 'order 1234 5678 is late', 'Call me on 0123 456 7890 12', 'version 2024-10-12 broke the session page', 'pin the header please']) assert.equal(scrubSecrets(plain), plain);
  const addresses = {
    'https://myapp.example/reset/abc123def456/confirm': 'https://myapp.example/reset/-removed-/confirm', 'https://myapp.example/u/bob.smith/orders/991': 'https://myapp.example/u/-removed-/orders/991',
    'https://myapp.example/invite/Xk9a2': 'https://myapp.example/invite/-removed-', 'https://myapp.example/a;jsessionid=ABCDEF0123456789ABCD': 'https://myapp.example/a',
    'https://myapp.example/x)[click](https://evil.example': 'https://myapp.example/x%29%5Bclick%5D%28https%3A//evil.example', 'https://myapp.example/@octocat/![x](y)': 'https://myapp.example/-removed-/%21%5Bx%5D%28y%29',
    'https://myapp.example/login/reset': 'https://myapp.example/login/reset', 'https://myapp.example/orders/42': 'https://myapp.example/orders/42',
  };
  for (const [given, kept] of Object.entries(addresses)) assert.equal(scrubAddress(given), kept);
  for (const a of Object.keys(addresses)) assert.doesNotMatch(scrubAddress(a), /[()[\]!@<>"'`*]/, 'nothing GitHub would draw or act on');
});

test('reports merge only when they are alike both ways, and what the merged ones said is kept under the group', async () => {
  const w = await world();
  try {
    const f = await button(w);
    const bag = 'login page broken error button click work crash slow payment checkout password email upload save loading blank missing wrong cannot does not when after';
    assert.equal((await report(w, f, bag, { ip: '4.0.0.1' })).status, 200);
    const real = ['Login button does not work\nI press Sign in on the checkout page and nothing happens, order 5512', 'Payment page crash after checkout', 'the save button is missing', 'page blank when loading'];
    for (const [i, text] of real.entries()) assert.equal((await report(w, f, text, { ip: `4.0.1.${i + 1}` })).status, 200);
    let items = (await w.share.inbox('owner', '')).items;
    assert.equal(items.length, 5, 'a list of likely words swallowed none of them');
    assert.equal(items.find((i) => i.text === bag).count, 1);
    assert.ok(items.some((i) => i.text.includes('order 5512')));
    // Alike both ways: one row, a count, and what each of them said.
    assert.equal((await report(w, f, 'Login button does not work!\nSame for me on Firefox, account dana', { ip: '4.0.2.1' })).status, 200);
    assert.equal((await report(w, f, 'login button does not work', { ip: '4.0.2.2' })).status, 200);
    items = (await w.share.inbox('owner', '')).items;
    const row = items.find((i) => i.text.includes('order 5512'));
    assert.deepEqual([items.length, row.count], [5, 3]);
    assert.deepEqual(row.others.map((o) => o.text), ['login button does not work', 'Login button does not work!\nSame for me on Firefox, account dana'], 'newest first, with all they wrote');
    for (let i = 0; i < 8; i++) assert.equal((await report(w, f, `Login button does not work\n${i} ${'detail '.repeat(100)}`, { ip: `4.0.3.${i + 1}` })).status, 200);
    const more = (await w.share.inbox('owner', '')).items.find((i) => i.text.includes('order 5512'));
    assert.equal(more.count, 11);
    assert.equal(more.others.length, LIMITS.merged, 'a fixed number is kept');
    assert.ok(more.others.every((o) => o.text.length <= LIMITS.mergedText), 'and a fixed length of each');
  } finally { await w.close(); }
});

test('whatever a person\'s request wrote while they were being removed is deleted, also when it failed after saving', async () => {
  let here = true;
  const w = await world({ aliveOf: (who) => here || who !== 'u:7' });
  const file = join(w.dir, '.users', '7', '.share.json');
  const refused = async () => { throw new Error('GitHub 401: Bad credentials'); }; const down = async () => { throw new Error('GitHub 502: Bad gateway'); };
  try {
    // The removal's own deletion has run already; the request that was under way writes after it.
    const late = [
      ['a refresh GitHub refused', (id) => w.share.refresh('u:7', { id }, refused), /page was stopped/],
      ['a refresh that could not reach GitHub', (id) => w.share.refresh('u:7', { id }, down), /could not be read just now/],
      ['a refresh that worked', (id) => w.share.refresh('u:7', { id }, fakeGithub())], ['a setting', (id) => w.share.set('u:7', { id, enabled: false })],
      ['a new link', (id) => w.share.replace('u:7', { id })], ['a new draft', (id) => w.share.preview('u:7', { ...CONF, id }, fakeGithub())], ['the hourly refresh', () => w.share.refreshDue('u:7', fakeGithub())],
      ['a new page', () => w.share.preview('u:7', { ...CONF, title: 'Another' }, fakeGithub())], ['a new button', () => w.share.saveProject('u:7', { repo: 'a/b', name: 'x', origins: [SITE] })],
    ];
    for (const [name, write, error] of late) {
      here = true;
      const { id, path } = await publish(w, 'u:7');
      assert.equal((await w.ask(path)).status, 200);
      here = false;
      if (error) await assert.rejects(write(id), error, name); else await write(id);
      assert.ok(!existsSync(file), `${name}: nothing of theirs is left`);
      assert.equal(readFileSync(join(w.dir, '.share-index.json'), 'utf8'), '{}', `${name}: and no link`);
    }
  } finally { await w.close(); }
});

test('a visitor\'s words written while their person is removed go with the rest', async () => {
  // On the board when the link is looked up; gone by the time the words are in the store.
  let left = Infinity;
  const w = await world({ aliveOf: (who) => who !== 'u:7' || left-- > 0 });
  try {
    const { path } = await publish(w, 'u:7'); const f = await button(w, 'u:7');
    const t = /name="t" value="([^"]+)"/.exec((await w.ask(path)).text)[1]; const s = await w.ask(`/fb/${f.key}/start`, { ip: '5.5.5.5', headers: { origin: SITE } });
    w.clock.add(3000);
    left = 1;
    assert.equal((await w.ask(`${path}/say`, { form: { t, act: 'comment', text: 'late words' }, headers: { 'sec-fetch-site': 'same-origin' } })).status, 303);
    assert.ok(!existsSync(join(w.dir, '.users', '7', '.share-inbox.json')) && !existsSync(join(w.dir, '.users', '7', '.share.json')), 'a comment');
    left = Infinity;
    const again = await button(w, 'u:7'); const s2 = await w.ask(`/fb/${again.key}/start`, { ip: '5.5.5.5', headers: { origin: SITE } });
    w.clock.add(3000);
    left = 1;
    assert.equal((await w.ask(`/fb/${again.key}`, { ip: '5.5.5.5', headers: { origin: SITE, 'content-type': 'text/plain' }, body: JSON.stringify({ t: s2.json.t, text: 'late report' }) })).status, 200);
    assert.ok(!existsSync(join(w.dir, '.users', '7', '.share-inbox.json')) && !existsSync(join(w.dir, '.users', '7', '.share.json')), 'a report');
    void s; void f;
  } finally { await w.close(); }
});

test('a visitor\'s request: wrong kinds of values are refused, too much or too slow is not waited for, and one link cannot fill the inbox', async () => {
  const w = await world({ limits: { inboxPerSource: 2, readMs: 300 } });
  try {
    const a = await publish(w); const b = await publish(w, 'owner', { ...CONF, title: 'Second' }); const f = await button(w);
    const s = await w.ask(`/fb/${f.key}/start`, { ip: '5.0.0.9', headers: { origin: SITE } });
    w.clock.add(3000);
    const post = (body, ip = '5.0.0.9') => w.ask(`/fb/${f.key}`, { ip, headers: { origin: SITE, 'content-type': 'text/plain' }, body });
    for (const body of ['{"t":{"toString":1},"text":{"toString":1}}', JSON.stringify({ t: s.json.t, text: ['a'] }), JSON.stringify({ t: s.json.t, text: 'x', page: { href: 'x' } }), JSON.stringify({ t: s.json.t, text: 'x', hp: 1 }), '[]', 'null', '"text"', '{']) assert.equal((await post(body)).status, 400, body);
    assert.equal((await w.share.inbox('owner', '')).items.length, 0);
    // Announced as too large: answered before any of it is read. Announced small and never finished: not waited for.
    const head = { origin: SITE, 'content-type': 'text/plain', 'x-ip': '5.0.0.8' };
    assert.equal(await trickle(w, `/fb/${f.key}`, { headers: { ...head, 'content-length': 3_000_000 } }), 413);
    assert.equal(await trickle(w, `${a.path}/say`, { headers: { 'sec-fetch-site': 'same-origin', 'content-length': 3_000_000 } }), 413);
    assert.equal(await trickle(w, `/fb/${f.key}`, { headers: { ...head, 'content-length': 100 }, send: (req) => req.write('{"t":') }), 408);
    assert.equal(await trickle(w, `${a.path}/say`, { headers: { 'sec-fetch-site': 'same-origin', 'content-length': 100 }, send: (req) => req.write('t=') }), 408);
    // A key or an origin that is not right is answered without waiting for the body at all.
    assert.equal(await trickle(w, `/fb/${randomBytes(16).toString('base64url')}`, { headers: { ...head, 'content-length': 100 } }), 403);
    assert.equal(await trickle(w, `/fb/${f.key}`, { headers: { ...head, origin: 'https://evil.example', 'content-length': 100 } }), 403);
    // Each page and button has its share of the inbox.
    const t = /name="t" value="([^"]+)"/.exec((await w.ask(a.path)).text)[1]; const tb = /name="t" value="([^"]+)"/.exec((await w.ask(b.path)).text)[1];
    w.clock.add(3000);
    const say = (path, stamp, text, ip) => w.ask(`${path}/say`, { form: { t: stamp, act: 'comment', text }, ip, headers: { 'sec-fetch-site': 'same-origin' } });
    assert.deepEqual([(await say(a.path, t, 'one', '2.1.0.1')).status, (await say(a.path, t, 'two', '2.1.0.2')).status, (await say(a.path, t, 'three', '2.1.0.3')).status], [303, 303, 429]);
    assert.equal((await say(b.path, tb, 'the other page still has room', '2.1.0.4')).status, 303);
    assert.equal((await report(w, f, 'and so has the button', { ip: '2.1.0.5' })).status, 200);
    // The code an address is counted under is made with the board's secret: it is neither the address nor a plain hash of it.
    const plain = createHash('sha256').update('pub:2.1.0.1').digest('hex').slice(0, 24);
    assert.ok(w.counted.some((k) => k.includes(':say:')) && !w.counted.some((k) => k.includes('2.1.0.1') || k.includes(plain)));
  } finally { await w.close(); }
});
