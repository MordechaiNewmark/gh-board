// Web push without a dependency: the message is encrypted for one browser (RFC 8291, aes128gcm) and signed with this
// board's own key pair (VAPID, RFC 8292), then posted to the address the browser's push service gave it.
//
// That address is chosen by whoever subscribes, so it is treated as a stranger's: only https, only the push services
// of the browsers (a fixed list of hosts, none of them inside anyone's network), no credentials, no other port, and a
// redirect is never followed. PUSH_SERVICE_HOSTS adds exact hosts for a push service this list does not know.
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const raw = (text) => Buffer.from(String(text || ''), 'base64url');

/** The push services browsers use: Chrome and most others (FCM), Firefox, Edge (WNS), Safari. */
const SERVICES = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^[a-z0-9-]+\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/, /^[a-z0-9-]+\.push\.apple\.com$/];
const LOOPBACK = /^(localhost|127\.0\.0\.1)$/;
export const MAX_ENDPOINT = 2000;

/** Extra hosts from PUSH_SERVICE_HOSTS ("host" or "host:port", comma separated). A loopback one counts only on your own computer. */
export function extraHosts(env = process.env, hosted = false) {
  return String(env.PUSH_SERVICE_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter((h) => /^[a-z0-9.-]{1,200}(:\d{1,5})?$/.test(h) && !(hosted && LOOPBACK.test(h.split(':')[0])));
}

/**
 * The address of a push subscription, checked. Throws on anything that is not a push service this board knows.
 * @returns the address as it will be called
 */
export function checkEndpoint(input, extra = []) {
  const no = (why) => Object.assign(new Error(why), { http: 400 });
  const text = String(input ?? '');
  if (!text || text.length > MAX_ENDPOINT) throw no('That is not a push address.');
  let u;
  try { u = new URL(text); } catch { throw no('That is not a push address.'); }
  if (u.username || u.password) throw no('A push address must not carry a sign-in.');
  const host = u.hostname.toLowerCase();
  const listed = extra.includes(u.host.toLowerCase());
  if (listed && (u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.test(host)))) return u.href;
  if (u.protocol !== 'https:' || u.port || !SERVICES.some((s) => s.test(host))) throw no('This browser\'s push service is not one this board sends to. Chrome, Edge, Firefox and Safari work.');
  return u.href;
}

/** A subscription as a browser gives it, checked and cut to what is needed. */
export function checkSubscription(sub, extra = []) {
  const endpoint = checkEndpoint(sub?.endpoint, extra);
  const p256dh = String(sub?.keys?.p256dh ?? ''); const auth = String(sub?.keys?.auth ?? '');
  const key = raw(p256dh); const secret = raw(auth);
  if (!/^[\w-]{80,100}={0,2}$/.test(p256dh) || key.length !== 65 || key[0] !== 4 || !/^[\w-]{16,40}={0,2}$/.test(auth) || secret.length < 16) throw Object.assign(new Error('That is not a push subscription.'), { http: 400 });
  return { endpoint, p256dh: b64(key), auth: b64(secret) };
}

/** A new key pair for this board: { publicKey, privateKey }, both base64url. */
export function newVapidKeys() {
  const e = createECDH('prime256v1'); e.generateKeys();
  return { publicKey: b64(e.getPublicKey()), privateKey: b64(e.getPrivateKey()) };
}
export const okVapid = (k) => !!k && raw(k.publicKey).length === 65 && raw(k.privateKey).length === 32;

/** On your own computer: the key pair is made the first time it is needed and kept in a file only the owner of the computer reads. */
export function fileKeys(file) {
  let keys = null;
  return async () => {
    if (keys) return keys;
    try { const k = JSON.parse(await readFile(file, 'utf8')); if (okVapid(k)) return (keys = { publicKey: k.publicKey, privateKey: k.privateKey }); } catch { /* made below */ }
    const made = newVapidKeys();
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(`${file}.tmp`, JSON.stringify(made), { mode: 0o600 }); await rename(`${file}.tmp`, file);
    return (keys = made);
  };
}
/**
 * Hosted: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY when the owner set them; otherwise a pair made once and kept sealed in
 * the database, so every server signs with the same one. Resolves to null with no database. A pair sealed under another
 * ACCESS_KEY is replaced: the devices subscribed to the old one stop answering and are dropped.
 */
export function vaultKeys(vault, env = process.env) {
  const given = { publicKey: String(env.VAPID_PUBLIC_KEY || '').trim(), privateKey: String(env.VAPID_PRIVATE_KEY || '').trim() };
  delete env.VAPID_PRIVATE_KEY; // no child process gets it
  const ROW = 'gh-board:push:keys';
  let keys = okVapid(given) ? given : null;
  return async () => {
    if (keys) return keys;
    if (!vault.configured) return null;
    const read = async () => { const v = await vault.command(['GET', ROW]); const k = v ? vault.open(v, ROW) : null; return { stored: !!v, k: okVapid(k) ? { publicKey: k.publicKey, privateKey: k.privateKey } : null }; };
    let got = await read();
    if (!got.k) { await vault.command(['SET', ROW, vault.seal(newVapidKeys(), ROW), ...(got.stored ? [] : ['NX'])]); got = await read(); }
    return (keys = got.k);
  };
}

/** The signed note that says which board is sending, for one push service. */
export function vapidHeader(endpoint, keys, contact, now = Date.now()) {
  const pub = raw(keys.publicKey);
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: b64(raw(keys.privateKey)), x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33, 65)) } });
  const head = b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact }));
  const sig = sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64(sig)}, k=${keys.publicKey}`;
}

/** The message, encrypted so that only the browser holding the subscription can read it (one aes128gcm record). */
export function encrypt(payload, sub) {
  const plain = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  if (plain.length > 3000) throw new Error('That message is too long for a push.');
  const client = raw(sub.p256dh); const secret = raw(sub.auth);
  const mine = createECDH('prime256v1'); mine.generateKeys();
  const pub = mine.getPublicKey();
  const shared = mine.computeSecret(client);
  const ikm = Buffer.from(hkdfSync('sha256', shared, secret, Buffer.concat([Buffer.from('WebPush: info\0'), client, pub]), 32));
  const salt = randomBytes(16);
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const sealed = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4); size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([pub.length]), pub, sealed]);
}

/**
 * Send one message to one subscription. Never throws for an answer of the push service:
 * resolves to { ok, status, gone } where `gone` means the subscription no longer exists and should be dropped.
 */
export async function sendPush(sub, payload, { keys, contact, extra = [], fetchImpl = fetch, ttl = 12 * 3600, now = Date.now() }) {
  let endpoint;
  try { endpoint = checkEndpoint(sub.endpoint, extra); } catch { return { ok: false, status: 0, gone: true }; } // an address this board would no longer accept
  try {
    const r = await fetchImpl(endpoint, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000), body: encrypt(payload, sub),
      headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: 'normal', Authorization: vapidHeader(endpoint, keys, contact, now) },
    });
    return { ok: r.status >= 200 && r.status < 300, status: r.status, gone: r.status === 404 || r.status === 410 };
  } catch { return { ok: false, status: 0, gone: false }; }
}
