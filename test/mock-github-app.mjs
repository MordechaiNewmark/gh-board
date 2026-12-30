// A local stand-in for github.com and api.github.com as a GitHub App sees them: sign-in that hands out a user access
// token (ghu_) with a refresh token (ghr_) that is spent on use, installations with chosen repositories, and the
// answers GitHub gives outside them. Also the classic tokens of test/mock.mjs, as an older OAuth sign-in left them.
// Every token here is fake; nothing leaves this machine.
import http from 'node:http';
import { TOK, IDS } from './mock.mjs';

export const APP = { clientId: 'Iv23liFAKEAPPCLIENT', secret: 'app-secret-FAKE-0123456789', slug: 'gh-board-test' };
export const OAUTH = { clientId: 'client-id', secret: 'oauth-secret' };

export async function startGithubApp({ expiresIn = 28800, refreshExpiresIn = 15897600 } = {}) {
  let n = 0;
  const access = new Map(); // ghu_ token -> { login, dead }
  const refreshes = new Map(); // ghr_ token -> { login, spent, access }
  const classic = new Map(Object.entries(TOK).map(([name, t]) => [t, name === 'alice2' ? 'alice' : name === 'carol' ? 'carol-work' : name]));
  const installs = []; // { id, account, type, selection, repos: Map(name -> { private, role }), suspended, people: Set(login) }
  const log = []; // { method, path, login, token }
  const calls = { exchange: 0, refresh: 0, spent: 0 };
  const revocations = [], grants = [];
  let holdRefresh = 0, issues = true, authorized = new Set(Object.keys(IDS));
  const browser = { as: 'bob', board: '', choose: null };
  const publicRepos = new Set(['open/thing']);
  const mint = (login) => {
    const a = `ghu_FAKE${login}${String(++n).padStart(4, '0')}${'x'.repeat(20)}`;
    const r = `ghr_FAKE${login}${String(n).padStart(4, '0')}${'y'.repeat(40)}`;
    access.set(a, { login, dead: false }); refreshes.set(r, { login, spent: false, access: a });
    return { access_token: a, expires_in: expiresIn, refresh_token: r, refresh_token_expires_in: refreshExpiresIn, scope: '', token_type: 'bearer' };
  };
  const reach = (login) => installs.filter((i) => !i.suspended && i.people.has(login));
  const roleIn = (login, repo) => { for (const i of reach(login)) if (i.repos.has(repo)) return i.repos.get(repo).role; return null; };

  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const url = new URL(req.url, 'http://x');
    const send = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(code === 204 ? undefined : JSON.stringify(j)); };
    let json = {}; try { json = body ? JSON.parse(body) : {}; } catch { /* a form */ }

    if (url.pathname === '/login/oauth/access_token') {
      const f = new URLSearchParams(body);
      if (f.get('client_id') !== APP.clientId || f.get('client_secret') !== APP.secret) return send(200, { error: 'incorrect_client_credentials' });
      if (f.get('grant_type') === 'refresh_token') {
        calls.refresh += 1;
        if (holdRefresh) await new Promise((r) => setTimeout(r, holdRefresh));
        const r = refreshes.get(f.get('refresh_token'));
        if (!r || r.spent || !authorized.has(r.login)) { calls.spent += 1; return send(200, { error: 'bad_refresh_token', error_description: 'The refresh token passed is incorrect or expired.' }); }
        r.spent = true; access.get(r.access).dead = true; // GitHub: once used, that refresh token and the old access token no longer work
        return send(200, mint(r.login));
      }
      calls.exchange += 1;
      const login = f.get('code');
      if (!(login in IDS) || !f.get('code_verifier')) return send(200, { error: 'bad_verification_code' });
      authorized.add(login);
      return send(200, mint(login));
    }
    // For looking at the board in a browser: GitHub's two pages, answered at once. `browser.as` signs in; `browser.choose` is what gets installed.
    if (url.pathname === '/login/oauth/authorize') {
      const back = new URL(String(url.searchParams.get('redirect_uri')).replace(/^https:\/\/127\.0\.0\.1/, 'http://127.0.0.1'));
      back.searchParams.set('code', browser.as); back.searchParams.set('state', url.searchParams.get('state') || '');
      res.writeHead(302, { Location: String(back) }); return res.end();
    }
    if (url.pathname === `/apps/${APP.slug}/installations/new`) {
      const { account = browser.as, repos = {}, action = 'install', ...rest } = browser.choose || {};
      const id = action === 'request' ? 0 : api.install(account, repos, { people: [browser.as], ...rest }).id;
      res.writeHead(302, { Location: `${browser.board}/auth/github/setup?installation_id=${id}&setup_action=${action}` }); return res.end();
    }
    const m0 = /^\/applications\/([^/]+)\/(token|grant)$/.exec(url.pathname);
    if (m0 && req.method === 'DELETE') {
      const basic = Buffer.from(String(req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
      const t = json.access_token;
      const forApp = basic === `${APP.clientId}:${APP.secret}` && m0[1] === APP.clientId && access.has(t);
      const forOauth = basic === `${OAUTH.clientId}:${OAUTH.secret}` && m0[1] === OAUTH.clientId && classic.has(t);
      if (!forApp && !forOauth) return send(404, { message: 'Not Found' });
      if (forApp && access.get(t).dead) return send(404, { message: 'Not Found' });
      if (m0[2] === 'token') { revocations.push(t); if (forApp) access.get(t).dead = true; else classic.delete(t); }
      else {
        grants.push(t);
        if (forApp) { const who = access.get(t).login; for (const a of access.values()) if (a.login === who) a.dead = true; for (const r of refreshes.values()) if (r.login === who) r.spent = true; } else classic.delete(t);
      }
      return send(204);
    }
    const conv = /^\/app-manifests\/([^/]+)\/conversions$/.exec(url.pathname);
    if (conv && req.method === 'POST') return conv[1] === 'good-code' ? send(201, { id: 4242, slug: APP.slug, name: 'gh-board test', client_id: APP.clientId, client_secret: APP.secret, webhook_secret: 'whsec-FAKE-NEVER-KEPT', pem: '-----BEGIN RSA PRIVATE KEY-----\nFAKE-NEVER-KEPT\n-----END RSA PRIVATE KEY-----\n', html_url: `https://github.com/apps/${APP.slug}` }) : send(404, { message: 'Not Found' });
    const named = /^\/users\/([^/]+)$/.exec(url.pathname);
    if (named) { const name = decodeURIComponent(named[1]).toLowerCase(); return IDS[name] ? send(200, { login: name, id: IDS[name], type: 'User', avatar_url: `https://avatars.githubusercontent.com/u/${IDS[name]}?v=4` }) : send(404, { message: 'Not Found' }); }

    const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
    const app = access.get(token);
    const login = app && !app.dead ? app.login : classic.get(token);
    log.push({ method: req.method, path: url.pathname, login, token, app: !!app });
    if (!login) return send(401, { message: 'Bad credentials' });
    if (url.pathname === '/user') return send(200, { login, id: IDS[login], avatar_url: `https://avatars.githubusercontent.com/u/${IDS[login]}?v=4` });
    if (!app) { // a classic token: everything its account can open
      if (url.pathname === '/user/repos') return send(200, [{ full_name: `${login}/everything`, private: true, has_issues: true, permissions: { admin: true, push: true, pull: true }, pushed_at: '2026-01-01T00:00:00Z' }]);
      if (/^\/repos\//.test(url.pathname)) return send(200, req.method === 'GET' ? [] : { number: 1 });
      return send(404, { message: 'Not Found' });
    }
    if (url.pathname === '/user/repos') return send(403, { message: 'Resource not accessible by integration' }); // the board must not ask this
    if (url.pathname === '/user/installations') {
      const mine = installs.filter((i) => i.people.has(login));
      return send(200, { total_count: mine.length, installations: mine.map((i) => ({ id: i.id, account: { login: i.account, type: i.type }, repository_selection: i.selection, html_url: `https://github.com/settings/installations/${i.id}`, suspended_at: i.suspended ? '2026-01-01T00:00:00Z' : null, permissions: { issues: 'write' } })) });
    }
    const inst = /^\/user\/installations\/(\d+)\/repositories$/.exec(url.pathname);
    if (inst) {
      const i = installs.find((x) => x.id === Number(inst[1]) && x.people.has(login));
      if (!i) return send(404, { message: 'Not Found' });
      const all = [...i.repos].map(([full_name, r], k) => ({ full_name, private: r.private, has_issues: issues, permissions: { admin: r.role === 'admin', push: r.role !== 'read', pull: true }, pushed_at: `2026-03-${String(10 + k).padStart(2, '0')}T00:00:00Z` }));
      const page = Number(url.searchParams.get('page') || 1), per = Number(url.searchParams.get('per_page') || 30);
      return send(200, { total_count: all.length, repository_selection: i.selection, repositories: all.slice((page - 1) * per, page * per) });
    }
    if (url.pathname === '/search/issues' || url.pathname === '/search/code') {
      const q = url.searchParams.get('q') || '';
      // GitHub: with a GitHub App's user access token a query needs is:issue or is:pull-request, and a repo: it cannot open is a validation error.
      if (url.pathname === '/search/issues' && !/\bis:(issue|pull-request)\b/.test(q)) return send(422, { message: 'Validation Failed', errors: [{ message: 'Query must include is:issue or is:pull-request' }] });
      const repos = [...q.matchAll(/repo:(\S+)/g)].map((x) => x[1]);
      if (repos.some((r) => !roleIn(login, r) && !publicRepos.has(r))) return send(422, { message: 'Validation Failed', errors: [{ message: 'The listed users and repositories cannot be searched either because the resources do not exist or you do not have permission to view them.' }] });
      return send(200, { total_count: repos.length, items: repos.map((r, k) => (url.pathname === '/search/code' ? { path: 'app.js', html_url: `https://example/${r}/app.js` } : { number: 40 + k, title: `hit in ${r}`, state: 'open', labels: [], repository_url: `https://api.github.com/repos/${r}`, html_url: `https://example/${r}/issues/${40 + k}`, body: '', updated_at: '2026-02-01T00:00:00Z' })) });
    }
    if (url.pathname === '/graphql') {
      const id = /issueId:"I_([^"]+)"/.exec(json.query || '')?.[1] || '';
      const repo = Buffer.from(id, 'base64url').toString();
      return send(200, roleIn(login, repo) === 'admin' ? { data: { deleteIssue: { clientMutationId: null } } } : { errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] });
    }
    const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(url.pathname);
    if (m) {
      const [, repo, rest = ''] = m;
      const role = roleIn(login, repo);
      if (!role && !publicRepos.has(repo)) return send(404, { message: 'Not Found' });
      if (req.method !== 'GET' && (!role || role === 'read')) return send(403, { message: 'Resource not accessible by integration' });
      if (req.method !== 'GET') return send(201, { number: 1, html_url: 'https://example/1', labels: [], state: 'open' });
      if (!rest) return send(200, { full_name: repo, permissions: { admin: role === 'admin', push: !!role && role !== 'read', pull: true }, size: 1, default_branch: 'main' });
      if (/^\/issues\/\d+$/.test(rest)) return send(200, { number: Number(rest.split('/').pop()), id: 7, node_id: `I_${Buffer.from(repo).toString('base64url')}`, title: 't', state: 'open', labels: [], assignees: [], html_url: 'https://example/1', comments: 0, body: '' });
      if (rest === '/issues') return send(200, [{ number: 1, id: 1, title: `first in ${repo}`, state: 'open', labels: [], assignees: [], html_url: 'https://example/1', comments: 0, body: '' }]);
      return send(200, []);
    }
    send(404, { message: 'Not Found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = {
    base, log, calls, revocations, grants, browser,
    /** Install the App for an account: `repos` is { 'owner/name': role }, `people` who can reach the installation (default: the account itself). */
    install(account, repos, { type = 'User', selection = 'selected', people = [account] } = {}) {
      const i = { id: 9000 + installs.length + 1, account, type, selection, suspended: false, people: new Set(people), repos: new Map(Object.entries(repos).map(([k, role]) => [k, { private: true, role }])) };
      installs.push(i); return i;
    },
    uninstall: (id) => { const k = installs.findIndex((i) => i.id === id); if (k >= 0) installs.splice(k, 1); },
    /** The person cancels the board's authorization on GitHub: every token of theirs stops working. */
    cancel: (login) => { authorized.delete(login); for (const a of access.values()) if (a.login === login) a.dead = true; for (const r of refreshes.values()) if (r.login === login) r.spent = true; },
    hold: (ms) => { holdRefresh = ms; },
    alive: (token) => !!access.get(token) && !access.get(token).dead,
    tokensOf: (login) => [...access].filter(([, a]) => a.login === login && !a.dead).map(([t]) => t),
    asked: (path) => log.filter((e) => e.path === path),
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
  return api;
}
