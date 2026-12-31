// What a finished session really achieved. A session can end "successfully" with nothing to show for it: Claude Code
// exits 0 even when it had to stop agents that were still working. Such a run used to be logged as "finished", and the
// tasks it had claimed stayed claimed for hours, holding back everything else in their module. This file tells the
// cases apart and hands back what a dead session left claimed. Nothing here decides what the loop does next.
import { linkedIssue } from '../loop/state.mjs';

/** Claude Code's own line (stderr) when a headless session stops agents that were still running. */
export const CUT_OFF = /Background tasks still running .*stopping them/i;
export const MAX_TRIES = 3; // sessions that may die on one task before a person is asked to look

const RELEASED = 'RECLAIMED: the session working on this ended without a pull request';
/** Skills whose whole point is to change something on GitHub. The others (status, planning) may rightly end with only words. */
const BUILDS = new Set(['next-task', 'deliver-task', 'review-task', 'patch-task']);

/** The task number a finished `claim-task.sh` call claimed, or null. */
export function claimOf(name, summary, text, isError) {
  if (isError || name !== 'Bash' || !/claim-task\.sh/.test(String(summary || ''))) return null;
  const m = /\bclaimed #(\d+) as\b/.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}

export const achieved = (did = {}) => ['prOpened', 'merged', 'escalation', 'reviewed', 'patched'].some((k) => did[k] > 0);

/** Agents were sent out (or a building skill ran) and nothing reached GitHub. Only asked of a session that ended without an error. */
export const cameBackEmpty = ({ kind, skill = '', did = {}, claims = 0 }) => !achieved(did) && kind !== 'init' && (did.dispatched > 0 || claims > 0 || (kind === 'skill' && BUILDS.has(skill)));

/** One plain sentence on why a run came back empty: what was refused, if anything was. */
export const whyEmpty = (denials = []) => (denials.length
  ? `The agents came back with nothing. ${denials.length} thing${denials.length === 1 ? '' : 's'} they tried ${denials.length === 1 ? 'was' : 'were'} not allowed.`
  : 'The agents came back with nothing: no pull request, no review and no question for you.');

/**
 * Hand back the tasks this session claimed and did not turn into a pull request. Called only after the session and all it
 * started are gone, so nobody can still be working on them. The work itself stays in the task's worktree and the next
 * agent picks it up there. The MAX_TRIES-th time a session dies on the same task it goes to the person instead.
 * @returns [{ number, to: 'ready' | 'needs-human' }]
 */
export async function releaseClaims({ gh, repo, login, claims }) {
  const out = [];
  if (!claims.length) return out;
  const open = await gh(`/repos/${repo}/pulls?state=open&per_page=100`);
  for (const n of claims) {
    try {
      const i = await gh(`/repos/${repo}/issues/${n}`);
      const has = (l) => (i.labels || []).some((x) => String(x.name ?? x).toLowerCase() === l);
      if (i.state !== 'open' || !has('claim:agent') || !has('status:claimed') || has('needs-human')) continue;
      if (open.some((p) => linkedIssue(p) === n)) continue;
      const said = await gh(`/repos/${repo}/issues/${n}/comments?per_page=100`).catch(() => []);
      const to = said.filter((c) => String(c.body || '').startsWith(RELEASED)).length >= MAX_TRIES - 1 ? 'needs-human' : 'ready';
      await gh(`/repos/${repo}/issues/${n}/comments`, { method: 'POST', body: { body: `${RELEASED}. ${to === 'ready' ? 'The task is ready again; the work so far is kept for the next agent.' : `That is ${MAX_TRIES} times now, so it waits for a person. Look at what stops it, then remove \`needs-human\` and set \`status:ready\`.`} (gh-board)` } });
      await gh(`/repos/${repo}/issues/${n}/labels`, { method: 'POST', body: { labels: [to === 'ready' ? 'status:ready' : 'needs-human'] } });
      for (const l of ['status:claimed', 'claim:agent']) await gh(`/repos/${repo}/issues/${n}/labels/${encodeURIComponent(l)}`, { method: 'DELETE' }).catch(() => {});
      await gh(`/repos/${repo}/issues/${n}`, { method: 'PATCH', body: { assignees: (i.assignees || []).map((a) => a.login).filter((a) => a.toLowerCase() !== String(login || '').toLowerCase()) } });
      out.push({ number: n, to });
    } catch { /* the next round's own clean-up (task-queue.sh --fix) frees it after four hours */ }
  }
  return out;
}
