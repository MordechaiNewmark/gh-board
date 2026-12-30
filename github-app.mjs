// Sign in through a GitHub App instead of an OAuth App: the person chooses, on GitHub's own page, which repositories
// the board may use, and the board gets nothing else. Switched on only when GITHUB_APP_CLIENT_ID,
// GITHUB_APP_CLIENT_SECRET and GITHUB_APP_SLUG are all set; without them nothing here is used (users.mjs keeps the
// OAuth App sign-in as it was).
//
// What GitHub gives at sign-in is a user access token (ghu_, good for eight hours) and a refresh token (ghr_, six
// months) that is spent the moment it is used: GitHub answers with a new pair and the old pair stops working. So the
// pair is not kept in a person's saved state, where a slow save from another server could put an old pair back. It
// lives in a cell of its own, one per person, and is renewed under a lock every server sees:
//   hosted: one sealed Redis entry bound to its own name (gh-board:ghapp:<github id>), and a lock entry beside it;
//   on your own computer: .gh-app.json (mode 0600) in the person's own folder, and a lock inside this process.
// The private key and the webhook secret GitHub makes for an App are never needed here and never stored.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** Everything the App asks for. Repository permissions only: with no organisation permission, a repository's admin can add it without an organisation owner. */
export const PERMISSIONS = Object.freeze({ metadata: 'read', issues: 'write', pull_requests: 'write', contents: 'write', checks: 'read' });
/** The same, in the words of the sign-in and privacy pages. */
export const PERMISSION_WORDS = 'issues, pull requests and code (read and change), and check results (read only)';

const SKEW_MS = 5 * 60_000; // renewed this long before it runs out
const LOCK_S = 30; // longer than a renewal can take (the request to GitHub is given 10 s)
const WAIT_MS = 15_000;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/i;
const isId = (id) => Number.isSafeInteger(id) && id > 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The App's registration, as GitHub's manifest flow takes it. `url` is the address of the board. */
export function appManifest({ url, name, isPublic = true, redirect = '' }) {
  const base = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(base)) throw new Error('The address of the board must look like https://board.example.com (or http://localhost:3000 for a board on this computer).');
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,33}$/.test(String(name || ''))) throw new Error('The name of the app: up to 34 letters, digits, spaces, dots, dashes.');
  return {
    name, url: base, public: !!isPublic,
    description: 'Shows the issues of the repositories you choose as a board, and makes the changes you ask for.',
    callback_urls: [`${base}/auth/github/callback`],
    setup_url: `${base}/auth/github/setup`, setup_on_update: true, // back to the board after choosing repositories
    request_oauth_on_install: false, // the board starts its own sign-in, with a state and PKCE
    default_permissions: { ...PERMISSIONS }, default_events: [],
    ...(redirect && { redirect_url: redirect }),
  };
}

/** Token cells in the hosted database. `command` runs one Redis command; `seal`/`open` are the vault's, bound to the entry's name. */
export function redisCells(command, seal, open) {
  const key = (uid) => `gh-board:ghapp:${uid}`;
  const lockKey = (uid) => `gh-board:ghapp-lock:${uid}`;
  return {
    shared: true,
    read: async (uid) => { const v = await command(['GET', key(uid)]); return v ? open(v, key(uid)) : null; },
    write: async (uid, cell) => { await command(['SET', key(uid), seal(cell, key(uid))]); },
    drop: async (uid) => { await command(['DEL', key(uid)]); },
    /** A function that gives the lock back, or null while another server holds it. */
    lock: async (uid) => {
      const mine = createHash('sha256').update(`${process.pid}:${Math.random()}:${Date.now()}`).digest('hex').slice(0, 24);
      if ((await command(['SET', lockKey(uid), mine, 'EX', String(LOCK_S), 'NX'])) !== 'OK') return null;
      return async () => { try { if ((await command(['GET', lockKey(uid)])) === mine) await command(['DEL', lockKey(uid)]); } catch { /* it expires by itself */ } };
    },
  };
}

/** Token cells on your own computer: one file in the person's own folder. One process, so the lock is in memory. */
export function fileCells(dir) {
  const file = join(dir, '.gh-app.json');
  const held = new Set();
  const all = () => { try { const j = JSON.parse(readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; } };
  const save = (j) => {
    if (!Object.keys(j).length) return rmSync(file, { force: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(j), { mode: 0o600 }); renameSync(`${file}.tmp`, file);
  };
  return {
    shared: false,
    read: async (uid) => all()[uid] || null,
    write: async (uid, cell) => { save({ ...all(), [uid]: cell }); },
    drop: async (uid) => { const j = all(); if (j[uid]) { delete j[uid]; save(j); } },
    lock: async (uid) => { if (held.has(uid)) return null; held.add(uid); return async () => { held.delete(uid); }; },
  };
}

/** Thrown when only a new sign-in can bring the access back. */
const ended = (login) => Object.assign(new Error(`GitHub access${login ? ` for @${login}` : ''} has ended. Sign out, then sign in with GitHub again.`), { appSignIn: true });

/**
 * @param {{ env?: object, apiBase?: string, site?: string, fetchImpl?: typeof fetch, warn?: (s: string) => void, now?: () => number }} o
 */
export function createGithubApp({ env = process.env, apiBase = 'https://api.github.com', site = 'https://github.com', fetchImpl = fetch, warn = console.warn, now = Date.now } = {}) {
  const clientId = String(env.GITHUB_APP_CLIENT_ID || '').trim();
  const secret = String(env.GITHUB_APP_CLIENT_SECRET || '').trim();
  delete env.GITHUB_APP_CLIENT_SECRET; // no child process gets it
  const slug = String(env.GITHUB_APP_SLUG || '').trim();
  const missing = [!clientId && 'GITHUB_APP_CLIENT_ID', !secret && 'GITHUB_APP_CLIENT_SECRET', !slug && 'GITHUB_APP_SLUG'].filter(Boolean);
  const badSlug = !!slug && !SLUG.test(slug);
  const enabled = !missing.length && !badSlug;
  if (!enabled && missing.length < 3) warn(`GitHub App sign-in stays off${missing.length ? `: ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not set` : ''}${badSlug ? `${missing.length ? ', and' : ':'} GITHUB_APP_SLUG is not the short name of an app (letters, digits and dashes, as in github.com/apps/<name>)` : ''}. Signing in works as before.`);
  apiBase = String(apiBase).replace(/\/+$/, ''); site = String(site).replace(/\/+$/, '');

  let shared = null; // the hosted store, once the server has a database to give
  let alive = async () => true; // is this person still on the board? asked after a renewal was written
  const basic = () => `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`;

  const authorizeUrl = (state, redirect, verifier) => `${site}/login/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect, state, allow_signup: 'false', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })}`;
  /** Where a person adds or removes repositories: GitHub's own page for this App. */
  const manageUrl = enabled ? `${site}/apps/${slug}/installations/new` : '';

  /** What GitHub's answer holds, as a cell keeps it. Tokens that do not expire (the App's owner switched expiry off) have no refresh token. */
  function grantOf(j) {
    const token = typeof j?.access_token === 'string' ? j.access_token : '';
    if (!token) return null;
    const at = now();
    const refresh = typeof j.refresh_token === 'string' ? j.refresh_token : '';
    const secs = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
    return { token, refresh, exp: refresh && secs(j.expires_in) ? at + secs(j.expires_in) * 1000 : 0, rexp: refresh && secs(j.refresh_token_expires_in) ? at + secs(j.refresh_token_expires_in) * 1000 : 0, at };
  }
  const tokenRequest = async (params) => {
    const r = await fetchImpl(`${site}/login/oauth/access_token`, { method: 'POST', headers: { Accept: 'application/json' }, body: new URLSearchParams({ client_id: clientId, client_secret: secret, ...params }), signal: AbortSignal.timeout(10_000) });
    return r.json().catch(() => ({}));
  };

  /** Take back one token. Best effort: unanswered, it runs out by itself within eight hours. */
  async function revoke(token, what = 'token') {
    try {
      const r = await fetchImpl(`${apiBase}/applications/${encodeURIComponent(clientId)}/${what}`, {
        method: 'DELETE', signal: AbortSignal.timeout(8000), body: JSON.stringify({ access_token: token }),
        headers: { Authorization: basic(), Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'gh-board' },
      });
      return r.ok;
    } catch { return false; }
  }
  /** Take back the person's whole authorization of this App, and with it every token of theirs. The App stays installed on their account until they remove it on GitHub. */
  const revokeGrant = async (token) => { if (!(await revoke(token, 'grant'))) await revoke(token); };

  /** The signed-in person and what GitHub gave for them, for the code GitHub sent back. */
  async function exchange(code, redirect, verifier) {
    const grant = grantOf(await tokenRequest({ code, redirect_uri: redirect, code_verifier: verifier }));
    if (!grant) throw new Error('GitHub did not accept that sign-in. Try again.');
    const who = await fetchImpl(`${apiBase}/user`, { headers: { Authorization: `Bearer ${grant.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'gh-board' }, signal: AbortSignal.timeout(15000) });
    const u = who.ok ? await who.json() : null;
    if (!isId(u?.id) || !/^[A-Za-z0-9-]{1,39}$/.test(u?.login || '')) { await revoke(grant.token); throw new Error('GitHub did not say who signed in. Try again.'); }
    return { user: { id: u.id, login: u.login }, token: grant.token, grant };
  }

  /** Spend a refresh token. Throws with `spent` when GitHub no longer takes it. */
  async function renew(refreshToken) {
    const j = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
    const grant = grantOf(j);
    if (grant) return grant;
    if (j?.error) throw Object.assign(new Error(`GitHub refused to renew the access (${String(j.error).slice(0, 60)}).`), { spent: /bad_refresh_token|incorrect_client_credentials|unauthorized|invalid_grant/i.test(String(j.error)) });
    throw new Error('GitHub did not answer the renewal. Try again in a moment.');
  }

  /**
   * The cells of one place: the hosted database (whatever `dir` says), or a file in `dir`. What it gives out is only
   * ever a token to send to GitHub; nothing here goes to a browser.
   */
  const byDir = new Map();
  function cells(dir) {
    if (byDir.has(dir)) return byDir.get(dir);
    const local = fileCells(dir);
    const store = () => shared || local;
    const cache = new Map(); // uid -> { cell, at }
    const busy = new Map(); // uid -> the renewal under way in this process
    const fresh = (uid) => { const c = cache.get(uid); return c && (!store().shared || now() - c.at < 60_000) ? c.cell : undefined; }; // hosted: another server may have renewed it
    const keep = (uid, cell) => { if (cell) cache.set(uid, { cell, at: now() }); else cache.delete(uid); return cell; };
    const valid = (c, uid) => (c && c.uid === uid && typeof c.token === 'string' && c.token ? c : null);
    // A renewed pair the store would not take: { cell, from }, `from` being the spent refresh token it replaces. GitHub gives
    // a pair once, so it is held here and written again at every read until the store has it, or holds something newer.
    const unsaved = new Map();
    const read = async (uid) => {
      const c = valid(await store().read(uid), uid);
      const held = unsaved.get(uid);
      if (!held) return keep(uid, c);
      if (c?.refresh !== held.from) { unsaved.delete(uid); return keep(uid, c); } // signed in again, renewed elsewhere, or removed
      await store().write(uid, held.cell).then(() => unsaved.delete(uid), () => {});
      return keep(uid, held.cell);
    };
    const load = async (uid) => fresh(uid) ?? read(uid);

    async function rotate(uid, seen) {
      const until = now() + WAIT_MS;
      for (;;) {
        const release = await store().lock(uid);
        if (release) {
          try {
            const c = await read(uid);
            if (!c) throw ended(seen.login);
            if (c.refresh !== seen.refresh) return c; // renewed while this waited
            let grant;
            try { grant = await renew(c.refresh); } catch (e) { if (e.spent) throw ended(c.login); throw e; }
            const next = { ...c, ...grant };
            keep(uid, next);
            // The old pair is dead from here on: the new one must be written. A few tries, then it is held for the next read.
            for (const wait of [300, 900, 0]) {
              try { await store().write(uid, next); break; } catch { if (wait) await sleep(wait); else unsaved.set(uid, { cell: next, from: c.refresh }); }
            }
            // Removed or deleted while this was going on: what was just written goes again, and the new token with it.
            if (!(await alive(next).catch(() => true))) { keep(uid, null); unsaved.delete(uid); await store().drop(uid).catch(() => {}); await revoke(next.token); throw ended(next.login); }
            return next;
          } finally { await release(); }
        }
        if (now() > until) throw new Error('GitHub access is being renewed. Try again in a moment.');
        await sleep(250);
        const c = await read(uid);
        if (c && c.refresh !== seen.refresh) return c;
      }
    }

    const mine = {
      /** Keep what a sign-in gave. Resolves to the token it replaces, if there was one (the caller takes it back at GitHub). */
      async put(user, grant) {
        const before = await store().read(user.id).catch(() => null);
        const cell = { v: 1, uid: user.id, login: user.login, token: grant.token, refresh: grant.refresh || '', exp: grant.exp || 0, rexp: grant.rexp || 0, at: grant.at || now() };
        await store().write(user.id, cell);
        unsaved.delete(user.id);
        keep(user.id, cell);
        return before?.uid === user.id && before.token && before.token !== cell.token ? before.token : '';
      },
      /**
       * A token to send now. Renewed first when it is about to run out. `used`: the token GitHub just refused (401);
       * then the cell is read again, and renewed only if it still holds that same token.
       */
      async current(uid, { used = '' } = {}) {
        let c = used ? await read(uid) : await load(uid);
        if (!c) throw ended('');
        if (used && c.token !== used) return c.token;
        if (!used && (!c.exp || c.exp - now() > SKEW_MS)) return c.token;
        if (!c.refresh || (c.rexp && c.rexp <= now())) { if (used || (c.exp && c.exp <= now())) throw ended(c.login); return c.token; }
        if (!busy.has(uid)) busy.set(uid, rotate(uid, c).finally(() => busy.delete(uid)));
        return (await busy.get(uid)).token;
      },
      /** The cell as stored, for taking the access back at GitHub. Never sent anywhere else. */
      peek: (uid) => read(uid).catch(() => null),
      async forget(uid) { keep(uid, null); unsaved.delete(uid); await store().drop(uid); },
      uncache: (uid) => { keep(uid, null); },
      /** Every secret this process holds here, so it can be struck from anything that is shown. */
      known: () => [...cache.values(), ...unsaved.values()].flatMap(({ cell }) => [cell.token, cell.refresh]).filter(Boolean),
    };
    byDir.set(dir, mine);
    if (byDir.size > 600) byDir.delete(byDir.keys().next().value);
    return mine;
  }

  return {
    enabled, missing: enabled ? [] : missing, slug: enabled ? slug : '', manageUrl, permissions: PERMISSIONS,
    sessionSecret: enabled ? `github-app:${secret}` : '',
    /** Is this a token this App was given? GitHub marks them: ghu_ for the access token, ghr_ for the refresh token. */
    owns: (token) => enabled && /^gh[ur]_/.test(String(token || '')),
    authorizeUrl, exchange, renew, revoke: (t) => revoke(t), revokeGrant, cells,
    /** Hosted: keep the cells in the database from now on. `stillHere(cell)` says whether the person is still on the board. */
    attach({ store, stillHere } = {}) { if (store) shared = store; if (stillHere) alive = stillHere; },
    /** Delete a removed person's cell in the hosted database (on your own computer it goes with their folder). */
    async forget(uid) { for (const c of byDir.values()) c.uncache(uid); if (shared) await shared.drop(uid); },
  };
}
