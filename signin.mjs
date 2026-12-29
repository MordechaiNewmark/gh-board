// The pages shown before anyone is signed in: sign in, choose a password, link expired. Rendered here with no script
// (the Content-Security-Policy allows none), and every secret is typed into a form and sent in the request body, so it
// needs no URL encoding and stays out of addresses and history. Nothing here holds a key.
export const readForm = (req) => new Promise((resolve) => {
  let text = '';
  req.on('data', (c) => { text += c; if (text.length > 16000) req.destroy(); }); // two 200-character passwords in any script fit
  req.on('end', () => resolve(new URLSearchParams(text)));
  req.on('error', () => resolve(new URLSearchParams()));
});

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// The app's own tokens (web/src/index.css). Beside another way in, the Google and GitHub buttons use the colours Google sets for
// its button, light and dark. Alone, GitHub's is the page's one filled button: black with the white mark, and the reverse in the dark.
const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#191919;--muted:#666;--line:#e4e4e4;--field:#8c8c8c;--ring:#6b6b6b;--primary:#191919;--on-primary:#fff;--hover:#f3f3f3;--bad:#c0271b;--sso:#fff;--sso-line:#747775;--sso-fg:#1f1f1f}
@media (prefers-color-scheme:dark){:root{--bg:#1f1f1e;--fg:#ececec;--muted:#a6a6a4;--line:#363635;--field:#757573;--ring:#a3a3a3;--primary:#ececec;--on-primary:#191919;--hover:#2b2b2a;--bad:#f4776b;--sso:#131314;--sso-line:#8e918f;--sso-fg:#e3e3e3}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100dvh;display:flex;background:var(--bg);color:var(--fg);font:15px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;
padding:max(24px,env(safe-area-inset-top)) max(20px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(20px,env(safe-area-inset-left))}
main{margin:auto;width:100%;max-width:22.5rem;display:flex;flex-direction:column;gap:12px}
.brand{display:flex;align-items:center;justify-content:center;gap:8px;font-weight:600;font-size:15px;margin:0}
.brand svg{width:24px;height:24px;border-radius:6px;background:var(--primary);color:var(--on-primary)}
h1{font-size:24px;line-height:1.25;font-weight:600;letter-spacing:-.01em;text-align:center;margin:12px 0 0}
p{margin:0}
.lead{text-align:center;color:var(--muted);margin-bottom:12px;overflow-wrap:anywhere}
h1+.stack,h1+form,h1+.alert{margin-top:12px}
.stack,form{display:flex;flex-direction:column;gap:12px}
label{display:block;font-size:14px;font-weight:500;margin-bottom:6px}
.field{display:block}
input{display:block;width:100%;height:44px;padding:0 12px;font:inherit;font-size:16px;color:inherit;background:var(--bg);border:1px solid var(--field);border-radius:10px}
input::placeholder{color:var(--muted)}
input[readonly]{border-color:transparent;background:var(--hover);color:var(--muted);text-overflow:ellipsis}
input[aria-invalid=true]{border-color:var(--bad)}
.hint{font-size:13px;color:var(--muted);margin-top:6px}
.btn{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:44px;padding:8px 14px;font:inherit;font-weight:500;border-radius:10px;border:1px solid transparent;cursor:pointer;text-decoration:none;text-align:center;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
.btn svg{width:18px;height:18px;flex:none}
.primary{background:var(--primary);color:var(--on-primary);margin-top:4px}
.primary:hover{opacity:.86}
.sso{background:var(--sso);color:var(--sso-fg);border-color:var(--sso-line)}
.quiet{background:var(--bg);color:var(--fg);border-color:var(--field)}
.sso:hover,.quiet:hover{background:var(--hover)}
@media (prefers-color-scheme:dark){.sso:hover{background:#2a2a2b}}
:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
.or{display:flex;align-items:center;gap:12px;color:var(--muted);font-size:13px;margin:8px 0}
.or::before,.or::after{content:"";flex:1;height:1px;background:var(--line)}
.alert{display:flex;gap:8px;padding:10px 12px;border-radius:10px;font-size:14px;color:var(--bad);background:color-mix(in srgb,var(--bad) 10%,transparent);overflow-wrap:anywhere}
.alert svg{width:16px;height:16px;flex:none;margin-top:2.5px}
.primary.gh{margin-top:0}
.primary.gh svg{width:20px;height:20px}
.foot{text-align:center;font-size:13px;color:var(--muted);margin-top:8px;text-wrap:balance}
.foot a{color:inherit;text-underline-offset:3px}
details{margin-top:4px;border-top:1px solid var(--line);padding-top:4px}
summary{display:flex;align-items:center;justify-content:center;gap:6px;min-height:44px;font-size:13px;color:var(--muted);cursor:pointer;border-radius:10px;list-style:none;-webkit-tap-highlight-color:transparent}
summary::-webkit-details-marker{display:none}
summary::after{content:"";width:6px;height:6px;margin-top:-3px;border-right:1.5px solid;border-bottom:1.5px solid;transform:rotate(45deg);transition:transform .15s}
details[open] summary::after{transform:rotate(225deg);margin-top:3px}
summary:hover{color:var(--fg)}
details form{padding:4px 0 8px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`.trim();

const MARK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 6.5v11M12 6.5v6M16.5 6.5v9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
// Google's own "G", in its colours, as its sign-in branding guidelines ask.
const GOOGLE = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
const GITHUB = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.31-.63-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>';
const WARN = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M8 4.75v3.5M8 11v.01"/><circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';

const alert = (id, text) => `<p class="alert" id="${id}" role="alert">${WARN}<span>${esc(text)}</span></p>`;
const page = (res, status, title, body) => {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${esc(title)}</title>
<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="gh-board">
<style>${CSS}</style></head>
<body><main><p class="brand">${MARK}gh-board</p>${body}</main></body></html>`);
};

const FIRST = 'Locked. Enter your access key.';
/**
 * The sign-in page. `message` is shown as a problem next to the form it is about: the access key form when `focus` is
 * "key", the email form when `focus` is "password" or an email came with it, else (always when `focus` is "sso") above the Google and GitHub buttons.
 * The words of a plain first visit (the default, or "Sign in with ..., or enter the access key.") are not a problem and are not shown as one.
 */
export function locked(req, res, url, message = FIRST, { github = false, google = false, password = false, email = '', focus = '', status = 401 } = {}) {
  if (url.pathname.startsWith('/api/')) { res.writeHead(401, { 'Content-Type': 'text/plain' }); return res.end(message); }
  const problem = !message || message === FIRST || /^Sign in with .+, or enter the access key\.$/.test(message) ? '' : String(message);
  const sso = google || github, only = !sso && !password; // only: the access key is the one way in
  // A message about someone's GitHub sign-in names them, and a name can hold any word: it says where it belongs (`focus`).
  const at = !problem ? '' : only || focus === 'key' || (!focus && /\bkey\b/i.test(problem)) ? 'key' : sso && focus === 'sso' ? 'top' : password && (focus === 'password' || email || /password/i.test(problem)) ? 'password' : sso ? 'top' : 'password';
  const alone = github && !google && !password; // GitHub is the one way in beside the key: its button is the page's main one
  const bad = (where, id) => (at === where ? ` aria-invalid="true" aria-describedby="${id}"` : '');
  const keyForm = (button) => `<form method="post" action="/signin">${at === 'key' ? alert('key-problem', problem) : ''}
<div class="field"><label for="key">Access key</label><input id="key" type="password" name="key" autocomplete="current-password" autocapitalize="off" spellcheck="false" required${only || at === 'key' ? ' autofocus' : ''}${bad('key', 'key-problem')}></div>
<button class="btn ${button}" type="submit">${only ? 'Sign in' : 'Sign in with the access key'}</button></form>`;
  if (only) return page(res, status, 'gh-board sign in', `<h1>Sign in</h1><p class="lead">Enter the access key of this board.</p>${keyForm('primary')}`);
  // GitHub sign-in is closed: the owner adds people. Google lets anyone in unless the owner listed who may.
  const foot = alone ? 'Only people added by the owner of this board can sign in.'
    : [google && 'New here? Continue with Google to get your own space.', github && 'GitHub sign-in is for people the owner of this board has added.', password && (sso ? 'Email accounts and new passwords come from the owner too.' : 'No account, or forgot your password? Ask the owner of this board.')].filter(Boolean).join(' ');
  page(res, status, 'gh-board sign in', `<h1>Sign in</h1>
${at === 'top' ? alert('sso-problem', problem) : ''}${sso ? `<div class="stack">${google ? `<a class="btn sso" href="/auth/google">${GOOGLE}Continue with Google</a>` : ''}${github ? `<a class="btn ${alone ? 'primary gh' : 'sso'}" href="/auth/github">${GITHUB}Continue with GitHub</a>` : ''}</div>` : ''}
${sso && password ? '<p class="or" role="separator">or</p>' : ''}
${password ? `<form method="post" action="/auth/password">${at === 'password' ? alert('password-problem', problem) : ''}
<div class="field"><label for="email">Email</label><input id="email" type="email" name="email" autocomplete="username" autocapitalize="off" spellcheck="false" inputmode="email" maxlength="254" required value="${esc(email)}"${!sso && !at && !email ? ' autofocus' : ''}${bad('password', 'password-problem')}></div>
<div class="field"><label for="password">Password</label><input id="password" type="password" name="password" autocomplete="current-password" maxlength="200" required${at === 'password' ? ' autofocus' : ''}${bad('password', 'password-problem')}></div>
<button class="btn primary" type="submit">Sign in</button></form>` : ''}
<p class="foot">${foot}</p>
<details${at === 'key' ? ' open' : ''}><summary>Use an access key instead</summary>${keyForm('quiet')}</details>`);
}

/**
 * Choose a password, from a one-time link. The email is a read-only field so a password manager saves it as the user name.
 * `expired`: the link no longer works, so there is no form.
 */
export function setPassword(res, { token = '', email = '', message = '', status, expired = false } = {}) {
  if (expired) return page(res, status ?? 410, 'gh-board link expired', `<h1>This link no longer works</h1>
<p class="lead">${message ? esc(message) : 'A link works once, for 72 hours, and a newer link replaces it. Ask the owner of this board for a new one.'}</p>
<a class="btn quiet" href="/">Go to sign in</a>`);
  const bad = message ? ' aria-invalid="true" aria-describedby="password-problem"' : '';
  page(res, status ?? (message ? 400 : 200), 'gh-board choose a password', `<h1>Choose a password</h1>
<p class="lead">It signs you in to this board with your email.</p>
<form method="post" action="/auth/set-password">${message ? alert('password-problem', message) : ''}<input type="hidden" name="token" value="${esc(token)}">
<div class="field"><label for="email">Email</label><input id="email" type="email" name="email" autocomplete="username" readonly value="${esc(email)}"></div>
<div class="field"><label for="password">New password</label><input id="password" type="password" name="password" autocomplete="new-password" minlength="12" maxlength="200" required autofocus aria-describedby="password-rule${message ? ' password-problem' : ''}"${message ? ' aria-invalid="true"' : ''}><p class="hint" id="password-rule">At least 12 characters. A few words in a row work well.</p></div>
<div class="field"><label for="confirm">Repeat the password</label><input id="confirm" type="password" name="confirm" autocomplete="new-password" minlength="12" maxlength="200" required${bad}></div>
<button class="btn primary" type="submit">Save and sign in</button></form>`);
}
