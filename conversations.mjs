// Saved chats. The server writes them, not the browser: the user's message when it arrives, the reply every few
// seconds and once more when it ends, so closing the tab keeps what had arrived. On your own computer a chat is a file
// in .conversations/; on the hosted board it is an encrypted database entry (vault.mjs). Each user has their own store.
import { mkdir, readFile, rename, rm, writeFile, readdir } from 'node:fs/promises';
import { BIND_OWNER_ENTRIES } from './vault.mjs';
import { join } from 'node:path';

export const MAX_BYTES = 900_000; // the hosted database refuses requests much over 1 MB
const TITLE = 80;

export const checkId = (id) => {
  if (typeof id !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new Error('That is not a conversation.');
  return id;
};
export const cleanTitle = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE);
const metaOf = ({ id, repo, title, createdAt, updatedAt }) => ({ id, repo, title, createdAt, updatedAt });

/* -------------------------------- stores -------------------------------- */

/** Which chats to drop, oldest first, so that at most `max` stay and, with `maxBytes`, no more than that in all. Never `keep`. */
const overflow = (metas, keep, max, maxBytes) => {
  let n = metas.length; let total = metas.reduce((sum, m) => sum + (Number(m.bytes) || 0), 0);
  const out = [];
  for (const m of [...metas].sort((a, b) => a.updatedAt - b.updatedAt)) {
    if (n <= max && (!maxBytes || total <= maxBytes)) break;
    if (m.id === keep) continue;
    out.push(m); n -= 1; total -= Number(m.bytes) || 0;
  }
  return out;
};

/** Chats as files. Writes run one after another, each to a temporary file first. `max` drops the oldest beyond it, and `maxBytes` the oldest beyond that size in all. */
export function fileConversations(dir, { max = Infinity, maxBytes = 0 } = {}) {
  const INDEX = join(dir, 'index.json');
  const file = (id) => join(dir, `${checkId(id)}.json`);
  let index = null; // id -> meta
  let queue = Promise.resolve();
  const serial = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };
  const write = async (path, value) => { const text = JSON.stringify(value); await writeFile(`${path}.tmp`, text, { mode: 0o600 }); await rename(`${path}.tmp`, path); return Buffer.byteLength(text); };
  async function load() {
    if (index) return index;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try { return (index = new Map(Object.entries(JSON.parse(await readFile(INDEX, 'utf8'))))); } catch { /* missing or damaged: rebuild it */ }
    const found = new Map();
    for (const name of await readdir(dir)) {
      if (!name.endsWith('.json') || name === 'index.json') continue;
      try { const r = JSON.parse(await readFile(join(dir, name), 'utf8')); found.set(checkId(r.id), metaOf(r)); } catch { /* not a chat */ }
    }
    return (index = found);
  }
  const saveIndex = () => write(INDEX, Object.fromEntries(index));
  return {
    list: () => serial(async () => [...(await load()).values()]),
    get: async (id) => { try { return JSON.parse(await readFile(file(id), 'utf8')); } catch (e) { if (e.code === 'ENOENT' || e instanceof SyntaxError) return null; throw e; } },
    put: (r) => serial(async () => {
      await load();
      const bytes = await write(file(r.id), r);
      index.set(r.id, maxBytes ? { ...metaOf(r), bytes } : metaOf(r));
      for (const o of overflow([...index.values()], r.id, max, maxBytes)) { index.delete(o.id); await rm(file(o.id), { force: true }); }
      await saveIndex();
    }),
    del: (id) => serial(async () => { await load(); await rm(file(id), { force: true }); if (index.delete(id)) await saveIndex(); }),
  };
}

/**
 * Chats in the hosted board's database. The index is a hash, so two servers saving different chats never clash.
 * With `maxBytes` (members) each index entry carries the size of its chat, and `room` drops the oldest chats beyond
 * `max` or beyond that size in all; it is asked once per message, so saving a reply as it grows costs two commands.
 */
export function vaultConversations(vault, user, { max = 1000, maxBytes = 0 } = {}) {
  const who = user ? `u:${user}` : 'owner';
  const row = (id) => `gh-board:chat:${who}:${checkId(id)}`;
  const INDEX = `gh-board:chats:${who}`;
  // Each sealed value is bound to its own place (vault.mjs): a chat to its row, an index entry to its field. The owner's
  // chats are read in both forms and, for now, written unbound; a member's are never accepted unbound.
  const legacy = { legacy: !user };
  const sealAt = (value, place) => (user || BIND_OWNER_ENTRIES ? vault.seal(value, place) : vault.seal(value)); // the owner's stay unbound for now (vault.mjs)
  const at = (id) => `${INDEX}#${id}`;
  const list = async () => {
    if (!vault.configured) return [];
    const flat = (await vault.command(['HGETALL', INDEX])) || [];
    const pairs = Array.isArray(flat) ? flat.reduce((out, v, i) => (i % 2 ? out : [...out, [v, flat[i + 1]]]), []) : Object.entries(flat);
    return pairs.map(([id, v]) => { const m = vault.open(v, at(id), legacy); return m && m.id === id ? m : null; }).filter(Boolean);
  };
  const del = async (id) => { vault.needDb(); await vault.command(['DEL', row(id)]); await vault.command(['HDEL', INDEX, id]); };
  const rest = new Map(); // chat id -> bytes the person's other chats took when room was last made for it
  return {
    list, del,
    /** Every chat of this user (they were removed). The ids come from the index, so an entry that cannot be opened goes too. */
    clear: async () => {
      vault.needDb();
      const ids = ((await vault.command(['HKEYS', INDEX])) || []).filter((id) => /^[A-Za-z0-9-]{8,64}$/.test(id));
      for (let i = 0; i < ids.length; i += 50) await vault.command(['DEL', ...ids.slice(i, i + 50).map(row)]);
      await vault.command(['DEL', INDEX]);
    },
    get: async (id) => { if (!vault.configured) return null; const v = await vault.command(['GET', row(id)]); const r = v ? vault.open(v, row(id), legacy) : null; return r && r.id === id ? r : null; },
    /** Before a message is saved to chat `id`: make room for it. Only where a size limit is set. */
    ...(maxBytes > 0 && { room: async (id) => {
      vault.needDb();
      const metas = await list();
      const there = metas.some((m) => m.id === id);
      const gone = overflow(metas, id, there ? max : max - 1, maxBytes);
      for (const o of gone) await del(o.id);
      // What the other chats take, for `put`: it looks again only when this chat grew past what was left.
      rest.set(id, metas.filter((m) => m.id !== id && !gone.includes(m)).reduce((n, m) => n + (m.bytes || 0), 0));
    } }),
    put: async (r) => {
      vault.needDb();
      if (maxBytes > 0) {
        const sealed = sealAt(r, row(r.id));
        await vault.command(['SET', row(r.id), sealed]);
        await vault.command(['HSET', INDEX, r.id, sealAt({ ...metaOf(r), bytes: sealed.length }, at(r.id))]);
        if (!rest.has(r.id) || rest.get(r.id) + sealed.length > maxBytes) {
          const metas = await list();
          const gone = overflow(metas, r.id, max, maxBytes);
          for (const o of gone) await del(o.id);
          rest.set(r.id, metas.filter((m) => m.id !== r.id && !gone.includes(m)).reduce((n, m) => n + (m.bytes || 0), 0));
        }
        return;
      }
      const added = !(await vault.command(['EXISTS', row(r.id)]));
      await vault.command(['SET', row(r.id), sealAt(r, row(r.id))]);
      await vault.command(['HSET', INDEX, r.id, sealAt(metaOf(r), at(r.id))]);
      if (added && Number(await vault.command(['HLEN', INDEX])) > max) {
        const old = (await list()).sort((a, b) => a.updatedAt - b.updatedAt)[0];
        if (old && old.id !== r.id) await del(old.id);
      }
    },
  };
}

/* ------------------------------- recording ------------------------------ */

/** Add one server event to a reply's parts: the same rules as the browser's reader in web/src/chat/runtime.tsx. */
export function applyEvent(parts, ev) {
  const tools = parts.filter((p) => p.type === 'tool-call');
  const addText = (text, sep) => {
    const tail = parts[parts.length - 1];
    if (tail?.type === 'text') tail.text += sep + text; else parts.push({ type: 'text', text });
  };
  if (ev.type === 'text') addText(String(ev.text ?? ''), '\n\n');
  else if (ev.type === 'delta') addText(String(ev.text ?? ''), '');
  else if (ev.type === 'tool') parts.push({ type: 'tool-call', id: String(ev.id || `tool-${tools.length + 1}`), name: ev.name, args: ev.input ?? {} });
  else if (ev.type === 'tool_result') { const t = tools.find((p) => p.id === ev.id); if (t) { t.result = ev.isError ? 'Failed' : 'Done'; if (ev.isError) t.isError = true; } }
  else if (ev.type === 'approval') {
    const t = tools.find((p) => p.id === ev.toolUseId) ?? tools.reverse().find((p) => p.name === ev.tool && p.result === undefined && !p.approval);
    if (t) t.approval = { id: ev.id, state: ev.blocked ? 'blocked' : 'pending', input: ev.input };
  } else if (ev.type === 'created') {
    // The issues a create call made, kept with the chat so its receipt still names them when it is opened again.
    const t = tools.reverse().find((p) => p.name === ev.tool && !p.created) ?? tools.find((p) => /^create_issue/.test(p.name) && !p.created);
    if (t && Array.isArray(ev.issues)) t.created = ev.issues.slice(0, 200);
  } else if (ev.type === 'file') { const t = tools.reverse().find((p) => p.name === 'generate_file' && !p.file); if (t) t.file = { name: ev.name, size: ev.size }; }
  else if (ev.type === 'error' || (ev.type === 'done' && ev.error)) addText(`Error: ${ev.error}`, '\n\n');
  else return false;
  return true;
}

/** Newest messages that fit; a chat always starts with one of the user's. */
export function trim(messages, max = MAX_BYTES) {
  let from = messages.length; let total = 0;
  while (from > 0) {
    total += Buffer.byteLength(JSON.stringify(messages[from - 1]));
    if (total > max && from < messages.length) break;
    from -= 1;
  }
  while (from > 0 && from < messages.length && messages[from].role !== 'user') from += 1;
  return from ? messages.slice(from) : messages;
}

/**
 * What stays of a saved chat when a new message arrives. `turns` are the ids of the user's earlier messages as the
 * browser shows them, so an edited or retried message replaces the turns it replaced on screen.
 */
export function keepTurns(messages, turns) {
  if (!Array.isArray(turns)) return messages;
  for (let i = turns.length - 1; i >= 0; i--) {
    const at = messages.findIndex((m) => m.role === 'user' && m.id === turns[i]);
    if (at < 0) continue;
    const next = messages.findIndex((m, k) => k > at && m.role === 'user');
    return next < 0 ? messages : messages.slice(0, next);
  }
  return [];
}

export function createConversations({ now = Date.now, everyMs = 3000 } = {}) {
  const live = new Map(); // "<owner>:<id>" -> recorder

  /** Start recording one turn. Never throws for a storage problem: `onProblem` is told, and the chat goes on. */
  async function record(store, owner, { id, repo, message, files, messageId, turns, claude }, onProblem = () => {}) {
    const key = `${owner}:${checkId(id)}`;
    await live.get(key)?.end();
    let rec; let told = false;
    const problem = (e) => { if (!told) { told = true; onProblem(String(e?.message || e)); } };
    try { await store.room?.(id); rec = await store.get(id); } catch (e) { problem(e); return { event() {}, end: async () => {}, approve() {} }; }
    const at = now();
    if (rec && rec.repo !== repo) rec = null; // a chat belongs to one repo; the id was reused
    rec ||= { id, repo, title: cleanTitle(message) || cleanTitle(files?.[0]?.name) || 'New chat', createdAt: at, messages: [] };
    const parts = [];
    rec.messages = [...keepTurns(rec.messages, turns), {
      id: String(messageId || at).slice(0, 80), role: 'user', text: String(message ?? ''), claude: !!claude, at,
      ...(files?.length && { files: files.map((f) => ({ name: String(f.name || 'file').slice(0, 200), type: String(f.type || '').slice(0, 100) })) }),
    }, { role: 'assistant', parts, at }];
    let closed = false; let timer = null; let saving = Promise.resolve();
    const save = () => {
      saving = saving.then(async () => {
        rec.updatedAt = now();
        // A rename can happen while the reply is still coming.
        const title = self.title; if (title) rec.title = title;
        await store.put({ ...rec, messages: trim(rec.messages) });
      }).catch(problem);
      return saving;
    };
    const self = {
      title: '',
      event(ev) {
        if (closed) return;
        if (ev.type === 'session') rec.sessionId = ev.sessionId;
        else if (!applyEvent(parts, ev)) return;
        timer ||= setTimeout(() => { timer = null; void save(); }, everyMs);
        timer.unref?.();
      },
      approve(approvalId, ok, note) { const t = parts.find((p) => p.approval?.id === approvalId); if (t) { t.approval.state = ok ? 'approved' : 'rejected'; if (!ok && note) t.approval.note = String(note).slice(0, 2000); } },
      async end() {
        if (closed) return saving;
        closed = true; clearTimeout(timer);
        for (const p of parts) if (p.type === 'tool-call' && p.result === undefined) p.result = 'Stopped';
        if (live.get(key) === self) live.delete(key);
        return save();
      },
      drop() { closed = true; clearTimeout(timer); live.delete(key); return saving; },
    };
    live.set(key, self);
    await save();
    return self;
  }

  return {
    record,
    list: async (store) => (await store.list()).sort((a, b) => b.updatedAt - a.updatedAt),
    async read(store, id) { const r = await store.get(checkId(id)); if (!r) throw new Error('That conversation no longer exists.'); return r; },
    async rename(store, owner, id, title) {
      const t = cleanTitle(title);
      if (!t) throw new Error('Type a name first.');
      const r = await store.get(checkId(id));
      if (!r) throw new Error('That conversation no longer exists.');
      const running = live.get(`${owner}:${id}`);
      if (running) running.title = t;
      await store.put({ ...r, title: t });
      return metaOf({ ...r, title: t });
    },
    async remove(store, owner, id) { await live.get(`${owner}:${checkId(id)}`)?.drop(); await store.del(id); return { ok: true }; },
    /** Stop saving the chats of someone who was removed: a reply still arriving must not write them back. */
    async forget(owner) { for (const [k, r] of [...live]) if (k.startsWith(`${owner}:`)) await r.drop(); },
    approved(owner, approvalId, ok, note = '') { for (const [k, r] of live) if (k.startsWith(`${owner}:`)) r.approve(approvalId, ok, note); },
  };
}
