// Who may sign in with GitHub, beside the owner: the people the owner added by username in Settings > Users.
// There is no open sign-up. Nobody is on the list until added, and a list that cannot be read lets nobody in.
//
// A person is known by their numeric GitHub id, never by their username: a username can be given up and registered by
// someone else, an id cannot. The username typed by the owner is resolved through GitHub once, when adding; what is
// kept is id, username and avatar as they were then, and the date.
//
// Kept like the password users (passwords.mjs), in a place of its own: on your own computer a file (mode 0600), hosted
// one Redis hash with an entry per person, sealed like the vault's. Adding is one field written and removing one field
// deleted, so several servers never undo each other. Nothing is cached: every request of a member reads the stored copy.
import { say } from './passwords.mjs';

const MAX_PEOPLE = 500;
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
 *   available?: boolean, reason?: string, now?: () => number }} o
 * `lookup` asks GitHub who a username is (null: nobody). `open` gives null for an entry it cannot read.
 */
export function createGithubUsers({ store, seal = JSON.stringify, open = (v) => { try { return JSON.parse(v); } catch { return null; } }, lookup, isOwner, isBlocked, available = true, reason = '', now = Date.now }) {
  const need = () => { if (!available) throw new Error(reason || 'People cannot be saved here.'); };
  const iso = (ms) => (Number.isFinite(Number(ms)) && Number(ms) > 0 ? new Date(Number(ms)).toISOString() : null);
  // Each entry names whose it is inside the sealed text: one moved to another id's field reads as nothing.
  const person = (v, field) => {
    const r = v ? open(v) : null;
    return r && r.t === 'github' && isGithubId(r.id) && String(r.id) === field && typeof r.login === 'string' && NAME.test(r.login)
      ? { id: r.id, login: r.login, avatar: String(r.avatar || '').startsWith(AVATARS) ? r.avatar : '', addedAt: iso(r.addedAt) } : null;
  };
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
      const avatar = String(found.avatar_url || '').startsWith(AVATARS) ? found.avatar_url : `${AVATARS}u/${found.id}?v=4`;
      return store.lock(async () => {
        const all = await store.all();
        const have = person(all.get(field), field);
        if (!have && [...all].filter(([f, v]) => person(v, f)).length >= MAX_PEOPLE) throw say(400, `This board keeps up to ${MAX_PEOPLE} people. Remove someone first.`);
        // Someone already here keeps their date; their username and picture are brought up to date.
        const addedAt = have ? Date.parse(have.addedAt) || now() : now();
        await store.put(field, seal({ t: 'github', id: found.id, login, avatar, addedAt }));
        return { person: { id: found.id, login, avatar, addedAt: iso(addedAt) }, already: !!have };
      });
    },

    /** Take one person off the list. Works again for someone already gone, so a removal that stopped half way can be finished. Returns the id. */
    async remove(id) {
      need();
      const n = checkId(id);
      await store.drop([String(n)]);
      return n;
    },
  };
}
