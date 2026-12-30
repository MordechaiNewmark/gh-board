import { useEffect, useRef, useState } from "react";
import { ChevronRightIcon, RefreshCwIcon, SunriseIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StateRing, type RingState } from "@/components/state-ring";
import { api, errMsg, q } from "@/lib/api";
import { ago, type LoopData } from "@/lib/loop";
import { cn } from "@/lib/utils";
import { zone } from "./push";

export type BriefItem = { repo: string; id: string; issue: number | null; pr: number | null; title: string; note: string; at: string };
type Brief = {
  at: string; since: string; repos: number; atLeast: boolean; headline: string;
  counts: { finished: number; stuck: number; yes: number; other: number };
  finished: BriefItem[]; stuck: BriefItem[]; yes: BriefItem[]; unread: { repo: string; error: string }[];
};
type Answer = { show: boolean; brief: Brief | null; seen: boolean; day: string };

type Props = {
  repo: string; data: LoopData;
  /** Open one item where the person decides about it: the review of a pull request, or the issue. */
  onPick: (i: BriefItem) => void;
};

/* The morning brief, at the top of the Inbox on the first visit of the day. Read from GitHub and counted by rule; each
   row opens the usual place, and nothing is approved or merged from here. "Got it" folds it away until tomorrow. */
export function BriefCard({ repo, data, onPick }: Props) {
  const [a, setA] = useState<Answer | null>(null);
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const asked = useRef(false);

  const load = async (fresh = false) => {
    setBusy(true); setError("");
    try { const r = await api<Answer>(`/api/brief?tz=${q(zone())}${repo ? `&repo=${q(repo)}` : ""}${fresh ? "&fresh=1" : ""}`); setA(r); if (!fresh) setOpen(!r.seen); }
    catch (e) { setError(errMsg(e)); }
    setBusy(false);
  };
  useEffect(() => { if (asked.current) return; asked.current = true; void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const b = a?.brief;
  if (!a?.show || !b) return null;
  const gotIt = () => { setOpen(false); setA({ ...a, seen: true }); void api("/api/brief/seen", { tz: zone() }).catch(() => {}); };
  // In the repository on screen the live inbox says what is still waiting: an item that left it has been dealt with.
  const live = new Set(data.inbox.map((i) => i.id));
  const handled = (i: BriefItem) => !!i.id && i.repo.toLowerCase() === repo.toLowerCase() && data.repo === repo && !live.has(i.id);
  const many = b.repos > 1 || b.unread.length > 0;

  const group = (title: string, ring: RingState, items: BriefItem[], count: number) => count > 0 && (
    <div>
      <h3 className="px-2 pt-1.5 text-[12px] font-medium text-muted-foreground">{title} <span className="font-normal tabular-nums">{b.atLeast && ring === "done" ? `${count}+` : count}</span></h3>
      <ul>
        {items.map((i) => {
          const gone = handled(i);
          return (
            <li key={`${i.repo}:${i.id}:${i.pr}:${i.issue}`}>
              <button type="button" onClick={() => onPick(i)}
                className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-11">
                <StateRing state={gone ? "done" : ring} className="mt-[3px]" />
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-[13.5px] leading-snug", gone && "text-muted-foreground line-through")}>{i.title}</span>
                  <span className="block truncate text-[12.5px] leading-snug text-muted-foreground">{gone ? "Dealt with since" : i.note}{many && ` · ${i.repo}`}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {count > items.length && <p className="px-2 pb-1 text-[12.5px] text-muted-foreground">and {count - items.length} more</p>}
    </div>
  );

  return (
    <section aria-label="Morning brief" data-testid="brief" className="mb-2 rounded-xl bg-muted/50 p-1">
      <h2>
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}
          className="flex min-h-8 w-full items-center gap-1.5 rounded-lg px-2 text-left text-[13px] font-medium outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-11">
          <SunriseIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          Morning brief
          {!open && <span className="min-w-0 flex-1 truncate font-normal text-muted-foreground">{b.headline}</span>}
          <ChevronRightIcon aria-hidden className={cn("ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform duration-150", open && "rotate-90")} />
        </button>
      </h2>
      {open && (
        <div className="animate-in fade-in duration-150">
          <p className="px-2 pb-1 pt-0.5 text-[14px] font-medium leading-snug [overflow-wrap:anywhere]">{b.headline}</p>
          {group("Need your yes", "ready", b.yes, b.counts.yes)}
          {group("Stuck", "needs", b.stuck, b.counts.stuck)}
          {group("Finished", "done", b.finished, b.counts.finished)}
          <p className="px-2 pt-1.5 text-[12.5px] leading-snug text-muted-foreground [overflow-wrap:anywhere]">
            The last {ago(b.since)}, from {b.repos} {b.repos === 1 ? "repository" : "repositories"}. Counted {ago(b.at)} ago.
            {b.counts.other > 0 && ` ${b.counts.other} more ${b.counts.other === 1 ? "was" : "were"} closed without being finished.`}
            {b.atLeast && " A repository had more closed items than one page holds, so there may be more finished."}
          </p>
          {b.unread.map((u) => <p key={u.repo} className="px-2 pt-1 text-[12.5px] leading-snug text-destructive [overflow-wrap:anywhere]">{u.repo} could not be read, so it is not counted. {u.error}</p>)}
          {error && <p role="alert" className="px-2 pt-1 text-[12.5px] text-destructive [overflow-wrap:anywhere]">{error}</p>}
          <div className="flex items-center gap-1 px-1 pb-1 pt-2">
            {!a.seen && <Button type="button" size="sm" variant="outline" className="pointer-coarse:h-9 pointer-coarse:px-3" onClick={gotIt}>Got it</Button>}
            <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-9 pointer-coarse:px-3" disabled={busy} onClick={() => void load(true)}><RefreshCwIcon className={cn(busy && "animate-spin motion-reduce:animate-none")} />Look again</Button>
          </div>
        </div>
      )}
    </section>
  );
}
