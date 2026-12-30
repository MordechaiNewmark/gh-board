// "A link to try": where a pull request's change can be opened, read from what preview services post on GitHub.
// Vercel and Render post deployments (the link is the deployment status's environment_url); Netlify posts a commit
// status whose link is the preview once it is ready; Cloudflare Pages posts check runs. Nothing here opens a link or
// asks the service anything: these are pure functions over what GitHub returned.
//
// Every link is untrusted: anyone who can post a status on the repository chooses it. Only https links to a public
// host name are kept, the host is shown beside the link, and the screen opens it in a new tab with no referrer.

const PRIVATE_HOST = /^(localhost|.*\.(localhost|local|internal|lan|home|corp|test|invalid|example)|\d{1,3}(\.\d{1,3}){3}|\[.*\])$/i;
/** Pages about a deployment (logs, dashboards), not the thing deployed. */
const DASHBOARD = /^(.*\.)?(github\.com|githubusercontent\.com|vercel\.com|app\.netlify\.com|dash\.cloudflare\.com|dashboard\.render\.com|circleci\.com|travis-ci\.com)$/i;
/** A commit status or check that comes from a preview service, by its name. */
const PREVIEW_NAME = /netlify|deploy[ /_-]?preview|\bpreview\b|cloudflare pages|\brender\b|vercel|surge|firebase hosting|amplify/i;

/** The link as it may be shown, with its host, or null. https only, a plain public host name, no sign-in part. */
export function safeLink(raw) {
  if (typeof raw !== 'string' || raw.length > 600 || /[\u0000-\u0020]/.test(raw)) return null;
  let u; try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
  const host = u.hostname.toLowerCase(); // the parser gives the ASCII form, so a look-alike name shows as xn--…
  if (!host.includes('.') || host.length > 200 || PRIVATE_HOST.test(host)) return null;
  return { url: u.href, host };
}

const clip = (s, n = 60) => String(s ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);
const isProd = (d) => d?.production_environment === true || /^prod/i.test(String(d?.environment || ''));

/**
 * @param deployments [{ environment, production_environment, statuses: [{ state, environment_url }] newest first }] of one commit
 * @param statuses    commit statuses of that commit: [{ context, state, target_url }]
 * @param runs        check runs of that commit: [{ name, status, conclusion, details_url }]
 * @param unknown     true when GitHub would not say (no permission): then "no preview service" is not claimed
 * @returns { state, links, service, production }
 *   state: 'ready' (a link to open) | 'pending' (a service is still working) | 'failed' | 'none' (no service spoke) | 'unknown'
 */
export function previewLinks({ deployments = [], statuses = [], runs = [], unknown = false } = {}) {
  const links = []; let pending = false, failed = false, service = false, production = false;
  const add = (raw, name, from, prod = false) => {
    const l = safeLink(raw);
    if (!l || DASHBOARD.test(l.host)) return false;
    if (!links.some((x) => x.url === l.url)) links.push({ ...l, name: clip(name), from, production: prod });
    return true;
  };
  for (const d of Array.isArray(deployments) ? deployments : []) {
    service = true;
    const now = (Array.isArray(d?.statuses) ? d.statuses : [])[0];
    const state = String(now?.state || 'pending');
    if (state === 'success') { if (add(now.environment_url, d.environment || 'Preview', 'deployment', isProd(d)) && isProd(d)) production = true; }
    else if (state === 'error' || state === 'failure') failed = true;
    else if (state !== 'inactive') pending = true;
  }
  for (const s of Array.isArray(statuses) ? statuses : []) {
    if (!PREVIEW_NAME.test(String(s?.context || ''))) continue;
    service = true;
    if (s.state === 'success') add(s.target_url, s.context, 'status');
    else if (s.state === 'pending') pending = true;
    else failed = true;
  }
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!PREVIEW_NAME.test(String(r?.name || ''))) continue;
    service = true;
    if (r.status !== 'completed') pending = true;
    else if (r.conclusion === 'success') add(r.details_url, r.name, 'check');
    else if (!['neutral', 'skipped'].includes(r.conclusion)) failed = true;
  }
  const state = links.length ? 'ready' : pending ? 'pending' : failed ? 'failed' : unknown && !service ? 'unknown' : 'none';
  return { state, links: links.slice(0, 3), service, production };
}

/** What to do where no preview service has spoken, in plain words. Shown as text. */
export const NO_PREVIEW = 'This repository has no preview service, so there is no link to try. To get one, connect the repository to a host that builds every pull request, such as Vercel, Netlify, Cloudflare Pages or Render. It is set up once, on their site, by whoever owns the repository.';
