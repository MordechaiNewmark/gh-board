// What a stranger is sent: the client page (plain HTML, no script at all) and the feedback button's script.
// Everything a person, a visitor or GitHub wrote is escaped here and nowhere else. Nothing on the client page loads
// from anywhere: no image, no font, no script, no link out.
import { createHash } from 'node:crypto';

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// The board's own tokens (web/src/index.css), as the sign-in page uses them.
const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#191919;--muted:#666;--line:#e4e4e4;--field:#8c8c8c;--ring:#6b6b6b;--primary:#191919;--on-primary:#fff;--soft:#f5f5f4;--bad:#c0271b;--good:#1a7f4b;--work:#b9532f}
@media (prefers-color-scheme:dark){:root{--bg:#1f1f1e;--fg:#ececec;--muted:#a6a6a4;--line:#363635;--field:#757573;--ring:#a3a3a3;--primary:#ececec;--on-primary:#191919;--soft:#2b2b2a;--bad:#f4776b;--good:#4cc38a;--work:#e08a68}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:680px;margin:0 auto;padding:40px 20px 56px}
h1{font-size:24px;line-height:1.25;margin:0 0 8px;font-weight:600;letter-spacing:-.01em;overflow-wrap:anywhere}
h2{font-size:14px;margin:32px 0 4px;font-weight:600;display:flex;align-items:baseline;gap:8px}
h2 span{font-weight:400;color:var(--muted);font-variant-numeric:tabular-nums}
p{margin:0 0 10px;overflow-wrap:anywhere}
.intro{color:var(--fg);white-space:pre-line}
.when,.small{font-size:13px;color:var(--muted)}
ul{list-style:none;margin:0;padding:0}
li{border-top:1px solid var(--line);padding:10px 0}
.row{display:flex;gap:10px;align-items:flex-start}
.ring{flex:none;width:14px;height:14px;margin-top:4px;border-radius:50%;border:2px solid var(--field)}
.doing .ring{border-color:var(--work);border-right-color:transparent;border-bottom-color:transparent}
.done .ring{border-color:var(--good);background:var(--good)}
.what{min-width:0;flex:1}
.what b{font-weight:500;overflow-wrap:anywhere}
.what p{margin:4px 0 0;font-size:13.5px;color:var(--muted);white-space:pre-line}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px}
.tags span{font-size:12px;color:var(--muted);border:1px solid var(--line);border-radius:6px;padding:0 6px;line-height:18px}
details{margin-top:6px}
summary{cursor:pointer;font-size:13px;color:var(--muted);width:fit-content;border-radius:6px;padding:2px 0}
summary:hover{color:var(--fg)}
form{display:flex;flex-direction:column;gap:8px;margin-top:8px}
label{font-size:13px;color:var(--muted);display:flex;flex-direction:column;gap:4px}
textarea,input[type=text],input[type=password]{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--field);border-radius:8px;padding:8px 10px;width:100%;min-height:40px}
textarea{min-height:76px;resize:vertical}
:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
.acts{display:flex;flex-wrap:wrap;gap:8px}
button{font:inherit;font-weight:500;min-height:40px;padding:0 14px;border-radius:8px;border:1px solid var(--field);background:var(--bg);color:var(--fg);cursor:pointer}
button.main{background:var(--primary);color:var(--on-primary);border-color:var(--primary)}
.note{background:var(--soft);border-radius:8px;padding:10px 12px;font-size:14px;margin:16px 0}
.bad{color:var(--bad)}
.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.empty{color:var(--muted);font-size:14px;padding:6px 0}
footer{margin-top:40px;border-top:1px solid var(--line);padding-top:14px}
.center{min-height:100dvh;display:flex;align-items:center}
.center main{padding-top:20px}
`;
/** The one style block of every page here, by its hash: the Content-Security-Policy allows that block and nothing else. */
export const CSS_HASH = `'sha256-${createHash('sha256').update(CSS).digest('base64')}'`;
export const PAGE_CSP = `default-src 'none'; style-src ${CSS_HASH}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;

const doc = (title, body, cls = '') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body${cls ? ` class="${cls}"` : ''}><main>${body}</main></body></html>`;

/** "3 hours ago", in whole units. */
export const agoText = (ms) => {
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 2) return 'just now';
  if (m < 90) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} hours ago`;
  const d = Math.round(h / 24);
  return `${d} days ago`;
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayText = (ms) => { const d = new Date(ms); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };

const GROUPS = [['doing', 'Being worked on'], ['next', 'Coming next'], ['done', 'Done']];
const SENT = 'What is sent: your words and, if you give it, your name. They go to the person who made this page, and nowhere else.';

const sayForm = (action, t, item, about) => `<details><summary>${item ? 'Comment or approve' : 'Write a comment'}</summary>
<form method="post" action="${esc(action)}">
<input type="hidden" name="t" value="${esc(t)}"><input type="hidden" name="item" value="${esc(item)}">
<div class="hp" aria-hidden="true"><label>Website<input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>
<label>Your comment${about ? ` on “${esc(about)}”` : ''}<textarea name="text" maxlength="1000"></textarea></label>
<label>Your name (optional)<input type="text" name="name" maxlength="60" autocomplete="name"></label>
<div class="acts"><button class="main" name="act" value="comment">Send comment</button>${item ? '<button name="act" value="approve">Approve this</button>' : ''}</div>
<p class="small">${SENT}</p>
</form></details>`;

/**
 * The client page. `snap` is the stored snapshot and nothing else is read to draw it. `action` is where its forms post
 * ('' in the preview, which is shown where forms cannot be sent); `t` the signed stamp its forms carry.
 */
export function clientPage({ title, intro, snap, comments, now, action = '', t = '', sent = '', error = '' }) {
  const lists = GROUPS.map(([id, name]) => {
    const items = snap.items.filter((i) => i.group === id);
    const more = id === 'done' && snap.moreDone > 0 ? `<li class="empty">and ${snap.moreDone} more done before these</li>` : '';
    if (!items.length && !more) return '';
    return `<h2>${name} <span>${items.length + (id === 'done' ? snap.moreDone || 0 : 0)}</span></h2>\n<ul class="${id}">${items.map((i) => `<li><div class="row"><span class="ring" aria-hidden="true"></span><div class="what"><b>${esc(i.text)}</b>${
      i.labels?.length ? `<div class="tags">${i.labels.map((l) => `<span>${esc(l)}</span>`).join('')}</div>` : ''}${
      i.body ? `<p>${esc(i.body)}</p>` : ''}${
      comments ? sayForm(action, t, i.k, i.text) : ''}</div></div></li>`).join('\n')}${more}</ul>`;
  }).join('\n');
  return doc(title, `<h1>${esc(title)}</h1>
${intro ? `<p class="intro">${esc(intro)}</p>` : ''}
<p class="when">Updated ${agoText(now - snap.at)} (${dayText(snap.at)}).</p>
${sent ? `<p class="note" role="status">${esc(sent)}</p>` : ''}${error ? `<p class="note bad" role="alert">${esc(error)}</p>` : ''}
${lists || '<p class="empty">Nothing to show yet.</p>'}
<footer>${comments ? `${sayForm(action, t, '', '')}\n` : ''}<p class="small">This page shows only what its author chose to share. It is a saved copy, not a live view.</p></footer>`);
}

/** Asked for before a page that has a passcode. */
export const passcodePage = ({ action, t, error = '' }) => doc('Passcode needed', `<h1>This page needs a passcode</h1>
<p class="small">The person who sent you the link can give it to you.</p>
${error ? `<p class="note bad" role="alert">${esc(error)}</p>` : ''}
<form method="post" action="${esc(action)}"><input type="hidden" name="t" value="${esc(t)}">
<label>Passcode<input type="password" name="passcode" maxlength="64" autocomplete="off" required autofocus></label>
<div class="acts"><button class="main">Open the page</button></div></form>`, 'center');

/** One answer for a link that never was, was switched off, has ended, or whose owner is gone: it tells them apart for nobody. */
export const gonePage = (text = 'This page is not available. Ask the person who sent you the link for a new one.') => doc('Not available', `<h1>Not available</h1><p>${esc(text)}</p>`, 'center');

/**
 * The feedback button. One file, the same for everyone; the page that loads it names its project in data-key.
 * It keeps nothing in the browser (no cookie, no storage), takes no screenshot, and sends only what its small print says.
 */
export const WIDGET = `(function(){
"use strict";
var s=document.currentScript;if(!s||window.__ghbFeedback)return;window.__ghbFeedback=1;
var key=s.getAttribute("data-key")||"";var base;try{base=new URL(s.src).origin}catch(e){return}
if(!/^[A-Za-z0-9_-]{22}$/.test(key))return;
var host=document.createElement("div");host.style.cssText="position:fixed;right:16px;bottom:16px;z-index:2147483000";
var root=host.attachShadow?host.attachShadow({mode:"open"}):host;
function el(t,a,x){var e=document.createElement(t);for(var k in a)e.setAttribute(k,a[k]);if(x)e.textContent=x;return e}
var css=el("style",{},":host{all:initial}[hidden]{display:none!important}*{box-sizing:border-box;font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}"
+"button{cursor:pointer;border-radius:8px;border:1px solid #8c8c8c;background:#fff;color:#191919;min-height:40px;padding:0 14px;font-weight:500}"
+"button.m{background:#191919;color:#fff;border-color:#191919}button:focus-visible,textarea:focus-visible{outline:2px solid #6b6b6b;outline-offset:2px}"
+".p{width:min(320px,calc(100vw - 32px));background:#fff;color:#191919;border:1px solid #d4d4d4;border-radius:12px;padding:14px;box-shadow:0 8px 30px rgba(0,0,0,.18);display:flex;flex-direction:column;gap:8px}"
+"textarea{width:100%;min-height:96px;resize:vertical;border:1px solid #8c8c8c;border-radius:8px;padding:8px 10px;color:inherit;background:#fff}"
+"label{font-weight:500}.s{font-size:12px;color:#666}.r{display:flex;gap:8px;justify-content:flex-end}.h{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}"
+"@media (prefers-color-scheme:dark){button{background:#1f1f1e;color:#ececec;border-color:#757573}button.m{background:#ececec;color:#191919;border-color:#ececec}.p{background:#1f1f1e;color:#ececec;border-color:#363635}textarea{background:#1f1f1e;border-color:#757573}.s{color:#a6a6a4}}");
var open=el("button",{type:"button","aria-haspopup":"dialog"},"Feedback");
var panel=el("div",{"class":"p",role:"dialog","aria-label":"Send feedback"});panel.hidden=true;
var lab=el("label",{"for":"t"},"What happened, or what would you like?");
var text=el("textarea",{id:"t",maxlength:"1000"});
var hp=el("div",{"class":"h","aria-hidden":"true"});var trap=el("input",{type:"text",tabindex:"-1",autocomplete:"off","aria-label":"Leave this empty"});hp.appendChild(trap);
var small=el("p",{"class":"s"},"This sends your message, this page's address (without anything after the ?) and your browser's name to the makers of this site. No cookies, no screenshot.");
var say=el("p",{"class":"s",role:"status"},"");
var row=el("div",{"class":"r"});var close=el("button",{type:"button"},"Close");var send=el("button",{type:"button","class":"m"},"Send");
row.appendChild(close);row.appendChild(send);
[lab,text,hp,small,say,row].forEach(function(n){panel.appendChild(n)});
[css,panel,open].forEach(function(n){root.appendChild(n)});
var stamp="";var busy=false;
function ask(){stamp="";fetch(base+"/fb/"+key+"/start",{credentials:"omit",referrerPolicy:"no-referrer"}).then(function(r){return r.json()}).then(function(j){stamp=j.t||""}).catch(function(){})}
function show(on){panel.hidden=!on;open.hidden=on;if(on){say.textContent="";text.focus();if(!stamp)ask()}else open.focus()}
open.addEventListener("click",function(){show(true)});close.addEventListener("click",function(){show(false)});
panel.addEventListener("keydown",function(e){if(e.key==="Escape")show(false)});
send.addEventListener("click",function(){
var v=text.value.trim();if(busy)return;if(!v){say.textContent="Write a few words first.";return}
busy=true;send.disabled=true;say.textContent="Sending";
fetch(base+"/fb/"+key,{method:"POST",credentials:"omit",referrerPolicy:"no-referrer",headers:{"Content-Type":"text/plain"},body:JSON.stringify({text:v,page:location.origin+location.pathname,hp:trap.value,t:stamp})})
.then(function(r){return r.json().catch(function(){return{}}).then(function(j){if(!r.ok)throw new Error(j.error||"");text.value="";say.textContent="Sent. Thank you.";text.focus()})})
.catch(function(e){ask();say.textContent=(e&&e.message)||"Could not send. Try again later."})
.then(function(){busy=false;send.disabled=false})});
(document.body||document.documentElement).appendChild(host);
})();
`;
