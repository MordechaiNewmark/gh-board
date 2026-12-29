import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api, errMsg } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "./bits";

type Trigger = { enabled: boolean; lastStart: string | null; started: string[]; error: string };

/* "Auto-start": run one session by itself when new work appears in this repo (a ready task, requested changes, red checks). */
export function AutoStart({ repo, readOnly, onToast }: { repo: string; readOnly?: boolean; onToast: (text: string, kind?: "error" | "info") => void }) {
  const [t, setT] = useState<Trigger | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setT(null);
    api<Trigger>(`/api/triggers?repo=${encodeURIComponent(repo)}`, undefined, { background: true }).then((r) => { if (live) setT(r); }).catch(() => {});
    return () => { live = false; };
  }, [repo]);

  const set = async (enabled: boolean) => {
    setBusy(true);
    try { setT(await api<Trigger>("/api/triggers", { repo, enabled, ...(enabled && { confirm: true }) })); setAsking(false); onToast(enabled ? "Auto-start is on for this repo" : "Auto-start is off", "info"); }
    catch (e) { onToast(errMsg(e), "error"); }
    setBusy(false);
  };
  if (!t) return null;
  return (
    <>
      <label className="flex min-h-7 items-center gap-2 text-[13px] pointer-coarse:min-h-11" title={t.error || (t.lastStart ? `Last automatic start: ${new Date(t.lastStart).toLocaleString()}` : "Start a session when new work appears")}>
        <input type="checkbox" checked={t.enabled} disabled={busy || readOnly} onChange={(e) => (e.target.checked ? setAsking(true) : void set(false))} className="size-3.5 accent-[var(--primary)]" />
        <span className={cn(t.error && "text-destructive")}>Auto-start{t.error ? " (stopped)" : ""}</span>
        <span className="min-w-0 truncate text-muted-foreground">{t.error || "start a session when new work appears"}</span>
      </label>
      <ConfirmDialog open={asking} busy={busy} onClose={() => setAsking(false)} title={`Start agents automatically in ${repo}?`} confirmLabel="Turn on auto-start"
        description="A session starts by itself when a task becomes ready, changes are requested, or an agent's pull request fails its checks."
        onConfirm={() => void set(true)}>
        <p>Work already waiting is not started: press Run for that. Each automatic start spends Claude usage, within the daily limits you already have. It never starts while a session is running, and never merges unless the autonomy dial says so.</p>
        <Button type="button" variant="ghost" className="hidden" />
      </ConfirmDialog>
    </>
  );
}
