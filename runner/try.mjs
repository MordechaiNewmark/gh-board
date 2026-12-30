// "Try it on this computer": run one pull request's branch here so its owner can open it in a browser, for
// repositories with no preview service. This RUNS THE BRANCH'S CODE on this computer, as the person who started
// gh-board, so it only ever starts after an explicit confirmation, only for the owner on their own computer, and
// only for a branch of the repository itself (never a fork's).
//
// The command comes from PREVIEW_CMD in .claude/delivery.conf on the base branch (for example PREVIEW_CMD="npm run dev"),
// never from the branch being tried. It gets PORT (a free port on 127.0.0.1) and no GitHub token and no Claude
// credential. One try runs at a time; it is stopped by the person, when gh-board stops, or after RUNNER_TRY_MINUTES.
import { createServer, connect } from 'node:net';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { parseRepo, git, checkRef } from '../repo-cache.mjs';
import { CONF_PATH } from '../loop/conf.mjs';

const confValue = (text, key) => {
  const m = new RegExp(`^\\s*(?:export\\s+)?${key}=(.*)$`, 'm').exec(String(text || ''));
  if (!m) return '';
  const v = m[1].trim(); const q = v[0];
  if (q === '"' || q === "'") { const end = v.indexOf(q, 1); return end > 0 ? v.slice(1, end) : v.slice(1); }
  return v.replace(/\s+#.*$/, '').trim();
};
export const previewCmd = (confText) => confValue(confText, 'PREVIEW_CMD');
export const NO_CMD = 'This repository does not say how to start itself. Add a line such as PREVIEW_CMD="npm run dev" to .claude/delivery.conf on the main branch. gh-board gives the command a free port in PORT.';

const freePort = () => new Promise((resolve, reject) => { const s = createServer(); s.unref(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const answers = (port) => new Promise((resolve) => { const c = connect({ port, host: '127.0.0.1' }); const end = (v) => { c.destroy(); resolve(v); }; c.once('connect', () => end(true)); c.once('error', () => end(false)); c.setTimeout(800, () => end(false)); });

/**
 * @param o.prepare  (repo) => { acct, ws, conf }   the runner's own workspace preparation
 * @param o.reader   (repo) => { read(path) }        the workspace's base-branch files
 * @param o.childEnv () => environment for the command: no GitHub token, no Claude credential
 * @param o.place    where processes run (runner/place.mjs)
 */
export function createTry({ prepare, reader, childEnv, place, scrub = (s) => s, readOnly = false, maxMs = 30 * 60000, readyMs = 180000, setupMs = 600000, onChange = () => {} }) {
  let cur = null; // the one try: { repo, pr, sha, status, url, port, startedAt, error, tail, child, timer, wt, dir }
  const view = () => (cur ? { repo: cur.repo, pr: cur.pr, sha: cur.sha, status: cur.status, url: cur.status === 'ready' ? cur.url : '', startedAt: cur.startedAt, error: cur.error, tail: cur.tail.slice(-12), stopsAt: cur.stopsAt } : null);
  const active = () => !!cur && ['preparing', 'starting', 'ready'].includes(cur.status);
  const note = (t, line) => { for (const l of scrub(String(line)).split(/\r?\n/)) if (l.trim()) t.tail.push(l.slice(0, 300)); if (t.tail.length > 40) t.tail.splice(0, t.tail.length - 40); };

  async function cleanup(t) {
    clearTimeout(t.timer); place.kill(t.child); t.child = null;
    if (t.wt) { await new Promise((r) => setTimeout(r, 300)); await rm(t.wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); await git(['-C', t.dir, 'worktree', 'prune']).catch(() => {}); }
  }
  const end = async (t, status, error = '') => { if (t.done) return; t.done = true; t.status = status; t.error = error; await cleanup(t); onChange(t.repo); };

  /** Run a shell command in the try's folder to its end. Resolves { ok, code }. */
  const runToEnd = (t, cmd, env, ms) => new Promise((resolve) => {
    const p = place.spawn(cmd, [], { cwd: t.wt, env, shell: true, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    t.child = p;
    p.stdout.on('data', (d) => note(t, d)); p.stderr.on('data', (d) => note(t, d));
    const timer = setTimeout(() => place.kill(p), ms);
    p.on('error', (e) => { clearTimeout(timer); note(t, e.message); resolve({ ok: false, code: null }); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, code }); });
  });

  /** Start trying one pull request. Refuses without confirm: true, in read-only mode, for a fork, or while another try runs. */
  async function start(repo, { pr, confirm } = {}) {
    const { full } = parseRepo(repo);
    const n = Number(pr);
    if (readOnly) throw new Error('READ_ONLY=1: nothing is run on this board.');
    if (!Number.isInteger(n) || n < 1) throw new Error('Say which pull request to try.');
    if (confirm !== true) throw new Error('Confirmation required: trying a pull request runs the code of its branch on this computer.');
    if (active()) throw new Error(`Pull request #${cur.pr} of ${cur.repo} is being tried on this computer. Stop that one first.`);
    const t = { repo: full, pr: n, sha: '', status: 'preparing', url: '', port: 0, startedAt: new Date().toISOString(), error: '', tail: [], child: null, timer: null, wt: '', dir: '', stopsAt: '', done: false };
    cur = t;
    try {
      const { acct, ws, conf } = await prepare(full);
      const p = await acct.gh(`/repos/${full}/pulls/${n}`);
      if (p.state !== 'open') throw new Error(`Pull request #${n} is not open.`);
      if (!p.head?.repo?.full_name || p.head.repo.full_name.toLowerCase() !== full.toLowerCase()) throw new Error('This pull request comes from a copy of the repository owned by someone else. Its code is not run here.');
      const sha = String(p.head.sha || '');
      if (!/^[0-9a-f]{40}$/i.test(sha) || !checkRef(p.head.ref)) throw new Error('GitHub did not say which commit this pull request is at.');
      const cmd = previewCmd(await reader(full).read(CONF_PATH));
      if (!cmd) throw new Error(NO_CMD);
      t.sha = sha; t.dir = ws.dir;
      const g = (args, o = {}) => git(['-C', ws.dir, ...args], o);
      await g(['fetch', '--no-recurse-submodules', '--quiet', 'origin', `+refs/heads/${p.head.ref}:refs/remotes/origin/${p.head.ref}`], { token: acct.token, timeout: 120000 });
      await g(['cat-file', '-e', `${sha}^{commit}`]).catch(() => { throw new Error('The pull request moved on while it was being fetched. Try again.'); });
      const wt = join(ws.dir, '.worktrees', `try-${n}`);
      await rm(wt, { recursive: true, force: true });
      await g(['worktree', 'prune']).catch(() => {});
      await g(['worktree', 'add', '--detach', wt, sha]);
      t.wt = wt;
      if (t.done) { await cleanup(t); return view(); } // stopped meanwhile
      t.port = await freePort(); t.url = `http://127.0.0.1:${t.port}`;
      const env = { ...childEnv(), PORT: String(t.port), HOST: '127.0.0.1', BROWSER: 'none' };
      void (async () => {
        const setup = String(conf.WORKTREE_SETUP_CMD || '').trim();
        if (setup) { note(t, `$ ${setup}`); const r = await runToEnd(t, setup, env, setupMs); if (t.done) return; if (!r.ok) return end(t, 'failed', 'Getting it ready failed. The last lines it printed are below.'); }
        t.status = 'starting'; note(t, `$ ${cmd}`); onChange(full);
        const child = place.spawn(cmd, [], { cwd: wt, env, shell: true, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
        t.child = child;
        child.stdout.on('data', (d) => note(t, d)); child.stderr.on('data', (d) => note(t, d));
        child.on('error', (e) => { note(t, e.message); void end(t, 'failed', 'It could not be started.'); });
        child.on('close', () => { void end(t, t.status === 'ready' ? 'stopped' : 'failed', t.status === 'ready' ? '' : 'It stopped before it answered. The last lines it printed are below.'); });
        const until = Date.now() + readyMs;
        while (!t.done && Date.now() < until) { if (await answers(t.port)) break; await new Promise((r) => setTimeout(r, 400)); }
        if (t.done) return;
        if (!(await answers(t.port))) return end(t, 'failed', `Nothing answered on port ${t.port}. The command has to listen on the port in PORT.`);
        t.status = 'ready'; t.stopsAt = new Date(Date.now() + maxMs).toISOString();
        t.timer = setTimeout(() => { void end(t, 'stopped', 'Stopped by itself after a while. Start it again to keep trying.'); }, maxMs);
        t.timer.unref?.();
        onChange(full);
      })();
      return view();
    } catch (e) {
      await end(t, 'failed', scrub(String(e.message || e)).slice(0, 600));
      throw new Error(t.error);
    }
  }

  async function stop() { if (cur && !cur.done) await end(cur, 'stopped'); return view(); }
  const killNow = () => { if (cur?.child) place.kill(cur.child); };
  return { start, stop, status: view, active, killNow };
}
