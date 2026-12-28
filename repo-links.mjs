// Where the user's repositories live on this computer: one folder chosen in Settings, and the clone linked to each repo.
// These folders belong to the user. gh-board clones into them and fetches, and never resets, prunes, re-points or
// deletes one. Chat reads a separate worktree of the clone (repo-cache.mjs), so untracked files such as .env stay out.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { access, constants, mkdir, readdir, realpath, rename, rm, rmdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import { parseRepo, git, SYNC_TIMEOUT_MS } from './repo-cache.mjs';

export const BIG_MB = 1024;
const win = process.platform === 'win32';
const same = (a, b) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);
const inside = (root, p) => { const r = relative(root, p); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** "owner/name" (lower case) of a git remote on `base`, or ''. `https` says whether a token can be used with it. */
export function remoteRepo(url, base = 'https://github.com') {
  const s = String(url || '').trim().replace(/\\/g, '/');
  const strip = (p) => p.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
  const b = base.replace(/\\/g, '/').replace(/\/+$/, '');
  if (s.toLowerCase().startsWith(`${b.toLowerCase()}/`)) return { repo: strip(s.slice(b.length)), https: true };
  if (b !== 'https://github.com') return { repo: '', https: false };
  let m = /^https:\/\/(?:[^@/]+@)?(?:www\.)?github\.com\/(.+)$/i.exec(s);
  if (m) return { repo: strip(m[1]), https: true };
  m = /^(?:ssh:\/\/)?(?:[\w.-]+@)?(?:ssh\.)?github\.com(?::\d+)?[:/](.+)$/i.exec(s);
  return m ? { repo: strip(m[1]), https: false } : { repo: '', https: false };
}

export function createRepoLinks({ dir, appDir = dir, remoteBase = 'https://github.com' }) {
  const FILE = join(dir, '.repo-links.json');
  let state = { version: 1, root: '', repos: {} };
  try { const j = JSON.parse(readFileSync(FILE, 'utf8')); if (j?.repos && typeof j.repos === 'object') state = { version: 1, root: String(j.root || ''), repos: j.repos }; } catch { /* first use */ }
  const save = () => { writeFileSync(`${FILE}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 }); renameSync(`${FILE}.tmp`, FILE); };
  const jobs = new Map(); // key -> { text, error, promise }
  const urlOf = (repo) => { const { full } = parseRepo(repo); return `${remoteBase.replace(/[\\/]+$/, '')}/${full}.git`; };
  const isClone = (p) => existsSync(join(p, '.git'));

  /** The linked clone of a repo, or null when there is none (or its folder is gone, for example an unplugged drive). */
  const pathOf = (repo) => { try { const l = state.repos[parseRepo(repo).key]; return l && isClone(l.path) ? l.path : null; } catch { return null; } };

  async function originOf(path) {
    const top = (await git(['-C', path, 'rev-parse', '--show-toplevel']).catch(() => '')).trim();
    if (!top || !same(await realpath(top), await realpath(path))) return { repo: '', https: false };
    return remoteRepo((await git(['-C', path, 'config', '--get', 'remote.origin.url']).catch(() => '')).trim(), remoteBase);
  }

  /** Is this folder one that repositories may be cloned into? Creates it when asked to. Returns its real path. */
  async function checkRoot(input, { create = false } = {}) {
    let p = String(input ?? '').trim().replace(/^"(.*)"$/, '$1');
    if (p === '~' || /^~[\\/]/.test(p)) p = join(homedir(), p.slice(1));
    if (!p) throw new Error('Type a folder first.');
    if (p.includes('\0') || !isAbsolute(p) || (win && !/^[A-Za-z]:[\\/]/.test(p))) throw new Error(win ? 'Use a full path that starts with a drive letter, for example C:\\Users\\you\\Documents\\Repos. Network folders are not supported.' : 'Use a full path that starts with /.');
    p = resolve(p);
    const refuse = (x) => {
      if (same(x, parse(x).root)) throw new Error('Choose a folder, not a whole drive.');
      if (same(x, resolve(homedir()))) throw new Error('Choose a folder inside your home folder, not the home folder itself.');
      if (inside(resolve(appDir), x) || inside(resolve(dir), x)) throw new Error("Choose a folder outside gh-board's own folder.");
    };
    refuse(p);
    if (!existsSync(p)) {
      if (!create) throw Object.assign(new Error('That folder does not exist yet.'), { missing: true });
      await mkdir(p, { recursive: true });
    }
    const real = await realpath(p);
    refuse(real);
    if (!(await stat(real)).isDirectory()) throw new Error('That is a file, not a folder.');
    // Windows reports folders as writable whatever their permissions, so try it.
    const probe = join(real, `.gh-board-check-${process.pid}-${Date.now()}`);
    try { await access(real, constants.W_OK); await mkdir(probe); await rm(probe, { recursive: true, force: true }); } catch { throw new Error('gh-board cannot write to that folder.'); }
    return real;
  }

  const setRoot = async (input, o) => { const root = await checkRoot(input, o); state.root = root; save(); return view(); };

  /** Folders inside `at`, for choosing one in the browser. Names only. */
  async function browse(at) {
    const p = at ? resolve(String(at)) : homedir();
    if (win && !/^[A-Za-z]:[\\/]/.test(p)) throw new Error('Network folders are not supported.');
    let names;
    try { names = (await readdir(p, { withFileTypes: true })).filter((e) => e.isDirectory() && !/^[.$]/.test(e.name)).map((e) => e.name); }
    catch { throw new Error('That folder cannot be opened.'); }
    const up = dirname(p);
    return { path: p, parent: same(up, p) ? null : up, folders: names.sort((a, b) => a.localeCompare(b)).slice(0, 500).map((name) => ({ name, path: join(p, name) })) };
  }

  /** Clones already in the chosen folder (up to two levels down) that are not linked yet. */
  async function found() {
    if (!state.root || !existsSync(state.root)) return [];
    const dirs = async (p) => (await readdir(p, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules').slice(0, 200).map((e) => join(p, e.name));
    const clones = [];
    for (const d of await dirs(state.root)) { if (isClone(d)) clones.push(d); else clones.push(...(await dirs(d)).filter(isClone)); }
    const out = [];
    for (let i = 0; i < Math.min(clones.length, 200); i += 8) {
      out.push(...await Promise.all(clones.slice(i, i + 8).map(async (path) => ({ path, repo: (await originOf(path).catch(() => ({ repo: '' }))).repo }))));
    }
    return out.filter((c) => { try { return c.repo && !state.repos[parseRepo(c.repo).key]; } catch { return false; } });
  }

  const put = (repo, path, how) => { const { full, key } = parseRepo(repo); state.repos[key] = { repo: full, path, how, at: new Date().toISOString() }; save(); };

  /** Link a clone the user already has, after checking that it is a clone of this repo. */
  async function link(repo, input) {
    const { full, key } = parseRepo(repo);
    const p = String(input ?? '').trim().replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(p) || p.includes('\0') || (win && !/^[A-Za-z]:[\\/]/.test(p))) throw new Error('Use the full path of the folder.');
    if (!existsSync(p)) throw new Error('That folder does not exist.');
    const real = await realpath(resolve(p));
    if (inside(join(resolve(appDir), '.repo-cache'), real) || inside(join(resolve(dir), '.workspaces'), real)) throw new Error("That is gh-board's own copy. Choose your clone.");
    if (!isClone(real)) throw new Error('That folder is not a git clone.');
    const origin = await originOf(real);
    if (origin.repo !== key) throw new Error(origin.repo ? `That folder is a clone of ${origin.repo}, not ${full}.` : `That folder's "origin" remote is not ${full} on GitHub.`);
    put(full, real, 'existing');
    jobs.delete(key);
    return view();
  }

  /** Forget the link. The folder stays exactly as it is. */
  function unlink(repo) { const { key } = parseRepo(repo); delete state.repos[key]; jobs.delete(key); save(); return view(); }

  /**
   * Make sure the repo has a linked clone, cloning it into <folder>/<owner>/<name> when it does not. Returns its path,
   * or null when no folder is chosen. The clone is built next to its final place and moved there when complete.
   */
  function ensure(repo, { token, sizeKb = 0, confirm = false } = {}) {
    const { full, key, owner, name } = parseRepo(repo);
    const have = pathOf(full);
    if (have) return Promise.resolve(have);
    if (state.repos[key]) return Promise.reject(new Error(`The folder linked to ${full} is missing: ${state.repos[key].path}. Put it back, or unlink it in Settings > Remote access.`));
    if (!state.root) return Promise.resolve(null);
    const running = jobs.get(key);
    if (running?.promise) return running.promise;
    const job = { text: `Cloning ${full}…`, error: '', promise: null };
    jobs.set(key, job);
    job.promise = (async () => {
      const root = await checkRoot(state.root).catch((e) => { throw new Error(`The folder for your repositories cannot be used: ${e.message}`); });
      const target = join(root, owner, name);
      if (existsSync(target) && (await readdir(target)).length) {
        const origin = isClone(target) ? await originOf(target) : { repo: '' };
        if (origin.repo !== key) throw new Error(`${target} already exists and is not a clone of ${full}. Move it, or link your clone in Settings > Remote access.`);
        put(full, target, 'existing');
        return target;
      }
      const mb = Math.round(sizeKb / 1024);
      if (mb > BIG_MB && !confirm) { job.big = true; throw new Error(`${full} is about ${(mb / 1024).toFixed(1)} GB, so it was not cloned automatically.`); }
      await mkdir(dirname(target), { recursive: true });
      const tmp = join(dirname(target), `.${name}.gh-board-${process.pid}-${Date.now()}`);
      try {
        await git(['clone', '--progress', '--no-recurse-submodules', '--', urlOf(full), tmp], {
          cwd: root, token, timeout: SYNC_TIMEOUT_MS * 10,
          onStderr: (s) => { const m = [...s.matchAll(/(Receiving objects|Resolving deltas|Updating files):\s+(\d+)%/g)].pop(); if (m) job.text = `Cloning ${full}: ${m[1].toLowerCase()} ${m[2]}%`; },
        });
        if (win) await git(['-C', tmp, 'config', 'core.longpaths', 'true']);
        if (existsSync(target)) await rmdir(target); // it was empty when checked; rmdir refuses if that changed
        // An antivirus scan can hold a new folder for a moment on Windows.
        for (let i = 0; ; i++) { try { await rename(tmp, target); break; } catch (e) { if (i >= 10) throw e; await sleep(300); } }
      } catch (e) { await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {}); throw e; }
      put(full, target, 'cloned');
      return target;
    })().then((p) => { jobs.delete(key); return p; }, (e) => { job.promise = null; job.error = String(e.message || e); throw e; });
    return job.promise;
  }

  /** Everything the UI shows. Paths are for the owner only; the routes decide who gets this. */
  function view() {
    const repos = Object.values(state.repos).map((l) => ({ repo: l.repo, path: l.path, how: l.how, state: isClone(l.path) ? 'linked' : 'missing' }));
    for (const [key, j] of jobs) if (!state.repos[key]) repos.push({ repo: key, path: '', how: '', state: j.promise ? 'cloning' : 'failed', text: j.promise ? j.text : j.error, big: !!j.big });
    return { root: state.root, suggested: join(homedir(), 'Documents', 'Repos'), repos };
  }

  return { root: () => state.root, pathOf, ensure, setRoot, browse, found, link, unlink, view, urlOf, originOf, name: () => basename(state.root) };
}
