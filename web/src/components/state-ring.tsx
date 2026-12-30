import { cn } from "@/lib/utils";

/* The one small mark for "where does this stand", used by chats, cards, the inbox and the hierarchy alike.
   needs: a decision of yours. ready: good to go, or just finished. asks: waiting for your approval. running: being worked on.
   open: could start. blocked: waits for something else. done: closed. Always beside words: the ring itself is not read out. */
export type RingState = "needs" | "ready" | "asks" | "running" | "open" | "blocked" | "done";

const RING: Record<RingState, [string, React.ReactNode]> = {
  needs: ["text-destructive", <><circle cx="8" cy="8" r="6" /><path d="M8 5v3.4M8 10.9v.1" /></>],
  ready: ["text-success", <><circle cx="8" cy="8" r="6" /><path d="m5.6 8.2 1.7 1.7 3.2-3.6" /></>],
  asks: ["text-live", <path d="M8 2a6 6 0 1 0 6 6" />],
  running: ["text-live", <><circle cx="8" cy="8" r="6" className="opacity-25" /><path className="ring-turn" d="M8 2a6 6 0 0 1 6 6" /></>],
  open: ["text-muted-foreground", <circle cx="8" cy="8" r="6" />],
  blocked: ["text-muted-foreground", <circle cx="8" cy="8" r="6" strokeDasharray="2.2 2.5" />],
  done: ["text-muted-foreground", <><circle cx="8" cy="8" r="6" /><path d="m5.6 8.2 1.7 1.7 3.2-3.6" /></>],
};

export const StateRing = ({ state, className }: { state: RingState; className?: string }) => (
  <svg aria-hidden viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
    className={cn("size-3.5 shrink-0", RING[state][0], className)}>{RING[state][1]}</svg>
);
