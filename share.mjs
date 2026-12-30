// The two parts of the board a person without a sign-in can reach: a client page (a link that shows the progress of
// one repository) and the feedback button (a small script a person adds to an app of theirs).
//
// What keeps them from leading anywhere else:
// - Exact addresses only (`handles`). Whatever else is asked goes through the sign-in as before.
// - No session is read here and no GitHub token is ever used here. A client page is drawn from a snapshot that its
//   person made and stored while signed in; a stranger reloading it costs GitHub nothing.
// - A link is 24 random bytes and a mark only this board can make; the board keeps only its SHA-256. A made-up link
//   is turned away by its mark, before the store is asked anything. Each link, and each person, has a count of its
//   own: there is none the whole board shares, so nobody's flood closes another's page.
// - It It can be switched off, replaced, given an end date
//   and a passcode, and stops by itself when it was not refreshed for STALE_DAYS, when its repository could not be
//   reached at a refresh, and at once when its person is removed (their entries are deleted, and each view asks again).
// - What visitors write is kept as text for the person's Inbox. Nothing here writes to GitHub.
// - Every count is kept where all servers see it; when it cannot be kept, the request is refused.
import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { lookAlikes } from './chat-extras.mjs';
import { clientPage, passcodePage, gonePage, PAGE_CSP, WIDGET } from './share-pages.mjs';

export const LIMITS = {
  pages: 5, // client pages one person keeps
  projects: 5, // feedback buttons one person keeps
  inbox: 200, // messages from visitors one person keeps; beyond it new ones are refused until some are cleared
  inboxPerSource: 40, // of them, from one page or one button: one link cannot fill the inbox
  merged: 5, mergedText: 300, // texts kept under a group of reports that look alike, and how much of each
  items: 60, // rows on one client page
  doneShown: 20, // of them, finished ones
  labels: 8, origins: 5,
  title: 80, intro: 600, itemText: 160, body: 400, comment: 1000, name: 60, address: 300,
  form: 8000, report: 6000, // bytes of one request from a visitor
  staleDays: 7, // a page not refreshed for this long stops showing
  autoMinutes: 60, // a page kept up to date is read again at most this often, and only while its person uses the board
  perAddressMinute: 90, // every public request of one address, on one server
  viewsPerPageDay: 600, // requests one page's link is answered for in a day; counted for that link alone
  postsPerKeyDay: 1000, // the same for one feedback button's key
  publicPerPersonDay: 2000, // and for everything of one person together. There is no count the whole board shares: nobody can use up another's.
  triesPerAddress: 5, // passcodes one address may try at one page in TRY_S
  triesPerPage: 30, // tries at one page in TRY_S after which each address gets one try, not five
  triesPerPageDay: 300, // tries at one page in a day, from wherever: the most guesses a passcode ever faces. Past it nobody new gets in that day; whoever is in stays in.
  passMin: 8, passDays: 7, // a passcode's shortest length; how long a typed one lasts in that browser
  readMs: 5000, // how long a visitor's request may take to arrive
  wordsPerAddress: 5, // comments or reports from one address in WORDS_S
  wordsPerPageDay: 40, reportsPerProjectDay: 100, visitorPerPersonDay: 300,
};
const TRY_S = 15 * 60; const WORDS_S = 10 * 60; const DAY_S = 86400;
const FORM_MIN_MS = 2000; const FORM_MAX_MS = 12 * 3600e3;

const TOKEN = /^[A-Za-z0-9_-]{43}$/; const KEY = /^[A-Za-z0-9_-]{22}$/;
const PAGE_PATH = /^\/c\/([A-Za-z0-9_-]{43})(?:\/(unlock|say))?$/;
const FB_PATH = /^\/fb\/([A-Za-z0-9_-]{22})(?:\/(start))?$/;
/** Is this one of the addresses a stranger is answered at? Method and whole path, nothing looser. */
export function handles(method, pathname) {
  if (method === 'GET' && pathname === '/feedback.js') return true;
  let m;
  if ((m = PAGE_PATH.exec(pathname))) return m[2] ? method === 'POST' : method === 'GET';
  if ((m = FB_PATH.exec(pathname))) return m[2] ? method === 'GET' : method === 'POST' || method === 'OPTIONS';
  return false;
}

const say = (http, message) => Object.assign(new Error(message), { http });
const sha = (v) => createHash('sha256').update(v).digest('hex');
const clean = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '').trim().slice(0, max);
const line = (v, max) => clean(v, max * 2).replace(/\s+/g, ' ').slice(0, max).trim();
const uniq = (list, key = (x) => x) => { const seen = new Set(); return list.filter((x) => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true; }); };
const newId = () => randomBytes(8).toString('hex');
const okId = (v) => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v);
const scryptAsync = (pass, salt) => new Promise((resolve, reject) => scrypt(pass, salt, 32, (e, k) => (e ? reject(e) : resolve(k))));

/* ------------------------------ what is removed ------------------------------ */

// Every pattern here runs in time proportional to the text: no pattern can start a long scan from each character.
const SCRUB_MAX = 8000;
const KNOWN = [
  /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}/g, /\bglpat-[A-Za-z0-9_-]{16,}/g, /\b[spr]k[-_](?:live|test)[-_][A-Za-z0-9]{10,}/g, /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bwhsec_[A-Za-z0-9]{16,}/g, /\bAIza[A-Za-z0-9_-]{30,}/g, /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g, /\bnpm_[A-Za-z0-9]{20,}/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/g, /\b[0-9a-f]{32,}\b/gi,
  /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]{0,4000}?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g, /\b\d{3}-\d{2}-\d{4}\b/g,
];
const WORD = 'pass(?:word|wd|code)?|pwd|pw|secret|token|api[ _-]?key|access[ _-]?key|private[ _-]?key|auth(?:orization)?|session(?:[ _-]?id)?|sid|cookie|otp|pin(?:[ _-]?code)?|credentials?|cvv|cvc';
const GIVEN = new RegExp(`\\b(${WORD})(\\s*[=:]\\s*)("[^"\\n]*"|'[^'\\n]*'|[^\\s,;]+)`, 'gi'); // password=x, pwd: x
const PHRASE = /\b(pass ?phrase)(\s*(?:[=:]|is)\s*)([^\n,;]{1,200})/gi; // several words: the rest of the line
const SAID = new RegExp(`\\b(${WORD}|pass ?phrase)(\\s+(?:is|was|are)\\s+)(\\S+)`, 'gi'); // "my password is x"
const BELOW = new RegExp(`\\b(${WORD}|pass ?phrase)([ \\t]*\\n[ \\t]*)(\\S+)(?=[ \\t]*(?:\\n|$))`, 'gi'); // the word, then the value alone on the next line
const BESIDE = new RegExp(`\\b(${WORD})([ \\t]+)(\\S{4,})`, 'gi'); // "otp 493021": the word, then something with a digit in it
const PAIR = /\b((?:log ?in|user(?:name)?|credentials?|account)\b[ \t:=]{0,3}[^\s/]{1,60}[ \t]{0,3}\/[ \t]{0,3})(\S+)/gi; // "login bob / x"
// What follows "password is" when a person is describing a fault, not giving the password.
const PLAIN = new Set('not wrong incorrect invalid required missing too being shown empty never always also still now the a an in on my your our correct right visible hidden rejected accepted refused broken long short weak ok fine saved reset expired sent displayed there here that this what it changed gone lost stored needed asked'.split(' '));
const luhn = (digits) => { let sum = 0; for (let i = digits.length - 1, twice = false; i >= 0; i--, twice = !twice) { let d = digits.charCodeAt(i) - 48; if (twice) { d *= 2; if (d > 9) d -= 9; } sum += d; } return sum % 10 === 0; };
const count = (s, re) => (s.match(re) || []).length;
/**
 * Text from a visitor with what looks like a secret taken out: known token shapes, "password=..." and "password is ...",
 * a name and password in an address, card numbers, long random strings, and whatever follows a ? or # in an address.
 * A best effort: a secret written in a way not thought of here stays. At most SCRUB_MAX characters are looked at; the rest is dropped.
 */
export function scrubSecrets(text) {
  let t = String(text ?? '').slice(0, SCRUB_MAX);
  t = t.replace(/\b([a-z][a-z0-9+.-]{1,15}:\/\/)[^\s/@:]{1,100}:[^\s/@]{1,200}@/gi, '$1'); // https://name:password@host
  t = t.replace(/(^|[\s(<"'])[^\s/@:]{1,60}:[^\s/@:]{1,100}@(?=[A-Za-z0-9-]{1,63}\.[A-Za-z0-9.-]{2,})/g, '$1[removed]@'); // name:password@host
  t = t.replace(/https?:\/\/\S+/gi, (m) => { const at = m.search(/[?#]/); return at < 0 ? m : m.slice(0, at); });
  t = t.replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [removed]');
  t = t.replace(PHRASE, '$1$2[removed]').replace(GIVEN, '$1$2[removed]');
  const unlessPlain = (m, word, gap, value) => (PLAIN.has(value.toLowerCase().replace(/[^a-z]/g, '')) ? m : `${word}${gap}[removed]`);
  t = t.replace(SAID, unlessPlain).replace(BELOW, unlessPlain).replace(PAIR, '$1[removed]');
  t = t.replace(BESIDE, (m, word, gap, value) => (/\d/.test(value) ? `${word}${gap}[removed]` : m));
  for (const p of KNOWN) t = t.replace(p, '[removed]');
  t = t.replace(/\b\d(?:[ -]?\d){12,18}\b/g, (m) => (luhn(m.replace(/\D/g, '')) ? '[removed]' : m)); // a card number
  t = t.replace(/[A-Za-z0-9]{20,}/g, (m) => (count(m, /\d/g) >= 3 && count(m, /[A-Za-z]/g) >= 3 ? '[removed]' : m));
  t = t.replace(/[A-Za-z0-9_+-]{32,}={0,2}/g, (m) => (/\d/.test(m) && /[a-z]/.test(m) && /[A-Z]/.test(m) ? '[removed]' : m));
  return t;
}
const GONE = '-removed-'; // in an address: no character that means something to GitHub's markup
const AFTER_PERSON = /^(?:u|user|users|profile|profiles|account|accounts|member|members|people|~)$/i; // the next part is somebody's name
const AFTER_SECRET = /^(?:reset|invite|invitation|invitations|token|verify|verification|confirm|activate|magic|auth|session|share|shared|key|password|unsubscribe|join|callback|otp|code|s|c)$/i; // the next part is often a one-time code
const secretPart = (seg, before) => {
  let s = seg; try { s = decodeURIComponent(seg); } catch { /* as it is */ }
  if (s.includes('@') || AFTER_PERSON.test(before)) return true;
  if (AFTER_SECRET.test(before) && !/^[a-z-]{1,30}$/.test(s)) return true;
  if (scrubSecrets(s) !== s) return true;
  return s.length >= 10 && /^[A-Za-z0-9_.~=-]+$/.test(s) && count(s, /\d/g) >= 2 && count(s, /[A-Za-z]/g) >= 2;
};
/**
 * A page address as it is kept: scheme, host and path only. Parts of the path that look like a secret or a person's
 * name are replaced, what follows a ";" is dropped, and every character that could be markup is written as %XX.
 * '' when it is not a web address.
 */
export function scrubAddress(raw) {
  let u; try { u = new URL(String(raw ?? '').slice(0, 2000)); } catch { return ''; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
  let before = '';
  const path = u.pathname.split('/').slice(0, 40).map((part) => {
    const seg = part.split(';')[0]; const hide = !!seg && secretPart(seg, before); before = hide ? '' : seg;
    return hide ? GONE : seg.replace(/[^A-Za-z0-9._~%-]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  }).join('/');
  return `${u.protocol}//${u.host.replace(/[^A-Za-z0-9.:[\]-]/g, '')}${path}`.slice(0, LIMITS.address);
}
/** "Chrome 126 on Windows": the browser's name, not the long line it sends. */
export function browserName(ua) {
  const s = String(ua ?? '').slice(0, 400);
  const v = (re) => (re.exec(s)?.[1] || '');
  const os = /Windows/.test(s) ? 'Windows' : /Android/.test(s) ? 'Android' : /iPhone|iPad|iPod/.test(s) ? 'iOS' : /Mac OS X|Macintosh/.test(s) ? 'macOS' : /Linux|X11/.test(s) ? 'Linux' : '';
  const b = /Edg\//.test(s) ? `Edge ${v(/Edg\/(\d+)/)}` : /OPR\//.test(s) ? `Opera ${v(/OPR\/(\d+)/)}` : /Firefox\//.test(s) ? `Firefox ${v(/Firefox\/(\d+)/)}` : /Chrome\//.test(s) ? `Chrome ${v(/Chrome\/(\d+)/)}` : /Safari\//.test(s) ? `Safari ${v(/Version\/(\d+)/)}` : '';
  return b ? `${b.trim()}${os ? ` on ${os}` : ''}` : 'Unknown browser';
}
/** A web origin a person lists for their feedback button: https anywhere, http only for this computer. Throws in plain words. */
export function cleanOrigin(raw) {
  const text = String(raw ?? '').trim();
  let u; try { u = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`); } catch { throw say(400, `"${text.slice(0, 60)}" is not a web address. Write it like https://myapp.example`); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw say(400, `"${text.slice(0, 60)}" must start with https:// (http:// works only for localhost).`);
  if (u.username || u.password) throw say(400, 'An address with a name or password in it cannot be used.');
  return u.origin.toLowerCase();
}

/* --------------------------------- stores -------------------------------- */

/** Hosted: hashes in the database. Every value is sealed and bound to its own hash and field (vault.mjs), so one copied elsewhere opens as nothing. */
export function vaultHashes(vault) {
  const at = (h, f) => `${h}#${f}`;
  return {
    get: async (h, f) => { if (!vault.configured) return null; const [v] = (await vault.command(['HMGET', h, f])) || []; return v ? vault.open(v, at(h, f)) : null; },
    all: async (h) => {
      if (!vault.configured) return [];
      const flat = (await vault.command(['HGETALL', h])) || []; const out = [];
      for (let i = 0; i + 1 < flat.length; i += 2) { const v = vault.open(flat[i + 1], at(h, flat[i])); if (v) out.push([flat[i], v]); }
      return out;
    },
    set: async (h, f, v) => { vault.needDb(); await vault.command(['HSET', h, f, vault.seal(v, at(h, f))]); },
    del: async (h, f) => { vault.needDb(); await vault.command(['HDEL', h, f]); },
    len: async (h) => (vault.configured ? Number(await vault.command(['HLEN', h])) || 0 : 0),
    drop: async (h) => { vault.needDb(); await vault.command(['DEL', h]); },
  };
}
/** On your own computer: one small file per hash, in the folder `fileOf` names (the person's own, or the board's for the index). */
export function fileHashes(fileOf) {
  const queues = new Map();
  const serial = (file, fn) => { const p = (queues.get(file) || Promise.resolve()).then(fn); const settled = p.catch(() => {}).then(() => { if (queues.get(file) === settled) queues.delete(file); }); queues.set(file, settled); return p; };
  const load = async (file) => { try { const v = JSON.parse(await readFile(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
  const save = async (file, all) => { await mkdir(dirname(file), { recursive: true, mode: 0o700 }); await writeFile(`${file}.tmp`, JSON.stringify(all), { mode: 0o600 }); await rename(`${file}.tmp`, file); };
  const change = (h, fn) => { const file = fileOf(h); return serial(file, async () => { const all = await load(file); if (fn(all) !== false) await save(file, all); }); };
  return {
    get: (h, f) => serial(fileOf(h), async () => (await load(fileOf(h)))[f] ?? null),
    all: (h) => serial(fileOf(h), async () => Object.entries(await load(fileOf(h)))),
    set: (h, f, v) => change(h, (all) => { all[f] = v; }),
    del: (h, f) => change(h, (all) => { if (!(f in all)) return false; delete all[f]; return true; }),
    len: (h) => serial(fileOf(h), async () => Object.keys(await load(fileOf(h))).length),
    drop: (h) => serial(fileOf(h), () => rm(fileOf(h), { force: true })),
  };
}
const HASH = { mine: (who) => `gh-board:share:${who}`, inbox: (who) => `gh-board:share-in:${who}`, index: 'gh-board:share-index' };
/** Where each hash lives as a file. `dirOf(who)`: that person's own folder ('owner': the board's). */
export const shareFiles = (dirOf) => (h) => {
  if (h === HASH.index) return join(dirOf('owner'), '.share-index.json');
  const m = /^gh-board:share(-in)?:(owner|u:[\w-]{1,80})$/.exec(h);
  if (!m) throw new Error('Not a place of the share store.');
  return join(dirOf(m[2]), m[1] ? '.share-inbox.json' : '.share.json');
};
/** A secret of this board for signing, kept beside its data when the board has no access key to derive one from. */
export function localSecret(dir) {
  const file = join(dir, '.share-secret');
  try { const s = readFileSync(file, 'utf8').trim(); if (s.length >= 32) return s; } catch { /* made below */ }
  const s = randomBytes(32).toString('base64url');
  try { mkdirSync(dir, { recursive: true }); writeFileSync(file, s, { mode: 0o600 }); } catch { /* lasts until the server stops */ }
  return s;
}

/* -------------------------------- snapshot ------------------------------- */

const lower = (s) => String(s).toLowerCase();
const labelNames = (i) => (i.labels || []).map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean);
/** Is this GitHub's way of saying the repository cannot be reached by this person any more (gone, private to others, access taken away)? */
export const unreachable = (e) => { const t = String(e?.message || e); return /GitHub (401|404|410|451)\b/.test(t) || (/GitHub 403\b/.test(t) && !/rate limit|secondary|abuse/i.test(t)) || /rejected the token|single sign-on|No GitHub account/i.test(t); };

/** What a person chose to show, as stored. Throws in plain words when there is no title or nothing is chosen. */
export function cleanConf(b = {}) {
  const title = line(b.title, LIMITS.title);
  if (!title) throw say(400, 'Give the page a title.');
  const mode = b.mode === 'issues' ? 'issues' : 'labels';
  const labels = uniq((Array.isArray(b.labels) ? b.labels : []).map((l) => line(l, 100)).filter(Boolean), lower).slice(0, LIMITS.labels);
  const issues = uniq((Array.isArray(b.issues) ? b.issues : []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0)).slice(0, LIMITS.items);
  if (mode === 'labels' ? !labels.length : !issues.length) throw say(400, mode === 'labels' ? 'Choose at least one label. Nothing is shown until you do.' : 'Choose at least one issue. Nothing is shown until you do.');
  const names = {};
  for (const [n, t] of Object.entries(b.names && typeof b.names === 'object' ? b.names : {}).slice(0, 200)) { const text = line(t, LIMITS.itemText); if (/^[1-9]\d{0,9}$/.test(n) && text && Object.keys(names).length < LIMITS.items) names[n] = text; }
  return {
    title, intro: clean(b.intro, LIMITS.intro), mode, labels: mode === 'labels' ? labels : [], issues: mode === 'issues' ? issues : [],
    showLabels: uniq((Array.isArray(b.showLabels) ? b.showLabels : []).map((l) => line(l, 100)).filter(Boolean), lower).slice(0, LIMITS.labels),
    showText: b.showText === true, names,
  };
}
/**
 * An issue's own text as a client may read it, when the person asked for that: no code, no usernames, no addresses' tails, cut short.
 * Only the start of the text is looked at, and each pattern runs in time proportional to it.
 */
export function excerpt(body) {
  const t = String(body ?? '').slice(0, 6000).replace(/\r\n?/g, '\n').replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/~~~[\s\S]*?(?:~~~|$)/g, ' ').replace(/`[^`\n]*`/g, ' ').replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/!?\[([^\][\n]*)\]\([^()\s]*\)/g, '$1').replace(/(^|[^\w/])@[A-Za-z0-9][A-Za-z0-9-]{0,38}(\/[\w-]{1,100})?/g, '$1someone').replace(/^[#>\s]+/gm, '').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
  const cut = scrubSecrets(t);
  return cut.length > LIMITS.body ? `${cut.slice(0, LIMITS.body).replace(/\s+\S*$/, '')}…` : cut;
}

/**
 * Reads the chosen issues with the person's own GitHub client and keeps only what the page shows.
 * @param github { gh, paged } bound to the account that person uses for the repository
 * @param o.columns, o.prefix the board's columns and the label prefix that puts an issue in one
 * @param o.keyOf (number) => the name an item goes by on the page instead of its number
 */
export async function buildSnapshot(conf, repo, github, { columns = [], prefix = 'status:', keyOf, now = Date.now } = {}) {
  let raw = [];
  if (conf.mode === 'labels') {
    const want = new Set(conf.labels.map(lower));
    for (const l of conf.labels) raw.push(...await github.paged(`/repos/${repo}/issues?state=all&sort=updated&labels=${encodeURIComponent(l)}`, 1));
    raw = raw.filter((i) => labelNames(i).some((n) => want.has(lower(n)))); // asked of each issue again: what comes back is not taken on trust
  } else {
    const want = new Set(conf.issues);
    raw = (await github.paged(`/repos/${repo}/issues?state=all&sort=updated`, 2)).filter((i) => want.has(i.number));
    for (const n of conf.issues.filter((x) => !raw.some((i) => i.number === x)).slice(0, 20)) {
      try { const i = await github.gh(`/repos/${repo}/issues/${n}`); if (i?.number === n) raw.push(i); }
      catch (e) { if (!/GitHub (404|410)\b/.test(String(e?.message))) throw e; } // an issue that is gone is left out; a repository that is gone fails above
    }
  }
  raw = uniq(raw.filter((i) => i && Number.isSafeInteger(i.number) && !i.pull_request), (i) => i.number);
  const cols = columns.map(lower); const last = cols.length - 1; const early = cols.length >= 4 ? 1 : 0;
  const groupOf = (i) => {
    if (i.state === 'closed') return 'done';
    const status = labelNames(i).map(lower).find((n) => n.startsWith(lower(prefix)));
    if (!status) return 'next';
    const v = status.slice(prefix.length).trim(); const at = cols.indexOf(v);
    if (at >= 0) return at === last ? 'done' : at <= early ? 'next' : 'doing';
    return /claim|progress|review|changes|approved|doing|working|active/.test(v) ? 'doing' : 'next';
  };
  const shown = new Set(conf.showLabels.map(lower));
  const when = (i) => Date.parse(i.closed_at || i.updated_at || 0) || 0;
  const all = raw.map((i) => ({
    k: keyOf(i.number), n: i.number, group: groupOf(i), at: when(i),
    text: conf.names[i.number] || line(i.title, LIMITS.itemText) || 'Untitled',
    labels: labelNames(i).filter((n) => shown.has(lower(n))).map((n) => line(n, 60)).slice(0, LIMITS.labels),
    body: conf.showText ? excerpt(i.body) : '',
  }));
  const by = (g) => all.filter((i) => i.group === g);
  const doing = by('doing').sort((a, b) => b.at - a.at); const next = by('next').sort((a, b) => a.n - b.n); const done = by('done').sort((a, b) => b.at - a.at);
  const kept = [...doing, ...next].slice(0, LIMITS.items - Math.min(done.length, LIMITS.doneShown));
  const doneKept = done.slice(0, Math.min(LIMITS.doneShown, LIMITS.items - kept.length));
  return { at: now(), items: [...kept, ...doneKept].map(({ at, ...i }) => i), moreDone: done.length - doneKept.length, left: doing.length + next.length - kept.length };
}

/* ---------------------------------- share --------------------------------- */

/**
 * @param o.store    vaultHashes(...) or fileHashes(...)
 * @param o.counters the board's shared counters (limits.mjs): hit(key, ttl) -> the count
 * @param o.secret   what stamps and passcode cookies are signed with
 * @param o.alive    (who) => is this person still on the board; asked on every public request. Throws when the list cannot be read.
 * @param o.columns, o.prefix the board's columns
 */
export function createShare({ store, counters, secret, alive = async () => true, columns = [], prefix = 'status:', now = Date.now, limits = LIMITS, hosted = false, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const L = { ...LIMITS, ...limits };
  const mac = (...parts) => createHmac('sha256', `gh-board share v1\n${secret}`).update(parts.join('\n')).digest('base64url');
  const same = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
  const itemKey = (pageId) => (n) => mac('item', pageId, n).slice(0, 12);
  // A link or key: random bytes, then a mark made from them with this board's secret. Checking the mark costs the store nothing.
  const SHAPE = { p: [24, 8], f: [10, 6] };
  const markOf = (kind, body) => createHmac('sha256', `gh-board share link v1\n${secret}`).update(`${kind}\n`).update(body).digest();
  const mint = (kind) => { const [n, m] = SHAPE[kind]; const body = randomBytes(n); return Buffer.concat([body, markOf(kind, body).subarray(0, m)]).toString('base64url'); };
  /** Was this link or key made by this board? One written in another way than the board writes it is not. */
  const minted = (kind, token) => {
    const [n, m] = SHAPE[kind]; const raw = Buffer.from(String(token), 'base64url');
    return raw.length === n + m && raw.toString('base64url') === token && timingSafeEqual(raw.subarray(n), markOf(kind, raw.subarray(0, n)).subarray(0, m));
  };

  /* ---- counts ---- */
  const over = new Map(); // a count already past its limit in its window: not asked of the store again
  /** One more of `name` for `id` in this window. False when that is more than `max`. Throws when it cannot be counted. */
  async function under(name, id, windowS, max) {
    const w = Math.floor(now() / 1000 / windowS); const key = `gh-board:rl:pub:${name}:${id}:${w}`;
    if (over.has(key)) return false;
    if (await counters.hit(key, windowS + 5) <= max) return true;
    over.set(key, 1); if (over.size > 2000) over.delete(over.keys().next().value);
    return false;
  }
  const knocks = new Map(); // address -> { n, x }: free, and only this server's
  function knock(addr) {
    const t = now(); let k = knocks.get(addr);
    if (!k || k.x <= t) { k = { n: 0, x: t + 60000 }; knocks.set(addr, k); if (knocks.size > 5000) for (const [a, v] of knocks) if (v.x <= t) knocks.delete(a); if (knocks.size > 8000) knocks.clear(); }
    k.n += 1;
    return k.n <= L.perAddressMinute;
  }

  /* ---- a person's own records ---- */
  const view = (p) => {
    const shown = p.live || p.draft; const snap = p.live?.snap;
    const count = (s, g) => (s ? s.items.filter((i) => i.group === g).length + (g === 'done' ? s.moreDone || 0 : 0) : 0);
    return {
      id: p.id, repo: p.repo, title: shown?.conf.title || '', conf: (p.draft || p.live)?.conf || null, published: !!p.live, draft: !!p.draft, link: !!p.hash,
      enabled: p.enabled !== false, until: p.until || 0, ended: !!p.until && p.until <= now(), passcode: !!p.pass, comments: p.comments !== false, auto: p.auto !== false,
      paused: p.paused || '', error: p.error || '', updatedAt: snap?.at || 0, stale: !!snap && now() - snap.at > L.staleDays * DAY_S * 1000,
      counts: snap ? { doing: count(snap, 'doing'), next: count(snap, 'next'), done: count(snap, 'done') } : null,
    };
  };
  const projectView = (f) => ({ id: f.id, repo: f.repo, name: f.name, origins: f.origins, key: f.key, enabled: f.enabled !== false, createdAt: f.createdAt });
  const mine = async (who) => { const pages = []; const projects = []; for (const [f, v] of await store.all(HASH.mine(who))) (f.startsWith('p:') ? pages : projects).push(v); return { pages, projects }; };
  async function pageOf(who, id) {
    if (!okId(id)) throw say(400, 'That page is not one of yours.');
    const p = await store.get(HASH.mine(who), `p:${id}`);
    if (!p || p.id !== id) throw say(400, 'That page is not one of yours.');
    return p;
  }
  async function projectOf(who, id) {
    if (!okId(id)) throw say(400, 'That feedback button is not one of yours.');
    const f = await store.get(HASH.mine(who), `f:${id}`);
    if (!f || f.id !== id) throw say(400, 'That feedback button is not one of yours.');
    return f;
  }
  const savePage = (who, p) => store.set(HASH.mine(who), `p:${p.id}`, p);
  /** The rows of a page for its own person: with the issue number, so they can put it in their own words. */
  const rows = (shown) => (shown?.snap ? shown.snap.items.map((i) => ({ n: i.n, text: i.text, group: i.group })) : []);
  const html = (shown, comments) => clientPage({ title: shown.conf.title, intro: shown.conf.intro, snap: shown.snap, comments, now: now() });
  /** A new record of `kind` ('p' or 'f'), unless this person has as many as they may keep. Counted again after it is written: of several made at once, those past the limit step back. */
  async function add(who, kind, record, max, full) {
    const count = async () => (await mine(who))[kind === 'p' ? 'pages' : 'projects'].length;
    if (await count() >= max) throw say(400, full);
    await store.set(HASH.mine(who), `${kind}:${record.id}`, record);
    if (await count() > max) { await store.del(HASH.mine(who), `${kind}:${record.id}`); throw say(400, full); }
  }
  const newLink = async (who, kind, id, old) => {
    const token = mint(kind);
    const hash = sha(`${kind}\n${token}`);
    await store.set(HASH.index, hash, { who, kind, id });
    if (old) await store.del(HASH.index, old);
    return { token, hash };
  };
  /** Read one page again from GitHub, as its person. A repository that cannot be reached any more stops the page; other trouble leaves it as it was. */
  async function readAgain(who, p, github) {
    p.tried = now();
    try {
      p.live.snap = await buildSnapshot(p.live.conf, p.repo, await github(p.repo), { columns, prefix, keyOf: itemKey(p.id), now });
      p.paused = ''; p.error = '';
    } catch (e) {
      if (unreachable(e)) { p.paused = 'unreachable'; p.live.snap = null; p.error = 'The repository could not be read with your GitHub account, so the page was stopped. Connect an account that can read it, then press Update.'; }
      else p.error = 'GitHub could not be read just now. The page still shows the last copy.';
      await savePage(who, p);
      throw say(p.paused ? 409 : 503, p.error);
    }
    await savePage(who, p);
  }

  const person = {
    /** Everything of this person for one repository, and what they may keep. */
    async list(who, repo) {
      const { pages, projects } = await mine(who); const here = (r) => !repo || lower(r.repo) === lower(repo);
      return { pages: pages.filter(here).map(view), projects: projects.filter(here).map(projectView), used: { pages: pages.length, projects: projects.length }, limits: { pages: L.pages, projects: L.projects, inbox: L.inbox, staleDays: L.staleDays, autoMinutes: L.autoMinutes, items: L.items } };
    },
    /** One page with the exact HTML a client gets (and that of the draft, when there is one). */
    async show(who, id) {
      const p = await pageOf(who, id);
      return { page: view(p), html: p.live?.snap ? html(p.live, p.comments !== false) : '', draftHtml: p.draft ? html(p.draft, p.comments !== false) : '', items: rows(p.draft || p.live) };
    },
    /** Read the chosen issues now and keep the result as a draft: the page as it would be, shown to nobody yet. */
    async preview(who, body, github) {
      const conf = cleanConf(body);
      const p = body.id ? await pageOf(who, body.id) : { id: newId(), repo: body.repo, createdAt: now(), draft: null, live: null, hash: '', enabled: true, until: 0, pass: null, passV: 0, comments: true, auto: true, paused: '', error: '' };
      if (lower(p.repo) !== lower(body.repo)) throw say(400, 'That page belongs to another repository.');
      let snap;
      try { snap = await buildSnapshot(conf, p.repo, await github(p.repo), { columns, prefix, keyOf: itemKey(p.id), now }); }
      catch (e) { throw unreachable(e) ? say(400, 'The repository could not be read with your GitHub account, so there is nothing to show yet.') : e; }
      p.draft = { conf, snap };
      if (body.id) await savePage(who, p); else await add(who, 'p', p, L.pages, `You can keep ${L.pages} client pages. Delete one you no longer use.`);
      return { page: view(p), draftHtml: html(p.draft, p.comments !== false), items: rows(p.draft) };
    },
    /** Make the draft the page. The first time, this makes the link, which is given once and never kept. */
    async publish(who, { id }) {
      const p = await pageOf(who, id);
      if (!p.draft) throw say(400, 'Preview the page first.');
      p.live = p.draft; p.draft = null; p.paused = ''; p.error = '';
      let token = '';
      if (!p.hash) { const made = await newLink(who, 'p', p.id); token = made.token; p.hash = made.hash; p.enabled = true; }
      await savePage(who, p);
      return { page: view(p), ...(token && { path: `/c/${token}` }) };
    },
    /** Switch the link on or off, set or clear its end date and passcode, allow comments, keep it up to date. */
    async set(who, b) {
      const p = await pageOf(who, b.id);
      if (b.enabled !== undefined) p.enabled = b.enabled === true;
      if (b.comments !== undefined) p.comments = b.comments === true;
      if (b.auto !== undefined) p.auto = b.auto === true;
      if (b.until !== undefined) {
        if (!b.until) p.until = 0;
        else {
          const t = /^\d{4}-\d{2}-\d{2}$/.test(String(b.until)) ? Date.parse(`${b.until}T23:59:59Z`) : NaN;
          if (!Number.isFinite(t)) throw say(400, 'Choose a date.');
          if (t <= now()) throw say(400, 'The end date must be today or later.');
          p.until = t;
        }
      }
      if (b.passcode !== undefined) {
        const code = String(b.passcode ?? '');
        if (!code) p.pass = null;
        else {
          if (code.length < L.passMin || code.length > 64) throw say(400, `A passcode has ${L.passMin} to 64 characters.`);
          const salt = randomBytes(16);
          p.pass = { s: salt.toString('base64url'), h: (await scryptAsync(code, salt)).toString('base64url') };
        }
        p.passV = (p.passV || 0) + 1; // browsers that typed the old one must type the new one
      }
      await savePage(who, p);
      return { page: view(p) };
    },
    /** A new link for the same page. The old one stops at once. */
    async replace(who, { id }) {
      const p = await pageOf(who, id);
      if (!p.live) throw say(400, 'This page has no link yet.');
      const made = await newLink(who, 'p', p.id, p.hash);
      p.hash = made.hash; p.passV = (p.passV || 0) + 1;
      await savePage(who, p);
      return { page: view(p), path: `/c/${made.token}` };
    },
    async refresh(who, { id }, github) {
      const p = await pageOf(who, id);
      if (!p.live) throw say(400, 'This page is not published yet.');
      await readAgain(who, p, github);
      return { page: view(p), html: html(p.live, p.comments !== false) };
    },
    /** The pages this person keeps up to date that are due, read again now: two at most. Called while they use the board, never for a visitor. */
    async refreshDue(who, github) {
      let done = 0;
      for (const p of (await mine(who)).pages.filter((r) => r.live && r.hash && r.auto !== false && r.enabled !== false && !(r.until && r.until <= now()))) {
        if (done >= 2) break;
        if (now() - Math.max(p.live.snap?.at || 0, p.tried || 0) < L.autoMinutes * 60000) continue;
        done += 1;
        await readAgain(who, p, github).catch(() => {});
      }
      return { refreshed: done };
    },
    async remove(who, { id }) {
      const p = await pageOf(who, id);
      if (p.hash) await store.del(HASH.index, p.hash);
      await store.del(HASH.mine(who), `p:${p.id}`);
      return { ok: true };
    },

    /** Make or change a feedback button: its name and the web origins it accepts reports from. */
    async saveProject(who, b) {
      const name = line(b.name, 60) || 'Feedback';
      const origins = uniq((Array.isArray(b.origins) ? b.origins : String(b.origins ?? '').split(/[\s,]+/)).filter(Boolean).slice(0, 20).map(cleanOrigin)).slice(0, L.origins);
      if (!origins.length) throw say(400, 'List at least one web address the button will be on, like https://myapp.example');
      if (b.id) {
        const f = await projectOf(who, b.id);
        Object.assign(f, { name, origins, ...(b.enabled !== undefined && { enabled: b.enabled === true }) });
        await store.set(HASH.mine(who), `f:${f.id}`, f);
        return { project: projectView(f) };
      }
      const f = { id: newId(), repo: b.repo, name, origins, key: '', hash: '', enabled: true, createdAt: now() };
      await add(who, 'f', f, L.projects, `You can keep ${L.projects} feedback buttons. Delete one you no longer use.`);
      const made = await newLink(who, 'f', f.id);
      Object.assign(f, { key: made.token, hash: made.hash });
      await store.set(HASH.mine(who), `f:${f.id}`, f);
      return { project: projectView(f) };
    },
    async replaceProject(who, { id }) {
      const f = await projectOf(who, id);
      const made = await newLink(who, 'f', f.id, f.hash);
      Object.assign(f, { key: made.token, hash: made.hash });
      await store.set(HASH.mine(who), `f:${f.id}`, f);
      return { project: projectView(f) };
    },
    async removeProject(who, { id }) {
      const f = await projectOf(who, id);
      if (f.hash) await store.del(HASH.index, f.hash);
      await store.del(HASH.mine(who), `f:${f.id}`);
      return { ok: true };
    },

    /** What visitors sent this person, newest first. Text from strangers: shown as text, never run, never sent on by itself. */
    async inbox(who, repo) {
      const items = (await store.all(HASH.inbox(who))).map(([, v]) => v).filter((i) => !repo || lower(i.repo) === lower(repo)).sort((a, b) => b.lastAt - a.lastAt);
      return { items, total: await store.len(HASH.inbox(who)), max: L.inbox };
    },
    async dismiss(who, { id }) {
      if (!okId(id)) throw say(400, 'That message is not in your inbox.');
      await store.del(HASH.inbox(who), id);
      return { ok: true };
    },
  };

  // A person removed while one of these was writing: what it wrote goes with the rest. Asked after every one of them,
  // however it ended: one that saves and then fails (a refresh GitHub refused) has written all the same.
  for (const name of ['preview', 'publish', 'set', 'replace', 'refresh', 'refreshDue', 'remove', 'saveProject', 'replaceProject', 'removeProject', 'dismiss']) {
    const run = person[name];
    person[name] = async (who, ...rest) => {
      try { return await run(who, ...rest); }
      finally { let here = true; try { here = await alive(who); } catch { /* cannot be told now: the removal's own deletion stands */ } if (!here) await forget(who).catch(() => {}); }
    };
  }

  /** Everything this person shared and was sent (they were removed, or deleted their account). Their links stop here. */
  async function forget(who) {
    for (const [, r] of await store.all(HASH.mine(who)).catch(() => [])) if (r?.hash) await store.del(HASH.index, r.hash).catch(() => {});
    await store.drop(HASH.mine(who));
    await store.drop(HASH.inbox(who));
  }

  /* ---- what a stranger can ask ---- */
  const head = (res, { csp = PAGE_CSP, cache = 'no-store' } = {}) => {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', cache);
  };
  const page = (res, status, body, extra = {}) => { head(res); res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...extra }); res.end(body); };
  const gone = (res) => page(res, 404, gonePage());
  const busy = (res, seconds = 60) => page(res, 429, gonePage('Too many requests right now. Try again in a little while.'), { 'Retry-After': String(seconds) });
  const json = (res, status, data, extra = {}) => { head(res, { csp: "default-src 'none'" }); res.writeHead(status, { 'Content-Type': 'application/json', ...extra }); res.end(JSON.stringify(data)); };
  /** A visitor's request body: `max` bytes and L.readMs at most. One that is too large or too slow is not read to its end. */
  const readSmall = (req, max) => new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > max) return reject(say(413, 'That is too much to send.'));
    let size = 0; const parts = [];
    const stop = (e) => { clearTimeout(timer); req.off('data', take); req.pause(); reject(e); };
    const take = (c) => { size += c.length; if (size > max) stop(say(413, 'That is too much to send.')); else parts.push(c); };
    const timer = setTimeout(() => stop(say(408, 'That took too long to arrive.')), L.readMs);
    req.on('data', take);
    req.on('end', () => { clearTimeout(timer); resolve(Buffer.concat(parts).toString('utf8')); });
    req.on('error', () => stop(say(400, 'Bad request.')));
  });
  /** After a body that was refused: the connection is closed once the answer is out. A little more is let through so the answer can arrive; the rest is never read. */
  const hangUp = (req, res) => {
    if (!res.headersSent) res.setHeader('Connection', 'close');
    let room = 65536; req.on('data', (c) => { room -= c.length; if (room < 0) req.destroy(); }); req.on('error', () => {}); req.resume();
    setTimeout(() => req.destroy(), 2000).unref();
  };
  const stamp = (...scope) => { const t = String(now()); return `${t}.${mac('stamp', ...scope, t).slice(0, 32)}`; };
  /** How old a stamp is in ms, or -1 when it was not made here for this. */
  const stampAge = (given, ...scope) => { const [t, m] = String(given ?? '').split('.'); if (!/^\d{12,15}$/.test(t || '') || !same(m || '', mac('stamp', ...scope, t).slice(0, 32))) return -1; return now() - Number(t); };
  /** A form of a client page comes from that page: the browser says so, and it carries the page's own stamp. */
  const fromPage = (req) => {
    const site = req.headers['sec-fetch-site']; const origin = req.headers.origin;
    if (site && site !== 'same-origin') return false;
    return !origin || origin === 'null' || origin.replace(/^https?:\/\//, '') === req.headers.host; // "null": what a browser sends from a page that gives no referrer
  };

  /** The page a link leads to, with its person: null for a link that is unknown, off, ended, stopped, out of date, or whose person is gone. */
  async function resolve(kind, hash) {
    const at = await store.get(HASH.index, hash);
    if (!at || at.kind !== kind || !okId(at.id) || typeof at.who !== 'string') return null;
    const r = await store.get(HASH.mine(at.who), `${kind}:${at.id}`);
    if (!r || r.id !== at.id || !r.hash || !same(r.hash, hash)) { await store.del(HASH.index, hash).catch(() => {}); return null; }
    if (r.enabled === false) return null;
    if (kind === 'p' && (!r.live?.snap || r.paused || (r.until && r.until <= now()) || now() - r.live.snap.at > L.staleDays * DAY_S * 1000)) return null;
    if (!(await alive(at.who))) { await forget(at.who).catch(() => {}); return null; }
    return { who: at.who, record: r, hash };
  }
  /** Keep what a visitor wrote in its person's inbox. False when the inbox is full, or when its page or button has its share of it. */
  async function keep(who, item, have) {
    const h = HASH.inbox(who);
    const all = have || (await store.all(h)).map(([, v]) => v);
    if (all.length >= L.inbox || all.filter((i) => i.src === item.src).length >= L.inboxPerSource) return false;
    await store.set(h, item.id, item);
    if (await store.len(h) > L.inbox) { await store.del(h, item.id); return false; }
    // Removed while this was being written: it goes with the rest.
    if (!(await alive(who))) await forget(who).catch(() => {});
    return true;
  }
  // Two reports look alike when lookAlikes says so (chat-extras.mjs) and, beyond that, most words of the longer one are
  // in the shorter one too: a long list of likely words is not "like" every short report that uses a few of them.
  const wordsOf = (t) => new Set(String(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter((w) => w.length > 1));
  const bothWays = (a, b) => { const x = wordsOf(a); const y = wordsOf(b); if (!x.size || !y.size) return false; let n = 0; for (const w of x) if (y.has(w)) n += 1; return n / Math.max(x.size, y.size) >= 0.6; };

  const passName = 'ghbc'; const PASS_S = L.passDays * DAY_S;
  const passCookie = (req, r, hash) => {
    const v = new RegExp(`(?:^|;\\s*)${passName}=([^;]+)`).exec(String(req.headers.cookie || ''))?.[1] || '';
    const [exp, m] = v.split('.');
    return /^\d{12,15}$/.test(exp || '') && Number(exp) > now() && same(m || '', mac('pass', hash, r.passV || 0, exp));
  };

  async function clientRoute(req, res, url, token, action, { addr, https }) {
    if (action && !fromPage(req)) return page(res, 403, gonePage('This was not sent from the page itself, so it was not accepted.'));
    if (!minted('p', token)) return gone(res); // made up: answered without asking the store anything
    const hash = sha(`p\n${token}`); const link = hash.slice(0, 24);
    // Counted for this link alone, before the store is read: a flood of one link closes that link for the day, and costs one count each.
    // Passcode tries have a count of their own, so guessing cannot use up the views of those who are in already.
    if (!(await (action === 'unlock' ? under('unlocks', link, DAY_S, L.triesPerPageDay) : under('view', link, DAY_S, L.viewsPerPageDay)))) return busy(res, 3600);
    const found = await resolve('p', hash);
    if (!found) return gone(res);
    const { who, record: p } = found;
    if (!(await under('person', sha(who).slice(0, 24), DAY_S, L.publicPerPersonDay))) return busy(res, 3600);
    const base = `/c/${token}`;
    const locked = !!p.pass && !passCookie(req, p, hash);
    const show = (status, o = {}) => page(res, status, clientPage({ title: p.live.conf.title, intro: p.live.conf.intro, snap: p.live.snap, comments: p.comments !== false, now: now(), action: `${base}/say`, t: stamp('say', hash), ...o }));
    const ask = (status, error = '') => page(res, status, passcodePage({ action: `${base}/unlock`, t: stamp('unlock', hash), error }));

    if (!action) {
      if (locked) return ask(401);
      return show(200, url.searchParams.get('sent') === '1' ? { sent: 'Sent. Thank you.' } : {});
    }
    const form = new URLSearchParams(await readSmall(req, L.form));
    if (action === 'unlock') {
      if (!p.pass) return page(res, 303, '', { Location: base });
      const age = stampAge(form.get('t'), 'unlock', hash);
      if (age < 0 || age > FORM_MAX_MS) return ask(400, 'This form is too old. Type the passcode again.');
      // Counted before the passcode is looked at, so guessing is limited whatever the guess. Each address has a few
      // tries. Many tries at one page, from wherever, never close it: they leave each address one try instead of a
      // few, so the client who types it right still gets in, and whoever is in already stays in.
      const tooMany = () => page(res, 429, passcodePage({ action: `${base}/unlock`, t: stamp('unlock', hash), error: 'Too many tries. Wait 15 minutes, then try again.' }), { 'Retry-After': String(TRY_S) });
      if (!(await under('try', `${link}:${addr}`, TRY_S, L.triesPerAddress))) return tooMany();
      if (!(await under('tries', link, TRY_S, L.triesPerPage)) && !(await under('try1', `${link}:${addr}`, TRY_S, 1))) return tooMany();
      const given = await scryptAsync(String(form.get('passcode') || '').slice(0, 64), Buffer.from(p.pass.s, 'base64url'));
      if (!same(given.toString('base64url'), p.pass.h)) { await wait(600); return ask(401, 'That passcode is not right.'); }
      const exp = String(now() + PASS_S * 1000);
      return page(res, 303, '', { Location: base, 'Set-Cookie': `${passName}=${exp}.${mac('pass', hash, p.passV || 0, exp)}; HttpOnly; SameSite=Strict; Path=${base}; Max-Age=${PASS_S}${https ? '; Secure' : ''}` });
    }
    // action === 'say'
    if (locked) return ask(401);
    if (p.comments === false) return show(403, { error: 'Comments are switched off for this page.' });
    const age = stampAge(form.get('t'), 'say', hash);
    if (age < 0 || age > FORM_MAX_MS) return show(400, { error: 'This page was open for a long time. It has been loaded again: write your comment once more.' });
    if (form.get('website') || age < FORM_MIN_MS) return page(res, 303, '', { Location: `${base}?sent=1` }); // filled in by a program: answered like the others, and not kept
    const act = form.get('act') === 'approve' ? 'approve' : 'comment';
    const text = scrubSecrets(clean(form.get('text'), L.comment));
    const about = p.live.snap.items.find((i) => i.k === form.get('item')) || null;
    if (!text && act === 'comment') return show(400, { error: 'Write a comment first.' });
    if (act === 'approve' && !about) return show(400, { error: 'Choose what to approve.' });
    if (!(await under('say', `${link}:${addr}`, WORDS_S, L.wordsPerAddress))) return show(429, { error: 'That is a lot at once. Wait ten minutes, then send again.' });
    if (!(await under('says', link, DAY_S, L.wordsPerPageDay)) || !(await under('visitor', sha(who).slice(0, 24), DAY_S, L.visitorPerPersonDay))) return show(429, { error: 'This page has received as many comments as it takes in a day. Try again tomorrow.' });
    const item = { id: newId(), kind: act, src: p.id, srcName: p.live.conf.title, repo: p.repo, issue: about?.n || 0, about: about?.text || '', text, name: line(form.get('name'), L.name), page: '', browser: '', count: 1, at: now(), lastAt: now() };
    if (!(await keep(who, item))) return show(429, { error: 'This page has as many comments waiting as it can hold. Try again another day.' });
    return page(res, 303, '', { Location: `${base}?sent=1` });
  }

  const cors = (origin) => ({ 'Access-Control-Allow-Origin': origin, Vary: 'Origin' });
  const webOrigin = (o) => (typeof o === 'string' && o.length <= 300 && /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(o) ? o.toLowerCase() : '');
  const text1 = (v) => v === undefined || typeof v === 'string';
  async function feedbackRoute(req, res, key, action, { addr }) {
    const origin = webOrigin(req.headers.origin);
    // A browser asking first whether it may send. Saying yes gives nothing away: the report itself is checked below.
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...(origin && cors(origin)), 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600', 'Cache-Control': 'no-store' }); return res.end(); }
    // The stamp a report must carry: made here for this button and this address, and it costs the store nothing.
    if (action === 'start') return json(res, 200, { t: stamp('fb', key, addr) }, origin ? cors(origin) : {});
    const refuse = () => { hangUp(req, res); return json(res, 403, { error: 'This site is not on the list for this feedback button.' }); };
    if (!origin || !minted('f', key)) return refuse(); // a made-up key: answered without asking the store anything
    const hash = sha(`f\n${key}`); const link = hash.slice(0, 24);
    // Counted for this key alone, before the store is read and before anything of the report is.
    if (!(await under('posts', link, DAY_S, L.postsPerKeyDay))) { hangUp(req, res); return json(res, 429, { error: 'Too many reports today. Try again tomorrow.' }, { 'Retry-After': '3600' }); }
    const found = await resolve('f', hash);
    // An origin that is not listed gets no permission to read the answer, and nothing is read or kept.
    if (!found || !found.record.origins.includes(origin)) return refuse();
    const { who, record: f } = found; const ok = cors(origin);
    if (!(await under('person', sha(who).slice(0, 24), DAY_S, L.publicPerPersonDay))) { hangUp(req, res); return json(res, 429, { error: 'Too many reports today. Try again tomorrow.' }, { ...ok, 'Retry-After': '3600' }); }
    let b;
    try { b = JSON.parse(await readSmall(req, L.report)); }
    catch (e) { if (e?.http === 413 || e?.http === 408) hangUp(req, res); return json(res, e?.http === 413 ? 413 : e?.http === 408 ? 408 : 400, { error: e?.http === 413 ? 'That is too long. Keep it under 1,000 characters.' : 'That could not be read.' }, ok); }
    if (!b || typeof b !== 'object' || Array.isArray(b) || typeof b.t !== 'string' || typeof b.text !== 'string' || !text1(b.page) || !text1(b.hp)) return json(res, 400, { error: 'That could not be read.' }, ok);
    const age = stampAge(b.t, 'fb', key, addr);
    if (age < 0 || age > FORM_MAX_MS) return json(res, 400, { error: 'Close the form, open it again, then send.' }, ok);
    if (b.hp || age < FORM_MIN_MS) return json(res, 200, { ok: true }, ok); // filled in by a program: answered like the others, and not kept
    const text = scrubSecrets(clean(b.text, L.comment));
    if (!text) return json(res, 400, { error: 'Write a few words first.' }, ok);
    if (!(await under('report', `${link}:${addr}`, WORDS_S, L.wordsPerAddress))) return json(res, 429, { error: 'That is a lot at once. Wait ten minutes, then send again.' }, { ...ok, 'Retry-After': String(WORDS_S) });
    if (!(await under('reports', link, DAY_S, L.reportsPerProjectDay)) || !(await under('visitor', sha(who).slice(0, 24), DAY_S, L.visitorPerPersonDay))) return json(res, 429, { error: 'Too many reports today. Try again tomorrow.' }, { ...ok, 'Retry-After': '3600' });
    // The page it was sent from, when it is a page of the listed site; never what follows a ? or #.
    const pageAt = scrubAddress(b.page); const at = pageAt && (() => { try { return new URL(pageAt).origin.toLowerCase() === origin; } catch { return false; } })() ? pageAt : '';
    const browser = browserName(req.headers['user-agent']);
    // Reports that look alike are one row with a count. What each of them said is kept under the row, so a report
    // written to look like many others cannot make them disappear: the newest few, and the start of each.
    const h = HASH.inbox(who);
    const all = (await store.all(h)).map(([, v]) => v);
    const firstLine = (t) => t.split('\n')[0].slice(0, 200);
    const have = all.filter((i) => i.kind === 'feedback' && i.src === f.id && bothWays(firstLine(text), firstLine(i.text)));
    const twin = lookAlikes([firstLine(text)], have.map((i, n) => ({ number: n, title: firstLine(i.text), state: 'open' })))[0];
    if (twin) {
      const i = have[twin.number];
      const said = [i.text, ...(i.others || []).map((o) => o.text)];
      const mine = text.slice(0, L.mergedText);
      Object.assign(i, {
        count: Math.min((i.count || 1) + 1, 99999), lastAt: now(), pages: uniq([...(i.pages || [i.page]), at].filter(Boolean)).slice(0, 5),
        others: said.some((t) => t.slice(0, L.mergedText) === mine) ? i.others || [] : [{ text: mine, at: now() }, ...(i.others || [])].slice(0, L.merged),
      });
      await store.set(h, i.id, i);
      if (!(await alive(who))) await forget(who).catch(() => {});
      return json(res, 200, { ok: true }, ok);
    }
    const item = { id: newId(), kind: 'feedback', src: f.id, srcName: f.name, repo: f.repo, issue: 0, about: '', text, name: '', page: at, pages: at ? [at] : [], browser, count: 1, at: now(), lastAt: now() };
    if (!(await keep(who, item, all))) return json(res, 429, { error: 'Too many reports are waiting. Try again another day.' }, ok);
    return json(res, 200, { ok: true }, ok);
  }

  /**
   * Answers one of the public addresses. `hostOk`: the request named this board's own host. `address`: who is asking,
   * for counting only: a one-way code of it is used, the address itself is never kept.
   */
  async function handle(req, res, url, { hostOk, address, https = false }) {
    try {
      if (!hostOk) return page(res, 403, gonePage('This address is not one this board answers at.'));
      const addr = mac('addr', address).slice(0, 24); // made with the board's secret: an address cannot be worked back from it
      if (!knock(addr)) return busy(res);
      if (url.pathname === '/feedback.js') {
        // The one thing here another site may load: a fixed file with nothing of anyone in it.
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'Cross-Origin-Resource-Policy': 'cross-origin', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
        return res.end(WIDGET);
      }
      let m;
      if ((m = PAGE_PATH.exec(url.pathname))) return await clientRoute(req, res, url, m[1], m[2] || '', { addr, https });
      if ((m = FB_PATH.exec(url.pathname))) return await feedbackRoute(req, res, m[1], m[2] || '', { addr });
      return gone(res);
    } catch (e) {
      // A store that cannot answer opens nothing: the request is refused.
      if (res.headersSent) return res.end();
      const http = e?.http === 413 || e?.http === 408 ? e.http : 503;
      if (http !== 503) hangUp(req, res);
      if (url.pathname.startsWith('/fb/')) return json(res, http, { error: http === 413 ? e.message : 'Could not take that just now. Try again in a moment.' });
      return page(res, http, gonePage(http === 413 ? 'That is too much to send at once.' : http === 408 ? 'That took too long to arrive. Try again.' : 'This page cannot be shown just now. Try again in a moment.'));
    }
  }

  return { handles, handle, forget, limits: L, hosted, ...person };
}

export { TOKEN, KEY };
