// The hosted board as the tests of open sign-up use it: the real handler in this process, a mock Redis, a stand-in for
// github.com and api.github.com, and a scripted model in place of every provider. Fakes only; nothing leaves this machine.
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock, TOK, GOOD_KEY, IDS } from './mock.mjs';
import { startRedis } from './mock-redis.mjs';
import { startMock as startLlm, SCRIPTS } from './mock-llm.mjs';
import { createVault } from '../vault.mjs';

export { TOK, GOOD_KEY, IDS, SCRIPTS };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const HOST = 'gh-board.example.vercel.app';
export const KEY = 'hosted-test-access-key-0123456789';
export const OWNER_ENV_KEY = 'sk-OWNER-ENV-OPENAI-KEY-0001';
export const GATEWAY = 'vck_OWNER_GATEWAY_KEY_000000000001';

SCRIPTS.gen = (step) => [{ calls: [{ name: 'generate_file', args: { filename: 'report.md', content: 'PRIVATE-REPORT of whoever asked' } }] }, { text: 'made.' }][step];
SCRIPTS.mk = (step) => [{ calls: [{ name: 'create_issue', args: { repo: 'shared/lib', title: 'made-by-script' } }] }, { text: 'after write.' }][step];
SCRIPTS.del = (step) => [{ calls: [{ name: 'delete_label', args: { repo: 'shared/lib', name: 'bug' } }] }, { text: 'after delete.' }][step];
SCRIPTS.close = (step) => [{ calls: [{ name: 'update_issue', args: { repo: 'shared/lib', number: 1, state: 'closed' } }] }, { text: 'after close.' }][step];

export async function boot(env = {}) {
  const [mock, db, llm] = [await startMock(), await startRedis(), await startLlm({ key: 'mock-llm-key' })];
  const github = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    if (req.url === '/login/oauth/access_token') {
      const token = TOK[new URLSearchParams(body).get('code')];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(token ? { access_token: token } : { error: 'bad_verification_code' }));
    }
    const r = await real(mock.base + req.url, { method: req.method, headers: { authorization: req.headers.authorization || '', 'content-type': 'application/json' }, ...(body && { body }) });
    const text = await r.text();
    res.writeHead(r.status, { 'Content-Type': 'application/json' }); res.end(r.status === 204 ? undefined : text);
  });
  await new Promise((r) => github.listen(0, '127.0.0.1', r));
  const gh = `http://127.0.0.1:${github.address().port}`;
  const data = mkdtempSync(join(tmpdir(), 'ghb-open-'));
  for (const k of Object.keys(process.env)) if (/_API_KEY$/.test(k) || /^(MEMBER_|MAX_MEMBERS|GITHUB_SIGNUP|PRIVACY_CONTACT)/.test(k)) delete process.env[k];
  Object.assign(process.env, { HOSTED: '1', ACCESS_KEY: KEY, GH_BOARD_DATA_DIR: data, GITHUB_TOKEN: TOK.alice, GH_TOKEN: '', GITHUB_API_URL: gh, GITHUB_OAUTH_URL: gh, ANTHROPIC_BASE_URL: mock.base,
    CLAUDE_CODE_OAUTH_TOKEN: '', READ_ONLY: '', CHAT_MODE: '', CLAUDE_MODEL: '', TOP_MODEL: 'owner-top-model-MARKER', LOGIN_METHODS: '', GITHUB_CLIENT_ID: 'client-id', GITHUB_CLIENT_SECRET: 'oauth-secret',
    OWNER_GITHUB_LOGIN: 'alice', OWNER_GITHUB_ID: '1', BLOCKED_GITHUB_LOGINS: '', OPENAI_API_KEY: OWNER_ENV_KEY, AI_GATEWAY_API_KEY: GATEWAY, KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token, ...env });
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  const vault = createVault(KEY, { KV_REST_API_URL: db.url, KV_REST_API_TOKEN: db.token });
  // Calls to a provider go to the scripted model; the address and the key each went out with are kept.
  const real = globalThis.fetch; const llmLog = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (!/^https:\/\/(api\.openai\.com|ai-gateway\.vercel\.sh|generativelanguage\.googleapis\.com)\//.test(u)) return real(url, init);
    const h = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    llmLog.push({ url: u, auth: h.authorization || h['x-goog-api-key'] || '', body: init.body ? JSON.parse(init.body) : null });
    return real(llm.origin + new URL(u).pathname, { ...init, headers: { ...init.headers, Authorization: 'Bearer mock-llm-key' } });
  };
  const { handler } = await import('../server.mjs');
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let from = 0;
  /** `headers` win; a POST says it comes from the board's own page, as a browser does, unless `origin` is false. */
  const send = (path, { cookie = '', body, form, raw, headers = {}, origin = `https://${HOST}`, ip } = {}) => new Promise((resolve, reject) => {
    const text = raw ?? (form ? new URLSearchParams(form).toString() : body !== undefined ? JSON.stringify(body) : undefined);
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method: text !== undefined ? 'POST' : 'GET',
      headers: { host: HOST, 'x-forwarded-proto': 'https', 'x-real-ip': ip || `10.9.${Math.floor(++from / 250)}.${from % 250 + 1}`, cookie, ...(text !== undefined && { ...(origin && { origin }), 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' }), ...headers } }, (res) => {
      const parts = []; res.on('data', (c) => parts.push(c));
      res.on('end', () => { const out = Buffer.concat(parts).toString(); let json = null; try { json = JSON.parse(out); } catch {} resolve({ status: res.statusCode, headers: res.headers, json, text: out }); });
    });
    req.on('error', reject); req.end(text);
  });
  /** A chat whose events can be read while it runs. */
  const chat = (cookie, body) => {
    const events = []; const waiters = []; let req; let status = 0;
    const done = new Promise((resolve) => {
      req = http.request({ host: '127.0.0.1', port: server.address().port, path: '/api/chat', method: 'POST', headers: { host: HOST, 'x-forwarded-proto': 'https', cookie, origin: `https://${HOST}`, 'content-type': 'application/json' } }, (res) => {
        let buf = ''; status = res.statusCode;
        res.on('data', (c) => {
          buf += c; let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 2);
            if (!line.startsWith('data: ')) continue;
            try { const ev = JSON.parse(line.slice(6)); events.push(ev); for (const w of [...waiters]) if (w.test(ev)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(ev); } } catch { /* not an event */ }
          }
        });
        res.on('end', () => { let json = null; try { json = JSON.parse(buf); } catch {} resolve({ status, events, json, text: buf, headers: res.headers }); });
        res.on('error', () => resolve({ status, events }));
      });
      req.on('error', () => resolve({ status, events })); req.end(JSON.stringify(body));
    });
    const until = (test, ms = 15000) => events.find(test) ? Promise.resolve(events.find(test)) : new Promise((resolve, reject) => { waiters.push({ test, resolve }); setTimeout(() => reject(new Error(`no such chat event; got ${JSON.stringify(events).slice(0, 400)}`)), ms).unref(); });
    return { events, done, until, abort: () => req.destroy() };
  };
  const cookieOf = (res, name) => res.headers['set-cookie']?.find((c) => c.startsWith(`${name}=`))?.split(';')[0] || '';
  /** The whole GitHub sign-in for the mock account named `code`. `session` is '' when nobody was signed in. */
  async function signIn(code, opts = {}) {
    const start = await send('/auth/github', opts);
    const to = new URL(start.headers.location);
    const back = await send(`/auth/github/callback?code=${code}&state=${to.searchParams.get('state')}`, { ...opts, cookie: cookieOf(start, 'ghbo') });
    return { ...back, session: cookieOf(back, 'ghbs') };
  }
  const owner = cookieOf(await send('/signin', { form: { key: KEY } }), 'ghbs');
  const hash = (name) => db.raw().get(`gh-board:${name}:users`)?.v || new Map();
  const stored = (user) => { const row = db.raw().get(user ? `gh-board:state:u:${user}` : 'gh-board:state'); return row ? vault.openState(row.v, user) : null; };
  const keys = (text) => [...db.raw().keys()].filter((k) => k.includes(text)).sort();
  /** Everything the database holds that is not about `id`, sessions and counters aside: to see that it did not change. */
  const others = (id) => JSON.stringify([...db.raw()].filter(([k]) => !k.includes(`:${id}`) && !/^gh-board:(session|rl|tries):/.test(k)).map(([k, r]) => [k, r.v instanceof Map ? [...r.v].filter(([f]) => f !== String(id)) : r.v]).sort());
  const close = async () => { globalThis.fetch = real; server.closeAllConnections(); server.close(); github.closeAllConnections(); github.close(); await db.close(); await mock.close(); await llm.close(); rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); };
  return { mock, db, llm, llmLog, vault, send, chat, signIn, cookieOf, owner, hash, stored, keys, others, close, data, server, gh };
}
