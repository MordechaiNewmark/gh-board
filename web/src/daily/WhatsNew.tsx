import { useEffect, useId, useRef, useState } from "react";
import { CheckIcon, CopyIcon, Loader2Icon, SparklesIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorText } from "@/components/toasts";
import { safeHref } from "@/components/href";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { ConfirmDialog } from "@/loop/bits";
import { CLAUDE, selectionProblem, useProviders, useSelection } from "@/settings/providers";
import { api, errMsg, q } from "@/lib/api";
import { cn } from "@/lib/utils";

type Item = { number: number; kind: "pr" | "issue"; title: string; url: string; at: string; closes: number | null; group: "new" | "fixed" | "improved"; internal: string };
type Source = { number: number; kind: "pr" | "issue"; title: string; url: string; closes: number | null };
type Line = { text: string; group: string; from: Source[] };
type Saved = { text: string; at: number; from: string; to: string } | null;
type Listing = { repo: string; from: string; to: string; items: Item[]; capped: boolean; text: string; lines: Line[]; lengths: { id: string; label: string }[]; saved: Saved };
type Draft = { text: string; lines: Line[]; dropped?: string[]; left?: number };

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const TEXT_MAX = 20000;

/* On the Repo page: turn the work that was finished into an update for customers. Opens the dialog below. */
export function WhatsNew({ repo, readOnly, onToast }: { repo: string; readOnly?: boolean; onToast: (t: string, k?: "error" | "info") => void }) {
  const [open, setOpen] = useState(false);
  if (!repo) return null;
  return (
    <section aria-label={`What's new in ${repo}`} className="flex flex-col gap-2">
      <div>
        <h3 className="text-sm font-medium">What's new, for customers</h3>
        <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">Turn the work that was finished in {repo} into an update in plain words: a short post, an email or the full list. You edit it, then copy it.</p>
      </div>
      <div><Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>Write an update</Button></div>
      {open && <WhatsNewDialog repo={repo} readOnly={readOnly} onClose={() => setOpen(false)} onToast={onToast} />}
    </section>
  );
}

function WhatsNewDialog({ repo, readOnly, onClose, onToast }: { repo: string; readOnly?: boolean; onClose: () => void; onToast: (t: string, k?: "error" | "info") => void }) {
  const [from, setFrom] = useState(() => day(Date.now() - 6 * 86400e3));
  const [to, setTo] = useState(() => day(Date.now()));
  const [list, setList] = useState<Listing | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [length, setLength] = useState("short");
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<Saved>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [release, setRelease] = useState(false);
  const [tag, setTag] = useState("");
  const [relErr, setRelErr] = useState("");
  const ticket = useRef(0);
  const id = useId();
  const sel = useSelection();
  const { view } = useProviders();
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const aiName = sel.provider === CLAUDE ? "Claude" : view?.providers.find((p) => p.id === sel.provider)?.label ?? "AI";
  const aiProblem = selectionProblem(sel, view);

  // The period changed: read what was finished in it. The text on screen is replaced only if the person has not touched it.
  useEffect(() => {
    const mine = ++ticket.current;
    setBusy("load"); setError("");
    api<Listing>(`/api/whatsnew?repo=${q(repo)}&from=${q(from)}&to=${q(to)}`).then((r) => {
      if (mine !== ticket.current) return;
      setList(r); setPicked(new Set(r.items.filter((i) => !i.internal).map((i) => i.number))); setSaved(r.saved);
      setText((t) => (t && t !== list?.text && t !== r.saved?.text ? t : r.saved?.text || r.text)); setDraft(r.saved ? null : { text: r.text, lines: r.lines });
      setBusy("");
    }).catch((e) => { if (mine === ticket.current) { setError(errMsg(e)); setBusy(""); } });
  }, [repo, from, to]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (name: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(name); setError("");
    try { await fn(); } catch (e) { setError(errMsg(e)); }
    setBusy("");
  };
  const body = () => ({ repo, from, to, include: [...picked] });
  const plain = () => run("plain", async () => { const d = await api<Draft>("/api/whatsnew/plain", body()); setDraft(d); setText(d.text); });
  const write = () => run("write", async () => { const d = await api<Draft>("/api/whatsnew/draft", { ...body(), length, provider: sel.provider, model: sel.model }); setDraft(d); setText(d.text); });
  const save = () => run("save", async () => { const r = await api<{ saved: Saved }>("/api/whatsnew/save", { repo, text, from, to }); setSaved(r.saved); onToast(r.saved ? "Update saved" : "Saved update cleared"); });
  const toggle = (n: number, on: boolean) => setPicked((p) => { const next = new Set(p); if (on) next.add(n); else next.delete(n); return next; });
  const makeRelease = async () => {
    setBusy("release"); setRelErr("");
    try { const r = await api<{ url: string; tag: string }>("/api/whatsnew/release", { repo, text, tag: tag.trim(), name: tag.trim(), confirm: true }); setRelease(false); onToast(`Release draft ${r.tag} saved on GitHub`); }
    catch (e) { setRelErr(errMsg(e)); }
    setBusy("");
  };
  const over = text.trim().length > TEXT_MAX;
  const changed = text.trim() !== (saved?.text ?? "");
  const items = list?.items ?? [];
  const quick = (days: number) => { setFrom(day(Date.now() - (days - 1) * 86400e3)); setTo(day(Date.now())); };
  const field = "h-8 rounded-md border border-input bg-background px-2 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:h-11 max-md:text-base";

  return (
    <Dialog open onOpenChange={(o) => { if (!o && busy !== "release") onClose(); }}>
      <DialogContent className="scroll-thin flex max-h-[92dvh] flex-col gap-4 overflow-y-auto sm:max-w-2xl">
        <div className="pr-8">
          <DialogTitle>What's new in {repo.split("/")[1]}</DialogTitle>
          <DialogDescription className="mt-1">Made from pull requests that were merged and issues that were closed as done. Nothing is sent anywhere: you copy the text yourself.</DialogDescription>
        </div>

        <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
          <div className="flex flex-col gap-1"><Label htmlFor={`${id}-from`} className="text-[12.5px] text-muted-foreground">From</Label><input id={`${id}-from`} type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className={field} /></div>
          <div className="flex flex-col gap-1"><Label htmlFor={`${id}-to`} className="text-[12.5px] text-muted-foreground">To</Label><input id={`${id}-to`} type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} className={field} /></div>
          <div className="flex gap-1">
            <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={() => quick(7)}>Last 7 days</Button>
            <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={() => quick(30)}>Last 30 days</Button>
          </div>
          {busy === "load" && <Loader2Icon aria-label="Reading" className="mb-2 size-4 animate-spin text-muted-foreground" />}
        </div>

        {list && (
          <fieldset className="flex flex-col gap-1">
            <legend className="text-[13px] font-medium">Finished in this period <span className="font-normal tabular-nums text-muted-foreground">{items.length}{list.capped ? " or more" : ""}</span></legend>
            {items.length === 0 ? <p className="text-[13px] text-muted-foreground">Nothing was merged or closed as done in these days. Pick a longer period.</p> : (
              <ul className="scroll-thin max-h-44 overflow-y-auto rounded-lg border">
                {items.map((i) => (
                  <li key={i.number} className="flex items-start gap-2 border-b px-2.5 py-1.5 text-[13px] last:border-b-0">
                    <Checkbox id={`${id}-i${i.number}`} className="mt-0.5" checked={picked.has(i.number)} onCheckedChange={(c) => toggle(i.number, c === true)} />
                    <label htmlFor={`${id}-i${i.number}`} className="min-w-0 flex-1 leading-snug [overflow-wrap:anywhere]">
                      {i.title}
                      {i.internal && <span className="block text-[12.5px] text-muted-foreground">Left out as internal work: {i.internal}. Tick it to include it.</span>}
                    </label>
                    <a href={safeHref(i.url)} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[12.5px] tabular-nums text-muted-foreground underline-offset-2 hover:underline">#{i.number}</a>
                  </li>
                ))}
              </ul>
            )}
            {list.capped && <p className="text-[12.5px] text-muted-foreground">This period has more than could be read at once, so some finished work may be missing. Pick a shorter one.</p>}
          </fieldset>
        )}

        {list && items.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div role="radiogroup" aria-label="Length" className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
                {list.lengths.map((l) => (
                  <button key={l.id} type="button" role="radio" aria-checked={length === l.id} onClick={() => setLength(l.id)}
                    className={cn("h-7 rounded-md px-2 text-[12.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:h-9 pointer-coarse:px-3", length === l.id ? "bg-background font-medium text-foreground shadow-card" : "text-muted-foreground hover:text-foreground")}>{l.label}</button>
                ))}
              </div>
              <Button type="button" size="sm" disabled={!!busy || !picked.size || !!aiProblem} onClick={write}>{busy === "write" ? <Loader2Icon className="animate-spin" /> : <SparklesIcon />}Write with {aiName}</Button>
              <Button type="button" size="sm" variant="outline" disabled={!!busy || !picked.size} onClick={plain}>{busy === "plain" && <Loader2Icon className="animate-spin" />}Plain list, no AI</Button>
            </div>
            <p className="text-[12.5px] leading-snug text-muted-foreground">{aiProblem ? `${aiProblem} The plain list works without AI.` : `${aiName} is your own AI provider. It is sent only the titles you ticked, and every line it writes must point at one of them.`}</p>
          </div>
        )}

        {list && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-text`} className="text-[13px]">The update</Label>
            <textarea id={`${id}-text`} rows={9} value={text} spellCheck onChange={(e) => setText(e.target.value)}
              className="scroll-thin min-h-40 w-full resize-y rounded-lg border bg-background px-3 py-2 text-sm leading-relaxed outline-none focus-visible:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring/40 max-md:text-base" />
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" disabled={!text.trim()} onClick={() => copyToClipboard(text)}>{isCopied ? <CheckIcon /> : <CopyIcon />}{isCopied ? "Copied" : "Copy"}</Button>
              <Button type="button" size="sm" variant="outline" disabled={!!busy || !changed || over} onClick={save}>{busy === "save" && <Loader2Icon className="animate-spin" />}{text.trim() || !saved ? "Save" : "Clear the saved one"}</Button>
              {!readOnly && <Button type="button" size="sm" variant="ghost" disabled={!!busy || !text.trim() || over} onClick={() => { setRelErr(""); setRelease(true); }}>Save as a release draft on GitHub…</Button>}
              <span className={cn("ml-auto text-xs tabular-nums", over ? "font-medium text-destructive" : "text-muted-foreground")}>{saved && !changed ? "Saved. " : ""}{over ? `${text.trim().length.toLocaleString("en-US")} of 20,000 characters` : ""}</span>
            </div>
          </div>
        )}

        {draft && draft.lines.length > 0 && (
          <details className="text-[13px]">
            <summary className="cursor-default rounded-md py-1 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40">Where each line came from <span className="font-normal tabular-nums text-muted-foreground">{draft.lines.length}</span></summary>
            <ul className="mt-1 flex flex-col">
              {draft.lines.map((l, n) => (
                <li key={n} className="border-t py-1.5 leading-snug">
                  <span className="[overflow-wrap:anywhere]">{l.text}</span>
                  <span className="block text-[12.5px] text-muted-foreground">
                    {l.from.map((s, k) => <span key={s.number}>{k > 0 && ", "}<a href={safeHref(s.url)} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline">#{s.number}</a>{s.title !== l.text && ` ${s.title}`}</span>)}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {!!draft?.dropped?.length && (
          <div role="note" className="rounded-lg bg-muted/70 px-3 py-2 text-[13px] leading-snug">
            <p className="font-medium">Left out: no finished item stands behind {draft.dropped.length === 1 ? "this line" : "these lines"}</p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">{draft.dropped.map((d, n) => <li key={n} className="[overflow-wrap:anywhere]">{d}</li>)}</ul>
          </div>
        )}
        {!!draft?.left && <p className="text-[12.5px] text-muted-foreground">{draft.left} more items were not sent to the AI: it takes 150 at a time. Pick a shorter period or use the plain list.</p>}
        {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-[13px] text-destructive [overflow-wrap:anywhere]"><ErrorText error={error} /></p>}

        <ConfirmDialog open={release} title="Save this as a release draft?" confirmLabel="Save the draft on GitHub" busy={busy === "release"} disabled={!/^[\w][\w.+-]{0,99}$/.test(tag.trim())} error={relErr}
          description={<>This creates a draft release in {repo} on GitHub, as you, with the text as it stands now. A draft is not public and makes no tag until you publish it on GitHub.</>}
          onConfirm={() => void makeRelease()} onClose={() => setRelease(false)}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-tag`} className="text-[13px]">Version tag</Label>
            <Input id={`${id}-tag`} value={tag} placeholder="v1.4.0" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={100} onChange={(e) => setTag(e.target.value)} />
            <p className="text-[12.5px] text-muted-foreground">Letters, digits, dots and dashes.</p>
          </div>
        </ConfirmDialog>
      </DialogContent>
    </Dialog>
  );
}
