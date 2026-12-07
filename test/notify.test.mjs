import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNotifier, checkServer } from '../notify.mjs';

const got = [];
const ntfy = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { got.push({ path: req.url, title: req.headers.title, body: b }); res.end('{}'); }); });
await new Promise((r) => ntfy.listen(0, '127.0.0.1', r));
const dir = mkdtempSync(join(tmpdir(), 'ghb-nf-'));
test.after(() => { ntfy.close(); rmSync(dir, { recursive: true, force: true }); });
const run = (o = {}) => ({ ok: true, stopped: false, idle: false, did: { dispatched: 1, prOpened: 0, merged: 0, escalation: 0 }, ...o });

test('off by default; on, it makes a secret topic and pushes what needs you', async () => {
  const n = createNotifier({ dir });
  await n.runEnded('acme/app', run({ did: { prOpened: 1, escalation: 0 } }));
  assert.equal(got.length, 0);
  const v = n.update({ server: `http://127.0.0.1:${ntfy.address().port}`, enabled: true });
  assert.match(v.topic, /^gh-board-[A-Za-z0-9_-]{24}$/);
  await n.test();
  await n.runEnded('acme/app', run({ did: { prOpened: 2, merged: 1, escalation: 0 } }));
  await n.runEnded('acme/app', run({ did: { escalation: 1 } }));
  await n.runEnded('acme/app', run({ ok: false, error: 'secret detail ghp_x' }));
  await n.runEnded('acme/app', run({ idle: true })); // "finished" is off by default
  await n.runEnded('acme/app', run({ stopped: true, ok: false }));
  assert.deepEqual(got.map((g) => g.body), ['Notifications work. You will hear from your agents here.', 'acme/app: 2 pull requests opened, 1 merged.', 'acme/app: an agent escalated a task to you.', 'acme/app: a run failed.']);
  assert.ok(got.every((g) => g.path === `/${v.topic}`) && !got.some((g) => g.body.includes('ghp_')));
  assert.equal(got[2].title, 'Needs you');
  assert.equal(JSON.parse(readFileSync(join(dir, '.notify.json'), 'utf8')).topic, v.topic);
});

test('a failing server never breaks a run, and the server address is checked', async () => {
  const n = createNotifier({ dir, fetchImpl: async () => { throw new Error('offline'); } });
  await n.runEnded('acme/app', run({ ok: false }));
  assert.throws(() => checkServer('http://example.com'), /https/);
  assert.throws(() => checkServer('https://u:p@example.com'), /credentials/);
  assert.equal(checkServer('https://ntfy.example.com/'), 'https://ntfy.example.com');
  const topic = n.view().topic;
  assert.notEqual(n.update({ newTopic: true }).topic, topic);
});
