// Round 3, "build": the routes of the three things added on top of the loop, in one place so server.mjs only mounts
// them. The story of one piece of work with its link to try (loop/path.mjs), "Undo this" on a merged pull request
// (loop/undo.mjs), and the time and cost guess with "Try it on this computer" (runner/estimate.mjs, runner/try.mjs).
//
// The first two read and write GitHub with the asking person's own token and are open to members (BUILD_MEMBER_ROUTES).
// The runner's routes stay the owner's: a member has no runner, and the hosted board refuses POST /api/runner/*.
import { createPath } from './loop/path.mjs';
import { createUndo } from './loop/undo.mjs';
import { nextSize } from './runner/estimate.mjs';

export const BUILD_MEMBER_ROUTES = ['GET /api/path', 'GET /api/undo', 'POST /api/undo'];

/** Why this person cannot have work built from here, in plain words, or '' when they can. */
export const WHY_NOT = {
  member: 'Building is not offered here. It runs only on the board owner\'s own computer, for the owner\'s repositories, because running code online needs a safe, paid place that this board does not have. You can plan here and review what gets built.',
  hosted: 'Building happens on your own computer, not on this website. Open gh-board there and start the agents.',
  readOnly: 'This board is read-only, so nothing is built from here.',
};

/** The size of the work that waits, for the guess: the first ready task for a round, the named task for a single run. */
export async function sizeOfWork(snapshot, { kind = 'tick', args = '', issue = 0 } = {}) {
  if (kind === 'init') return '-';
  const snap = await snapshot();
  if (kind === 'tick') return nextSize(snap);
  const n = Number(issue) || Number(String(args).replace(/^#/, '')) || 0;
  const card = n ? snap.cards.find((c) => c.number === n || c.pr?.number === n) : null;
  return card ? String(card.size || '?').toUpperCase().slice(0, 4) : '-';
}

/**
 * @param o.person   () => who asks (the key everything kept here is kept under)
 * @param o.member   () => the member of the current request, or null for the owner
 * @param o.forRepo  (repo) => the asking person's own GitHub client
 * @param o.loopApi  the asking person's own loop API
 * @param o.runner   the asking person's runner (a stand-in that runs nothing, for a member)
 * @param o.changed  (repo) => something of theirs changed there: let go of what was kept
 */
export function createBuild({ q, checkRepo, person, member, hosted = false, readOnly = false, forRepo, loopApi, runner, changed = () => {}, localOnly = () => {} }) {
  const path = createPath();
  const undo = createUndo();
  const num = (u, k) => { const n = Number(q(u, k)); return Number.isInteger(n) && n > 0 ? n : 0; };
  const here = () => !member() && !hosted && !readOnly;
  const build = (repo) => {
    if (member()) return { ok: false, running: false, reason: WHY_NOT.member };
    if (hosted) return { ok: false, running: false, reason: WHY_NOT.hosted };
    if (readOnly) return { ok: false, running: false, reason: WHY_NOT.readOnly };
    let running = false; try { running = runner.status(repo).status !== 'idle'; } catch { /* not known: not running */ }
    return { ok: true, running, reason: '' };
  };
  const trying = (repo, pr) => { const t = here() && runner.tryStatus ? runner.tryStatus() : null; return t && t.repo.toLowerCase() === repo.toLowerCase() && (!pr || t.pr === pr) ? t : null; };

  const routes = {
    'GET /api/path': async (u) => {
      const repo = checkRepo(q(u, 'repo'));
      const { gh } = await forRepo(repo);
      const s = await path.story(person(), repo, { issue: num(u, 'issue'), pr: num(u, 'pr') }, { gh, snapshot: () => loopApi.snapshot(repo), build: build(repo), fresh: !!q(u, 'fresh') });
      // "Try it on this computer" is offered only to the owner, on their own computer, for a branch of the repository itself.
      return { ...s, tryLocal: here() && s.pr?.state === 'open' && !s.pr.fork, trying: s.pr ? trying(repo, s.pr.number) : null };
    },
    'GET /api/undo': async (u) => { const repo = checkRepo(q(u, 'repo')); const { id, ...at } = await undo.look(repo, num(u, 'number'), await forRepo(repo)); return at; },
    'POST /api/undo': async (u, b) => {
      const repo = checkRepo(b.repo);
      const { gh, login } = await forRepo(repo);
      const made = await undo.make(person(), repo, { number: Number(b.number), confirm: b.confirm }, { gh, login });
      loopApi.drop(repo); path.forget(person(), repo); changed(repo);
      return made;
    },
    'GET /api/runner/estimate': (u) => runner.estimate(checkRepo(q(u, 'repo')), { kind: q(u, 'kind') || 'tick', skill: q(u, 'skill') || '', agent: q(u, 'agent') || '' }),
    'GET /api/runner/try': (u) => ({ trying: trying(checkRepo(q(u, 'repo')), num(u, 'pr')) }),
    'POST /api/runner/try': async (u, b, req) => { localOnly(req); const repo = checkRepo(b.repo); return { trying: await runner.tryStart(repo, { pr: Number(b.pr), confirm: b.confirm }) }; },
    'POST /api/runner/try/stop': async (u, b, req) => { localOnly(req); return { trying: await runner.tryStop() }; },
  };
  /** Let go of what is held for one person (they deleted their account or were removed). Nothing of theirs is stored by this module. */
  const forget = (id) => { path.forget(String(id)); undo.forget(String(id)); };
  return { routes, forget, path, undo };
}
