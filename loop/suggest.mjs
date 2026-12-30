// Suggested next steps for one repository, by rule: no model reads anything here. Each is a fact from the loop snapshot
// with the one thing to do about it. Nothing is carried out from this file: the screen opens the existing dialog or
// fills in a chat, and the person confirms there as always.

const hash = (text) => { let h = 5381; for (const c of String(text)) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0; return h.toString(36); };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const MAX_LISTED = 20;

/**
 * @param snap   what loopApi.snapshot gives: { repo, cards, epics, unqueued }
 * @param canRun a run can be started here by this person (the owner, on a board that may write, with nothing running)
 * @returns [{ id, kind, repo, title, detail, issues: number[], action }]
 *   action: 'ask' (fill in a chat), 'run' (open the run confirmation), 'issue' (open that issue), 'setup' (open the Repo page).
 *   The id changes when the facts change, so a dismissed suggestion comes back only for something new.
 */
export function suggest(snap, { canRun = false } = {}) {
  const out = [];
  const repo = snap.repo;
  const add = (kind, key, o) => out.push({ id: `${kind}:${repo.toLowerCase()}:${hash(key)}`, kind, repo, ...o });
  const open = snap.cards.filter((c) => c.open);

  // Nothing here is a task yet: the loop has nothing to work on.
  if (!snap.cards.length) {
    if (snap.unqueued.length) add('setup', 'setup', { title: 'Not set up for agents yet', detail: `${plural(snap.unqueued.length, 'open issue')}, none of them a task the agents can pick up.`, issues: [], action: 'setup' });
    return out;
  }

  const gaps = open.filter((c) => (c.state === 'ready' || c.state === 'blocked') && c.lint?.problems.some((p) => p.level === 'error'));
  if (gaps.length) {
    const nums = gaps.map((c) => c.number).sort((a, b) => a - b);
    add('not-ready', nums.join(','), { title: `${plural(nums.length, 'task')} cannot start yet`, detail: `${nums.length === 1 ? 'It is' : 'They are'} missing something an agent needs, such as checks it can run.`, issues: nums.slice(0, MAX_LISTED), action: 'ask' });
  }

  const ready = open.filter((c) => c.state === 'ready' && !c.lint?.problems.some((p) => p.level === 'error'));
  const working = open.some((c) => c.state === 'claimed' && c.claim?.kind === 'agent' && !c.claim.stale);
  if (ready.length && !working) {
    const nums = ready.map((c) => c.number);
    add('ready-no-run', nums.join(','), { title: `${plural(nums.length, 'task')} ready and no agent working`, detail: canRun ? 'Start a round and an agent picks up the first one.' : 'An agent picks these up the next time the loop runs.', issues: nums.slice(0, MAX_LISTED), action: canRun ? 'run' : null });
  }

  for (const e of snap.epics) {
    if (e.open && e.total > 0 && e.closed === e.total) add('epic-done', `${e.number}:${e.total}`, { title: `Every task of "${String(e.title).replace(/^Epic:\s*/i, '').slice(0, 80)}" is done`, detail: `All ${e.total} are closed. The epic itself is still open.`, issues: [e.number], action: 'issue' });
  }
  return out;
}
