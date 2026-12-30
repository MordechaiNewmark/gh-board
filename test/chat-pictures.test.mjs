// Pictures in the chat: checked by their bytes, kept for the person who sent them alone and inside their storage
// limit, never served to anyone else, gone with the chat and with the account, and written to GitHub only on a
// confirmed press. Unit tests first, then the real handler on the hosted board with the owner and two members.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sniff, checkPictures, cleanPicture, filePictures, keepPictures, fitPictures, seesPictures, attachPicture, PICTURE_MAX, PER_MESSAGE } from '../chat-pictures.mjs';
import { boot } from './open-harness.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const seg = (marker, body) => { const b = Buffer.from(body, 'latin1'); const h = Buffer.alloc(4); h[0] = 0xff; h[1] = marker; h.writeUInt16BE(b.length + 2, 2); return Buffer.concat([h, b]); };
/** A JPEG in shape (not a real picture): JFIF, a camera's EXIF with a place in it, a comment, then `fill` bytes of scan. */
const jpeg = (fill = 20, mark = 'x') => Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'), seg(0xe1, 'Exif\0\0GPS-SECRET-52.37N-4.89E'), seg(0xfe, 'COMMENT-SECRET'), seg(0xdb, 'Q'.repeat(65)), seg(0xda, '\0'.repeat(10)), Buffer.from(mark.repeat(fill), 'latin1'), Buffer.from([0xff, 0xd9])]);
const chunk = (type, data) => { const b = Buffer.from(data, 'latin1'); const h = Buffer.alloc(8); h.writeUInt32BE(b.length, 0); h.write(type, 4, 'latin1'); return Buffer.concat([h, b, Buffer.alloc(4)]); };
const pngWithText = Buffer.concat([PNG.subarray(0, 33), chunk('tEXt', 'Location\0PNG-SECRET-PLACE'), chunk('eXIf', 'EXIF-SECRET'), PNG.subarray(33)]);
const file = (name, buf, type) => ({ name, type, b64: buf.toString('base64') });
const J = JSON.stringify;

test('a picture is known by its bytes, never by its name or stated type', () => {
  assert.equal(sniff(PNG), 'image/png'); assert.equal(sniff(jpeg()), 'image/jpeg');
  assert.equal(sniff(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1')), 'image/webp'); assert.equal(sniff(Buffer.from('GIF89a\0\0\0\0\0\0', 'latin1')), 'image/gif');
  for (const bad of ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', '<html><script>alert(1)</script>', 'MZ\x90\0binary-program-bytes', '']) assert.equal(sniff(Buffer.from(bad, 'latin1')), '');
  const lying = [file('shot.png', Buffer.from('<script>alert(1)</script>'), 'image/png')];
  assert.match(checkPictures(lying), /shot\.png is not a picture this board can read/);
  assert.match(checkPictures([file('photo.heic', Buffer.from('ftypheic-not-readable-here'), '')]), /not a picture/, 'a name that says picture is held to it');
  const wrongType = [file('a.jpg', PNG, 'image/jpeg')];
  assert.equal(checkPictures(wrongType), ''); assert.equal(wrongType[0].type, 'image/png', 'the type becomes what the bytes say');
  const notes = [file('notes.txt', Buffer.from('hello'), 'text/plain')];
  assert.equal(checkPictures(notes), '', 'other files are left to the older rules'); assert.equal(notes[0].type, 'text/plain');
  assert.match(checkPictures(Array.from({ length: PER_MESSAGE + 1 }, (_, i) => file(`p${i}.png`, PNG, 'image/png'))), /more than 4 pictures/);
  assert.match(checkPictures([file('big.jpg', jpeg(4_100_000), 'image/jpeg')]), /too large to send/);
});

test('what is kept has the camera\'s place, time and comments taken out, and still is the picture', () => {
  const j = cleanPicture(jpeg(40));
  assert.equal(j.type, 'image/jpeg');
  assert.ok(!j.buf.includes('GPS-SECRET') && !j.buf.includes('COMMENT-SECRET') && !j.buf.includes('Exif'));
  assert.ok(j.buf.includes('JFIF') && j.buf.includes('x'.repeat(40)) && j.buf.subarray(-2).equals(Buffer.from([0xff, 0xd9])), 'the picture itself is untouched');
  const p = cleanPicture(pngWithText);
  assert.ok(!p.buf.includes('PNG-SECRET') && !p.buf.includes('EXIF-SECRET'));
  assert.ok(p.buf.equals(PNG), 'exactly the picture without the added chunks');
  assert.equal(cleanPicture(Buffer.from('GIF89a\0\0\0\0\0\0', 'latin1')), null, 'only PNG and JPEG are kept');
  assert.equal(cleanPicture(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]), Buffer.alloc(8)])), null, 'a broken file is not kept');
});

test('keeping: within the size of one picture, the count, and the room the chats leave; the oldest go first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ghb-pics-'));
  try {
    const store = filePictures(join(dir, 'p'));
    let t = 1000; const now = () => (t += 1000);
    const chats = [{ id: 'chat-0000001', bytes: 600 }];
    const one = await keepPictures(store, { chat: 'chat-0000001', message: 'm1', files: [file('a.jpg', jpeg(300), 'image/jpeg'), file('n.txt', Buffer.from('x'), 'text/plain'), file('g.gif', Buffer.from('GIF89a\0\0\0\0\0\0', 'latin1'), 'image/gif'), file('huge.jpg', jpeg(PICTURE_MAX + 10), 'image/jpeg')], chats, max: 3, limit: 0, now });
    assert.deepEqual(one.kept.map((k) => k.name), ['a.jpg']);
    assert.deepEqual(one.skipped.map((s) => s.name), ['g.gif', 'huge.jpg']);
    const got = await store.get(one.kept[0].id);
    assert.ok(got.buf.length > 300 && !got.buf.includes('GPS-SECRET'));
    assert.deepEqual([got.chat, got.message, got.type], ['chat-0000001', 'm1', 'image/jpeg']);
    // The count: the fourth pushes the first out.
    for (const n of ['b', 'c', 'd']) await keepPictures(store, { chat: 'chat-0000001', message: n, files: [file(`${n}.jpg`, jpeg(300), 'image/jpeg')], chats, max: 3, limit: 0, now });
    assert.deepEqual((await store.list()).map((m) => m.name).sort(), ['b.jpg', 'c.jpg', 'd.jpg']);
    assert.equal(await store.get(one.kept[0].id), null);
    // The room: chats and pictures together stay inside the limit.
    const each = (await store.list())[0].bytes;
    await fitPictures(store, { chats, max: 3, limit: 600 + each * 2 + 10 });
    assert.deepEqual((await store.list()).map((m) => m.name).sort(), ['c.jpg', 'd.jpg']);
    // A chat that grew takes the room of the oldest picture; a picture with no room at all is not kept, and that is said.
    await fitPictures(store, { chats: [{ id: 'chat-0000001', bytes: 600 + each }], max: 3, limit: 600 + each * 2 + 10 });
    assert.deepEqual((await store.list()).map((m) => m.name), ['d.jpg']);
    const none = await keepPictures(store, { chat: 'chat-0000001', message: 'e', files: [file('e.jpg', jpeg(300), 'image/jpeg')], chats: [{ id: 'chat-0000001', bytes: 5000 }], max: 3, limit: 5000, now });
    assert.deepEqual(none.kept, []); assert.match(none.skipped[0].why, /storage limit/);
    assert.deepEqual(await store.list(), []);
    // Pictures of a chat that is gone go at the next look.
    await keepPictures(store, { chat: 'chat-0000002', message: 'f', files: [file('f.png', pngWithText, 'image/png')], chats: [], max: 3, limit: 0, now });
    assert.equal((await store.list()).length, 1);
    await fitPictures(store, { chats: [{ id: 'chat-0000001', bytes: 1 }], max: 3 });
    assert.deepEqual(await store.list(), []);
    await assert.rejects(() => store.get('../../etc/passwd'), /not a picture/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('which models can be given a picture', () => {
  for (const [kind, model] of [['claude-agent-sdk', ''], ['gemini', 'gemini-2.5-flash'], ['openai', 'gpt-5.1'], ['openai', 'gpt-4o-mini'], ['openai-compatible', 'openai/gpt-5-mini'], ['openai-compatible', 'llava:13b'], ['openai-compatible', 'anthropic/claude-sonnet-5']]) assert.equal(seesPictures(kind, model), 'yes', model);
  for (const m of ['gpt-3.5-turbo', 'o3-mini', 'llama-3.3-70b-versatile', 'qwen2.5-coder:14b', 'deepseek-chat']) assert.equal(seesPictures('openai-compatible', m), 'no', m);
  for (const m of ['', 'my-own-model', 'tinymodel:latest']) assert.equal(seesPictures('openai-compatible', m), 'unknown', m);
});

test('attaching to an issue: only with a confirmation, a second one for a public repository, on a branch of its own', async () => {
  const calls = []; let branch = false;
  const gh = (isPrivate) => async (path, o = {}) => {
    calls.push(`${o.method || 'GET'} ${path}`);
    if (path === '/repos/o/r') return { private: isPrivate, html_url: 'https://github.com/o/r' };
    if (path.includes('/git/ref/')) { if (!branch) throw new Error('GitHub 404 Not Found'); return { object: { sha: 'abc' } }; }
    if (path.endsWith('/git/commits')) { assert.deepEqual(o.body.parents, [], 'a branch with no history: it holds pictures only'); return { sha: 'c1' }; }
    if (path.endsWith('/git/refs')) { branch = true; assert.equal(o.body.ref, 'refs/heads/board-attachments'); }
    if (path.endsWith('/comments')) { assert.match(o.body.body, /^!\[Marked screenshot\]\(https:\/\/github\.com\/o\/r\/blob\/board-attachments\/issue-7\/aaaaaaaaaaaaaaaaaaaaaaaa\.png\?raw=true\)/); return { html_url: 'https://github.com/o/r/issues/7#c1' }; }
    return { sha: 's' };
  };
  const picture = { id: 'a'.repeat(24), type: 'image/png', buf: PNG };
  await assert.rejects(() => attachPicture({ gh: gh(true), repo: 'o/r', number: 7, picture }), /Confirmation required/);
  await assert.rejects(() => attachPicture({ gh: gh(true), repo: 'o/r', number: 7, picture, confirm: 'yes' }), /Confirmation required/);
  assert.deepEqual(calls, [], 'nothing is asked of GitHub without it');
  await assert.rejects(() => attachPicture({ gh: gh(false), repo: 'o/r', number: 7, picture, confirm: true }), (e) => e.http === 409 && /public: anyone on the internet/.test(e.message));
  assert.ok(calls.every((c) => c.startsWith('GET ')), 'a public repository is only looked at until that is confirmed too');
  calls.length = 0;
  const out = await attachPicture({ gh: gh(false), repo: 'o/r', number: 7, picture, confirm: true, publicOk: true, login: 'bob' });
  assert.deepEqual([out.public, out.branch, out.path], [true, 'board-attachments', 'issue-7/aaaaaaaaaaaaaaaaaaaaaaaa.png']);
  assert.deepEqual(calls.filter((c) => !c.startsWith('GET ')).map((c) => c.split(' ')[1].split('/').slice(4).join('/')), ['git/blobs', 'git/trees', 'git/commits', 'git/refs', 'issues/7/comments']);
  calls.length = 0;
  await attachPicture({ gh: gh(true), repo: 'o/r', number: 7, picture, confirm: true });
  assert.ok(calls.includes('PUT /repos/o/r/contents/issue-7/aaaaaaaaaaaaaaaaaaaaaaaa.png'), 'once the branch is there, one commit onto it');
  for (const repo of ['../x', 'o/r/../../z', '']) await assert.rejects(() => attachPicture({ gh: gh(true), repo, number: 7, picture, confirm: true }), /owner\/name/);
  await assert.rejects(() => attachPicture({ gh: gh(true), repo: 'o/r', number: '7/../8', picture, confirm: true }), /positive whole number/);
});

/* --------------------------- on the hosted board -------------------------- */

const h = await boot({ GITHUB_SIGNUP: 'open', AI_GATEWAY_API_KEY: undefined, MEMBER_REQUESTS_PER_MINUTE: '100000', MEMBER_CHATS_PER_HOUR: '100000', GITHUB_SIGNINS_PER_ADDRESS: '100000', MEMBER_STORAGE_MB: '1' });
const { send, signIn, owner, mock, llmLog, chat, db, keys } = h;
test.after(() => h.close());
let bob, dave; let first;
const userParts = (r) => { const m = (r.body?.messages || []).filter((x) => x.role === 'user').at(-1); return Array.isArray(m?.content) ? m.content : [{ type: 'text', text: String(m?.content ?? '') }]; };
const listOf = async (cookie, id) => (await send(`/api/chat/pictures?chat=${id}`, { cookie })).json.pictures;

test('a marked picture goes to the model, and is kept sealed with the chat of the person who sent it', async () => {
  bob = (await signIn('bob')).session; dave = (await signIn('dave')).session;
  for (const [cookie, key] of [[bob, 'sk-BOB-OPENAI-KEY-000000000000b0b'], [dave, 'sk-DAVE-OPENAI-KEY-0000000000dave']]) assert.equal((await send('/api/providers/save', { cookie, body: { id: 'openai', apiKey: key } })).status, 200);
  const n = llmLog.length;
  const c = await chat(bob, { message: 'make this bigger [[script:hello]]', repo: 'bob/tool', provider: 'openai', model: 'gpt-5', chatId: 'bob-picture-chat-01', messageId: 'm-1', files: [file('shot.jpg', jpeg(2000), 'image/png')] }).done;
  const ev = c.events.find((e) => e.type === 'pictures');
  assert.ok(ev && ev.kept.length === 1 && ev.kept[0].name === 'shot.jpg' && /^[a-f0-9]{24}$/.test(ev.kept[0].id), J(c.events).slice(0, 400));
  first = ev.kept[0].id;
  const parts = userParts(llmLog[n]);
  assert.ok(parts.some((p) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/jpeg;base64,')), 'the model got the picture, with the type its bytes have');
  assert.equal(llmLog[n].auth, 'Bearer sk-BOB-OPENAI-KEY-000000000000b0b', 'on bob\'s own key');
  assert.deepEqual(keys('gh-board:pic'), [`gh-board:pic:u:2:${first}`, 'gh-board:pics:u:2']);
  assert.ok(!db.dump().includes('shot.jpg') && !db.dump().includes(jpeg(2000).toString('base64').slice(0, 60)), 'nothing of it in the clear');
  const got = await send(`/api/chat/picture?id=${first}`, { cookie: bob });
  assert.equal(got.status, 200);
  const buf = Buffer.from(got.json.b64, 'base64');
  assert.equal(got.json.type, 'image/jpeg');
  assert.ok(buf.includes('x'.repeat(2000)) && !buf.includes('GPS-SECRET') && !buf.includes('COMMENT-SECRET'), 'kept without the place the camera wrote');
  assert.deepEqual((await listOf(bob, 'bob-picture-chat-01')).map((p) => [p.id, p.name, p.message]), [[first, 'shot.jpg', 'm-1']]);
});

test('nobody else is served it: not another member, not the owner, not a stranger, not through another chat', async () => {
  for (const cookie of [dave, owner]) {
    const r = await send(`/api/chat/picture?id=${first}`, { cookie });
    assert.equal(r.status, 400); assert.equal(r.json.error, 'That picture is no longer kept.'); assert.ok(!r.text.includes('b64'));
    assert.deepEqual(await listOf(cookie, 'bob-picture-chat-01'), []);
    assert.equal((await send('/api/chat/picture/delete', { cookie, body: { id: first } })).status, 200, 'deleting what is not theirs deletes nothing');
  }
  assert.equal((await send(`/api/chat/picture?id=${first}`)).status, 401);
  assert.equal((await send(`/api/chat/pictures?chat=bob-picture-chat-01`)).status, 401);
  assert.equal((await send(`/api/chat/picture?id=${first}`, { cookie: bob })).status, 200, 'still bob\'s');
  assert.notEqual((await send('/api/chat/picture?id=../../state', { cookie: bob })).status, 200);
  // A sealed picture moved into another person's entries opens as nothing there.
  const index = db.raw().get('gh-board:pics:u:2').v;
  db.raw().set('gh-board:pics:u:4', { v: new Map(index), x: 0 }); db.raw().set(`gh-board:pic:u:4:${first}`, { ...db.raw().get(`gh-board:pic:u:2:${first}`) });
  assert.equal((await send(`/api/chat/picture?id=${first}`, { cookie: dave })).status, 400);
  assert.deepEqual(await listOf(dave, 'bob-picture-chat-01'), []);
  db.raw().delete('gh-board:pics:u:4'); db.raw().delete(`gh-board:pic:u:4:${first}`);
});

test('what says it is a picture and is not, and a model that cannot see, are refused before anything is sent', async () => {
  const n = llmLog.length; const stored = keys('gh-board:pic').length;
  const lie = await chat(bob, { message: 'look [[script:hello]]', repo: 'bob/tool', provider: 'openai', model: 'gpt-5', chatId: 'bob-picture-chat-02', files: [file('evil.png', Buffer.from('<svg onload=alert(1)>'), 'image/png')] }).done;
  assert.match(lie.events.find((e) => e.type === 'error').error, /evil\.png is not a picture this board can read\. Use a PNG, JPEG, WebP or GIF\./);
  const blind = await chat(bob, { message: 'look [[script:hello]]', repo: 'bob/tool', provider: 'openai', model: 'gpt-3.5-turbo', chatId: 'bob-picture-chat-02', files: [file('a.png', PNG, 'image/png')] }).done;
  assert.match(blind.events.find((e) => e.type === 'error').error, /gpt-3\.5-turbo\) cannot look at pictures\. Pick a model that can/);
  assert.equal(llmLog.length, n, 'no model was called');
  assert.equal(keys('gh-board:pic').length, stored, 'and nothing was kept');
  assert.equal((await send('/api/conversation?id=bob-picture-chat-02', { cookie: bob })).status, 500, 'nor was a chat saved for it');
  assert.deepEqual((await send('/api/chat/sees?provider=openai&model=gpt-3.5-turbo', { cookie: bob })).json, { sees: 'no' });
  assert.deepEqual((await send('/api/chat/sees?provider=openai&model=gpt-5', { cookie: bob })).json, { sees: 'yes' });
  assert.deepEqual((await send('/api/chat/sees?provider=claude&model=', { cookie: bob })).json, { sees: 'yes' });
  // The same message without a picture goes to that model as before.
  await chat(bob, { message: 'hi [[script:hello]]', repo: 'bob/tool', provider: 'openai', model: 'gpt-3.5-turbo', chatId: 'bob-picture-chat-02' }).done;
  assert.equal(llmLog.length, n + 1);
});

test('pictures count in the person\'s storage limit with their chats: the oldest go first', async () => {
  // The limit here is 1 MB. Each picture takes about 0.4 MB sealed, so the third leaves no room for the first.
  const big = (mark) => jpeg(220_000, mark);
  const ids = [];
  for (const mark of ['p', 'q', 'r']) {
    const c = await chat(bob, { message: `bigger ${mark} [[script:hello]]`, repo: 'bob/tool', provider: 'openai', model: 'gpt-5', chatId: 'bob-picture-chat-03', messageId: `m-${mark}`, files: [file(`${mark}.jpg`, big(mark), 'image/jpeg')] }).done;
    const ev = c.events.find((e) => e.type === 'pictures');
    assert.equal(ev.kept.length, 1, J(ev));
    ids.push(ev.kept[0].id);
  }
  const rows = keys('gh-board:pic:u:2:');
  assert.ok(rows.length < 4 && !rows.includes(`gh-board:pic:u:2:${first}`), `the oldest went: ${rows.length} kept`);
  assert.ok(rows.includes(`gh-board:pic:u:2:${ids[2]}`), 'the newest is there');
  const chats = (await send('/api/conversations', { cookie: bob })).json.conversations;
  const total = rows.reduce((n, k) => n + String(db.raw().get(k).v).length, 0) + [...db.raw().get('gh-board:chats:u:2').v.keys()].reduce((n, id) => n + String(db.raw().get(`gh-board:chat:u:2:${id}`)?.v || '').length, 0);
  assert.ok(total <= 1_000_000, `chats and pictures together take ${total} bytes of the 1,000,000 allowed`);
  assert.ok(chats.length >= 2, 'no chat was dropped to make the room');
  assert.equal((await send(`/api/chat/picture?id=${first}`, { cookie: bob })).status, 400);
  // The owner has no such limit, and their pictures are their own.
  const mine = await chat(owner, { message: 'bigger [[script:hello]]', repo: 'alice/app', provider: 'openai', model: 'gpt-5', chatId: 'owner-picture-chat1', files: [file('o.png', pngWithText, 'image/png')] }).done;
  const kept = mine.events.find((e) => e.type === 'pictures').kept;
  assert.equal(kept.length, 1);
  assert.equal((await send(`/api/chat/picture?id=${kept[0].id}`, { cookie: bob })).status, 400, 'a member is not served the owner\'s');
  assert.ok(Buffer.from((await send(`/api/chat/picture?id=${kept[0].id}`, { cookie: owner })).json.b64, 'base64').equals(PNG));
  assert.deepEqual(keys('gh-board:pic:owner:'), [`gh-board:pic:owner:${kept[0].id}`]);
});

test('the picture reaches an issue only by a confirmed press, with the person\'s own token, and a public repository is said', async () => {
  const id = (await listOf(bob, 'bob-picture-chat-03')).at(-1).id;
  const before = mock.writes().length;
  for (const body of [{ id, repo: 'bob/tool', number: 1 }, { id, repo: 'bob/tool', number: 1, confirm: 'true' }]) {
    const r = await send('/api/chat/picture/attach', { cookie: bob, body });
    assert.equal(r.status, 400); assert.match(r.json.error, /Confirmation required/);
  }
  assert.equal((await send('/api/chat/picture/attach', { cookie: bob, body: { id, repo: 'bob/tool', number: 1, confirm: true }, origin: 'https://evil.example' })).status, 403, 'another site cannot press for them');
  // Someone else's picture cannot be attached, even to a repository of one's own.
  for (const cookie of [dave, owner]) assert.equal((await send('/api/chat/picture/attach', { cookie, body: { id, repo: 'alice/app', number: 1, confirm: true } })).json.error, 'That picture is no longer kept.');
  assert.equal(mock.writes().length, before, 'so far nothing was written to GitHub');
  const pub = await send('/api/chat/picture/attach', { cookie: bob, body: { id, repo: 'acme/api', number: 3, confirm: true } });
  assert.equal(pub.status, 409); assert.match(pub.json.error, /acme\/api is public: anyone on the internet could see this picture/);
  assert.equal(mock.writes().length, before);
  const ok = await send('/api/chat/picture/attach', { cookie: bob, body: { id, repo: 'bob/tool', number: 1, confirm: true } });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual([ok.json.public, ok.json.branch, ok.json.url], [false, 'board-attachments', `https://github.com/bob/tool/blob/board-attachments/issue-1/${id}.jpg?raw=true`]);
  const wrote = mock.writes().slice(before);
  assert.deepEqual(wrote.map((w) => `${w.method} ${w.path.replace('/repos/bob/tool', '')}`), ['POST /git/blobs', 'POST /git/trees', 'POST /git/commits', 'POST /git/refs', 'POST /issues/1/comments']);
  assert.ok(wrote.every((w) => w.login === 'bob'), 'all as bob');
  assert.ok(!Buffer.from(wrote[0].body.content, 'base64').includes('GPS-SECRET'));
  assert.match(wrote[4].body.body, new RegExp(`^!\\[Marked screenshot\\]\\(https://github\\.com/bob/tool/blob/board-attachments/issue-1/${id}\\.jpg\\?raw=true\\)\\n\\n_Added from the gh-board chat by @bob`));
  const again = await send('/api/chat/picture/attach', { cookie: bob, body: { id, repo: 'acme/api', number: 3, confirm: true, public: true } });
  assert.equal(again.status, 200); assert.equal(again.json.public, true);
  // The owner can only read shared/lib: GitHub's refusal comes back in plain words, with no token in it.
  const mineId = (await listOf(owner, 'owner-picture-chat1'))[0].id;
  const no = await send('/api/chat/picture/attach', { cookie: owner, body: { id: mineId, repo: 'shared/lib', number: 1, confirm: true } });
  assert.notEqual(no.status, 200); assert.doesNotMatch(no.text, /ghp_/);
});

test('deleting a chat takes its pictures; deleting the account takes everything, also from a reply still being written', async () => {
  assert.equal((await send('/api/conversation/delete', { cookie: bob, body: { id: 'bob-picture-chat-03' } })).status, 200);
  assert.deepEqual(await listOf(bob, 'bob-picture-chat-03'), []);
  assert.deepEqual(keys('gh-board:pic:u:2:'), []);
  // Dave sends a picture, and deletes his account while the reply is still coming.
  const slow = chat(dave, { message: 'bigger [[script:slow]]', repo: 'shared/lib', provider: 'openai', model: 'gpt-5', chatId: 'dave-picture-chat-1', files: [file('d.jpg', jpeg(500), 'image/jpeg')] });
  await slow.until((e) => e.type === 'pictures' && e.kept.length === 1);
  await slow.until((e) => e.type === 'delta');
  assert.equal(keys('gh-board:pic:u:4:').length, 1);
  assert.equal((await send('/api/account/delete', { cookie: dave, body: { confirm: 'dave' } })).status, 200);
  await slow.done;
  assert.deepEqual(keys(':u:4'), [], 'nothing of dave is left');
  assert.ok(keys('gh-board:pic:owner:').length === 1, 'the owner\'s is untouched');
});

test('the page may ask for the microphone for itself only, and the planner is told about pictures and spoken notes', async () => {
  const policy = (await h.send('/')).headers['permissions-policy'];
  assert.match(policy, /microphone=\(self\)/, 'the browser\'s speech recognition needs the microphone');
  assert.match(policy, /camera=\(\)/); assert.match(policy, /geolocation=\(\)/);
  const { plannerPrompt } = await import('../loop/planner-prompt.mjs');
  const text = plannerPrompt({ repo: 'shared/lib' });
  assert.match(text, /A marked screenshot was given in the gh-board chat/);
  assert.match(text, /Never write that a picture is attached/);
  assert.match(text, /<spoken_notes>/); assert.match(text, /Not clear/);
});
