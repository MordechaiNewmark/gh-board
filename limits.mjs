// Limits for members, so one person cannot run up the owner's bill or crowd the others out. Never for the owner.
//
// Counted in the store every server shares (hosted: Redis; on your own computer the one process keeps them in memory),
// so more instances do not mean more allowance. A count is a fixed window: one key per person and window, named by the
// window's number, so a key that outlives its window is never read again. Each counted request is one INCR, and one
// EXPIRE more for the first of a window. A running chat holds one of a few places, each a key that expires by itself
// if the server holding it dies. When the store cannot answer, the caller refuses: an outage opens nothing.
import { randomBytes } from 'node:crypto';
import { say } from './passwords.mjs';

export const DEFAULTS = {
  requestsPerMinute: 120, // every request of a member, pages and files included
  chatsPerHour: 60, // chat messages sent
  runningChats: 2, // replies being written at once
  storageMb: 5, // saved chats, all together; the oldest go first
  chatBody: 4_000_000, // bytes of one chat message, attachments included
  body: 256_000, // bytes of any other request
  signInsPerAddress: 20, // GitHub sign-ins from one address per SIGNIN_WINDOW_S, whoever they are
  computerCalls: 180, // calls a minute from a member's paired computer: it asks once a second while its person is at the board, and answers
};
export const SIGNIN_WINDOW_S = 15 * 60;
const LEASE_S = 150; // how long a running chat's place lasts without being renewed
const RENEW_MS = 60_000;

const VARS = { computerCalls: 'MEMBER_COMPUTER_CALLS_PER_MINUTE', signInsPerAddress: 'GITHUB_SIGNINS_PER_ADDRESS', requestsPerMinute: 'MEMBER_REQUESTS_PER_MINUTE', chatsPerHour: 'MEMBER_CHATS_PER_HOUR', runningChats: 'MEMBER_RUNNING_CHATS', storageMb: 'MEMBER_STORAGE_MB' };
/** The limits in force: the defaults, changed by the variables above. A value that is not a whole number of 1 or more is ignored, with a warning. */
export function readLimits(env = process.env, warn = console.warn) {
  const out = { ...DEFAULTS };
  for (const [k, name] of Object.entries(VARS)) {
    const v = String(env[name] ?? '').trim();
    if (!v) continue;
    if (/^\d{1,7}$/.test(v) && Number(v) >= 1) out[k] = Number(v);
    else warn(`${name}: "${v.slice(0, 20)}" is not a whole number of 1 or more, so ${DEFAULTS[k]} is used.`);
  }
  return out;
}

/** "in 40 seconds", "in 12 minutes": when to try again, in the words a person would use. */
export const wait = (seconds) => {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 90) return `in ${s} second${s === 1 ? '' : 's'}`;
  const m = Math.ceil(s / 60);
  return `in ${m} minutes`;
};
const tooMany = (message, seconds) => Object.assign(say(429, message), { retryAfter: Math.max(1, Math.ceil(seconds)) });

/* -------------------------------- stores -------------------------------- */

/** One process: counts and places in memory. They start again with the server, as its chats do. */
export function memoryCounters(now = Date.now) {
  const rows = new Map(); // key -> { v, x }
  const live = (k) => { const r = rows.get(k); if (r && r.x <= now()) { rows.delete(k); return null; } return r || null; };
  const sweep = () => { if (rows.size > 5000) for (const k of [...rows.keys()]) live(k); };
  return {
    hit: async (k, ttl) => { const r = live(k) || { v: 0, x: now() + ttl * 1000 }; r.v += 1; rows.set(k, r); sweep(); return r.v; },
    take: async (k, v, ttl) => { if (live(k)) return false; rows.set(k, { v, x: now() + ttl * 1000 }); return true; },
    renew: async (k, ttl) => { const r = live(k); if (r) r.x = now() + ttl * 1000; },
    give: async (k) => { rows.delete(k); },
  };
}

/** Hosted: every instance counts in the same database. `command` runs one Redis command and throws when it cannot. */
export const redisCounters = (command) => {
  // A count is made with its expiry in one command (SET 0 EX NX) and only then added to, so no key can be left without
  // one whatever fails in between. The keys this process has made are remembered, so the making is not repeated: a
  // key is named by its window and is not added to after it. One command a count, two for the first of a window here.
  let made = new Set();
  return {
  hit: async (k, ttl) => {
    if (!made.has(k)) {
      await command(['SET', k, '0', 'EX', String(ttl), 'NX']);
      if (made.size > 20_000) made = new Set();
      made.add(k);
    }
    const n = Number(await command(['INCR', k]));
    if (!Number.isFinite(n) || n < 1) throw new Error('The database gave no count.');
    return n;
  },
  take: async (k, v, ttl) => (await command(['SET', k, v, 'NX', 'EX', String(ttl)])) === 'OK',
  renew: async (k, ttl) => { await command(['EXPIRE', k, String(ttl)]); },
  give: async (k) => { await command(['DEL', k]); },
  };
};

/* -------------------------------- limits -------------------------------- */

/**
 * @param {{ counters: ReturnType<typeof memoryCounters>, limits?: typeof DEFAULTS, now?: () => number }} o
 * Every method throws an error with `http: 429` and `retryAfter` (seconds) when the limit is reached, and whatever the
 * store threw when it could not count: the caller must then refuse the request.
 */
export function createLimits({ counters, limits = DEFAULTS, now = Date.now }) {
  const K = (...p) => ['gh-board', 'rl', ...p].join(':');
  /** Add one to this window's count. Resolves to the seconds left in the window. */
  async function count(name, id, windowS, max, message) {
    const t = Math.floor(now() / 1000);
    const left = windowS - (t % windowS);
    const n = await counters.hit(K(name, id, Math.floor(t / windowS)), windowS + 5);
    if (n > max) throw tooMany(message(left), left);
    return left;
  }

  return {
    limits,
    /** One request of a member. */
    request: (id) => count('req', id, 60, limits.requestsPerMinute, (s) => `Too many requests: this board takes ${limits.requestsPerMinute} a minute from one person. Try again ${wait(s)}.`),
    /** One call of a member's paired computer. */
    computer: (id) => count('pc', id, 60, limits.computerCalls, (s) => `This computer is asking too often. It will try again ${wait(s)}.`),
    /** One chat message of a member. */
    message: (id) => count('chat', id, 3600, limits.chatsPerHour, (s) => `You have sent ${limits.chatsPerHour} chat messages this hour, the most this board takes from one person. Try again ${wait(s)}.`),
    /** One GitHub sign-in from an address (given already scrambled). */
    signIn: (address) => count('in', address, SIGNIN_WINDOW_S, limits.signInsPerAddress, (s) => `Too many sign-ins from your network. Try again ${wait(s)}.`),
    /**
     * A place for one running chat of a member. Resolves to { end } and keeps the place while the chat runs; `end` gives
     * it back. With every place taken it throws 429.
     */
    async startChat(id) {
      const mine = randomBytes(12).toString('hex');
      let key = '';
      for (let i = 0; i < limits.runningChats && !key; i++) if (await counters.take(K('run', id, i), mine, LEASE_S)) key = K('run', id, i);
      if (!key) {
        const n = limits.runningChats;
        throw tooMany(`${n === 1 ? 'A chat of yours is' : `${n} of your chats are`} already being answered, the most this board runs for one person at once. Wait for ${n === 1 ? 'it' : 'one'} to finish, or stop it, then send again.`, 30);
      }
      const timer = setInterval(() => { counters.renew(key, LEASE_S).catch(() => {}); }, RENEW_MS);
      timer.unref?.();
      let done = false;
      return { end: async () => { if (done) return; done = true; clearInterval(timer); try { await counters.give(key); } catch { /* it expires by itself */ } } };
    },
  };
}
