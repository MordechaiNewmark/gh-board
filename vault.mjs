// Hosted board only: it has no durable disk, so the GitHub accounts and provider keys added in the UI are kept in a
// Redis database (Upstash over its REST API, as the Vercel Marketplace provides it). The database only ever holds
// ciphertext (AES-256-GCM, key derived from ACCESS_KEY), so changing ACCESS_KEY discards what was saved.
//
// A sealed value can be bound to the place it is stored in (`seal(value, place)`): the place is part of what the
// cipher checks, so a value copied to another entry, by someone who can write to the database but has no key, opens as
// nothing there. Bound values start with "v2."; values from before are not bound. One person's saved state and chats
// are bound to their own entries. A member's entry is never accepted unbound. The owner's own entry and chats are, for
// this release, still written unbound, and read in both forms: see BIND_OWNER_ENTRIES.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

const ENTRY = 'gh-board:state';
const SWAP = "if (redis.call('GET', KEYS[1]) or '') == ARGV[1] then redis.call('SET', KEYS[1], ARGV[2]) return 1 end return 0";

/**
 * Whether the OWNER's own state and chats are written bound to their place ("v2."). Off for the release that first
 * reads the bound form: the code before it cannot open a bound entry, shows it as empty and its next save would wipe
 * the owner's accounts and keys, which a rollback, or an old instance still running during a deploy, would do.
 * Turn it on in the release after, once no deployment of the older code can come back; that is also the moment to
 * stop accepting the unbound form for the owner's state (`legacy` in openState and in conversations.mjs), after one
 * save has rewritten it. Members' entries are bound and strict whatever this says.
 */
export const BIND_OWNER_ENTRIES = false;

export function createVault(secret, env = process.env) {
  const url = String(env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || '';
  // The database token is for this module only: no child process or error message gets it.
  for (const k of ['KV_REST_API_TOKEN', 'KV_REST_API_READ_ONLY_TOKEN', 'UPSTASH_REDIS_REST_TOKEN', 'KV_URL', 'REDIS_URL']) delete env[k];
  const configured = !!(url && token);
  const key = scryptSync(String(secret), 'gh-board vault v1', 32);

  const BOUND = 'v2.';
  /** `place`: where the value will be stored (the name of its entry). Given one, the value opens only there. */
  const seal = (value, place) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    if (place) cipher.setAAD(Buffer.from(`gh-board place v2\n${place}`));
    const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return (place ? BOUND : '') + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
  };
  /**
   * null when the entry was written under another key, has been altered, or is not where it was sealed for.
   * With a `place`, an unbound value from before is read only where `legacy` says so (the owner's own entries).
   */
  const open = (sealed, place, { legacy = false } = {}) => {
    try {
      const bound = String(sealed).startsWith(BOUND);
      if (bound ? !place : !!place && !legacy) return null;
      const raw = Buffer.from(bound ? String(sealed).slice(BOUND.length) : sealed, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 });
      if (bound) decipher.setAAD(Buffer.from(`gh-board place v2\n${place}`));
      decipher.setAuthTag(raw.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString());
    } catch { return null; }
  };
  const stateEntry = (user) => (user ? `${ENTRY}:u:${user}` : ENTRY);

  async function command(args) {
    let r;
    try {
      r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal: AbortSignal.timeout(8000) });
    } catch { throw new Error('The database could not be reached. Try again.'); }
    if (!r.ok) throw new Error(`The database refused the request (${r.status}). Check its connection in the Vercel project.`);
    return (await r.json()).result;
  }
  const needDb = () => { if (!configured) throw new Error('No database is connected, so this cannot be saved. In the Vercel project open Storage, add an Upstash Redis database, then redeploy.'); };

  return {
    configured, seal, open, needDb, command,
    /** One person's saved state, sealed for their own entry and opened only from it. The owner's entry from before the binding still opens. */
    sealState: (value, user) => (user || BIND_OWNER_ENTRIES ? seal(value, stateEntry(user)) : seal(value)),
    openState: (sealed, user) => open(sealed, stateEntry(user), { legacy: !user }),
    /** The stored entry as sealed text, or ''. */
    read: async (user) => (configured ? String((await command(['GET', user ? `${ENTRY}:u:${user}` : ENTRY])) || '') : ''),
    write: async (sealed, user) => { needDb(); await command(['SET', user ? `${ENTRY}:u:${user}` : ENTRY, sealed]); },
    /** Write the owner's entry only if it still is `before` ('' = there is none). False when another server changed it meanwhile. */
    swap: async (sealed, before) => { needDb(); return Number(await command(['EVAL', SWAP, '1', ENTRY, before, sealed])) === 1; },
    /** Delete one member's entry (they were removed). Never the owner's. */
    forget: async (user) => { needDb(); if (!user) throw new Error('Whose entry?'); await command(['DEL', `${ENTRY}:u:${user}`]); },
  };
}
