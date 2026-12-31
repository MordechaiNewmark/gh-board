// The runner: starts, paces and stops delivery-loop sessions for a repo. It does not implement the loop. Each
// tick is one non-interactive Claude Code session running the plugin's own /delivery-loop:delivery-tick in the
// repo's workspace; this module decides WHETHER a tick may start (read-only mode, confirmation, plugin, gate,
// caps, one run per repo), builds its sandbox-ish launch (runner/command.mjs), watches its output, and can kill
// its whole process tree. State that matters (issues, labels, PRs) stays in GitHub.
import { appendFile, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { parseRepo, git } from '../repo-cache.mjs';
import { parseConf, gateStatus, readiness, modulesOf as confModules, CONF_PATH } from '../loop/conf.mjs';
import { checkPlugin } from './plugin.mjs';
import { AUTONOMY, RUNNABLE_SKILLS, buildArgs, buildEnv, permissions, promptFor, jqShim, resolveClaude, skillPrompt, tokenKind, splitList } from './command.mjs';
import { makeScrubber, parseStreamObject, effectOf, lineSplitter } from './log.mjs';
import { createWorkspaces, apiReader } from './workspace.mjs';
import { EXTERNAL_AGENTS, externalList, resolveExternal, externalPrompt, externalBranch, parseExternalLine } from './external.mjs';
import { PRESETS, DEFAULT_PRESET, TIERS, checkTiers } from '../loop/models.mjs';
import { localPlace, killTree } from './place.mjs';
import { fileHistory, fromLogs, guess, accuracy, lastModel } from './estimate.mjs';
import { createTry } from './try.mjs';
import { CUT_OFF, claimOf, cameBackEmpty, whyEmpty, releaseClaims } from './outcome.mjs';

const num = (v, d, min = 0) => (Number.isFinite(Number(v)) && Number(v) > min ? Number(v) : d);
const today = () => new Date().toISOString().slice(0, 10);
const TAIL = 300;

/** Limits, all overridable from .env. */
export function limits(env = process.env) {
  return {
    tickTimeoutMs: num(env.RUNNER_TICK_TIMEOUT_S, 7200) * 1000, // kill a tick after this long
    maxTurns: num(env.RUNNER_MAX_TURNS, 200), // --max-turns for the orchestrator session
    dailyTicks: num(env.RUNNER_DAILY_TICKS, 40), // ticks per repo per UTC day
    intervalMs: num(env.RUNNER_INTERVAL_S, 120) * 1000, // pause between ticks in continuous mode
    idleMaxMs: num(env.RUNNER_IDLE_MAX_S, 1800) * 1000, // back off to this when ticks find nothing to do
    maxRepos: num(env.RUNNER_MAX_REPOS, 4), // repos running at the same time
    budgetUsd: num(env.RUNNER_TICK_BUDGET_USD, 0), // --max-budget-usd per tick (API billing); 0 = not passed
    parallelMax: 16,
  };
}

export { killTree };

/**
 * @param o.dataDir     where .runner.json lives (next to the other app state)
 * @param o.workRoot    workspaces root (.workspaces)
 * @param o.runsRoot    tick logs root (.runs)
 * @param o.accounts    accounts.mjs instance (forRepo -> the token of the account that owns the repo)
 * @param o.claudeAuth  claude-auth.mjs instance (agentEnv -> the one Claude credential)
 * @param o.links       repo-links.mjs instance: the user's own clones, used instead of a workspace where there is one
 * @param o.readOnly    READ_ONLY=1: the runner refuses to start anything
 * @param o.place       where sessions run (runner/place.mjs). There is one today: this computer
 * @param o.sizeHint    (repo, { kind, skill, args }) => the size of the work that waits, for the time and cost guess
 */
export function createRunner({ dataDir, workRoot, runsRoot, accounts, claudeAuth, readOnly = false, env = process.env, apiHost = '', onChange = () => {}, onFinish = () => {}, links = null, place = localPlace(), sizeHint = async () => '' }) {
  const lim = limits(env);
  const FILE = join(dataDir, '.runner.json');
  const workspaces = createWorkspaces({ root: workRoot, remoteBase: env.RUNNER_GIT_REMOTE_BASE || 'https://github.com', ...(links && { linked: links.pathOf, originOf: links.originOf }) });
  const pluginOpts = { configDir: env.CLAUDE_CONFIG_DIR || undefined, repo: env.RUNNER_PLUGIN_REPO || undefined, ref: env.RUNNER_PLUGIN_REF ?? undefined };
  const extraAllow = splitList(env.RUNNER_EXTRA_ALLOWED_TOOLS);
  const envPass = splitList(env.RUNNER_ENV_PASS);
  const live = new Map(); // repo key -> run state (in memory)
  // This person's finished runs, for the guess shown before a run starts (runner/estimate.mjs). Filled the first time from the logs on disk.
  const past = fileHistory(join(dataDir, '.run-history.json'), { seed: () => fromLogs(runsRoot) });
  let store = { version: 1, repos: {} };
  try { if (existsSync(FILE)) { const j = JSON.parse(readFileSync(FILE, 'utf8')); if (j?.repos && typeof j.repos === 'object') store = { version: 1, repos: j.repos }; } } catch { /* start clean */ }
  const save = () => { try { const tmp = `${FILE}.tmp`; writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 }); renameSync(tmp, FILE); } catch { /* state is advisory */ } };

  const cfg = (key) => (store.repos[key] ||= { autonomy: 'supervised', parallel: 3, counters: { ticks: 0, prsOpened: 0, merged: 0, escalations: 0, costUsd: 0 }, days: {} });
  const day = (key) => { const c = cfg(key); const d = today(); const old = Object.keys(c.days).sort().slice(0, -30); for (const k of old) if (k !== d) delete c.days[k]; return (c.days[d] ||= { ticks: 0, costUsd: 0 }); };
  const state = (key) => { if (!live.has(key)) live.set(key, { status: 'idle', mode: '', tick: null, child: null, timer: null, nextAt: 0, idleStreak: 0, lastTick: null, lastError: '', stopping: false, paused: false }); return live.get(key); };
  const active = (s) => ['starting', 'running', 'waiting', 'paused'].includes(s.status);
  const runsDir = (repo) => join(runsRoot, parseRepo(repo).key.replace('/', '__'));

  /** Files of the repo as the loop will see them: the workspace when it exists, else the default branch through the API. */
  async function readerFor(repo) {
    if (workspaces.exists(repo)) return { reader: workspaces.reader(repo), from: 'workspace' };
    const { gh } = await accounts.forRepo(repo);
    return { reader: apiReader(gh, repo), from: 'github' };
  }
  async function repoReadiness(repo) {
    const { full } = parseRepo(repo);
    const { reader, from } = await readerFor(full);
    return { repo: full, from, ...(await readiness(reader)) };
  }
  async function modulesOf(repo) {
    const { reader } = await readerFor(parseRepo(repo).full);
    return confModules(parseConf(await reader.read(CONF_PATH)).values);
  }

  /** GATE_CMD of the repo, or '' when it has no settings file. */
  async function gateOf(repo) {
    const { reader } = await readerFor(parseRepo(repo).full);
    const text = await reader.read(CONF_PATH);
    return text === null ? '' : parseConf(text).values.GATE_CMD;
  }

  function pub(key, repo) {
    const s = state(key); s.repo = repo; const c = cfg(key); const d = day(key);
    const t = s.tick;
    return {
      repo, place: { id: place.id, label: place.label }, status: s.status, mode: s.mode, pausing: s.paused && s.status === 'running', autonomy: c.autonomy, parallel: c.parallel, readOnly,
      tick: t ? { id: t.id, kind: t.kind, guess: t.guess || null, startedAt: t.startedAt, activity: t.activity, model: t.model, turns: t.turns, events: t.events.slice(-60), prompt: t.prompt } : null,
      lastTick: s.lastTick, lastError: s.lastError, nextAt: s.nextAt ? new Date(s.nextAt).toISOString() : null,
      counters: c.counters, today: { ticks: d.ticks, costUsd: Math.round(d.costUsd * 100) / 100, cap: lim.dailyTicks },
      limits: { tickTimeoutS: lim.tickTimeoutMs / 1000, maxTurns: lim.maxTurns, intervalS: lim.intervalMs / 1000, dailyTicks: lim.dailyTicks, budgetUsd: lim.budgetUsd },
    };
  }

  /** Everything the Run panel needs before the user presses Start: plugin, gate, token, and what a session may do. */
  async function preflight(repo) {
    const { full, key } = parseRepo(repo);
    const plugin = checkPlugin(pluginOpts);
    let ready = null, token = null, account = '', error = '';
    try { const a = await accounts.forRepo(full); account = a.login; token = tokenKind(a.token); } catch (e) { error = String(e.message || e); }
    try { ready = await repoReadiness(full); } catch (e) { error ||= String(e.message || e); }
    let claude = { ok: true, path: '', error: '' };
    try { claude.path = resolveClaude({ env }).display; } catch (e) { claude = { ok: false, path: '', error: String(e.message || e) }; }
    const c = cfg(key);
    const conf = ready?.conf || {};
    const blockers = [];
    if (readOnly) blockers.push({ code: 'read-only', text: 'READ_ONLY=1: the runner is disabled on this server.' });
    if (!claude.ok) blockers.push({ code: 'no-claude', text: claude.error });
    if (!plugin.ok) blockers.push({ code: 'plugin', text: plugin.problem });
    if (error) blockers.push({ code: 'github', text: error });
    if (!error && workspaces.isLinked(full)) {
      try { const why = await workspaces.blocked(full, (await (await accounts.forRepo(full)).gh(`/repos/${full}`)).default_branch || 'main'); if (why) blockers.push({ code: 'clone', text: why }); }
      catch (e) { blockers.push({ code: 'clone', text: String(e.message || e) }); }
    }
    if (ready && !ready.gate.ok) blockers.push({ code: 'no-gate', text: ready.gate.reason, action: 'setup' });
    return {
      ...pub(key, full), account, token, plugin: { ok: plugin.ok, installed: plugin.installed, version: plugin.version, source: plugin.source, ref: plugin.ref, expected: plugin.expected, problem: plugin.problem, help: plugin.ok ? [] : plugin.help },
      claude: { ok: claude.ok, error: claude.error, auth: claudeAuth.status().label, billing: claudeAuth.status().billing },
      gate: ready?.gate || null, initialized: ready?.initialized ?? false, workspace: workspaces.exists(full), blockers,
      permissions: { mode: 'acceptEdits', prompts: 'none', ...permissions({ kind: 'tick', autonomy: c.autonomy, conf, extra: extraAllow }), command: `claude -p "${promptFor({ kind: 'tick', autonomy: c.autonomy, parallel: c.parallel })}"` },
    };
  }

  function guardStart(key, { confirm }, what = 'starting the loop lets agents push branches and open pull requests on this repository.') {
    if (readOnly) throw new Error('READ_ONLY=1: the runner is disabled. Nothing was started.');
    if (confirm !== true) throw new Error(`Confirmation required: ${what}`);
    if (active(state(key))) throw new Error('A run is already active for this repository. Stop it first.');
    const running = [...live.entries()].filter(([k, s]) => k !== key && active(s)).length;
    if (running >= lim.maxRepos) throw new Error(`${running} repositories are already running (RUNNER_MAX_REPOS=${lim.maxRepos}). Stop one first.`);
    const where = place.check();
    if (!where.ok) throw new Error(where.reason || `${place.label} cannot run a session right now.`);
    const plugin = checkPlugin(pluginOpts);
    if (!plugin.ok) throw new Error(`${plugin.problem} Install it yourself: ${plugin.help.join(' && ')}`);
    return plugin;
  }
  const capCheck = (key) => { if (day(key).ticks >= lim.dailyTicks) throw new Error(`Daily cap reached: ${lim.dailyTicks} ticks today for this repository (RUNNER_DAILY_TICKS).`); };

  /** Prepare the workspace and (for ticks) prove there is a gate. Returns what the session needs. */
  async function prepare(repo, kind, { gate: needGate = kind === 'tick' } = {}) {
    const { full } = parseRepo(repo);
    const acct = await accounts.forRepo(full);
    const info = await acct.gh(`/repos/${full}`);
    const ws = await workspaces.ensure(full, { token: acct.token, branch: info.default_branch || 'main' });
    const reader = workspaces.reader(full);
    const parsed = parseConf(await reader.read(CONF_PATH));
    if (needGate) {
      if ((await reader.read(CONF_PATH)) === null) throw new Error('This repository is not set up for the delivery loop (no .claude/delivery.conf on the base branch). Run "Set up this repo" first.');
      const gate = await gateStatus(reader, parsed);
      if (!gate.ok) throw new Error(`No gate: ${gate.reason} The loop will not run without one. Use "Set up this repo", then review scripts/check.sh.`);
    }
    return { acct, ws, conf: parsed.values };
  }

  /** Scrub every string of an event. Applied before an event is used for anything, so no later copy can leak. */
  const clean = (scrub, ev) => {
    const e = { ...ev };
    for (const k of ['text', 'summary']) if (typeof e[k] === 'string') e[k] = scrub(e[k]);
    if (e.denials) e.denials = e.denials.map((d) => ({ ...d, summary: scrub(d.summary) }));
    return e;
  };
  function record(t, scrub, ev) {
    const e = { t: new Date().toISOString(), ...clean(scrub, ev) };
    t.events.push(e);
    if (t.events.length > TAIL) t.events.splice(0, t.events.length - TAIL);
    t.write = t.write.then(() => appendFile(t.file, `${JSON.stringify(e)}\n`)).catch(() => {});
    return e;
  }

  /** What is about to start, as the guess sees it, and the guess itself from this person's finished runs. */
  async function features(repo, kind, extra = {}) {
    const { key } = parseRepo(repo); const c = cfg(key);
    const k = kind === 'skill' ? `skill:${extra.skill || ''}` : kind === 'external' ? `external:${extra.agent || ''}` : kind;
    const slow = new Promise((r) => { setTimeout(() => r(''), 2500).unref?.(); }); // a guess never holds a start up
    const [h, size] = await Promise.all([past.get().catch(() => ({ runs: [] })), Promise.race([Promise.resolve().then(() => sizeHint(repo, { kind, ...extra })).catch(() => ''), slow])]);
    const want = { repo: key, kind: k, par: kind === 'tick' && c.autonomy !== 'supervised' ? c.parallel : 1, model: kind === 'external' ? String(extra.agent || '') : env.RUNNER_MODEL || lastModel(h.runs, { repo: key, kind: k }), size: String(size || '') };
    const g = guess(h.runs, want);
    return { want, runs: h.runs, guess: g.basis === 'none' ? null : { ms: g.ms, usd: g.usd, basis: g.basis, n: g.n } };
  }
  /** Keep one finished run for later guesses. A run the person stopped says nothing about how long runs take, so it is not kept. */
  const remember = (t, { ok, stopped, costUsd }) => (stopped || !t.want ? Promise.resolve() : past.add({ at: t.startedAt, ...t.want, model: t.want.kind.startsWith('external:') ? t.want.model : env.RUNNER_MODEL || t.model || t.want.model, ms: Date.now() - Date.parse(t.startedAt), usd: costUsd, billing: claudeAuth.status().billing, ok, guess: t.guess }).catch(() => {}));

  /**
   * The guess shown before a run starts: a range for time and for usage, what it rests on, how close past guesses
   * were, and what the last run of this kind really took. `ms` and `usd` are null when there is too little to go on.
   */
  async function estimate(repo, { kind = 'tick', skill = '', agent = '' } = {}) {
    const { full } = parseRepo(repo);
    if (!['tick', 'init', 'skill', 'external'].includes(kind)) throw new Error('kind must be tick, init, skill or external.');
    const f = await features(full, kind, { skill: String(skill).slice(0, 40), agent: String(agent).slice(0, 40) });
    const last = [...f.runs].reverse().find((r) => r.repo === f.want.repo && r.kind === f.want.kind) || null;
    return { repo: full, kind: f.want.kind, size: f.want.size, model: f.want.model, billing: claudeAuth.status().billing, basis: f.guess?.basis || 'none', n: f.guess?.n || 0, ms: f.guess?.ms || null, usd: f.guess?.usd || null,
      accuracy: accuracy(f.runs), last: last && { at: last.at, ms: last.ms, usd: last.usd, ok: last.ok, guess: last.guess || null }, known: f.runs.length };
  }

  /** Run one session to completion. Resolves with a summary; never rejects for a failed tick. */
  async function runSession(repo, key, kind, extra = {}) {
    const s = state(key); const c = cfg(key);
    const { acct, ws, conf } = await prepare(repo, kind, { gate: kind === 'tick' || (kind === 'skill' && RUNNABLE_SKILLS[extra.skill]?.gate) });
    const bin = resolveClaude({ env });
    const autonomy = kind === 'tick' ? c.autonomy : 'supervised'; // skill sessions never merge
    const args = buildArgs({ kind, autonomy, parallel: c.parallel, conf, maxTurns: lim.maxTurns, model: env.RUNNER_MODEL || '', budgetUsd: lim.budgetUsd, extraAllow, skill: extra.skill, skillArgs: extra.args });
    const childEnv = buildEnv({ base: env, token: acct.token, claudeEnv: claudeAuth.agentEnv({}), pass: envPass, apiHost });
    // RUNNER_PATH_PREPEND: directories put first on PATH for agent sessions (for example the Node version a repo's `engines` asks for).
    const prepend = String(env.RUNNER_PATH_PREPEND || '').split(delimiter).map((x) => x.trim()).filter(Boolean);
    if (prepend.length) { const k = Object.keys(childEnv).find((x) => x.toLowerCase() === 'path') || 'PATH'; childEnv[k] = `${prepend.join(delimiter)}${delimiter}${childEnv[k] || ''}`; }
    try { const shim = jqShim({ dir: join(dataDir, '.runner-bin'), env: childEnv }); if (shim) { const k = Object.keys(childEnv).find((x) => x.toLowerCase() === 'path') || 'PATH'; childEnv[k] = `${shim}${delimiter}${childEnv[k] || ''}`; } } catch {}
    const scrub = makeScrubber([acct.token, childEnv.ANTHROPIC_API_KEY, childEnv.CLAUDE_CODE_OAUTH_TOKEN], (x) => claudeAuth.scrub(accounts.scrub(x)));

    const feat = await features(repo, kind, extra);
    const id = new Date().toISOString().replace(/[:.]/g, '-');
    await mkdir(runsDir(repo), { recursive: true });
    const t = { want: feat.want, guess: feat.guess, id, kind, startedAt: new Date().toISOString(), activity: 'Starting Claude Code…', model: '', turns: 0, events: [], file: join(runsDir(repo), `${id}.jsonl`), write: Promise.resolve(), prompt: args[1], tools: new Map(), claims: new Set(), did: { dispatched: 0, prOpened: 0, merged: 0, escalation: 0, reviewed: 0, patched: 0 } };
    s.tick = t; s.status = 'running'; s.lastError = '';
    day(key).ticks += 1; c.counters.ticks += 1; save();
    record(t, scrub, { type: 'note', text: `${kind === 'init' ? 'Setup' : kind === 'skill' ? 'Skill run' : 'Tick'} started as @${acct.login} in ${autonomy} mode: ${args[1]}${ws.warning ? ` · ${ws.warning}` : ''}` });
    onChange(repo);

    return new Promise((done) => {
      let result = null; let timedOut = false; let pluginMissing = false; let cutOff = false; const denials = new Map();
      const child = place.spawn(bin.command, [...bin.prefix, ...args], { cwd: ws.dir, env: childEnv, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
      s.child = child;
      const timer = setTimeout(() => { timedOut = true; record(t, scrub, { type: 'note', text: `Timed out after ${Math.round(lim.tickTimeoutMs / 60000)} minutes; killing the session.` }); place.kill(child); }, lim.tickTimeoutMs);
      const out = lineSplitter((line) => {
        let o; try { o = JSON.parse(line); } catch { record(t, scrub, { type: 'note', text: line.slice(0, 500) }); return; }
        for (const raw of parseStreamObject(o)) {
          const ev = clean(scrub, raw);
          if (ev.type === 'init') {
            t.model = ev.model;
            if (!ev.plugin) { pluginMissing = true; record(t, scrub, { type: 'note', text: 'The delivery-loop plugin did not load in this session; stopping.' }); place.kill(child); }
          } else if (ev.type === 'tool') {
            t.tools.set(ev.id, ev);
            t.activity = `${ev.sub ? 'Agent: ' : ''}${ev.name === 'Bash' ? '$ ' : `${ev.name} `}${scrub(ev.summary)}`.slice(0, 240);
            if (ev.name === 'Task' || ev.name === 'Agent') t.did.dispatched += 1;
          } else if (ev.type === 'tool_result') {
            const call = t.tools.get(ev.id);
            const eff = call && effectOf(call.name, call.summary, ev.isError);
            const took = call && claimOf(call.name, call.summary, ev.text, ev.isError);
            if (took) t.claims.add(took);
            if (eff === 'reviewed' || eff === 'patched') t.did[eff] += 1;
            if (eff === 'prOpened') { t.did.prOpened += 1; c.counters.prsOpened += 1; }
            else if (eff === 'merged') { t.did.merged += 1; c.counters.merged += 1; }
            else if (eff === 'escalation') { t.did.escalation += 1; c.counters.escalations += 1; }
          } else if (ev.type === 'text') { if (!ev.sub) t.activity = scrub(ev.text).split('\n')[0].slice(0, 240); }
          else if (ev.type === 'result') { // one per turn of the coordinator: it is woken again as its agents return
            result = ev; t.turns = Math.max(t.turns, ev.turns); t.cost = Math.max(t.cost || 0, ev.costUsd);
            for (const d of ev.denials) denials.set(`${d.tool} ${d.summary}`, d);
          }
          record(t, scrub, ev);
        }
        onChange(repo);
      });
      const err = lineSplitter((line) => { if (CUT_OFF.test(line)) cutOff = true; record(t, scrub, { type: 'stderr', text: line.slice(0, 800) }); });
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => out.push(d));
      child.stderr.on('data', (d) => err.push(d));
      let finished = false;
      const finish = async (code, spawnError) => {
        if (finished) return; finished = true;
        clearTimeout(timer); out.end(); err.end();
        const cost = t.cost || 0;
        day(key).costUsd += cost; c.counters.costUsd = Math.round((c.counters.costUsd + cost) * 10000) / 10000;
        const stopped = s.stopping;
        const error = spawnError ? scrub(spawnError.message) : stopped ? 'Stopped.' : timedOut ? 'Timed out.' : pluginMissing ? 'The delivery-loop plugin did not load.' : result?.isError ? (result.text || result.subtype || 'The session ended with an error.') : !result ? `Claude Code exited with code ${code} before finishing.` : cutOff ? 'The agents were cut off before they finished.' : '';
        const refused = [...denials.values()].slice(0, 30);
        const empty = !error && cameBackEmpty({ kind, skill: extra.skill, did: t.did, claims: t.claims.size });
        const summary = { id, kind, ms: Date.now() - Date.parse(t.startedAt), guess: t.guess, startedAt: t.startedAt, endedAt: new Date().toISOString(), ok: !error, error: String(error).slice(0, 600), stopped, turns: t.turns, costUsd: cost, did: t.did, idle: !error && t.did.dispatched === 0 && t.did.merged === 0 && !empty, empty, note: empty ? whyEmpty(refused) : '', denials: refused, text: scrub(result?.text || '').slice(0, 3000) };
        record(t, scrub, { type: 'note', text: `${kind === 'init' ? 'Setup' : kind === 'skill' ? 'Skill run' : 'Tick'} ${error ? `ended: ${summary.error}` : summary.idle ? 'finished: nothing to dispatch.' : empty ? `finished. ${summary.note}` : 'finished.'}` });
        // The session and everything it started are gone: tasks it had taken and not finished go back in the queue now, not in four hours.
        const freed = await releaseClaims({ gh: acct.gh, repo: parseRepo(repo).full, login: acct.login, claims: [...t.claims] }).catch(() => []);
        summary.freed = freed;
        for (const f of freed) { if (f.to === 'needs-human') { t.did.escalation += 1; c.counters.escalations += 1; } record(t, scrub, { type: 'note', text: f.to === 'ready' ? `#${f.number} was left unfinished, so it is back in the queue. The work so far is kept.` : `#${f.number} was left unfinished again, so it now waits for you.` }); }
        await t.write;
        await remember(t, { ok: !error && !empty, stopped, costUsd: cost });
        s.child = null; s.tick = null; s.lastTick = { ...summary, events: t.events.slice(-80) };
        save(); onChange(repo);
        try { onFinish(repo, summary); } catch {}
        done(summary);
      };
      child.on('error', (e) => finish(null, e));
      child.on('close', (code) => finish(code, null));
    });
  }

  async function loop(repo, key, kind, extra = {}) {
    const s = state(key);
    for (;;) {
      if (s.stopping) break;
      let summary;
      try { capCheck(key); summary = await runSession(repo, key, kind, extra); }
      catch (e) { s.lastError = claudeAuth.scrub(accounts.scrub(String(e.message || e))); break; }
      if (s.stopping || s.mode !== 'continuous' || kind !== 'tick') break;
      if (!summary.ok) { s.lastError = `Stopped after a failed tick: ${summary.error}`; break; } // never loop on errors
      s.emptyStreak = summary.empty ? s.emptyStreak + 1 : 0;
      if (s.emptyStreak >= 2) { s.lastError = `Stopped after two rounds with nothing to show. ${summary.note}`; break; } // more of the same would only cost more
      s.idleStreak = summary.idle ? s.idleStreak + 1 : 0;
      if (!s.paused) {
        // Nothing to do last time: wait longer before spending another session on it.
        const wait = Math.min(lim.idleMaxMs, lim.intervalMs * 2 ** Math.min(s.idleStreak, 6));
        s.status = 'waiting'; s.nextAt = Date.now() + wait; onChange(repo);
        await new Promise((r) => { s.wake = r; s.timer = setTimeout(r, wait); });
        clearTimeout(s.timer); s.timer = null; s.wake = null; s.nextAt = 0;
        if (s.stopping) break;
      }
      if (s.paused) {
        s.status = 'paused'; onChange(repo);
        await new Promise((r) => { s.resume = r; });
        s.resume = null;
        if (s.stopping) break;
      }
    }
    s.status = 'idle'; s.mode = ''; s.stopping = false; s.paused = false; s.nextAt = 0; onChange(repo);
  }

  /** Start ticking. mode: 'once' | 'continuous'. Refuses without confirm: true, in read-only mode, without the plugin or a gate, over the caps, or while a run is active. */
  async function start(repo, { mode = 'once', confirm } = {}) {
    const { full, key } = parseRepo(repo);
    if (!['once', 'continuous'].includes(mode)) throw new Error('mode must be "once" or "continuous".');
    guardStart(key, { confirm });
    capCheck(key);
    const s = state(key);
    s.status = 'starting'; s.mode = mode; s.stopping = false; s.paused = false; s.idleStreak = 0; s.emptyStreak = 0; s.lastError = '';
    try { await prepare(full, 'tick'); resolveClaude({ env }); } // surface "no gate" / clone / binary errors to the caller, not later
    catch (e) { s.status = 'idle'; s.mode = ''; throw e; }
    void loop(full, key, 'tick');
    await new Promise((r) => setTimeout(r, 30));
    return pub(key, full);
  }

  /** Run /delivery-loop:init once. It creates labels on GitHub and scaffolds files, so it needs its own confirmation. */
  async function setup(repo, { confirm } = {}) {
    const { full, key } = parseRepo(repo);
    guardStart(key, { confirm }, 'setup creates the delivery-loop labels on GitHub and opens a pull request with the scaffolding.');
    capCheck(key);
    const s = state(key);
    s.status = 'starting'; s.mode = 'setup'; s.stopping = false; s.paused = false; s.lastError = '';
    try { await prepare(full, 'init'); resolveClaude({ env }); } catch (e) { s.status = 'idle'; s.mode = ''; throw e; }
    void loop(full, key, 'init');
    await new Promise((r) => setTimeout(r, 30));
    return pub(key, full);
  }

  /**
   * Run one delivery-loop skill (implement a task, review or patch a PR, decompose specs, ...) as a single supervised
   * session in the same sandbox as a tick. Used by the chat's run_loop_skill tool; the approval card is the confirmation.
   */
  async function runSkill(repo, { skill, args = '', confirm } = {}) {
    const { full, key } = parseRepo(repo);
    skillPrompt(skill, args); // validates before anything starts
    guardStart(key, { confirm }, `running /delivery-loop:${skill} lets an agent push branches and open pull requests on this repository.`);
    capCheck(key);
    const s = state(key);
    s.status = 'starting'; s.mode = 'skill'; s.stopping = false; s.paused = false; s.lastError = '';
    try { await prepare(full, 'skill', { gate: RUNNABLE_SKILLS[skill].gate }); resolveClaude({ env }); } catch (e) { s.status = 'idle'; s.mode = ''; throw e; }
    void loop(full, key, 'skill', { skill, args: String(args ?? '').trim().replace(/\s+/g, ' ') });
    await new Promise((r) => setTimeout(r, 30));
    return pub(key, full);
  }

  /**
   * Hand one task to another agent CLI (Codex). The agent edits a throwaway worktree with no GitHub token; this code
   * then runs the repo's gate, commits, pushes the branch and opens the pull request as agent-authored. Never merges.
   */
  async function runExternal(repo, { agent = 'codex', issue, confirm } = {}) {
    const { full, key } = parseRepo(repo);
    const def = EXTERNAL_AGENTS[agent];
    const n = Number(String(issue ?? '').replace(/^#/, ''));
    if (!def) throw new Error(`Unknown agent "${agent}". Available: ${Object.keys(EXTERNAL_AGENTS).join(', ')}.`);
    if (!Number.isInteger(n) || n < 1) throw new Error('issue must be an issue number.');
    guardStart(key, { confirm }, `${def.label} will edit code for issue #${n} and gh-board will push a branch and open a pull request on this repository.`);
    capCheck(key);
    const bin = resolveExternal(agent, { env });
    const s = state(key); const c = cfg(key);
    s.status = 'starting'; s.mode = 'skill'; s.stopping = false; s.paused = false; s.lastError = '';
    let prep;
    try { prep = await prepare(full, 'skill', { gate: true }); } catch (e) { s.status = 'idle'; s.mode = ''; throw e; }
    const { acct, ws, conf } = prep;
    const base = ws.branch;
    const branch = externalBranch(agent, n);
    const wt = join(ws.dir, '.worktrees', `ext-${agent}-${n}`);
    const agentEnv = buildEnv({ base: env, token: null, claudeEnv: {}, pass: [...def.envPass, ...envPass], apiHost });
    const scrub = makeScrubber([acct.token, ...def.envPass.map((k) => env[k])], (x) => claudeAuth.scrub(accounts.scrub(x)));
    const feat = await features(full, 'external', { agent, issue: n });
    const id = new Date().toISOString().replace(/[:.]/g, '-');
    await mkdir(runsDir(full), { recursive: true });
    const t = { want: feat.want, guess: feat.guess, id, kind: 'skill', startedAt: new Date().toISOString(), activity: `Starting ${def.label}…`, model: def.label, turns: 0, events: [], file: join(runsDir(full), `${id}.jsonl`), write: Promise.resolve(), prompt: `${def.label} implements #${n}`, tools: new Map(), did: { dispatched: 1, prOpened: 0, merged: 0, escalation: 0 } };
    s.tick = t; s.status = 'running';
    day(key).ticks += 1; c.counters.ticks += 1; save();
    record(t, scrub, { type: 'note', text: `${def.label} started on #${n} as @${acct.login}'s task, branch ${branch}.` });
    onChange(full);

    const run = (async () => {
      const g = (args, o = {}) => git(['-C', ws.dir, ...args], o);
      const note = (text) => { t.activity = text; record(t, scrub, { type: 'note', text }); onChange(full); };
      const issueData = await acct.gh(`/repos/${full}/issues/${n}`);
      if (issueData.pull_request) throw new Error(`#${n} is a pull request, not a task.`);
      if (issueData.state !== 'open') throw new Error(`#${n} is closed.`);
      await rm(wt, { recursive: true, force: true });
      await g(['worktree', 'prune']).catch(() => {});
      await g(['worktree', 'add', '-B', branch, wt, `origin/${base}`]);
      const w = (args, o = {}) => git(['-C', wt, ...args], o);
      note(`Worktree ready; ${def.label} is working.`);
      // The agent
      const outcome = await new Promise((done) => {
        const child = place.spawn(bin.command, [...bin.prefix, ...def.args()], { cwd: wt, env: agentEnv, shell: bin.shell, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
        s.child = child;
        let timedOut = false; let spawnErr = null;
        const timer = setTimeout(() => { timedOut = true; place.kill(child); }, lim.tickTimeoutMs);
        const out = lineSplitter((line) => { for (const ev of parseExternalLine(line)) { if (ev.type === 'tool') t.activity = `$ ${scrub(ev.summary)}`.slice(0, 240); else if (ev.type === 'text') t.activity = scrub(ev.text).split('\n')[0].slice(0, 240); record(t, scrub, ev); } onChange(full); });
        child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
        child.stdout.on('data', (d) => out.push(d));
        child.stderr.on('data', (d) => { const l = String(d).trim(); if (l) record(t, scrub, { type: 'stderr', text: l.slice(0, 800) }); });
        child.stdin.on('error', () => {});
        child.stdin.end(externalPrompt({ issue: issueData, conf, base }));
        child.on('error', (e) => { spawnErr = e; });
        child.on('close', (code) => { clearTimeout(timer); out.end(); done({ code, timedOut, spawnErr }); });
      });
      s.child = null;
      if (s.stopping) throw new Error('Stopped.');
      if (outcome.spawnErr) throw new Error(`Could not start ${def.label}: ${outcome.spawnErr.message}`);
      if (outcome.timedOut) throw new Error(`${def.label} timed out after ${Math.round(lim.tickTimeoutMs / 60000)} minutes.`);
      if (outcome.code !== 0) throw new Error(`${def.label} exited with code ${outcome.code}. Check its login (${def.help}).`);
      // The result
      const changed = (await w(['status', '--porcelain'])).trim();
      if (!changed) throw new Error(`${def.label} made no changes.`);
      note('Running the gate on its work…');
      const gateCmd = String(conf.GATE_CMD || '').trim();
      const gate = await new Promise((done) => {
        const p = place.spawn(gateCmd, [], { cwd: wt, env: agentEnv, shell: true, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
        s.child = p;
        let tail = ''; const keep = (d) => { tail = (tail + d).slice(-1500); };
        p.stdout.on('data', keep); p.stderr.on('data', keep);
        const timer = setTimeout(() => place.kill(p), lim.tickTimeoutMs);
        p.on('error', (e) => { clearTimeout(timer); done({ ok: false, tail: e.message }); });
        p.on('close', (code) => { clearTimeout(timer); done({ ok: code === 0, tail }); });
      });
      s.child = null;
      if (s.stopping) throw new Error('Stopped.');
      if (!gate.ok) { record(t, scrub, { type: 'note', text: `Gate failed: ${gate.tail.trim().split('\n').slice(-6).join(' | ')}` }); throw new Error(`The gate failed on ${def.label}'s work, so nothing was pushed. Last output: ${scrub(gate.tail.trim().split('\n').slice(-3).join(' | ')).slice(0, 300)}`); }
      const title = `${String(issueData.title || `Task ${n}`).slice(0, 120)} (#${n})`;
      await w(['add', '-A']);
      await w(['-c', `user.name=gh-board (${def.label})`, '-c', 'user.email=noreply@gh-board.invalid', 'commit', '--quiet', '-m', `${title}\n\nAuthored by ${def.label} through gh-board.`]);
      note(`Gate passed; pushing ${branch}…`);
      await w(['push', '--force-with-lease', 'origin', `HEAD:refs/heads/${branch}`], { token: acct.token, timeout: 120000 });
      const pr = await acct.gh(`/repos/${full}/pulls`, { method: 'POST', body: { title, head: branch, base, body: `Closes #${n}\n\nImplemented by ${def.label} through gh-board. The gate (\`${gateCmd}\`) passed on this branch before it was pushed. It still needs the independent review and your merge.` } });
      await acct.gh(`/repos/${full}/issues/${pr.number}/labels`, { method: 'POST', body: { labels: ['agent-authored', 'status:in-review'] } }).catch(() => {});
      for (const l of ['status:ready', 'status:claimed']) await acct.gh(`/repos/${full}/issues/${n}/labels/${encodeURIComponent(l)}`, { method: 'DELETE' }).catch(() => {});
      await acct.gh(`/repos/${full}/issues/${n}/labels`, { method: 'POST', body: { labels: ['status:in-review'] } }).catch(() => {});
      t.did.prOpened += 1; c.counters.prsOpened += 1;
      note(`Opened PR #${pr.number}.`);
      return { pr: pr.number };
    })();

    void (async () => {
      let error = '';
      try { await run; } catch (e) { error = scrub(String(e?.message || e)).slice(0, 600); }
      await rm(wt, { recursive: true, force: true }).catch(() => {});
      await git(['-C', ws.dir, 'worktree', ...(workspaces.isLinked(repo) ? ['remove', '--force', '--', wt] : ['prune'])]).catch(() => {}); // in the user's clone, only ours
      const stopped = s.stopping;
      const summary = { id, kind: 'skill', ms: Date.now() - Date.parse(t.startedAt), guess: t.guess, startedAt: t.startedAt, endedAt: new Date().toISOString(), ok: !error, error, stopped, turns: 0, costUsd: 0, did: t.did, idle: false, denials: [], text: error ? '' : `${def.label} opened a pull request for #${n}.` };
      record(t, scrub, { type: 'note', text: error ? `${def.label} run ended: ${error}` : `${def.label} run finished.` });
      await t.write;
      await remember(t, { ok: !error, stopped, costUsd: null }); // what the other agent used is not reported to us
      s.child = null; s.tick = null; s.lastTick = { ...summary, events: t.events.slice(-80) };
      if (error && !stopped) s.lastError = error;
      s.status = 'idle'; s.mode = ''; s.stopping = false;
      save(); onChange(full);
      try { onFinish(full, summary); } catch {}
    })();
    await new Promise((r) => setTimeout(r, 30));
    return pub(key, full);
  }
  const externalAgents = () => externalList().map((a) => { try { return { ...a, ok: !!resolveExternal(a.id, { env }), error: '' }; } catch (e) { return { ...a, ok: false, error: String(e.message || e) }; } });

  /** Stop now: kill the session's whole process tree and cancel anything scheduled. */
  function stop(repo) {
    const { full, key } = parseRepo(repo);
    const s = state(key);
    if (!active(s)) return pub(key, full);
    s.stopping = true;
    if (s.timer) clearTimeout(s.timer);
    place.kill(s.child);
    s.wake?.(); s.resume?.();
    onChange(full);
    return pub(key, full);
  }
  /** Global kill switch. */
  function stopAll() { const out = []; for (const [key, s] of live) if (active(s)) { stop(key); out.push(key); } void tries.stop(); return { stopped: out }; }
  /** Pause: let the current tick finish, then do not start another until resumed. */
  function pause(repo) {
    const { full, key } = parseRepo(repo); const s = state(key);
    if (s.mode !== 'continuous' || !active(s)) throw new Error('Only a continuous run can be paused.');
    s.paused = true;
    if (s.status === 'waiting') { clearTimeout(s.timer); s.status = 'paused'; s.nextAt = 0; s.wake?.(); }
    onChange(full); return pub(key, full);
  }
  function resume(repo) {
    const { full, key } = parseRepo(repo); const s = state(key);
    if (readOnly) throw new Error('READ_ONLY=1: the runner is disabled.');
    s.paused = false; s.resume?.();
    onChange(full); return pub(key, full);
  }

  /**
   * The autonomy dial. Raising it needs confirm: true; auto-merge additionally needs the repo's gate to exist
   * and check something, and the literal acknowledgement "auto-merge".
   */
  async function setAutonomy(repo, { autonomy, parallel, confirm, acknowledge } = {}) {
    const { full, key } = parseRepo(repo);
    if (!AUTONOMY.includes(autonomy)) throw new Error(`autonomy must be one of: ${AUTONOMY.join(', ')}.`);
    const c = cfg(key);
    if (active(state(key))) throw new Error('Stop the run before changing autonomy.');
    if (autonomy !== 'supervised') {
      if (readOnly) throw new Error('READ_ONLY=1: autonomy cannot be raised.');
      if (confirm !== true) throw new Error('Confirmation required to raise autonomy above Supervised.');
      if (autonomy === 'auto') {
        if (acknowledge !== 'auto-merge') throw new Error('Auto-merge lets agents merge their own pull requests. Type "auto-merge" to acknowledge.');
        const r = await repoReadiness(full);
        if (!r.gate.ok) throw new Error(`Auto-merge needs a gate: ${r.gate.reason}`);
      }
    }
    c.autonomy = autonomy;
    if (parallel !== undefined) c.parallel = Math.min(lim.parallelMax, Math.max(2, Math.floor(Number(parallel) || 3)));
    save(); onChange(full);
    return pub(key, full);
  }

  /** Per-repo model policy choice: preset, tier overrides, modules marked sensitive. Local only; nothing reaches GitHub. */
  function modelChoice(repo) {
    const m = cfg(parseRepo(repo).key).models || {};
    return { preset: PRESETS[m.preset] ? m.preset : DEFAULT_PRESET, tiers: m.tiers || {}, sensitive: Array.isArray(m.sensitive) ? m.sensitive : [] };
  }
  function setModelChoice(repo, { preset, tiers, sensitive } = {}) {
    const c = cfg(parseRepo(repo).key);
    const cur = modelChoice(repo);
    if (preset !== undefined) { if (!PRESETS[preset]) throw new Error(`Unknown preset "${preset}". Use one of: ${Object.keys(PRESETS).join(', ')}.`); cur.preset = preset; }
    if (tiers !== undefined) { checkTiers(tiers); cur.tiers = Object.fromEntries(TIERS.filter((t) => String(tiers?.[t] ?? '').trim()).map((t) => [t, String(tiers[t]).trim()])); }
    if (sensitive !== undefined) cur.sensitive = [...new Set((Array.isArray(sensitive) ? sensitive : []).map((s) => String(s).trim()).filter((s) => /^[\w.-]{1,60}$/.test(s)))];
    c.models = cur; save();
    return cur;
  }

  /**
   * "Test models": one tiny prompt per model, no tools, no GitHub token, in an empty directory. Never automatic:
   * it spends a little on each model, so the caller must pass confirm: true.
   */
  async function testModels(models, { confirm } = {}) {
    if (confirm !== true) throw new Error('Confirmation required: the test sends one short prompt to each model.');
    const list = [...new Set((models || []).map((m) => String(m).trim()).filter(Boolean))].slice(0, 4);
    const bin = resolveClaude({ env });
    const cwd = join(dataDir, '.runs', '.model-test');
    await mkdir(cwd, { recursive: true });
    const childEnv = buildEnv({ base: env, token: '', claudeEnv: claudeAuth.agentEnv({}), pass: envPass });
    const scrub = makeScrubber([childEnv.ANTHROPIC_API_KEY, childEnv.CLAUDE_CODE_OAUTH_TOKEN], (x) => claudeAuth.scrub(accounts.scrub(x)));
    const one = (model) => new Promise((done) => {
      const args = ['-p', 'Reply with the single word ok.', '--model', model, '--max-turns', '1', '--output-format', 'stream-json', '--verbose', '--tools', '', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--strict-mcp-config', '--no-chrome', '--no-session-persistence'];
      const started = Date.now();
      let result = null; let served = ''; let errText = '';
      const child = place.spawn(bin.command, [...bin.prefix, ...args], { cwd, env: childEnv, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
      const timer = setTimeout(() => { errText = 'Timed out after 90 seconds.'; place.kill(child); }, 90000);
      const out = lineSplitter((line) => { try { const o = JSON.parse(line); if (o.type === 'system' && o.subtype === 'init') served = o.model || ''; for (const ev of parseStreamObject(o)) if (ev.type === 'result') result = ev; } catch { /* not JSON */ } });
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => out.push(d)); child.stderr.on('data', (d) => { if (errText.length < 600) errText += d; });
      const finish = (spawnError) => {
        clearTimeout(timer); out.end();
        const ok = !!result && !result.isError;
        done({ model, ok, served, ms: Date.now() - started, costUsd: result?.costUsd || 0, error: ok ? '' : scrub(spawnError?.message || result?.text || errText.trim().split('\n').pop() || 'Claude Code exited without an answer.').slice(0, 300) });
      };
      child.on('error', finish); child.on('close', () => finish(null));
    });
    const results = [];
    for (const m of list) results.push(await one(m)); // one at a time: this is a check, not a benchmark
    return { results, at: new Date().toISOString() };
  }

  /** Past ticks of a repo, newest first, and the events of one. */
  async function history(repo, limit = 20) {
    try { return (await readdir(runsDir(repo))).filter((f) => f.endsWith('.jsonl')).sort().reverse().slice(0, limit).map((f) => f.replace(/\.jsonl$/, '')); } catch { return []; }
  }
  async function log(repo, id) {
    if (!/^[\w.-]{10,40}$/.test(String(id || ''))) throw new Error('Bad tick id.');
    const text = await readFile(join(runsDir(repo), `${id}.jsonl`), 'utf8').catch(() => '');
    return text.split('\n').filter(Boolean).slice(-2000).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  }

  /**
   * The sessions of a repo that touched one issue or PR, newest first, read from the saved logs. A session's cost is for
   * the whole session, so when it also touched other issues the entry says so (shared) instead of claiming it all.
   */
  async function issueRuns(repo, { issue = 0, pr = 0 } = {}) {
    const want = new Set([issue, pr].filter((n) => Number.isInteger(n) && n > 0));
    const out = [];
    if (!want.size) return { runs: [], costUsd: 0, exactCostUsd: 0 };
    for (const id of await history(repo, 30)) {
      const events = await log(repo, id).catch(() => []);
      const touched = new Set(); const notes = []; let costUsd = 0; let turns = 0; let ok = true;
      for (const e of events) {
        const text = String(e.type === 'tool' ? e.summary : e.type === 'text' ? e.text : '');
        for (const m of text.matchAll(/(?:#|issues\/|pull\/|(?:pr|issue)\s+(?:view|diff|review|merge|checks|edit|comment|close|reopen)\s+)(\d{1,7})\b/gi)) touched.add(Number(m[1]));
        if (e.type === 'tool' && [...want].some((n) => new RegExp(`(?:#|/|\\s)${n}\\b`).test(text)) && notes.length < 6) notes.push(String(e.summary).slice(0, 160));
        if (e.type === 'result') { costUsd = e.costUsd || 0; turns = e.turns || 0; ok = !e.isError; }
      }
      if (![...want].some((n) => touched.has(n))) continue;
      const others = [...touched].filter((n) => !want.has(n)).length;
      out.push({ id, at: events[0]?.t || '', costUsd: Math.round(costUsd * 10000) / 10000, turns, ok, shared: others > 0, notes });
    }
    const sum = (l) => Math.round(l.reduce((a, r) => a + r.costUsd, 0) * 100) / 100;
    return { runs: out, costUsd: sum(out), exactCostUsd: sum(out.filter((r) => !r.shared)) };
  }

  // "Try it on this computer" (runner/try.mjs): one pull request's branch, started only after its own confirmation.
  const tries = createTry({ prepare: (repo) => prepare(repo, 'try', { gate: false }), reader: (repo) => workspaces.reader(repo), childEnv: () => buildEnv({ base: env, token: null, claudeEnv: {}, pass: envPass }),
    place, scrub: (x) => claudeAuth.scrub(accounts.scrub(x)), readOnly, maxMs: num(env.RUNNER_TRY_MINUTES, 30) * 60000, onChange });

  const status = (repo) => { const { full, key } = parseRepo(repo); return pub(key, full); };
  const anyActive = () => [...live.values()].some(active);
  /** Every repo with a run now or since the server started, for the agents list. */
  const agents = () => [...live.entries()].filter(([, s]) => active(s) || s.lastTick || s.lastError).map(([key, s]) => {
    const t = s.lastTick;
    const problem = active(s) || t?.stopped ? '' : s.lastError || (t && !t.ok ? t.error : t?.did.escalation ? 'Escalated a task to you.' : '');
    return { repo: s.repo || key, status: s.status, activity: s.tick?.activity || '', endedAt: active(s) ? '' : t?.endedAt || '', problem };
  });
  /** Repos (lowercase owner/name) with a run in progress. */
  const activeRepos = () => [...live.entries()].filter(([, s]) => active(s)).map(([key]) => key);
  process.once('exit', () => { for (const s of live.values()) place.kill(s.child); tries.killNow(); });

  return { start, stop, stopAll, pause, resume, setup, runSkill, setAutonomy, status, preflight, readiness: repoReadiness, readerFor, modulesOf, gateOf, modelChoice, setModelChoice, testModels, history, log, issueRuns, runExternal, externalAgents, estimate, tryStart: tries.start, tryStop: tries.stop, tryStatus: tries.status, anyActive, agents, activeRepos, workspaces, limits: lim };
}
