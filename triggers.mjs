// Triggers: start one delivery-loop session by itself when new work shows up in a repo, instead of waiting for you to
// press Start. Off for every repo until you turn it on there. "Work" is a task that is ready, a task with changes
// requested, or an agent PR whose checks went red. A session starts only when something is new since the last start,
// never while one is running, and always under the runner's own caps (daily sessions, daily spend, autonomy dial).
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The work waiting in a snapshot, as stable ids. */
export function workIn(snapshot) {
  const out = [];
  for (const c of snapshot?.cards || []) {
    if (!c.open) continue;
    if (c.state === 'ready') out.push(`ready:#${c.number}`);
    else if (c.state === 'changes-requested') out.push(`changes:#${c.number}`);
    if (c.pr && c.pr.ci === 'failure' && !c.pr.needsHuman && c.state !== 'needs-human') out.push(`ci:#${c.number}`);
  }
  return out.sort();
}

export function createTriggers({ dir, env = process.env, snapshot, runner, now = Date.now }) {
  const FILE = join(dir, '.triggers.json');
  let store = { repos: {} };
  try { if (existsSync(FILE)) { const j = JSON.parse(readFileSync(FILE, 'utf8')); if (j?.repos && typeof j.repos === 'object') store = { repos: j.repos }; } } catch {}
  const save = () => { try { writeFileSync(`${FILE}.tmp`, JSON.stringify(store, null, 2), { mode: 0o600 }); renameSync(`${FILE}.tmp`, FILE); } catch {} };
  const key = (repo) => String(repo).toLowerCase();
  const view = (repo) => { const r = store.repos[key(repo)]; return { enabled: !!r?.on, lastStart: r?.at || null, started: r?.started || [], error: r?.error || '' }; };

  function turn(repo, enabled) {
    const r = (store.repos[key(repo)] ||= {});
    r.on = enabled; r.error = ''; r.seen = [];
    save();
    return r;
  }
  async function enable(repo, { confirm } = {}) {
    if (confirm !== true) throw new Error('Confirmation required: an automatic start spends Claude usage each time work appears.');
    const r = turn(repo, true);
    // Work that is already waiting is not "new": press Start for that. Only what appears from now on starts a session.
    try { r.seen = workIn(await snapshot(repo)); } catch (e) { turn(repo, false); throw new Error(`Could not read ${repo} to start watching it: ${String(e?.message || e)}`); }
    save();
    return view(repo);
  }
  const disable = (repo) => { turn(repo, false); return view(repo); };

  let busy = false;
  /** One pass over the repos that have triggers on. Returns the repos it started a session in. */
  async function poll() {
    if (busy) return [];
    busy = true;
    const started = [];
    try {
      for (const [k, r] of Object.entries(store.repos)) {
        if (!r.on) continue;
        try {
          const work = workIn(await snapshot(k));
          const fresh = work.filter((w) => !(r.seen || []).includes(w));
          r.seen = work;
          if (!fresh.length) continue;
          if (runner.status(k).status !== 'idle') { r.seen = (r.seen || []).filter((w) => !fresh.includes(w)); continue; } // try again next pass
          await runner.start(k, { mode: 'once', confirm: true });
          r.at = new Date(now()).toISOString(); r.started = fresh; r.error = '';
          started.push(k);
        } catch (e) { r.error = String(e?.message || e).slice(0, 300); r.seen = []; }
      }
    } finally { busy = false; save(); }
    return started;
  }

  const every = Math.max(200, Number(env.TRIGGER_POLL_MS) || 60000);
  const timer = setInterval(() => { void poll(); }, every);
  timer.unref?.();
  return { view, enable, disable, poll, stop: () => clearInterval(timer) };
}
