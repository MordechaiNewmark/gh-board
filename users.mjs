// Multi-user: "Sign in with GitHub" for anyone, on a board that has one owner. Turned on by GITHUB_CLIENT_ID,
// GITHUB_CLIENT_SECRET and OWNER_GITHUB_LOGIN together. "Sign in with Google" (google.mjs) is a second way in to the same
// memberships and sessions; the two are never merged, whatever their email addresses say.
//
// The owner is the GitHub login named in OWNER_GITHUB_LOGIN, or the Google account id in OWNER_GOOGLE_SUB, and keeps the whole board. Everyone else is a member: their
// own GitHub token (a Google member adds one in the app), provider keys, Claude API key and chats, and nothing of the owner's. Members get no local checkout,
// no delivery loop, no remote access settings and none of the credentials in the environment. What a member may call is
// the allow-list below; a route added later is closed to them until it is listed.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createAccounts } from './accounts.mjs';
import { createClaudeAuth } from './claude-auth.mjs';
import { createLoopApi } from './loop/github.mjs';
import { parseConf, readiness, modulesOf, CONF_PATH } from './loop/conf.mjs';
import { apiReader } from './runner/workspace.mjs';
import { parseRepo } from './repo-cache.mjs';
import { createGoogle, isGoogleUser } from './google.mjs';
import { isPasswordUser } from './passwords.mjs';
import { DEFAULT_PRESET } from './loop/models.mjs';

export const MEMBER_ROUTES = new Set([
  'GET /', 'GET /api/download', 'POST /api/approve', 'POST /api/chat',
  'GET /api/session', 'POST /api/session/logout', 'POST /api/session/logout-all', 'POST /api/account/password',
  'GET /api/auth/status', 'GET /api/auth/accounts', 'POST /api/auth/token', 'POST /api/auth/logout', 'POST /api/auth/default', 'POST /api/auth/reconnect',
  'GET /api/repo/account', 'POST /api/repo/account',
  'GET /api/settings', 'GET /api/chat/tools', 'POST /api/settings/claude', 'POST /api/settings/claude/remove', 'POST /api/settings/claude/test',
  'GET /api/repos', 'GET /api/issues', 'GET /api/issue', 'GET /api/labels', 'GET /api/milestones', 'GET /api/assignees', 'GET /api/tree', 'GET /api/file',
  'POST /api/move', 'POST /api/issue/create', 'POST /api/issue/update', 'POST /api/issue/parent', 'POST /api/issue/comment', 'POST /api/label/create',
  'GET /api/providers', 'POST /api/providers/save', 'POST /api/providers/remove', 'POST /api/providers/test',
  'GET /api/loop', 'GET /api/loop/pr', 'POST /api/loop/pr/merge', 'POST /api/loop/pr/request-changes', 'POST /api/loop/pr/close', 'POST /api/loop/lint',
  'GET /api/readiness', 'GET /api/models/policy',
  'GET /api/conversations', 'GET /api/conversation', 'POST /api/conversation/rename', 'POST /api/conversation/delete',
  'GET /api/workspace', 'GET /api/computer', 'POST /api/computer/code', 'POST /api/computer/unpair', 'POST /api/computer/clone',
  'GET /api/tunnel', 'GET /api/login/claude', 'GET /api/runner', 'GET /api/runner/status', 'GET /api/runner/agents',
]);

/** Throws on a request body a member may not send. */
export function checkMemberBody(key, body = {}) {
  // A member's provider keys go to the providers' own addresses: a chosen address could reach the owner's network.
  if (key.startsWith('POST /api/providers/')) {
    if (!['openai', 'gemini'].includes(body.id)) throw new Error('You can add keys for OpenAI and Google Gemini.');
    if (String(body.baseUrl ?? '').trim() || body.keyEnv !== undefined) throw new Error('Only the owner of this board can change a provider address.');
  }
  // The other two methods use this computer's or the deployment's own Claude sign-in.
  if (key === 'POST /api/settings/claude' && body.method !== undefined && body.method !== 'apikey') throw new Error('Use your own Anthropic API key.');
}

/** Stand-in for the runner: reads a repo through the member's own GitHub token and runs nothing. */
function memberRunner(accounts) {
  const readerFor = async (repo) => ({ reader: apiReader((await accounts.forRepo(repo)).gh, parseRepo(repo).full), from: 'github' });
  const off = 'The delivery loop runs only for the owner of this board.';
  const status = (repo) => ({ repo, status: 'idle', mode: '', pausing: false, autonomy: 'supervised', parallel: 3, readOnly: true, tick: null, lastTick: null, lastError: '', nextAt: null, counters: { ticks: 0, prsOpened: 0, merged: 0, escalations: 0, costUsd: 0 }, today: { ticks: 0, costUsd: 0, cap: 0 }, limits: {} });
  return {
    readerFor,
    readiness: async (repo) => { const { reader, from } = await readerFor(repo); return { repo: parseRepo(repo).full, from, ...(await readiness(reader)) }; },
    modulesOf: async (repo) => modulesOf(parseConf(await (await readerFor(repo)).reader.read(CONF_PATH)).values),
    modelChoice: () => ({ preset: DEFAULT_PRESET, tiers: {}, sensitive: [] }),
    status,
    preflight: async (repo) => ({ ...status(repo), account: '', token: null, plugin: { ok: false, help: [] }, claude: { ok: false }, gate: null, initialized: false, workspace: false, blockers: [{ code: 'member', text: off }], permissions: { mode: '', prompts: '', command: '', allow: [], deny: [] } }),
    agents: () => [],
    limits: { maxRepos: 1 }, // only sizes the tool schema; the loop tools are not offered to members
  };
}

export function createUsers({ env = process.env, dataDir, apiBase, readOnly = false, fetchImpl = fetch, passwordKey = () => '' }) {
  const clientId = String(env.GITHUB_CLIENT_ID || '').trim();
  const secret = String(env.GITHUB_CLIENT_SECRET || '').trim();
  delete env.GITHUB_CLIENT_SECRET; // no child process gets it
  const owner = String(env.OWNER_GITHUB_LOGIN || '').trim().toLowerCase();
  const blocked = new Set(String(env.BLOCKED_GITHUB_LOGINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
  const site = String(env.GITHUB_OAUTH_URL || 'https://github.com').replace(/\/+$/, '');
  const enabled = !!(clientId && secret && owner);
  const google = createGoogle(env);
  const members = new Map(); // user id -> context

  const authorizeUrl = (state, redirect) => `${site}/login/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect, scope: 'repo read:org', state, allow_signup: 'true' })}`;

  /** The signed-in GitHub user and their token, for the code GitHub sent back. */
  async function exchange(code, redirect) {
    const r = await fetchImpl(`${site}/login/oauth/access_token`, { method: 'POST', headers: { Accept: 'application/json' }, body: new URLSearchParams({ client_id: clientId, client_secret: secret, code, redirect_uri: redirect }), signal: AbortSignal.timeout(15000) });
    const token = (await r.json().catch(() => ({}))).access_token;
    if (!token) throw new Error('GitHub did not accept that sign-in. Try again.');
    const who = await fetchImpl(`${apiBase}/user`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'gh-board' }, signal: AbortSignal.timeout(15000) });
    const u = who.ok ? await who.json() : null;
    if (!Number.isInteger(u?.id) || !/^[A-Za-z0-9-]{1,39}$/.test(u?.login || '')) throw new Error('GitHub did not say who signed in. Try again.');
    return { user: { id: u.id, login: u.login }, token };
  }

  // A GitHub id is a number, a Google one is `g-<digits>` and a password one is `p-<hex>`, so none can pass for another.
  // Nothing here makes a password user the owner, whatever their email says: the one owner record is told apart by its
  // stored entry, which the handler reads on every request (passwords.mjs).
  const isOwner = (user) => (isPasswordUser(user) ? false : isGoogleUser(user) ? google.isOwner(user) : !!owner && typeof user?.login === 'string' && user.login.toLowerCase() === owner);
  // A password user is shut out by turning them off in Settings, not by a list here.
  const isBlocked = (user) => (isPasswordUser(user) ? false : isGoogleUser(user) ? google.isBlocked(user) : !isOwner(user) && blocked.has(user.login.toLowerCase()));
  /** What a user's sessions depend on: '' (nobody's are valid) once their way of signing in is turned off. */
  const sessionSecret = (user) => (isPasswordUser(user) ? passwordKey() : isGoogleUser(user) ? google.sessionSecret : enabled ? `github-oauth:${secret}` : '');
  /** The name of a user's own folder: one of the three id shapes, none of which holds a dot, a slash or a capital. */
  const folder = (id) => {
    if (isGoogleUser({ id }) || isPasswordUser({ id })) return id;
    if (!Number.isSafeInteger(id) || id < 0) throw new Error('That is not a valid user id.');
    return String(id);
  };

  /** A member's own storage and clients. Nothing here reads the environment's credentials. */
  function member(user) {
    let m = members.get(user.id);
    if (m) return m;
    const dir = join(dataDir, '.users', folder(user.id));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const accounts = createAccounts({ dir, apiBase, readOnly, envToken: '', cliToken: () => '' });
    const runner = memberRunner(accounts);
    m = {
      id: user.id, login: user.login, dir, accounts, runner,
      claudeAuth: createClaudeAuth({ dir, envFile: join(dir, 'none.env'), env: env.ANTHROPIC_BASE_URL ? { ANTHROPIC_BASE_URL: env.ANTHROPIC_BASE_URL } : {} }),
      loopApi: createLoopApi({ forRepo: (repo) => accounts.forRepo(repo), getModules: (repo) => runner.modulesOf(repo) }),
      providersFile: join(dir, '.providers.json'),
      applied: '', // hosted: the stored entry this instance holds for them
    };
    members.set(user.id, m);
    if (members.size > 500) members.delete(members.keys().next().value);
    return m;
  }

  /** Drop a removed password user's folder (accounts, keys, chats) and what this process holds of them. Only theirs. */
  function remove(id) {
    if (!isPasswordUser({ id })) throw new Error('That is not a valid user id.');
    members.delete(id);
    rmSync(join(dataDir, '.users', folder(id)), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }

  const newState = () => randomBytes(24).toString('base64url');
  const sameState = (a, b) => !!a && !!b && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

  return { enabled, google, authorizeUrl, exchange, isOwner, isBlocked, member, remove, newState, sameState, sessionSecret };
}
