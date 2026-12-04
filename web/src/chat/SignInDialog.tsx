import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { CircleAlertIcon, CircleCheckIcon, ExternalLinkIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, errMsg, type Auth } from "@/lib/api";
import { cn } from "@/lib/utils";
import { CLAUDE, lastModel, refreshProviders, saveProvider, selectModel, testProvider, useProviders, type Provider } from "@/settings/providers";
import { GITHUB, OPENROUTER, isOpenRouter, loginTargets, openRouterAuthUrl } from "./login";

/* What /login opens. `target` is a provider id, "openrouter", or "" when the typed name matched nothing. */
export type SignInRequest = { target: string; note?: string; error?: string };
type Props = { request: SignInRequest | null; auth: Auth; onChange: (r: SignInRequest | null) => void; onGitHub: () => void; onAuthChanged: () => void };

type Session = { loggedIn: boolean; method?: string; email?: string; plan?: string; error?: string };
type Flow = { hosted?: boolean; status: "idle" | "pending" | "done" | "error"; url: string | null; error: string | null; session?: Session };

const Note = ({ children }: { children: ReactNode }) => <p className="text-[13px] leading-relaxed text-muted-foreground">{children}</p>;
const Bad = ({ children }: { children: ReactNode }) => <p role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[13px] text-destructive"><CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{children}</span></p>;
const Good = ({ children }: { children: ReactNode }) => <p role="status" className="flex items-start gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-[13px] text-success"><CircleCheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{children}</span></p>;
const Spin = ({ on }: { on: boolean }) => (on ? <Loader2Icon className="animate-spin" /> : null);
const brand = "bg-brand text-brand-foreground hover:bg-brand/90";
const Out = ({ href, children }: { href: string; children: ReactNode }) => <a className="inline-flex items-center gap-1 font-medium text-brand underline underline-offset-2" href={href} target="_blank" rel="noopener noreferrer">{children}<ExternalLinkIcon aria-hidden className="size-3" /></a>;

function useAction() {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const run = async (name: string, fn: () => Promise<void>) => {
    setBusy(name); setError("");
    try { await fn(); } catch (e) { setError(errMsg(e)); }
    setBusy("");
  };
  return { busy, error, run };
}

function ClaudeSignIn({ auth, onAuthChanged }: Pick<Props, "auth" | "onAuthChanged">) {
  const [flow, setFlow] = useState<Flow | null>(null);
  const [code, setCode] = useState("");
  const { busy, error, run } = useAction();
  const check = () => api<Flow>("/api/login/claude?check=1").then(setFlow);

  useEffect(() => { if (!auth.hosted && !auth.member) void run("check", check); }, [auth.hosted, auth.member]);
  // While the browser sign-in is open, watch for it to finish.
  const pending = flow?.status === "pending";
  useEffect(() => {
    if (!pending) return;
    const t = window.setInterval(async () => {
      const f = await api<Flow>("/api/login/claude").catch(() => null);
      if (!f) return;
      if (f.status === "pending") { setFlow((old) => ({ ...f, session: old?.session })); return; }
      window.clearInterval(t);
      const checked = await api<Flow>("/api/login/claude?check=1").catch(() => f);
      setFlow(checked); onAuthChanged();
    }, 2000);
    return () => window.clearInterval(t);
  }, [pending]);

  if (auth.member) return <Note>Claude chat uses your own Anthropic API key. Add it in Settings, under Claude. You can also sign in to OpenAI or Google Gemini here.</Note>;

  if (auth.hosted) return (
    <div className="flex flex-col gap-2">
      {auth.hostedClaude === "subscription" && <Good>Claude chat here uses your subscription, through the OAuth token set in Vercel.</Good>}
      {auth.hostedClaude === "unbuilt" && <Bad>An OAuth token is set, but this deployment was built without Claude Code. Add VERCEL_SUPPORT_LARGE_FUNCTIONS=1 in Vercel and redeploy.</Bad>}
      {auth.hostedClaude === "gateway" && <Note>Claude runs here through Vercel AI Gateway. To use your subscription instead, run <code className="font-mono">claude setup-token</code> on your computer, then add these to the Vercel project and redeploy: <code className="font-mono">CLAUDE_CODE_OAUTH_TOKEN</code> and <code className="font-mono">VERCEL_SUPPORT_LARGE_FUNCTIONS=1</code>. Anyone who has your access key can then use your subscription.</Note>}
    </div>
  );

  const start = (useConsole: boolean) => run(useConsole ? "console" : "claudeai", async () => {
    setCode("");
    const f = await api<Flow>("/api/login/claude/start", { console: useConsole });
    setFlow((old) => ({ ...f, session: old?.session }));
  });
  const sendCode = (e: FormEvent) => { e.preventDefault(); void run("code", async () => { await api("/api/login/claude/code", { code }); setCode(""); }); };
  const cancel = () => run("cancel", async () => { await api("/api/login/claude/cancel", {}); await check(); });
  const useSession = () => run("use", async () => { await api("/api/settings/claude", { method: "login" }); onAuthChanged(); });
  const s = flow?.session;
  const overridden = auth.claude && auth.claude.method !== "login";

  return (
    <div className="flex flex-col gap-3">
      {busy === "check" && <p role="status" className="flex items-center gap-2 text-[13px] text-muted-foreground"><Loader2Icon aria-hidden className="size-3.5 animate-spin" />Checking the sign-in on this computer…</p>}
      {flow?.status === "done" && <Good>Signed in to Claude.</Good>}
      {s && !s.error && <Note>{s.loggedIn ? <>This computer is signed in{s.email && <> as <span className="font-medium text-foreground">{s.email}</span></>}{s.plan && ` (${s.plan})`}.</> : "This computer is not signed in to Claude."}</Note>}
      {s?.error && <Bad>{s.error}</Bad>}

      {pending ? (
        <div className="flex flex-col gap-3 rounded-lg border bg-muted/50 p-3">
          <p role="status" className="flex items-start gap-2 text-[13px]"><Loader2Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 animate-spin" />Finish signing in in your browser. Waiting…</p>
          {flow?.url && <Note>If no page opened, <Out href={flow.url}>open the sign-in page</Out>.</Note>}
          <form className="flex gap-2" onSubmit={sendCode}>
            <Input aria-label="Code from the sign-in page" name="claude-code" autoComplete="off" data-1p-ignore data-lpignore="true" spellCheck={false} placeholder="If the page shows a code, paste it here" className="font-mono text-[13px] md:text-[13px]" value={code} onChange={(e) => setCode(e.target.value)} />
            <Button type="submit" variant="outline" disabled={!code.trim() || !!busy}><Spin on={busy === "code"} />Submit</Button>
          </form>
          <Button type="button" variant="ghost" size="sm" className="self-start" onClick={cancel} disabled={!!busy}>Cancel sign-in</Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Button type="button" className={brand} disabled={!flow || !!busy} onClick={() => start(false)}><Spin on={busy === "claudeai"} />Sign in with Claude subscription</Button>
            <Button type="button" variant="outline" disabled={!flow || !!busy} onClick={() => start(true)}><Spin on={busy === "console"} />Console (API billing)</Button>
          </div>
          <Note>This sets the Claude login of this computer, which Claude Code in your terminal uses too.</Note>
        </div>
      )}

      {overridden && (
        <div className="flex flex-col gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[13px] text-amber-900 dark:text-amber-200">
          <p>The chat is using your saved {auth.claude!.label}, not the login session.</p>
          <Button type="button" variant="outline" size="sm" className="self-start" onClick={useSession} disabled={!!busy || !s?.loggedIn}><Spin on={busy === "use"} />Use the login session</Button>
        </div>
      )}
      {flow?.status === "error" && flow.error && <Bad>{flow.error}</Bad>}
      {error && <Bad>{error}</Bad>}
    </div>
  );
}

/* Providers without a browser sign-in: get a key, paste it, and test it. */
function KeySignIn({ p, hosted, onDone }: { p: Provider; hosted?: boolean; onDone: () => void }) {
  const [key, setKey] = useState("");
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const { busy, error, run } = useAction();
  if (hosted && p.id === "ai-gateway") return <Note>The deployment manages this provider. There is nothing to sign in to.</Note>;
  if (!p.needsKey && !p.hasKey) return <Note>{p.label} needs no sign-in.</Note>;
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run("save", async () => {
      setResult(null);
      await saveProvider(p.id, { apiKey: key.trim(), enabled: true });
      setKey("");
      setResult(await testProvider(p.id, p.models[0]));
    });
  };
  const use = () => { selectModel(p.id, lastModel(p)); onDone(); };
  return (
    <div className="flex flex-col gap-3">
      <Note>{p.hasKey ? <>A key is already set (<span className="font-mono">{p.keyTail}</span>). Paste a new one to replace it.</> : "This provider signs in with an API key."}{p.keyUrl && <> <Out href={p.keyUrl}>Get a key</Out></>}</Note>
      <form className="flex gap-2" onSubmit={save}>
        <Input aria-label={`${p.label} API key`} name={`signin-key-${p.id}`} type="password" autoComplete="new-password" data-1p-ignore data-lpignore="true" spellCheck={false} placeholder="Paste the API key" className="font-mono" value={key} onChange={(e) => setKey(e.target.value)} />
        <Button type="submit" className={brand} disabled={!key.trim() || !!busy}><Spin on={busy === "save"} />Save and test</Button>
      </form>
      {result && (result.ok ? <Good>{result.message}</Good> : <Bad>{result.message}</Bad>)}
      {p.status === "ready" && <Button type="button" variant="outline" size="sm" className="self-start" onClick={use}>Use {p.label} in this chat</Button>}
      {error && <Bad>{error}</Bad>}
    </div>
  );
}

function OpenRouterSignIn({ p, hosted, onDone }: { p?: Provider; hosted?: boolean; onDone: () => void }) {
  const [url, setUrl] = useState("");
  const { error, run } = useAction();
  // Built ahead of the click, so the button is a plain link no popup blocker stops.
  useEffect(() => { void run("url", async () => setUrl(await openRouterAuthUrl())); }, []);
  // The sign-in finishes in another tab: pick up the new key on return.
  useEffect(() => { const again = () => void refreshProviders(); window.addEventListener("focus", again); return () => window.removeEventListener("focus", again); }, []);
  return (
    <div className="flex flex-col gap-3">
      {p?.hasKey && <Good>Connected, key {p.keyTail}.</Good>}
      {window.matchMedia("(display-mode: standalone)").matches && <Note>In the installed app, the return from OpenRouter may not find its way back. If it doesn&apos;t, sign in from your browser instead.</Note>}
      <Button asChild className={cn(brand, "self-start", !url && "pointer-events-none opacity-50")}>
        <a href={url || undefined} target="_blank" rel="noopener noreferrer">{p?.hasKey ? "Sign in again with OpenRouter" : "Sign in with OpenRouter"}<ExternalLinkIcon aria-hidden /></a>
      </Button>
      <Note>OpenRouter opens in a new tab. After you approve, it creates a key for gh-board, which can spend your OpenRouter credits. The key is stored {hosted ? "encrypted in the board's database" : "on this computer"}.</Note>
      {p?.status === "ready" && <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => { selectModel(p.id, lastModel(p)); onDone(); }}>Use OpenRouter in this chat</Button>}
      {error && <Bad>{error}</Bad>}
    </div>
  );
}

export function SignInDialog({ request, auth, onChange, onGitHub, onAuthChanged }: Props) {
  const { view } = useProviders();
  const target = request?.target ?? "";
  const targets = loginTargets(view).filter((t) => !auth.member || t.id !== OPENROUTER);
  const p = view?.providers.find((x) => (target === OPENROUTER ? isOpenRouter(x) : x.id === target));
  const done = () => onChange(null);
  return (
    <Dialog open={!!request} onOpenChange={(open) => { if (!open) done(); }}>
      <DialogContent className="scroll-thin max-h-[92dvh] gap-4 overflow-y-auto rounded-xl">
        <DialogHeader>
          <DialogTitle className="text-base">Sign in</DialogTitle>
          <DialogDescription>Pick what to sign in to. Typing <code className="font-mono">/login openai</code> in the chat goes straight there.</DialogDescription>
        </DialogHeader>
        <div role="group" aria-label="Sign in to" className="flex flex-wrap gap-1.5">
          {targets.map((t) => (
            <Button key={t.id} type="button" size="sm" variant={t.id === target ? "secondary" : "outline"} aria-pressed={t.id === target}
              onClick={() => (t.id === GITHUB ? onGitHub() : onChange({ target: t.id }))}>{t.label}</Button>
          ))}
        </div>
        {request?.note && <Good>{request.note}</Good>}
        {request?.error && <Bad>{request.error}</Bad>}
        {target === CLAUDE && <ClaudeSignIn auth={auth} onAuthChanged={onAuthChanged} />}
        {target === OPENROUTER && <OpenRouterSignIn p={p} hosted={auth.hosted} onDone={done} />}
        {target && target !== CLAUDE && target !== OPENROUTER && p && <KeySignIn key={p.id} p={p} hosted={auth.hosted} onDone={done} />}
      </DialogContent>
    </Dialog>
  );
}
