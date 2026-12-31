// A guess of how long a run will take and what it will use, made only from this person's own finished runs. With too
// little history there is no guess ("No idea yet"): a number is never invented. Each run keeps the guess it was
// started with, so the screen can also say how close past guesses were.
//
// The history is small (the last MAX_RUNS runs), kept per person in one file in their own folder, and holds numbers
// only: when, which repository, what kind of run, the model, the size of the task that was waiting, how long it took
// and the usage Claude Code reported. That usage is in dollars at API prices; on a subscription nothing is charged per
// run, and `billing` is kept so the screen never calls it money charged.
import { readFile, writeFile, rename, mkdir, rm, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CUT_OFF } from './outcome.mjs';

export const MAX_RUNS = 200;
export const MIN_SAME = 3;    // runs like this one needed for a guess
export const MIN_ROUGH = 5;   // runs of the same kind elsewhere needed for a rough one
const USED = 20;              // the newest matches a guess is made from

const str = (v, n = 80) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').slice(0, n);
const pos = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null);
const pair = (v) => (Array.isArray(v) && v.length === 2 && pos(v[0]) !== null && pos(v[1]) !== null && Number(v[0]) <= Number(v[1]) ? [Number(v[0]), Number(v[1])] : null);

/** One run as stored. Anything that is not a plain number or a short word is dropped. */
export function cleanRun(r) {
  if (!r || typeof r !== 'object' || !Number.isFinite(Date.parse(r.at)) || pos(r.ms) === null) return null;
  const g = r.guess && typeof r.guess === 'object' ? { ms: pair(r.guess.ms), usd: pair(r.guess.usd), basis: str(r.guess.basis, 12) } : null;
  return {
    at: new Date(Date.parse(r.at)).toISOString(), repo: str(r.repo, 201).toLowerCase(), kind: str(r.kind, 60), par: Math.min(16, Math.max(0, Math.floor(Number(r.par) || 0))), model: str(r.model), size: str(r.size, 12),
    ms: Math.round(pos(r.ms)), usd: pos(r.usd), billing: r.billing === 'api' || r.billing === 'subscription' ? r.billing : '', ok: r.ok === true, ...(g && (g.ms || g.usd) ? { guess: g } : {}),
  };
}
export const cleanHistory = (raw) => ({ version: 1, runs: (Array.isArray(raw?.runs) ? raw.runs : []).map(cleanRun).filter(Boolean).slice(-MAX_RUNS) });

/** One small file in the person's own folder. `seed` fills it the first time (from the logs already on disk). */
export function fileHistory(file, { seed = async () => [] } = {}) {
  let queue = Promise.resolve();
  const read = async () => {
    try { return cleanHistory(JSON.parse(await readFile(file, 'utf8'))); }
    catch (e) { if (e?.code !== 'ENOENT') return cleanHistory({}); }
    const first = cleanHistory({ runs: await seed().catch(() => []) });
    await write(first).catch(() => {});
    return first;
  };
  const write = async (h) => { await mkdir(dirname(file), { recursive: true }); await writeFile(`${file}.tmp`, JSON.stringify(cleanHistory(h)), { mode: 0o600 }); await rename(`${file}.tmp`, file); };
  const next = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };
  return {
    get: () => next(read),
    add: (run) => next(async () => { const h = await read(); const r = cleanRun(run); if (r) { h.runs.push(r); await write(h); } return r; }),
    clear: () => next(() => rm(file, { force: true })),
  };
}

const quantile = (sorted, q) => { const i = (sorted.length - 1) * q; const a = Math.floor(i), b = Math.ceil(i); return sorted[a] + (sorted[b] - sorted[a]) * (i - a); };
/** The range most of these fall in: all of them when there are few, the middle four fifths when there are more. */
export function range(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v.length < 8 ? [v[0], v[v.length - 1]] : [quantile(v, 0.1), quantile(v, 0.9)];
}

/**
 * @param runs  the person's history (cleanHistory().runs)
 * @param want  { repo, kind, par, model, size }: what is about to start
 * @returns { basis, n, ms: [lo, hi] | null, usd: [lo, hi] | null }
 *   basis: 'same' (finished runs of this kind, size and model on this repository) | 'repo' (of this kind on this
 *   repository, any size or model: rough) | 'kind' (of this kind on other repositories: rough) | 'none' (no guess)
 */
export function guess(runs, want) {
  const repo = String(want.repo || '').toLowerCase();
  const done = runs.filter((r) => r.ok && r.kind === want.kind).reverse(); // newest first
  const here = done.filter((r) => r.repo === repo);
  const same = want.size && want.model ? here.filter((r) => r.size === want.size && r.model === want.model && r.par === (want.par || 0)) : [];
  const [basis, used] = same.length >= MIN_SAME ? ['same', same] : here.length >= MIN_SAME ? ['repo', here] : done.length >= MIN_ROUGH ? ['kind', done] : ['none', []];
  const list = used.slice(0, USED);
  const costs = list.map((r) => r.usd).filter((x) => x !== null);
  return { basis, n: list.length, ms: range(list.map((r) => r.ms)), usd: costs.length >= MIN_SAME ? range(costs) : null };
}

/** How close past guesses were: of the newest runs that were started with a guess, how many ended inside it. */
export function accuracy(runs, last = 20) {
  const told = runs.filter((r) => r.ok && r.guess).slice(-last);
  const inside = (v, p) => v >= p[0] * 0.999 && v <= p[1] * 1.001;
  const time = told.filter((r) => r.guess.ms); const cost = told.filter((r) => r.guess.usd && r.usd !== null);
  return { time: { of: time.length, hit: time.filter((r) => inside(r.ms, r.guess.ms)).length }, cost: { of: cost.length, hit: cost.filter((r) => inside(r.usd, r.guess.usd)).length } };
}

/** The model a guess is asked for: the configured one, else the one the newest run of this kind here was served. */
export const lastModel = (runs, { repo, kind }) => [...runs].reverse().find((r) => r.kind === kind && r.repo === String(repo || '').toLowerCase() && r.model)?.model || '';

/**
 * The first history, from the runner's logs already on this computer (.runs/<owner>__<name>/<id>.jsonl): each finished
 * session's kind, model, duration and reported usage. The size of the task is not in a log, so these count only
 * toward the rough guesses.
 */
export async function fromLogs(runsRoot, { perRepo = 25, repos = 8 } = {}) {
  const out = [];
  let dirs = []; try { dirs = (await readdir(runsRoot, { withFileTypes: true })).filter((d) => d.isDirectory() && d.name.includes('__')).map((d) => d.name).slice(0, repos); } catch { return out; }
  for (const d of dirs) {
    let files = []; try { files = (await readdir(join(runsRoot, d))).filter((f) => f.endsWith('.jsonl')).sort().slice(-perRepo); } catch { continue; }
    for (const f of files) {
      const text = await readFile(join(runsRoot, d, f), 'utf8').catch(() => '');
      const ev = text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      const first = ev[0], result = ev.find((e) => e.type === 'result'), init = ev.find((e) => e.type === 'init');
      if (!first || !result || result.isError || ev.some((e) => e.type === 'stderr' && CUT_OFF.test(e.text)) || !/^(Tick|Setup|Skill run) started /.test(String(first.text || ''))) continue;
      const skill = /\/delivery-loop:([\w-]+)/.exec(first.text)?.[1] || '';
      const kind = first.text.startsWith('Setup') ? 'init' : first.text.startsWith('Skill') ? `skill:${skill}` : 'tick';
      const ms = Date.parse(ev[ev.length - 1].t) - Date.parse(first.t);
      out.push({ at: first.t, repo: d.replace('__', '/'), kind, par: 0, model: init?.model || '', size: '', ms, usd: Number(result.costUsd) || 0, billing: '', ok: true });
    }
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** The size of what waits to be built, for a round: the size label of the first task an agent could start, or 'none'. */
export function nextSize(snap) {
  const ready = (snap?.cards || []).filter((c) => c.open && c.state === 'ready' && !c.lint?.problems?.some((p) => p.level === 'error')).sort((a, b) => a.number - b.number);
  return ready.length ? String(ready[0].size || '?').toUpperCase().slice(0, 4) : 'none';
}
