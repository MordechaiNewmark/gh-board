// Sign-ins started from the board (/login in the chat).
//   Claude: runs `claude auth login` on this computer. The CLI does the OAuth and stores the result itself; this
//   module only relays the sign-in address and, when the page shows one, the one-time code typed by the user.
//   OpenRouter: the second half of its PKCE flow. The browser keeps the verifier; the key it buys stays server-side.
import { spawn, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { resolveClaude } from './runner/command.mjs';

const SIGN_IN_URL = /https:\/\/(?:[a-z0-9-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)\/[^\s"'<>\u0000-\u001f\u007f]*/i;
const ANSI = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-9;?]*[A-Za-z]/g;
const CODE_RE = /^[A-Za-z0-9_#.~-]{4,600}$/;

/** The installed Claude Code (CLAUDE_BIN or PATH), else the copy that ships with the Agent SDK the chat runs on. */
export function findClaude(env = process.env) {
  try { return resolveClaude({ env }); } catch (e) {
    if (env.CLAUDE_BIN) throw e;
    try {
      const pkg = createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`);
      return { command: join(dirname(pkg), process.platform === 'win32' ? 'claude.exe' : 'claude'), prefix: [] };
    } catch { throw e; }
  }
}

/**
 * @param {object} o
 * @param {() => object} o.env  environment for the CLI; Claude credentials are removed here so it sees the login session
 */
export function createLogin({ env = () => process.env, find = findClaude, fetchImpl = fetch, openrouterApi = 'https://openrouter.ai/api/v1', timeoutMs = 10 * 60e3 } = {}) {
  let flow = null; // { status: 'pending' | 'done' | 'error', url, error, child }

  const cliEnv = () => {
    const out = { ...env() };
    for (const k of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'ACCESS_KEY']) delete out[k];
    return out;
  };
  const view = () => (flow ? { status: flow.status, url: flow.url || null, error: flow.error || null } : { status: 'idle', url: null, error: null });

  /** The `claude login` session on this computer, as the CLI reports it. */
  function session() {
    const bin = find(env());
    return new Promise((resolve) => {
      execFile(bin.command, [...bin.prefix, 'auth', 'status'], { env: cliEnv(), timeout: 20000, windowsHide: true }, (e, stdout) => {
        // The CLI exits 1 when signed out and still prints the JSON.
        try {
          const j = JSON.parse(stdout);
          resolve({ loggedIn: j.loggedIn === true, method: String(j.authMethod || ''), email: String(j.email || ''), plan: String(j.subscriptionType || '') });
        } catch { resolve({ loggedIn: false, error: 'Could not read the sign-in status from the Claude command line tool.' }); }
      });
    });
  }

  function cancel() {
    const old = flow;
    flow = null;
    old?.child?.kill();
    return view();
  }

  /** Start a sign-in. Resolves once the CLI has printed its address (or ended), so the page can show it at once. */
  function start({ console: useConsole = false, waitMs = 8000 } = {}) {
    cancel();
    const bin = find(env());
    const child = spawn(bin.command, [...bin.prefix, 'auth', 'login', useConsole ? '--console' : '--claudeai'], { env: cliEnv(), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const mine = (flow = { status: 'pending', url: '', error: '', child });
    let text = '';
    return new Promise((resolve) => {
      const ready = () => resolve(view());
      const wait = setTimeout(ready, waitMs);
      const expire = setTimeout(() => { if (mine.status === 'pending') { mine.status = 'error'; mine.error = 'The sign-in timed out. Start it again.'; child.kill(); } }, timeoutMs);
      expire.unref();
      const end = (status, error = '') => {
        clearTimeout(wait); clearTimeout(expire);
        if (mine.status === 'pending') { mine.status = status; mine.error = error; mine.url = ''; }
        ready();
      };
      const read = (d) => {
        text = (text + String(d).replace(ANSI, ' ')).slice(-4000);
        // Only a complete line counts: a chunk can end in the middle of the address.
        const found = !mine.url && text.slice(0, text.lastIndexOf('\n') + 1).match(SIGN_IN_URL);
        if (found) { mine.url = found[0]; clearTimeout(wait); ready(); }
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.stdin.on('error', () => {});
      child.on('error', (e) => end('error', `Could not start the Claude command line tool (${e.code || 'error'}).`));
      child.on('close', (code) => end(code === 0 ? 'done' : 'error', code === 0 ? '' : 'The sign-in did not finish. Start it again.'));
    });
  }

  /** Hand the one-time code from the sign-in page to the waiting CLI. */
  function code(value) {
    const s = String(value || '').trim();
    if (!CODE_RE.test(s)) throw new Error('That does not look like the code from the sign-in page.');
    if (flow?.status !== 'pending') throw new Error('No sign-in is waiting for a code. Start it again.');
    flow.child.stdin.write(`${s}\n`);
    return view();
  }

  /** Trade an OpenRouter authorization code for an API key. */
  async function openrouterKey({ code: authCode, verifier } = {}) {
    if (!/^[A-Za-z0-9._~-]{1,600}$/.test(String(authCode || '')) || !/^[A-Za-z0-9._~-]{43,128}$/.test(String(verifier || ''))) throw new Error('That OpenRouter sign-in is incomplete. Start it again.');
    const res = await fetchImpl(`${openrouterApi.replace(/\/+$/, '')}/auth/keys`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ code: authCode, code_verifier: verifier, code_challenge_method: 'S256' }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || typeof j.key !== 'string' || !j.key) throw new Error(res.status === 403 ? 'OpenRouter refused the sign-in code (it may have expired). Start it again.' : `OpenRouter did not return a key (${res.status}).`);
    return j.key;
  }

  return { session, start, code, cancel, state: view, openrouterKey };
}

/** Where OpenRouter sends the browser back. Reached from another site, so the session cookie is not sent here: the page
 *  moves on to the board itself, a same-site step that carries it. */
export function openrouterLanding(url, res) {
  const clean = (k) => { const v = url.searchParams.get(k) || ''; return /^[A-Za-z0-9._~-]{1,600}$/.test(v) ? v : ''; };
  const code = clean('code'), state = clean('state');
  const to = code && state ? `/?openrouter_code=${code}&amp;openrouter_state=${state}` : '/';
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${to}"><title>gh-board</title></head><body><p><a href="${to}">Continue to gh-board</a></p></body></html>`);
}
