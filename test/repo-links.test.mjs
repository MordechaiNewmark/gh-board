// The user's own clones: real git against local bare repositories. Nothing here may be reset, re-pointed or deleted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ghb-links-')));
process.env.GH_BOARD_CACHE_DIR = join(root, 'cache');
mkdirSync(process.env.GH_BOARD_CACHE_DIR);
const { createRepoLinks, remoteRepo } = await import('../repo-links.mjs');
const { syncRepo, checkoutDir, guardPath, dropCheckout } = await import('../repo-cache.mjs');
const { createWorkspaces } = await import('../runner/workspace.mjs');
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const remotes = join(root, 'remotes');
const seed = join(root, 'seed');
function commit(file, text) { writeFileSync(join(seed, file), text); git(seed, 'add', '-A'); git(seed, 'commit', '-qm', file); git(seed, 'push', '-q', 'origin', 'main'); }
mkdirSync(join(remotes, 'Acme'), { recursive: true }); mkdirSync(seed);
git(root, 'init', '-q', '--bare', '-b', 'main', join(remotes, 'Acme', 'app.git'));
git(root, 'init', '-q', '--bare', '-b', 'main', join(remotes, 'Acme', 'other.git'));
git(seed, 'init', '-q', '-b', 'main'); git(seed, 'remote', 'add', 'origin', join(remotes, 'Acme', 'app.git'));
commit('.gitignore', '.env\n'); commit('a.txt', 'one\n');

let n = 0;
const make = () => { const dir = join(root, `data${++n}`); mkdirSync(dir); return { dir, repos: join(root, `repos${n}`), links: createRepoLinks({ dir, appDir: dir, remoteBase: remotes }) }; };
const sync = (links, extra = {}) => syncRepo('Acme/app', { info: { default_branch: 'main' }, clone: links.pathOf('Acme/app'), url: links.urlOf('Acme/app'), ...extra });

test('remotes: only github.com itself counts, in every form git accepts', () => {
  for (const u of ['https://github.com/Acme/App.git', 'https://github.com/acme/app/', 'https://x-access-token:abc@github.com/acme/app']) assert.deepEqual(remoteRepo(u), { repo: 'acme/app', https: true }, u);
  for (const u of ['git@github.com:acme/app.git', 'ssh://git@github.com/acme/app.git', 'ssh://git@ssh.github.com:443/acme/app.git']) assert.deepEqual(remoteRepo(u), { repo: 'acme/app', https: false }, u);
  for (const u of ['https://github.com.evil.test/acme/app', 'https://evil.test/github.com/acme/app', 'https://evil.test/@github.com/acme/app', 'git@notgithub.com:acme/app', '']) assert.equal(remoteRepo(u).repo, '', u);
});

test('the folder is checked before it is used', async () => {
  const { dir, repos, links } = make();
  await assert.rejects(links.setRoot('relative/path'), /full path/);
  await assert.rejects(links.setRoot(''), /Type a folder/);
  await assert.rejects(links.setRoot(process.platform === 'win32' ? 'C:\\' : '/'), /whole drive|full path/);
  if (process.platform === 'win32') await assert.rejects(links.setRoot('\\\\server\\share\\x'), /Network folders/);
  await assert.rejects(links.setRoot(join(dir, 'inside'), { create: true }), /outside gh-board/);
  await assert.rejects(links.setRoot(join(seed, 'a.txt')), /not a folder/);
  await assert.rejects(links.setRoot(repos), /does not exist yet/);
  assert.equal((await links.setRoot(repos, { create: true })).root, repos);
  assert.equal(createRepoLinks({ dir, remoteBase: remotes }).root(), repos, 'kept across restarts');
});

test('cloning: <folder>/<owner>/<repo>, once, with full history', async () => {
  const { repos, links } = make();
  assert.equal(await links.ensure('Acme/app'), null, 'nothing is cloned before a folder is chosen');
  await links.setRoot(repos, { create: true });
  const [a, b] = await Promise.all([links.ensure('Acme/app'), links.ensure('acme/app')]);
  assert.equal(a, b); assert.equal(a, join(repos, 'Acme', 'app'));
  assert.equal(git(a, 'rev-list', '--count', 'HEAD'), git(seed, 'rev-list', '--count', 'HEAD'));
  assert.equal(git(a, 'status', '--porcelain'), '');
  assert.deepEqual(links.view().repos.map((r) => [r.repo, r.state, r.how]), [['Acme/app', 'linked', 'cloned']]);
});

test('an existing folder: linked when it is the same repo, refused otherwise', async () => {
  const { repos, links } = make();
  await links.setRoot(repos, { create: true });
  mkdirSync(join(repos, 'Acme', 'app'), { recursive: true }); writeFileSync(join(repos, 'Acme', 'app', 'mine.txt'), 'keep');
  await assert.rejects(links.ensure('Acme/app'), /already exists and is not a clone/);
  assert.equal(readFileSync(join(repos, 'Acme', 'app', 'mine.txt'), 'utf8'), 'keep');
  assert.equal(links.view().repos[0].state, 'failed');
  const flat = join(repos, 'flat'); git(root, 'clone', '-q', join(remotes, 'Acme', 'app.git'), flat);
  assert.deepEqual((await links.found()).map((f) => [f.repo, f.path]), [['acme/app', flat]]);
  await assert.rejects(links.link('Acme/other', flat), /clone of acme\/app, not Acme\/other/);
  await assert.rejects(links.link('Acme/app', join(repos, 'Acme')), /not a git clone/);
  await links.link('Acme/app', flat);
  assert.equal(links.pathOf('ACME/APP'), flat);
  links.unlink('Acme/app');
  assert.equal(links.pathOf('Acme/app'), null); assert.ok(existsSync(join(flat, 'a.txt')), 'unlinking leaves the folder');
});

test('a big repo and a failed clone leave nothing behind', async () => {
  const { repos, links } = make();
  await links.setRoot(repos, { create: true });
  await assert.rejects(links.ensure('Acme/app', { sizeKb: 3e6 }), /about 2\.9 GB/);
  assert.equal(links.view().repos[0].big, true);
  await assert.rejects(links.ensure('Acme/missing'));
  assert.deepEqual(execFileSync(process.execPath, ['-e', `console.log(require('fs').readdirSync(${JSON.stringify(join(repos, 'Acme'))}).join())`], { encoding: 'utf8' }).trim(), '');
  assert.ok(await links.ensure('Acme/app', { sizeKb: 3e6, confirm: true }));
});

test('chat reads committed files only, and the clone is left alone', async () => {
  const { repos, links } = make();
  await links.setRoot(repos, { create: true });
  const clone = await links.ensure('Acme/app');
  git(clone, 'checkout', '-q', '-b', 'my-work');
  git(clone, 'remote', 'set-url', 'origin', 'git@github.com:Acme/app.git');
  writeFileSync(join(clone, '.env'), 'SECRET=1\n'); writeFileSync(join(clone, 'a.txt'), 'my edit\n');
  const before = { head: git(clone, 'rev-parse', 'HEAD'), status: git(clone, 'status', '--porcelain') };
  commit('b.txt', `two ${n}\n`);
  const r = await sync(links);
  const dir = checkoutDir('Acme/app');
  assert.equal(r.sha, git(seed, 'rev-parse', 'HEAD'), 'the newest commit');
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'one\n');
  assert.equal(existsSync(join(dir, '.env')), false);
  assert.equal((await guardPath(dir, 'a.txt', { want: 'file' })).ok, true);
  for (const p of ['.env', '.git', join(clone, '.env'), join(clone, 'a.txt')]) assert.equal((await guardPath(dir, p, { want: 'file' })).ok, false, p);
  await sync(links, { ref: git(seed, 'rev-parse', 'HEAD~1') });
  assert.deepEqual({ head: git(clone, 'rev-parse', 'HEAD'), status: git(clone, 'status', '--porcelain') }, before);
  assert.equal(git(clone, 'branch', '--show-current'), 'my-work');
  assert.equal(git(clone, 'config', 'remote.origin.url'), 'git@github.com:Acme/app.git');
  assert.equal(git(clone, 'rev-parse', '--is-shallow-repository'), 'false', 'history is not cut');
  await dropCheckout('Acme/app', { clone });
  assert.equal(existsSync(dir), false);
  assert.equal(git(clone, 'worktree', 'list').split('\n').length, 1);
  assert.equal(readFileSync(join(clone, '.env'), 'utf8'), 'SECRET=1\n');
  await links.ensure('Acme/app'); await sync(links); // and it can come back
  rmSync(clone, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  assert.equal(links.pathOf('Acme/app'), null);
  await assert.rejects(links.ensure('Acme/app'), /is missing/);
});

test('the loop fast-forwards a linked clone and refuses one that is not ready', async () => {
  const { dir, repos, links } = make();
  await links.setRoot(repos, { create: true });
  const clone = await links.ensure('Acme/app');
  const ws = createWorkspaces({ root: join(dir, '.workspaces'), remoteBase: remotes, linked: links.pathOf, originOf: links.originOf });
  commit('c.txt', `three ${n}\n`);
  git(clone, 'branch', 'keep-me'); git(clone, 'update-ref', 'refs/remotes/origin/gone', 'HEAD');
  const r = await ws.ensure('Acme/app', { branch: 'main' });
  assert.equal(r.dir, clone); assert.equal(r.sha, git(seed, 'rev-parse', 'HEAD')); assert.equal(r.warning, '');
  assert.ok(git(clone, 'rev-parse', 'refs/remotes/origin/gone'), 'nothing is pruned');
  await ws.ensure('Acme/app', { branch: 'main' });
  assert.equal(readFileSync(join(clone, '.git', 'info', 'exclude'), 'utf8').match(/worktrees/g).length, 1);
  writeFileSync(join(clone, 'a.txt'), 'edit'); await assert.rejects(ws.ensure('Acme/app', { branch: 'main' }), /uncommitted changes/);
  assert.equal(readFileSync(join(clone, 'a.txt'), 'utf8'), 'edit');
  git(clone, 'checkout', '-q', '--', 'a.txt'); git(clone, 'checkout', '-q', 'keep-me');
  await assert.rejects(ws.ensure('Acme/app', { branch: 'main' }), /on branch "keep-me"/);
  git(clone, 'checkout', '-q', 'main'); git(clone, 'remote', 'set-url', 'origin', 'git@github.com:Acme/app.git');
  await assert.rejects(ws.ensure('Acme/app', { branch: 'main' }), /SSH remote/);
});
