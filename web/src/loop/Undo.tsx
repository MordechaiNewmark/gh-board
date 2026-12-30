import { useState } from "react";
import { Undo2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, errMsg, q } from "@/lib/api";
import { ConfirmDialog, Notice } from "./bits";
import type { UndoLook } from "./build";

/* "Undo this" on finished work. It prepares a new pull request that takes the change out again, and never merges:
   the confirmation says what will and will not be undone, and the person merges the new pull request the normal way. */
export function UndoButton({ repo, number, strong, disabled, onPrepared, onAsk, onToast }: {
  repo: string; number: number; strong?: boolean; disabled?: boolean;
  /** The undo exists (just made, or found): open it for the normal review and merge. */
  onPrepared: (pr: number) => void;
  onAsk?: (prompt: string) => void; onToast?: (text: string, kind?: "error" | "info") => void;
}) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<UndoLook | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const close = () => { setOpen(false); setErr(""); };
  const look = async () => {
    setOpen(true); setAt(null); setErr("");
    try { setAt(await api<UndoLook>(`/api/undo?repo=${q(repo)}&number=${number}`)); } catch (e) { setErr(errMsg(e)); }
  };
  const go = async () => {
    if (at?.existing && !at.existing.merged) { close(); onPrepared(at.existing.number); return; }
    setBusy(true); setErr("");
    try {
      const r = await api<{ number: number; already: boolean }>("/api/undo", { repo, number, confirm: true });
      close(); onToast?.(r.already ? `An undo was already prepared: pull request #${r.number}` : `Undo prepared as pull request #${r.number}. Review it, then merge it.`);
      onPrepared(r.number);
    } catch (e) { setErr(errMsg(e)); }
    setBusy(false);
  };
  const can = at?.state === "can";
  const prepared = at?.state === "prepared";
  const stuck = /later work changed the same lines/.test(err);
  return (
    <>
      <Button type="button" size="sm" variant={strong ? "default" : "outline"} disabled={disabled} onClick={() => void look()}><Undo2Icon />Undo this</Button>
      <ConfirmDialog open={open} busy={busy} error={err} onClose={close}
        title={at ? `Undo "${at.title}"?` : "Undo this?"}
        description={prepared ? undefined : "This prepares a new pull request that takes the change out again. Nothing is merged now."}
        confirmLabel={prepared ? `Open pull request #${at!.existing!.number}` : "Prepare the undo"} disabled={!at || (!can && !prepared)} onConfirm={() => void go()}>
        {!at && !err && <p className="text-muted-foreground" aria-busy="true">Looking at pull request #{number}…</p>}
        {at && !can && <Notice kind={prepared ? "info" : "warn"}>{at.reason}</Notice>}
        {at && can && (
          <>
            <div>
              <p className="font-medium">What will be undone</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
                <li>The code changes of pull request #{at.number}, on <span className="font-mono text-[12px] text-foreground">{at.base}</span>.</li>
              </ul>
            </div>
            <div>
              <p className="font-medium">What will not be undone</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
                <li>Data that changed while it was live: saved records, sent messages, changes to a database.</li>
                <li>Later work built on top of it{at.later ? `: ${at.later} later change${at.later === 1 ? " was" : "s were"} made after it` : ""}. It stays, and may stop working without this.</li>
              </ul>
            </div>
            {at.otherBranch && <Notice kind="warn">This was merged into <span className="font-mono text-[12px]">{at.base}</span>, not into the main branch (<span className="font-mono text-[12px]">{at.mainBranch}</span>). The undo changes <span className="font-mono text-[12px]">{at.base}</span> only.</Notice>}
            <p className="text-muted-foreground">You then review the new pull request and merge it yourself, the normal way. Until you do, nothing changes.</p>
          </>
        )}
        {stuck && onAsk && at && <Button type="button" size="sm" variant="outline" className="self-start" onClick={() => { close(); onAsk(`Pull request #${at.number} ("${at.title}") was merged into ${at.base} and has to be taken out again, but GitHub could not undo it by itself because later work changed the same lines. Plan a task that removes its changes by hand.`); }}>Ask the planner</Button>}
      </ConfirmDialog>
    </>
  );
}
