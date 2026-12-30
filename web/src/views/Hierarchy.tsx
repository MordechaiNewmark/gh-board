import { useState, type ReactNode } from "react";
import { ChevronRightIcon, ListTreeIcon, PlusIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, LabelChip, visibleLabels } from "@/components/issue-bits";
import { StateRing } from "@/components/state-ring";
import { useViewChanged } from "@/components/toasts";
import { say, toneText, useSnapshot } from "@/loop/plain";
import { cn } from "@/lib/utils";
import type { Issue } from "@/lib/api";

type Props = {
  prefix: string; issues: Issue[]; filtered: boolean; onOpen: (n: number) => void; onAddSub: (parent: number) => void;
  /** With the repository, each row says where the delivery loop has it; without, it names its column. */
  repo?: string;
};
type Show = "open" | "done" | "all";
const TABS: [Show, string][] = [["open", "Open"], ["done", "Done"], ["all", "All"]];

/* The issues as an outline: what is open, under what it belongs to. Done work folds into one line. */
export function Hierarchy({ prefix, issues, filtered, onOpen, onAddSub, repo }: Props) {
  useViewChanged();
  const snap = useSnapshot(repo ?? "", !!repo);
  const [show, setShow] = useState<Show>("open");
  const [closed, setClosed] = useState<Set<number>>(new Set());
  const [doneOpen, setDoneOpen] = useState<Set<number>>(new Set());
  const have = new Set(issues.map((i) => i.number));
  const kids = new Map<number, Issue[]>();
  const cards = new Map((snap?.cards ?? []).map((c) => [c.number, c]));
  // A GitHub sub-issue sits under its parent. A task the loop tied to an epic ("Part of epic #N") sits under that epic.
  for (const i of issues) {
    const up = i.parent ?? cards.get(i.number)?.epic ?? 0;
    const p = up && up !== i.number && have.has(up) ? up : 0;
    kids.set(p, [...(kids.get(p) ?? []), i]);
  }
  // An issue belongs on a tab when it, or something under it, is in that state.
  const memo = new Map<string, boolean>();
  const has = (i: Issue, state: "open" | "closed", depth = 0): boolean => {
    const k = `${i.number}:${state}`;
    if (!memo.has(k)) memo.set(k, i.state === state || (depth < 8 && (kids.get(i.number) ?? []).some((c) => has(c, state, depth + 1))));
    return memo.get(k)!;
  };
  const flip = (set: (f: (s: Set<number>) => Set<number>) => void, n: number) => set((s) => { const next = new Set(s); if (next.has(n)) next.delete(n); else next.add(n); return next; });
  const parents = issues.filter((i) => (kids.get(i.number) ?? []).length > 0).map((i) => i.number);
  const allFolded = parents.length > 0 && parents.every((n) => closed.has(n));

  const row = (i: Issue, depth: number): ReactNode => {
    const all = depth < 8 ? kids.get(i.number) ?? [] : [];
    const children = show === "all" ? all : show === "open" ? all.filter((c) => has(c, "open")) : all.filter((c) => has(c, "closed"));
    // On the Open tab, finished children are one quiet line that opens.
    const done = show === "open" ? all.filter((c) => !has(c, "open")) : [];
    const open = !closed.has(i.number);
    const card = cards.get(i.number);
    const s = card ? say(card) : null;
    const word = i.state === "closed" ? "" : s ? s.text || "Ready" : i.column;
    const closedKids = all.filter((c) => c.state === "closed").length;
    const label = visibleLabels(i, prefix).find((l) => !/^(task|epic|size:|module:|status:|claim:|needs-human|agent-authored)/i.test(l.name));
    return (
      <li key={i.number} role="treeitem" aria-expanded={all.length ? open : undefined} aria-level={depth + 1}>
        <div className="group/row flex min-h-9 items-center gap-x-2 rounded-md pr-1 transition-colors hover:bg-accent/40 pointer-coarse:min-h-11" style={{ paddingLeft: depth * 22 }}>
          {all.length ? (
            <button type="button" aria-label={open ? "Collapse sub-issues" : "Expand sub-issues"} onClick={() => flip(setClosed, i.number)}
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:size-9">
              <ChevronRightIcon className={cn("size-3.5 transition-transform duration-150", open && "rotate-90")} />
            </button>
          ) : <span className="size-6 shrink-0 pointer-coarse:size-9" />}
          <button type="button" className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40" onClick={() => onOpen(i.number)}>
            {!all.length && <StateRing state={i.state === "closed" ? "done" : s?.ring ?? "open"} />}
            <span className={cn("truncate text-[13.5px]", all.length > 0 && "font-medium", i.state === "closed" && "font-normal text-muted-foreground")}>{i.title}</span>
            <span className="hidden shrink-0 text-[12px] tabular-nums text-muted-foreground @md:inline">#{i.number}</span>
            {label && <span className="hidden min-w-0 @md:inline-flex"><LabelChip label={label} /></span>}
          </button>
          {all.length > 0 ? (
            <span className="flex shrink-0 items-center gap-2 text-[12px] tabular-nums text-muted-foreground">
              <span aria-hidden className="hidden h-1 w-14 overflow-hidden rounded-full bg-accent @md:block"><span className="block h-full rounded-full bg-done" style={{ width: `${(closedKids / all.length) * 100}%` }} /></span>
              {closedKids} of {all.length} done
            </span>
          ) : word && <span className={cn("max-w-[45%] shrink-0 truncate text-[12px]", s ? toneText[s.tone] : "text-muted-foreground")}>{word}</span>}
          <button type="button" aria-label={`Add sub-issue to #${i.number}`} title="Add sub-issue" onClick={() => onAddSub(i.number)}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 pointer-fine:opacity-0 pointer-fine:focus-visible:opacity-100 pointer-fine:group-hover/row:opacity-100 pointer-coarse:size-9">
            <PlusIcon className="size-4" />
          </button>
        </div>
        {all.length > 0 && open && (children.length > 0 || done.length > 0) && (
          <ul role="group">
            {children.map((c) => row(c, depth + 1))}
            {done.length > 0 && (
              <li role="treeitem" aria-expanded={doneOpen.has(i.number)} aria-level={depth + 2}>
                <button type="button" onClick={() => flip(setDoneOpen, i.number)} style={{ marginLeft: (depth + 1) * 22 }}
                  className="flex min-h-8 items-center gap-2 rounded-md pl-1.5 pr-2 text-[12.5px] text-muted-foreground outline-none hover:bg-accent/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-11">
                  <ChevronRightIcon aria-hidden className={cn("size-3.5 transition-transform duration-150", doneOpen.has(i.number) && "rotate-90")} />{done.length} done
                </button>
                {doneOpen.has(i.number) && <ul role="group">{done.map((c) => row(c, depth + 1))}</ul>}
              </li>
            )}
          </ul>
        )}
      </li>
    );
  };

  const all = kids.get(0) ?? [];
  const roots = show === "all" ? all : all.filter((i) => has(i, show === "open" ? "open" : "closed"));
  const count = { open: issues.filter((i) => i.state === "open").length, done: issues.filter((i) => i.state === "closed").length, all: issues.length };
  return (
    <div className="@container scroll-thin h-full overflow-y-auto px-3 pb-4 md:px-5">
      <div className="mx-auto max-w-[800px]">
        <div className="mb-1 flex items-center gap-4 border-b">
          <div role="tablist" aria-label="Which issues" className="flex items-center gap-4">
            {TABS.map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={show === id} onClick={() => setShow(id)}
                className={cn("-mb-px flex min-h-9 items-center gap-1.5 border-b-2 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-11", show === id ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {label}{id !== "all" && <span className="font-normal tabular-nums text-muted-foreground">{count[id]}</span>}
              </button>
            ))}
          </div>
          {parents.length > 0 && (
            <button type="button" onClick={() => setClosed(allFolded ? new Set() : new Set(parents))}
              className="ml-auto flex min-h-7 items-center rounded-md px-1.5 text-[12.5px] text-muted-foreground outline-none hover:bg-accent/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-11">
              {allFolded ? "Unfold all" : "Fold all"}
            </button>
          )}
        </div>
        {roots.length ? (
          <>
            <ul role="tree" aria-label="Issue hierarchy">{roots.map((i) => row(i, 0))}</ul>
            <p className="mt-3 text-xs text-muted-foreground">Hierarchy uses GitHub sub-issues. Open an issue to change its parent.</p>
          </>
        ) : (
          <EmptyState icon={<ListTreeIcon />} title={filtered ? "No matching issues" : show === "open" && count.done ? "Nothing open" : show === "done" ? "Nothing done yet" : "No issues yet"}>
            {filtered ? "Nothing matches the current filter. Clear it to see every issue." : show === "open" && count.done ? "Every issue is closed. Done lists them." : show === "done" ? "Closed issues are listed here." : "Create an issue, then add sub-issues to build a hierarchy."}
          </EmptyState>
        )}
      </div>
    </div>
  );
}

/* The same column and row height as the outline, so nothing moves when the issues arrive. */
export function HierarchySkeleton() {
  return (
    <div className="px-3 md:px-5" aria-busy="true" aria-label="Loading issues">
      <div className="mx-auto max-w-[800px]">
        <div className="mb-1 flex h-9 items-center gap-4 border-b"><Skeleton className="h-3.5 w-14" /><Skeleton className="h-3.5 w-14" /><Skeleton className="h-3.5 w-8" /></div>
        {[0, 1, 1, 0, 1, 2, 0, 0].map((d, k) => (
          <div key={k} className="flex h-9 items-center gap-2 pr-1" style={{ paddingLeft: 30 + d * 22 }}>
            <Skeleton className="size-3.5 rounded-full" /><Skeleton className="h-3.5" style={{ width: `${30 + ((k * 17) % 35)}%` }} />
            <Skeleton className="ml-auto h-3 w-14" />
          </div>
        ))}
      </div>
    </div>
  );
}
