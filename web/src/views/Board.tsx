import { useEffect, useState, type DragEvent } from "react";
import { CornerDownRightIcon, PlusIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { AvatarStack, CommentCount, LabelChip, MilestoneTag, StateIcon, SubProgress, visibleLabels } from "@/components/issue-bits";
import { useViewChanged } from "@/components/toasts";
import { cn } from "@/lib/utils";
import type { Issue } from "@/lib/api";

type Props = {
  columns: string[]; prefix: string; issues: Issue[];
  /** True when a filter is hiding some issues (changes the empty-lane hint). */
  filtered: boolean;
  onOpen: (n: number) => void;
  onMove: (n: number, column: string) => void;
  onNew: (column: string) => void;
};

const DRAG_TYPE = "application/x-gh-board-issue";
/* Lane accent dots, by position; the last lane (which closes issues) always gets the "done" colour. */
const DOTS = ["bg-muted-foreground/50", "bg-sky-500", "bg-amber-500", "bg-fuchsia-500", "bg-teal-500"];
/* Sizes follow the board's own width (container units), so the board also fits a side panel next to the chat. */
export const laneCls = "relative flex h-full w-[85cqw] max-w-[340px] shrink-0 snap-center flex-col rounded-xl bg-lane @2xl:snap-align-none";
export const boardCls = "@container scroll-thin flex h-full min-h-0 snap-x snap-mandatory gap-2.5 overflow-x-auto overflow-y-hidden px-3 pb-3 @2xl:snap-none @3xl:px-5 @3xl:pb-4";
export const cardCls = "cursor-pointer select-none rounded-lg bg-card px-3 py-2.5 text-left shadow-card outline-none transition-shadow duration-150 hover:shadow-card-hover focus-visible:ring-2 focus-visible:ring-ring/50";
export const laneHeadCls = "flex min-h-9 shrink-0 items-center gap-2 px-3 pt-1";
export const metaLineCls = "mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] leading-[18px] text-muted-foreground";
const MAX_LABELS = 3; // the rest are named in a tooltip and in the issue itself
const classicLane = cn(laneCls, "@2xl:w-auto @2xl:min-w-[248px] @2xl:max-w-[380px] @2xl:flex-1");

function Card({ issue, prefix, dragging, onOpen, onDragStart, onDragEnd }: {
  issue: Issue; prefix: string; dragging: boolean; onOpen: () => void;
  onDragStart: (e: DragEvent<HTMLElement>) => void; onDragEnd: () => void;
}) {
  const labels = visibleLabels(issue, prefix);
  return (
    <article
      role="button"
      tabIndex={0}
      draggable
      aria-label={`#${issue.number} ${issue.title}`}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } }}
      className={cn(cardCls, "active:cursor-grabbing", dragging && "opacity-40 shadow-none")}
    >
      <div className="flex items-start gap-2">
        <p className={cn("min-w-0 flex-1 text-[13.5px] font-medium leading-snug text-card-foreground [overflow-wrap:anywhere]", issue.state === "closed" && "font-normal text-muted-foreground")}>{issue.title}</p>
        <AvatarStack logins={issue.assignees} size={18} />
      </div>
      <div className={metaLineCls}>
        {issue.state === "closed" && <StateIcon state={issue.state} />}
        <span className="tabular-nums">#{issue.number}</span>
        {issue.parent ? <span className="inline-flex items-center gap-0.5" title={`Sub-issue of #${issue.parent}`}><CornerDownRightIcon aria-hidden className="size-3" />#{issue.parent}</span> : null}
        {labels.slice(0, MAX_LABELS).map((l) => <LabelChip key={l.name} label={l} />)}
        {labels.length > MAX_LABELS && <span title={labels.slice(MAX_LABELS).map((l) => l.name).join(", ")}>+{labels.length - MAX_LABELS}</span>}
        <SubProgress sub={issue.sub} />
        <CommentCount count={issue.comments} />
        <MilestoneTag milestone={issue.milestone} />
      </div>
    </article>
  );
}

/* A long column draws its first cards; the rest are one press away, so a board of hundreds stays quick. */
export const PAGE = 30;
export const ShowMore = ({ shown, total, onMore }: { shown: number; total: number; onMore: () => void }) => (
  <button type="button" onClick={onMore}
    className="flex min-h-9 shrink-0 items-center justify-center rounded-lg text-[12.5px] text-muted-foreground outline-none hover:bg-accent/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-11">
    Show more <span className="ml-1 tabular-nums">({total - shown} of {total} not shown)</span>
  </button>
);

export function Board({ columns, prefix, issues, filtered, onOpen, onMove, onNew }: Props) {
  useViewChanged();
  const [pages, setPages] = useState<Record<string, number>>({});
  const [over, setOver] = useState<string | null>(null);
  const [dragging, setDragging] = useState<{ number: number; from: string } | null>(null);
  const last = columns[columns.length - 1];
  const shape = columns.map((c) => issues.filter((i) => i.column === c).length).join(",");
  useEffect(() => { if (!filtered) rememberBoard(columns, issues); }, [shape, filtered]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={boardCls} role="list" aria-label="Board columns">
      {columns.map((col, idx) => {
        const items = issues.filter((i) => i.column === col);
        const limit = (pages[col] ?? 1) * PAGE;
        const target = !!dragging && dragging.from !== col;
        const active = target && over === col;
        return (
          <section
            key={col}
            role="listitem"
            aria-label={`${col}, ${items.length} issue${items.length === 1 ? "" : "s"}`}
            className={cn(classicLane, "transition-colors", active && "bg-accent ring-1 ring-ring/50")}
            onDragOver={(e) => { if (!e.dataTransfer.types.includes(DRAG_TYPE)) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (over !== col) setOver(col); }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === col ? null : o)); }}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null); setDragging(null);
              const n = Number(e.dataTransfer.getData(DRAG_TYPE));
              if (n) onMove(n, col);
            }}
          >
            <header className={laneHeadCls}>
              <span aria-hidden className={cn("size-1.5 rounded-full", col === last && columns.length > 1 ? "bg-done" : DOTS[idx % DOTS.length])} />
              <h2 className="truncate text-[13px] font-medium">{col}</h2>
              <span className="text-[12px] tabular-nums text-muted-foreground">{items.length}</span>
              <button type="button" aria-label={`New issue in ${col}`} title={`New issue in ${col}`} onClick={() => onNew(col)}
                className="ml-auto flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:size-11">
                <PlusIcon className="size-4" />
              </button>
            </header>
            <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-contain px-1.5 pb-1.5 pt-0.5">
              {items.slice(0, limit).map((i) => (
                <Card
                  key={i.number} issue={i} prefix={prefix} dragging={dragging?.number === i.number}
                  onOpen={() => onOpen(i.number)}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(DRAG_TYPE, String(i.number));
                    e.dataTransfer.setData("text/plain", `#${i.number} ${i.title}`);
                    e.dataTransfer.effectAllowed = "move";
                    setDragging({ number: i.number, from: col });
                  }}
                  onDragEnd={() => { setDragging(null); setOver(null); }}
                />
              ))}
              {items.length > limit && <ShowMore shown={limit} total={items.length} onMore={() => setPages((p) => ({ ...p, [col]: (p[col] ?? 1) + 1 }))} />}
              {(items.length === 0 || target) && (
                <div className={cn(
                  "flex shrink-0 items-center justify-center rounded-lg px-3 text-center text-[12.5px] text-muted-foreground transition-colors",
                  items.length === 0 ? "min-h-20 flex-1" : "min-h-12",
                  target && "border border-dashed border-input", active && "border-ring text-foreground",
                )}>
                  {target ? (col === last ? "Drop to move here and close" : "Drop to move here") : filtered ? "No matching issues" : col === last ? "Nothing done yet. Issues dropped here are closed." : window.matchMedia("(pointer: coarse)").matches ? "No issues." : "No issues. Drag a card here."}
                </div>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

const SKELETON = [3, 2, 4, 1, 2];
/* How many cards each column held last time, so the placeholders have the same shape as what is about to arrive. */
const COUNTS = "gh-board:board-shape";
export function rememberBoard(columns: string[], issues: Issue[]) {
  try { localStorage.setItem(COUNTS, JSON.stringify(Object.fromEntries(columns.map((c) => [c, issues.filter((i) => i.column === c).length])))); } catch { /* private mode */ }
}
const remembered = (): Record<string, number> => { try { return JSON.parse(localStorage.getItem(COUNTS) || "{}") || {}; } catch { return {}; } };
export function BoardSkeleton({ columns }: { columns: string[] }) {
  const cols = columns.length ? columns : ["Backlog", "Todo", "In progress", "Review", "Done"];
  const was = remembered();
  return (
    <div className={boardCls} aria-busy="true" aria-label="Loading board">
      {cols.map((col, i) => (
        <section key={col} className={classicLane}>
          <header className={laneHeadCls}>
            <span className="size-1.5 rounded-full bg-muted-foreground/30" />
            <h2 className="text-[13px] font-medium text-muted-foreground">{col}</h2>
          </header>
          <div className="flex flex-col gap-1.5 overflow-hidden px-1.5 pb-1.5 pt-0.5">
            {Array.from({ length: Math.min(6, was[col] ?? SKELETON[i % SKELETON.length]) }, (_, k) => (
              <div key={k} className="rounded-lg bg-card px-3 py-3 shadow-card">
                <Skeleton className="h-3.5 w-full" />
                <Skeleton className="mt-1.5 h-3.5 w-2/3" />
                <Skeleton className="mt-2.5 h-3 w-24" />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
