// GitHub side of the loop views: fetch issues and PRs for the board/inbox, assemble the evidence-first review
// of one PR, and the three human actions (merge, request changes, close). Every call goes through the same
// per-repo account client as the rest of the app (accounts.forRepo), so READ_ONLY and token routing apply.
import { buildLoop, linkedIssue, loopState } from './state.mjs';
import { buildReview } from './evidence.mjs';
import { parseDeps } from './lint.mjs';
import { weakened } from './guards.mjs';

export const HUMAN_MARK = '<!-- gh-board:human-review -->'; // lets later phases find human "request changes" reasons

const normIssue = (i) => ({
  number: i.number, title: i.title, state: i.state, body: i.body || '', url: i.html_url, comments: i.comments || 0,
  labels: (i.labels || []).map((l) => (typeof l === 'string' ? l : l.name)), labelObjs: (i.labels || []).map((l) => (typeof l === 'string' ? { name: l, color: '888888' } : { name: l.name, color: l.color })),
  assignees: (i.assignees || []).map((a) => a.login), updated_at: i.updated_at, created_at: i.created_at,
});
const normComment = (c) => ({ by: c.user?.login || '', at: c.created_at, body: c.body || '' });
const normRun = (r) => ({ name: r.name, status: r.status, conclusion: r.conclusion, url: r.html_url || r.details_url || '' });
const normPr = (p) => ({
  number: p.number, title: p.title, body: p.body || '', url: p.html_url, draft: !!p.draft, state: p.state, merged: !!p.merged,
  mergeable: p.mergeable ?? null, mergeable_state: p.mergeable_state || '', head: { ref: p.head?.ref || '', sha: p.head?.sha || '' }, base: p.base?.ref || '',
  user: p.user?.login || '', labels: (p.labels || []).map((l) => l.name), additions: p.additions, deletions: p.deletions, changed_files: p.changed_files, updated_at: p.updated_at,
});

/**
 * @param forRepo   (repo) => { gh, paged, login }   (accounts.forRepo with the repo already validated)
 * @param getGate   (repo) => Promise<string>         GATE_CMD, to notice a pull request that changes the checks themselves
 * @param getModules (repo) => Promise<string[]>     MODULES from the repo's delivery.conf
 */
export function createLoopApi({ forRepo, getModules = async () => [], getGate = async () => '', cacheMs = 4000, maxPrs = 30 }) {
  const cache = new Map(); // repo -> { at, data }
  const drop = (repo) => cache.delete(repo.toLowerCase());

  async function fetchAll(repo) {
    const { gh, paged } = await forRepo(repo);
    const [open, closed, pulls, modules] = await Promise.all([
      paged(`/repos/${repo}/issues?state=open&sort=updated`, 4),
      gh(`/repos/${repo}/issues?state=closed&sort=updated&per_page=100`),
      gh(`/repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=${maxPrs}`),
      getModules(repo).catch(() => []),
    ]);
    const prs = await Promise.all(pulls.map(async (p) => {
      const [comments, checks] = await Promise.all([
        gh(`/repos/${repo}/issues/${p.number}/comments?per_page=100`).catch(() => []),
        p.head?.sha ? gh(`/repos/${repo}/commits/${p.head.sha}/check-runs?per_page=50`).catch(() => ({ check_runs: [] })) : { check_runs: [] },
      ]);
      return { ...normPr(p), comments: comments.map(normComment), runs: (checks.check_runs || []).map(normRun) };
    }));
    const all = [...open, ...closed];
    const maxNumber = Math.max(0, ...all.map((i) => i.number));
    return { issues: all.filter((i) => !i.pull_request).map(normIssue), prs, modules, maxNumber };
  }

  /** Board + inbox model for a repo (briefly cached: the UI polls while a run is active). */
  async function snapshot(repo, { fresh = false } = {}) {
    const key = repo.toLowerCase();
    const hit = cache.get(key);
    if (!fresh && hit && Date.now() - hit.at < cacheMs) return hit.data;
    const raw = await fetchAll(repo);
    const data = { repo, at: new Date().toISOString(), modules: raw.modules, ...buildLoop(raw) };
    cache.set(key, { at: Date.now(), data, raw });
    if (cache.size > 12) cache.delete(cache.keys().next().value);
    return data;
  }

  /** Lint drafts (from the chat preview) or existing issues against the repo's MODULES and known issue numbers. */
  async function known(repo) {
    await snapshot(repo);
    const raw = cache.get(repo.toLowerCase())?.raw;
    return { modules: raw?.modules || [], known: new Map((raw?.issues || []).map((i) => [i.number, i.state])), maxKnown: raw?.maxNumber };
  }

  /** Everything the evidence-first review screen shows for one PR. */
  async function review(repo, number) {
    const { gh, login } = await forRepo(repo);
    const p = normPr(await gh(`/repos/${repo}/pulls/${number}`));
    const n = linkedIssue(p);
    const [reviews, comments, checks, files, issue, gate] = await Promise.all([
      gh(`/repos/${repo}/pulls/${number}/reviews?per_page=100`).catch(() => []),
      gh(`/repos/${repo}/issues/${number}/comments?per_page=100`).catch(() => []),
      p.head.sha ? gh(`/repos/${repo}/commits/${p.head.sha}/check-runs?per_page=50`).catch(() => ({ check_runs: [] })) : { check_runs: [] },
      gh(`/repos/${repo}/pulls/${number}/files?per_page=100`).catch(() => []),
      n ? gh(`/repos/${repo}/issues/${n}`).then(normIssue).catch(() => null) : null,
      getGate(repo).catch(() => ''),
    ]);
    const state = issue ? loopState(issue, { depsOpen: false }).state : '';
    return {
      repo, as: login,
      ...buildReview({
        issue, pr: p, loopState: p.labels.some((l) => l.toLowerCase() === 'needs-human') ? 'needs-human' : state,
        reviews: reviews.map((r) => ({ id: r.id, by: r.user?.login || '', state: r.state, body: r.body || '', at: r.submitted_at, commit: r.commit_id || '' })),
        watch: weakened(files, { gate, total: p.changed_files ?? files.length }),
        comments: comments.map(normComment), runs: (checks.check_runs || []).map(normRun),
        files: files.map((f) => ({ filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: typeof f.patch === "string" ? f.patch.slice(0, 12000) : "" })),
      }),
      plan: issue ? String(issue.body || '').slice(0, 6000) : '',
      deps: issue ? parseDeps(issue.body) : [],
    };
  }

  const must = (confirm, what) => { if (confirm !== true) throw new Error(`Confirmation required: ${what} changes GitHub. Send confirm: true after showing the user what will happen.`); };
  const relabel = async (gh, repo, n, add, remove) => {
    for (const l of remove) await gh(`/repos/${repo}/issues/${n}/labels/${encodeURIComponent(l)}`, { method: 'DELETE' }).catch(() => {});
    if (add.length) await gh(`/repos/${repo}/issues/${n}/labels`, { method: 'POST', body: { labels: add } });
  };

  /**
   * Human merge: squash, as the account that owns the repo, only with an explicit confirmation and only the
   * exact commit the user was shown (GitHub rejects the merge if the head moved).
   */
  async function merge(repo, { number, sha, confirm }) {
    must(confirm, 'merging a pull request');
    if (!/^[0-9a-f]{7,40}$/i.test(String(sha || ''))) throw new Error('Merge needs the head commit SHA that was reviewed.');
    const { gh, login } = await forRepo(repo);
    const p = normPr(await gh(`/repos/${repo}/pulls/${number}`));
    if (p.state !== 'open') throw new Error(`PR #${number} is not open.`);
    if (p.draft) throw new Error(`PR #${number} is a draft.`);
    if (p.head.sha !== sha) throw new Error(`PR #${number} changed since you reviewed it (head is now ${p.head.sha.slice(0, 7)}). Reload the review first.`);
    const r = await gh(`/repos/${repo}/pulls/${number}/merge`, { method: 'PUT', body: { merge_method: 'squash', sha } });
    drop(repo);
    return { merged: r?.merged !== false, number, sha: r?.sha || '', as: login, issue: linkedIssue(p) };
  }

  /** Comments on lines of the diff, checked before anything is posted. */
  function lineNotes(lines) {
    if (lines === undefined || lines === null) return [];
    if (!Array.isArray(lines) || lines.length > 30) throw new Error('At most 30 line comments.');
    return lines.map((l) => {
      const path = String(l?.path ?? ''), line = Number(l?.line), text = String(l?.text ?? '').trim().slice(0, 2000);
      if (!path || path.length > 500 || /[\u0000-\u001f]/.test(path) || !Number.isInteger(line) || line < 1 || !text) throw new Error('A line comment needs a file, a line number and some text.');
      return { path, line, side: l.side === 'LEFT' ? 'LEFT' : 'RIGHT', text };
    });
  }

  /**
   * Human "request changes": post the reasons on the PR and relabel the task so the loop's patcher picks it up.
   * resetBudget also clears needs-human and restarts the 3-round patch budget (the patcher reads the latest
   * "Patch iteration: n/3" comment).
   */
  async function requestChanges(repo, { number, body, lines, confirm, resetBudget = false }) {
    must(confirm, 'requesting changes');
    const note = lineNotes(lines);
    const text = String(body || '').trim();
    if (text.length < 3 && !note.length) throw new Error('Say what has to change: the patcher works from this comment.');
    const { gh, login } = await forRepo(repo);
    const p = normPr(await gh(`/repos/${repo}/pulls/${number}`));
    if (p.state !== 'open') throw new Error(`PR #${number} is not open.`);
    // The notes are listed in the review text as well, so the patcher sees them even where GitHub will not pin them to a line.
    const listed = note.length ? `Line comments:\n${note.map((l) => `- \`${l.path}:${l.line}\` ${l.text}`).join('\n')}` : '';
    const reviewBody = `${[text, listed].filter(Boolean).join('\n\n')}\n\n${HUMAN_MARK}`;
    // GitHub refuses REQUEST_CHANGES on your own PR (agents and human often share one account), so each is tried and
    // the last resort is a comment-form review, as the reviewer skill does; the status label carries the verdict.
    // Pinned to their lines first; if GitHub will not take those (a line outside the diff), without them.
    const pinned = note.map((l) => ({ path: l.path, line: l.line, side: l.side, body: l.text }));
    const attempts = [];
    for (const event of ['REQUEST_CHANGES', 'COMMENT']) { if (pinned.length) attempts.push([event, pinned]); attempts.push([event, []]); }
    let form = 'review', inline = 0, lastError;
    for (const [event, comments] of attempts) {
      try {
        await gh(`/repos/${repo}/pulls/${number}/reviews`, { method: 'POST', body: { event, body: reviewBody, ...(comments.length && { comments }) } });
        form = event === 'COMMENT' ? 'comment' : 'review'; inline = comments.length; lastError = null;
        break;
      } catch (e) { if (/Read-only mode/.test(String(e.message))) throw e; lastError = e; }
    }
    if (lastError) throw lastError;
    const n = linkedIssue(p);
    if (resetBudget) {
      await gh(`/repos/${repo}/issues/${number}/comments`, { method: 'POST', body: { body: `Patch iteration: 0/3 (budget reset by @${login} from gh-board)` } });
      await relabel(gh, repo, number, [], ['needs-human']);
    }
    if (n) await relabel(gh, repo, n, ['status:changes-requested'], ['status:approved', 'status:in-review', ...(resetBudget ? ['needs-human'] : [])]);
    drop(repo);
    return { number, issue: n, form, as: login, reset: !!resetBudget, lines: note.length, pinned: inline };
  }

  /** Close a PR without merging. The task is parked as needs-human so no agent re-claims it before you decide. */
  async function close(repo, { number, confirm, reason = '' }) {
    must(confirm, 'closing a pull request');
    const { gh, login } = await forRepo(repo);
    const p = normPr(await gh(`/repos/${repo}/pulls/${number}`));
    if (p.state !== 'open') throw new Error(`PR #${number} is not open.`);
    await gh(`/repos/${repo}/pulls/${number}`, { method: 'PATCH', body: { state: 'closed' } });
    const n = linkedIssue(p);
    if (n) {
      await gh(`/repos/${repo}/issues/${n}/comments`, { method: 'POST', body: { body: `PR #${number} was closed without merging by @${login} from gh-board.${reason ? `\n\n${String(reason).slice(0, 2000)}` : ''}\n\nThis task is parked as \`needs-human\`: remove that label (and set \`status:ready\`) to hand it back to the loop.` } });
      await relabel(gh, repo, n, ['needs-human'], ['status:approved', 'status:in-review', 'status:changes-requested']);
    }
    drop(repo);
    return { number, issue: n, closed: true, as: login };
  }

  return { snapshot, known, review, merge, requestChanges, close, drop };
}
