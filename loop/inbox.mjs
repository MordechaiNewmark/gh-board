// The inbox across repositories: what waits on one person in their pinned and recent repositories, in one list, with
// the suggested next steps under it. Everything is read through that person's own loop API (their own GitHub token),
// and everything kept here, in memory or stored, is kept per person: nobody is ever answered from another's.
import { readFile, writeFile, rename, mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { suggest } from './suggest.mjs';

export const MAX_REPOS = 10;      // repositories gathered in one list
export const BATCH = 3;           // read this many at a time
export const CACHE_MS = 60_000;   // one repository's answer is kept this long, per person
export const FRESH_MS = 10_000;   // asking for a fresh answer again within this time gets the one just read
export const MAX_PINS = 20;
export const MAX_DISMISSED = 200;

const REPO = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const okRepo = (r) => typeof r === 'string' && REPO.test(r) && !r.split('/').some((p) => p === '.' || p === '..');
const okId = (s) => typeof s === 'string' && /^[a-z-]{1,24}:[\w./-]{3,201}:[a-z0-9]{1,12}$/.test(s);
const uniq = (list, key = (x) => x) => { const seen = new Set(); return list.filter((x) => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true; }); };

/** What one person has pinned and dismissed, and whether they were shown the walkthrough, as stored: anything that is not a repository name or a suggestion id is dropped. */
export const cleanPrefs = (raw) => ({
  pins: uniq((Array.isArray(raw?.pins) ? raw.pins : []).filter(okRepo), (r) => r.toLowerCase()).slice(0, MAX_PINS),
  dismissed: uniq((Array.isArray(raw?.dismissed) ? raw.dismissed : []).filter(okId)).slice(-MAX_DISMISSED),
  ...(raw?.toured === true ? { toured: true } : {}),
});
export const pinRepo = (prefs, repo, on) => {
  if (!okRepo(repo)) throw new Error('repo must be "owner/name"');
  const rest = prefs.pins.filter((r) => r.toLowerCase() !== repo.toLowerCase());
  if (on && rest.length >= MAX_PINS) throw new Error(`You can pin up to ${MAX_PINS} repositories. Unpin one first.`);
  return cleanPrefs({ ...prefs, pins: on ? [...rest, repo] : rest });
};
export const dismiss = (prefs, id) => {
  if (!okId(id)) throw new Error('That is not a suggestion.');
  return cleanPrefs({ ...prefs, dismissed: [...prefs.dismissed.filter((d) => d !== id), id] });
};

/** On your own computer: one small file in the person's own folder. */
export function filePrefs(file) {
  return {
    get: async () => { try { return cleanPrefs(JSON.parse(await readFile(file, 'utf8'))); } catch { return cleanPrefs({}); } },
    put: async (prefs) => { await mkdir(dirname(file), { recursive: true, mode: 0o700 }); await writeFile(`${file}.tmp`, JSON.stringify(cleanPrefs(prefs)), { mode: 0o600 }); await rename(`${file}.tmp`, file); },
    clear: () => rm(file, { force: true }),
  };
}
/** Hosted: one sealed database entry per person, bound to its own place like their chats (vault.mjs). Never read unbound. */
export function vaultPrefs(vault, user) {
  const row = `gh-board:inbox:${user ? `u:${user}` : 'owner'}`;
  return {
    get: async () => { if (!vault.configured) return cleanPrefs({}); const v = await vault.command(['GET', row]); return cleanPrefs(v ? vault.open(v, row) : {}); },
    put: async (prefs) => { vault.needDb(); await vault.command(['SET', row, vault.seal(cleanPrefs(prefs), row)]); },
    clear: async () => { vault.needDb(); await vault.command(['DEL', row]); },
  };
}

/** Which repositories to gather, in order: pinned, the one on screen, then the most recently used. Capped. */
export function pickRepos({ pins = [], current = '', recent = [] }, max = MAX_REPOS) {
  return uniq([...pins, current, ...recent].filter(okRepo), (r) => r.toLowerCase()).slice(0, max);
}

export const plain = (e) => {
  const text = String(e?.message || e);
  const m = /^GitHub (\d{3})\b/.exec(text);
  if (!m) return text.slice(0, 300);
  const s = Number(m[1]);
  if (s === 401) return 'GitHub did not accept the sign-in. Reconnect the account.';
  if (s === 403 || s === 429) return /rate limit/i.test(text) ? 'GitHub\'s hourly limit is used up. Try again later.' : 'This account is not allowed to read it.';
  if (s === 404) return 'GitHub could not find it, or this account cannot see it.';
  return s >= 500 ? 'GitHub is having trouble. Try again in a moment.' : `GitHub refused (${s}).`;
};

export function createInbox({ now = Date.now, cacheMs = CACHE_MS, batch = BATCH } = {}) {
  const cache = new Map(); // `${person}\n${repo}` -> { at, value }
  const reading = new Map(); // the same key -> the read under way, shared by everyone of that person's requests that wants it
  const key = (person, repo) => `${person}\n${repo.toLowerCase()}`;

  /** One repository for one person: its inbox rows and suggestions, or why it could not be read. */
  async function one(person, repo, { snapshot, canRun, fresh }) {
    const k = key(person, repo);
    const hit = cache.get(k);
    if (hit && now() - hit.at < cacheMs && (!fresh || now() - hit.read < FRESH_MS)) return hit.value;
    if (reading.has(k)) return reading.get(k);
    const read = (async () => {
      let value;
      try {
        const snap = await snapshot(repo, { fresh });
        value = { repo, ok: true, error: '', items: snap.inbox.map((i) => ({ ...i, repo })), suggestions: suggest({ ...snap, repo }, { canRun: !!canRun(repo) }) };
      } catch (e) { value = { repo, ok: false, error: plain(e), items: [], suggestions: [] }; }
      if (reading.get(k) !== read) return value; // let go of meanwhile (forget): answered, not kept
      reading.delete(k);
      // A failure is kept only briefly, so "Try again" a little later really asks again.
      cache.set(k, { at: value.ok ? now() : now() - cacheMs + 5000, read: now(), value });
      if (cache.size > 2000) cache.delete(cache.keys().next().value);
      return value;
    })();
    reading.set(k, read);
    return read;
  }

  /**
   * @param person   who asks: the cache is theirs alone
   * @param repos    already picked and capped (pickRepos)
   * @param snapshot (repo, { fresh }) => the person's own loop snapshot
   * @param canRun   (repo) => may this person start a run there
   */
  async function gather(person, repos, { snapshot, canRun = () => false, fresh = false, prefs = cleanPrefs({}) }) {
    const list = repos.slice(0, MAX_REPOS);
    const got = [];
    for (let i = 0; i < list.length; i += batch) got.push(...await Promise.all(list.slice(i, i + batch).map((r) => one(String(person), r, { snapshot, canRun, fresh }))));
    const pinned = new Set(prefs.pins.map((r) => r.toLowerCase()));
    const gone = new Set(prefs.dismissed);
    return {
      at: new Date(now()).toISOString(),
      repos: got.map((g) => ({ repo: g.repo, ok: g.ok, error: g.error, count: g.items.length, pinned: pinned.has(g.repo.toLowerCase()) })),
      items: got.flatMap((g) => g.items).sort((a, b) => a.rank - b.rank || Date.parse(a.at || 0) - Date.parse(b.at || 0)),
      suggestions: got.flatMap((g) => g.suggestions).filter((s) => !gone.has(s.id)),
      pins: prefs.pins,
    };
  }

  /** Let go of everything held for one person (they were removed), or of one repository of theirs (something changed there). */
  const forget = (person, repo) => { for (const map of [cache, reading]) for (const k of [...map.keys()]) if (repo ? k === key(String(person), repo) : k.startsWith(`${person}\n`)) map.delete(k); };
  return { gather, forget };
}
