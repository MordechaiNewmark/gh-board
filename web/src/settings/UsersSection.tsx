import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { BanIcon, CheckIcon, CopyIcon, LinkIcon, Loader2Icon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Menu, MenuItem, MenuSeparator, MoreButton } from "@/components/menu";
import { api, errMsg } from "@/lib/api";
import { cn } from "@/lib/utils";
import { PaneHead, Problem, SubHead, codeBox } from "./bits";

type User = { id: string; email: string; status: "invited" | "active" | "disabled"; createdAt: string; lastSignInAt: string | null };
type Users = { available: boolean; reason?: string; me: { email: string } | null; users: User[] };
/* A one-time link, held only in this pane: the server does not give it out a second time. */
type OneTime = { email: string; link: string; expiresAt: string; reset: boolean };
type Ask = { title: string; text: string; action: string; run: () => Promise<void> };

export const MIN_PASSWORD = 12;
const day = (iso: string) => { const d = new Date(iso); return d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) }); };
const moment = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const STATUS = { invited: "Invited", active: "Active", disabled: "Disabled" } as const;

/* Settings > Users, for the owner: the people who sign in with an email and a password. */
export function UsersSection({ open }: { open: boolean }) {
  const [data, setData] = useState<Users | null>(null);
  const [failed, setFailed] = useState(""); // the list could not be loaded
  const [error, setError] = useState(""); // an action failed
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
    if (!open) { setError(""); setLink(null); setCopied(false); setAsk(null); setMine(null); setEmail(""); return; }
    void load();
  }, [open, load]);
  useEffect(() => { if (link) linkBox.current?.focus(); }, [link]);

  const run = async (name: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(name); setError("");
    try { await fn(); } catch (e) { setError(errMsg(e)); }
    setBusy("");
  };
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
  const confirm = () => { const a = ask; if (a) void run("ask", async () => { try { await a.run(); } finally { setAsk(null); } }); };

  const people = data?.users ?? [];
  return (
    <section className="flex flex-col gap-4">
      <PaneHead title="Users" status={data?.available && people.length ? `${people.length} ${people.length === 1 ? "person" : "people"}` : undefined}>
        You are the owner and have the whole board. A user signs in with an email and a password, gets a space of their own, and sees nothing of yours.
      </PaneHead>

      {!data && !failed && <div role="status" aria-label="Loading users" className="flex flex-col gap-2"><Skeleton className="h-9 w-full" /><Skeleton className="h-11 w-full" /><Skeleton className="h-11 w-2/3" /></div>}
      {failed && <div className="flex flex-col items-start gap-2"><Problem text={`The users could not be loaded: ${failed}`} /><Button type="button" variant="outline" onClick={() => void load()}><RotateCcwIcon />Try again</Button></div>}
      {data && !data.available && <p role="status" className="rounded-lg bg-muted/70 px-3 py-2 text-[13px] leading-relaxed [overflow-wrap:anywhere]">{data.reason || "This board has nowhere to store users."}</p>}

      {data?.available && (
        <>
          <form className="flex flex-col gap-1.5" onSubmit={invite}>
            <Label htmlFor={`${id}-email`} className="text-[13px]">Add a person</Label>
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
            <p className="pt-1 text-[12.5px] leading-relaxed text-muted-foreground">Disabling signs a person out at once and keeps what they stored. People who come in with Google or GitHub are not in this list.</p>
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
