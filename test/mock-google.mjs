// A stand-in for Google's OAuth endpoints. The "code" is chosen by the test: `codes` maps it to the claims of the ID
// token it is worth. PKCE, client and redirect address are checked the way Google does.
import http from 'node:http';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

export const CLIENT_ID = 'board-client.apps.googleusercontent.com';
export const CLIENT_SECRET = 'GOCSPX-MOCK-google-secret';

export async function startGoogle() {
  const codes = new Map(); // code -> { claims, forged, challenge, redirect }
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const send = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/certs') return send({ k1: keys.publicKey.export({ type: 'spki', format: 'pem' }) });
    if (req.url !== '/token') return send({ error: 'not_found' }, 404);
    const f = new URLSearchParams(body);
    const grant = codes.get(f.get('code'));
    codes.delete(f.get('code'));
    const pkce = createHash('sha256').update(f.get('code_verifier') || '').digest('base64url');
    if (!grant || f.get('client_id') !== CLIENT_ID || f.get('client_secret') !== CLIENT_SECRET || pkce !== grant.challenge || f.get('redirect_uri') !== grant.redirect) return send({ error: 'invalid_grant' }, 400);
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${b64({ iss: 'https://accounts.google.com', aud: CLIENT_ID, iat: now, exp: now + 3600, email_verified: true, ...grant.claims })}`;
    const signature = sign('RSA-SHA256', Buffer.from(unsigned), (grant.forged ? stranger : keys).privateKey).toString('base64url');
    send({ access_token: 'ya29.MOCK', token_type: 'Bearer', expires_in: 3599, id_token: `${unsigned}.${signature}` });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let n = 0;
  /** What Google does once the person agrees: a code for these claims, tied to the request in `location`. */
  const agree = (location, claims, { forged = false } = {}) => {
    const q = new URL(location).searchParams;
    const code = `code-${++n}`;
    codes.set(code, { claims: { nonce: q.get('nonce'), ...claims }, forged, challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') });
    return code;
  };
  return { base: `http://127.0.0.1:${server.address().port}`, agree, close: () => { server.closeAllConnections(); server.close(); } };
}
