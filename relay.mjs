// The hosted board's end of the connector: it pairs one computer per user, leaves jobs for it in the database and waits
// for the results. A computer signs every request with a key only it holds (connector.mjs); this side stores the public
// half. Entries are encrypted by the vault, and jobs and results expire within minutes.
//
// A computer belongs to one person. Whoever is no longer on the board has no computer here: pairing, asking for work
// and answering all ask `alive` about the person the record names (the owner always is), and a computer whose person is
// gone is refused and forgotten with its rows. The calls of a member's computer are counted (`count`), never the
// owner's. A computer's rows expire COMPUTER_S after it last asked, so nothing is kept for ever for one that never returns.
//
// The database cannot push, so the computer asks for work: seldom while nobody uses the hosted board, every second
// while somebody does. An idle question costs two database commands.
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';

export const IDLE_POLL_S = 20;
export const ACTIVE_POLL_S = 1;
const WANTED_S = 120; // how long one use of the hosted board keeps the computer asking often
const CODE_S = 600;
const CLOCK_MS = 60_000;
const ONLINE_MS = (IDLE_POLL_S * 2 + 15) * 1000;
const JOB_S = 90;
export const COMPUTER_S = 90 * 86400; // a paired computer that has not asked for this long is forgotten
const FRESH_S = 86400; // how often asking renews that
export const MAX_RESULT = 700_000;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes
const PAIR_TRIES = 20;

export const ACTIONS = new Set(['status', 'clone', 'search', 'read']);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What a computer signs. The host is part of it, so a request to one deployment is worthless at another. */
export const signedText = ({ host, computer, path, ts, body }) => ['gh-board-connector/1', String(host).toLowerCase(), computer, path, ts, sha(body)].join('\n');
export class RelayError extends Error { constructor(status, message) { super(message); this.status = status; } }

const str = (v, max) => String(v ?? '').replace(/[\0-\x1f\x7f]/g, ' ').slice(0, max);
const cleanInfo = (i) => ({
  name: str(i?.name, 60) || 'computer', folder: str(i?.folder, 400),
  repos: (Array.isArray(i?.repos) ? i.repos : []).slice(0, 300).map((r) => ({ repo: str(r?.repo, 140), path: str(r?.path, 400), state: str(r?.state, 20), text: str(r?.text, 300) })),
});

/**
 * @param o.alive  async (who) => is the person a record names ("u:<id>") still on the board? Throws when it cannot tell: the call is then refused and nothing forgotten.
 * @param o.count  async (who) => count one call of a member's computer; throws a RelayError(429) over the limit.
 */
export function createRelay({ vault, now = Date.now, waitMs = 25_000, alive = async () => true, count = async () => {} }) {
  const K = (...p) => ['gh-board', ...p].join(':');
  const who = (user) => (user ? `u:${user}` : 'owner');
  const cmd = (...args) => { vault.needDb(); return vault.command(args.map(String)); };
  const open = (v) => (v ? vault.open(v) : null);

  /* ---- for the signed-in user ---- */

  async function mine(user) {
    if (!vault.configured) return null;
    const id = await cmd('GET', K('computer-of', who(user)));
    if (!id) return null;
    const [c, info, seen] = await cmd('MGET', K('computer', id), K('computer-info', id), K('computer-seen', id));
    const rec = open(c);
    if (!rec || rec.user !== who(user)) return null;
    return { id, ...cleanInfo(open(info)), online: now() - Number(seen || 0) < ONLINE_MS };
  }
  /** Also tells the computer that somebody is here, so it asks for work often for a while. */
  async function status(user) {
    const c = await mine(user);
    if (!c) return { paired: false, database: vault.configured };
    await cmd('SET', K('computer-wanted', c.id), '1', 'EX', WANTED_S);
    const { id, ...shown } = c;
    return { paired: true, ...shown };
  }
  async function newCode(user) {
    let code = '';
    while (code.length < 12) for (const b of randomBytes(24)) if (b < 248 && code.length < 12) code += ALPHABET[b % ALPHABET.length];
    // One code a person at a time: a new one replaces the last, and `unpair` (removal, deletion, block) ends it.
    const old = await cmd('GET', K('pair-of', who(user)));
    if (old) await cmd('DEL', K('pair', old));
    await cmd('SET', K('pair', sha(code)), vault.seal({ user: who(user) }), 'EX', CODE_S);
    await cmd('SET', K('pair-of', who(user)), sha(code), 'EX', CODE_S);
    return { code: code.match(/.{4}/g).join('-'), minutes: CODE_S / 60 };
  }
  async function forget(id, user) {
    await cmd('DEL', K('computer', id), K('computer-info', id), K('computer-seen', id), K('computer-wanted', id), K('computer-fresh', id), K('jobs', id));
    if ((await cmd('GET', K('computer-of', user))) === id) await cmd('DEL', K('computer-of', user));
  }
  /** The person's computer and any pairing code they were given and have not used. */
  async function unpair(user) {
    const [id, code] = await cmd('MGET', K('computer-of', who(user)), K('pair-of', who(user)));
    if (code) await cmd('DEL', K('pair', code), K('pair-of', who(user)));
    if (id) await forget(id, who(user));
    return { paired: false };
  }
  const isOwner = (user) => user === 'owner';
  /** Is the person this record names still here? The owner always. Gone: their computer is forgotten. Not knowing refuses, and forgets nothing. */
  async function here(id, rec) {
    if (isOwner(rec.user)) return;
    let ok = false;
    try { ok = await alive(rec.user); } catch { throw new RelayError(503, 'The hosted board cannot check this computer right now. Trying again.'); }
    if (!ok) { await forget(id, rec.user); throw gone(); }
    await count(rec.user);
  }

  /** Ask the user's computer to do one of the listed actions, and wait for the answer. */
  async function ask(user, action, args = {}, { signal } = {}) {
    if (!ACTIONS.has(action)) throw new Error('That is not something the connector can do.');
    const c = await mine(user);
    if (!c) throw new Error('No computer is connected to this board.');
    if (!c.online) throw new Error(`${c.name} is offline. Start gh-board on it and keep it awake.`);
    const job = randomUUID();
    await cmd('SET', K('job', c.id, job), '1', 'EX', JOB_S);
    await cmd('SET', K('computer-wanted', c.id), '1', 'EX', WANTED_S);
    await cmd('LPUSH', K('jobs', c.id), vault.seal({ id: job, action, args, at: now() }));
    await cmd('EXPIRE', K('jobs', c.id), JOB_S);
    const until = Date.now() + waitMs;
    for (let wait = 300; Date.now() < until; wait = Math.min(1000, wait + 100)) {
      if (signal?.aborted) throw new Error('Stopped.');
      await sleep(Math.min(wait, Math.max(1, until - Date.now())));
      const raw = await cmd('GET', K('result', c.id, job));
      if (!raw) continue;
      await cmd('DEL', K('result', c.id, job));
      const r = open(raw);
      if (!r) break;
      if (!r.ok) throw new Error(`${c.name}: ${str(r.error, 500)}`);
      return r.data;
    }
    await cmd('DEL', K('job', c.id, job)); // a late answer is refused
    throw new Error(`${c.name} did not answer in time. Try again in a moment.`);
  }

  /* ---- for the computer ---- */

  async function pair(body, address) {
    const tries = K('pair-tries', sha(String(address)).slice(0, 32));
    await cmd('SET', tries, '0', 'EX', 900, 'NX');
    if (Number(await cmd('INCR', tries)) > PAIR_TRIES) throw new RelayError(429, 'Too many attempts. Wait 15 minutes and try again.');
    const code = String(body?.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    let key;
    try { key = createPublicKey({ key: Buffer.from(String(body?.publicKey ?? ''), 'base64url'), format: 'der', type: 'spki' }); } catch { /* refused below */ }
    if (key?.asymmetricKeyType !== 'ed25519') throw new RelayError(400, 'That request is not from a gh-board computer.');
    const claim = code.length === 12 ? open(await cmd('GETDEL', K('pair', sha(code)))) : null; // read and removed at once: a code works once
    const refused = () => new RelayError(403, 'That code is wrong or has expired. Get a new one from the hosted board.');
    if (!claim) throw refused();
    // A code handed out before its person left the board pairs nothing.
    if (!isOwner(claim.user)) { let ok = false; try { ok = await alive(claim.user); } catch { /* refused */ } if (!ok) throw refused(); }
    await cmd('DEL', K('pair-of', claim.user));
    const old = await cmd('GET', K('computer-of', claim.user));
    if (old) await forget(old, claim.user);
    const id = randomUUID();
    await cmd('SET', K('computer', id), vault.seal({ user: claim.user, key: key.export({ format: 'der', type: 'spki' }).toString('base64url') }), 'EX', COMPUTER_S);
    await cmd('SET', K('computer-info', id), vault.seal(cleanInfo(body.info)), 'EX', COMPUTER_S);
    await cmd('SET', K('computer-of', claim.user), id, 'EX', COMPUTER_S);
    await cmd('SET', K('computer-fresh', id), '1', 'EX', FRESH_S);
    await cmd('SET', K('computer-wanted', id), '1', 'EX', WANTED_S); // somebody is clearly at the hosted board
    return { computer: id };
  }

  /** Check a computer's signature. Requests are good for a minute, and each must be newer than the last poll. */
  function authentic(rec, { host, path, headers, raw }) {
    const computer = String(headers['x-ghb-computer'] || ''); const ts = String(headers['x-ghb-time'] || '');
    if (!/^\d{13}$/.test(ts) || Math.abs(now() - Number(ts)) > CLOCK_MS) throw new RelayError(401, "The computer's clock is wrong.");
    let ok = false;
    try { ok = verify(null, Buffer.from(signedText({ host, computer, path, ts, body: raw })), createPublicKey({ key: Buffer.from(rec.key, 'base64url'), format: 'der', type: 'spki' }), Buffer.from(String(headers['x-ghb-signature'] || ''), 'base64url')); } catch { /* refused */ }
    if (!ok) throw new RelayError(401, 'The signature is not valid.');
    return Number(ts);
  }
  const idOf = (headers) => { const id = String(headers['x-ghb-computer'] || ''); if (!/^[0-9a-f-]{36}$/.test(id)) throw new RelayError(401, 'The signature is not valid.'); return id; };
  const gone = () => new RelayError(410, 'This computer is no longer paired with the hosted board.');

  async function poll(req) {
    const id = idOf(req.headers);
    const [c, seen, wanted, fresh] = await cmd('MGET', K('computer', id), K('computer-seen', id), K('computer-wanted', id), K('computer-fresh', id));
    const rec = open(c);
    if (!rec) throw gone();
    const ts = authentic(rec, req);
    if (ts <= Number(seen || 0)) throw new RelayError(401, 'That request was already used.');
    await here(id, rec);
    await cmd('SET', K('computer-seen', id), ts, 'EX', 3600);
    const body = JSON.parse(req.raw || '{}');
    if (body.info) await cmd('SET', K('computer-info', id), vault.seal(cleanInfo(body.info)), 'EX', COMPUTER_S);
    // Once a day of use, the computer's rows are given their full time again (also those written before they had one).
    if (!fresh) {
      await cmd('SET', K('computer-fresh', id), '1', 'EX', FRESH_S);
      for (const k of [K('computer', id), K('computer-info', id), K('computer-of', rec.user)]) await cmd('EXPIRE', k, COMPUTER_S);
    }
    const jobs = [];
    if (wanted) for (let i = 0; i < 4; i++) {
      const j = open(await cmd('RPOP', K('jobs', id)));
      if (!j) break;
      if (now() - j.at < JOB_S * 1000) jobs.push({ id: j.id, action: j.action, args: j.args });
    }
    return { jobs, every: wanted ? ACTIVE_POLL_S : IDLE_POLL_S };
  }

  async function result(req) {
    const id = idOf(req.headers);
    const rec = open(await cmd('GET', K('computer', id)));
    if (!rec) throw gone();
    authentic(rec, req);
    await here(id, rec);
    const body = JSON.parse(req.raw);
    const job = String(body.id || '');
    // Only a job this computer was given, and only once.
    if (!/^[0-9a-f-]{36}$/.test(job) || !(await cmd('GETDEL', K('job', id, job)))) throw new RelayError(409, 'Nobody is waiting for that answer.');
    await cmd('SET', K('result', id, job), vault.seal(body.ok ? { ok: true, data: body.data } : { ok: false, error: str(body.error, 500) }), 'EX', JOB_S);
    return { ok: true };
  }

  async function leave(req) {
    const id = idOf(req.headers);
    const rec = open(await cmd('GET', K('computer', id)));
    if (!rec) return { ok: true };
    authentic(rec, req);
    await forget(id, rec.user);
    return { ok: true };
  }

  /** The four addresses a computer calls. They come before the sign-in page: each proves itself here instead. */
  const routes = { '/api/relay/pair': (r) => pair(JSON.parse(r.raw || '{}'), r.address), '/api/relay/poll': poll, '/api/relay/result': result, '/api/relay/leave': leave };
  return { status, newCode, unpair, ask, handles: (path) => Object.hasOwn(routes, path), handle: (path, req) => routes[path](req) };
}
