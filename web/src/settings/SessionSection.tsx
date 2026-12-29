import { useEffect, useId, useState, type FormEvent } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errMsg } from "@/lib/api";
import { PaneHead, Problem, SubHead } from "./bits";
import { MIN_PASSWORD } from "./UsersSection";

type Session = { signedIn: boolean; idleHours: number; maxDays: number };

/* Settings > Sign-in session. Renders nothing where no sign-in is needed (the board on this computer). */
export function SessionSection({ open, passwordEmail }: { open: boolean; passwordEmail?: string }) {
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
    try { await api(`/api/session/${name}`, {}); window.location.assign("/"); }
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
