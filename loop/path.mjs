// One piece of work as one short story: planned, building, checking, ready to try, live. Made only from what GitHub
// says right now (the task's labels, its pull request, the checks and deployments of its commit) and from whether
// this person can build here at all. Nothing is guessed and nothing is carried out from this file.
//
// Everything is read through the asking person's own GitHub client, and what is kept between two looks is kept per
// person: nobody is answered from another's.
import { linkedIssue, ciState } from './state.mjs';
import { previewLinks, NO_PREVIEW } from './preview.mjs';

export const STEPS = [['planned', 'Planned'], ['building', 'Building'], ['checking', 'Checking'], ['ready', 'Ready to try'], ['live', 'Live']];
export const CACHE_MS = 30_000;
const SHA = /^[0-9a-f]{40}$/i;
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * The story, from facts already gathered. Pure.
 * @param f.task    the loop card of the issue ({ state, open, blockedBy, pr: { iteration, of } }) or null (not a task)
 * @param f.issue   { number, state } or null
 * @param f.pr      { number, state: 'open' | 'merged' | 'closed', draft, base } or null
 * @param f.ci      checks of the pull request's commit: none | pending | success | failure
 * @param f.preview previewLinks() of the pull request's commit
 * @param f.after   merged only: { ci, deploy: previewLinks() of the commit on the base branch } or null when not known
 * @param f.build   { ok, reason, running }: can this person have it built here, and is a run going
 */
export function tell({ task = null, issue = null, pr = null, ci = 'none', preview = null, after = null, build = { ok: false, reason: '', running: false } }) {
  let at = 'planned', mark = 'now', line = '', stop = '', agents = false; // agents: the next move is an agent's, so a round would move it on
  const state = task?.state || '';
  if (pr?.state === 'merged') {
    at = 'live'; mark = 'done';
    const dep = after?.deploy;
    if (dep?.state === 'failed') { mark = 'failed'; line = `Merged into ${pr.base}, but putting it on the site failed.`; }
    else if (after?.ci === 'failure') { mark = 'failed'; line = `Merged into ${pr.base}, and a check failed there afterwards.`; }
    else if (dep?.state === 'ready' && dep.production) line = `Merged into ${pr.base} and on the site.`;
    else if (dep?.state === 'pending') { mark = 'now'; line = `Merged into ${pr.base}. The site is being updated.`; }
    else line = `Merged into ${pr.base}.${dep?.service ? '' : ' No hosting service reported back, so whether a site was updated is not known here.'}`;
  } else if (pr?.state === 'open') {
    const tries = task?.pr?.iteration ? ` (try ${task.pr.iteration} of ${task.pr.of})` : '';
    if (state === 'needs-human') { at = 'checking'; mark = 'stopped'; line = 'The agents stopped and wait for your decision.'; }
    else if (state === 'changes-requested') { at = 'building'; line = build.running ? `An agent is fixing it${tries}.` : `It goes back to an agent to fix${tries}.`; agents = true; }
    else if (pr.draft) { at = 'building'; line = 'The pull request is still a draft.'; }
    else if (ci === 'failure') { at = 'checking'; mark = 'failed'; line = 'A check is failing.'; }
    else if (ci === 'pending') { at = 'checking'; line = 'Checks are running.'; }
    else if (task && state !== 'approved') { at = 'checking'; line = 'Waiting for the reviewer agent.'; agents = true; }
    else { at = 'ready'; line = preview?.state === 'ready' ? 'Ready. Open the link and try it.' : task ? 'Reviewed and ready for you.' : ci === 'success' ? 'Checks passed. Ready for you.' : 'No automatic checks ran on this, and no agent reviewed it. Look at it before you ship it.'; }
  } else if (issue?.state === 'closed') {
    at = 'planned'; mark = 'done'; line = pr ? `Closed. Pull request #${pr.number} was closed without merging.` : 'Closed. No merged pull request was found for it.';
  } else if (!task) {
    at = 'planned'; mark = 'todo'; line = 'This is not a task for the agents yet. Ask the planner to turn it into one.';
  } else if (state === 'claimed') { at = 'building'; line = build.running ? 'An agent is building it now.' : 'An agent has taken it.'; }
  else if (state === 'needs-human') { at = 'building'; mark = 'stopped'; line = 'Stopped before a pull request was opened. It needs your decision.'; }
  else if (state === 'blocked') { line = task.blockedBy?.length ? `Planned. It waits for ${plural(task.blockedBy.length, 'other task')} first.` : 'Planned. It waits for other work first.'; }
  else { line = build.running ? 'Planned. Agents are working; this one is in the queue.' : 'Planned. It waits for an agent to build it.'; agents = true; }

  if (agents && !build.running && build.reason) stop = build.reason; // where the path stops for this person, and why
  const i = STEPS.findIndex(([id]) => id === at);
  const steps = STEPS.map(([id, label], k) => ({ id, label, state: k < i ? 'done' : k === i ? mark : 'todo' }));
  return { at, mark, line, stop, steps, agents };
}

export function createPath({ cacheMs = CACHE_MS, now = Date.now } = {}) {
  const cache = new Map(); // `${person}\n${what}` -> { at, value }
  const kept = async (person, what, fresh, read) => {
    const k = `${person}\n${what}`;
    const hit = cache.get(k);
    if (!fresh && hit && now() - hit.at < cacheMs) return hit.value;
    const value = await read();
    cache.set(k, { at: now(), value });
    if (cache.size > 3000) cache.delete(cache.keys().next().value);
    return value;
  };

  /** What preview services and checks say about one commit. A part GitHub refuses (no permission) is "not known", never "nothing". */
  async function signals(gh, repo, sha) {
    if (!SHA.test(String(sha || ''))) return { ci: 'none', preview: previewLinks({ unknown: true }) };
    const miss = { refused: true };
    const [deps, status, checks] = await Promise.all([
      gh(`/repos/${repo}/deployments?sha=${sha}&per_page=10`).catch(() => miss),
      gh(`/repos/${repo}/commits/${sha}/status`).catch(() => miss),
      gh(`/repos/${repo}/commits/${sha}/check-runs?per_page=50`).catch(() => miss),
    ]);
    const list = Array.isArray(deps) ? deps.filter((d) => Number.isInteger(d?.id)).slice(0, 4) : [];
    const deployments = await Promise.all(list.map(async (d) => ({ environment: d.environment, production_environment: d.production_environment, statuses: await gh(`/repos/${repo}/deployments/${d.id}/statuses?per_page=5`).catch(() => []) })));
    const runs = Array.isArray(checks?.check_runs) ? checks.check_runs : [];
    return {
      ci: ciState(runs.map((r) => ({ status: r.status, conclusion: r.conclusion }))),
      preview: previewLinks({ deployments, statuses: Array.isArray(status?.statuses) ? status.statuses : [], runs: runs.map((r) => ({ name: r.name, status: r.status, conclusion: r.conclusion, details_url: r.details_url })), unknown: deps === miss }),
    };
  }

  const brief = (p) => ({ number: p.number, issue: linkedIssue(p), title: String(p.title || ''), url: p.html_url || '', state: p.merged_at || p.merged ? 'merged' : p.state === 'open' ? 'open' : 'closed', draft: !!p.draft, base: p.base?.ref || '', sha: p.head?.sha || '', mergeSha: p.merge_commit_sha || '', fork: !!p.head?.repo && !!p.base?.repo && p.head.repo.full_name !== p.base.repo.full_name });

  /**
   * @param person   who asks: what is kept is theirs alone
   * @param want     { issue } or { pr }: the piece of work
   * @param o.gh       the person's own GitHub client for this repository
   * @param o.snapshot () => their loop snapshot of it
   * @param o.build    { ok, reason, running }
   */
  async function story(person, repo, { issue = 0, pr = 0 } = {}, { gh, snapshot, build = { ok: false, reason: '', running: false }, fresh = false }) {
    if (!(Number.isInteger(issue) && issue > 0) && !(Number.isInteger(pr) && pr > 0)) throw new Error('Say which issue or pull request.');
    const who = String(person);
    const at = repo.toLowerCase();
    const snap = await snapshot();
    let task = issue ? snap.cards.find((c) => c.number === issue) || null : snap.cards.find((c) => c.pr?.number === pr) || null;
    let n = pr || task?.pr?.number || 0;
    let open = null;
    if (!n && issue && !task) open = (await kept(who, `${at}\nissue\n${issue}`, fresh, () => gh(`/repos/${repo}/issues/${issue}`).then((i) => ({ number: i.number, title: String(i.title || ''), state: i.state, pull: !!i.pull_request })))); // not a task: is it there at all, and open?
    if (open?.pull) { n = issue; issue = 0; open = null; }
    // A finished task: the pull request that delivered it is among the ones closed lately.
    if (!n && issue && (task ? !task.open : open?.state === 'closed')) {
      const closed = await kept(who, `${at}\nclosed`, fresh, () => gh(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=50`).then((l) => (Array.isArray(l) ? l : []).map((p) => ({ number: p.number, merged: !!p.merged_at, issue: linkedIssue(p) }))));
      n = (closed.find((p) => p.issue === issue && p.merged) || closed.find((p) => p.issue === issue))?.number || 0;
    }
    const p = n ? await kept(who, `${at}\npr\n${n}`, fresh, () => gh(`/repos/${repo}/pulls/${n}`).then(brief)) : null;
    if (p && !task) task = snap.cards.find((c) => c.pr?.number === p.number || (p.issue && c.number === p.issue)) || null;
    const head = p?.state === 'open' ? await kept(who, `${at}\nsha\n${p.sha}`, fresh, () => signals(gh, repo, p.sha)) : null;
    const base = p?.state === 'merged' && SHA.test(p.mergeSha) ? await kept(who, `${at}\nsha\n${p.mergeSha}`, fresh, () => signals(gh, repo, p.mergeSha)) : null;
    const told = tell({ task, issue: task ? { number: task.number, state: task.open ? 'open' : 'closed' } : open, pr: p, ci: head?.ci || 'none', preview: head?.preview || null, after: base ? { ci: base.ci, deploy: base.preview } : null, build });
    const preview = (p?.state === 'merged' ? base?.preview : head?.preview) || null;
    const { agents, ...shown } = told;
    return {
      repo, ...shown,
      issue: task ? { number: task.number, title: task.title } : open ? { number: open.number, title: open.title } : null,
      pr: p ? { number: p.number, url: p.url, state: p.state, base: p.base, draft: p.draft, fork: p.fork } : null,
      preview: preview ? { state: preview.state, links: preview.links, hint: p?.state === 'open' && preview.state === 'none' ? NO_PREVIEW : '' } : null,
      // What can be pressed next. Each opens the confirmation it always had; nothing here carries anything out.
      can: { ship: p?.state === 'open' && !p.draft, change: p?.state === 'open', undo: p?.state === 'merged', build: !!build.ok && !build.running && told.agents },
      troubled: told.at === 'live' && told.mark === 'failed',
    };
  }

  /** Let go of everything held for one person (they were removed), or of one repository of theirs (something changed there). */
  const forget = (person, repo) => { for (const k of [...cache.keys()]) if (repo ? k.startsWith(`${person}\n${String(repo).toLowerCase()}\n`) : k.startsWith(`${person}\n`)) cache.delete(k); };
  return { story, forget, signals };
}
