import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { BanIcon, CheckIcon, CopyIcon, LinkIcon, Loader2Icon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Menu, MenuItem, MenuSeparator, MoreButton } from "@/components/menu";
import { UserAvatar } from "@/components/issue-bits";
import { api, errMsg } from "@/lib/api";
import { cn } from "@/lib/utils";
import { PaneHead, Problem, SubHead, codeBox, inlineCode } from "./bits";

type User = { id: string; email: string; status: "invited" | "active" | "disabled"; createdAt: string; lastSignInAt: string | null };
/* Someone the owner added for GitHub sign-in: known by their GitHub id, shown by the username they had when added. */
type Person = { id: number; login: string; avatar: string; addedAt: string | null; self?: boolean };
/* Someone the owner blocked: only the id and the name are kept. */
type Blocked = { id: number; login: string; blockedAt: string | null };
/* Who can join. source: "saved" is the choice made here, "default" comes from GITHUB_SIGNUP, "unreadable" means the saved choice could not be read (closed). pinned: OWNER_GITHUB_ID is set. */
type Signup = { mode: "open" | "invited"; source: "saved" | "default" | "unreadable"; default: "open" | "invited"; cap: number; storageMb?: number; pinned: boolean };
/* ready: GitHub sign-in is set up (missing: the settings it lacks). available: there is somewhere to keep the list. */
type Github = { ready: boolean; missing: string[]; owner: string; available: boolean; reason: string; people: Person[]; blocked: Blocked[]; signup: Signup };
/* github and password say which ways of signing in are switched on (LOGIN_METHODS); the rest is about email users. */
type Users = { available: boolean; reason?: string; me: { email: string } | null; users: User[]; password?: boolean; github?: Github | null };
/* A one-time link, held only in this pane: the server does not give it out a second time. */
type OneTime = { email: string; link: string; expiresAt: string; reset: boolean };
type Ask = { title: string; text: string; action: string; run: () => Promise<void>; fail?: (text: string) => void };

export const MIN_PASSWORD = 12;
/* Sign-up is open in effect: chosen (or set by GITHUB_SIGNUP), and the owner is pinned by id. */
const isOpen = (d: Users | null) => !!d?.github && d.github.signup.mode === "open" && d.github.signup.pinned;
const day = (iso: string) => { const d = new Date(iso); return d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) }); };
const moment = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const STATUS = { invited: "Invited", active: "Active", disabled: "Disabled" } as const;

/* Settings > Users, for the owner: the people who may sign in with GitHub, and, where it is switched on, those with an email and a password. */
export function UsersSection({ open }: { open: boolean }) {
  const [data, setData] = useState<Users | null>(null);
  const [failed, setFailed] = useState(""); // the list could not be loaded
  const [error, setError] = useState(""); // an action on email users failed
  const [ghError, setGhError] = useState(""); // an action on GitHub people failed
  const [name, setName] = useState("");
  const [blockName, setBlockName] = useState("");
  const [modeNote, setModeNote] = useState(""); // what changing who can join just did
  const [added, setAdded] = useState<{ login: string; already: boolean } | null>(null);
  const [addressCopied, setAddressCopied] = useState(false);
  const addedBox = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState("");
  const [email, setEmail] = useState("");
  const [link, setLink] = useState<OneTime | null>(null);
  const [copied, setCopied] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [mine, setMine] = useState<{ email: string; password: string } | null>(null); // the owner's own sign-in, while it is edited
  const linkBox = useRef<HTMLDivElement>(null);
  const id = useId();

  const load = useCallback(async () => {
    setFailed("");
    try { setData(await api<Users>("/api/users")); } catch (e) { setFailed(errMsg(e)); }
  }, []);
  useEffect(() => {
    // The link is gone once the pane is left: it is a way in, and must not sit on a screen someone comes back to.
    if (!open) { setError(""); setGhError(""); setLink(null); setCopied(false); setAsk(null); setMine(null); setEmail(""); setName(""); setBlockName(""); setModeNote(""); setAdded(null); setAddressCopied(false); return; }
    void load();
  }, [open, load]);
  useEffect(() => { if (link) linkBox.current?.focus(); }, [link]);
  useEffect(() => { if (added) addedBox.current?.focus(); }, [added]);

  const run = async (what: string, fn: () => Promise<void>, fail: (text: string) => void = setError) => {
    if (busy) return;
    setBusy(what); setError(""); setGhError("");
    try { await fn(); } catch (e) { fail(errMsg(e)); }
    setBusy("");
  };
  /* ---- GitHub people ---- */
  const address = window.location.origin;
  const addPerson = (e: FormEvent) => {
    e.preventDefault();
    void run("gh-add", async () => {
      const r = await api<{ person: Person; already: boolean }>("/api/users/github/add", { login: name.trim() });
      setData((d) => d && d.github ? { ...d, github: { ...d.github, people: [...d.github.people.filter((x) => x.id !== r.person.id), r.person] } } : d);
      setName(""); setAddressCopied(false); setAdded({ login: r.person.login, already: r.already });
    }, setGhError);
  };
  const setMode = (mode: Signup["mode"]) => {
    if (!gh || mode === gh.signup.mode && gh.signup.source === "saved") return;
    const joined = gh.people.filter((p) => p.self).length;
    void run("mode", async () => {
      const r = await api<{ signup: Signup }>("/api/users/github/signup", { mode });
      setData((d) => d && d.github ? { ...d, github: { ...d.github, signup: r.signup } } : d);
      setModeNote(mode === "open" ? "Anyone with a GitHub account can join now. They get a space of their own and see nothing of yours."
        : `Nobody new can join now. ${joined ? `The ${joined === 1 ? "person" : `${joined} people`} who already joined ${joined === 1 ? "stays" : "stay"} on the list below and can still sign in. Remove or block anyone you do not want.` : "The people on the list below can still sign in."}`);
    }, setGhError);
  };
  const joinOpen = isOpen(data);
  const removePerson = (p: Person) => setAsk({
    title: `Remove ${p.login}?`, action: "Remove", fail: setGhError,
    text: `This signs them out and deletes everything they stored on this board: their GitHub connection, provider keys and chats. It cannot be undone. ${joinOpen ? "Sign-up is open, so they can join again by signing in with GitHub, and would start empty. To keep them out, block them instead." : "They cannot sign in again unless you add them back."}`,
    run: async () => {
      await api("/api/users/github/remove", { id: p.id });
      setData((d) => d && d.github ? { ...d, github: { ...d.github, people: d.github.people.filter((x) => x.id !== p.id) } } : d);
      if (added?.login === p.login) setAdded(null);
    },
  });
  const blockPerson = (p: { id?: number; login: string }) => setAsk({
    title: `Block ${p.login}?`, action: "Block", fail: setGhError,
    text: "This ends their access at once and deletes everything they stored on this board: their GitHub connection, provider keys and chats. Only their GitHub account number and username are kept, so that they cannot join again. It cannot be undone, but you can unblock them later.",
    run: async () => {
      const r = await api<{ person: Blocked }>("/api/users/github/block", p.id ? { id: p.id } : { login: p.login });
      setData((d) => d && d.github ? { ...d, github: { ...d.github, people: d.github.people.filter((x) => x.id !== r.person.id), blocked: [...d.github.blocked.filter((x) => x.id !== r.person.id), r.person] } } : d);
      setBlockName("");
      if (added?.login === r.person.login) setAdded(null);
    },
  });
  const blockByName = (e: FormEvent) => { e.preventDefault(); const login = blockName.trim().replace(/^@/, ""); if (login) blockPerson({ login }); };
  const unblock = (b: Blocked) => run(`unblock-${b.id}`, async () => {
    await api("/api/users/github/unblock", { id: b.id });
    setData((d) => d && d.github ? { ...d, github: { ...d.github, blocked: d.github.blocked.filter((x) => x.id !== b.id) } } : d);
  }, setGhError);
  const copyAddress = async () => { try { await navigator.clipboard.writeText(address); setAddressCopied(true); } catch { setGhError("Could not copy. Select the address and copy it yourself."); } };
  /* ---- email users ---- */
  const put = (u: User) => setData((d) => d && { ...d, users: d.users.map((x) => (x.id === u.id ? u : x)) });
  const show = (l: OneTime) => { setCopied(false); setLink(l); };
  const invite = (e: FormEvent) => {
    e.preventDefault();
    void run("invite", async () => {
      const r = await api<{ user: User; link: string; expiresAt: string }>("/api/users/invite", { email: email.trim() });
      setData((d) => d && { ...d, users: [...d.users.filter((x) => x.id !== r.user.id), r.user] });
      setEmail(""); show({ email: r.user.email, link: r.link, expiresAt: r.expiresAt, reset: false });
    });
  };
  const newLink = (u: User) => run(u.id, async () => {
    const r = await api<{ link: string; expiresAt: string }>("/api/users/link", { id: u.id });
    show({ email: u.email, link: r.link, expiresAt: r.expiresAt, reset: u.status === "active" });
  });
  const disable = (u: User, disabled: boolean) => run(u.id, async () => put((await api<{ user: User }>("/api/users/disable", { id: u.id, disabled })).user));
  const remove = (u: User) => setAsk({
    title: `Remove ${u.email}?`, action: "Remove",
    text: "This signs them out and deletes their sign-in, any link you gave them, and everything they stored on this board: their GitHub accounts, provider keys and chats. It cannot be undone.",
    run: async () => { await api("/api/users/remove", { id: u.id }); setData((d) => d && { ...d, users: d.users.filter((x) => x.id !== u.id) }); if (link?.email === u.email) setLink(null); },
  });
  const copy = async () => { if (!link) return; try { await navigator.clipboard.writeText(link.link); setCopied(true); } catch { setError("Could not copy. Select the link and copy it yourself."); } };
  const saveMine = (e: FormEvent) => {
    e.preventDefault();
    if (mine) void run("mine", async () => { await api("/api/users/me", { email: mine.email.trim(), password: mine.password }); setMine(null); await load(); });
  };
  const removeMine = () => setAsk({
    title: "Remove your email sign-in?", action: "Remove", text: `You will no longer be able to sign in with ${data?.me?.email ?? "your email"} and a password. The access key keeps working.`,
    run: async () => { await api("/api/users/me/remove", {}); await load(); },
  });
  const confirm = () => { const a = ask; if (a) void run("ask", async () => { try { await a.run(); } finally { setAsk(null); } }, a.fail); };

  const people = data?.users ?? [];
  const gh = data?.github ?? null;
  const emailOn = !!data && data.password !== false;
  const count = (gh?.people.length ?? 0) + (emailOn && data?.available ? people.length : 0);
  const miss = gh?.missing ?? [];
  const full = !!gh && joinOpen && gh.people.length >= gh.signup.cap;
  return (
    <section className="flex flex-col gap-4">
      <PaneHead title="Users" status={count ? `${count} ${count === 1 ? "person" : "people"}` : undefined}>
        You are the owner and have the whole board. {joinOpen ? "Anyone with a GitHub account can join, and you can add, remove or block people here." : "Only people you add here can sign in."} Each gets a space of their own and sees nothing of yours.
      </PaneHead>

      {!data && !failed && <div role="status" aria-label="Loading users" className="flex flex-col gap-2"><Skeleton className="h-9 w-full" /><Skeleton className="h-11 w-full" /><Skeleton className="h-11 w-2/3" /></div>}
      {failed && <div className="flex flex-col items-start gap-2"><Problem text={`The users could not be loaded: ${failed}`} /><Button type="button" variant="outline" onClick={() => void load()}><RotateCcwIcon />Try again</Button></div>}
      {data && !gh && !emailOn && <p role="status" className="rounded-lg bg-muted/70 px-3 py-2 text-[13px] leading-relaxed">Neither GitHub sign-in nor email sign-in is switched on for this board, so there is nobody to add here. <code className={inlineCode}>LOGIN_METHODS</code> decides which are on.</p>}

      {gh && (
        <div className="flex flex-col gap-4">
          {!gh.ready && (
            <div role="status" className="flex flex-col gap-1.5 rounded-lg bg-muted/70 px-3 py-2.5 text-[13px] leading-relaxed [overflow-wrap:anywhere]">
              <p className="font-medium">GitHub sign-in is not set up yet, so people cannot sign in with GitHub.</p>
              <p>Missing {miss.length === 1 ? "setting" : "settings"}: {miss.map((m, i) => <span key={m}>{i > 0 && (i === miss.length - 1 ? " and " : ", ")}<code className={inlineCode}>{m}</code></span>)}.</p>
              <p className="text-muted-foreground">Create an OAuth app on GitHub (Settings, Developer settings, OAuth Apps) with the callback address <code className={inlineCode}>{address}/auth/github/callback</code>. Put its client ID and a client secret, and your own GitHub username as <code className={inlineCode}>OWNER_GITHUB_LOGIN</code>, in the settings of this board, then restart or redeploy it. Until then you sign in with the access key.</p>
            </div>
          )}
          {gh.ready && !gh.available && <p role="status" className="rounded-lg bg-muted/70 px-3 py-2 text-[13px] leading-relaxed [overflow-wrap:anywhere]">{gh.reason || "This board has nowhere to store users."}</p>}

          {gh.ready && gh.available && (
            <div className="flex flex-col gap-2">
              <SubHead>Who can join</SubHead>
              <div role="radiogroup" aria-label="Who can join" className="flex flex-col border-y">
                {([["invited", "Only people I add", "Nobody else can sign in with GitHub."], ["open", "Anyone with a GitHub account", `They join by signing in, up to ${gh.signup.cap} people${gh.signup.storageMb ? `, each keeping at most ${gh.signup.storageMb} MB of chats` : ""}. You can still add people beyond that.`]] as const).map(([mode, title, body]) => {
                  const on = gh.signup.mode === mode;
                  return (
                    <button key={mode} type="button" role="radio" aria-checked={on} disabled={!!busy || (mode === "open" && !gh.signup.pinned && !on)} onClick={() => setMode(mode)}
                      className="flex w-full items-start gap-3 border-t py-2.5 text-left outline-none transition-colors first:border-t-0 hover:bg-accent/40 focus-visible:bg-accent/60 disabled:pointer-events-none disabled:opacity-60 max-md:min-h-11">
                      <span aria-hidden className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border", on ? "border-primary" : "border-input bg-background")}>
                        {on && <span className="size-2 rounded-full bg-primary" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-2 text-[13.5px] font-medium">{title}{busy === "mode" && !on && <Loader2Icon aria-hidden className="size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none" />}</span>
                        <span className="mt-0.5 block text-[12.5px] leading-relaxed text-muted-foreground">{body}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {!gh.signup.pinned && <p className="text-[12.5px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">To open sign-up, first set <code className={inlineCode}>OWNER_GITHUB_ID</code> to your GitHub account number in the settings of this board and restart or redeploy it. With it, nobody who takes over your username can become the owner.{gh.signup.mode === "open" && " Until then nobody new can join, whatever is chosen here."}</p>}
              {gh.signup.source === "unreadable" && <Problem text="The saved choice could not be read, so nobody new can join. Choose again to save it." />}
              {gh.signup.source === "default" && gh.signup.pinned && <p className="text-[12.5px] leading-relaxed text-muted-foreground">This comes from the setting <code className={inlineCode}>GITHUB_SIGNUP</code>. A choice you make here is saved and used instead.</p>}
              {modeNote && <p role="status" className="rounded-lg bg-muted/70 px-3 py-2 text-[13px] leading-relaxed">{modeNote}</p>}
              {full && <p role="status" className="rounded-lg bg-muted/70 px-3 py-2 text-[13px] leading-relaxed">The board is full: {gh.people.length} of {gh.signup.cap} places are taken, so nobody new can join by themselves. Remove someone, raise <code className={inlineCode}>MAX_MEMBERS</code>, or add people yourself below.</p>}
            </div>
          )}

          {gh.ready && gh.available && (
            <form className="flex flex-col gap-1.5" onSubmit={addPerson}>
              <Label htmlFor={`${id}-gh`} className="text-[13px]">Add a person by GitHub username</Label>
              <div className="flex flex-wrap gap-2">
                <Input id={`${id}-gh`} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={80} placeholder="octocat" aria-describedby={`${id}-gh-how`} className="min-w-48 flex-1" value={name} onChange={(e) => setName(e.target.value)} />
                <Button type="submit" disabled={!!busy || !name.trim()}>{busy === "gh-add" && <Loader2Icon className="animate-spin" />}Add</Button>
              </div>
              <p id={`${id}-gh-how`} className="text-[12.5px] leading-relaxed text-muted-foreground">Personal accounts only, not organizations. Nothing is sent to them: you tell them the address of this board.</p>
            </form>
          )}

          {added && (
            <div ref={addedBox} tabIndex={-1} role="group" aria-label={`${added.login} can sign in`} className="flex flex-col gap-2.5 rounded-xl border p-3 outline-none">
              <p className="text-[13px] leading-relaxed [overflow-wrap:anywhere]"><b className="font-medium">{added.already ? `${added.login} was already on the list.` : `${added.login} can now sign in.`}</b> Send them the address of this board. There they choose Continue with GitHub.</p>
              <code className={cn(codeBox, "select-all")}>{address}</code>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Button type="button" variant="outline" onClick={copyAddress}>{addressCopied ? <CheckIcon className="text-success" /> : <CopyIcon />}{addressCopied ? "Copied" : "Copy address"}</Button>
                <Button type="button" variant="ghost" onClick={() => setAdded(null)}>Done</Button>
                <span role="status" className="sr-only">{addressCopied ? "Address copied" : ""}</span>
              </div>
            </div>
          )}
          {ghError && <Problem text={ghError} />}

          {gh.available && (gh.ready || gh.people.length > 0) && (
            <div className="flex flex-col gap-1">
              <SubHead>People who can sign in with GitHub</SubHead>
              <ul className="flex flex-col divide-y">
                {gh.owner && (
                  <li className="flex min-h-12 items-center gap-2.5 py-1.5">
                    <UserAvatar login={gh.owner} size={28} className="ring-0" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px]" title={gh.owner}>{gh.owner}</p>
                      <p className="text-[12.5px] text-muted-foreground">Owner, you</p>
                    </div>
                  </li>
                )}
                {gh.people.map((p) => (
                  <li key={p.id} className="flex min-h-12 items-center gap-2.5 py-1.5">
                    <UserAvatar login={p.login} src={p.avatar || undefined} size={28} className="ring-0" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px]" title={p.login}>{p.login}</p>
                      <p className="text-[12.5px] text-muted-foreground">{p.self ? (p.addedAt ? `Joined by themselves ${day(p.addedAt)}` : "Joined by themselves") : p.addedAt ? `Added by you ${day(p.addedAt)}` : "Added by you"}</p>
                    </div>
                    <Menu label={`Actions for ${p.login}`} align="end" trigger={<MoreButton label={`More for ${p.login}`} disabled={!!busy} />}>
                      <MenuItem icon={BanIcon} onSelect={() => blockPerson(p)}>Block</MenuItem>
                      <MenuSeparator />
                      <MenuItem icon={Trash2Icon} danger onSelect={() => removePerson(p)}>Remove</MenuItem>
                    </Menu>
                  </li>
                ))}
              </ul>
              {!gh.people.length && <p className="py-1 text-[13px] text-muted-foreground">{joinOpen ? "Nobody else yet. People appear here when they join, or when you add them above." : "Nobody else yet. Add a person by their GitHub username above."}</p>}
              <p className="pt-1 text-[12.5px] leading-relaxed text-muted-foreground">A person is remembered by their GitHub account, not by the name: if they rename the account they keep access, and nobody who takes the old name gets in.</p>
            </div>
          )}

          {gh.available && (gh.ready || gh.blocked.length > 0) && (
            <div className="flex flex-col gap-2 border-t pt-4">
              <SubHead>Blocked people</SubHead>
              {gh.blocked.length > 0 && (
                <ul className="flex flex-col divide-y">
                  {gh.blocked.map((b) => (
                    <li key={b.id} className="flex min-h-12 items-center gap-2.5 py-1.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] text-muted-foreground" title={b.login}>{b.login}</p>
                        <p className="text-[12.5px] text-muted-foreground">{b.blockedAt ? `Blocked ${day(b.blockedAt)}` : "Blocked"}</p>
                      </div>
                      <Button type="button" variant="ghost" size="sm" className="shrink-0 max-md:min-h-11" disabled={!!busy} aria-label={`Unblock ${b.login}`} onClick={() => void unblock(b)}>{busy === `unblock-${b.id}` && <Loader2Icon className="animate-spin" />}Unblock</Button>
                    </li>
                  ))}
                </ul>
              )}
              {gh.ready && (
                <form className="flex flex-col gap-1.5" onSubmit={blockByName}>
                  <Label htmlFor={`${id}-block`} className="text-[13px]">Block a person by GitHub username</Label>
                  <div className="flex flex-wrap gap-2">
                    <Input id={`${id}-block`} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={80} placeholder="octocat" aria-describedby={`${id}-block-how`} className="min-w-48 flex-1" value={blockName} onChange={(e) => setBlockName(e.target.value)} />
                    <Button type="submit" variant="outline" disabled={!!busy || !blockName.trim()}>Block</Button>
                  </div>
                  <p id={`${id}-block-how`} className="text-[12.5px] leading-relaxed text-muted-foreground">A blocked person cannot sign in or join, and what they stored here is deleted. Unblocking lets them join or be added again; it brings nothing back.</p>
                </form>
              )}
            </div>
          )}
        </div>
      )}

      {emailOn && gh && <div className="flex flex-col gap-1 border-t pt-4"><h4 className="text-[13.5px] font-semibold">Email and password</h4><p className="text-[13px] leading-relaxed text-muted-foreground">People without a GitHub account can sign in with an email and a password you set up for them.</p></div>}
      {data && emailOn && !data.available && <p role="status" className="rounded-lg bg-muted/70 px-3 py-2 text-[13px] leading-relaxed [overflow-wrap:anywhere]">{data.reason || "This board has nowhere to store users."}</p>}

      {emailOn && data?.available && (
        <>
          <form className="flex flex-col gap-1.5" onSubmit={invite}>
            <Label htmlFor={`${id}-email`} className="text-[13px]">{gh ? "Add a person by email" : "Add a person"}</Label>
            <div className="flex flex-wrap gap-2">
              <Input id={`${id}-email`} type="email" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={254} placeholder="name@example.com" aria-describedby={`${id}-how`} className="min-w-48 flex-1" value={email} onChange={(e) => setEmail(e.target.value)} />
              <Button type="submit" disabled={!!busy || !email.trim()}>{busy === "invite" && <Loader2Icon className="animate-spin" />}Add</Button>
            </div>
            <p id={`${id}-how`} className="text-[12.5px] text-muted-foreground">No email is sent. You get a link to give them, and they choose their own password with it.</p>
          </form>

          {link && (
            <div ref={linkBox} tabIndex={-1} role="group" aria-label={`One-time link for ${link.email}`} className="flex flex-col gap-2.5 rounded-xl border p-3 outline-none">
              <p className="text-[13px] leading-relaxed [overflow-wrap:anywhere]"><b className="font-medium">Send this link to {link.email} yourself.</b> {link.reset ? "It lets them choose a new password. Their present password works until they use it." : "It lets them choose a password and sign in."}</p>
              <code className={cn(codeBox, "select-all")}>{link.link}</code>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Button type="button" variant="outline" onClick={copy}>{copied ? <CheckIcon className="text-success" /> : <CopyIcon />}{copied ? "Copied" : "Copy link"}</Button>
                <Button type="button" variant="ghost" onClick={() => setLink(null)}>Done</Button>
                <span role="status" className="sr-only">{copied ? "Link copied" : ""}</span>
              </div>
              <p className="text-[12.5px] leading-relaxed text-muted-foreground">This link is shown only once, so copy it before you leave this page. It works one time, until {moment(link.expiresAt)}. Anyone who has it can sign in as them, and a newer link replaces it.</p>
            </div>
          )}
          {error && <Problem text={error} />}

          <div className="flex flex-col gap-1">
            <SubHead>People</SubHead>
            {!people.length ? <p className="py-1 text-[13px] text-muted-foreground">Nobody yet. Add a person by their email above.</p> : (
              <ul className="flex flex-col divide-y">
                {people.map((u) => (
                  <li key={u.id} className="flex min-h-12 items-center gap-2 py-1.5">
                    <div className="min-w-0 flex-1">
                      <p className={cn("truncate text-[13.5px]", u.status === "disabled" && "text-muted-foreground")} title={u.email}>{u.email}</p>
                      <p className="text-[12.5px] text-muted-foreground">{STATUS[u.status]}<span aria-hidden> · </span><span className="sr-only">, </span>{u.lastSignInAt ? `last sign-in ${day(u.lastSignInAt)}` : u.status === "invited" ? `added ${day(u.createdAt)}, has not chosen a password` : "has not signed in"}</p>
                    </div>
                    {busy === u.id && <Loader2Icon aria-label="Working" className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />}
                    <Menu label={`Actions for ${u.email}`} align="end" trigger={<MoreButton label={`More for ${u.email}`} disabled={!!busy} />}>
                      <MenuItem icon={LinkIcon} onSelect={() => void newLink(u)}>{u.status === "active" ? "Reset password link" : "New link"}</MenuItem>
                      {u.status === "disabled" ? <MenuItem icon={CheckIcon} onSelect={() => void disable(u, false)}>Enable</MenuItem> : <MenuItem icon={BanIcon} onSelect={() => void disable(u, true)}>Disable</MenuItem>}
                      <MenuSeparator />
                      <MenuItem icon={Trash2Icon} danger onSelect={() => remove(u)}>Remove</MenuItem>
                    </Menu>
                  </li>
                ))}
              </ul>
            )}
            <p className="pt-1 text-[12.5px] leading-relaxed text-muted-foreground">Disabling signs a person out at once and keeps what they stored.</p>
          </div>

          <div className="flex flex-col gap-2 border-t pt-4">
            <SubHead>Your own email sign-in</SubHead>
            {mine ? (
              <form className="flex flex-col gap-3" onSubmit={saveMine}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5"><Label htmlFor={`${id}-my-email`} className="text-[13px]">Email</Label><Input id={`${id}-my-email`} type="email" name="email" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={254} required value={mine.email} onChange={(e) => setMine({ ...mine, email: e.target.value })} /></div>
                  <div className="flex flex-col gap-1.5"><Label htmlFor={`${id}-my-password`} className="text-[13px]">{data.me ? "New password" : "Password"}</Label><Input id={`${id}-my-password`} type="password" name="password" autoComplete="new-password" minLength={MIN_PASSWORD} maxLength={200} required aria-describedby={`${id}-rule`} value={mine.password} onChange={(e) => setMine({ ...mine, password: e.target.value })} /></div>
                </div>
                <p id={`${id}-rule`} className="text-[12.5px] text-muted-foreground">At least {MIN_PASSWORD} characters. It signs you in as the owner, so make it one you use nowhere else.</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={!!busy || !mine.email.trim() || mine.password.length < MIN_PASSWORD}>{busy === "mine" && <Loader2Icon className="animate-spin" />}Save</Button>
                  <Button type="button" variant="ghost" disabled={!!busy} onClick={() => setMine(null)}>Cancel</Button>
                </div>
              </form>
            ) : data.me ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <p className="min-w-0 flex-1 basis-56 text-[13px] [overflow-wrap:anywhere]">You can sign in as the owner with <b className="font-medium">{data.me.email}</b> and your password.</p>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" disabled={!!busy} onClick={() => setMine({ email: data.me!.email, password: "" })}>Change</Button>
                  <Button type="button" variant="ghost" disabled={!!busy} onClick={removeMine}>Remove</Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <p className="min-w-0 flex-1 basis-56 text-[13px] text-muted-foreground">Not set. With an email and a password you can sign in as the owner without the access key.</p>
                <Button type="button" variant="outline" disabled={!!busy} onClick={() => setMine({ email: "", password: "" })}>Set up</Button>
              </div>
            )}
          </div>
        </>
      )}

      <Dialog open={!!ask} onOpenChange={(o) => { if (!o && busy !== "ask") setAsk(null); }}>
        <DialogContent className="gap-4 sm:max-w-md">
          <DialogHeader className="min-w-0">
            <DialogTitle className="[overflow-wrap:anywhere]">{ask?.title}</DialogTitle>
            <DialogDescription className="leading-relaxed">{ask?.text}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy === "ask"} onClick={() => setAsk(null)}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={busy === "ask"} onClick={confirm}>{busy === "ask" && <Loader2Icon className="animate-spin" />}{ask?.action}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
