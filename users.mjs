// Multi-user: a board has one owner, and people the owner lets in. Which ways of signing in exist is set by
// LOGIN_METHODS (github, google, password; unset means github alone). A way that is not listed is off even when its
// credentials are set: no button, no routes, and the sessions made with it stop being valid. The access key always works.
//
// "Sign in with GitHub" needs GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and OWNER_GITHUB_LOGIN together. Beside the owner,
// only the people on the stored list come in (github-users.mjs): those the owner added in Settings > Users, and, while
// the owner has opened sign-up there (or with GITHUB_SIGNUP=open), anyone who joined by signing in. "Sign in with
// Google" (google.mjs) and email with a password (passwords.mjs) are other ways in to the same memberships and
// sessions; none is ever merged with another, whatever their email addresses say.
//
// The owner is the GitHub login named in OWNER_GITHUB_LOGIN, or the Google account id in OWNER_GOOGLE_SUB, and keeps the whole board. Everyone else is a member: their
// own GitHub token (a Google member adds one in the app), provider keys, Claude API key and chats, and nothing of the owner's. Members get no local checkout,
// no delivery loop, no remote access settings and none of the credentials in the environment. What a member may call is
// the allow-list below; a route added later is closed to them until it is listed.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createAccounts } from './accounts.mjs';
import { createClaudeAuth } from './claude-auth.mjs';
import { createLoopApi } from './loop/github.mjs';
import { parseConf, readiness, modulesOf, CONF_PATH } from './loop/conf.mjs';
import { apiReader } from './runner/workspace.mjs';
import { parseRepo } from './repo-cache.mjs';
import { createGoogle, isGoogleUser } from './google.mjs';
import { isPasswordUser } from './passwords.mjs';
import { isGithubId } from './github-users.mjs';
import { createGithubApp } from './github-app.mjs';
import { DEFAULT_PRESET } from './loop/models.mjs';
import { DAILY_MEMBER_ROUTES } from './daily.mjs';
import { BUILD_MEMBER_ROUTES } from './build.mjs';

export const MEMBER_ROUTES = new Set([
  'GET /', 'GET /api/download', 'POST /api/approve', 'POST /api/chat',
  'GET /api/session', 'POST /api/session/logout', 'POST /api/session/logout-all', 'POST /api/account/password', 'GET /api/account', 'POST /api/account/delete',
  'GET /api/auth/status', 'GET /api/auth/accounts', 'POST /api/auth/token', 'POST /api/auth/logout', 'POST /api/auth/default', 'POST /api/auth/reconnect',
  'GET /api/repo/account', 'POST /api/repo/account',
  'GET /api/settings', 'GET /api/chat/tools', 'POST /api/settings/claude', 'POST /api/settings/claude/remove', 'POST /api/settings/claude/test',
  'GET /api/repos', 'GET /api/github/access', 'GET /api/issues', 'GET /api/issue', 'GET /api/labels', 'GET /api/milestones', 'GET /api/assignees', 'GET /api/tree', 'GET /api/file',
  'POST /api/move', 'POST /api/issue/create', 'POST /api/issue/update', 'POST /api/issue/parent', 'POST /api/issue/comment', 'POST /api/label/create',
  'GET /api/providers', 'POST /api/providers/save', 'POST /api/providers/remove', 'POST /api/providers/test',
  'GET /api/loop', 'GET /api/loop/health', 'GET /api/loop/pr', 'POST /api/loop/pr/merge', 'POST /api/loop/pr/request-changes', 'POST /api/loop/pr/close', 'POST /api/loop/lint',
  'GET /api/readiness', 'GET /api/models/policy', 'GET /api/inbox', 'POST /api/inbox/pin', 'POST /api/inbox/dismiss', 'GET /api/tour', 'POST /api/tour',
  'POST /api/issues/similar', 'GET /api/notes', 'POST /api/notes',
  'GET /api/share', 'GET /api/share/page', 'POST /api/share/page/preview', 'POST /api/share/page/publish', 'POST /api/share/page/set', 'POST /api/share/page/replace', 'POST /api/share/page/refresh', 'POST /api/share/page/delete', 'POST /api/share/refresh-due',
  'POST /api/share/feedback/save', 'POST /api/share/feedback/replace', 'POST /api/share/feedback/delete', 'GET /api/share/inbox', 'POST /api/share/inbox/dismiss',
  'GET /api/conversations', 'GET /api/conversation', 'POST /api/conversation/rename', 'POST /api/conversation/delete',
  // Pictures a person sent in their own chats, and explanations they asked for: each reads and writes the caller's own store.
  'GET /api/chat/pictures', 'GET /api/chat/picture', 'POST /api/chat/picture/delete', 'GET /api/chat/sees', 'POST /api/chat/picture/attach', 'POST /api/explain',
  'GET /api/workspace', 'GET /api/computer', 'POST /api/computer/code', 'POST /api/computer/unpair', 'POST /api/computer/clone',
  'GET /api/tunnel', 'GET /api/login/claude', 'GET /api/runner', 'GET /api/runner/status', 'GET /api/runner/agents',
  ...DAILY_MEMBER_ROUTES, // the morning brief and "What's new": each person's own
  ...BUILD_MEMBER_ROUTES,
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

const METHODS = ['github', 'google', 'password'];
/** The ways of signing in that are switched on. Unset or blank: GitHub alone. A word that is none of them is ignored, with one warning. */
export function loginMethods(env = process.env, warn = console.warn) {
  const words = String(env.LOGIN_METHODS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!words.length) return new Set(['github']);
  const unknown = [...new Set(words.filter((w) => !METHODS.includes(w)))];
  if (unknown.length) warn(`LOGIN_METHODS: ignoring ${unknown.map((w) => `"${w.slice(0, 20)}"`).join(', ')}. It takes ${METHODS.join(', ')}.`);
  return new Set(words.filter((w) => METHODS.includes(w)));
}

/**
 * `hosted`: what people save lives in the database, and a member's folder is only this instance's working copy.
 * `busy(id)`: a reply is being written for them in that folder right now.
 */
export function createUsers({ env = process.env, dataDir, apiBase, readOnly = false, fetchImpl = fetch, passwordKey = () => '', warn = console.warn, hosted = false, busy = () => false }) {
  const methods = loginMethods(env, warn);
  const clientId = String(env.GITHUB_CLIENT_ID || '').trim();
  const secret = String(env.GITHUB_CLIENT_SECRET || '').trim();
  delete env.GITHUB_CLIENT_SECRET; // no child process gets it
  const owner = String(env.OWNER_GITHUB_LOGIN || '').trim().toLowerCase();
  const ownerId = String(env.OWNER_GITHUB_ID || '').trim(); // the owner's numeric id: a username can be given up and taken by someone else
  const blocked = new Set(String(env.BLOCKED_GITHUB_LOGINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
  const site = String(env.GITHUB_OAUTH_URL || 'https://github.com').replace(/\/+$/, '');
  /** The settings GitHub sign-in still lacks, by name. */
  // With the three GITHUB_APP_ settings, people sign in through a GitHub App and choose single repositories (github-app.mjs); the OAuth app is then not needed.
  const app = createGithubApp({ env, apiBase, site, fetchImpl, warn });
  const missing = app.enabled ? [!owner && 'OWNER_GITHUB_LOGIN'].filter(Boolean) : [!clientId && 'GITHUB_CLIENT_ID', !secret && 'GITHUB_CLIENT_SECRET', !owner && 'OWNER_GITHUB_LOGIN'].filter(Boolean);
  const enabled = methods.has('github') && !missing.length;
  const g = createGoogle(env); // made even when off: it takes the secret out of the environment
  const google = methods.has('google') ? g : { ...g, enabled: false, sessionSecret: '' };
  const members = new Map(); // user id -> context

  // PKCE (S256): the code GitHub sends back is worth nothing without the verifier, which only the browser that started holds.
  const newVerifier = () => randomBytes(48).toString('base64url');
  const authorizeUrl = (state, redirect, verifier) => app.enabled ? app.authorizeUrl(state, redirect, verifier) : `${site}/login/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect, scope: 'repo read:org', state, allow_signup: 'false', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })}`;

  /** The signed-in GitHub user and their token, for the code GitHub sent back. */
  async function exchange(code, redirect, verifier) {
    if (app.enabled) return app.exchange(code, redirect, verifier);
    const r = await fetchImpl(`${site}/login/oauth/access_token`, { method: 'POST', headers: { Accept: 'application/json' }, body: new URLSearchParams({ client_id: clientId, client_secret: secret, code, redirect_uri: redirect, code_verifier: verifier }), signal: AbortSignal.timeout(15000) });
    const token = (await r.json().catch(() => ({}))).access_token;
    if (!token) throw new Error('GitHub did not accept that sign-in. Try again.');
    const who = await fetchImpl(`${apiBase}/user`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'gh-board' }, signal: AbortSignal.timeout(15000) });
    const u = who.ok ? await who.json() : null;
    if (!isGithubId(u?.id) || !/^[A-Za-z0-9-]{1,39}$/.test(u?.login || '')) { await revoke(token); throw new Error('GitHub did not say who signed in. Try again.'); }
    return { user: { id: u.id, login: u.login }, token };
  }
  /** Take back a token that will not be kept (the person was refused). Best effort: unanswered, it stays unused and is held nowhere. */
  async function revoke(token) {
    if (app.owns(token)) return void (await app.revoke(token));
    if (!clientId || !secret) return; // a token from the OAuth app that is no longer set up here: only GitHub's own settings page can take it back
    try {
      await fetchImpl(`${apiBase}/applications/${encodeURIComponent(clientId)}/token`, {
        method: 'DELETE', signal: AbortSignal.timeout(8000), body: JSON.stringify({ access_token: token }),
        headers: { Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'gh-board' },
      });
    } catch { /* nothing to do about it */ }
  }
  /**
   * Take back everything GitHub gave this board for the person behind a token: the grant, and with it every token of
   * theirs for this app (the person deleted their account here, or was blocked). Best effort, like revoke.
   */
  async function revokeGrant(token) {
    if (app.owns(token)) return app.revokeGrant(token);
    if (!clientId || !secret) return;
    try {
      const r = await fetchImpl(`${apiBase}/applications/${encodeURIComponent(clientId)}/grant`, {
        method: 'DELETE', signal: AbortSignal.timeout(8000), body: JSON.stringify({ access_token: token }),
        headers: { Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'gh-board' },
      });
      if (!r.ok) await revoke(token); // at least this one token
    } catch { /* nothing to do about it */ }
  }

  // A GitHub id is a number, a Google one is `g-<digits>` and a password one is `p-<hex>`, so none can pass for another.
  // Nothing here makes a password user the owner, whatever their email says: the one owner record is told apart by its
  // stored entry, which the handler reads on every request (passwords.mjs).
  const isOwnerLogin = (login) => !!owner && typeof login === 'string' && login.toLowerCase() === owner;
  const isOwner = (user) => (isPasswordUser(user) ? false : isGoogleUser(user) ? google.isOwner(user) : isGithubId(user?.id) && !!owner && (ownerId ? String(user.id) === ownerId : isOwnerLogin(user.login)));
  // A password user is shut out by turning them off in Settings, not by a list here.
  const isBlocked = (user) => (isPasswordUser(user) ? false : isGoogleUser(user) ? google.isBlocked(user) : !isOwner(user) && blocked.has(String(user?.login).toLowerCase()));
  /** What a user's sessions depend on: '' (nobody's are valid) once their way of signing in is turned off. */
  const sessionSecret = (user) => (isPasswordUser(user) ? passwordKey() : isGoogleUser(user) ? google.sessionSecret : enabled ? app.sessionSecret || `github-oauth:${secret}` : '');
  /** The name of a user's own folder: one of the three id shapes, none of which holds a dot, a slash or a capital. */
  const folder = (id) => {
    if (isGoogleUser({ id }) || isPasswordUser({ id })) return id;
    if (!isGithubId(id)) throw new Error('That is not a valid user id.');
    return String(id);
  };

  /** A member's own storage and clients. Nothing here reads the environment's credentials. */
  function member(user) {
    let m = members.get(user.id);
    if (m) return m;
    const dir = join(dataDir, '.users', folder(user.id));
    // Hosted, the folder is temporary and may be left from another time, or put there by something else that ran on this
    // machine: it is not trusted. A new context starts from an empty one and is filled from the database (`applied` below).
    // Not while a reply of theirs is running in it.
    if (hosted && !busy(user.id)) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const accounts = createAccounts({ dir, apiBase, readOnly, envToken: '', cliToken: () => '', maxOverrides: 200, app: () => (app.enabled ? app.cells(dir) : null) });
    const runner = memberRunner(accounts);
    m = {
      id: user.id, login: user.login, dir, accounts, runner,
      claudeAuth: createClaudeAuth({ dir, envFile: join(dir, 'none.env'), env: env.ANTHROPIC_BASE_URL ? { ANTHROPIC_BASE_URL: env.ANTHROPIC_BASE_URL } : {} }),
      loopApi: createLoopApi({ forRepo: (repo) => accounts.forRepo(repo), getModules: (repo) => runner.modulesOf(repo) }),
      providersFile: join(dir, '.providers.json'),
      applied: null, // hosted: the stored entry this instance holds for them. null: none yet, so the first request restores from the database, entry or no entry
    };
    members.set(user.id, m);
    if (members.size > 500) members.delete(members.keys().next().value);
    return m;
  }

  /** Drop a removed person's folder (accounts, keys, chats) and what this process holds of them. Only theirs: the owner has no such folder. */
  function remove(id) {
    if (!isPasswordUser({ id }) && !isGoogleUser({ id }) && !isGithubId(id)) throw new Error('That is not a valid user id.');
    members.delete(id);
    rmSync(join(dataDir, '.users', folder(id)), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }

  /** Let go of what this process holds of one person, and nothing on disk: their folder is read again when they next come. */
  const drop = (id) => { members.delete(id); };

  const newState = () => randomBytes(24).toString('base64url');
  const sameState = (a, b) => !!a && !!b && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

  /** The ids of the people this process holds something of in memory or in its own folder. */
  const held = () => { const ids = new Set(members.keys()); try { for (const n of readdirSync(join(dataDir, '.users'))) ids.add(/^[1-9]\d{0,15}$/.test(n) ? Number(n) : n); } catch { /* no folder yet */ } return [...ids]; };

  return { app, oauth: !!(clientId && secret), methods, enabled, missing, owner, ownerPinned: /^[1-9]\d{0,15}$/.test(ownerId), google, authorizeUrl, exchange, revoke, revokeGrant, held, isOwner, isOwnerLogin, isBlocked, member, remove, drop, newState, newVerifier, sameState, sessionSecret };
}
