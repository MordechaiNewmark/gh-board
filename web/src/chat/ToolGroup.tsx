import { useEffect, useRef, useState, useSyncExternalStore, type PropsWithChildren } from "react";
import { useAuiState } from "@assistant-ui/react";
import { ChevronRightIcon } from "lucide-react";
import { LiveDots } from "@/components/bits";
import { CollapsibleTrigger } from "@/components/collapsible-root";
import { ToolGroupContent, ToolGroupRoot } from "@/components/tool-group.aui";
import { StateRing } from "@/components/state-ring";
import { describeTool, isReadStep, summarizeTools } from "./ToolCard";
import { created, useApprovals, useProgress } from "./runtime";

type Group = { indices: readonly number[]; status: { type: string } };

const clock = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);
/* Seconds since this became active, counted while it is on screen. */
function useElapsed(active: boolean) {
  const start = useRef(0);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active) return;
    start.current ||= Date.now();
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [active]);
  return start.current ? Math.round((Date.now() - start.current) / 1000) : 0;
}

/* A run of steps as ONE grey line that opens on click. While it runs: dots, the current step and the time so far.
   It opens by itself when a change needs approval, so the card is never hidden. */
export function ToolGroup({ group, children }: PropsWithChildren<{ group: Group }>) {
  const [open, setOpen] = useState<boolean | null>(null);
  const parts = useAuiState((s) => s.message.parts) as readonly any[];
  const approvals = useApprovals();
  const made = useSyncExternalStore(created.subscribe, created.snapshot);
  const calls = group.indices.map((i) => parts[i]).filter((p) => p?.type === "tool-call");
  const waiting = calls.some((p) => approvals.get(p.toolCallId)?.state === "pending" && p.result === undefined);
  const reviewed = calls.some((p) => approvals.has(p.toolCallId));
  const active = group.status.type === "running" && !waiting;
  const current = [...calls].reverse().find((p) => p.result === undefined) ?? calls[calls.length - 1];
  const note = useProgress(current?.toolCallId ?? "");
  const seconds = useElapsed(active);
  const label = waiting ? "Waiting for your approval"
    : active && current ? `${describeTool(current.toolName, current.args)}${note ? ` · ${note}` : ""}`
    : summarizeTools(calls.map((p) => ({ toolName: p.toolName, args: p.args, isError: p.isError, result: p.result, state: approvals.get(p.toolCallId)?.state, made: made.get(p.toolCallId)?.length })));
  // A change on its own says everything itself: the card, then the receipt or the one line. No heading above it.
  if (calls.length > 0 && calls.every((p) => !isReadStep(p.toolName) || approvals.has(p.toolCallId))) return <div className="flex flex-col">{children}</div>;

  return (
    <ToolGroupRoot variant="ghost" open={waiting || (open ?? reviewed)} onOpenChange={setOpen}>
      <CollapsibleTrigger className="group/trigger flex max-w-full items-center gap-2 rounded py-1 text-left text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 motion-reduce:transition-none">
        {active && <StateRing state="running" />}
        {waiting && <StateRing state="asks" />}
        <span className="min-w-0 truncate">{label}</span>
        {active && seconds > 0 && <span className="shrink-0 tabular-nums">{clock(seconds)}</span>}
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 transition-transform group-data-[state=open]/trigger:rotate-90 motion-reduce:transition-none" />
      </CollapsibleTrigger>
      <ToolGroupContent>{children}</ToolGroupContent>
    </ToolGroupRoot>
  );
}

/* Shown while the reply has nothing new to show. Not under a run of steps, which has its own dots, nor while it is the
   user's turn to approve. */
export function ChatIndicator() {
  const busy = useAuiState((s) => (s.message.parts as readonly any[]).some((p) => p?.type === "tool-call" && p.result === undefined));
  if (busy) return null;
  return <span role="status" aria-label="Working" className="inline-flex h-[21px] items-center"><LiveDots /></span>;
}
