import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { api, errMsg, q } from "@/lib/api";
import { cn } from "@/lib/utils";

const MAX = 2000;
type Saved = { text: string; at: number };

/* What you want the planner to know about this repository, every time: conventions, what not to touch, how you like
   issues written. Yours alone (nobody else who uses this board sees it), and nothing in a chat can change it. */
export function RepoNotes({ repo, className }: { repo: string; className?: string }) {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const ticket = useRef(0);

  useEffect(() => {
    const mine = ++ticket.current;
    setSaved(null); setText(""); setError(""); setDone(false);
    if (!repo) return;
    api<Saved>(`/api/notes?repo=${q(repo)}`).then((r) => { if (mine === ticket.current) { setSaved(r); setText(r.text); } }).catch((e) => { if (mine === ticket.current) { setSaved({ text: "", at: 0 }); setError(errMsg(e)); } });
  }, [repo]);

  if (!repo) return null;
  const changed = saved !== null && text.trim() !== saved.text;
  const over = text.trim().length > MAX;
  const save = async () => {
    if (busy || !changed || over) return;
    const mine = ticket.current;
    setBusy(true); setError(""); setDone(false);
    try { const r = await api<Saved>("/api/notes", { repo, text }); if (mine === ticket.current) { setSaved(r); setText(r.text); setDone(true); } }
    catch (e) { if (mine === ticket.current) setError(errMsg(e)); }
    setBusy(false);
  };
  return (
    <section aria-label={`Your notes for ${repo}`} className={cn("flex flex-col gap-2", className)}>
      <div>
        <h3 className="text-sm font-medium">Notes for the planner</h3>
        <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">The chat reads these every time it plans in {repo}. Only you see them, and only you can change them.</p>
      </div>
      <textarea aria-label="Notes for the planner" name="repo-notes" rows={5} disabled={saved === null} value={text} spellCheck
        placeholder={saved === null ? "Loading" : "For example: tasks stay under 200 lines changed. Never touch the billing module. Acceptance criteria run with npm test."}
        onChange={(e) => { setText(e.target.value); setDone(false); }}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); } }}
        className="scroll-thin min-h-28 w-full resize-y rounded-lg border bg-background px-3 py-2 text-sm leading-relaxed outline-none placeholder:text-muted-foreground/80 focus-visible:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60 max-md:text-base" />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button type="button" size="sm" disabled={!changed || over || busy} onClick={() => void save()}>{busy ? "Saving" : "Save notes"}</Button>
        <span role="status" className="text-xs text-muted-foreground">{done && !changed ? "Saved." : ""}</span>
        <span className={cn("ml-auto text-xs tabular-nums", over ? "font-medium text-destructive" : "text-muted-foreground")}>{text.trim().length.toLocaleString("en-US")} of 2,000 characters</span>
      </div>
      {error && <p role="alert" className="text-[13px] text-destructive [overflow-wrap:anywhere]">{error}</p>}
    </section>
  );
}
