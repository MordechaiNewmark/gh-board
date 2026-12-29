// Email and password users: people the owner adds by email. There is no open sign-up and no mail is sent: the owner
// gets a one-time link and passes it on, and the person chooses a password with it.
//
// A password user is `{ id: "p-<random>", login: <email> }`, a kind of its own beside GitHub numbers and Google `g-<sub>`.
// Nothing is matched by email with those. They are members, except the one record the owner makes for themself
// (setOwner): the only place `owner: true` is ever written.
//
// What is kept, on your own computer in a file (mode 0600) and hosted in one Redis hash, sealed like the vault's entries:
//   <id>       the person: id, email, owner, createdAt. Written once (the owner's own record: again, under the lock).
//   h:<id>     the scrypt hash of their password, with its salt and parameters
//   off:<id>   present while they are disabled
//   seen:<id>  when they last signed in
//   l:<id>     the hash of their one current link
// Every change is one field, so two servers changing different things about one person never undo each other, and
// removing someone is a single command. Nothing is cached: each request reads the stored copy.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { TRIES } from './session.mjs';

export const PASSWORD_ID = /^p-[0-9a-f]{24}$/;
export const isPasswordUser = (user) => typeof user?.id === 'string' && PASSWORD_ID.test(user.id);
export const MIN = 12;
export const MAX = 200;
export const LINK_S = 72 * 3600;
// Twice the per-address limit, and an address over its own limit stops counting here: one address can never lock a
// person out. Several can, for a quarter of an hour at a time; guesses at one account stay under 2,000 a day.
export const ACCOUNT_TRIES = 2 * TRIES;
const MAX_USERS = 500;
const COST = { N: 32768, r: 8, p: 3 }; // OWASP's scrypt setting with the least memory (32 MB)

const sha = (v) => createHash('sha256').update(String(v)).digest('hex');
/** An error whose text is ours and whose status is not 500. */
export const say = (http, message) => Object.assign(new Error(message), { http });

/** Lower case and plain ASCII, or '' when it is not an address. */
export const cleanEmail = (v) => {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return s.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_{|}~-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) ? s : '';
};
/** The password as it is hashed (one Unicode form, so every keyboard types the same thing), or null when it cannot be one. */
const clean = (v) => (typeof v === 'string' && v.length > 0 && v.length <= 2 * MAX ? v.normalize('NFKC') : null);
/** '' when it may be used as a new password, else what to tell the person. */
export const checkPassword = (v) => {
  const n = clean(v) === null ? 0 : [...clean(v)].length;
  return n >= MIN && n <= MAX ? '' : `Use a password of ${MIN} to ${MAX} characters.`;
};

// scrypt holds 32 MB while it runs: two at a time, the rest wait their turn.
let running = 0; const waiting = [];
async function derive(password, salt, { N, r, p }) {
  if (running >= 2) await new Promise((go) => waiting.push(go)); else running += 1;
  try { return await new Promise((ok, no) => scrypt(password, salt, 32, { N, r, p, maxmem: 256 * N * r }, (e, k) => (e ? no(e) : ok(k)))); }
  finally { const next = waiting.shift(); if (next) next(); else running -= 1; }
}
const pow2 = (n) => Number.isInteger(n) && n >= 2 && (n & (n - 1)) === 0;
// Stored parameters are used as stored, within bounds: an altered entry must not make the server work for minutes.
const sane = (h) => pow2(h?.N) && h.N <= 2 ** 17 && Number.isInteger(h.r) && h.r >= 1 && h.r <= 16 && Number.isInteger(h.p) && h.p >= 1 && h.p <= 8 && typeof h.s === 'string' && typeof h.h === 'string';

/* -------------------------------- stores -------------------------------- */

const DAMAGED = 'The saved users could not be read, so nobody can sign in with a password. Restore .password-users.json in the data folder, or delete it to start again.';

/**
 * On your own computer: one file, read for every question (so nothing stale is served) and written whole to a temporary file first.
 * The people added for GitHub sign-in (github-users.mjs) are kept the same way, in a file of their own: `damaged` is what to say when it cannot be read.
 */
export function fileUsers(file, now = Date.now, damaged = DAMAGED) {
  const read = () => {
    let text = null;
    try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw new Error(damaged); }
    let d = { fields: {}, links: {} };
    // A file that is there but unreadable is not "no users": that would let an invitation reuse a taken address.
    if (text !== null) { try { d = JSON.parse(text); } catch { d = null; } }
    if (!d || typeof d.fields !== 'object' || !d.fields || typeof d.links !== 'object' || !d.links) throw new Error(damaged);
    return { fields: new Map(Object.entries(d.fields)), links: new Map(Object.entries(d.links)) };
  };
  const write = ({ fields, links }) => {
    for (const [k, r] of links) if (!(r?.x > now())) links.delete(k);
    writeFileSync(`${file}.tmp`, JSON.stringify({ fields: Object.fromEntries(fields), links: Object.fromEntries(links) }), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  // Each change reads, changes and writes without a pause in between, so two requests cannot interleave.
  const change = (fn) => { const d = read(); const out = fn(d); if (out.changed) write(d); return out.value; };
  const link = (d, k) => { const r = d.links.get(k); return r?.x > now() ? r.v : null; };
  let queue = Promise.resolve();
  return {
    fields: async (names) => { const { fields } = read(); return names.map((n) => fields.get(n) ?? null); },
    all: async () => read().fields,
    put: async (name, value) => change((d) => { d.fields.set(name, String(value)); return { changed: true }; }),
    /** Write a field only if it is not there yet: true when this call made it. */
    putNew: async (name, value) => change((d) => { if (d.fields.has(name)) return { value: false }; d.fields.set(name, String(value)); return { changed: true, value: true }; }),
    size: async () => read().fields.size,
    drop: async (names) => change((d) => ({ changed: names.filter((n) => d.fields.delete(n)).length > 0 })),
    linkSet: async (k, v, ttl) => change((d) => { d.links.set(k, { v: String(v), x: now() + ttl * 1000 }); return { changed: true }; }),
    linkGet: async (k) => link(read(), k),
    linkTake: async (k) => change((d) => { const value = link(d, k); return { value, changed: d.links.delete(k) }; }),
    linkDel: async (k) => change((d) => ({ changed: d.links.delete(k) })),
    lock: (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; },
  };
}

/** Hosted: every instance reads and changes the same hash. `command` runs one Redis command; `name` keeps one kind of people apart from another. */
export function redisUsers(command, name = 'pw') {
  const H = `gh-board:${name}:users`;
  const L = (k) => `gh-board:${name}:link:${k}`;
  const LOCK = `gh-board:${name}:lock`;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  return {
    fields: async (names) => (await command(['HMGET', H, ...names])) || names.map(() => null),
    all: async () => {
      const got = (await command(['HGETALL', H])) || [];
      if (!Array.isArray(got)) return new Map(Object.entries(got));
      const m = new Map(); for (let i = 0; i + 1 < got.length; i += 2) m.set(got[i], got[i + 1]);
      return m;
    },
    put: async (name, value) => { await command(['HSET', H, name, String(value)]); },
    putNew: async (name, value) => Number(await command(['HSETNX', H, name, String(value)])) === 1, // of two servers at once, one makes it
    size: async () => Number(await command(['HLEN', H])) || 0,
    drop: async (names) => { if (names.length) await command(['HDEL', H, ...names]); },
    linkSet: async (k, v, ttl) => { await command(['SET', L(k), String(v), 'EX', String(ttl)]); },
    linkGet: async (k) => command(['GET', L(k)]),
    linkTake: async (k) => command(['GETDEL', L(k)]), // one of two simultaneous requests gets it
    linkDel: async (k) => { await command(['DEL', L(k)]); },
    /** Adding people is checked against everyone already there, so only one server does it at a time. */
    lock: async (fn) => {
      const mine = randomBytes(16).toString('hex');
      let held = false;
      for (let i = 0; i < 20 && !held; i++) { held = (await command(['SET', LOCK, mine, 'NX', 'EX', '20'])) === 'OK'; if (!held) await sleep(250); }
      if (!held) throw say(409, 'Someone else is changing the users right now. Try again in a moment.');
      try { return await fn(); }
      finally { try { if ((await command(['GET', LOCK])) === mine) await command(['DEL', LOCK]); } catch { /* it expires by itself */ } }
    },
  };
}

/* --------------------------------- users -------------------------------- */

/**
 * @param {{ store: ReturnType<typeof fileUsers>, seal?: (v: object) => string, open?: (v: string) => any,
 *   limiter: { tried: (name: string) => Promise<number>, forgive: (name: string) => Promise<void> },
 *   available?: boolean, reason?: string, now?: () => number, cost?: { N: number, r: number, p: number } }} o
 * `seal`/`open` are the vault's when hosted; `open` gives null for an entry it cannot read. `cost` exists for tests.
 */
export function createPasswords({ store, seal = JSON.stringify, open = (v) => { try { return JSON.parse(v); } catch { return null; } }, limiter, available = true, reason = '', now = Date.now, cost = COST }) {
  const need = () => { if (!available) throw new Error(reason || 'Users cannot be saved here.'); };
  const iso = (ms) => (Number.isFinite(Number(ms)) && Number(ms) > 0 ? new Date(Number(ms)).toISOString() : null);
  const dummy = randomBytes(16);

  // Each entry says what it is and whose, inside the sealed text: one moved to another person's field reads as nothing.
  const person = (v, id) => {
    const r = v && PASSWORD_ID.test(id) ? open(v) : null;
    return r && r.t === 'user' && r.id === id && cleanEmail(r.email) === r.email ? { id, email: r.email, owner: r.owner === true, createdAt: Number(r.createdAt) || 0 } : null;
  };
  const hashOf = (v, id) => { const r = v ? open(v) : null; return r && r.t === 'hash' && r.id === id && sane(r) ? r : null; };
  const linkOf = (v) => { const r = v ? open(v) : null; return r && r.t === 'link' && PASSWORD_ID.test(String(r.id)) && Number(r.x) > now() ? r : null; };
  const people = (all) => [...all].map(([f, v]) => person(v, f)).filter(Boolean);
  const view = (u, all) => ({ id: u.id, email: u.email, status: all.has(`off:${u.id}`) ? 'disabled' : hashOf(all.get(`h:${u.id}`), u.id) ? 'active' : 'invited', createdAt: iso(u.createdAt), lastSignInAt: iso(all.get(`seen:${u.id}`)) });
  const own = (id) => [id, `h:${id}`, `off:${id}`, `seen:${id}`, `l:${id}`];

  async function hashNew(id, password) {
    const salt = randomBytes(16);
    return seal({ t: 'hash', id, ...cost, s: salt.toString('base64url'), h: (await derive(clean(password), salt, cost)).toString('base64url') });
  }
  /** Does the password match? Without a hash to compare with, the same work is done against nothing, so the time taken says nothing. */
  async function matches(hash, password) {
    const given = clean(password);
    if (!hash || given === null) { await derive(given ?? '', dummy, cost); return false; }
    const want = Buffer.from(hash.h, 'base64url');
    const got = await derive(given, Buffer.from(hash.s, 'base64url'), hash);
    return want.length === got.length && timingSafeEqual(want, got);
  }
  /** After a change to someone's fields: if they were removed meanwhile, take the change back. False when they are gone. */
  async function settle(id) {
    if ((await store.fields([id]))[0]) return true;
    await store.drop(own(id).slice(1));
    return false;
  }
  const checkId = (id) => { if (typeof id !== 'string' || !PASSWORD_ID.test(id)) throw say(400, 'That is not one of the people added here.'); return id; };
  /** Someone the owner manages: never the owner's own record. */
  async function member(id) {
    const [u] = await store.fields([checkId(id)]);
    const user = person(u, id);
    if (!user || user.owner) throw say(400, 'That person is no longer here.');
    return user;
  }

  /** A new link for them; the one before stops working. Only its hash is kept. */
  async function issue(id) {
    const token = randomBytes(32).toString('base64url');
    const h = sha(token);
    const x = now() + LINK_S * 1000;
    const [old] = await store.fields([`l:${id}`]);
    await store.linkSet(h, seal({ t: 'link', id, x }), LINK_S);
    await store.put(`l:${id}`, h);
    if (old && old !== h) await store.linkDel(old);
    if (!(await settle(id))) { await store.linkDel(h); throw say(400, 'That person is no longer here.'); }
    return { token, expiresAt: iso(x) };
  }
  async function endLink(id) {
    const [old] = await store.fields([`l:${id}`]);
    await store.drop([`l:${id}`]);
    if (old) await store.linkDel(old);
  }

  /** Who a link is for, without using it up. null when it does not work (any more). */
  async function peek(token) {
    if (!available || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const h = sha(token);
    const link = linkOf(await store.linkGet(h));
    return link ? linked(link, h) : null;
  }
  async function linked(link, h) {
    const [u, off, current] = await store.fields([link.id, `off:${link.id}`, `l:${link.id}`]);
    const user = person(u, link.id);
    return user && !user.owner && !off && current === h ? user : null;
  }

  return {
    available, reason,
    /** What a password session is tied to: '' (none is valid) where users cannot be kept. */
    sessionSecret: available ? 'password-users:v1' : '',
    peek,

    /** The person behind a session: they exist, have a password and are not disabled. Asked on every request; throws when the store cannot answer. */
    async active(id) {
      if (!available || typeof id !== 'string' || !PASSWORD_ID.test(id)) return null;
      const [u, off, h] = await store.fields([id, `off:${id}`, `h:${id}`]);
      const user = person(u, id);
      return user && !off && hashOf(h, id) ? user : null;
    },

    /** { user } on success, { locked: true } after too many tries, {} for anything else: which of the reasons is never said. */
    async signIn(email, password, address) {
      if (!available) return {};
      const mail = cleanEmail(email);
      // Both are counted before anything is looked up, so parallel guesses cannot slip past, and for any address typed,
      // so a limit says nothing about who exists. A success does not clear the address: it would also clear guesses at others.
      if ((await limiter.tried(`pw-address:${address}`)) > TRIES) return { locked: true };
      const account = `pw-account:${mail || String(email ?? '').slice(0, 320).toLowerCase()}`;
      if ((await limiter.tried(account)) > ACCOUNT_TRIES) return { locked: true };
      const all = await store.all();
      const found = mail ? people(all).filter((u) => u.email === mail) : [];
      const user = found.length === 1 ? found[0] : null; // two with one address cannot be told apart: neither
      const hash = user && !all.has(`off:${user.id}`) ? hashOf(all.get(`h:${user.id}`), user.id) : null;
      if (!(await matches(hash, password))) return {};
      await limiter.forgive(account);
      await store.put(`seen:${user.id}`, String(now()));
      if (!(await settle(user.id))) return {};
      return { user: { id: user.id, login: user.email } };
    },

    /** For the owner: everyone added, and the owner's own email login. */
    async list() {
      need();
      const all = await store.all();
      const everyone = people(all);
      const me = everyone.find((u) => u.owner);
      return { me: me ? { email: me.email } : null, users: everyone.filter((u) => !u.owner).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map((u) => view(u, all)) };
    },

    async invite(email) {
      need();
      const mail = cleanEmail(email);
      if (!mail) throw say(400, 'Enter an email address, like name@example.com.');
      return store.lock(async () => {
        const all = await store.all();
        const everyone = people(all);
        if (everyone.some((u) => u.email === mail)) throw say(400, 'Someone with that email address is already here.');
        if (everyone.length >= MAX_USERS) throw say(400, `This board keeps up to ${MAX_USERS} people. Remove someone first.`);
        const id = `p-${randomBytes(12).toString('hex')}`;
        const createdAt = now();
        await store.put(id, seal({ t: 'user', id, email: mail, createdAt }));
        return { user: { id, email: mail, status: 'invited', createdAt: iso(createdAt), lastSignInAt: null }, ...(await issue(id)) };
      });
    },

    /** Invite again, or reset a password: the old password works until the link is used. */
    async newLink(id) {
      need();
      const user = await member(id);
      if ((await store.fields([`off:${id}`]))[0]) throw say(400, 'Turn this person back on first.');
      return issue(user.id);
    },

    /** Set the password with a link. { user } once, { expired: true } for a link that does not work (any more). */
    async useLink(token, password) {
      need();
      const problem = checkPassword(password);
      if (problem) throw say(400, problem);
      const before = await peek(token);
      if (!before) return { expired: true }; // nothing is hashed for a link that is not one
      const fresh = await hashNew(before.id, password);
      const h = sha(token);
      const link = linkOf(await store.linkTake(h));
      const user = link && link.id === before.id ? await linked(link, h) : null;
      if (!user) return { expired: true };
      await store.put(`h:${user.id}`, fresh);
      await store.put(`seen:${user.id}`, String(now()));
      if (!(await settle(user.id))) return { expired: true };
      return { user: { id: user.id, login: user.email } };
    },

    async setDisabled(id, disabled) {
      need();
      if (typeof disabled !== 'boolean') throw say(400, 'Say whether to turn this person off or on.');
      const user = await member(id);
      if (disabled) { await store.put(`off:${id}`, seal({ t: 'off', id })); await endLink(id); } else await store.drop([`off:${id}`]);
      if (!(await settle(id))) throw say(400, 'That person is no longer here.');
      return view(user, await store.all());
    },

    /** The record, password and link of one person. Works again for someone already gone, so a removal that stopped half way can be finished. */
    async remove(id) {
      need();
      const [u, old] = await store.fields([checkId(id), `l:${id}`]);
      if (person(u, id)?.owner) throw say(400, 'That is your own login. Remove it under your own email and password.');
      await store.drop(own(id));
      if (old) await store.linkDel(old);
    },

    /** The owner's own email and password: the one record that is not a member. Returns { id, email }. */
    async setOwner(email, password) {
      need();
      const mail = cleanEmail(email);
      if (!mail) throw say(400, 'Enter an email address, like name@example.com.');
      const problem = checkPassword(password);
      if (problem) throw say(400, problem);
      return store.lock(async () => {
        const everyone = people(await store.all());
        if (everyone.some((u) => !u.owner && u.email === mail)) throw say(400, 'Someone with that email address is already here.');
        const mine = everyone.filter((u) => u.owner);
        const id = mine[0]?.id || `p-${randomBytes(12).toString('hex')}`;
        const fresh = await hashNew(id, password);
        await store.put(id, seal({ t: 'user', id, email: mail, owner: true, createdAt: mine[0]?.createdAt || now() }));
        await store.put(`h:${id}`, fresh);
        for (const extra of mine.slice(1)) await store.drop(own(extra.id)); // there is one
        return { id, email: mail };
      });
    },
    /** Ids of what was removed. */
    async removeOwner() {
      need();
      const mine = people(await store.all()).filter((u) => u.owner);
      for (const u of mine) { await store.drop(own(u.id)); }
      return mine.map((u) => u.id);
    },

    /** Someone changing their own password: the current one is asked for, and tries are limited like sign-in. */
    async change(id, current, next) {
      need();
      checkId(id);
      const problem = checkPassword(next);
      if (problem) throw say(400, problem);
      if ((await limiter.tried(`pw-change:${id}`)) > TRIES) throw say(429, 'Too many attempts. Try again in 15 minutes.');
      const [u, off, h] = await store.fields([id, `off:${id}`, `h:${id}`]);
      const hash = person(u, id) && !off ? hashOf(h, id) : null;
      if (!(await matches(hash, current))) throw say(400, 'That is not your current password.');
      await store.put(`h:${id}`, await hashNew(id, next));
      if (!(await settle(id))) throw say(400, 'Sign in again.');
      await limiter.forgive(`pw-change:${id}`);
    },
  };
}
