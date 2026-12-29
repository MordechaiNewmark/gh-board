import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { api, errMsg } from "@/lib/api";
import { ConfirmDialog } from "./bits";

type Agent = { id: string; label: string; ok: boolean; error: string; help: string };

/* Hand one task to another coding agent (Codex). Shown only when this computer has one installed. */
export function HandOff({ repo, readOnly, busyRun, onToast, onStarted }: { repo: string; readOnly?: boolean; busyRun: boolean; onToast: (text: string, kind?: "error" | "info") => void; onStarted: () => void }) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [asking, setAsking] = useState<Agent | null>(null);
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    let live = true;
    api<{ agents: Agent[] }>("/api/runner/external", undefined, { background: true }).then((r) => { if (live) setAgents(r.agents.filter((a) => a.ok)); }).catch(() => {});
    return () => { live = false; };
  }, []);

  const go = async () => {
    if (!asking) return;
    setBusy(true); setErr("");
    try { await api("/api/runner/external", { repo, agent: asking.id, issue: Number(issue.replace(/^#/, "")), confirm: true }); onToast(`${asking.label} is working on #${issue.replace(/^#/, "")}`, "info"); setAsking(null); setIssue(""); onStarted(); }
    catch (e) { setErr(errMsg(e)); }
    setBusy(false);
  };
  if (!agents.length || readOnly) return null;
  return (
    <>
      {agents.map((a) => (
        <button key={a.id} type="button" disabled={busyRun} onClick={() => { setErr(""); setAsking(a); }}
          title={`Let ${a.label} implement one task; the usual review and your merge still apply`} className="flex min-h-7 items-center self-start rounded-md text-[13px] text-foreground/80 underline-offset-2 hover:text-foreground hover:underline disabled:opacity-50 pointer-coarse:min-h-11">
          Build a task with {a.label}…
        </button>
      ))}
      <ConfirmDialog open={!!asking} busy={busy} error={err} onClose={() => setAsking(null)} title={`Let ${asking?.label} implement a task in ${repo}?`} confirmLabel={`Start ${asking?.label}`}
        description={`${asking?.label} edits code in a throwaway copy. gh-board then runs your gate, pushes a branch and opens a pull request marked agent-authored. It never merges.`}
        onConfirm={() => void go()}>
        <label className="flex flex-col gap-1.5 text-[13px]">
          <span className="font-medium">Task number</span>
          <Input inputMode="numeric" placeholder="e.g. 12" value={issue} onChange={(e) => setIssue(e.target.value)} className="w-32" />
        </label>
        <p>{asking?.label} uses its own login on this computer and never sees your GitHub token. The independent Claude review and your merge decision work the same as for any agent pull request. Its cost is not tracked here.</p>
      </ConfirmDialog>
    </>
  );
}
