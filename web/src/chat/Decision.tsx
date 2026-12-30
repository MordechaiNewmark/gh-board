import { useAui, useAuiState } from "@assistant-ui/react";
import { StateRing } from "@/components/state-ring";
import { Button } from "@/components/ui/button";
import { useCardNote, writeTitle } from "./ToolCard";
import { answerApproval, usePendingApprovals } from "./runtime";

const CREATES = new Set(["create_issue", "create_issues"]);

/* The answer to a waiting change is given where the hands already are: at the message box. Create (Ctrl+Enter) or
   Reject; words typed in the box go with a rejection as what to change. A plain Enter never creates anything. */
export function useChatDecision() {
  const waiting = usePendingApprovals();
  const aui = useAui();
  const first = waiting[0];
  if (!first) return null;
  const clear = () => aui.composer().setText("");
  return {
    count: waiting.length,
    toolCallId: first.toolCallId,
    tool: first.approval.tool ?? "",
    input: first.approval.input,
    approve: () => { void answerApproval(first.toolCallId, first.approval, true); clear(); },
    reject: (note = "") => { void answerApproval(first.toolCallId, first.approval, false, note); clear(); },
  };
}

/* Docked on top of the message box while something waits. One question at a time; the next one follows. */
export function ComposerDock() {
  const d = useChatDecision();
  const note = useCardNote(d?.toolCallId ?? "");
  const typed = useAuiState((s) => s.composer.text.trim());
  if (!d) return null;
  const creates = CREATES.has(d.tool);
  return (
    <div role="group" aria-label="Waiting for your approval" data-dock className="dock-in flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3.5 py-2.5">
      <StateRing state="asks" className="size-4" />
      <p className="min-w-0 flex-1 basis-40 text-sm leading-snug">
        <span className="font-medium [overflow-wrap:anywhere]">{writeTitle(d.tool, d.input)}?</span>
        {(note || d.count > 1) && <span className="block text-[13px] text-muted-foreground">{[note, d.count > 1 ? `1 of ${d.count} waiting` : ""].filter(Boolean).join(" · ")}</span>}
      </p>
      <div className="flex shrink-0 gap-2 @max-[30rem]:w-full">
        <Button type="button" size="sm" variant="outline" className="shadow-none @max-[30rem]:h-[42px] @max-[30rem]:flex-1" title={typed ? "Reject, and send what you typed as what to change (Enter)" : "Reject"} onClick={() => d.reject(typed)}>{typed ? "Reject with note" : "Reject"}</Button>
        <Button type="button" size="sm" className="min-w-20 @max-[30rem]:h-[42px] @max-[30rem]:flex-1" aria-keyshortcuts="Control+Enter" title={`${creates ? "Create" : "Approve"} (Ctrl+Enter)`} onClick={d.approve}>{creates ? "Create" : "Approve"}</Button>
      </div>
    </div>
  );
}
