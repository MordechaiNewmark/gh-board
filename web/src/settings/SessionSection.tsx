import { useEffect, useId, useState, type FormEvent } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errMsg } from "@/lib/api";
import { forgetPerson } from "@/lib/person";
import { PaneHead, Problem, SubHead } from "./bits";
import { MIN_PASSWORD } from "./UsersSection";

type Session = { signedIn: boolean; idleHours: number; maxDays: number };

/* Settings > Sign-in session. Renders nothing where no sign-in is needed (the board on this computer). */
export function SessionSection({ open, passwordEmail, member }: { open: boolean; passwordEmail?: string; member?: boolean }) {
  const [s, setS] = useState<Session | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) { setError(""); return; }
    let live = true;
    api<Session>("/api/session").then((r) => { if (live) setS(r); }).catch(() => {});
    return () => { live = false; };
  }, [open]);

  const out = async (name: "logout" | "logout-all") => {
    if (busy) return;
    setBusy(name); setError("");
    try { await api(`/api/session/${name}`, {}); forgetPerson(); window.location.assign("/"); }
    catch (e) { setError(errMsg(e)); setBusy(""); }
  };

  if (!s?.signedIn) return null;
  return (
    <section className="flex flex-col gap-4">
      <PaneHead title="Sign-in session">{passwordEmail ? <>You are signed in as <span className="text-foreground [overflow-wrap:anywhere]">{passwordEmail}</span>. </> : null}This session ends after {s.idleHours} hours without use, and {s.maxDays} days after you signed in.</PaneHead>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={!!busy} onClick={() => out("logout")}>{busy === "logout" && <Loader2Icon className="animate-spin" />}Sign out</Button>
        <Button type="button" variant="ghost" disabled={!!busy} onClick={() => out("logout-all")}>{busy === "logout-all" && <Loader2Icon className="animate-spin" />}Sign out everywhere</Button>
      </div>
      {error && <Problem text={error} />}
      {passwordEmail && <ChangePassword open={open} email={passwordEmail} />}
      {member && <DeleteAccount open={open} />}
    </section>
  );
}

/* For someone who signs in with an email and a password. The email is in the form so a password manager updates the right entry. */
function ChangePassword({ open, email }: { open: boolean; email: string }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const id = useId();
  useEffect(() => { if (!open) { setCurrent(""); setNext(""); setError(""); setDone(false); } }, [open]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(""); setDone(false);
    try { await api("/api/account/password", { current, password: next }); setCurrent(""); setNext(""); setDone(true); }
    catch (err) { setError(errMsg(err)); }
    setBusy(false);
  };
  return (
    <form className="flex flex-col gap-3 border-t pt-4" onSubmit={save}>
      <SubHead>Change password</SubHead>
      <input type="email" name="email" autoComplete="username" value={email} readOnly hidden />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5"><Label htmlFor={`${id}-current`} className="text-[13px]">Current password</Label><Input id={`${id}-current`} type="password" name="current" autoComplete="current-password" maxLength={200} required value={current} onChange={(e) => setCurrent(e.target.value)} /></div>
        <div className="flex flex-col gap-1.5"><Label htmlFor={`${id}-new`} className="text-[13px]">New password</Label><Input id={`${id}-new`} type="password" name="password" autoComplete="new-password" minLength={MIN_PASSWORD} maxLength={200} required aria-describedby={`${id}-rule`} value={next} onChange={(e) => setNext(e.target.value)} /></div>
      </div>
      <p id={`${id}-rule`} className="text-[12.5px] text-muted-foreground">At least {MIN_PASSWORD} characters. Changing it signs you out everywhere else and keeps you signed in here.</p>
      <div><Button type="submit" disabled={busy || !current || next.length < MIN_PASSWORD}>{busy && <Loader2Icon className="animate-spin" />}Change password</Button></div>
      {error && <Problem text={error} />}
      {done && <p role="status" className="text-[13px] text-success">Password changed. Your other sessions were signed out.</p>}
    </form>
  );
}

type Account = { member: boolean; name?: string; kind?: "github" | "google" | "password"; rejoin?: boolean; hosted?: boolean };

/* For a member: delete everything the board holds about them, after they type their own name. The owner has no such button. */
function DeleteAccount({ open }: { open: boolean }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  useEffect(() => {
    if (!open) { setAsking(false); setTyped(""); setError(""); return; }
    let live = true;
    api<Account>("/api/account").then((r) => { if (live) setAccount(r); }).catch(() => {});
    return () => { live = false; };
  }, [open]);
  if (!account?.member || !account.name) return null;
  const name = account.name;
  const match = typed.trim().toLowerCase() === name.toLowerCase();
  const remove = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !match) return;
    setBusy(true); setError("");
    try { await api("/api/account/delete", { confirm: typed.trim() }); forgetPerson(); window.location.assign("/"); }
    catch (err) { setError(`${errMsg(err)} Nothing you still see here was kept from you: try again to finish.`); setBusy(false); }
  };
  const after = account.kind === "github"
    ? account.rejoin ? "You can join again later by signing in with GitHub. You would start empty." : "To come back you would have to ask the owner of this board to add you again."
    : account.kind === "google" ? "You can sign in again later with Google. You would start empty." : "To come back you would have to ask the owner of this board for a new link.";
  return (
    <div className="flex flex-col gap-2 border-t pt-4">
      <SubHead>Delete my account</SubHead>
      <p className="text-[13px] leading-relaxed text-muted-foreground">Deletes everything this board holds about you and signs you out. Your repositories and issues on GitHub are not touched. <a className="underline underline-offset-2" href="/privacy" target="_blank" rel="noopener">What this board stores</a></p>
      <div><Button type="button" variant="outline" className="text-destructive hover:text-destructive" onClick={() => { setTyped(""); setError(""); setAsking(true); }}>Delete my account…</Button></div>
      <Dialog open={asking} onOpenChange={(o) => { if (!o && !busy) setAsking(false); }}>
        <DialogContent className="gap-4 sm:max-w-md">
          <form className="flex flex-col gap-4" onSubmit={remove}>
            <DialogHeader className="min-w-0">
              <DialogTitle>Delete your account?</DialogTitle>
              <DialogDescription asChild>
                <div className="flex flex-col gap-2 text-[13px] leading-relaxed text-muted-foreground">
                  <p>This deletes, for good:</p>
                  <ul className="list-disc pl-5">
                    <li>your saved AI keys</li>
                    <li>your GitHub connection here{account.kind === "github" ? ". The board also asks GitHub to cancel the access you gave it" : ""}</li>
                    <li>all your chats</li>
                    {account.hosted && <li>the connection to your computer</li>}
                    <li>your sign-in on every device, and your place on this board</li>
                  </ul>
                  <p>It cannot be undone. {after}</p>
                </div>
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-confirm`} className="text-[13px] [overflow-wrap:anywhere]">Type <b className="font-semibold">{name}</b> to confirm</Label>
              <Input id={`${id}-confirm`} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={320} value={typed} onChange={(e) => setTyped(e.target.value)} />
            </div>
            {error && <Problem text={error} />}
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setAsking(false)}>Cancel</Button>
              <Button type="submit" variant="destructive" disabled={busy || !match}>{busy && <Loader2Icon className="animate-spin" />}Delete my account</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
