// Client pages and the feedback button over the real handler on the hosted board, with the owner, two members and
// strangers: what a stranger can reach, that it is only what its person chose, that nobody reaches another's, that
// nothing of it writes to GitHub or spends a GitHub request, and that every other address is as closed as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { boot, sleep, HOST, TOK } from './open-harness.mjs';
import { MEMBER_ROUTES } from '../users.mjs';

const h = await boot({ GITHUB_SIGNUP: 'open', AI_GATEWAY_API_KEY: undefined, MEMBER_REQUESTS_PER_MINUTE: '100000', MEMBER_CHATS_PER_HOUR: '100000', GITHUB_SIGNINS_PER_ADDRESS: '100000' });
const { send, signIn, owner, mock, db } = h;
test.after(() => h.close());
const githubCalls = () => mock.log.filter((e) => e.method).length;
const shareKeys = () => [...db.raw().keys()].filter((k) => k.includes(':share')).sort();
/** Any method, with exactly the headers given (beside Host and the address). */
const raw = (method, path, { headers = {}, body, ip = '10.77.0.1' } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: h.server.address().port, path, method, headers: { host: HOST, 'x-forwarded-proto': 'https', 'x-real-ip': ip, ...headers } }, (res) => {
    const parts = []; res.on('data', (c) => parts.push(c));
    res.on('end', () => { const text = Buffer.concat(parts).toString(); let json = null; try { json = JSON.parse(text); } catch { /* a page */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
  });
  req.on('error', reject); req.end(body);
});
const stampOf = (html) => /name="t" value="([^"]+)"/.exec(html)?.[1] || '';
const itemsOf = (html) => [...html.matchAll(/name="item" value="([^"]+)"/g)].map((m) => m[1]).filter(Boolean);

let bob, dave, pageId, link, ownerLink, ownerPageId;
const CONF = { repo: 'team/loop', title: 'Timesheet: where we are', intro: 'Hello. This is what we finished and what comes next.', mode: 'labels', labels: ['task'] };

test('nothing is public until its person publishes, and the preview is the page itself', async () => {
  bob = (await signIn('bob')).session; dave = (await signIn('dave')).session;
  const writes = mock.writes().length;
  const none = await send('/api/share/page/preview', { cookie: bob, body: { repo: 'team/loop', title: 'x', mode: 'labels', labels: [] } });
  assert.equal(none.status, 400, 'nothing chosen: nothing to show');
  assert.match(none.json.error, /Choose at least one label/);
  const p = await send('/api/share/page/preview', { cookie: bob, body: CONF });
  assert.equal(p.status, 200, p.text);
  pageId = p.json.page.id;
  assert.deepEqual([p.json.page.published, p.json.page.link, p.json.page.draft], [false, false, true]);
  assert.deepEqual(db.raw().get('gh-board:share-index'), undefined, 'a preview makes no link');
  assert.equal(mock.log.filter((e) => e.method && /team\/loop\/issues/.test(e.path)).at(-1).login, 'bob', 'read with bob\'s own token');
  const made = await send('/api/share/page/publish', { cookie: bob, body: { id: pageId } });
  assert.equal(made.status, 200, made.text);
  link = made.json.path;
  assert.match(link, /^\/c\/[A-Za-z0-9_-]{43}$/);
  const page = await send(link);
  assert.equal(page.status, 200);
  // The preview and the page are the same HTML, but for the time written in it, the forms' address and their stamp.
  const strip = (s) => s.replace(/action="[^"]*"/g, 'action=""').replace(/name="t" value="[^"]*"/g, 'name="t" value=""').replace(/Updated [^<]+/, '');
  assert.equal(strip(page.text), strip(p.json.draftHtml));
  assert.equal(mock.writes().length, writes, 'none of it wrote to GitHub');
  const again = await send('/api/share/page/publish', { cookie: bob, body: { id: pageId } });
  assert.equal(again.status, 400, 'nothing to publish without a new preview');
  assert.equal((await send(`/api/share/page?id=${pageId}`, { cookie: bob })).json.html.includes('Timesheet: where we are'), true);
});

test('the page shows the title, the intro and the chosen items in plain words, and nothing else of the repository', async () => {
  const page = await send(link);
  assert.match(page.text, /<h1>Timesheet: where we are<\/h1>/);
  assert.match(page.text, /Hello\. This is what we finished/);
  assert.match(page.text, /Updated just now \(\d+ \w+ \d{4}, \d\d:\d\d UTC\)/, 'it says when it was updated');
  for (const part of ['Being worked on', 'Coming next', 'Done', 'Add the CSV export endpoint', 'Scaffold the export module']) assert.ok(page.text.includes(part), part);
  assert.ok(!page.text.includes('Epic: Timesheet export'), 'an issue without the chosen label is not there');
  // No issue text, code, people, labels, numbers, repository name or address of GitHub.
  for (const secret of ['alice', 'bob', 'Spec:', 'docs/', 'scripts/check.sh', 'Acceptance', 'module:', 'agent-authored', 'status:', 'size:S', 'size:M', 'team/loop', 'github.com', '#4', 'Depends-on']) assert.ok(!page.text.split('</style>')[1].includes(secret), `the page holds "${secret}"`);
  assert.doesNotMatch(page.text, /<script|<img|<a |<link|href=|src=/i, 'no script, image or link out');
  // Labels and descriptions only when chosen, and even then no code and no usernames.
  const more = await send('/api/share/page/preview', { cookie: bob, body: { ...CONF, id: pageId, showLabels: ['bug'], showText: true, names: { 4: 'You can download a month as a spreadsheet' } } });
  assert.equal(more.status, 200, more.text);
  assert.ok(!(await send(link)).text.includes('You can download a month'), 'a draft is shown to nobody');
  assert.match(more.json.draftHtml, /You can download a month as a spreadsheet/);
  assert.ok(!more.json.draftHtml.includes('Add the CSV export endpoint'), 'the person\'s own words replace the title');
  assert.match(more.json.draftHtml, /<div class="tags"><span>bug<\/span><\/div>/);
  for (const secret of ['module:', 'agent-authored', 'scripts/check.sh', 'src/export', 'alice', 'npm test']) assert.ok(!more.json.draftHtml.includes(secret), `the draft holds "${secret}"`);
});

test('the link is kept only as a hash, sealed with the rest, in the person\'s own entries', async () => {
  const token = link.slice(3);
  assert.ok(!db.dump().includes(token), 'the link is nowhere in the database');
  assert.deepEqual(shareKeys(), ['gh-board:share-index', 'gh-board:share:u:2']);
  assert.doesNotMatch(db.dump(), /Timesheet: where we are|CSV export/, 'what is stored is sealed');
  // A sealed page copied into another person's entry opens as nothing there.
  const [field, sealed] = [...db.raw().get('gh-board:share:u:2').v][0];
  db.raw().set('gh-board:share:u:4', { v: new Map([[field, sealed]]), x: 0 });
  assert.deepEqual((await send('/api/share', { cookie: dave })).json.pages, []);
  db.raw().delete('gh-board:share:u:4');
});

test('a stranger reloading the page spends no GitHub request and few database commands, and gets no cookie', async () => {
  const before = githubCalls(); const commands = db.commands();
  for (let i = 0; i < 25; i++) { const r = await send(link, { ip: `10.50.0.${i + 1}` }); assert.equal(r.status, 200); assert.equal(r.headers['set-cookie'], undefined); }
  assert.equal(githubCalls(), before, 'GitHub was not asked');
  const each = (db.commands() - commands) / 25;
  console.log(`# one view of a client page: ${each.toFixed(1)} database commands`);
  assert.ok(each <= 7, `one view cost ${each} database commands`);
  const p = await send(link);
  assert.equal(p.headers['content-security-policy'], `default-src 'none'; style-src ${/'sha256-[^']+'/.exec(p.headers['content-security-policy'])[0]}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
  assert.deepEqual([p.headers['referrer-policy'], p.headers['x-robots-tag'], p.headers['cache-control'], p.headers['x-frame-options'], p.headers['x-content-type-options']], ['no-referrer', 'noindex, nofollow, noarchive', 'no-store', 'DENY', 'nosniff']);
  assert.equal(p.headers['access-control-allow-origin'], undefined);
  assert.match(p.text, /<meta name="robots" content="noindex,nofollow,noarchive">/);
  // One address asking again and again is stopped before the store is asked at all.
  const start = db.commands(); let refused = 0;
  for (let i = 0; i < 100; i++) if ((await send(link, { ip: '10.51.0.1' })).status === 429) refused += 1;
  assert.ok(refused >= 10, `${refused} of 100 from one address were refused`);
  assert.ok(db.commands() - start <= 90 * 7, 'the refused ones cost the database nothing');
});

test('each person has their own pages: another member and the owner cannot see, change or publish them', async () => {
  for (const cookie of [dave, owner]) {
    assert.deepEqual((await send('/api/share?repo=team/loop', { cookie })).json.pages, []);
    assert.deepEqual((await send('/api/share', { cookie })).json.used, { pages: 0, projects: 0 });
    assert.equal((await send(`/api/share/page?id=${pageId}`, { cookie })).status, 400);
    for (const path of ['publish', 'set', 'replace', 'refresh', 'delete']) {
      const r = await send(`/api/share/page/${path}`, { cookie, body: { id: pageId, enabled: false } });
      assert.equal(r.status, 400, `${path}: ${r.text}`);
      assert.equal(r.json.error, 'That page is not one of yours.');
    }
    assert.equal((await send('/api/share/page/preview', { cookie, body: { ...CONF, id: pageId } })).status, 400);
  }
  assert.equal((await send(link)).status, 200, 'and it is still there');
  // A member cannot make a page of a repository their account cannot read.
  const r = await send('/api/share/page/preview', { cookie: dave, body: { ...CONF, repo: 'team/loop' } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /could not be read with your GitHub account/);
  // The owner's own page, of the owner's repository, with the owner's token.
  const o = await send('/api/share/page/preview', { cookie: owner, body: { repo: 'acme/timesheet', title: 'Owner page', mode: 'issues', issues: [4, 8, 999] } });
  assert.equal(o.status, 200, o.text);
  ownerPageId = o.json.page.id;
  ownerLink = (await send('/api/share/page/publish', { cookie: owner, body: { id: ownerPageId } })).json.path;
  const page = await send(ownerLink);
  assert.ok(page.text.includes('Add the CSV export endpoint') && page.text.includes('Document the approval states'));
  assert.ok(!page.text.includes('Monthly summary totals'), 'only the issues chosen by number');
  assert.equal((await send(`/api/share/page?id=${ownerPageId}`, { cookie: bob })).status, 400, 'a member does not reach the owner\'s page');
  assert.ok(shareKeys().includes('gh-board:share:owner'));
});

test('a link can be switched off, given an end date and replaced; each takes effect at once', async () => {
  const set = (body) => send('/api/share/page/set', { cookie: bob, body: { id: pageId, ...body } });
  assert.equal((await set({ enabled: false })).json.page.enabled, false);
  const off = await send(link);
  assert.equal(off.status, 404);
  assert.doesNotMatch(off.text, /Timesheet|CSV/);
  assert.equal((await send(`${link}/say`, { form: { t: 'x', text: 'hello' } })).status, 404, 'nor does it take comments');
  await set({ enabled: true });
  assert.equal((await send(link)).status, 200);
  assert.equal((await set({ until: '2020-01-01' })).status, 400, 'an end date in the past is refused');
  assert.equal((await set({ until: 'soon' })).status, 400);
  const ends = await set({ until: '2999-12-31' });
  assert.equal(ends.json.page.until, Date.parse('2999-12-31T23:59:59Z'));
  await set({ until: '' });
  const next = await send('/api/share/page/replace', { cookie: bob, body: { id: pageId } });
  assert.match(next.json.path, /^\/c\/[A-Za-z0-9_-]{43}$/);
  assert.notEqual(next.json.path, link);
  assert.equal((await send(link)).status, 404, 'the old link is dead');
  assert.equal((await send(next.json.path)).status, 200);
  assert.equal(db.raw().get('gh-board:share-index').v.size, 2, 'bob\'s new one and the owner\'s: the old entry is gone');
  link = next.json.path;
  // A link that never was looks the same as one that was switched off.
  const never = await send(`/c/${'A'.repeat(43)}`);
  assert.deepEqual([never.status, never.text], [404, off.text]);
});

test('a passcode: asked before anything is shown, guesses are limited, and it opens only its own page', async () => {
  const set = (body) => send('/api/share/page/set', { cookie: bob, body: { id: pageId, ...body } });
  assert.equal((await set({ passcode: 'abc' })).status, 400, 'too short');
  assert.equal((await set({ passcode: 'open sesame 42' })).json.page.passcode, true);
  assert.ok(!db.dump().includes('open sesame 42'));
  const ask = await send(link);
  assert.equal(ask.status, 401);
  assert.doesNotMatch(ask.text, /Timesheet|CSV|Being worked on/, 'nothing of the page before the passcode');
  const t = stampOf(ask.text);
  const wrong = await send(`${link}/unlock`, { form: { t, passcode: 'nope' }, ip: '10.60.0.1' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers['set-cookie'], undefined);
  assert.equal((await send(`${link}/unlock`, { form: { t: 'bad', passcode: 'open sesame 42' }, ip: '10.60.0.9' })).status, 400, 'a form not made by this page');
  await Promise.all([0, 1, 2, 3].map((i) => send(`${link}/unlock`, { form: { t, passcode: `guess ${i}` }, ip: '10.60.0.1' })));
  const lockedOut = await send(`${link}/unlock`, { form: { t, passcode: 'open sesame 42' }, ip: '10.60.0.1' });
  assert.equal(lockedOut.status, 429, 'after five tries even the right one waits');
  const good = await send(`${link}/unlock`, { form: { t, passcode: 'open sesame 42' }, ip: '10.60.0.2' });
  assert.equal(good.status, 303);
  const cookie = good.headers['set-cookie'][0];
  assert.match(cookie, new RegExp(`^ghbc=[^;]+; HttpOnly; SameSite=Strict; Path=${link}; Max-Age=604800; Secure$`));
  const pass = cookie.split(';')[0];
  assert.equal((await send(link, { cookie: pass })).status, 200);
  assert.equal((await send(link, { cookie: pass.replace(/.$/, 'x') })).status, 401);
  // It is not a sign-in, and it opens no other page.
  assert.equal((await send('/api/repos', { cookie: pass })).status, 401);
  assert.equal((await send('/', { cookie: pass })).status, 401);
  await send('/api/share/page/set', { cookie: owner, body: { id: ownerPageId, passcode: 'another passcode' } });
  assert.equal((await send(ownerLink, { cookie: pass })).status, 401);
  await send('/api/share/page/set', { cookie: owner, body: { id: ownerPageId, passcode: '' } });
  // Many guesses from many addresses never close the page: the client with the right passcode still gets in, and
  // whoever is in stays in. What changes is that each address now has one try in a quarter of an hour, not five.
  await Promise.all(Array.from({ length: 30 }, (_, i) => send(`${link}/unlock`, { form: { t, passcode: 'x' }, ip: `10.61.0.${i + 1}` })));
  assert.equal((await send(link, { cookie: pass })).status, 200, 'already in: stays in');
  const client = await send(`${link}/unlock`, { form: { t, passcode: 'open sesame 42' }, ip: '10.61.9.9' });
  assert.equal(client.status, 303, 'the right passcode from the client\'s own address opens the page under a flood of guesses');
  assert.ok(client.headers['set-cookie']);
  assert.equal((await send(`${link}/unlock`, { form: { t, passcode: 'x' }, ip: '10.61.9.8' })).status, 401, 'one try for a new address');
  assert.equal((await send(`${link}/unlock`, { form: { t, passcode: 'open sesame 42' }, ip: '10.61.9.8' })).status, 429, 'and no second one');
  assert.equal((await send(`${link}/unlock`, { form: { t, passcode: 'x' }, ip: '10.61.0.3' })).status, 401, 'one more for an address that guessed before');
  assert.equal((await send(`${link}/unlock`, { form: { t, passcode: 'x' }, ip: '10.61.0.3' })).status, 429);
  assert.equal((await set({ passcode: 'seven77' })).status, 400, 'eight characters at least');
  // A changed passcode ends what the old one opened.
  await set({ passcode: 'a newer passcode' });
  assert.equal((await send(link, { cookie: pass })).status, 401);
  await set({ passcode: '' });
  assert.equal((await send(link)).status, 200);
});

test('a comment and an approval reach the inbox of the page\'s person as text, and nothing reaches GitHub', async () => {
  const writes = mock.writes().length; const calls = githubCalls();
  const page = await send(link);
  const t = stampOf(page.text); const [first] = itemsOf(page.text);
  const tooSoon = await send(`${link}/say`, { form: { t, item: first, act: 'comment', text: 'sent by a program at once' } });
  assert.equal(tooSoon.status, 303, 'answered like any other');
  await sleep(2100);
  const trap = await send(`${link}/say`, { form: { t, item: first, act: 'comment', text: 'spam spam', website: 'http://spam.example' } });
  assert.equal(trap.status, 303);
  const said = await send(`${link}/say`, { form: { t, item: first, act: 'comment', name: '  Dana <b>Client</b> ', text: 'Can the export include <script>alert(1)</script> totals?\nMy password=hunter2 and https://x.example/a?token=abc' }, ip: '10.70.0.1' });
  assert.equal(said.status, 303);
  assert.equal(said.headers.location, `${link}?sent=1`);
  assert.match((await send(said.headers.location)).text, /Sent\. Thank you\./);
  assert.equal((await send(`${link}/say`, { form: { t, item: first, act: 'approve' }, ip: '10.70.0.2' })).status, 303);
  assert.equal((await send(`${link}/say`, { form: { t, act: 'approve' }, ip: '10.70.0.3' })).status, 400, 'an approval is of an item');
  assert.equal((await send(`${link}/say`, { form: { t, act: 'comment', text: '   ' }, ip: '10.70.0.3' })).status, 400);
  assert.equal((await send(`${link}/say`, { form: { t: `${Date.now() - 5000}.forged`, act: 'comment', text: 'x' }, ip: '10.70.0.3' })).status, 400, 'a stamp this board did not make');
  assert.equal((await send(`${link}/say`, { form: { t, act: 'comment', text: 'y'.repeat(9000) }, ip: '10.70.0.3' })).status, 413, 'too much at once');
  const inbox = (await send('/api/share/inbox?repo=team/loop', { cookie: bob })).json;
  assert.deepEqual(inbox.items.map((i) => [i.kind, i.count]).sort(), [['approve', 1], ['comment', 1]], JSON.stringify(inbox.items));
  const c = inbox.items.find((i) => i.kind === 'comment');
  assert.equal(c.text, 'Can the export include <script>alert(1)</script> totals?\nMy password=[removed] and https://x.example/a', 'kept as the text it is, with what looks like a secret taken out');
  assert.deepEqual([c.name, c.repo, c.srcName, c.about, typeof c.issue], ['Dana <b>Client</b>', 'team/loop', 'Timesheet: where we are', 'Monthly summary totals', 'number']);
  assert.ok(c.issue > 0, 'the person is told which issue it is about; the visitor never was');
  for (const cookie of [dave, owner]) assert.deepEqual((await send('/api/share/inbox', { cookie })).json.items, [], 'nobody else is shown it');
  assert.equal(mock.writes().length, writes, 'nothing was written to GitHub');
  assert.equal(githubCalls(), calls, 'and GitHub was not asked anything');
  assert.doesNotMatch(db.dump(), /Dana|hunter2|totals\?/, 'stored sealed');
  // Only from the page itself.
  assert.equal((await send(`${link}/say`, { form: { t, act: 'comment', text: 'from elsewhere' }, origin: 'https://evil.example' })).status, 403);
  assert.equal((await send(`${link}/say`, { form: { t, act: 'comment', text: 'from elsewhere' }, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await send(`${link}/say`, { form: { t, act: 'comment', text: 'a page that gives no referrer' }, origin: 'null', headers: { 'sec-fetch-site': 'same-origin' }, ip: '10.70.0.4' })).status, 303);
  // One address sends five in ten minutes, not more.
  for (let i = 0; i < 5; i++) await send(`${link}/say`, { form: { t, act: 'comment', text: `again ${i}` }, ip: '10.70.0.9' });
  const sixth = await send(`${link}/say`, { form: { t, act: 'comment', text: 'once more' }, ip: '10.70.0.9' });
  assert.equal(sixth.status, 429);
  assert.equal((await send('/api/share/inbox', { cookie: bob })).json.items.length, 8);
  // Comments switched off.
  await send('/api/share/page/set', { cookie: bob, body: { id: pageId, comments: false } });
  assert.doesNotMatch((await send(link)).text, /<form|<textarea/);
  assert.equal((await send(`${link}/say`, { form: { t, act: 'comment', text: 'anyway' }, ip: '10.70.1.1' })).status, 403);
  await send('/api/share/page/set', { cookie: bob, body: { id: pageId, comments: true } });
  // Clearing one is the person's own doing.
  assert.equal((await send('/api/share/inbox/dismiss', { cookie: dave, body: { id: c.id } })).status, 200);
  assert.equal((await send('/api/share/inbox', { cookie: bob })).json.items.length, 8, 'another member clears nothing of bob\'s');
  assert.equal((await send('/api/share/inbox/dismiss', { cookie: bob, body: { id: c.id } })).status, 200);
  assert.equal((await send('/api/share/inbox', { cookie: bob })).json.items.length, 7);
});

let project;
test('the feedback button: a script anyone may load, and reports only from the listed sites', async () => {
  assert.equal((await send('/api/share/feedback/save', { cookie: bob, body: { repo: 'team/loop', name: 'My app', origins: [] } })).status, 400);
  assert.match((await send('/api/share/feedback/save', { cookie: bob, body: { repo: 'team/loop', name: 'My app', origins: ['http://myapp.example'] } })).json.error, /must start with https/);
  const made = await send('/api/share/feedback/save', { cookie: bob, body: { repo: 'team/loop', name: 'My app', origins: ['https://MyApp.example/some/page', 'http://localhost:5173'] } });
  assert.equal(made.status, 200, made.text);
  project = made.json.project;
  assert.deepEqual(project.origins, ['https://myapp.example', 'http://localhost:5173']);
  assert.match(project.key, /^[A-Za-z0-9_-]{22}$/);
  const script = await raw('GET', '/feedback.js');
  assert.equal(script.status, 200);
  assert.deepEqual([script.headers['content-type'], script.headers['cross-origin-resource-policy'], script.headers['x-content-type-options']], ['text/javascript; charset=utf-8', 'cross-origin', 'nosniff']);
  assert.match(script.text, /No cookies, no screenshot/);
  assert.doesNotMatch(script.text, /document\.cookie|localStorage|sessionStorage|innerHTML|eval\(/, 'it keeps nothing in the browser and writes no HTML');
  assert.equal(script.headers['set-cookie'], undefined);

  const from = (origin, body, { ip = '10.80.0.1', t } = {}) => raw('POST', `/fb/${project.key}`, { ip, headers: { ...(origin && { origin }), 'sec-fetch-site': 'cross-site', 'content-type': 'text/plain', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', cookie: bob }, body: JSON.stringify({ t, ...body }) });
  const start = await raw('GET', `/fb/${project.key}/start`, { ip: '10.80.0.1', headers: { origin: 'https://myapp.example', 'sec-fetch-site': 'cross-site' } });
  assert.equal(start.status, 200);
  assert.equal(start.headers['access-control-allow-origin'], 'https://myapp.example');
  const t = start.json.t;
  assert.equal((await from('https://myapp.example', { text: 'at once' }, { t })).status, 200, 'a program that sends at once is answered, and nothing is kept');
  await sleep(2100);
  const calls = githubCalls(); const writes = mock.writes().length;
  const ok = await from('https://myapp.example', { text: 'The save button does nothing on the profile page', page: 'https://myapp.example/users/8f14e45fceea167a5a36dedd4bea2543/profile?session=SECRET123#frag' }, { t });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual([ok.headers['access-control-allow-origin'], ok.headers.vary, ok.headers['set-cookie'], ok.headers['access-control-allow-credentials']], ['https://myapp.example', 'Origin', undefined, undefined]);
  // Not listed, or no origin at all: refused, with no permission for the page to read the answer.
  for (const origin of ['https://evil.example', 'https://myapp.example.evil.example', 'null', '']) {
    const r = await from(origin, { text: 'let me in' }, { t });
    assert.equal(r.status, 403, origin);
    assert.equal(r.headers['access-control-allow-origin'], undefined);
  }
  assert.equal((await from('https://myapp.example', { text: 'no stamp' })).status, 400);
  assert.equal((await from('https://myapp.example', { text: 'another address' }, { t, ip: '10.80.0.2' })).status, 400, 'a stamp is for the address it was given to');
  assert.equal((await from('https://myapp.example', { text: 'trap', hp: 'x' }, { t })).status, 200);
  assert.equal((await from('https://myapp.example', { text: 'x'.repeat(7000) }, { t })).status, 413);
  assert.equal((await from('https://myapp.example', { text: '' }, { t })).status, 400);
  // Reports that look alike become one row with a count.
  assert.equal((await from('https://myapp.example', { text: 'save button does nothing on profile page!!', page: 'https://myapp.example/settings' }, { t })).status, 200);
  assert.equal((await from('https://myapp.example', { text: 'Dark mode please, my token is ghp_abcdefghijklmnopqrstuvwxyz0123456789', page: 'https://other.example/x' }, { t })).status, 200);
  const items = (await send('/api/share/inbox', { cookie: bob })).json.items.filter((i) => i.kind === 'feedback');
  assert.deepEqual(items.map((i) => [i.text, i.count]).sort(), [['Dark mode please, my token is [removed]', 1], ['The save button does nothing on the profile page', 2]]);
  const two = items.find((i) => i.count === 2);
  assert.deepEqual(two.pages, ['https://myapp.example/users/-removed-/profile', 'https://myapp.example/settings'], 'no query string, and nothing that looks like a secret');
  assert.deepEqual([two.browser, two.srcName, two.repo], ['Chrome 126 on Windows', 'My app', 'team/loop']);
  assert.equal(items.find((i) => i.count === 1).page, '', 'an address of another site is not kept');
  assert.doesNotMatch(JSON.stringify(items), /SECRET123|ghp_|Mozilla|10\.80/);
  assert.equal(githubCalls(), calls); assert.equal(mock.writes().length, writes, 'a report writes nothing to GitHub');
  for (const cookie of [dave, owner]) assert.equal((await send('/api/share/inbox', { cookie })).json.items.length, 0);
  // Five from one address in ten minutes (the honeypot and the too-early ones were not counted).
  assert.equal((await from('https://myapp.example', { text: 'fourth thing entirely different' }, { t })).status, 200);
  assert.equal((await from('https://myapp.example', { text: 'fifth unrelated words here' }, { t })).status, 200);
  const over = await from('https://myapp.example', { text: 'sixth and one too many' }, { t });
  assert.equal(over.status, 429);
  assert.equal(over.headers['access-control-allow-origin'], 'https://myapp.example', 'the page may read why');
  // The browser's question before a report it thinks unusual.
  const pre = await raw('OPTIONS', `/fb/${project.key}`, { headers: { origin: 'https://myapp.example', 'access-control-request-method': 'POST' } });
  assert.deepEqual([pre.status, pre.headers['access-control-allow-methods'], pre.headers['access-control-allow-credentials']], [204, 'POST', undefined]);
  // Switched off, replaced, deleted; and only by its person.
  for (const cookie of [dave, owner]) for (const path of ['save', 'replace', 'delete']) assert.equal((await send(`/api/share/feedback/${path}`, { cookie, body: { id: project.id, repo: 'team/loop', origins: ['https://evil.example'] } })).status, 400, path);
  await send('/api/share/feedback/save', { cookie: bob, body: { id: project.id, name: 'My app', origins: project.origins, enabled: false } });
  { const r = await from('https://myapp.example', { text: 'while off' }, { t, ip: '10.80.0.1' }); assert.equal(r.status, 403, r.text); }
  await send('/api/share/feedback/save', { cookie: bob, body: { id: project.id, name: 'My app', origins: project.origins, enabled: true } });
  const fresh = (await send('/api/share/feedback/replace', { cookie: bob, body: { id: project.id } })).json.project;
  assert.notEqual(fresh.key, project.key);
  assert.equal((await from('https://myapp.example', { text: 'old key' }, { t, ip: '10.80.0.7' })).status, 403);
  project = fresh;
});

test('every other address is as closed as before', async () => {
  const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const routes = [...new Set([...source.matchAll(/^ {2}'(GET|POST) (\/api\/[^']+)'/gm)].map((m) => `${m[1]} ${m[2]}`)), 'GET /', 'POST /api/chat', 'POST /api/approve', 'GET /api/download'];
  assert.ok(routes.length > 120, `${routes.length} routes found`);
  const pass = `ghbc=${Date.now() + 1e6}.forged`;
  const calls = githubCalls();
  for (const key of routes) {
    const [method, path] = key.split(' ');
    const post = method === 'POST';
    // Not signed in: the sign-in page, whatever a client page or a feedback button gave this browser.
    const none = await send(path, { ...(post && { body: {} }), cookie: pass });
    assert.equal(none.status, 401, `${key} without a sign-in: ${none.status}`);
    assert.doesNotMatch(none.text, /"repos"|"issues"|"pages"|"items"|ghp_/);
    assert.equal(none.headers['access-control-allow-origin'], undefined, key);
    // From another site: refused before anything else, signed in or not.
    const cross = await raw(method, path, { headers: { cookie: owner, origin: 'https://myapp.example', 'sec-fetch-site': 'cross-site', ...(post && { 'content-type': 'application/json' }) }, ...(post && { body: '{}' }) });
    assert.equal(cross.status, 403, `${key} from a listed feedback origin: ${cross.status}`);
    assert.equal(cross.headers['access-control-allow-origin'], undefined, key);
    if (post) {
      const blind = await raw('POST', path, { headers: { cookie: owner, 'content-type': 'application/json' }, body: '{}' });
      assert.equal(blind.status, 403, `${key} with no word of where it comes from: ${blind.status}`);
    }
  }
  assert.equal(githubCalls(), calls, 'none of that reached GitHub');
  // A member is still held to the list; the new routes are on it on purpose and the owner's are not.
  const added = [...MEMBER_ROUTES].filter((k) => k.includes('/api/share'));
  assert.equal(added.length, 14);
  assert.ok(routes.filter((k) => k.includes('/api/share')).every((k) => MEMBER_ROUTES.has(k)));
  for (const key of ['GET /api/users', 'POST /api/users/github/remove', 'POST /api/runner/start', 'GET /api/notify', 'POST /api/models/policy']) {
    const [method, path] = key.split(' ');
    assert.equal((await send(path, { cookie: bob, ...(method === 'POST' && { body: {} }) })).status, 403, key);
  }
});

test('only the exact public addresses answer without a sign-in; anything near them goes through it', async () => {
  const token = link.slice(3);
  const near = [
    ['GET', '/c'], ['GET', '/c/'], ['GET', `/c/${token}/`], ['GET', `/c/${token}/say`], ['GET', `/c/${token}/unlock`], ['GET', `/c/${token}/x`], ['GET', `/c/${token.slice(1)}`], ['GET', `/c/${token}A`],
    ['GET', `/C/${token}`], ['GET', `/c/${token}/../../api/repos`], ['GET', `/c/${token}/..%2f..%2fapi%2frepos`], ['GET', `/c/${token}%2fsay`], ['GET', `//c/${token}`], ['GET', `/x/c/${token}`],
    ['GET', `/c/${token}/api/repos`], ['GET', `/api/c/${token}`], ['GET', `/fb/${project.key}`], ['GET', `/fb/${project.key}/start/x`], ['GET', '/fb/short/start'], ['GET', '/feedback.js/x'], ['GET', '/feedback.jsx'],
    ['GET', '/Feedback.js'], ['GET', '/api/feedback.js'], ['HEAD', `/c/${token}`], ['PUT', `/c/${token}`], ['DELETE', `/fb/${project.key}`],
  ];
  for (const [method, path] of near) {
    const r = await raw(method, path);
    assert.ok([401, 403, 404].includes(r.status), `${method} ${path}: ${r.status}`);
    assert.doesNotMatch(r.text, /Timesheet: where we are|CSV export|"repos"/, `${method} ${path}`);
    assert.notEqual(r.headers['cross-origin-resource-policy'], 'cross-origin', `${method} ${path}`);
  }
  for (const [method, path] of [['POST', `/c/${token}`], ['POST', '/feedback.js'], ['POST', `/fb/${project.key}/start`], ['POST', `/c/${token}/say/x`], ['POST', `/fb/${project.key}/x`]]) {
    const cross = await raw(method, path, { headers: { origin: 'https://myapp.example', 'sec-fetch-site': 'cross-site', 'content-type': 'text/plain' }, body: '{}' });
    assert.equal(cross.status, 403, `${method} ${path} from another site: ${cross.status}`);
    const same = await raw(method, path, { headers: { origin: `https://${HOST}`, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(same.status, 401, `${method} ${path}: ${same.status}`);
  }
  // The pages a signed-in person sees keep the headers they had.
  for (const [path, cookie] of [['/', owner], ['/privacy', ''], ['/', '']]) {
    const r = await send(path, { cookie });
    assert.match(r.headers['content-security-policy'], /^default-src 'self'; script-src 'self'/, path);
    assert.deepEqual([r.headers['referrer-policy'], r.headers['cross-origin-resource-policy'], r.headers['x-frame-options']], ['same-origin', 'same-origin', 'DENY'], path);
    assert.equal(r.headers['x-robots-tag'], undefined);
  }
  // The public addresses read no session: with the owner's cookie they answer exactly as without.
  const a = await send(link); const b = await send(link, { cookie: owner });
  const strip = (s) => s.replace(/name="t" value="[^"]*"/g, '');
  assert.equal(strip(a.text), strip(b.text));
  assert.equal(b.headers['set-cookie'], undefined);
});

test('a repository that cannot be reached any more stops the page; reaching it again brings it back', async () => {
  mock.revoke(TOK.bob);
  const r = await send('/api/share/page/refresh', { cookie: bob, body: { id: pageId } });
  assert.equal(r.status, 409, r.text);
  assert.match(r.json.error, /could not be read with your GitHub account, so the page was stopped/);
  const dead = await send(link);
  assert.equal(dead.status, 404);
  assert.doesNotMatch(dead.text, /Timesheet|CSV/);
  const state = (await send('/api/share?repo=team/loop', { cookie: bob })).json.pages[0];
  assert.deepEqual([state.paused, state.updatedAt, state.counts], ['unreachable', 0, null], 'the copy is not kept either');
  mock.restore(TOK.bob);
  await send('/api/auth/reconnect', { cookie: bob, body: { login: 'bob' } });
  const back = await send('/api/share/page/refresh', { cookie: bob, body: { id: pageId } });
  assert.equal(back.status, 200, back.text);
  assert.equal((await send(link)).status, 200);
  // Kept up to date only while its person uses the board, and not more often than hourly.
  const calls = githubCalls();
  assert.deepEqual((await send('/api/share/refresh-due', { cookie: bob, body: {} })).json, { refreshed: 0 });
  assert.equal(githubCalls(), calls);
});

test('what a person may keep is limited', async () => {
  for (let i = 0; i < 4; i++) assert.equal((await send('/api/share/page/preview', { cookie: bob, body: { ...CONF, title: `Page ${i}` } })).status, 200);
  const sixth = await send('/api/share/page/preview', { cookie: bob, body: { ...CONF, title: 'One too many' } });
  assert.equal(sixth.status, 400);
  assert.equal(sixth.json.error, 'You can keep 5 client pages. Delete one you no longer use.');
  assert.equal((await send('/api/share', { cookie: bob })).json.used.pages, 5);
  const extra = (await send('/api/share', { cookie: bob })).json.pages.find((p) => p.title === 'Page 0');
  assert.equal((await send('/api/share/page/delete', { cookie: bob, body: { id: extra.id } })).status, 200);
  assert.equal((await send('/api/share', { cookie: bob })).json.used.pages, 4);
  for (let i = 0; i < 4; i++) assert.equal((await send('/api/share/feedback/save', { cookie: bob, body: { repo: 'team/loop', name: `B${i}`, origins: ['https://b.example'] } })).status, 200);
  assert.equal((await send('/api/share/feedback/save', { cookie: bob, body: { repo: 'team/loop', name: 'B5', origins: ['https://b.example'] } })).status, 400);
  assert.equal((await send('/api/share/page/preview', { cookie: bob, body: { ...CONF, title: 'x'.repeat(500), intro: 'y'.repeat(5000) } })).json.page.conf.title.length, 80);
});

test('when the person is removed, their pages and buttons die at once and what they were sent is deleted', async () => {
  assert.equal((await send(link)).status, 200);
  const gone = await send('/api/users/github/remove', { cookie: owner, body: { id: 2 } });
  assert.equal(gone.status, 200, gone.text);
  assert.deepEqual(shareKeys(), ['gh-board:share-index', 'gh-board:share:owner'], 'the removal itself deletes them, before anyone opens the link');
  const dead = await send(link);
  assert.equal(dead.status, 404);
  assert.doesNotMatch(dead.text, /Timesheet|CSV/);
  assert.deepEqual(shareKeys(), ['gh-board:share-index', 'gh-board:share:owner'], 'bob\'s pages, buttons and inbox are gone');
  assert.equal(db.raw().get('gh-board:share-index').v.size, 1, 'only the owner\'s link is left in the index');
  const start = await raw('GET', `/fb/${project.key}/start`, { headers: { origin: 'https://myapp.example' }, ip: '10.90.0.1' });
  await sleep(2100);
  const late = await raw('POST', `/fb/${project.key}`, { ip: '10.90.0.1', headers: { origin: 'https://myapp.example', 'content-type': 'text/plain' }, body: JSON.stringify({ t: start.json.t, text: 'after the removal' }) });
  assert.equal(late.status, 403);
  assert.deepEqual(shareKeys(), ['gh-board:share-index', 'gh-board:share:owner'], 'and nothing new was kept for them');
  assert.equal((await send(ownerLink)).status, 200, 'the owner\'s page is untouched');
});

test('a member who deletes their account, and one whose entry is gone from the list, leave nothing public', async () => {
  const erin = (await signIn('erin')).session;
  // erin can read no repository with issues here, so the page is made of a seeded one.
  mock.seedIssues('open/thing', [{ number: 1, title: 'First public thing', labels: [{ name: 'show' }] }]);
  const p = await send('/api/share/page/preview', { cookie: erin, body: { repo: 'open/thing', title: 'Erin page', mode: 'labels', labels: ['show'] } });
  assert.equal(p.status, 200, p.text);
  const path = (await send('/api/share/page/publish', { cookie: erin, body: { id: p.json.page.id } })).json.path;
  assert.match((await send(path)).text, /First public thing/);
  // Taken off the list behind the board's back (another server did it): the next view finds out and clears up.
  const list = db.raw().get('gh-board:gh:users'); const kept = list.v.get('5'); list.v.delete('5');
  assert.equal((await send(path)).status, 404);
  assert.ok(!shareKeys().includes('gh-board:share:u:5'), 'their entries were removed at that view');
  list.v.set('5', kept);
  const again = await send('/api/share/page/preview', { cookie: erin, body: { repo: 'open/thing', title: 'Erin page', mode: 'labels', labels: ['show'] } });
  const path2 = (await send('/api/share/page/publish', { cookie: erin, body: { id: again.json.page.id } })).json.path;
  assert.equal((await send(path2)).status, 200);
  assert.equal((await send('/api/account/delete', { cookie: erin, body: { confirm: 'erin' } })).status, 200);
  assert.equal((await send(path2)).status, 404);
  assert.ok(!shareKeys().includes('gh-board:share:u:5'));
});

test('the store being down opens nothing', async () => {
  db.fail(true);
  try {
    const r = await send(ownerLink, { ip: '10.95.0.1' });
    assert.equal(r.status, 503);
    assert.doesNotMatch(r.text, /Owner page|CSV/);
    const f = await raw('POST', `/fb/${project.key}`, { ip: '10.95.0.2', headers: { origin: 'https://myapp.example', 'content-type': 'text/plain' }, body: JSON.stringify({ t: 'x', text: 'hello' }) });
    assert.equal(f.status, 503);
  } finally { db.fail(false); }
  assert.equal((await send(ownerLink)).status, 200);
});

test('/privacy says what the new parts keep, for the person and for a visitor', async () => {
  const p = await send('/privacy');
  assert.equal(p.status, 200);
  for (const text of ['People who are not signed in', 'At most 5 pages', 'At most 200 messages', 'a one-way code of the link (not the link)', 'No screenshot is taken', 'It cannot recognise everything', 'with a secret of the board', 'Your network address is not stored', 'Cookies: none from a feedback button', 'for 7 days', 'their links stop working at once']) assert.ok(p.text.includes(text), text);
  assert.doesNotMatch(p.text, /<script|undefined/);
});

test('made-up links and keys from many addresses cost the database nothing and close nobody\'s page', async () => {
  const before = db.commands();
  const seen = new Set();
  for (let n = 0; n < 10; n++) {
    const asked = [];
    for (let i = 0; i < 40; i++) asked.push(send(`/c/${randomBytes(32).toString('base64url')}`, { ip: `10.230.${n}.${i + 1}` }));
    for (let i = 0; i < 10; i++) asked.push(send(`/fb/${randomBytes(16).toString('base64url')}`, { ip: `10.231.${n}.${i + 1}`, origin: 'https://myapp.example', raw: '{"t":"x","text":"x"}', headers: { 'content-type': 'text/plain' } }));
    for (const r of await Promise.all(asked)) seen.add(r.status);
  }
  assert.deepEqual([...seen].sort(), [403, 404]);
  assert.equal(db.commands(), before, 'not one command');
  assert.equal((await send(ownerLink)).status, 200, 'a real page answers as before');
});

test('a refresh that saves and then fails, while its person is being removed, leaves nothing of theirs', async () => {
  const erin = (await signIn('erin')).session;
  mock.seedIssues('open/thing', [{ number: 1, title: 'First public thing', labels: [{ name: 'show' }] }]);
  const had = shareKeys();
  const p = await send('/api/share/page/preview', { cookie: erin, body: { repo: 'open/thing', title: 'Erin page', mode: 'labels', labels: ['show'] } });
  assert.equal(p.status, 200, p.text);
  const path = (await send('/api/share/page/publish', { cookie: erin, body: { id: p.json.page.id } })).json.path;
  assert.equal((await send(path)).status, 200);
  const hers = shareKeys().filter((k) => !had.includes(k));
  assert.equal(hers.length, 1);
  const id = Number(hers[0].split(':').at(-1));
  mock.revoke(TOK.erin); // GitHub refuses her at the refresh: the page is saved as stopped, then the request fails
  db.slow(new RegExp(`"HSET","${hers[0]}"`), 1200);
  try {
    const pending = send('/api/share/page/refresh', { cookie: erin, body: { id: p.json.page.id } });
    await sleep(300);
    const gone = await send('/api/users/github/remove', { cookie: owner, body: { id } });
    assert.equal(gone.status, 200, gone.text);
    const r = await pending;
    assert.notEqual(r.status, 200);
    await sleep(200);
    assert.deepEqual(shareKeys().filter((k) => !had.includes(k)), [], 'what the refresh wrote after the removal is gone');
    assert.equal((await send(path)).status, 404);
  } finally { db.slow(null); mock.restore(TOK.erin); }
});
