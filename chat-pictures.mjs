// Pictures in the chat: a screenshot the person marked and sent with a message ("make this bigger").
//
// The browser re-encodes every picture before it leaves (that drops the camera's location data) and keeps it small.
// Nothing here trusts that: the bytes are looked at, not the name or the type the request states; what is kept has its
// descriptive data taken out again; and a picture is kept for the person who sent it alone, in their own folder (your
// own computer) or their own sealed database entries (hosted), counted in their storage limit with their chats, and
// gone with the chat it belongs to and with their account.
//
// GitHub has no public way to upload a picture to an issue. So a picture stays with the saved chat, and the issue
// describes it in words. Only when the person presses for it, and confirms, is the picture committed to that
// repository on a branch of its own (`board-attachments`, holding pictures and nothing else) and shown in a comment.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const PICTURE_MAX = 450_000; // bytes of one kept picture: sealed, it must fit one database request
export const SEND_MAX = 4_000_000; // bytes of a picture a model is given
export const PER_MESSAGE = 4; // pictures in one message
export const KEPT = { owner: 200, member: 40 }; // pictures one person keeps; the oldest go first
export const BRANCH = 'board-attachments';
const KINDS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const say = (http, message) => Object.assign(new Error(message), { http });

/** What the bytes are: one of the four kinds a model takes, or ''. Never the name, never the stated type. */
export function sniff(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return '';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (/^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 'image/gif';
  return '';
}

const looksLikePicture = (f) => /^image\//i.test(String(f?.type || '')) || /\.(png|jpe?g|webp|gif|heic|heif|bmp|tiff?|avif)$/i.test(String(f?.name || ''));

/**
 * The files of one message, checked before anything is done with them. A file that says it is a picture must be one
 * (PNG, JPEG, WebP or GIF by its bytes) and small enough for a model; its type becomes what the bytes say.
 * Returns '' or the plain sentence to show. Changes `files` in place (the type only).
 */
export function checkPictures(files) {
  let n = 0;
  for (const f of Array.isArray(files) ? files : []) {
    if (!f || typeof f !== 'object') continue;
    const buf = Buffer.from(String(f.b64 || ''), 'base64');
    const kind = sniff(buf);
    if (!kind && !looksLikePicture(f)) continue; // not a picture and does not say it is one: the older rules for files apply
    const name = String(f.name || 'The picture').slice(0, 80);
    if (!kind) return `${name} is not a picture this board can read. Use a PNG, JPEG, WebP or GIF.`;
    if (buf.length > SEND_MAX) return `${name} is too large to send (${(buf.length / 1e6).toFixed(1)} MB). Pictures can be up to ${SEND_MAX / 1e6} MB.`;
    f.type = kind;
    if (++n > PER_MESSAGE) return `That is more than ${PER_MESSAGE} pictures in one message. Send the rest in the next one.`;
  }
  return '';
}

/* ------------------------- descriptive data, taken out ------------------------- */

/** A JPEG without its EXIF, XMP, IPTC and comment segments (where a camera writes the place and time). */
function cleanJpeg(buf) {
  const out = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length && buf[i] === 0xff) {
    const marker = buf[i + 1];
    if (marker === 0xda) break; // the picture itself starts here: the rest is copied as it is
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) return null;
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe || (marker >= 0xe3 && marker <= 0xef && marker !== 0xee);
    if (!drop) out.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  if (i >= buf.length || buf[i] !== 0xff) return null;
  out.push(buf.subarray(i));
  return Buffer.concat(out);
}
/** A PNG with only the chunks that make the picture. */
function cleanPng(buf) {
  const KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT']);
  const out = [buf.subarray(0, 8)];
  let i = 8; let ended = false;
  while (i + 12 <= buf.length && !ended) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString('latin1', i + 4, i + 8);
    if (i + 12 + len > buf.length) return null;
    if (KEEP.has(type)) out.push(buf.subarray(i, i + 12 + len));
    ended = type === 'IEND';
    i += 12 + len;
  }
  return ended ? Buffer.concat(out) : null;
}
/** The picture as it may be kept: PNG or JPEG, without descriptive data. null for anything else, or a file that is not sound. */
export function cleanPicture(buf) {
  const type = sniff(buf);
  const clean = type === 'image/jpeg' ? cleanJpeg(buf) : type === 'image/png' ? cleanPng(buf) : null;
  return clean ? { type, buf: clean } : null;
}

/* -------------------------------- stores -------------------------------- */

const ID = /^[a-f0-9]{24}$/;
export const checkPictureId = (id) => { if (typeof id !== 'string' || !ID.test(id)) throw say(400, 'That is not a picture.'); return id; };
const CHAT = /^[A-Za-z0-9-]{8,64}$/;
const metaOf = (m) => ({ id: m.id, chat: String(m.chat || ''), message: String(m.message || '').slice(0, 80), name: String(m.name || 'picture').slice(0, 120), type: m.type, bytes: Number(m.bytes) || 0, at: Number(m.at) || 0 });
const okMeta = (m) => !!m && ID.test(m.id) && !!KINDS[m.type];

/** One person's pictures as files in their own folder: `<id>.bin` beside an index. Writes run one after another. */
export function filePictures(dir) {
  const INDEX = join(dir, 'index.json');
  let index = null; let queue = Promise.resolve();
  const serial = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };
  const load = async () => {
    if (index) return index;
    try { index = new Map(Object.entries(JSON.parse(await readFile(INDEX, 'utf8'))).filter(([, m]) => okMeta(m))); } catch { index = new Map(); }
    return index;
  };
  const save = async () => { await mkdir(dir, { recursive: true, mode: 0o700 }); await writeFile(`${INDEX}.tmp`, JSON.stringify(Object.fromEntries(index)), { mode: 0o600 }); await rename(`${INDEX}.tmp`, INDEX); };
  const file = (id) => join(dir, `${checkPictureId(id)}.bin`);
  return {
    list: () => serial(async () => [...(await load()).values()].map(metaOf)),
    get: (id) => serial(async () => { const m = (await load()).get(checkPictureId(id)); if (!m) return null; try { return { ...metaOf(m), buf: await readFile(file(id)) }; } catch { return null; } }),
    put: (meta, buf) => serial(async () => { await load(); await mkdir(dir, { recursive: true, mode: 0o700 }); await writeFile(file(meta.id), buf, { mode: 0o600 }); index.set(meta.id, metaOf({ ...meta, bytes: buf.length })); await save(); return buf.length; }),
    del: (ids) => serial(async () => { await load(); let any = false; for (const id of ids) { if (!index.delete(id)) continue; any = true; await rm(file(id), { force: true }); } if (any) await save(); }),
    clear: () => serial(async () => { index = new Map(); await rm(dir, { recursive: true, force: true }); }),
  };
}

/**
 * One person's pictures in the hosted board's database: a hash of what there is, and a row per picture. Every value is
 * sealed and bound to its own place (vault.mjs), so one copied to another person's entries opens as nothing there.
 * Never read unbound. `bytes` is what the sealed row takes, as for chats.
 */
export function vaultPictures(vault, user) {
  const who = user ? `u:${user}` : 'owner';
  const INDEX = `gh-board:pics:${who}`;
  const row = (id) => `gh-board:pic:${who}:${checkPictureId(id)}`;
  const at = (id) => `${INDEX}#${id}`;
  const list = async () => {
    if (!vault.configured) return [];
    const flat = (await vault.command(['HGETALL', INDEX])) || [];
    const pairs = Array.isArray(flat) ? flat.reduce((out, v, i) => (i % 2 ? out : [...out, [v, flat[i + 1]]]), []) : Object.entries(flat);
    return pairs.map(([id, v]) => { const m = ID.test(id) ? vault.open(v, at(id)) : null; return okMeta(m) && m.id === id ? metaOf(m) : null; }).filter(Boolean);
  };
  return {
    list,
    async get(id) {
      if (!vault.configured) return null;
      const [m] = (await vault.command(['HMGET', INDEX, checkPictureId(id)])) || [];
      const meta = m ? vault.open(m, at(id)) : null;
      if (!okMeta(meta) || meta.id !== id) return null;
      const v = await vault.command(['GET', row(id)]);
      const r = v ? vault.open(v, row(id)) : null;
      return r && r.id === id && typeof r.b64 === 'string' ? { ...metaOf(meta), buf: Buffer.from(r.b64, 'base64') } : null;
    },
    async put(meta, buf) {
      vault.needDb();
      const sealed = vault.seal({ id: meta.id, b64: buf.toString('base64') }, row(meta.id));
      await vault.command(['SET', row(meta.id), sealed]);
      await vault.command(['HSET', INDEX, meta.id, vault.seal(metaOf({ ...meta, bytes: sealed.length }), at(meta.id))]);
      return sealed.length;
    },
    async del(ids) { vault.needDb(); const mine = ids.filter((id) => ID.test(id)); if (!mine.length) return; await vault.command(['DEL', ...mine.map(row)]); await vault.command(['HDEL', INDEX, ...mine]); },
    /** Every picture of this person (they were removed). The ids come from the hash, so one that cannot be opened goes too. */
    async clear() {
      vault.needDb();
      const ids = ((await vault.command(['HKEYS', INDEX])) || []).filter((id) => ID.test(id));
      for (let i = 0; i < ids.length; i += 50) await vault.command(['DEL', ...ids.slice(i, i + 50).map(row)]);
      await vault.command(['DEL', INDEX]);
    },
  };
}

/* ------------------------------- keeping ------------------------------- */

/** Which pictures go, oldest first, so that at most `max` stay and no more than `room` bytes in all. Never one of `keep`. */
function overflow(metas, keep, max, room) {
  let n = metas.length; let total = metas.reduce((sum, m) => sum + m.bytes, 0);
  const out = [];
  for (const m of [...metas].sort((a, b) => a.at - b.at)) {
    if (n <= max && total <= room) break;
    if (keep.has(m.id)) continue;
    out.push(m.id); n -= 1; total -= m.bytes;
  }
  return out;
}

/**
 * Make what one person keeps fit: pictures of chats that are gone are dropped, then the oldest beyond `max` or beyond
 * the room their chats leave (`limit` bytes for chats and pictures together; 0 = no such limit).
 * `chats` is their saved chats as listed: [{ id, bytes }].
 */
export async function fitPictures(store, { chats, max, limit = 0, keep = new Set() }) {
  const metas = await store.list();
  if (!metas.length) return { kept: 0, bytes: 0 };
  const there = new Set(chats.map((c) => c.id));
  const orphans = metas.filter((m) => !there.has(m.chat) && !keep.has(m.id)).map((m) => m.id);
  const rest = metas.filter((m) => !orphans.includes(m.id));
  const room = limit > 0 ? Math.max(0, limit - chats.reduce((n, c) => n + (Number(c.bytes) || 0), 0)) : Infinity;
  const gone = [...orphans, ...overflow(rest, keep, max, room)];
  if (gone.length) await store.del(gone);
  const left = rest.filter((m) => !gone.includes(m.id));
  return { kept: left.length, bytes: left.reduce((n, m) => n + m.bytes, 0) };
}

/**
 * Keep the pictures of one message with its chat. Only PNG and JPEG, as this board's own page sends them, each within
 * PICTURE_MAX and without descriptive data. Resolves to { kept: [{ id, name }], skipped: [{ name, why }] }; a picture
 * that is not kept still went to the model.
 */
export async function keepPictures(store, { chat, message, files, chats, max, limit = 0, now = Date.now }) {
  const kept = []; const skipped = [];
  if (!CHAT.test(String(chat || ''))) return { kept, skipped };
  for (const f of Array.isArray(files) ? files : []) {
    const raw = Buffer.from(String(f?.b64 || ''), 'base64');
    if (!sniff(raw)) continue;
    const name = String(f.name || 'picture').slice(0, 120);
    const clean = cleanPicture(raw);
    if (!clean) { skipped.push({ name, why: 'Only PNG and JPEG pictures are kept with a chat.' }); continue; }
    if (clean.buf.length > PICTURE_MAX) { skipped.push({ name, why: `It is larger than ${Math.round(PICTURE_MAX / 1000)} KB.` }); continue; }
    const meta = { id: randomBytes(12).toString('hex'), chat, message: String(message || ''), name, type: clean.type, at: now() + kept.length };
    await store.put(meta, clean.buf);
    kept.push({ id: meta.id, name });
  }
  if (kept.length) {
    // The chat this message belongs to is being saved right now and may not be listed yet: it is there.
    const all = chats.some((c) => c.id === chat) ? chats : [...chats, { id: chat, bytes: 0 }];
    await fitPictures(store, { chats: all, max, limit });
    // With no room left even for these, they are not kept either: said, not hidden.
    const still = new Set((await store.list()).map((m) => m.id));
    for (const k of [...kept]) if (!still.has(k.id)) { kept.splice(kept.indexOf(k), 1); skipped.push({ name: k.name, why: 'Your saved chats and pictures have reached your storage limit.' }); }
  }
  return { kept, skipped };
}

/* --------------------------- which models see pictures --------------------------- */

const SEES = /gpt-4o|gpt-4\.1|gpt-4\.5|gpt-4-turbo|gpt-5|chatgpt-4o|\bo[134](-|$)|claude|gemini|gemma-?3|llava|bakllava|vision|pixtral|qwen[\w.-]*vl|qvq|minicpm-v|moondream|llama-?3\.2-(11|90)b|llama-?4|internvl|phi-?[34][\w.-]*(vision|multimodal)|grok-[\w.-]*vision|grok-4|mistral-(small|medium)-(3|2\d{3}|latest)|nova-(lite|pro|premier)/i;
const BLIND = /gpt-3\.5|o1-mini|o1-preview|o3-mini|text-|embed|whisper|tts|deepseek|codestral|llama-?3\.[13]|llama-?2|mixtral|qwen[\w.-]*coder|command-r|gemma-?2|phi-?[23](?![\w.-]*(vision|multimodal))/i;
/**
 * Can this model be given a picture? 'yes', 'no', or 'unknown' (a model this board has no word on).
 * Claude and Gemini always can. A name is all there is to go by for the rest.
 */
export function seesPictures(kind, model) {
  if (kind === 'claude-agent-sdk' || kind === 'gemini') return 'yes';
  const m = String(model || '');
  if (!m) return 'unknown';
  if (BLIND.test(m)) return 'no';
  if (SEES.test(m)) return 'yes';
  return 'unknown';
}
export const BLIND_MESSAGE = (label, model) => `${label}${model ? ` (${model})` : ''} cannot look at pictures. Pick a model that can (Claude, GPT-4o or newer, or Gemini), or remove the picture and describe it in words.`;

/* ------------------------- the picture in the issue ------------------------- */

const repoOk = (repo) => { if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '') || String(repo).split('/').some((p) => p === '.' || p === '..')) throw say(400, 'repo must be "owner/name"'); return repo; };

/**
 * Put a kept picture into an issue: commit it to the repository's `board-attachments` branch and show it in a comment.
 * The branch is made with no history and holds pictures only, so it starts no workflow and is never mistaken for code.
 * Refused without `confirm: true`; in a public repository refused again without `public: true`, with the reason.
 * `gh` is the person's own GitHub client for that repository.
 */
export async function attachPicture({ gh, repo, number, picture, confirm, publicOk, login = '' }) {
  repoOk(repo);
  const n = Number(number);
  if (!Number.isSafeInteger(n) || n < 1) throw say(400, 'Issue number must be a positive whole number.');
  if (confirm !== true) throw say(400, 'Confirmation required: this saves the picture in the repository.');
  const info = await gh(`/repos/${repo}`);
  const isPublic = info?.private === false || info?.visibility === 'public';
  if (isPublic && publicOk !== true) throw Object.assign(say(409, `${repo} is public: anyone on the internet could see this picture, and it stays in the repository's history. Confirm that to go on.`), { public: true });
  const ext = KINDS[picture.type];
  const path = `issue-${n}/${picture.id}.${ext}`;
  const content = picture.buf.toString('base64');
  const message = `Add a picture to #${n}`;
  const have = await gh(`/repos/${repo}/git/ref/heads/${BRANCH}`).then((r) => !!r?.object?.sha, (e) => { if (/GitHub 404\b/.test(String(e?.message))) return false; throw e; });
  if (have) await gh(`/repos/${repo}/contents/${path}`, { method: 'PUT', body: { message, content, branch: BRANCH } });
  else {
    const blob = await gh(`/repos/${repo}/git/blobs`, { method: 'POST', body: { content, encoding: 'base64' } });
    const tree = await gh(`/repos/${repo}/git/trees`, { method: 'POST', body: { tree: [{ path, mode: '100644', type: 'blob', sha: blob.sha }] } });
    const commit = await gh(`/repos/${repo}/git/commits`, { method: 'POST', body: { message, tree: tree.sha, parents: [] } });
    await gh(`/repos/${repo}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${BRANCH}`, sha: commit.sha } });
  }
  const site = String(info?.html_url || `https://github.com/${repo}`).replace(/\/+$/, '');
  const url = `${site}/blob/${BRANCH}/${path}?raw=true`;
  const comment = await gh(`/repos/${repo}/issues/${n}/comments`, { method: 'POST', body: { body: `![Marked screenshot](${url})\n\n_Added from the gh-board chat${login ? ` by @${login}` : ''}. The file is on the branch \`${BRANCH}\`._` } });
  return { ok: true, repo, number: n, url, branch: BRANCH, path, public: isPublic, comment: comment?.html_url || '' };
}
