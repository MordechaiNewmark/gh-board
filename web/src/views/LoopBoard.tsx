import { BotIcon, CheckIcon, CircleAlertIcon, GitPullRequestIcon, HourglassIcon, RepeatIcon, UserIcon } from "lucide-react";
import { LabelChip } from "@/components/issue-bits";
import { CiChip, STATE_DOT, chip, tone } from "@/loop/bits";
import { cn } from "@/lib/utils";
import type { LoopCard, LoopData } from "@/lib/loop";
import { boardCls, cardCls, laneCls, laneHeadCls, metaLineCls } from "./Board";

type Props = {
  data: LoopData; filter: string;
  onOpen: (n: number) => void;
  /** Open the evidence-first review of a PR. */
  onReview: (pr: number) => void;
  /** Hand a prompt to the planner chat. */
  onAsk: (prompt: string) => void;
};

const loopLane = cn(laneCls, "max-w-[320px] @2xl:w-[272px] @2xl:max-w-none");
const fmtIdle = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))}m` : h < 48 ? `${Math.round(h)}h` : `${Math.round(h / 24)}d`);
const warnText = "text-amber-800 dark:text-amber-300";

function Card({ card, onOpen, onReview, onAsk }: { card: LoopCard } & Pick<Props, "onOpen" | "onReview" | "onAsk">) {
  const errors = card.lint?.problems.filter((p) => p.level === "error") ?? [];
  const warns = card.lint?.problems.filter((p) => p.level === "warn") ?? [];
  const gaps = card.lint ? [...errors, ...warns] : [];
  const waiting = card.state === "blocked" && card.blockedBy.length > 0;
  const lint = card.lint && (card.state === "ready" || card.state === "blocked" || gaps.length > 0);
  return (
    <article
      role="button" tabIndex={0} aria-label={`#${card.number} ${card.title}`}
      onClick={() => onOpen(card.number)}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onOpen(card.number); } }}
      className={cn(cardCls, card.state === "needs-human" && "ring-1 ring-destructive/50")}
    >
      <p className={cn("text-[13.5px] font-medium leading-snug text-card-foreground [overflow-wrap:anywhere]", !card.open && "font-normal text-muted-foreground")}>{card.title}</p>
      {/* One line of facts; colour only where something needs attention. */}
      <div className={metaLineCls}>
        <span className="tabular-nums">#{card.number}</span>
        {card.size && <span title={`size:${card.size}`}>{card.size}</span>}
        {card.module && <span className="min-w-0 truncate" title={`module:${card.module} (one task in flight per module)`}>{card.module}</span>}
        {card.epic && <span className="shrink-0" title={`Part of epic #${card.epic}`}>epic #{card.epic}</span>}
        {card.labels.map((l) => <LabelChip key={l.name} label={l} />)}
        {waiting && (
          <span className="inline-flex items-center gap-1"><HourglassIcon aria-hidden className="size-3 shrink-0" /><span>Waits for {card.blockedBy.map((d, i) => <span key={d.number}>{i > 0 && ", "}<span title={d.title} className="text-foreground/80">#{d.number}</span></span>)}</span></span>
        )}
        {card.claim && card.open && (
          <span className={cn("inline-flex min-w-0 items-center gap-1", card.claim.stale && warnText)}>
            {card.claim.kind === "agent" ? <BotIcon aria-hidden className="size-3.5 shrink-0" /> : <UserIcon aria-hidden className="size-3.5 shrink-0" />}
            <span className="truncate">{card.claim.kind === "agent" ? "Agent" : "Human"}{card.claim.by && <> as <span className="text-foreground/80">@{card.claim.by}</span></>} · idle {fmtIdle(card.claim.idleHours)}{card.claim.stale && " · stale"}</span>
          </span>
        )}
        {card.pr && (
          <>
            <button type="button" onClick={(e) => { e.stopPropagation(); onReview(card.pr!.number); }} title={`Review the evidence for PR #${card.pr.number}`}
              className="inline-flex items-center gap-1 rounded font-medium text-foreground/80 underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-9">
              <GitPullRequestIcon aria-hidden className="size-3" />PR #{card.pr.number}
            </button>
            <CiChip ci={card.pr.ci} />
            {card.pr.iteration > 0 && (
              <span className={cn(chip, card.pr.iteration >= card.pr.of ? tone.bad : tone.warn)} title={`Patch round ${card.pr.iteration} of ${card.pr.of}; after ${card.pr.of} the loop escalates to you`}>
                <RepeatIcon aria-hidden className="size-3" />patch {card.pr.iteration}/{card.pr.of}
              </span>
            )}
          </>
        )}
        {lint && (errors.length > 0 ? (
          <button type="button" title={gaps.map((p) => p.message).join("\n")}
            onClick={(e) => { e.stopPropagation(); onAsk(`Issue #${card.number} is not ready for the delivery loop. Fix it with update_issue:\n${gaps.map((p) => `- ${p.message}`).join("\n")}`); }}
            className={cn(chip, tone.bad, "outline-none hover:bg-destructive/20 focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-9")}>
            <CircleAlertIcon aria-hidden className="size-3" />Not ready · {errors.length} gap{errors.length === 1 ? "" : "s"}
          </button>
        ) : (
          <span className="inline-flex items-center gap-0.5" title="Has what the loop needs: executable criteria, size, module, status, valid dependencies"><CheckIcon aria-hidden className="size-3" />Loop-ready</span>
        ))}
        {lint && errors.length === 0 && warns.length > 0 && <span title={warns.map((p) => p.message).join("\n")}>{warns.length} note{warns.length === 1 ? "" : "s"}</span>}
      </div>
      {lint && errors.length > 0 && <p className="mt-0.5 truncate text-[12px] text-muted-foreground" title={errors[0].message}>{errors[0].message}</p>}
    </article>
  );
}

/* The live loop: one lane per state of the delivery-loop plugin. The loop moves the cards, not the user. */
export function LoopBoard({ data, filter, onOpen, onReview, onAsk }: Props) {
  const f = filter.trim().toLowerCase();
  const match = (c: LoopCard) => !f || `${c.title} #${c.number} ${c.module} size:${c.size} ${c.labels.map((l) => l.name).join(" ")} ${c.assignees.map((a) => `@${a}`).join(" ")} ${c.pr ? `pr #${c.pr.number}` : ""}`.toLowerCase().includes(f);
  const byNum = new Map(data.cards.map((c) => [c.number, c]));
  const epics = data.epics.filter((e) => e.open);
  return (
    <div className="flex h-full min-h-0 flex-col">
      {(epics.length > 0 || data.unqueued.length > 0) && (
        <div className="scroll-thin flex shrink-0 items-center gap-1 overflow-x-auto px-1.5 pb-1.5 md:px-3.5" aria-label="Epics">
          {epics.map((e) => (
            <button key={e.number} type="button" onClick={() => onOpen(e.number)} title={`Epic #${e.number}: ${e.closed} of ${e.total} tasks done`}
              className="flex h-7 shrink-0 items-center gap-2 rounded-md px-1.5 text-[12.5px] outline-none hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:h-11">
              <span className="max-w-[180px] truncate">{e.title.replace(/^Epic:\s*/i, "")}</span>
              <span aria-hidden className="h-1 w-10 overflow-hidden rounded-full bg-accent"><span className="block h-full rounded-full bg-done" style={{ width: `${e.total ? (e.closed / e.total) * 100 : 0}%` }} /></span>
              <span className="tabular-nums text-muted-foreground">{e.closed}/{e.total}</span>
            </button>
          ))}
          {data.unqueued.length > 0 && (
            <button type="button" title={data.unqueued.map((u) => `#${u.number} ${u.title}`).join("\n")}
              onClick={() => onAsk(`These open issues are not labeled \`task\`, so the delivery loop ignores them: ${data.unqueued.slice(0, 20).map((u) => `#${u.number}`).join(", ")}. Read them and propose how to turn each into loop-ready tasks (or say which are not work items).`)}
              className="flex h-7 shrink-0 items-center rounded-md px-1.5 text-[12.5px] text-muted-foreground outline-none hover:bg-accent/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:h-11">
              {data.unqueued.length} issue{data.unqueued.length === 1 ? "" : "s"} not in the loop · ask the planner
            </button>
          )}
        </div>
      )}
      <div className={cn(boardCls, "flex-1")} role="list" aria-label="Loop states">
        {data.columns.map((col) => {
          const items = col.cards.map((n) => byNum.get(n)!).filter((c) => c && match(c));
          const hint = col.label ? `${col.hint} (label ${col.label})` : col.hint;
          return (
            <section key={col.id} role="listitem" aria-label={`${col.title}, ${items.length} task${items.length === 1 ? "" : "s"}`} className={loopLane}>
              <header className={laneHeadCls} title={hint}>
                <span aria-hidden className={cn("size-1.5 rounded-full", STATE_DOT[col.id])} />
                <h2 className="truncate text-[13px] font-medium">{col.title}</h2>
                <span className="text-[12px] tabular-nums text-muted-foreground">{items.length}</span>
                <span className="sr-only">{hint}</span>
              </header>
              <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-contain px-1.5 pb-1.5 pt-0.5">
                {items.map((c) => <Card key={c.number} card={c} onOpen={onOpen} onReview={onReview} onAsk={onAsk} />)}
                {items.length === 0 && <div className="flex min-h-16 flex-1 items-start justify-center px-3 pt-4 text-center text-[12.5px] text-muted-foreground">{f ? "No matching tasks" : col.hint}</div>}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
