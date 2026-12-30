// "Undo this" on a merged pull request: prepare a NEW pull request that reverses it (GitHub's own revertPullRequest,
// the same thing as the Revert button on github.com). It never merges: the person reads the new pull request and
// merges it the normal way. What it reverses is the code of that one pull request. Data that changed meanwhile and
// later work built on top are not undone, and the confirmation on screen says so.
//
// GitHub documents the mutation's input (pullRequestId, title, body, draft) and nothing about how it fails, so every
// failure is handled the same careful way: look whether an undo exists after all, else say in plain words that it
// could not be prepared and why GitHub said so.

const MARK = (n) => `<!-- gh-board:undo-of:${n} -->`;
const MUTATION = 'mutation($id: ID!, $body: String) { revertPullRequest(input: { pullRequestId: $id, body: $body }) { revertPullRequest { number url } } }';
const plain = (text) => String(text || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 300);

/** Does this pull request undo number n? By our own mark, by GitHub's "Reverts #n" line, or by the branch GitHub names. */
export const undoes = (p, n) => String(p?.body || '').includes(MARK(n)) || new RegExp(`\\bReverts\\s+(?:[\\w.-]+/[\\w.-]+)?#${n}\\b`, 'i').test(String(p?.body || '')) || String(p?.head?.ref || '').startsWith(`revert-${n}-`);

/** Why GitHub refused, in words for someone who never reads code. `text` is GitHub's own message, shown after ours as text. */
export function whyNot(text) {
  const t = plain(text);
  if (/Read-only mode/.test(t)) return t;
  if (/conflict|could ?n.t be reverted|cannot be reverted|not be reverted automatically/i.test(t)) return 'GitHub could not undo this by itself, because later work changed the same lines. Nothing was changed. Ask the planner for a task that takes it out by hand.';
  if (/\b(403|FORBIDDEN)\b|permission|not accessible|must have (push|write)|does not have/i.test(t)) return 'This account is not allowed to change this repository, so it cannot prepare an undo. Nothing was changed.';
  if (/\b404\b|Could not resolve|NOT_FOUND/i.test(t)) return 'GitHub could not find that pull request with this account. Nothing was changed.';
  return `GitHub would not prepare the undo. Nothing was changed. It said: ${t || 'nothing more'}`;
}

export function createUndo() {
  const going = new Map(); // `${person}\n${repo}\n${n}` -> the undo being prepared, shared by a second press

  /** An undo of pull request n that already exists: an open one first, else one that was merged. Closed without merging does not count. */
  async function existing(gh, repo, n, since) {
    const list = await gh(`/repos/${repo}/pulls?state=all&sort=created&direction=desc&per_page=50`).catch(() => []);
    const hits = (Array.isArray(list) ? list : []).filter((p) => p.number !== n && undoes(p, n) && (!since || !p.created_at || Date.parse(p.created_at) >= Date.parse(since) - 1000));
    const hit = hits.find((p) => p.state === 'open') || hits.find((p) => p.merged_at);
    return hit ? { number: hit.number, url: hit.html_url || '', merged: !!hit.merged_at } : null;
  }

  /**
   * What "Undo this" would do for one pull request, before anything is pressed. Reads only.
   * state: can | not-merged | prepared (an undo is open) | undone (an undo was merged) | no-permission
   */
  async function look(repo, number, { gh }) {
    if (!Number.isInteger(number) || number < 1) throw new Error('Say which pull request.');
    const [p, info] = await Promise.all([gh(`/repos/${repo}/pulls/${number}`), gh(`/repos/${repo}`).catch(() => null)]);
    const merged = !!(p.merged_at || p.merged);
    const base = p.base?.ref || '';
    const out = { number, title: String(p.title || ''), base, mainBranch: info?.default_branch || '', otherBranch: !!info?.default_branch && !!base && base !== info.default_branch, mergedAt: p.merged_at || '', later: null, existing: null, state: 'can', reason: '', id: p.node_id || '' };
    if (!merged) return { ...out, state: 'not-merged', reason: p.state === 'open' ? 'This pull request is not merged yet, so there is nothing to undo. Close it instead.' : 'This pull request was closed without merging, so there is nothing to undo.' };
    out.existing = await existing(gh, repo, number, p.merged_at);
    if (out.existing) return { ...out, state: out.existing.merged ? 'undone' : 'prepared', reason: out.existing.merged ? `This was already undone by pull request #${out.existing.number}.` : `An undo is already prepared: pull request #${out.existing.number}. Review and merge that one.` };
    if (info?.permissions && info.permissions.push !== true) return { ...out, state: 'no-permission', reason: 'This account can read this repository but not change it, so it cannot prepare an undo.' };
    // How much was put on top since: those changes stay, and an undo can break them.
    if (/^[0-9a-f]{40}$/i.test(p.merge_commit_sha || '') && base) { const c = await gh(`/repos/${repo}/compare/${p.merge_commit_sha}...${encodeURIComponent(base)}`).catch(() => null); if (Number.isInteger(c?.ahead_by)) out.later = c.ahead_by; }
    return out;
  }

  /** Prepare the undo: one new pull request, never merged here. A second press while the first is under way gets the same answer. */
  function make(person, repo, { number, confirm }, { gh, login }) {
    if (confirm !== true) throw new Error('Confirmation required: preparing an undo opens a new pull request on GitHub. Send confirm: true after showing the person what will and will not be undone.');
    const k = `${person}\n${repo.toLowerCase()}\n${number}`;
    if (going.has(k)) return going.get(k);
    const run = (async () => {
      const at = await look(repo, number, { gh });
      if (at.state === 'prepared') return { number: at.existing.number, url: at.existing.url, undoOf: number, already: true, as: login };
      if (at.state !== 'can') throw new Error(at.reason);
      if (!at.id) throw new Error('GitHub did not say which pull request this is. Nothing was changed.');
      const body = `Reverts #${number}\n\nPrepared with gh-board by @${login}. Merging this takes the code changes of #${number} out again. Data that was changed in the meantime, and later work built on top of it, are not undone.\n\n${MARK(number)}`;
      let made = null, failure = '';
      try {
        const r = await gh('/graphql', { method: 'POST', body: { query: MUTATION, variables: { id: at.id, body } } });
        made = r?.data?.revertPullRequest?.revertPullRequest || null;
        if (!made) failure = (r?.errors || []).map((e) => `${e.type || ''} ${e.message || ''}`.trim()).join('; ') || 'GitHub answered without a pull request.';
      } catch (e) { failure = String(e.message || e); }
      if (!made) {
        if (/Read-only mode/.test(failure)) throw new Error(failure);
        // An answer that was lost can still have been carried out: look before saying it failed, so a retry opens no second one.
        const there = await existing(gh, repo, number, at.mergedAt).catch(() => null);
        if (there && !there.merged) return { number: there.number, url: there.url, undoOf: number, already: true, as: login };
        throw new Error(whyNot(failure));
      }
      return { number: made.number, url: String(made.url || ''), undoOf: number, already: false, as: login };
    })();
    going.set(k, run);
    const done = () => { if (going.get(k) === run) going.delete(k); };
    run.then(done, done);
    return run;
  }

  const forget = (person) => { for (const k of [...going.keys()]) if (k.startsWith(`${person}\n`)) going.delete(k); };
  return { look, make, forget };
}
