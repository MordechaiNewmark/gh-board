import { useEffect, useRef } from "react";
import { BotIcon, InboxIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, SectionLabel } from "@/components/issue-bits";
import { CiChip } from "@/loop/bits";
import { Review } from "@/loop/Review";
import { ago, type InboxItem, type InboxKind, type LoopData } from "@/lib/loop";
import { cn } from "@/lib/utils";

/* The group's dot is the only colour: red for what waits on a decision, amber for what is going wrong. */
const KIND: Record<InboxKind, { title: string; dot: string }> = {
  "needs-human": { title: "Needs you", dot: "bg-destructive" },
  merge: { title: "Ready to merge", dot: "bg-success" },
  "ci-failed": { title: "Failing checks", dot: "bg-orange-500" },
  "stale-claim": { title: "Stale claims", dot: "bg-amber-500" },
};
const ORDER: InboxKind[] = ["needs-human", "merge", "ci-failed", "stale-claim"];
/* Below this width the list and the review take turns (a phone, or the panel beside the chat). */
const TWO_PANES = 720;

type Props = {
  repo: string; data: LoopData; readOnly?: boolean;
  /** Selected item id, or "pr-<n>" when a PR was opened from the board. */
  selected: string; onSelect: (id: string) => void;
  onOpenIssue: (n: number) => void; onDone: (message: string) => void;
};

/* What waits on the human, most urgent first, with the evidence-first review beside it. */
export function Inbox({ repo, data, readOnly, selected, onSelect, onOpenIssue, onDone }: Props) {
  const items = data.inbox;
  const direct = /^pr-(\d+)$/.exec(selected);
  const current = items.find((i) => i.id === selected) ?? null;
  const pr = direct ? Number(direct[1]) : current?.pr ?? null;
  const root = useRef<HTMLDivElement>(null);
  // With room for two panes something is always shown on the right: default to the first item.
  useEffect(() => { if (!selected && items.length && (root.current?.clientWidth ?? 0) >= TWO_PANES) onSelect(items[0].id); }, [selected, items, onSelect]);

  const detail = pr ? (
    <Review repo={repo} number={pr} readOnly={readOnly} onBack={() => onSelect("")} onOpenIssue={onOpenIssue} onDone={(m) => { onSelect(""); onDone(m); }} />
  ) : current ? (
    <EmptyState icon={<BotIcon />} title={current.title} action={<div className="flex gap-2"><Button variant="ghost" className="@[720px]:hidden" onClick={() => onSelect("")}>Back to inbox</Button><Button variant="outline" onClick={() => current.issue && onOpenIssue(current.issue)}>Open issue #{current.issue}</Button></div>}>
      {current.detail}
    </EmptyState>
  ) : null;

  if (!items.length && !pr) return <EmptyState icon={<InboxIcon />} title="Nothing needs you">No escalations, no approved pull requests waiting, no failing checks and no stale claims in {repo}.</EmptyState>;

  return (
    <div ref={root} className="@container h-full min-h-0">
      <div className="flex h-full min-h-0">
        <div className={cn("scroll-thin min-h-0 w-full shrink-0 overflow-y-auto px-1.5 pb-3 @[720px]:w-[320px] @[720px]:border-r md:px-3", (pr || current) && "hidden @[720px]:block")}>
          {ORDER.filter((k) => items.some((i) => i.kind === k)).map((k) => {
            const K = KIND[k];
            const group = items.filter((i) => i.kind === k);
            return (
              <section key={k} aria-label={K.title} className="mt-3 first:mt-0">
                <SectionLabel className="sticky top-0 z-[1] bg-background px-2 py-1.5" aside={<span className="tabular-nums">{group.length}</span>}>
                  <span aria-hidden className={cn("mr-1.5 inline-block size-1.5 rounded-full align-middle", K.dot)} />{K.title}
                </SectionLabel>
                <ul>
                  {group.map((i: InboxItem) => (
                    <li key={i.id}>
                      <button type="button" onClick={() => onSelect(i.id)} aria-current={selected === i.id ? "true" : undefined}
                        className={cn("flex w-full flex-col gap-0.5 rounded-lg px-2 py-2 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40", selected === i.id && "bg-selected hover:bg-selected")}>
                        <span className="text-[13.5px] leading-snug [overflow-wrap:anywhere]">{i.title}</span>
                        <span className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted-foreground">
                          {i.pr ? <span>PR #{i.pr}</span> : <span>#{i.issue}</span>}
                          {i.pr && i.issue && <span>· task #{i.issue}</span>}
                          {i.ci && <CiChip ci={i.ci} />}
                          <span className="ml-auto shrink-0 tabular-nums">{ago(i.at)}</span>
                        </span>
                        <span className="text-[12.5px] leading-snug text-muted-foreground">{i.detail}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
        <div className={cn("min-h-0 min-w-0 flex-1", !(pr || current) && "hidden @[720px]:block")}>
          {detail ?? <EmptyState icon={<InboxIcon />} title="Pick an item">The review opens here, evidence first.</EmptyState>}
        </div>
      </div>
    </div>
  );
}
