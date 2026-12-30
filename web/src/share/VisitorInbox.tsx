import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { StateRing } from "@/components/state-ring";
import { api, errMsg, q } from "@/lib/api";
import { cn } from "@/lib/utils";
import { asComment, asIssue, backToOpener, markOpener, since, type VisitorBox, type VisitorItem } from "./types";

const area = "scroll-thin w-full resize-y rounded-lg border bg-background px-3 py-2 font-mono text-[12.5px] leading-relaxed outline-none focus-visible:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring/40 max-md:text-base";
const headline = (i: VisitorItem) => (i.kind === "feedback" ? "Feedback" : i.kind === "approve" ? `Approved: ${i.about}` : i.about ? `Comment on: ${i.about}` : "Comment");

/* Inbox: what visitors of your client pages and feedback buttons sent. Words from strangers: shown as plain text, and
   they reach GitHub only when you press for it, after you have read and, if you like, changed them. */
export function VisitorInbox({ repo, all, readOnly, onToast }: { repo: string; all: boolean; readOnly?: boolean; onToast?: (text: string, kind?: "error" | "info") => void }) {
  const [box, setBox] = useState<VisitorBox | null>(null);
  const [open, setOpen] = useState<VisitorItem | null>(null);
  const ticket = useRef(0);
  const load = useCallback(async () => {
    const mine = ++ticket.current;
    try { const b = await api<VisitorBox>(`/api/share/inbox${all ? "" : `?repo=${q(repo)}`}`, undefined, { background: true }); if (mine === ticket.current) setBox(b); } catch { /* the rest of the inbox still shows */ }
  }, [repo, all]);
  useEffect(() => {
    void load();
    // Pages kept up to date are read again while their person is here, never for a visitor.
    api("/api/share/refresh-due", {}, { background: true }).catch(() => {});
  }, [load]);
  if (!box || box.items.length === 0) return null;
  const nearlyFull = box.total >= box.max * 0.9;
  return (
    <section aria-label="From visitors" className="mt-3 border-t pt-2">
      <h2 className="flex min-h-8 items-center gap-1.5 px-2 text-[13px] font-medium">From visitors <span className="font-normal tabular-nums text-muted-foreground">{box.items.length}</span></h2>
      <ul>
        {box.items.map((i) => (
          <li key={i.id}>
            <button type="button" onClick={() => { markOpener(); setOpen(i); }} className="flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-11">
              <StateRing state={i.kind === "approve" ? "ready" : "open"} className="mt-[3px]" />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate text-[13.5px] leading-snug">{i.text.split("\n")[0] || headline(i)}</span>
                  {i.count > 1 && <span className="shrink-0 rounded-md bg-muted px-1.5 text-[12px] font-medium tabular-nums leading-[18px]" title={`${i.count} reports that look alike`}>×{i.count}</span>}
                  <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">{since(i.lastAt).replace(" ago", "")}</span>
                </span>
                <span className="block truncate text-[12.5px] leading-snug text-muted-foreground">{headline(i)} · {i.srcName}{all && ` · ${i.repo}`}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="px-2 pt-1 text-[12px] leading-snug text-muted-foreground">Written by people who are not signed in. Nothing here was checked.{nearlyFull && ` You keep ${box.max} at most and have ${box.total}: clear some, or new ones are refused.`}</p>
      {open && <VisitorDialog item={open} readOnly={readOnly} onClose={() => { setOpen(null); backToOpener(); }} onGone={(text) => { setOpen(null); setBox((b) => b && { ...b, items: b.items.filter((x) => x.id !== open.id), total: b.total - 1 }); if (text) onToast?.(text); }} />}
    </section>
  );
}

function VisitorDialog({ item: i, readOnly, onClose, onGone }: { item: VisitorItem; readOnly?: boolean; onClose: () => void; onGone: (text: string) => void }) {
  const [mode, setMode] = useState<"" | "comment" | "issue">("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pages = i.pages?.length ? i.pages : i.page ? [i.page] : [];
  const start = (m: "comment" | "issue") => { setError(""); setMode(m); if (m === "comment") setBody(asComment(i)); else { const d = asIssue(i); setTitle(d.title); setBody(d.body); } };
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true); setError("");
    try { await work(); await api("/api/share/inbox/dismiss", { id: i.id }).catch(() => {}); setBusy(false); onGone(done); }
    catch (e) { setError(errMsg(e)); setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="scroll-thin max-h-[90dvh] gap-0 overflow-y-auto p-0 sm:max-w-lg">
        <div className="px-5 pb-2 pr-12 pt-5">
          <DialogTitle className="[overflow-wrap:anywhere]">{headline(i)}</DialogTitle>
          <DialogDescription className="mt-1 [overflow-wrap:anywhere]">From a visitor of {i.kind === "feedback" ? "the feedback button" : "the client page"} “{i.srcName}” · {i.repo} · {since(i.lastAt)}{i.count > 1 && ` · ${i.count} reports that look alike`}</DialogDescription>
        </div>
        <div className="flex flex-col gap-3 px-5 pb-4 pt-1 text-[13px]">
          {i.text
            ? <p className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/70 px-3 py-2 text-[13.5px] leading-relaxed [overflow-wrap:anywhere]">{i.text}</p>
            : <p className="text-muted-foreground">They approved it without writing anything.</p>}
          {!!i.others?.length && (
            <details className="text-[12.5px]">
              <summary className="cursor-pointer rounded text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40">What other reports in this group said ({i.others.length}{i.count - 1 > i.others.length ? ` of ${i.count - 1}, the newest` : ""})</summary>
              <ul className="mt-2 flex max-h-48 flex-col gap-1.5 overflow-y-auto">
                {i.others.map((o) => <li key={`${o.at}${o.text}`} className="whitespace-pre-wrap rounded-lg bg-muted/70 px-3 py-1.5 leading-relaxed [overflow-wrap:anywhere]">{o.text}<span className="block text-[11.5px] text-muted-foreground">{since(o.at)}</span></li>)}
              </ul>
            </details>
          )}
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px] text-muted-foreground">
            {i.name && <><dt>Name given</dt><dd className="text-foreground [overflow-wrap:anywhere]">{i.name}</dd></>}
            {i.issue > 0 && <><dt>About</dt><dd className="text-foreground [overflow-wrap:anywhere]">#{i.issue} {i.about}</dd></>}
            {pages.map((p) => <span key={p} className="contents"><dt>Page</dt><dd className="text-foreground [overflow-wrap:anywhere]">{p}</dd></span>)}
            {i.browser && <><dt>Browser</dt><dd className="text-foreground">{i.browser}</dd></>}
          </dl>
          <p className="text-[12.5px] leading-snug text-muted-foreground">Written by someone who is not signed in. It is only text: read it before you pass it on. Nothing has been sent to GitHub.</p>
          {mode && (
            <div className="flex flex-col gap-2 border-t pt-3">
              <span className="font-medium">{mode === "comment" ? `Comment on #${i.issue}, as you. Change it as you like.` : "New issue, made by you. Change it as you like."}</span>
              {mode === "issue" && <Input aria-label="Issue title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />}
              <textarea aria-label={mode === "comment" ? "Comment text" : "Issue text"} rows={8} value={body} className={area} onChange={(e) => setBody(e.target.value)} />
            </div>
          )}
          {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-destructive [overflow-wrap:anywhere]">{error}</p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t px-5 py-3">
          <Button variant="ghost" className={cn("mr-auto", mode && "max-sm:hidden")} disabled={busy} onClick={() => void run(async () => {}, "Cleared.")}>Clear</Button>
          {mode ? (
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setMode("")}>Back</Button>
              <Button disabled={busy || !body.trim() || (mode === "issue" && !title.trim())}
                onClick={() => void run(() => (mode === "comment" ? api("/api/issue/comment", { repo: i.repo, number: i.issue, body }) : api("/api/issue/create", { repo: i.repo, title: title.trim(), body })), mode === "comment" ? `Comment added to #${i.issue}.` : "Issue created.")}>
                {busy && <LoaderIcon className="animate-spin motion-reduce:animate-none" />}{mode === "comment" ? "Post comment on GitHub" : "Create issue on GitHub"}
              </Button>
            </>
          ) : !readOnly ? (
            <>
              {i.issue > 0 && <Button variant="outline" disabled={busy} onClick={() => start("comment")}>Comment on #{i.issue}…</Button>}
              <Button variant={i.issue > 0 ? "outline" : "default"} disabled={busy} onClick={() => start("issue")}>Make an issue…</Button>
            </>
          ) : <Button onClick={onClose}>Close</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
