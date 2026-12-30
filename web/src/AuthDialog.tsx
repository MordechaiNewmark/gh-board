import { useEffect, useRef, useState } from "react";
import { KeyRoundIcon, Loader2Icon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { GithubIcon, Menu, MenuItem, UserAvatar } from "@/components/issue-bits";
import { api, errMsg, type Account, type Auth } from "@/lib/api";

type Props = { open: boolean; auth: Auth; onOpenChange: (open: boolean) => void; onChanged: () => void };
type Checked = Pick<Auth, "accounts" | "hidden" | "notices">;

/** Account manager: every connected GitHub account, per-account actions, and "Add account". */
export function AuthDialog({ open, auth, onOpenChange, onChanged }: Props) {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");
  const [adding, setAdding] = useState(false);
  const [replacing, setReplacing] = useState(""); // the login whose expired token is being replaced
  const tokenRef = useRef<HTMLInputElement>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [code, setCode] = useState<{ user_code: string; verification_uri: string } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const stop = () => { window.clearInterval(timer.current); timer.current = undefined; };

  // Opening the dialog re-validates every token, so a revoked one shows up as "Needs attention" right away.
  useEffect(() => {
    if (!open) { stop(); setCode(null); setError(""); setNote(""); setToken(""); setBusy(""); setAdding(false); setReplacing(""); setChecked(null); return stop; }
    let live = true;
    api<Checked>("/api/auth/accounts?check=1").then((c) => { if (live) setChecked(c); }).catch(() => {});
    return () => { live = false; stop(); };
  }, [open]);
  // Anything newer from the app (after add / remove / default) replaces the snapshot taken on open.
  useEffect(() => { setChecked(null); }, [auth]);

  const accounts: Account[] = checked?.accounts ?? auth.accounts ?? [];
  const hidden = checked?.hidden ?? auth.hidden ?? [];
  const notices = checked?.notices ?? auth.notices ?? [];
  const none = accounts.length === 0;
  const showAdd = adding || none || !!replacing;

  const act = async (key: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(key); setError(""); setNote("");
    try { await fn(); } catch (e) { setError(errMsg(e)); }
    setBusy("");
  };
  const connect = () => act("add", async () => {
    if (!token.trim()) return;
    const r = await api<Auth & { added?: { login: string; updated: boolean } }>("/api/auth/token", { token });
    const other = !!replacing && !!r.added && r.added.login.toLowerCase() !== replacing.toLowerCase();
    setToken(""); setAdding(false); setReplacing("");
    setNote(other ? `That token belongs to @${r.added!.login}, so it was ${r.added!.updated ? "updated" : "connected"}. @${replacing} still needs a new token.`
      : r.added ? (r.added.updated ? `Updated the token for @${r.added.login}.` : `Connected @${r.added.login}.`) : "Connected.");
    onChanged();
    if (none) onOpenChange(false);
  });
  const disconnect = (login: string) => act(`out:${login}`, async () => { await api("/api/auth/logout", { login }); setNote(`Disconnected @${login}. Its repositories were removed from the list.`); onChanged(); });
  const makeDefault = (login: string) => act(`def:${login}`, async () => { await api("/api/auth/default", { login }); onChanged(); });
  const reconnect = (login: string) => act(`re:${login}`, async () => { await api("/api/auth/reconnect", { login }); onChanged(); });
  const signIn = () => act("device", async () => {
    setCode(await api("/api/auth/device", {}));
    stop();
    timer.current = window.setInterval(async () => {
      const s = await api<Auth>("/api/auth/status").catch(() => null);
      if (s?.device?.status === "done") { stop(); setCode(null); setAdding(false); setNote(`Connected @${s.device.login ?? "account"}.`); onChanged(); if (none) onOpenChange(false); }
      else if (s?.device?.status === "error") { stop(); setCode(null); setError(s.device.error || "Sign-in failed."); }
    }, 3000);
  });

  const startReplace = (login: string) => { setError(""); setNote(""); setToken(""); setAdding(false); setReplacing(login); };
  const cancelAdd = () => { setAdding(false); setReplacing(""); setToken(""); setError(""); };
  // The token field is where a replacement starts: bring it into view and put the cursor in it.
  useEffect(() => {
    if (!replacing) return;
    const t = window.setTimeout(() => { tokenRef.current?.scrollIntoView({ block: "nearest" }); tokenRef.current?.focus(); }, 30);
    return () => window.clearTimeout(t);
  }, [replacing]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="scroll-thin max-h-[92dvh] gap-4 overflow-y-auto sm:max-w-[30rem]">
        <DialogHeader>
          <DialogTitle>GitHub accounts</DialogTitle>
          <DialogDescription>Connect every identity you use. Each repository is read and updated with the account that can access it.</DialogDescription>
        </DialogHeader>

        {none ? (
          <div className="flex items-center gap-3 border-y py-3">
            <span className="flex size-8 items-center justify-center rounded-full bg-secondary text-muted-foreground"><GithubIcon className="size-4" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-[13.5px] font-medium">Not connected</p>
              <p className="text-[12.5px] text-muted-foreground">{notices[0] || auth.error || "Sign in or paste a token below."}</p>
            </div>
          </div>
        ) : (
          <ul aria-label="Connected accounts" className="divide-y border-y">
            {accounts.map((a) => {
              const expired = a.status === "attention";
              const chosen = a.source === "app"; // signed in through the board's GitHub App: there is no token to paste, only signing in again
              return (
                <li key={a.login} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
                  <UserAvatar login={a.login} src={a.avatar || undefined} size={28} className="ring-0" />
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="flex items-baseline gap-1.5 text-[13.5px] font-medium">
                      <span className="truncate">{a.login}</span>
                      {a.default && accounts.length > 1 && <span className="shrink-0 text-[12px] font-normal text-muted-foreground">Default</span>}
                    </p>
                    {expired
                      ? <p role="status" className="flex items-start gap-1 text-[12.5px] text-amber-800 dark:text-amber-300"><TriangleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0" /><span>{chosen ? "GitHub access has ended. Sign out, then sign in with GitHub again." : <>{a.error || "Token rejected."} It needs a new token.</>}</span></p>
                      : <p className="truncate text-[12.5px] text-muted-foreground">Connected via {a.sourceLabel}</p>}
                  </div>
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    {expired && !chosen && <Button variant={replacing === a.login ? "ghost" : "default"} size="sm" disabled={!!busy} aria-label={`Replace token for ${a.login}`} onClick={() => startReplace(a.login)}><KeyRoundIcon />Replace token</Button>}
                    {busy === `out:${a.login}` || busy === `def:${a.login}` ? <Loader2Icon aria-label="Working" className="mx-1.5 size-4 animate-spin text-muted-foreground" /> : (
                      <Menu label={`More for ${a.login}`} disabled={!!busy}>
                        {!a.default && <MenuItem onSelect={() => void makeDefault(a.login)}>Set as default</MenuItem>}
                        {!expired && !chosen && <MenuItem onSelect={() => startReplace(a.login)}>Replace token</MenuItem>}
                        <MenuItem danger onSelect={() => void disconnect(a.login)}>Disconnect {a.login}</MenuItem>
                      </Menu>
                    )}
                  </div>
                </li>
              );
            })}
            {hidden.map((h) => (
              <li key={`h-${h.login}`} className="flex items-center gap-3 py-2 text-muted-foreground">
                <UserAvatar login={h.login} src={h.avatar || undefined} size={24} className="opacity-60 ring-0 grayscale" />
                <p className="min-w-0 flex-1 truncate text-[12.5px]">{h.login} · {h.sourceLabel} · disconnected</p>
                <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => reconnect(h.login)}>Reconnect</Button>
              </li>
            ))}
          </ul>
        )}

        {!none && accounts.length > 1 && (
          <p className="text-[12.5px] leading-relaxed text-muted-foreground">
            When two accounts can open the same repository, the one with the higher permission is used; on a tie, the default account. You can change it per repository from the "as @login" control.
          </p>
        )}
        {!none && notices.map((n) => <p key={n} className="flex items-start gap-1.5 text-[12.5px] text-amber-800 dark:text-amber-300"><TriangleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0" />{n}</p>)}
        {note && <p role="status" className="text-[13px] text-success">{note}</p>}

        {!showAdd ? (
          <div><Button type="button" variant={accounts.some((a) => a.status === "attention") ? "outline" : "default"} onClick={() => setAdding(true)}><PlusIcon />Add account</Button></div>
        ) : (
          <section aria-label={replacing ? `Replace the token for ${replacing}` : "Add account"} className="flex flex-col gap-4">
            {!none && <h3 className="text-[13.5px] font-medium">{replacing ? <>Replace the token for <span className="font-semibold">@{replacing}</span></> : "Add account"}</h3>}
            {auth.deviceFlow && !replacing && (
              <div className="flex flex-col gap-2">
                <Button variant="outline" disabled={!!busy} onClick={signIn}><GithubIcon className="size-4" />Sign in with GitHub</Button>
                {!none && <p className="text-[12.5px] text-muted-foreground">To add a different identity, first switch accounts on github.com in your browser, then sign in here.</p>}
                {code && (
                  <p className="flex items-start gap-2 rounded-lg bg-muted/70 px-3 py-2 text-[13px] text-muted-foreground">
                    <Loader2Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 animate-spin" />
                    <span>Open <a className="font-medium text-foreground underline underline-offset-2" href={code.verification_uri} target="_blank" rel="noopener">{code.verification_uri}</a> and enter{" "}
                      <code className="rounded bg-secondary px-1.5 py-0.5 font-mono font-semibold text-foreground">{code.user_code}</code>. Waiting…</span>
                  </p>
                )}
                <div className="flex items-center gap-3 text-[12px] text-muted-foreground"><span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" /></div>
              </div>
            )}

            <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
              <Label htmlFor="gh-token" className="text-[13px]">{replacing ? `New personal access token for @${replacing}` : "Personal access token"}</Label>
              <Input ref={tokenRef} id="gh-token" name="gh-token" type="password" autoComplete="new-password" data-1p-ignore data-lpignore="true" spellCheck={false} placeholder="ghp_…" className="font-mono"
                value={token} onChange={(e) => setToken(e.target.value)} aria-describedby="gh-token-help" aria-invalid={!!error || undefined} />
              <p id="gh-token-help" className="text-[12.5px] leading-relaxed text-muted-foreground">
                {replacing && <>Paste a new token made by <span className="font-medium text-foreground">@{replacing}</span>. It takes the place of the old one; nothing else changes. </>}
                Use a classic token with <code className="rounded bg-secondary px-1 font-mono text-foreground">repo</code> and <code className="rounded bg-secondary px-1 font-mono text-foreground">read:org</code> so repos you were invited to show up.{" "}
                <a className="font-medium text-foreground underline underline-offset-2" href="https://github.com/settings/tokens/new?scopes=repo,read:org&description=gh-board" target="_blank" rel="noopener">Create one on GitHub</a>{" "}
                while signed in as {replacing ? `@${replacing}` : "the account you want to add"}. If an org uses SSO, authorize the token for it. {!replacing && "A token for an account that is already connected replaces its old token. "}{auth.hosted ? (auth.database ? "On this hosted board the token is stored encrypted in its database." : "No database is connected yet, so a token cannot be saved here.") : "Tokens are saved only on the computer running gh-board."}
              </p>
              {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-[13px] text-destructive">{error}</p>}
              <DialogFooter className="mt-1 flex-row justify-end">
                <Button type="button" variant="ghost" onClick={() => (none ? onOpenChange(false) : cancelAdd())}>{none ? "Close" : "Cancel"}</Button>
                <Button type="submit" disabled={!token.trim() || !!busy}>{busy === "add" && <Loader2Icon className="animate-spin" />}{replacing ? "Replace token" : none ? "Connect" : "Add account"}</Button>
              </DialogFooter>
            </form>
          </section>
        )}
        {!showAdd && error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-[13px] text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
