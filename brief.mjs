// The morning brief: once a day, a short summary across one person's pinned and recent repositories. What got finished
// since their last brief, what is stuck, and what waits for their yes. Counted by rule from what GitHub says, read with
// that person's own token; no model reads anything here, and nothing is said that the data does not show:
//   finished  a pull request that was merged, or an issue closed as done, inside the window
//   stuck     a task the agents stopped on and handed to a person, or one that went quiet with no pull request
//   your yes  a pull request that was reviewed and waits for the person's merge
// Nothing is carried out from a brief or from a notification: each item opens the place where the person decides, with
// the confirmation that is there today.
//
// Everything kept here is kept per person: one small entry (their choices, their devices for push, the brief of the
// day), in their own folder on your own computer and as one sealed, bound database row on the hosted board.
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { linkedIssue } from './loop/state.mjs';
import { plain } from './loop/inbox.mjs';
import { checkSubscription, sendPush } from './push.mjs';

export const MAX_DEVICES = 5;
export const MAX_LISTED = 12;            // items kept of each kind; the counts are of all of them
export const FIRST_WINDOW_MS = 86400e3;  // a first brief looks back one day
export const MAX_WINDOW_MS = 14 * 86400e3;
export const CLOSED_PAGE = 100;          // one page of closed issues and pull requests per repository
export const SENT_S = 20 * 3600;         // after a brief was sent, none goes to that person for this long
export const MAX_FAILS = 5;              // a device that could not be reached this many times in a row is dropped
export const TESTS_A_MINUTE = 5;
const BATCH = 3;

const clip = (s, n = 160) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/* ------------------------------- time ------------------------------- */

export const okZone = (tz) => {
  if (typeof tz !== 'string' || !tz || tz.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(tz)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
};
/** The day and hour it is for someone in a time zone: { day: "2026-12-30", hour: 0-23 }. */
export function localTime(ms, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: okZone(tz) ? tz : 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24 };
}
/**
 * The latest moment, up to now, at which it was the person's chosen hour: named by its hour ("2026-12-30T06"). A brief
 * is owed once for each. A run once a day sees a new one every day whatever the hour; a run every hour sees it at the hour.
 */
export function slotOf(ms, tz, hour) {
  const back = (localTime(ms, tz).hour - hour + 24) % 24;
  return new Date(Math.floor(ms / 3600e3) * 3600e3 - back * 3600e3).toISOString().slice(0, 13);
}

/* ------------------------------ the entry ------------------------------ */

const okDevice = (d) => d && typeof d.id === 'string' && /^[0-9a-f]{16}$/.test(d.id) && typeof d.endpoint === 'string' && typeof d.p256dh === 'string' && typeof d.auth === 'string';
const listOf = (v) => (Array.isArray(v) ? v : []).filter((i) => i && typeof i === 'object' && typeof i.repo === 'string').slice(0, MAX_LISTED).map((i) => ({
  repo: clip(i.repo, 210), id: clip(i.id, 60), issue: Number.isInteger(i.issue) ? i.issue : null, pr: Number.isInteger(i.pr) ? i.pr : null, title: clip(i.title, 200), note: clip(i.note, 200), at: clip(i.at, 30),
}));
const num = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
const cleanBriefing = (b) => (b && typeof b === 'object' && typeof b.at === 'string' ? {
  at: clip(b.at, 30), since: clip(b.since, 30), repos: num(b.repos), atLeast: b.atLeast === true,
  counts: { finished: num(b.counts?.finished), stuck: num(b.counts?.stuck), yes: num(b.counts?.yes), other: num(b.counts?.other) },
  finished: listOf(b.finished), stuck: listOf(b.stuck), yes: listOf(b.yes),
  unread: (Array.isArray(b.unread) ? b.unread : []).slice(0, 10).map((u) => ({ repo: clip(u?.repo, 210), error: clip(u?.error, 300) })),
  headline: clip(b.headline, 300),
} : null);
/** What is kept for one person, as stored: anything that does not belong is dropped, and an entry from before opens as it was. */
export const cleanEntry = (raw) => {
  const brief = cleanBriefing(raw?.last?.brief);
  return {
    on: raw?.on === true, show: raw?.show !== false,
    hour: Number.isInteger(raw?.hour) && raw.hour >= 0 && raw.hour <= 23 ? raw.hour : 8,
    tz: okZone(raw?.tz) ? raw.tz : '',
    titles: raw?.titles === true, ntfy: raw?.ntfy === true,
    devices: (Array.isArray(raw?.devices) ? raw.devices : []).filter(okDevice).slice(0, MAX_DEVICES).map((d) => ({ id: d.id, endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth, name: clip(d.name, 60), at: Number(d.at) || 0, fails: num(d.fails) })),
    last: brief && /^\d{4}-\d\d-\d\d$/.test(raw.last.day || '') ? { day: raw.last.day, since: Number(raw.last.since) || 0, brief } : null,
    seenDay: /^\d{4}-\d\d-\d\d$/.test(raw?.seenDay || '') ? raw.seenDay : '',
    sentSlot: /^\d{4}-\d\d-\d\dT\d\d$/.test(raw?.sentSlot || '') ? raw.sentSlot : '',
  };
};

/** On your own computer: one small file in the person's own folder. The mark that a brief was sent is kept in this process. */
export function fileBrief(file, sent = new Map(), now = Date.now) {
  return {
    get: async () => { try { return cleanEntry(JSON.parse(await readFile(file, 'utf8'))); } catch { return cleanEntry({}); } },
    put: async (entry) => { await mkdir(dirname(file), { recursive: true, mode: 0o700 }); await writeFile(`${file}.tmp`, JSON.stringify(cleanEntry(entry)), { mode: 0o600 }); await rename(`${file}.tmp`, file); },
    clear: async () => { sent.delete(file); await rm(file, { force: true }); },
    claim: async () => { if ((sent.get(file) || 0) > now()) return false; sent.set(file, now() + SENT_S * 1000); return true; },
    release: async () => { sent.delete(file); },
  };
}
/** Hosted: one sealed row per person, bound to its own place and never read unbound, and a mark every server sees that a brief was sent. */
export function vaultBrief(vault, user) {
  const who = user ? `u:${user}` : 'owner';
  const row = `gh-board:brief:${who}`; const mark = `gh-board:brief-sent:${who}`;
  return {
    get: async () => { if (!vault.configured) return cleanEntry({}); const v = await vault.command(['GET', row]); return cleanEntry(v ? vault.open(v, row) : {}); },
    put: async (entry) => { vault.needDb(); await vault.command(['SET', row, vault.seal(cleanEntry(entry), row)]); },
    clear: async () => { vault.needDb(); await vault.command(['DEL', row, mark]); },
    claim: async (slot) => { vault.needDb(); return (await vault.command(['SET', mark, String(slot), 'NX', 'EX', String(SENT_S)])) === 'OK'; },
    release: async () => { vault.needDb(); await vault.command(['DEL', mark]); },
  };
}

/* The people who asked for the brief to be sent: the only ones a scheduled run looks at. `id` is 'owner' or a member's id. */
const okPerson = (p) => p && typeof p.id === 'string' && /^[\w-]{1,64}$/.test(p.id);
export function fileRegistry(file) {
  let queue = Promise.resolve();
  const read = async () => { try { const v = JSON.parse(await readFile(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
  const change = (fn) => { const p = queue.then(async () => { const all = await read(); if (fn(all) === false) return; await mkdir(dirname(file), { recursive: true, mode: 0o700 }); await writeFile(`${file}.tmp`, JSON.stringify(all), { mode: 0o600 }); await rename(`${file}.tmp`, file); }); queue = p.catch(() => {}); return p; };
  return {
    list: async () => Object.entries(await read()).map(([id, login]) => ({ id, login: String(login || '') })).filter(okPerson),
    add: (id, login = '') => change((all) => { if (all[id] === login) return false; all[id] = login; }),
    remove: (id) => change((all) => { if (!(id in all)) return false; delete all[id]; }),
  };
}
export function vaultRegistry(vault) {
  const HASH = 'gh-board:brief:people';
  const at = (id) => `${HASH}#${id}`;
  return {
    async list() {
      if (!vault.configured) return [];
      const flat = (await vault.command(['HGETALL', HASH])) || [];
      const out = [];
      for (let i = 0; i + 1 < flat.length; i += 2) { const p = vault.open(flat[i + 1], at(flat[i])); if (p && String(p.id) === flat[i] && okPerson({ id: flat[i] })) out.push({ id: flat[i], login: String(p.login || '') }); }
      return out;
    },
    add: async (id, login = '') => { vault.needDb(); await vault.command(['HSET', HASH, String(id), vault.seal({ id: String(id), login }, at(id))]); },
    remove: async (id) => { if (vault.configured) await vault.command(['HDEL', HASH, String(id)]); },
  };
}

/* ------------------------------ the brief ------------------------------ */

/** One closed issue or pull request as GitHub lists it, cut to what the brief and "What's new" need. */
export const normClosed = (i) => ({
  number: i.number, title: String(i.title ?? ''), url: String(i.html_url ?? ''), pr: !!i.pull_request,
  at: (i.pull_request ? i.pull_request.merged_at : null) || i.closed_at || '', merged: !!i.pull_request?.merged_at,
  reason: String(i.state_reason ?? ''), by: String(i.user?.login ?? ''), bot: i.user?.type === 'Bot' || /\[bot\]$/.test(String(i.user?.login ?? '')),
  labels: (i.labels || []).map((l) => (typeof l === 'string' ? l : l?.name)).filter((l) => typeof l === 'string').slice(0, 30),
  closes: i.pull_request ? linkedIssue({ title: i.title, body: String(i.body ?? '').slice(0, 20000) }) : null,
});

/**
 * @param repos [{ repo, ok, error, items (that repository's inbox rows), closedOk, closed (normClosed), capped }]
 * @param since, now  milliseconds: the window is (since, now]
 */
export function buildBrief({ repos, since, now }) {
  const finished = []; const stuck = []; const yes = []; const unread = [];
  let other = 0; let atLeast = false; let read = 0;
  for (const r of repos) {
    if (!r.ok || !r.closedOk) unread.push({ repo: r.repo, error: clip(r.error || 'It could not be read.', 300) });
    if (r.ok) {
      read += 1;
      for (const i of r.items || []) {
        const row = { repo: r.repo, id: i.id, issue: i.issue ?? null, pr: i.pr ?? null, title: clip(i.title, 200), at: i.at || '' };
        if (i.kind === 'merge') yes.push({ ...row, note: i.ci === 'failure' ? 'Reviewed, but a check is failing' : i.ci === 'pending' ? 'Reviewed, checks still running' : 'Reviewed, waiting for your merge' });
        else if (i.kind === 'needs-human') stuck.push({ ...row, note: 'The agents stopped and ask for you' });
        else if (i.kind === 'stale-claim') stuck.push({ ...row, note: 'Gone quiet, with no pull request' });
      }
    }
    if (!r.closedOk) continue;
    if (r.capped) atLeast = true;
    const mine = [];
    for (const c of r.closed || []) {
      const at = Date.parse(c.at);
      if (!(at > since && at <= now)) continue;
      if (c.pr) { if (c.merged) mine.push({ repo: r.repo, id: '', issue: c.closes, pr: c.number, title: clip(c.title, 200), note: 'Merged', at: c.at }); else other += 1; }
      else if (c.reason === 'not_planned' || c.reason === 'duplicate') other += 1;
      else mine.push({ repo: r.repo, id: '', issue: c.number, pr: null, title: clip(c.title, 200), note: 'Closed', at: c.at });
    }
    // A merged pull request is named by the issue it closed when that is known: the issue says what was wanted.
    const named = new Map((r.closed || []).filter((c) => !c.pr).map((c) => [c.number, c.title]));
    for (const m of mine) if (m.pr && named.has(m.issue)) m.title = clip(named.get(m.issue), 200);
    // An issue closed by a pull request that was merged in the same window is one thing, not two.
    const carried = new Set(mine.filter((m) => m.pr && m.issue).map((m) => m.issue));
    finished.push(...mine.filter((m) => m.pr || !carried.has(m.issue)));
  }
  finished.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const brief = {
    at: new Date(now).toISOString(), since: new Date(since).toISOString(), repos: read, atLeast,
    counts: { finished: finished.length, stuck: stuck.length, yes: yes.length, other },
    finished: finished.slice(0, MAX_LISTED), stuck: stuck.slice(0, MAX_LISTED), yes: yes.slice(0, MAX_LISTED), unread,
  };
  return { ...brief, headline: headline(brief) };
}

/** "3 things got finished, 1 is stuck, 2 need your yes." Only what was counted, and "at least" where the count may be short. */
export function headline(b) {
  const { finished: f, stuck: s, yes: y } = b.counts;
  const parts = [];
  if (f) parts.push(`${b.atLeast ? 'at least ' : ''}${f} ${f === 1 ? 'thing' : 'things'} got finished`);
  if (s) parts.push(`${s} ${s === 1 ? 'is' : 'are'} stuck`);
  if (y) parts.push(`${y} ${y === 1 ? 'needs' : 'need'} your yes`);
  if (!parts.length) return !b.repos && b.unread.length ? 'Your repositories could not be read.' : 'Nothing new, and nothing waits on you.';
  return `${cap(parts.join(', '))}.`;
}
export const isQuiet = (b) => !b.counts.finished && !b.counts.stuck && !b.counts.yes;

/** What a notification shows, on a lock screen too: counts alone, and titles only for someone who chose them. */
export function lockText(b, { titles = false } = {}) {
  const { finished: f, stuck: s, yes: y } = b.counts;
  const body = [f && `${b.atLeast ? 'at least ' : ''}${f} finished`, s && `${s} stuck`, y && `${y} ${y === 1 ? 'needs' : 'need'} your yes`].filter(Boolean).join(' · ') || 'Nothing new';
  const named = titles ? [...b.yes, ...b.stuck].slice(0, 3).map((i) => clip(i.title, 60)) : [];
  return { title: 'Morning brief', body: [cap(body), ...named].join('\n') };
}

const tailOf = (endpoint) => createHash('sha256').update(endpoint).digest('hex').slice(0, 16);

/**
 * Everything is asked of `deps` at the moment it is needed, inside the request (or the scheduled run) of one person, so
 * each of these answers for that person alone:
 * @param deps.person   () => 'owner' or the member's id
 * @param deps.store    () => that person's entry (fileBrief or vaultBrief)
 * @param deps.repos    ({ current }) => the repositories to look at: pinned, the one on screen, the most recent
 * @param deps.inbox    (repos) => what loop/inbox.mjs gathers for them
 * @param deps.closed   (repo, sinceIso) => closed issues and pull requests updated since, as GitHub lists them
 * @param deps.keys     () => this board's push key pair, or null when it has none
 * @param deps.ntfy     () => the owner's own notify.mjs channel on their computer, (title, text) => sent?, or null for anyone else
 * @param deps.registry who asked for the brief to be sent
 * @param deps.schedule () => { kind: 'timer' | 'daily' | 'hourly' | 'off', utcHour }
 */
export function createBrief(deps) {
  const now = deps.now || Date.now;

  const queues = new Map(); const computing = new Map(); const tested = new Map();
  const ntfyOf = () => deps.ntfy?.() || null;
  // One person's entry is changed by one thing at a time, each starting from what is stored then.
  function change(fn) {
    const who = deps.person(); const st = deps.store();
    const mine = (queues.get(who) || Promise.resolve()).then(async () => { const next = cleanEntry(fn(await st.get())); await st.put(next); return next; });
    const settled = mine.catch(() => {}).then(() => { if (queues.get(who) === settled) queues.delete(who); });
    queues.set(who, settled);
    return mine;
  }

  async function compute(list, since) {
    const box = await deps.inbox(list);
    const sinceIso = new Date(since).toISOString();
    const rows = [];
    for (let i = 0; i < box.repos.length; i += BATCH) {
      rows.push(...await Promise.all(box.repos.slice(i, i + BATCH).map(async (r) => {
        const row = { repo: r.repo, ok: r.ok, error: r.error, items: box.items.filter((x) => x.repo === r.repo), closedOk: false, closed: [], capped: false };
        if (!r.ok) return row;
        try { const got = await deps.closed(r.repo, sinceIso); row.closed = got.map(normClosed); row.capped = got.length >= CLOSED_PAGE; row.closedOk = true; }
        catch (e) { row.error = plain(e); }
        return row;
      })));
    }
    return buildBrief({ repos: rows, since, now: now() });
  }
  const windowStart = (last) => (last ? Math.max(Date.parse(last.brief.at) || 0, now() - MAX_WINDOW_MS) : now() - FIRST_WINDOW_MS);

  /** The brief of today for whoever asks: the one already made today, else made now. `brief` is null for someone with no repositories yet. */
  async function today({ current = '', tz = '', fresh = false } = {}) {
    const who = deps.person();
    const s = await deps.store().get();
    const zone = s.tz || (okZone(tz) ? tz : 'UTC');
    const day = localTime(now(), zone).day;
    if (!s.show) return { show: false, brief: null, seen: true, day };
    if (s.last?.day === day && !fresh) return { show: true, brief: s.last.brief, seen: s.seenDay === day, day };
    if (computing.has(who)) return computing.get(who);
    const work = (async () => {
      const list = await deps.repos({ current });
      if (!list.length) return { show: true, brief: null, seen: true, day };
      const since = s.last?.day === day ? s.last.since : windowStart(s.last);
      const brief = await compute(list, since);
      // Nothing could be read at all: said, and not kept, so the next visit asks again.
      if (brief.repos) await change((cur) => ({ ...cur, tz: cur.tz || (okZone(tz) ? tz : ''), last: { day, since, brief } }));
      return { show: true, brief, seen: s.seenDay === day && s.last?.day === day, day };
    })();
    computing.set(who, work);
    try { return await work; } finally { computing.delete(who); }
  }
  /** "Got it": today's brief folds away until tomorrow. */
  async function seen({ tz = '' } = {}) {
    const s = await change((cur) => ({ ...cur, seenDay: localTime(now(), cur.tz || (okZone(tz) ? tz : 'UTC')).day }));
    return { seen: true, day: s.seenDay };
  }

  const extra = () => deps.extraHosts?.() || [];
  async function view(s) {
    const e = s || await deps.store().get();
    const keys = await deps.keys().catch(() => null);
    return {
      on: e.on, show: e.show, hour: e.hour, tz: e.tz, titles: e.titles,
      ...(ntfyOf() && { ntfy: e.ntfy }),
      devices: e.devices.map((d) => ({ id: d.id, name: d.name, at: d.at, tail: tailOf(d.endpoint) })), maxDevices: MAX_DEVICES,
      push: keys ? { ok: true, key: keys.publicKey } : { ok: false, key: '' },
      schedule: deps.schedule(),
    };
  }
  const sync = async (e) => { try { if (e.on) await deps.registry.add(deps.person(), deps.login?.() || ''); else await deps.registry.remove(deps.person()); } catch (err) { if (e.on) throw err; } };
  /** @param {{ on?: boolean, show?: boolean, hour?: number, tz?: string, titles?: boolean, ntfy?: boolean }} p */
  async function update(p = {}) {
    if (p.hour !== undefined && !(Number.isInteger(p.hour) && p.hour >= 0 && p.hour <= 23)) throw Object.assign(new Error('The hour is a whole number from 0 to 23.'), { http: 400 });
    if (p.tz !== undefined && !okZone(p.tz)) throw Object.assign(new Error('That is not a time zone.'), { http: 400 });
    const e = await change((cur) => ({
      ...cur,
      ...(p.on !== undefined && { on: p.on === true }), ...(p.show !== undefined && { show: p.show !== false }),
      ...(p.hour !== undefined && { hour: p.hour }), ...(p.tz !== undefined && { tz: p.tz }),
      ...(p.titles !== undefined && { titles: p.titles === true }), ...(p.ntfy !== undefined && { ntfy: !!ntfyOf() && p.ntfy === true }),
    }));
    if (p.on !== undefined) await sync(e);
    return view(e);
  }
  /** This device asks for the brief: its subscription is kept, and sending is switched on. */
  async function addDevice({ subscription, name = '', tz = '' } = {}) {
    if (!(await deps.keys().catch(() => null))) throw Object.assign(new Error('Push is not set up on this board.'), { http: 400 });
    const sub = checkSubscription(subscription, extra());
    const e = await change((cur) => {
      const rest = cur.devices.filter((d) => d.endpoint !== sub.endpoint);
      if (rest.length >= MAX_DEVICES) throw Object.assign(new Error(`The brief goes to up to ${MAX_DEVICES} devices. Remove one first.`), { http: 400 });
      return { ...cur, on: true, tz: cur.tz || (okZone(tz) ? tz : ''), devices: [...rest, { ...sub, id: randomBytes(8).toString('hex'), name: clip(name, 60) || 'A browser', at: now(), fails: 0 }] };
    });
    await sync(e);
    return view(e);
  }
  async function removeDevice({ id } = {}) {
    const e = await change((cur) => ({ ...cur, devices: cur.devices.filter((d) => d.id !== id) }));
    return view(e);
  }
  const pushOpts = async () => ({ keys: await deps.keys(), contact: deps.contact(), extra: extra(), fetchImpl: deps.fetchImpl || globalThis.fetch });
  /** One message to one device of theirs, on a press of "Send a test". */
  async function test({ id } = {}) {
    const who = deps.person();
    // A few in a minute, so nobody leans on a push service through this board.
    const recent = (tested.get(who) || []).filter((t) => t > now() - 60000);
    if (recent.length >= TESTS_A_MINUTE) throw Object.assign(new Error('That is enough tests for now. Try again in a minute.'), { http: 429, retryAfter: 60 });
    tested.delete(who); tested.set(who, [...recent, now()]); if (tested.size > 2000) tested.delete(tested.keys().next().value);
    const d = (await deps.store().get()).devices.find((x) => x.id === id);
    if (!d) throw Object.assign(new Error('That device is not on your list. Turn it on again here.'), { http: 400 });
    const r = await sendPush(d, { title: 'gh-board', body: 'Push works on this device.', url: '/' }, await pushOpts());
    if (r.gone) { await change((cur) => ({ ...cur, devices: cur.devices.filter((x) => x.id !== id) })); throw Object.assign(new Error('This device no longer takes messages from this board, so it was removed. Turn it on again here.'), { http: 409 }); }
    if (!r.ok) throw Object.assign(new Error(r.status ? `The push service answered ${r.status}. Try again in a moment.` : 'The push service could not be reached. Try again in a moment.'), { http: 503 });
    return { ok: true };
  }

  /**
   * A scheduled run, for the one person whose scope this is called in. Sends at most once per chosen hour, and never
   * twice inside SENT_S whatever runs twice. Resolves to what happened: 'off', 'nowhere' (no device), 'done' (already
   * sent), 'quiet' (nothing to say, so nothing was sent), 'sent', or 'failed' (no device could be reached).
   */
  async function sendDue() {
    const st = deps.store();
    const s = await st.get();
    if (!s.on) return 'off';
    const ntfy = s.ntfy ? ntfyOf() : null;
    if (!s.devices.length && !ntfy) return 'nowhere';
    const zone = s.tz || 'UTC';
    const slot = slotOf(now(), zone, s.hour);
    if (s.sentSlot === slot) return 'done';
    if (!(await st.claim(slot))) return 'done';
    let reached = 0; let tried = false;
    try {
      const day = localTime(now(), zone).day;
      let brief = s.last?.day === day ? s.last.brief : null;
      let since = s.last?.day === day ? s.last.since : windowStart(s.last);
      if (!brief) {
        const list = await deps.repos({});
        brief = list.length ? await compute(list, since) : null;
        if (brief && !brief.repos) throw new Error('Nothing could be read.'); // asked again at the next run
      }
      const dropped = new Set(); const failed = new Set(); const ok = new Set();
      if (brief && !isQuiet(brief)) {
        tried = true;
        const text = lockText(brief, s);
        const opts = s.devices.length ? await pushOpts() : null;
        await Promise.all(s.devices.map(async (d) => {
          const r = opts.keys ? await sendPush(d, { ...text, url: '/?brief=1', tag: 'brief' }, opts) : { ok: false, gone: false };
          if (r.ok) { reached += 1; ok.add(d.id); } else if (r.gone) dropped.add(d.id); else failed.add(d.id);
        }));
        if (ntfy) try { if (await ntfy(text.title, text.body)) reached += 1; } catch { /* the devices still got theirs */ }
      }
      await change((cur) => ({
        ...cur, sentSlot: slot,
        last: brief && cur.last?.day !== day ? { day, since, brief } : cur.last,
        // An expired subscription goes; one that keeps failing goes after a few days.
        devices: cur.devices.filter((d) => !dropped.has(d.id)).map((d) => (ok.has(d.id) ? { ...d, fails: 0 } : failed.has(d.id) ? { ...d, fails: d.fails + 1 } : d)).filter((d) => d.fails < MAX_FAILS),
      }));
      return !tried ? 'quiet' : reached ? 'sent' : 'failed';
    } catch (e) {
      if (!reached) await st.release().catch(() => {});
      throw e;
    }
  }

  return { today, seen, view: () => view(), update, addDevice, removeDevice, test, sendDue };
}

/**
 * One scheduled run over everyone who asked for the brief. People are taken a few at a time, each inside `each(person)`
 * (which enters that person's own scope and answers what happened). One person's failure, or slowness, is theirs alone;
 * whoever is not reached before the time is up is left for the next run.
 */
export async function runDue({ registry, each, now = Date.now, budgetMs = 240_000, personMs = 60_000, lanes = 4 }) {
  const started = now();
  const people = await registry.list();
  const out = { people: people.length, sent: 0, quiet: 0, done: 0, off: 0, nowhere: 0, gone: 0, failed: 0, left: 0 };
  let next = 0;
  const lane = async () => {
    while (next < people.length) {
      const p = people[next++];
      if (now() - started > budgetMs) { out.left += 1; continue; }
      let timer;
      try {
        const r = await Promise.race([each(p), new Promise((_, no) => { timer = setTimeout(() => no(new Error('too slow')), personMs); })]);
        out[r in out ? r : 'failed'] += 1;
      } catch { out.failed += 1; }
      finally { clearTimeout(timer); }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, lanes) }, lane));
  return out;
}
