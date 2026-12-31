// Who may sign in with GitHub, beside the owner: the people on the stored list. The owner adds them by username in
// Settings > Users. Nobody is on the list until added, and a list that cannot be read lets nobody in.
//
// The owner can also open the door ("Anyone with a GitHub account"): then a person who signs in for the first time is
// put on the same list, marked as having joined by themselves, up to MAX_MEMBERS. GITHUB_SIGNUP sets the choice until
// the owner makes one in Settings; the stored choice wins, is read at every sign-in, and one that cannot be read means closed.
// Every request is still checked against the stored list, whoever put the person there.
//
// The owner can block a person: off the list, and a note of their id and name is kept so they cannot join again.
//
// A person is known by their numeric GitHub id, never by their username: a username can be given up and registered by
// someone else, an id cannot. The username typed by the owner is resolved through GitHub once, when adding; what is
// kept is id, username and avatar as they were then, and the date.
//
// Kept like the password users (passwords.mjs), in a place of its own: on your own computer a file (mode 0600), hosted
// one Redis hash with an entry per person, sealed like the vault's. Adding is one field written and removing one field
// deleted, so several servers never undo each other. Nothing is cached: every request of a member reads the stored copy.
// The choice and the blocked people are kept the same way in a second place (`door`), so the list holds people only and
// counting it is one cheap question.
import { say } from './passwords.mjs';

const MAX_PEOPLE = 500;
const MAX_BLOCKED = 2000;
export const MAX_MEMBERS = 20; // fits a small free database with the default storage for each member; raise it with MAX_MEMBERS
export const FULL = 'This board is full, so it is not taking new people right now. Try again another day, or ask the owner of this board to add you.';
const SIGNUP = 'signup'; // the field of the door that holds the owner's choice
const seen = (id) => `seen:${id}`; // a field of the door: someone the owner added has signed in. Every other field is a blocked person's id

/** GITHUB_SIGNUP: "open" or "invited". Unset means invited; anything else means invited too, with one warning. */
export function signupDefault(env = process.env, warn = console.warn) {
  const v = String(env.GITHUB_SIGNUP ?? '').trim().toLowerCase();
  if (v === 'open' || v === 'invited' || !v) return v || 'invited';
  warn(`GITHUB_SIGNUP: "${v.slice(0, 20)}" is not a choice, so only people the owner adds can sign in. It takes open or invited.`);
  return 'invited';
}
/** MAX_MEMBERS: how many people the list may hold before nobody new can join by themselves. */
export function memberCap(env = process.env, warn = console.warn) {
  const v = String(env.MAX_MEMBERS ?? '').trim();
  if (!v) return MAX_MEMBERS;
  if (/^\d{1,6}$/.test(v) && Number(v) >= 1) return Number(v);
  warn(`MAX_MEMBERS: "${v.slice(0, 20)}" is not a whole number of 1 or more, so ${MAX_MEMBERS} is used.`);
  return MAX_MEMBERS;
}
const NAME = /^[A-Za-z0-9](?:-?[A-Za-z0-9]){0,38}$/;
const AVATARS = 'https://avatars.githubusercontent.com/';

export const isGithubId = (id) => Number.isSafeInteger(id) && id > 0;
/** The id as a number when it is one a person can have, else null. A request body may carry it as digits. */
export const githubId = (v) => {
  const n = typeof v === 'string' && /^[1-9]\d{0,15}$/.test(v) ? Number(v) : v;
  return isGithubId(n) ? n : null;
};
/** A username as GitHub writes it, from what the owner typed or pasted (@name, or the address of a profile), or ''. */
export const cleanLogin = (v) => {
  const s = typeof v === 'string' ? v.trim().replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '').replace(/^@/, '').replace(/\/+$/, '') : '';
  return NAME.test(s) ? s : '';
};

/**
 * @param {{ store: ReturnType<typeof import('./passwords.mjs').fileUsers>, seal?: (v: object) => string, open?: (v: string) => any,
 *   lookup: (login: string) => Promise<{ id: number, login: string, type: string, avatar_url?: string } | null>,
 *   isOwner: (user: { login: string }) => boolean, isBlocked: (user: { login: string }) => boolean,
 *   available?: boolean, reason?: string, now?: () => number, door?: ReturnType<typeof import('./passwords.mjs').fileUsers>,
 *   mode?: 'open' | 'invited', cap?: number }} o
 * `lookup` asks GitHub who a username is (null: nobody). `open` gives null for an entry it cannot read. `door` keeps the
 * owner's choice of who can join and the blocked people; without one, sign-up is closed and nobody can be blocked here.
 * `mode` is what GITHUB_SIGNUP says, used until the owner chooses. `cap` is MAX_MEMBERS.
 */
export function createGithubUsers({ store, seal = JSON.stringify, open = (v) => { try { return JSON.parse(v); } catch { return null; } }, lookup, isOwner, isBlocked, available = true, reason = '', now = Date.now, door = null, mode = 'invited', cap = MAX_MEMBERS }) {
  const need = () => { if (!available) throw new Error(reason || 'People cannot be saved here.'); };
  const iso = (ms) => (Number.isFinite(Number(ms)) && Number(ms) > 0 ? new Date(Number(ms)).toISOString() : null);
  // Each entry names whose it is inside the sealed text: one moved to another id's field reads as nothing.
  const person = (v, field) => {
    const r = v ? open(v) : null;
    return r && r.t === 'github' && isGithubId(r.id) && String(r.id) === field && typeof r.login === 'string' && NAME.test(r.login)
      ? { id: r.id, login: r.login, avatar: String(r.avatar || '').startsWith(AVATARS) ? r.avatar : '', addedAt: iso(r.addedAt), ...(r.by === 'self' && { self: true }) } : null;
  };
  const shut = (v, field) => {
    const r = v ? open(v) : null;
    return r && r.t === 'blocked' && isGithubId(r.id) && String(r.id) === field && typeof r.login === 'string' && NAME.test(r.login) ? { id: r.id, login: r.login, blockedAt: iso(r.at) } : null;
  };
  // What the door says. No stored choice: GITHUB_SIGNUP. One that is there and cannot be read: closed.
  const choice = (v) => {
    if (v === null || v === undefined || v === '') return { mode, source: 'default' };
    const r = open(v);
    return r && r.t === 'signup' && (r.mode === 'open' || r.mode === 'invited') ? { mode: r.mode, source: 'saved' } : { mode: 'invited', source: 'unreadable' };
  };
  const needDoor = () => { need(); if (!door) throw new Error('This board has nowhere to keep that choice.'); };
  const avatarOf = (id, given) => (String(given || '').startsWith(AVATARS) ? given : `${AVATARS}u/${id}?v=4`);
  const checkId = (id) => { const n = githubId(id); if (n === null) throw say(400, 'That is not one of the people added here.'); return n; };

  return {
    available, reason,

    /** The person behind a GitHub id, when the owner added them: else null. Asked at sign-in and on every request; throws when the store cannot answer. */
    async has(id) {
      if (!available || !isGithubId(id)) return null;
      const [v] = await store.fields([String(id)]);
      return person(v, String(id));
    },

    async list() {
      need();
      return [...(await store.all())].map(([f, v]) => person(v, f)).filter(Boolean).sort((a, b) => String(a.addedAt).localeCompare(String(b.addedAt)) || a.id - b.id);
    },

    /**
     * Someone the owner added has signed in: Settings > Users shows them as invited until then. The note is kept at the
     * door, never written over their place on the list, so a sign-in that is slow cannot put a removed person back.
     */
    async arrived(id) {
      if (!available || !door || !isGithubId(id)) return;
      const here = async () => person((await store.fields([String(id)]))[0], String(id));
      const who = await here();
      if (!who || who.self || (await door.fields([seen(id)]))[0]) return;
      await door.put(seen(id), '1');
      if (!(await here())) await door.drop([seen(id)]); // removed meanwhile
    },
    /** The ids of the people the owner added who have signed in since. */
    async arrivals() {
      if (!available || !door) return new Set();
      return new Set([...(await door.all()).keys()].filter((f) => f.startsWith('seen:')).map((f) => githubId(f.slice(5))).filter((n) => n !== null));
    },

    /** Of these ids, the ones on the list: one question for all of them. */
    async which(ids) {
      const wanted = ids.filter(isGithubId);
      if (!available || !wanted.length) return new Set();
      const got = await store.fields(wanted.map(String));
      return new Set(wanted.filter((id, i) => person(got[i], String(id))));
    },

    cap,
    /** How many people are on the list: one question, whatever its length. */
    async count() { need(); return store.size(); },

    /** Who can join: { mode: 'open' | 'invited', source: 'saved' | 'default' | 'unreadable' }. Throws when the store cannot answer: the caller keeps the door shut. */
    async signup() {
      if (!available || !door) return { mode: 'invited', source: 'default' };
      const [v] = await door.fields([SIGNUP]);
      return choice(v);
    },
    /** The owner's choice. It is what every server reads at the next sign-in. */
    async setSignup(to) {
      needDoor();
      if (to !== 'open' && to !== 'invited') throw say(400, 'Choose who can join: anyone with a GitHub account, or only people you add.');
      await door.put(SIGNUP, seal({ t: 'signup', mode: to, at: now() }));
      return { mode: to, source: 'saved' };
    },
    /** One read at sign-in: is this id blocked, and can someone new join. */
    async gate(id) {
      if (!available || !door || !isGithubId(id)) return { mode: 'invited', blocked: false };
      const [v, b] = await door.fields([SIGNUP, String(id)]);
      return { mode: choice(v).mode, blocked: !!b }; // a note that is there blocks, readable or not
    },

    /**
     * Put someone who just signed in on the list, as having joined by themselves. { person, joined } when they are on it
     * now (joined: false, they already were), { full: true } when the list has no room. Their field is written only if it is
     * not there, so two servers doing this at once for two people keep both, and for one person keep the first.
     */
    async join(user) {
      need();
      if (!isGithubId(user?.id) || typeof user.login !== 'string' || !NAME.test(user.login)) throw new Error('GitHub did not say who signed in. Try again.');
      const field = String(user.id);
      if ((await store.size()) >= cap) return { full: true };
      const addedAt = now();
      const avatar = avatarOf(user.id);
      if (!(await store.putNew(field, seal({ t: 'github', id: user.id, login: user.login, avatar, addedAt, by: 'self' })))) {
        const [v] = await store.fields([field]);
        const have = person(v, field);
        if (have) return { person: have, joined: false };
        // Their entry was there a moment ago and is not now: another sign-in of theirs, at the same moment, went over the cap and stepped back.
        if (v) throw new Error('The list of people could not be read. Try again.'); // there, and not readable: not theirs to replace
        return { full: true };
      }
      // Counted again after writing: of several people arriving at the last places together, those past the end step back.
      if ((await store.size()) > cap) { await store.drop([field]); return { full: true }; }
      return { person: { id: user.id, login: user.login, avatar, addedAt: iso(addedAt), self: true }, joined: true };
    },

    /** The people who may not use this board, oldest first. */
    async blocked() {
      needDoor();
      return [...(await door.all())].map(([f, v]) => shut(v, f)).filter(Boolean).sort((a, b) => String(a.blockedAt).localeCompare(String(b.blockedAt)) || a.id - b.id);
    },
    /**
     * Block a person: someone on the list ({ id }), or anyone by username ({ login }). The note is written first, then they
     * come off the list, so whichever a sign-in of theirs sees, it is refused. Works again for someone already blocked.
     * Returns { person: { id, login, blockedAt } }. Only the id and the name are kept.
     */
    async block({ id, login } = {}) {
      needDoor();
      let who = null;
      if (id !== undefined && id !== null && id !== '') {
        const n = checkId(id);
        const [v, b] = await Promise.all([store.fields([String(n)]), door.fields([String(n)])]);
        who = person(v[0], String(n)) || shut(b[0], String(n));
        if (!who) throw say(400, 'That is not one of the people on this board. To block someone else, type their GitHub username.');
      } else {
        const typed = cleanLogin(login);
        if (!typed) throw say(400, 'Enter a GitHub username, like octocat.');
        if (isOwner({ login: typed })) throw say(400, 'That is you. The owner cannot be blocked.');
        const found = await lookup(typed);
        if (!found) throw say(400, `GitHub has no user named ${typed}. Check the spelling.`);
        if (!isGithubId(found.id) || typeof found.login !== 'string' || !NAME.test(found.login)) throw new Error('GitHub did not say who that is. Try again.');
        if (found.type !== 'User') throw say(400, `${found.login} is not a personal account, so nobody can sign in as it.`);
        who = { id: found.id, login: found.login };
      }
      if (isOwner({ login: who.login })) throw say(400, 'That is you. The owner cannot be blocked.');
      const field = String(who.id);
      const [have] = await door.fields([field]);
      const was = shut(have, field);
      if (!was && [...(await door.all()).keys()].filter((f) => githubId(f) !== null).length >= MAX_BLOCKED) throw say(400, `This board keeps up to ${MAX_BLOCKED} blocked people. Unblock someone first.`);
      const at = was ? Date.parse(was.blockedAt) || now() : now();
      await door.put(field, seal({ t: 'blocked', id: who.id, login: who.login, at }));
      await store.drop([field]);
      await door.drop([seen(who.id)]);
      return { person: { id: who.id, login: who.login, blockedAt: iso(at) } };
    },
    /** Let a blocked person in again: they are not put back on the list, they may be added or join like anyone. Returns the id. */
    async unblock(id) {
      needDoor();
      const n = checkId(id);
      await door.drop([String(n)]);
      return n;
    },

    /** Add the personal account with this username. { person, already } where `already` means they were on the list. */
    async add(name) {
      need();
      const typed = cleanLogin(name);
      if (!typed) throw say(400, 'Enter a GitHub username, like octocat.');
      if (isOwner({ login: typed })) throw say(400, 'That is you. The owner can always sign in.');
      const found = await lookup(typed);
      if (!found) throw say(400, `GitHub has no user named ${typed}. Check the spelling.`);
      if (!isGithubId(found.id) || typeof found.login !== 'string' || !NAME.test(found.login)) throw new Error('GitHub did not say who that is. Try again.');
      const login = found.login;
      // An organization cannot sign in, and adding one would suggest its members can.
      if (found.type !== 'User') throw say(400, found.type === 'Organization' ? `${login} is an organization. Add the people in it one by one, by their own usernames.` : `${login} is not a personal account, so nobody can sign in as it.`);
      if (isOwner({ login })) throw say(400, 'That is you. The owner can always sign in.');
      if (isBlocked({ login })) throw say(400, `${login} is listed in BLOCKED_GITHUB_LOGINS, so they could not sign in. Take them off that list first.`);
      const field = String(found.id);
      if (door && (await door.fields([field]))[0]) throw say(400, `${login} is blocked on this board. Unblock them first.`);
      const avatar = avatarOf(found.id, found.avatar_url);
      return store.lock(async () => {
        const all = await store.all();
        const have = person(all.get(field), field);
        if (!have && [...all].filter(([f, v]) => person(v, f)).length >= MAX_PEOPLE) throw say(400, `This board keeps up to ${MAX_PEOPLE} people. Remove someone first.`);
        // Someone already here keeps their date; their username and picture are brought up to date.
        const addedAt = have ? Date.parse(have.addedAt) || now() : now();
        if (door && !have) await door.drop([seen(found.id)]); // invited afresh
        else if (door && have.self) await door.put(seen(found.id), '1'); // joined by themselves before: no longer marked so, and not waiting for them
        await store.put(field, seal({ t: 'github', id: found.id, login, avatar, addedAt }));
        return { person: { id: found.id, login, avatar, addedAt: iso(addedAt) }, already: !!have };
      });
    },

    /** Take one person off the list. Works again for someone already gone, so a removal that stopped half way can be finished. Returns the id. */
    async remove(id) {
      need();
      const n = checkId(id);
      await store.drop([String(n)]);
      if (door) await door.drop([seen(n)]);
      return n;
    },
  };
}
