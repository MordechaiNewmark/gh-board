import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, GitPullRequestIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { LabelChip } from "@/components/issue-bits";
import { StateRing } from "@/components/state-ring";
import { cap, errorsOf, lastShape, rememberSnapshot, saveShape, say, sizeWord, toneText, type Shape } from "@/loop/plain";
import { useViewChanged } from "@/components/toasts";
import { cn } from "@/lib/utils";
import type { LoopCard, LoopData, LoopStateId } from "@/lib/loop";
import { boardCls, cardCls, laneCls, laneHeadCls, ShowMore } from "./Board";

type Props = {
  data: LoopData; filter: string;
  onOpen: (n: number) => void;
  /** Open the review of a pull request. */
  onReview: (pr: number) => void;
  /** Hand a prompt to the planner chat. */
  onAsk: (prompt: string) => void;
};
type LaneId = keyof Shape;
type Group = { state: LoopStateId; title: string; cards: LoopCard[] };

/* Three lanes by who has to act, then two that are only looked at now and then. */
const LANES: { id: LaneId; title: string; hint: string; empty: string; states: [LoopStateId, string][]; rail?: boolean }[] = [
  { id: "needs", title: "Needs you", hint: "A decision or a merge that only you can make.", empty: "Nothing waits on you.", states: [["needs-human", "Needs your decision"], ["approved", "Ready to merge"]] },
  { id: "doing", title: "In progress", hint: "Agents are on these. Nothing for you to do.", empty: "No agent is working right now.", states: [["changes-requested", "Agent is fixing it"], ["in-review", "In review"], ["claimed", "Being built"]] },
  { id: "ready", title: "Ready", hint: "An agent picks these up the next time the loop runs.", empty: "Nothing is ready to start.", states: [["ready", "Ready"]] },
  { id: "blocked", title: "Blocked", hint: "Each starts by itself when the tasks it waits for are done.", empty: "Nothing is blocked.", states: [["blocked", "Blocked"]], rail: true },
  { id: "done", title: "Done", hint: "Merged and closed, newest first.", empty: "Nothing done yet.", states: [["done", "Done"]], rail: true },
];
const PAGE = 30;
/* Below this width (a phone, or the panel beside the chat) the lanes become one folding list. */
const ONE_LIST = 620;
const lane = cn(laneCls, "w-auto max-w-none @2xl:min-w-[264px] @2xl:max-w-[440px] @2xl:flex-1");
const ease = "ease-[cubic-bezier(0.2,0.8,0.2,1)]";
const plural = (n: number) => `${n} task${n === 1 ? "" : "s"}`;

function Card({ card, bare, onOpen, onReview, onAsk }: { card: LoopCard; bare: boolean } & Pick<Props, "onOpen" | "onReview" | "onAsk">) {
  const s = say(card);
  const errors = errorsOf(card);
  const notes = card.open && card.state !== "done" ? card.lint?.problems.filter((p) => p.level === "warn") ?? [] : [];
  const first = errors[0] ?? notes[0];
  // Under a heading that already says the state, only what is particular to this card is left.
  const head = bare && s.tone !== "warn" && s.tone !== "bad" ? "" : s.text;
  const status = head ? <><span className={cn("font-medium", toneText[s.tone])}>{head}</span>{s.detail && <span> · {s.detail}</span>}</> : s.detail ? <span>{cap(s.detail)}</span> : null;
  const facts = [card.module, card.size && sizeWord(card.size)].filter(Boolean).join(" · ");
  return (
    <article
      role="button" tabIndex={0} aria-label={`#${card.number} ${card.title}`}
      onClick={() => onOpen(card.number)}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onOpen(card.number); } }}
      className={cardCls}
    >
      <p className={cn("text-[13.5px] font-medium leading-snug text-card-foreground [overflow-wrap:anywhere]", !card.open && "font-normal text-muted-foreground")}>{card.title}</p>
      {status && (errors.length > 0 && card.state === "ready" ? (
        <button type="button" onClick={(e) => { e.stopPropagation(); onAsk(`Issue #${card.number} is not ready for the delivery loop. Fix it with update_issue:\n${[...errors, ...notes].map((p) => `- ${p.message}`).join("\n")}`); }}
          className="mt-1 flex min-w-0 max-w-full items-start gap-1.5 rounded text-left text-[12.5px] leading-[18px] text-muted-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-9">
          <StateRing state={s.ring} className="mt-[2px]" /><span className="min-w-0 [overflow-wrap:anywhere]">{status}</span>
        </button>
      ) : (
        <p className="mt-1 flex min-w-0 items-start gap-1.5 text-[12.5px] leading-[18px] text-muted-foreground"><StateRing state={s.ring} className="mt-[2px]" /><span className="min-w-0 [overflow-wrap:anywhere]">{status}</span></p>
      ))}
      {/* What is missing, in words on the card: no hover needed. */}
      {first && card.state !== "done" && (
        <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-muted-foreground [overflow-wrap:anywhere]">
          {!errors.length && (notes.length > 1 ? `${notes.length} notes: ` : "Note: ")}{first.message}
        </p>
      )}
      <div className="mt-1 flex min-w-0 items-center gap-x-2 text-[12px] leading-[18px] text-muted-foreground">
        <span className="shrink-0 tabular-nums">#{card.number}</span>
        {facts && <span className="min-w-0 truncate">{facts}</span>}
        {card.labels.slice(0, 2).map((l) => <LabelChip key={l.name} label={l} />)}
        {card.pr && (
          <button type="button" onClick={(e) => { e.stopPropagation(); onReview(card.pr!.number); }} aria-label={`Review pull request #${card.pr.number}`}
            className="ml-auto inline-flex shrink-0 items-center gap-1 rounded font-medium text-foreground/80 underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-9">
            <GitPullRequestIcon aria-hidden className="size-3" />{card.state === "approved" || card.state === "needs-human" ? "Review" : `PR #${card.pr.number}`}
          </button>
        )}
      </div>
    </article>
  );
}

/* The epics, on one line. When they do not fit, the edge fades and a button says how to reach the rest. */
function Epics({ data, onOpen, onAsk }: Pick<Props, "data" | "onOpen" | "onAsk">) {
  const epics = data.epics.filter((e) => e.open);
  const strip = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = () => { const el = strip.current; if (el) setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 8); };
  useLayoutEffect(() => {
    measure();
    const el = strip.current; if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure); ro.observe(el);
    return () => ro.disconnect();
  }, [epics.length, data.unqueued.length]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!epics.length && !data.unqueued.length) return null;
  return (
    <div className="relative shrink-0">
      <div ref={strip} onScroll={measure} className="scroll-thin flex items-center gap-1 overflow-x-auto px-1.5 pb-1.5 md:px-3.5" aria-label="Epics">
        {epics.map((e) => (
          <button key={e.number} type="button" onClick={() => onOpen(e.number)} aria-label={`${e.title.replace(/^Epic:\s*/i, "")}: ${e.closed} of ${e.total} tasks done`}
            className="flex h-7 shrink-0 items-center gap-2 rounded-md px-1.5 text-[12.5px] outline-none hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:h-11">
            <span className="max-w-[180px] truncate">{e.title.replace(/^Epic:\s*/i, "")}</span>
            <span aria-hidden className="h-1 w-10 overflow-hidden rounded-full bg-accent"><span className="block h-full rounded-full bg-done" style={{ width: `${e.total ? (e.closed / e.total) * 100 : 0}%` }} /></span>
            <span className="tabular-nums text-muted-foreground">{e.closed}/{e.total}</span>
          </button>
        ))}
        {data.unqueued.length > 0 && (
          <button type="button"
            onClick={() => onAsk(`These open issues are not labeled \`task\`, so the delivery loop ignores them: ${data.unqueued.slice(0, 20).map((u) => `#${u.number}`).join(", ")}. Read them and propose how to turn each into loop-ready tasks (or say which are not work items).`)}
            className="flex h-7 shrink-0 items-center rounded-md px-1.5 text-[12.5px] text-muted-foreground outline-none hover:bg-accent/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:h-11">
            {data.unqueued.length} issue{data.unqueued.length === 1 ? " is" : "s are"} not {data.unqueued.length === 1 ? "a task" : "tasks"} yet · ask the planner
          </button>
        )}
      </div>
      {more && (
        <div className="pointer-events-none absolute inset-y-0 right-0 flex items-start bg-gradient-to-l from-background from-60% to-transparent pl-10 pr-1.5 md:pr-3.5">
          <button type="button" aria-label="Show more epics" title="More epics" onClick={() => strip.current?.scrollBy({ left: strip.current.clientWidth * 0.7, behavior: "smooth" })}
            className="pointer-events-auto flex h-7 items-center gap-0.5 rounded-md px-1.5 text-[12.5px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:h-11">
            More<ChevronRightIcon aria-hidden className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

/* The live loop, sorted by who has to act. The loop moves the cards, not the user. */
export function LoopBoard({ data, filter, onOpen, onReview, onAsk }: Props) {
  useViewChanged();
  const root = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth < ONE_LIST);
  const [open, setOpen] = useState<Partial<Record<LaneId, boolean>>>({});
  const [pages, setPages] = useState<Partial<Record<LaneId, number>>>({});
  useLayoutEffect(() => {
    const el = root.current; if (!el) return;
    const fit = () => setNarrow(el.clientWidth < ONE_LIST);
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fit); ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const f = filter.trim().toLowerCase();
  const match = (c: LoopCard) => !f || `${c.title} #${c.number} ${c.module} size:${c.size} ${c.labels.map((l) => l.name).join(" ")} ${c.assignees.map((a) => `@${a}`).join(" ")} ${c.pr ? `pr #${c.pr.number}` : ""}`.toLowerCase().includes(f);
  const byNum = new Map(data.cards.map((c) => [c.number, c]));
  // The server lists the 30 most recent done tasks; the older ones follow, so "Show more" reaches them all.
  const inState = (id: LoopStateId) => {
    const listed = (data.columns.find((c) => c.id === id)?.cards ?? []).map((n) => byNum.get(n)!).filter(Boolean);
    const rest = id === "done" ? data.cards.filter((c) => c.state === "done" && !listed.includes(c)).sort((a, b) => b.updated_at.localeCompare(a.updated_at)) : [];
    return [...listed, ...rest].filter(match);
  };
  const lanes = LANES.map((l) => { const groups: Group[] = l.states.map(([state, title]) => ({ state, title, cards: inState(state) })).filter((g) => g.cards.length); return { ...l, groups, count: groups.reduce((n, g) => n + g.cards.length, 0) }; });
  const count = (id: LaneId) => lanes.find((l) => l.id === id)!.count;
  const shape = Object.fromEntries(lanes.map((l) => [l.id, l.count])) as Shape;
  useEffect(() => { rememberSnapshot(data); }, [data]);
  useEffect(() => { if (!f) saveShape(data.repo, shape); }, [data.repo, f, JSON.stringify(shape)]); // eslint-disable-line react-hooks/exhaustive-deps

  // On a phone, what you act on is open; the rest folds. With nothing to act on, Ready is the first thing to read. A filter opens what it found.
  const isOpen = (id: LaneId) => open[id] ?? (f ? count(id) > 0 : narrow ? id === "needs" || id === "doing" || (id === "ready" && !count("needs") && !count("doing")) : !LANES.find((l) => l.id === id)!.rail);
  const toggle = (id: LaneId) => setOpen((o) => ({ ...o, [id]: !isOpen(id) }));

  const cards = (l: (typeof lanes)[number]) => {
    const limit = (pages[l.id] ?? 1) * PAGE;
    let left = limit;
    const titled = l.id === "doing";
    return (
      <>
        {l.groups.map((g) => {
          const part = g.cards.slice(0, Math.max(0, left)); left -= part.length;
          if (!part.length) return null;
          return (
            <div key={g.state} role="group" aria-label={g.title} className="flex flex-col gap-1.5">
              {titled && <h3 className="px-1.5 pt-1.5 text-[12px] font-medium text-muted-foreground first:pt-0">{g.title} <span className="font-normal tabular-nums">{g.cards.length}</span></h3>}
              {part.map((c) => <Card key={c.number} card={c} bare={titled} onOpen={onOpen} onReview={onReview} onAsk={onAsk} />)}
            </div>
          );
        })}
        {l.count > limit && <ShowMore shown={limit} total={l.count} onMore={() => setPages((p) => ({ ...p, [l.id]: (p[l.id] ?? 1) + 1 }))} />}
        {l.count === 0 && <div className="flex min-h-12 items-start justify-center px-3 pt-3 text-center text-[12.5px] text-muted-foreground">{f ? "No matching tasks" : l.empty}</div>}
      </>
    );
  };
  const total = (l: (typeof lanes)[number]) => l.count;

  return (
    <div ref={root} className="flex h-full min-h-0 flex-col">
      <Epics data={data} onOpen={onOpen} onAsk={onAsk} />
      {narrow ? (
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3" role="list" aria-label="Loop states">
          {lanes.map((l) => (
            <section key={l.id} role="listitem" aria-label={`${l.title}, ${plural(total(l))}`}>
              <h2 className="sticky top-0 z-[1] -mx-1 bg-background">
                <button type="button" aria-expanded={isOpen(l.id)} onClick={() => toggle(l.id)}
                  className="flex min-h-11 w-full items-center gap-2 rounded-md px-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
                  <ChevronRightIcon aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-150", isOpen(l.id) && "rotate-90")} />
                  <span className="text-[14px] font-medium">{l.title}</span>
                  <span className="text-[13px] tabular-nums text-muted-foreground">{total(l)}</span>
                </button>
              </h2>
              {isOpen(l.id) && <div className="flex flex-col gap-1.5 pb-3 animate-in fade-in duration-150">{cards(l)}</div>}
            </section>
          ))}
        </div>
      ) : (
        <div className={cn(boardCls, "flex-1 snap-none")} role="list" aria-label="Loop states">
          {lanes.map((l) => l.rail && !isOpen(l.id) ? (
            <section key={l.id} role="listitem" aria-label={`${l.title}, ${plural(total(l))}`} className={cn("h-full w-11 shrink-0 rounded-xl bg-lane transition-[width] duration-200", ease)}>
              <button type="button" aria-expanded={false} aria-label={`Show ${l.title.toLowerCase()}`} title={`Show ${l.title.toLowerCase()}`} onClick={() => toggle(l.id)}
                className="flex h-full w-full flex-col items-center gap-2 rounded-xl pt-2.5 text-muted-foreground outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40">
                <ChevronRightIcon aria-hidden className="size-4" />
                <span className="text-[13px] font-medium [writing-mode:vertical-rl]">{l.title} <span className="font-normal tabular-nums">{total(l)}</span></span>
              </button>
            </section>
          ) : (
            <section key={l.id} role="listitem" aria-label={`${l.title}, ${plural(total(l))}`} className={cn(lane, l.rail && "w-[272px] flex-none @2xl:flex-none", "transition-[width] duration-200", ease)}>
              <header className={laneHeadCls}>
                <h2 className="truncate text-[13px] font-medium">{l.title}</h2>
                <span className="text-[12px] tabular-nums text-muted-foreground">{total(l)}</span>
                <span className="sr-only">{l.hint}</span>
                {l.rail && (
                  <button type="button" aria-expanded aria-label={`Fold ${l.title.toLowerCase()} away`} title="Fold away" onClick={() => toggle(l.id)}
                    className="ml-auto flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40">
                    <ChevronDownIcon className="size-4 rotate-90" />
                  </button>
                )}
              </header>
              <div className={cn("scroll-thin flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-contain px-1.5 pb-1.5 pt-0.5", l.rail && "animate-in fade-in fill-mode-both delay-100 duration-150")}>{cards(l)}</div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

/* While the loop loads: the same lanes and rails, with as many cards as last time, so nothing moves when it arrives. */
export function LoopBoardSkeleton({ repo }: { repo: string }) {
  const s = lastShape(repo) ?? { needs: 1, doing: 2, ready: 3, blocked: 0, done: 0 };
  const narrow = typeof window !== "undefined" && window.innerWidth < ONE_LIST;
  const card = (k: number) => <div key={k} className="rounded-lg bg-card px-3 py-3 shadow-card"><Skeleton className="h-3.5 w-full" /><Skeleton className="mt-1.5 h-3.5 w-2/3" /><Skeleton className="mt-2.5 h-3 w-24" /></div>;
  const n = (id: LaneId) => Math.min(6, s[id]);
  if (narrow) return (
    <div className="px-3" aria-busy="true" aria-label="Loading board">
      {LANES.map((l) => (
        <div key={l.id}>
          <div className="flex min-h-11 items-center gap-2 px-1 text-[14px] font-medium text-muted-foreground"><ChevronRightIcon aria-hidden className="size-4" />{l.title}</div>
          {(l.id === "needs" || l.id === "doing") && <div className="flex flex-col gap-1.5 pb-3">{Array.from({ length: n(l.id) }, (_, k) => card(k))}</div>}
        </div>
      ))}
    </div>
  );
  return (
    <div className={cn(boardCls, "snap-none")} aria-busy="true" aria-label="Loading board">
      {LANES.map((l) => l.rail ? (
        <section key={l.id} className="flex h-full w-11 shrink-0 flex-col items-center gap-2 rounded-xl bg-lane pt-2.5 text-muted-foreground">
          <ChevronRightIcon aria-hidden className="size-4" /><span className="text-[13px] font-medium [writing-mode:vertical-rl]">{l.title}</span>
        </section>
      ) : (
        <section key={l.id} className={lane}>
          <header className={laneHeadCls}><h2 className="text-[13px] font-medium text-muted-foreground">{l.title}</h2></header>
          <div className="flex flex-col gap-1.5 overflow-hidden px-1.5 pb-1.5 pt-0.5">{Array.from({ length: n(l.id) }, (_, k) => card(k))}</div>
        </section>
      ))}
    </div>
  );
}
