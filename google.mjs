// "Sign in with Google": the second way to be a person on a multi-user board (users.mjs). Turned on by GOOGLE_CLIENT_ID
// and GOOGLE_CLIENT_SECRET together, with or without GitHub sign-in.
//
// Google's library runs the authorization code flow (PKCE) and checks the ID token's signature, audience, issuer and
// expiry. This file adds the nonce, the verified email, and who may come in. Only the ID token is used: no Google token
// is kept, and a person is known by their Google account id (`sub`), never by their email address.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const SCOPES = ['openid', 'email', 'profile'];
const list = (v) => new Set(String(v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && !!a && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Board ids of Google people are `g-<sub>`: text, because a sub has more digits than a number can hold, and apart from GitHub's numbers. */
export const GOOGLE_ID = /^g-\d{1,30}$/;
export const isGoogleUser = (user) => GOOGLE_ID.test(String(user?.id));

export const GOOGLE_COOKIE = 'ghbg';
/** Lax, because Google's answer is a visit from another site. Holds what ties that answer to this browser. */
export const googleCookie = (value, secure) => `${GOOGLE_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/auth/google; Max-Age=${value ? 600 : 0}${secure ? '; Secure' : ''}`;
const readCookie = (header) => new RegExp(`(?:^|;\\s*)${GOOGLE_COOKIE}=([A-Za-z0-9_-]+)\\.([A-Za-z0-9_-]+)\\.([A-Za-z0-9_-]+)(?:;|$)`).exec(header || '')?.slice(1) || [];

/** An error whose text is ours, so it can be shown. */
const say = (message) => Object.assign(new Error(message), { shown: true });

export function createGoogle(env = process.env) {
  const clientId = String(env.GOOGLE_CLIENT_ID || '').trim();
  const secret = String(env.GOOGLE_CLIENT_SECRET || '').trim();
  delete env.GOOGLE_CLIENT_SECRET; // no child process gets it
  const enabled = !!(clientId && secret);
  const ownerSub = String(env.OWNER_GOOGLE_SUB || '').trim();
  const blocked = list(env.BLOCKED_GOOGLE_ACCOUNTS);
  const allowed = list(env.ALLOWED_GOOGLE_ACCOUNTS);
  const site = String(env.GOOGLE_OAUTH_URL || '').replace(/\/+$/, ''); // tests only

  async function client(redirectUri) {
    const { OAuth2Client } = await import('google-auth-library'); // loaded only on a board that uses it
    return new OAuth2Client({
      clientId, clientSecret: secret, redirectUri, transporterOptions: { timeout: 15000 },
      ...(site && { endpoints: { oauth2AuthBaseUrl: `${site}/auth`, oauth2TokenUrl: `${site}/token`, oauth2FederatedSignonPemCertsUrl: `${site}/certs` } }),
    });
  }

  /** Where to send the browser, and the cookie value to keep meanwhile. */
  async function begin(redirectUri) {
    const c = await client(redirectUri);
    const [state, nonce] = [randomBytes(24).toString('base64url'), randomBytes(24).toString('base64url')];
    const verifier = randomBytes(48).toString('base64url');
    const location = c.generateAuthUrl({
      scope: SCOPES, state, nonce, prompt: 'select_account',
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    return { location, cookie: `${state}.${nonce}.${verifier}` };
  }

  /** The person Google says signed in: { id, login }, where login is their email address, for display. */
  async function finish(params, cookieHeader, redirectUri) {
    const [state, nonce, verifier] = readCookie(cookieHeader);
    // The state ties the answer to the browser that asked, so nobody can sign another person in as themselves.
    if (!same(params.get('state') || '', state)) throw say('That sign-in expired. Try again.');
    if (params.get('error') === 'access_denied') throw say('Google sign-in was cancelled.');
    if (params.get('error') || !params.get('code')) throw say('Google could not complete that sign-in. Try again.');
    let claims;
    try {
      const c = await client(redirectUri);
      const { tokens } = await c.getToken({ code: params.get('code'), codeVerifier: verifier });
      claims = (await c.verifyIdToken({ idToken: tokens.id_token, audience: clientId })).getPayload();
    } catch {
      throw say('Google did not accept that sign-in. Try again.'); // the library's own message can quote the token
    }
    if (!same(claims.nonce, nonce)) throw say('Google did not accept that sign-in. Try again.');
    const user = { id: `g-${claims.sub}`, login: String(claims.email || '').toLowerCase() };
    if (!isGoogleUser(user)) throw say('Google did not say who signed in. Try again.');
    if (claims.email_verified !== true || !/^[^\s<>"]{1,254}$/.test(user.login)) throw say('Verify the email address of your Google account first, then try again.');
    return user;
  }

  const named = (set, user) => set.has(user.login.toLowerCase()) || set.has(user.id.slice(2));
  const isOwner = (user) => /^\d+$/.test(ownerSub) && user.id === `g-${ownerSub}`;
  const isBlocked = (user) => !isOwner(user) && (named(blocked, user) || (allowed.size > 0 && !named(allowed, user)));

  return { enabled, begin, finish, isOwner, isBlocked, sessionSecret: enabled ? `google-oauth:${secret}` : '' };
}
