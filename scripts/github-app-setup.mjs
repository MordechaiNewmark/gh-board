// Run this yourself in a terminal:  node scripts/github-app-setup.mjs --url https://<your board>
//
// It prepares "choose single repositories" sign-in. You press one button on GitHub; the script does the rest:
//   1. opens a page in your browser with one button, which sends GitHub the description of the app (its name, the
//      address of your board, and the five permissions it asks for);
//   2. GitHub shows you that description and you press "Create GitHub App";
//   3. GitHub sends your browser back to this script on this computer, which fetches the new app's client id and
//      client secret from GitHub and saves them where the board reads its settings.
// The secret is never printed, and neither is the app's private key, which the board does not use and this script
// throws away. Nothing is changed on the board until you restart or redeploy it.
//
//   --url <address>   the address people open the board at (default http://localhost:<PORT or 3000>)
//   --name <name>     the app's name on GitHub (default gh-board-<four random characters>; names are unique on GitHub)
//   --org <name>      create the app under an organization you own, instead of your own account
//   --only-me         only your own account can use the app (default: any GitHub account, which open sign-up needs)
//   --save env        write the three settings into .env beside the board (the default for a board on this computer)
//   --save vercel     store them in the linked Vercel project with the vercel command (the default for an https address)
//   --no-open         do not open the browser; the address to open is printed
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { appManifest, PERMISSIONS } from '../github-app.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const stop = (msg) => { console.error(`\n${msg}`); process.exit(1); };
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : ''; };
const known = ['url', 'name', 'org', 'only-me', 'save', 'no-open', 'env-file', 'help'];
for (const a of args) if (a.startsWith('--') && !known.includes(a.slice(2))) stop(`Unknown option ${a}. Run with --help to see the options.`);
if (flag('help')) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n')); process.exit(0); }

try { process.loadEnvFile(join(root, '.env')); } catch { /* no .env yet */ }
const SITE = String(process.env.GITHUB_OAUTH_URL || 'https://github.com').replace(/\/+$/, '');
const API = String(process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
const url = (value('url') || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');
const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(url);
const save = value('save') || (local ? 'env' : 'vercel');
if (!['env', 'vercel'].includes(save)) stop('--save takes env or vercel.');
const org = value('org');
if (org && !/^[A-Za-z0-9](?:-?[A-Za-z0-9]){0,38}$/.test(org)) stop('--org takes the name of an organization as GitHub writes it.');
const name = value('name') || `gh-board-${randomBytes(2).toString('hex')}`;
const envFile = value('env-file') || join(root, '.env');
const state = randomBytes(24).toString('base64url');
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const SETTINGS = ['GITHUB_APP_CLIENT_ID', 'GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_SLUG'];
/** Put the three settings in .env, replacing lines of the same name and touching no other line. */
function saveEnv(values) {
  let text = ''; try { text = readFileSync(envFile, 'utf8'); } catch { /* a new file */ }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const kept = text.split(/\r?\n/).filter((l) => !SETTINGS.some((k) => new RegExp(`^\\s*${k}\\s*=`).test(l)));
  while (kept.length && !kept.at(-1).trim()) kept.pop();
  const out = [...kept, ...SETTINGS.map((k) => `${k}=${values[k]}`), ''].join(eol);
  writeFileSync(`${envFile}.tmp`, out, { mode: 0o600 }); renameSync(`${envFile}.tmp`, envFile);
  try { chmodSync(envFile, 0o600); } catch { /* Windows keeps its own permissions */ }
}
/** Store them in the linked Vercel project. The command line is fixed text; each value travels over stdin only. */
function saveVercel(values) {
  for (const k of SETTINGS) {
    const r = spawnSync(`vercel env add ${k} production --force`, { cwd: root, shell: true, input: values[k], encoding: 'utf8' });
    if (r.status !== 0) return false;
    console.log(`Saved ${k} in the Vercel project.`);
  }
  return true;
}

let manifest;
try { manifest = appManifest({ url, name, isPublic: !flag('only-me') }); } catch (e) { stop(e.message); }

const page = (title, body) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:12vh auto;padding:0 20px;color:#191919}@media (prefers-color-scheme:dark){body{background:#1f1f1e;color:#ececec}}button{font:inherit;font-weight:600;padding:10px 16px;border-radius:10px;border:0;background:#191919;color:#fff;cursor:pointer}@media (prefers-color-scheme:dark){button{background:#ececec;color:#191919}}li{margin:4px 0}</style>
<h1 style="font-size:22px">${esc(title)}</h1>${body}</html>`;

let finished = false;
const server = http.createServer(async (req, res) => {
  const at = new URL(req.url, 'http://x');
  const html = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(text); };
  if (req.method !== 'GET') return html(405, page('Not here', ''));
  if (at.pathname === '/') {
    const to = `${SITE}/${org ? `organizations/${org}/` : ''}settings/apps/new?state=${state}`;
    return html(200, page('Create the app for your board', `
<p>This sends GitHub the description of a new app named <b>${esc(name)}</b> for the board at <b>${esc(url)}</b>. GitHub shows it to you before anything is made.</p>
<p>People who sign in choose which repositories it may use. In those it asks for:</p>
<ul>${Object.entries(PERMISSIONS).map(([k, v]) => `<li>${esc(k.replace('_', ' '))}: ${v === 'write' ? 'read and write' : 'read only'}</li>`).join('')}</ul>
<form method="post" action="${esc(to)}"><input type="hidden" name="manifest" value="${esc(JSON.stringify({ ...manifest, redirect_url: `http://127.0.0.1:${server.address().port}/created` }))}"><button type="submit">Continue to GitHub</button></form>`));
  }
  if (at.pathname !== '/created') return html(404, page('Not here', ''));
  const given = at.searchParams.get('state') || '';
  if (given.length !== state.length || !timingSafeEqual(Buffer.from(given), Buffer.from(state))) return html(400, page('That did not come from this setup', '<p>Start again from the terminal window.</p>'));
  if (finished) return html(200, page('Already done', '<p>Go back to the terminal window.</p>'));
  const code = at.searchParams.get('code') || '';
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(code)) return html(400, page('GitHub sent no code', '<p>Start again from the terminal window.</p>'));
  let app;
  try {
    const r = await fetch(`${API}/app-manifests/${encodeURIComponent(code)}/conversions`, { method: 'POST', headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'gh-board-setup' }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    app = await r.json();
  } catch (e) {
    html(502, page('GitHub did not hand over the app', '<p>The app may have been created. Look in the terminal window.</p>'));
    stop(`GitHub did not hand over the new app's settings (${String(e.message || e).slice(0, 80)}). If the app was created, delete it at ${SITE}/settings/apps and run this again.`);
  }
  const values = { GITHUB_APP_CLIENT_ID: String(app?.client_id || ''), GITHUB_APP_CLIENT_SECRET: String(app?.client_secret || ''), GITHUB_APP_SLUG: String(app?.slug || '') };
  app.pem = ''; app.webhook_secret = ''; // not used by the board, and kept nowhere
  if (Object.values(values).some((v) => !v || /[\r\n]/.test(v))) {
    html(502, page('GitHub\'s answer was incomplete', '<p>Look in the terminal window.</p>'));
    stop(`GitHub's answer was incomplete. Delete the app at ${SITE}/settings/apps and run this again.`);
  }
  finished = true;
  let where = '';
  if (save === 'vercel' && saveVercel(values)) where = 'the Vercel project (Production)';
  else {
    if (save === 'vercel') console.log('\nThe vercel command did not take the settings (is it installed, and is this folder linked to the project?). They are saved in .env on this computer instead.');
    saveEnv(values);
    where = envFile;
  }
  html(200, page('The app is ready', '<p>Its settings are saved. Go back to the terminal window for the last step.</p>'));
  console.log(`
Done. The app "${app.name || name}" exists on GitHub: ${app.html_url || `${SITE}/apps/${values.GITHUB_APP_SLUG}`}
Saved in ${where}: ${SETTINGS.join(', ')}. The secret was not shown and is nowhere else.

The last step is yours:
  ${where === envFile && !local ? `Copy the three ${SETTINGS[0].slice(0, 11)}... lines from ${envFile} into the settings of the place that hosts the board, then redeploy it. Afterwards delete them from that file.` : local || where === envFile ? 'Restart the board.' : 'Redeploy the board: vercel deploy --prod'}

What changes when it is on:
  - "Continue with GitHub" asks people to choose repositories, instead of asking for all of them.
  - Everyone who signed in with GitHub before signs in once more. Their chats, keys and place on the list stay.
  - Keep GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET set for now: with them the board cancels the old, wide access of each person as they come back.
  - Your access key works as before, and you stay the owner.
To switch back, remove the three settings and restart or redeploy.`);
  server.close(); setTimeout(() => process.exit(0), 200).unref();
});

server.listen(0, '127.0.0.1', () => {
  const start = `http://127.0.0.1:${server.address().port}/`;
  console.log(`Setting up "choose single repositories" sign-in for the board at ${url}

What happens:
  1. A page opens in your browser. Press "Continue to GitHub".
  2. GitHub shows the new app "${name}"${org ? ` under ${org}` : ''} and what it asks for. Press "Create GitHub App".
     ${flag('only-me') ? 'Only your own account will be able to use it.' : 'Any GitHub account will be able to use it; who may sign in to your board is still your choice in Settings > Users.'}
  3. GitHub sends you back here, and the app's settings are saved in ${save === 'vercel' ? 'the linked Vercel project' : envFile}.

If the page does not open, open this address yourself:
  ${start}
Waiting (up to an hour; Ctrl+C stops it and changes nothing)...`);
  if (!flag('no-open')) {
    const [cmd, cmdArgs] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', start]] : process.platform === 'darwin' ? ['open', [start]] : ['xdg-open', [start]];
    try { spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* the address is printed above */ }
  }
});
setTimeout(() => stop('An hour passed, which is as long as GitHub waits. Nothing was changed. Run this again when you are ready.'), 3600_000).unref();
