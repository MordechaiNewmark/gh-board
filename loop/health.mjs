// How the loop is really doing on a repository, from its last finished agent pull requests: how often the first try was
// good enough, how many rounds of fixing it took, how big the changes are, how long they took, and which mistakes keep
// coming back. Read from GitHub in one request, each time it is asked for; nothing is stored and nothing is a guess.
import { patchHistory } from './state.mjs';

export const LAST = 50;
export const FEW = 5; // below this, percentages mislead, so only counts are shown
const QUERY = `query($owner: String!, $name: String!, $n: Int!) { repository(owner: $owner, name: $name) { pullRequests(last: $n, states: [MERGED, CLOSED], labels: ["agent-authored"], orderBy: { field: CREATED_AT, direction: ASC }) { nodes {
  number title state createdAt mergedAt additions deletions changedFiles labels(first: 20) { nodes { name } } comments(last: 40) { nodes { body createdAt author { login } } } reviews(last: 20) { nodes { body } } } } } }`;

const median = (list) => { const v = list.filter(Number.isFinite).sort((a, b) => a - b); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
/** Finding keys a reviewer wrote ("Finding <key>: ..."), as the plugin's repeat-findings.jq reads them. */
export const findingKeys = (body) => [...String(body || '').matchAll(/^\s*(?:[-*]\s*)?Finding ([a-z0-9][a-z0-9-]*):/gm)].map((m) => m[1]);

/** @param prs GraphQL pull request nodes, oldest first */
export function summarize(prs = []) {
  const rows = prs.map((p) => {
    const rounds = Math.max(0, ...patchHistory((p.comments?.nodes || []).map((c) => ({ body: c.body || '', by: c.author?.login || '', at: c.createdAt }))).rounds.filter((r) => !r.rebase).map((r) => r.n));
    return { number: p.number, merged: p.state === 'MERGED', rounds, stuck: (p.labels?.nodes || []).some((l) => l.name === 'needs-human'), lines: (p.additions || 0) + (p.deletions || 0), hours: p.mergedAt ? (Date.parse(p.mergedAt) - Date.parse(p.createdAt)) / 3600e3 : NaN, keys: [...new Set((p.reviews?.nodes || []).flatMap((r) => findingKeys(r.body)))] };
  });
  const merged = rows.filter((r) => r.merged);
  const seen = new Map();
  for (const r of rows) for (const k of r.keys) seen.set(k, [...(seen.get(k) || []), r.number]);
  return {
    total: rows.length, enough: rows.length >= FEW, merged: merged.length,
    firstTime: merged.filter((r) => r.rounds === 0).length, fixed: merged.filter((r) => r.rounds > 0).length, stuck: rows.filter((r) => r.stuck || !r.merged).length,
    lines: median(rows.map((r) => r.lines)), hours: median(merged.map((r) => r.hours)),
    since: prs[0]?.createdAt || '', until: prs[prs.length - 1]?.createdAt || '',
    repeats: [...seen].filter(([, prsOf]) => prsOf.length > 1).map(([key, prsOf]) => ({ key, prs: prsOf })).sort((a, b) => b.prs.length - a.prs.length).slice(0, 5),
  };
}

export async function health(repo, { gh }) {
  const [owner, name] = repo.split('/');
  const r = await gh('/graphql', { method: 'POST', body: { query: QUERY, variables: { owner, name, n: LAST } } });
  const nodes = r?.data?.repository?.pullRequests?.nodes;
  if (!Array.isArray(nodes)) throw new Error(`GitHub did not list the pull requests: ${String(r?.errors?.[0]?.message || 'no answer').slice(0, 200)}`);
  return { repo, ...summarize(nodes.filter(Boolean)) };
}
