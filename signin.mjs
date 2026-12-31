// The pages shown before anyone is signed in: sign in, choose a password, link expired, and what the board stores
// (/privacy). Rendered here with no script
// (the Content-Security-Policy allows none), and every secret is typed into a form and sent in the request body, so it
// needs no URL encoding and stays out of addresses and history. Nothing here holds a key.
import { PERMISSION_WORDS } from './github-app.mjs';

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
.foot+.foot{margin-top:0}
main.doc{max-width:40rem;gap:0}
.doc .brand{justify-content:flex-start}
.doc h1{text-align:left;margin:20px 0 8px}
.doc h2{font-size:16px;line-height:1.4;font-weight:600;margin:28px 0 6px}
.doc p,.doc li{color:var(--fg);overflow-wrap:anywhere}
.doc p{margin:0 0 10px}
.doc .lead{text-align:left;margin-bottom:4px}
.doc ul{margin:0 0 10px;padding-left:20px}
.doc li{margin:4px 0}
.doc a{color:inherit;text-underline-offset:3px}
.doc .back{margin-top:28px;padding-top:16px;border-top:1px solid var(--line);font-size:14px;color:var(--muted)}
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
const page = (res, status, title, body, kind = '', head = '') => {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">${head}<title>${esc(title)}</title>
<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="gh-board">
<style>${CSS}</style></head>
<body><main${kind ? ` class="${kind}"` : ''}><p class="brand">${MARK}gh-board</p>${body}</main></body></html>`);
};

const FIRST = 'Locked. Enter your access key.';
/**
 * The sign-in page. `message` is shown as a problem next to the form it is about: the access key form when `focus` is
 * "key", the email form when `focus` is "password" or an email came with it, else (always when `focus` is "sso") above the Google and GitHub buttons.
 * The words of a plain first visit (the default, or "Sign in with ..., or enter the access key.") are not a problem and are not shown as one.
 * `open`: anyone with a GitHub account can join, so the page says what GitHub will ask for and what is kept, and links to /privacy.
 * `encrypted`: what people store is encrypted (the hosted board); on a board on someone's computer it is kept in files there.
 * `app`: GitHub sign-in goes through the board's GitHub App, so the person chooses the repositories: the page says so, whoever may join.
 */
export function locked(req, res, url, message = FIRST, { github = false, google = false, password = false, open = false, encrypted = false, app = false, email = '', focus = '', status = 401 } = {}) {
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
  const joining = github && open;
  const foot = alone ? (joining ? 'Anyone with a GitHub account can join.' : 'Only people added by the owner of this board can sign in.')
    : [google && 'New here? Continue with Google to get your own space.', github && (joining ? 'Anyone with a GitHub account can join with GitHub.' : 'GitHub sign-in is for people the owner of this board has added.'), password && (sso ? (joining ? 'Email accounts and new passwords come from the owner.' : 'Email accounts and new passwords come from the owner too.') : 'No account, or forgot your password? Ask the owner of this board.')].filter(Boolean).join(' ');
  // Said before the button is pressed: what GitHub is about to ask for and why, and what is kept here.
  const kept = `<p class="foot">Your keys and chats are ${encrypted ? 'stored encrypted' : 'kept on the computer that runs this board'}, apart from everyone else's. <a href="/privacy">What this board stores</a></p>`;
  const told = github && app ? `<p class="foot">GitHub will ask you to confirm who you are. You then choose, on GitHub's own page, which repositories this board may use: all of them or single ones, and you can change that at any time. In those the board can work with ${PERMISSION_WORDS}. It cannot open your other private repositories.</p>
${kept}` : joining ? `<p class="foot">GitHub will ask you to give this board read and write access to your repositories, private ones included, and to see which organizations you are in. The board uses it to show your issues and code and to make the changes you ask for.</p>
<p class="foot">Your keys and chats are ${encrypted ? 'stored encrypted' : 'kept on the computer that runs this board'}, apart from everyone else's. <a href="/privacy">What this board stores</a></p>` : '';
  page(res, status, 'gh-board sign in', `<h1>Sign in</h1>
${at === 'top' ? alert('sso-problem', problem) : ''}${sso ? `<div class="stack">${google ? `<a class="btn sso" href="/auth/google">${GOOGLE}Continue with Google</a>` : ''}${github ? `<a class="btn ${alone ? 'primary gh' : 'sso'}" href="/auth/github">${GITHUB}Continue with GitHub</a>` : ''}</div>` : ''}
${sso && password ? '<p class="or" role="separator">or</p>' : ''}
${password ? `<form method="post" action="/auth/password">${at === 'password' ? alert('password-problem', problem) : ''}
<div class="field"><label for="email">Email</label><input id="email" type="email" name="email" autocomplete="username" autocapitalize="off" spellcheck="false" inputmode="email" maxlength="254" required value="${esc(email)}"${!sso && !at && !email ? ' autofocus' : ''}${bad('password', 'password-problem')}></div>
<div class="field"><label for="password">Password</label><input id="password" type="password" name="password" autocomplete="current-password" maxlength="200" required${at === 'password' ? ' autofocus' : ''}${bad('password', 'password-problem')}></div>
<button class="btn primary" type="submit">Sign in</button></form>` : ''}
<p class="foot">${foot}</p>${told}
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

const link = (href, text = href) => `<a href="${esc(href)}" rel="noopener noreferrer">${esc(text)}</a>`;
/** PRIVACY_CONTACT as it is shown: an email address or an https address becomes a link, anything else stays words. */
const contactLine = (v) => {
  const c = String(v ?? '').replace(/[\0-\x1f\x7f]/g, ' ').trim().slice(0, 300);
  if (!c) return '';
  if (/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(c)) return link(`mailto:${c}`, c);
  if (/^https:\/\/[^\s<>"']+$/.test(c)) return link(c);
  return esc(c);
};

/**
 * /privacy: what the board keeps about a person who signs in, in ordinary words. Public, and the same for everyone: it
 * names nobody. Every sentence says what the code does; the numbers come from the code's own settings.
 * @param {{ hosted: boolean, contact?: string, idleHours: number, maxDays: number, chats: number, storageMb: number,
 *   chatKb: number, sweepMinutes: number, signInMinutes: number, github: boolean }} o
 */
export function privacy(res, { hosted, contact = '', idleHours, maxDays, chats, storageMb, chatKb, sweepMinutes, signInMinutes, github, others = false, computerDays = 90, app = false, oauthToo = false, share = null }) {
  app = app && github; // sign-in goes through the board's GitHub App: people choose the repositories
  const who = contactLine(contact);
  page(res, 200, 'gh-board: what this board stores', `<h1>What this board stores</h1>
<p class="lead">This board is run by one person, its owner. This page says what it keeps about you when you sign in, who can reach it, and how you delete it. It is about people who are not the owner.</p>

<h2>What is stored</h2>
<ul>
<li>Who you are: ${github ? 'your GitHub account number, your username, the address of your profile picture, the date you were added or joined, whether you joined by yourself, and, if the owner invited you, whether you have signed in since' : 'the email you sign in with and, if the owner added you by email, the date'}.${github && others ? ' If you sign in with an email or with Google instead: that email or Google account number and, if the owner added you by email, the date and a one-way code of your password.' : ''}</li>
${app
    ? `<li>Your GitHub access: two tokens GitHub gives the board when you sign in with GitHub. The first works for eight hours. The second lets the board get a new pair without asking you again, for up to six months after you last used the board. With them the board acts as you, only in the repositories you chose on GitHub, and there only on ${PERMISSION_WORDS}. It cannot open your other private repositories. If you connect another GitHub account with a token of your own, that token is stored too, and reaches whatever you gave it.</li>`
    : '<li>Your GitHub access: the token GitHub gives the board when you sign in with GitHub, and the token of any other GitHub account you connect. With it the board acts on your repositories as you.</li>'}
<li>The AI keys you add (Anthropic, OpenAI, Google Gemini) and the models you choose.</li>
<li>Your chats: what you wrote, the answers, the changes the assistant proposed, the names of files you attached, and which repository each chat is about.</li>
${share ? `<li>Client pages you make: the title and words you wrote, which labels or issues you chose, a saved copy of what the page shows (the titles of those issues and, only if you chose them, their labels and a short piece of their text), a one-way code of the link (not the link), and a one-way code of a passcode if you set one. At most ${share.pages} pages.</li>
<li>Feedback buttons you make: the name, the web addresses you listed, and the button's key. At most ${share.projects} buttons.</li>
<li>What visitors send you through them, until you clear it: see "People who are not signed in" below. At most ${share.inbox} messages.</li>
` : ''}${hosted ? '<li>If you connect your computer: its name, the folder and the list of repositories it reports, and the key it proves itself with. They are kept until you disconnect the computer or delete your account, or until ' + Number(computerDays) + ' days after the computer last asked the board for work. What the board asks your computer to do, and its answers, wait there for a few minutes at most.</li>\n' : ''}<li>Your sign-in: one record for each browser you are signed in on, with your account number and username and the times it was made and last used.</li>
<li>Counts: how many requests and chat messages you sent in the current minute and hour${hosted ? ', and how often your connected computer asked' : ''}.${github ? ` When someone signs in with GitHub, the board also counts sign-ins from that network address for ${signInMinutes} minutes. It keeps a one-way code made from the address, not the address.` : ''}</li>
<li>The notes you write about a repository, the repositories you pin, the suggestions you dismiss, and whether you have seen the walkthrough.</li>
<li>Explanations you ask for with "Explain this to me", so that asking again costs nothing.</li>
<li>The morning brief: whether you want it, your time zone and hour, the counts and titles of the last one, and, for each device you turn notifications on for, the address and keys your browser gave. Updates you save under What's new are kept until you clear them.</li>
</ul>
<p>Pictures you add to a chat are saved with it, inside your storage limit, without the place and camera details a photo can carry. They go when you delete the chat. A picture reaches GitHub only when you press for that and confirm it. Other files you attach, and files the assistant makes for you to download, are held in the server's memory and are not saved with the chat: a download for one hour, an attachment until newer chats push it out or the server stops.</p>
<p>Your repositories, issues and code stay on GitHub. The board reads them when you look at them and does not keep a copy.</p>

<h2>Where</h2>
${hosted
    ? `<p>In the database of this deployment: one Redis database that the owner connected to it. Your tokens, keys, chats, your entry in the list of people and the details of a connected computer are encrypted before they are written there. Sign-in records, counts and the names of the entries are not encrypted: they hold your account number and username, and never a token, a key or a chat.</p>
<p>A running server also keeps working copies in its memory and its temporary folder: your tokens and keys, and the assistant's working record of a conversation, which includes the text of files you attached. They are gone when that server stops.</p>`
    : `<p>On the computer that runs this board, in a folder of your own beside the owner's data. These are ordinary files and are not encrypted. The folder also holds the assistant's working record of your conversations with Claude, which includes the text of files you attached.</p>`}

<h2>For how long</h2>
<p>Until you delete it. Nothing is removed only because time has passed, except:</p>
<ul>
<li>A sign-in ends after ${idleHours} hours without use, and ${maxDays} days after you signed in.</li>
<li>A count expires when the minute or hour it counts is over${github ? `, a count of sign-ins after ${signInMinutes} minutes` : ''}.</li>
<li>The board keeps your newest ${chats} chats, and at most ${storageMb} MB of them. Beyond that the oldest chats are deleted. A very long chat keeps its newest ${chatKb} KB.</li>
</ul>
<p>The owner can remove you or block you. Either deletes what you stored here. A block keeps your GitHub account number and username, so that you cannot join again.</p>

<h2>Who can reach it</h2>
<p>You, when you are signed in. Other people who use this board cannot: each person's data is kept apart and every request is checked against the person who is signed in.</p>
<p>The owner runs the server and holds the encryption key, so the owner is technically able to read everything stored here, your keys and chats included. The board gives the owner no page that shows them: in the app the owner sees your username, your picture, the date you joined or were invited, whether you have signed in since an invite, and can remove or block you.</p>
<p>${hosted ? 'The companies that host the server and the database handle the data as well, and keep their own logs of requests.' : 'Anyone who can use that computer with the owner\'s rights can read the files.'}</p>

<h2>What leaves the board</h2>
<ul>
<li>To the AI provider whose key you added: what you write in a chat, the text and pictures you attach, and what the assistant reads from your repositories and issues to answer. The same goes for an explanation or an update you ask it to write. It goes under your own key and account there, and that provider's terms apply. Without a key of your own the chat does not answer.</li>
<li>To GitHub: everything the board shows or changes there is done with your GitHub access, as you.</li>
<li>If you speak instead of typing: your browser turns the sound into words, and may send the sound to the company that makes the browser. The board receives only the words you send.</li>
<li>Your browser loads profile pictures and images in issues straight from GitHub.</li>
<li>To your browser's notification service (Google, Mozilla, Microsoft or Apple), only if you turn notifications on for a device: the morning brief, encrypted so that only that device can read it.</li>
</ul>
<p>The board has no analytics, no advertising and sends no email. It sets one cookie that keeps you signed in, and a short one while you sign in. Your browser also remembers a few choices, such as the last chat you had open.</p>

${share ? `<h2>People who are not signed in</h2>
<p>A client page is a link someone sent you. A feedback button is a small form on a site someone built. Neither needs an account.</p>
<ul>
<li>Opening a client page stores nothing about you. The page is a saved copy; it loads nothing from anywhere else, and has no script.</li>
<li>If you send a comment or an approval from a client page: your words and, if you give it, your name.</li>
<li>If you send a report with a feedback button: your words, the address of the page you were on without anything after the "?", and the name of your browser, such as "Chrome 126 on Windows". No screenshot is taken. Before it is stored, the board takes out what it can recognise as a password, a key, a card number or a one-time code, in your words and in that address, and parts of the address that look like a person's name. It cannot recognise everything: do not write a password or anything else private in a report or a comment.</li>
<li>Your network address is not stored. To limit how much one address can send, the board keeps a code made from it with a secret of the board, beside a count, for at most one day. The address cannot be worked back from that code.</li>
<li>Cookies: none from a feedback button. A client page sets one only after you type its passcode, so that you need not type it again for ${share.passDays} days; it works for that page alone.</li>
</ul>
<p>What you send goes to the person who made the page or the button, and to nobody else on this board. It stays in their inbox here until they clear it or their account is deleted${hosted ? ', encrypted like the rest' : ''}. If they choose to, they can copy it into a comment or an issue on GitHub, marked as coming from a visitor. To have it removed, ask the person who gave you the link or runs the site.</p>

` : ''}<h2>How to delete it</h2>
<ul>
<li>Everything at once: Settings, Sign-in session, Delete my account. It deletes your saved keys, your GitHub connection, your chats${share ? ', your client pages and feedback buttons (their links stop working at once), what visitors sent you' : ''}${hosted ? ', the connection to your computer' : ''} and your place in the list of people, ends your sign-in on every browser, ${github ? 'asks GitHub to cancel the access you gave this board, ' : ''}and signs you out.${app ? ' The board cannot take its app off your GitHub account: it stays listed there, with nothing here that could use it, until you remove it on GitHub (below).' : ''} Two things are left: the records of the sign-ins it ended, which hold your account number and username and expire within ${idleHours} hours, and a number kept under your account number, which is what keeps those sign-ins ended. The counts expire by themselves.${hosted ? ` Other running copies of the server drop their working copies the next time they are used, within about ${sweepMinutes} minutes, or when they stop.` : ''}</li>
<li>One thing: delete a chat from the list of chats, remove a key in Settings, or disconnect a GitHub account under GitHub accounts.${share ? ' Delete a client page or a feedback button on the Repo page, and clear a visitor\'s message in the Inbox.' : ''}</li>
${app ? `<li>At GitHub: you can change which repositories the board may use, or remove it, at any time at ${link('https://github.com/settings/installations', 'github.com/settings/installations')}, and cancel the sign-in itself at ${link('https://github.com/settings/apps/authorizations', 'github.com/settings/apps/authorizations')}. A repository you take away stops working here at once.</li>
<li>If you signed in here before the board let people choose repositories, GitHub gave it access to all of them then. ${oauthToo ? 'The first time you sign in the new way, the board throws that access away and asks GitHub to cancel it.' : 'The first time you sign in the new way, the board throws that access away. It can no longer ask GitHub to cancel it for you:'} You can check, and cancel it yourself, at ${link('https://github.com/settings/applications', 'github.com/settings/applications')}.</li>\n`
    : github ? `<li>At GitHub: you can cancel this board's access yourself at any time, at ${link('https://github.com/settings/applications', 'github.com/settings/applications')}.</li>\n` : ''}</ul>
${who ? `<h2>Questions</h2>\n<p>${who}</p>\n` : ''}<p class="back"><a href="/">Back to the board</a></p>`, 'doc');
}

/**
 * Where GitHub sends a person after they chose repositories for the board's GitHub App, or asked an organization for it.
 * Public and the same for everyone: it changes nothing and trusts nothing in the address (GitHub's own advice: the
 * installation id there can be made up). What the person may use is asked of GitHub with their own sign-in, in the app.
 * A page, not a redirect: the browser is arriving from GitHub and would withhold the sign-in cookie from a redirect.
 */
export function repositoriesChosen(res, action) {
  const asked = action === 'request';
  const to = asked ? '/?access=asked' : '/?access=changed';
  page(res, 200, asked ? 'gh-board: waiting for approval' : 'gh-board: repositories saved', `<h1>${asked ? 'Waiting for approval' : 'Repositories saved'}</h1>
<p class="lead">${asked ? 'GitHub has asked an owner of that organization to approve this. Its repositories show on the board once they do.' : 'The board now uses the repositories you chose.'}</p>
<a class="btn primary" href="${to}">Back to the board</a>`, '', asked ? '' : `<meta http-equiv="refresh" content="0;url=${to}">`);
}
