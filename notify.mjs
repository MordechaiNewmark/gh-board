// Phone notifications through ntfy (https://ntfy.sh, or a server of your own): install the ntfy app, subscribe to the
// secret topic shown in Settings, and the board pushes a short message when an agent needs you.
// A message names the repo and says what happened, never issue text or code. The topic is a random secret that is
// stored in .notify.json (owner-only, git-ignored) and shown only to someone signed in as the owner.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const KINDS = { needsYou: 'An agent escalated a task to you', prOpened: 'A pull request was opened', failed: 'A run failed', finished: 'A run finished' };
const DEFAULT_ON = ['needsYou', 'prOpened', 'failed'];
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

export function checkServer(input) {
  let u;
  try { u = new URL(String(input || '').trim()); } catch { throw new Error('The notification server is not a valid address (for example https://ntfy.sh).'); }
  if (u.username || u.password || u.search || u.hash) throw new Error('The notification server address must not contain credentials, a query or a fragment.');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOCAL.test(u.hostname))) throw new Error('The notification server must use https://.');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

export function createNotifier({ dir, env = process.env, fetchImpl = fetch }) {
  const FILE = join(dir, '.notify.json');
  let s = { enabled: false, server: 'https://ntfy.sh', topic: '', kinds: DEFAULT_ON };
  try { if (existsSync(FILE)) { const j = JSON.parse(readFileSync(FILE, 'utf8')); s = { ...s, ...j, kinds: Array.isArray(j.kinds) ? j.kinds.filter((k) => k in KINDS) : DEFAULT_ON }; } } catch {}
  const save = () => { writeFileSync(`${FILE}.tmp`, JSON.stringify(s, null, 2), { mode: 0o600 }); renameSync(`${FILE}.tmp`, FILE); };
  const newTopic = () => `gh-board-${randomBytes(18).toString('base64url')}`;
  const view = () => ({ enabled: s.enabled, server: s.server, topic: s.topic, subscribe: s.topic ? `${s.server}/${s.topic}` : '', kinds: s.kinds, available: Object.entries(KINDS).map(([id, label]) => ({ id, label })) });

  async function post(title, text, { priority = 3, tags = '' } = {}) {
    const r = await fetchImpl(`${s.server}/${s.topic}`, { method: 'POST', headers: { Title: title, Priority: String(priority), ...(tags && { Tags: tags }) }, body: text, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`The notification server answered ${r.status}.`);
  }

  /** @param {{ enabled?: boolean, server?: string, kinds?: string[], newTopic?: boolean }} p */
  function update(p = {}) {
    const next = { ...s };
    if (p.server !== undefined) next.server = checkServer(p.server);
    if (Array.isArray(p.kinds)) next.kinds = p.kinds.filter((k) => k in KINDS);
    if (p.newTopic || (p.enabled && !next.topic)) next.topic = newTopic();
    if (p.enabled !== undefined) next.enabled = !!p.enabled;
    s = next; save();
    return view();
  }
  const test = async () => { if (!s.topic) throw new Error('Turn notifications on first.'); await post('gh-board', 'Notifications work. You will hear from your agents here.', { tags: 'bell' }); return { ok: true }; };

  /** Called when a run ends. Never throws: a notification must not break a run. */
  async function runEnded(repo, run) {
    if (!s.enabled || !s.topic) return;
    const kind = run.stopped ? null : !run.ok ? 'failed' : run.did?.escalation ? 'needsYou' : run.did?.prOpened ? 'prOpened' : run.empty ? 'failed' : 'finished';
    if (!kind || !s.kinds.includes(kind)) return;
    const d = run.did || {};
    const text = { needsYou: `${repo}: an agent escalated ${d.escalation === 1 ? 'a task' : `${d.escalation} tasks`} to you.`, prOpened: `${repo}: ${d.prOpened} pull request${d.prOpened === 1 ? '' : 's'} opened${d.merged ? `, ${d.merged} merged` : ''}.`, failed: run.empty ? `${repo}: a run ended with nothing to show for it.` : `${repo}: a run failed.`, finished: `${repo}: the run finished${run.idle ? ' (nothing to do)' : ''}.` }[kind];
    try { await post(kind === 'needsYou' ? 'Needs you' : kind === 'failed' ? (run.empty ? 'Nothing came back' : 'Run failed') : 'gh-board', text, { priority: kind === 'needsYou' || kind === 'failed' ? 4 : 3, tags: kind === 'failed' ? 'warning' : kind === 'needsYou' ? 'raising_hand' : 'white_check_mark' }); } catch { /* the phone is not worth stopping a run for */ }
  }
  /** The morning brief (brief.mjs), for an owner who chose this channel for it. Resolves to whether it went out. */
  const say = async (title, text) => { if (!s.enabled || !s.topic) return false; await post(title, text, { tags: 'sunrise' }); return true; };
  return { view, update, test, runEnded, say };
}
