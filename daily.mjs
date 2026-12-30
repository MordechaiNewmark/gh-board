// Where the morning brief (brief.mjs), web push (push.mjs) and "What's new" (whatsnew.mjs) meet the server: their
// routes, the scheduled run, and what is cleared when a person leaves. server.mjs hands over what it already has
// (`ctx`) and mounts what this returns; nothing here keeps a credential, and every store is the asking person's own.
import { timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { createBrief, fileBrief, vaultBrief, fileRegistry, vaultRegistry, runDue } from './brief.mjs';
import { extraHosts, fileKeys, vaultKeys } from './push.mjs';
import { createWhatsNew, fileUpdates, vaultUpdates } from './whatsnew.mjs';
import { pickRepos } from './loop/inbox.mjs';

/** The daily run in vercel.json: once a day at this UTC hour, as the free plan allows (it comes some time within the hour).
    11:00 UTC is early morning in the Americas and midday in Europe; a test holds this and vercel.json together. */
export const CRON_UTC_HOUR = 11;

/** What every member may call of this. Listed in MEMBER_ROUTES (users.mjs). */
export const DAILY_MEMBER_ROUTES = [
  'GET /api/brief', 'POST /api/brief/seen', 'GET /api/brief/settings', 'POST /api/brief/settings', 'POST /api/brief/device', 'POST /api/brief/device/remove', 'POST /api/brief/test',
  'GET /api/whatsnew', 'POST /api/whatsnew/plain', 'POST /api/whatsnew/draft', 'POST /api/whatsnew/save', 'POST /api/whatsnew/release',
];

/**
 * @param ctx.hosted, ctx.vault, ctx.dataDir, ctx.env
 * @param ctx.scope, ctx.currentMember, ctx.chatOwner   tenancy: whose request this is
 * @param ctx.users, ctx.accounts, ctx.loopApi, ctx.inbox, ctx.inboxPrefs, ctx.recentRepos, ctx.checkRepo
 * @param ctx.stillHere, ctx.forgetData, ctx.isMemberId, ctx.useStored   as server.mjs has them
 * @param ctx.notifier   the owner's notify.mjs channel
 * @param ctx.complete   ({ provider, model, system, prompt, repo }) => text, through the person's own provider and limits
 */
export function mountDaily(ctx) {
  const { hosted, vault, dataDir, env = process.env, scope, currentMember, chatOwner, users, checkRepo } = ctx;
  const q = (url, k) => url.searchParams.get(k);

  // The secret a scheduled call must carry. Without one (16+ characters) the route does not exist.
  const cronSecret = String(env.CRON_SECRET || '').trim();
  delete env.CRON_SECRET; // no child process gets it
  const cronOn = cronSecret.length >= 16;
  const hourly = /^hourly$/i.test(String(env.BRIEF_CRON || '').trim());
  const cronHour = /^([01]?\d|2[0-3])$/.test(String(env.BRIEF_CRON_UTC_HOUR || '').trim()) ? Number(env.BRIEF_CRON_UTC_HOUR) : CRON_UTC_HOUR;
  const schedule = () => (hosted ? { kind: !cronOn ? 'off' : hourly ? 'hourly' : 'daily', utcHour: cronHour } : { kind: 'timer', utcHour: 0 });

  const keys = hosted ? vaultKeys(vault, env) : fileKeys(join(dataDir, '.push-keys.json'));
  const extra = extraHosts(env, hosted);
  // Who is sending, as the push services ask: an address of the owner's choosing, else this board's own.
  let seenHost = '';
  const contact = () => {
    const given = String(env.PUSH_CONTACT || '').trim();
    if (/^(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https:\/\/[^\s]+)$/.test(given)) return given;
    const host = String(env.VERCEL_PROJECT_PRODUCTION_URL || seenHost || '').trim();
    return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ? `https://${host}` : 'mailto:gh-board@localhost.localdomain';
  };

  /* ---- each person's own stores ---- */
  const sent = new Map(); let ownerBrief = null; let ownerUpdates = null;
  const briefStore = () => {
    const m = currentMember();
    if (hosted) return vaultBrief(vault, m?.id);
    if (m) return (m.brief ||= fileBrief(join(m.dir, '.brief.json'), sent));
    return (ownerBrief ||= fileBrief(join(dataDir, '.brief.json'), sent));
  };
  const updates = () => {
    const m = currentMember();
    if (hosted) return vaultUpdates(vault, m?.id);
    if (m) return (m.updates ||= fileUpdates(join(m.dir, '.whatsnew.json')));
    return (ownerUpdates ||= fileUpdates(join(dataDir, '.whatsnew.json')));
  };
  const memberId = (text) => (/^[1-9]\d{0,15}$/.test(String(text)) ? Number(text) : String(text));
  /** The saved updates of a person named by id, for a page that has no request of theirs. '' is the owner. */
  const updatesOf = (person) => {
    if (!person) return hosted ? vaultUpdates(vault) : (ownerUpdates ||= fileUpdates(join(dataDir, '.whatsnew.json')));
    const id = memberId(person);
    if (!ctx.isMemberId(id)) throw new Error('That is not one of the people added here.');
    return hosted ? vaultUpdates(vault, id) : fileUpdates(join(users.member({ id, login: '' }).dir, '.whatsnew.json'));
  };
  const registry = hosted ? vaultRegistry(vault) : fileRegistry(join(dataDir, '.brief-people.json'));

  const closed = async (repo, since, pages = 1) => {
    const { gh, paged } = await ctx.accounts.forRepo(checkRepo(repo));
    const path = `/repos/${repo}/issues?state=closed&since=${encodeURIComponent(since)}&sort=updated&direction=desc`;
    return pages > 1 ? paged(path, pages) : gh(`${path}&per_page=100`);
  };
  const brief = createBrief({
    person: chatOwner, store: briefStore, registry, schedule, keys, contact, extraHosts: () => extra, closed,
    login: () => String(scope.getStore()?.user?.login || ''),
    repos: async ({ current = '' } = {}) => pickRepos({ pins: (await ctx.inboxPrefs().get()).pins, current, recent: await ctx.recentRepos() }),
    inbox: (repos) => ctx.inbox.gather(chatOwner(), repos, { snapshot: (repo, o) => ctx.loopApi.snapshot(repo, o) }),
    // The ntfy channel is the owner's, on their own computer.
    ntfy: () => (!hosted && !currentMember() ? (title, text) => ctx.notifier.say(title, text) : null),
  });
  const whatsNew = createWhatsNew({
    store: updates, storeOf: updatesOf, closed, complete: ctx.complete,
    release: async (repo, { tag, name, body }) => (await ctx.accounts.forRepo(checkRepo(repo))).gh(`/repos/${repo}/releases`, { method: 'POST', body: { tag_name: tag, name, body, draft: true } }),
  });

  /** What one member kept here (they were removed, blocked or left). Never the owner's. */
  async function forget(id) {
    await registry.remove(String(id));
    if (hosted && vault.configured) { await vaultBrief(vault, id).clear(); await vaultUpdates(vault, id).clear(); }
  }
  /** A read that may have written (today's brief is kept): if the member was removed meanwhile, what it wrote goes too. */
  const late = async (out) => {
    const m = currentMember();
    try { if (m && !(await ctx.stillHere(m))) await ctx.forgetData(m.id); } catch { /* the next sweep or removal takes it */ }
    return out;
  };

  /* ---- the scheduled run: everyone who asked, each inside their own scope and with their own token ---- */
  async function each(p) {
    let member = null; let user = null;
    if (p.id !== 'owner') {
      const id = memberId(p.id);
      user = { id, login: p.login };
      // Removed, blocked or gone: nothing is read for them, and what they kept here goes.
      if (!ctx.isMemberId(id) || users.isOwner(user) || users.isBlocked(user) || !(await ctx.stillHere(user))) { await forget(id); return 'gone'; }
      member = users.member(user);
    }
    return scope.run({ member, user, signedIn: true }, async () => {
      if (hosted) await ctx.useStored();
      const r = await brief.sendDue();
      if (r === 'off') await registry.remove(p.id);
      if (member && !(await ctx.stillHere(member))) { await ctx.forgetData(member.id); return 'gone'; }
      return r;
    });
  }
  let running = null;
  /** One run at a time in this process; a second call while one runs gets the same answer. Counts only: nobody is named. */
  const run = (opts = {}) => (running ||= runDue({ registry, each, ...opts }).finally(() => { running = null; }));

  /** GET /api/cron/brief, called by the platform's scheduler with the secret. Off without one. */
  async function cron(req, res, json) {
    if (!cronOn) return json(res, 404, { error: 'not found' });
    const given = Buffer.from(String(req.headers.authorization || '')); const want = Buffer.from(`Bearer ${cronSecret}`);
    if (given.length !== want.length || !timingSafeEqual(given, want)) return json(res, 401, { error: 'Not allowed.' });
    seenHost = String(req.headers.host || '');
    try { return json(res, 200, await run()); }
    catch { return json(res, 500, { error: 'The run could not be made.' }); }
  }
  /** On your own computer there is no scheduler: the running server looks every few minutes. */
  function start() {
    if (hosted) return null;
    const every = Math.max(5, Number(env.BRIEF_TIMER_SECONDS) || 300) * 1000;
    const timer = setInterval(() => { void run().catch(() => {}); }, every);
    timer.unref?.();
    return timer;
  }

  const repoOf = (b) => ({ ...b, repo: checkRepo(b?.repo) });
  const routes = {
    'GET /api/brief': async (u, b, req) => { seenHost = String(req?.headers?.host || seenHost); return late(await brief.today({ current: q(u, 'repo') ? checkRepo(q(u, 'repo')) : '', tz: q(u, 'tz') || '', fresh: !!q(u, 'fresh') })); },
    'POST /api/brief/seen': (u, b) => brief.seen(b),
    'GET /api/brief/settings': () => brief.view(),
    'POST /api/brief/settings': (u, b) => brief.update(b),
    'POST /api/brief/device': (u, b) => brief.addDevice(b),
    'POST /api/brief/device/remove': (u, b) => brief.removeDevice(b),
    'POST /api/brief/test': (u, b, req) => { seenHost = String(req?.headers?.host || seenHost); return brief.test(b); },
    'GET /api/whatsnew': (u) => whatsNew.list({ repo: checkRepo(q(u, 'repo')), from: q(u, 'from') || '', to: q(u, 'to') || '' }),
    'POST /api/whatsnew/plain': (u, b) => whatsNew.plain(repoOf(b)),
    'POST /api/whatsnew/draft': (u, b) => whatsNew.draft(repoOf(b)),
    'POST /api/whatsnew/save': (u, b) => whatsNew.save(repoOf(b)),
    'POST /api/whatsnew/release': (u, b) => whatsNew.release(repoOf(b)),
  };
  return { routes, cron, run, start, forget, brief, whatsNew, registry };
}
