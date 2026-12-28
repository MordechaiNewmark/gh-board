// This computer's end of the connector: it calls the hosted board it was paired with (relay.mjs), asks for work and
// answers. Nothing connects in. What it will do is the fixed list in `actions`, given by server.mjs; anything else is
// refused here, whatever the hosted board sends.
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { MAX_RESULT, signedText } from './relay.mjs';

const RETRY_MAX_S = 300;

/** The hosted board's address. Plain http is refused except to this computer (tests). */
export function boardOrigin(input) {
  let u;
  try { u = new URL(/^[a-z]+:\/\//i.test(String(input).trim()) ? String(input).trim() : `https://${String(input).trim()}`); } catch { throw new Error('That is not a web address.'); }
  const local = ['127.0.0.1', 'localhost'].includes(u.hostname);
  if (u.username || u.password || (u.protocol !== 'https:' && !(u.protocol === 'http:' && local))) throw new Error('Use the https:// address of your hosted board.');
  return u.origin;
}

/**
 * @param o.actions  { name: (args) => data } everything the hosted board may ask for
 * @param o.info     () => { folder, repos } shown on the hosted board
 */
export function createConnector({ dir, actions, info, fetchImpl = fetch, log = () => {} }) {
  const FILE = join(dir, '.connector.json');
  let state = null;
  try { const j = JSON.parse(readFileSync(FILE, 'utf8')); if (j?.origin && j.computer && j.privateKey) state = j; } catch { /* not paired */ }
  let timer = null; let last = 0; let error = ''; let okAt = 0; let fails = 0; let sentInfo = ''; let offset = 0; let run = 0;
  const save = (s) => { state = s; if (!s) return rmSync(FILE, { force: true }); writeFileSync(`${FILE}.tmp`, JSON.stringify(s, null, 2), { mode: 0o600 }); renameSync(`${FILE}.tmp`, FILE); };
  const about = () => ({ name: hostname(), ...info() });

  async function post(origin, path, body, headers = {}) {
    const r = await fetchImpl(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    const date = Date.parse(r.headers.get('date') || '');
    const j = await r.json().catch(() => ({}));
    if (r.ok) return j;
    // A computer whose clock is off by more than a minute follows the server's.
    if (r.status === 401 && Number.isFinite(date) && Math.abs(date - (Date.now() + offset)) > 5000) offset = date - Date.now();
    throw Object.assign(new Error(j.error || `The hosted board answered ${r.status}.`), { status: r.status });
  }
  function signed(s, path, value) {
    const body = JSON.stringify(value);
    const ts = String((last = Math.max(last + 1, Date.now() + offset)));
    const text = signedText({ host: new URL(s.origin).host, computer: s.computer, path, ts, body });
    const signature = sign(null, Buffer.from(text), createPrivateKey({ key: Buffer.from(s.privateKey, 'base64url'), format: 'der', type: 'pkcs8' })).toString('base64url');
    return post(s.origin, path, body, { 'x-ghb-computer': s.computer, 'x-ghb-time': ts, 'x-ghb-signature': signature });
  }

  async function work(s, job) {
    let out;
    try {
      if (!Object.hasOwn(actions, job.action)) throw new Error('This computer does not do that.');
      const args = job.args && typeof job.args === 'object' && !Array.isArray(job.args) ? job.args : {};
      out = { id: job.id, ok: true, data: (await actions[job.action](args)) ?? null };
      if (Buffer.byteLength(JSON.stringify(out)) > MAX_RESULT) throw new Error('The answer is too large. Ask for less.');
    } catch (e) { out = { id: job.id, ok: false, error: String(e.message || e).slice(0, 500) }; }
    await signed(s, '/api/relay/result', out).catch((e) => log(`connector: ${e.message}`));
  }

  async function tick(mine) {
    if (!state || mine !== run) return;
    const s = state; let next = 20;
    try {
      const now = JSON.stringify(about());
      const r = await signed(s, '/api/relay/poll', now === sentInfo ? {} : { info: JSON.parse(now) });
      if (mine !== run) return;
      sentInfo = now; okAt = Date.now(); error = ''; fails = 0;
      next = Math.min(60, Math.max(1, Number(r.every) || 20));
      for (const job of Array.isArray(r.jobs) ? r.jobs.slice(0, 4) : []) void work(s, job);
    } catch (e) {
      if (mine !== run) return;
      if (e.status === 410) { save(null); error = 'The hosted board removed this computer. Pair it again to reconnect.'; return; }
      fails += 1; error = e.status ? e.message : 'The hosted board cannot be reached. Trying again.';
      next = Math.min(RETRY_MAX_S, 5 * 2 ** Math.min(fails, 6));
    }
    timer = setTimeout(() => void tick(mine), next * 1000);
    timer.unref?.();
  }
  const start = () => { stop(); if (state) void tick(run); };
  const stop = () => { run += 1; clearTimeout(timer); };

  async function pair({ address, code }) {
    const origin = boardOrigin(address);
    if (String(code ?? '').replace(/[^A-Za-z0-9]/g, '').length !== 12) throw new Error('Type the 12-character code shown on the hosted board.');
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const { computer } = await post(origin, '/api/relay/pair', JSON.stringify({ code, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), info: about() }))
      .catch((e) => { throw e.status ? e : new Error('That address could not be reached. Check it and try again.'); });
    if (typeof computer !== 'string') throw new Error('That address is not a hosted gh-board.');
    if (state) await signed(state, '/api/relay/leave', {}).catch(() => {});
    save({ origin, computer, privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url') });
    error = ''; sentInfo = '';
    start();
    return view();
  }
  async function unpair() {
    const s = state;
    stop(); save(null); error = '';
    if (s) await signed(s, '/api/relay/leave', {}).catch(() => {});
    return view();
  }
  const view = () => ({ paired: !!state, address: state?.origin || '', connected: !!state && !error && Date.now() - okAt < 90_000, error });
  return { pair, unpair, start, stop, view };
}
