import { useCallback, useEffect, useRef, useState } from "react";
import { BotIcon, ChevronRightIcon, ExternalLinkIcon, InboxIcon, PinIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/issue-bits";
import { StateRing } from "@/components/state-ring";
import { ErrorText, useViewChanged } from "@/components/toasts";
import { Review } from "@/loop/Review";
import { StartRunDialog } from "@/loop/RunPanel";
import { rememberSnapshot, sayInbox, toneText, type AllInbox, type Suggestion } from "@/loop/plain";
import { api, errMsg, q } from "@/lib/api";
import { ago, isActive, type InboxItem, type LoopData, type LoopHandle } from "@/lib/loop";
import { cn } from "@/lib/utils";
import { BriefCard } from "@/daily/BriefCard";
import { VisitorInbox } from "@/share/VisitorInbox";

/* Below this width the list and the review take turns (a phone, or the panel beside the chat). */
const TWO_PANES = 720;
const SCOPE = "gh-board:inbox-scope";
type Row = InboxItem & { repo: string };
/* An item picked in another repository: remembered across the switch, then opened when that repository has loaded. */
let pending: { repo: string; id: string } | null = null;

type Props = {
  repo: string; data: LoopData; readOnly?: boolean;
  /** Selected item id, or "pr-<n>" when a PR was opened from the board. */
  selected: string; onSelect: (id: string) => void;
  onOpenIssue: (n: number) => void; onDone: (message: string) => void;
  /** Show another repository. Without it, items of other repositories open on GitHub instead. */
  onSwitchRepo?: (repo: string) => void;
  /** Hand a prompt to the planner chat. */
  onAsk?: (prompt: string) => void;
  /** Open the Repo page (for "not set up yet"). */
  onOpenSetup?: () => void;
  /** The run state of this repository: with it, "Start" opens the usual confirmation. Without it, nothing here can start a run. */
  loop?: LoopHandle;
  onToast?: (text: string, kind?: "error" | "info") => void;
};

/* What waits on you, then what can wait, then what could be done next. The review opens beside it. */
export function Inbox({ repo, data, readOnly, selected, onSelect, onOpenIssue, onDone, onSwitchRepo, onAsk, onOpenSetup, loop, onToast }: Props) {
  useViewChanged();
  const [all, setAll] = useState(() => { try { return localStorage.getItem(SCOPE) === "all"; } catch { return false; } });
  const [box, setBox] = useState<AllInbox | null>(null);
  const [boxErr, setBoxErr] = useState("");
  const [loading, setLoading] = useState(false);
  const [waitOpen, setWaitOpen] = useState(false);
  const [start, setStart] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const ticket = useRef(0);

  const load = useCallback(async (fresh = false) => {
    const mine = ++ticket.current;
    setLoading(true); setBoxErr("");
    try { const b = await api<AllInbox>(`/api/inbox?repo=${q(repo)}${all ? "" : "&only=1"}${fresh ? "&fresh=1" : ""}`); if (mine === ticket.current) setBox(b); }
    catch (e) { if (mine === ticket.current) setBoxErr(errMsg(e)); }
    if (mine === ticket.current) setLoading(false);
  }, [repo, all]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { rememberSnapshot(data); }, [data]);
  const scope = (toAll: boolean) => { setAll(toAll); try { localStorage.setItem(SCOPE, toAll ? "all" : "this"); } catch { /* private mode */ } };

  // This repository's rows come from the live loop; the others from the gathered list.
  const here: Row[] = data.inbox.map((i) => ({ ...i, repo }));
  const items: Row[] = all && box ? [...here, ...box.items.filter((i) => i.repo.toLowerCase() !== repo.toLowerCase())].sort((a, b) => a.rank - b.rank || Date.parse(a.at || "") - Date.parse(b.at || "")) : here;
  const needs = items.filter((i) => sayInbox(i).waits);
  const wait = items.filter((i) => !sayInbox(i).waits);
  const direct = /^pr-(\d+)$/.exec(selected);
  const current = here.find((i) => i.id === selected) ?? null;
  const pr = direct ? Number(direct[1]) : current?.pr ?? null;

  // With room for two panes something is always shown on the right: default to the first item of this repository.
  useEffect(() => {
    if (pending && pending.repo === repo && data.repo === repo) { const id = pending.id; pending = null; if (here.some((i) => i.id === id)) { onSelect(id); return; } }
    const first = [...here].sort((a, b) => a.rank - b.rank)[0];
    if (!selected && first && (root.current?.clientWidth ?? 0) >= TWO_PANES) onSelect(first.id);
  }, [selected, repo, data, onSelect]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (i: Row) => {
    if (i.repo === repo) return onSelect(i.id);
    if (onSwitchRepo) { pending = { repo: i.repo, id: i.id }; onSwitchRepo(i.repo); }
    else window.open(`https://github.com/${i.repo}/${i.pr ? `pull/${i.pr}` : `issues/${i.issue}`}`, "_blank", "noopener");
  };
  const pin = async (name: string, on: boolean) => {
    try { const r = await api<{ pins: string[] }>("/api/inbox/pin", { repo: name, pinned: on }); setBox((b) => b && { ...b, pins: r.pins, repos: b.repos.map((x) => (x.repo === name ? { ...x, pinned: on } : x)) }); }
    catch (e) { onToast?.(errMsg(e), "error"); }
  };
  const dismiss = async (s: Suggestion) => {
    setBox((b) => b && { ...b, suggestions: b.suggestions.filter((x) => x.id !== s.id) });
    try { await api("/api/inbox/dismiss", { id: s.id }); } catch (e) { onToast?.(errMsg(e), "error"); void load(); }
  };
  // A run is offered only where one can start: this repository, nothing running, nothing missing, and a board that may write.
  const canStart = !!loop && !!onToast && !readOnly && !!loop.pre && !!loop.run && !loop.run.readOnly && !isActive(loop.run) && loop.pre.blockers.length === 0;
  const act = (s: Suggestion): { label: string; go: () => void } | null => {
    if (s.repo !== repo) return onSwitchRepo ? { label: `Go to ${s.repo.split("/")[1]}`, go: () => onSwitchRepo(s.repo) } : null;
    if (s.kind === "not-ready") return onAsk ? { label: "Ask the planner", go: () => onAsk(`${s.issues.length === 1 ? `Issue #${s.issues[0]} is` : `These issues are`} not ready for the delivery loop${s.issues.length === 1 ? "" : `: ${s.issues.map((n) => `#${n}`).join(", ")}`}. Read ${s.issues.length === 1 ? "it" : "each"} and fix what is missing with update_issue.`) } : null;
    // Start opens the usual confirmation and nothing more. Where something is missing first, the button leads to what is missing.
    if (s.kind === "ready-no-run") return s.action !== "run" ? null : canStart ? { label: "Start", go: () => setStart(true) } : loop?.pre?.blockers.length && onOpenSetup ? { label: "See what is missing", go: onOpenSetup } : null;
    if (s.kind === "epic-done") return { label: "Open it", go: () => onOpenIssue(s.issues[0]) };
    return onOpenSetup ? { label: "See what is missing", go: onOpenSetup } : null;
  };

  const row = (i: Row) => {
    const s = sayInbox(i);
    const on = i.repo === repo && selected === i.id;
    const away = i.repo !== repo;
    return (
      <li key={`${i.repo}:${i.id}`}>
        <button type="button" onClick={() => pick(i)} aria-current={on ? "true" : undefined}
          className={cn("flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-11", on && "bg-selected hover:bg-selected")}>
          <StateRing state={s.ring} className="mt-[3px]" />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate text-[13.5px] leading-snug">{i.title}</span>
              <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">{ago(i.at)}</span>
            </span>
            <span className="block truncate text-[12.5px] leading-snug text-muted-foreground">
              <span className={toneText[s.tone]}>{s.text}</span>{s.detail && ` · ${s.detail}`}
            </span>
            {all && <span className="mt-0.5 flex items-center gap-1 truncate text-[12px] text-muted-foreground">{i.repo}{away && !onSwitchRepo && <ExternalLinkIcon aria-hidden className="size-3" />}</span>}
          </span>
        </button>
      </li>
    );
  };
  const suggestions = box?.suggestions ?? [];
  const failed = (box?.repos ?? []).filter((r) => !r.ok);

  const detail = pr ? (
    <Review repo={repo} number={pr} readOnly={readOnly} onBack={() => onSelect("")} onOpenIssue={onOpenIssue} onDone={(m) => { onSelect(""); onDone(m); void load(true); }} />
  ) : current ? (
    <EmptyState icon={<BotIcon />} title={current.title} action={<div className="flex gap-2"><Button variant="ghost" className="@[720px]:hidden" onClick={() => onSelect("")}>Back to inbox</Button><Button variant="outline" onClick={() => current.issue && onOpenIssue(current.issue)}>Open issue #{current.issue}</Button></div>}>
      {current.detail}
    </EmptyState>
  ) : null;

  const tab = (toAll: boolean, label: string) => (
    <button type="button" role="radio" aria-checked={all === toAll} onClick={() => scope(toAll)}
      className={cn("h-7 rounded-md px-2 text-[12.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:h-9 pointer-coarse:px-3", all === toAll ? "bg-background font-medium text-foreground shadow-card" : "text-muted-foreground hover:text-foreground")}>{label}</button>
  );

  return (
    <div ref={root} className="@container h-full min-h-0">
      <div className="flex h-full min-h-0">
        <div className={cn("scroll-thin min-h-0 w-full shrink-0 overflow-y-auto px-1.5 pb-3 @[720px]:w-[340px] @[720px]:border-r md:px-3", (pr || current) && "hidden @[720px]:block")}>
          <BriefCard repo={repo} data={data} onPick={(i) => (i.id ? pick({ ...i, kind: "merge", rank: 0, detail: "" }) : i.repo !== repo ? window.open(`https://github.com/${i.repo}/${i.pr ? `pull/${i.pr}` : `issues/${i.issue}`}`, "_blank", "noopener") : i.pr ? onSelect(`pr-${i.pr}`) : i.issue && onOpenIssue(i.issue))} />
          <div className="flex items-center gap-2 px-1 pb-2">
            <div role="radiogroup" aria-label="Which repositories" className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5">{tab(false, "This repository")}{tab(true, "All")}</div>
            <button type="button" aria-label="Refresh the inbox" title="Refresh" onClick={() => void load(true)}
              className="ml-auto flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:size-11">
              <RefreshCwIcon className={cn("size-3.5", loading && "animate-spin motion-reduce:animate-none")} />
            </button>
          </div>

          <section aria-label="Needs you">
            <h2 className="sticky top-0 z-[1] flex min-h-8 items-center gap-1.5 bg-background px-2 text-[13px] font-medium">Needs you <span className="font-normal tabular-nums text-muted-foreground">{needs.length}</span></h2>
            {needs.length ? <ul>{needs.map(row)}</ul> : <p className="px-2 pb-2 pt-0.5 text-[13px] text-muted-foreground">{all && loading && !box ? "Looking in your repositories…" : `Nothing waits on you${all ? "" : ` in ${repo}`}.`}</p>}
          </section>

          {wait.length > 0 && (
            <section aria-label="Can wait" className="mt-2">
              <h2 className="sticky top-0 z-[1] bg-background">
                <button type="button" aria-expanded={waitOpen} onClick={() => setWaitOpen((o) => !o)}
                  className="flex min-h-8 w-full items-center gap-1.5 rounded-md px-1 text-left text-[13px] font-medium outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-11">
                  <ChevronRightIcon aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-150", waitOpen && "rotate-90")} />
                  Can wait <span className="font-normal tabular-nums text-muted-foreground">{wait.length}</span>
                  {!waitOpen && <span className="ml-1 truncate font-normal text-muted-foreground">the agents are still on these</span>}
                </button>
              </h2>
              {waitOpen && <ul className="animate-in fade-in duration-150">{wait.map(row)}</ul>}
            </section>
          )}

          {suggestions.length > 0 && (
            <section aria-label="Suggested next steps" className="mt-3 border-t pt-2">
              <h2 className="flex min-h-8 items-center px-2 text-[13px] font-medium">Suggested next steps</h2>
              <ul className="flex flex-col gap-1">
                {suggestions.map((s) => {
                  const a = act(s);
                  return (
                    <li key={s.id} className="flex items-start gap-2 rounded-lg px-2 py-1.5">
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13.5px] leading-snug [overflow-wrap:anywhere]">{s.title}</span>
                        <span className="block text-[12.5px] leading-snug text-muted-foreground [overflow-wrap:anywhere]">{s.detail}{all && <> · {s.repo}</>}</span>
                        {a && <Button type="button" size="xs" variant="outline" className="mt-1.5 pointer-coarse:h-9 pointer-coarse:px-3" onClick={a.go}>{a.label}</Button>}
                      </span>
                      <button type="button" aria-label={`Dismiss: ${s.title}`} title="Dismiss" onClick={() => void dismiss(s)}
                        className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:size-11">
                        <XIcon className="size-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <VisitorInbox repo={repo} all={all} readOnly={readOnly} onToast={onToast} />

          {boxErr && <p role="alert" className="mx-2 mt-3 rounded-lg bg-destructive/10 px-3 py-2 text-[13px] text-destructive"><ErrorText error={boxErr} /></p>}

          {all && box && (
            <section aria-label="Repositories in this list" className="mt-3 border-t pt-2">
              <h2 className="flex min-h-8 items-center px-2 text-[13px] font-medium">Repositories in this list <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">{box.repos.length}</span></h2>
              <ul>
                {box.repos.map((r) => (
                  <li key={r.repo} className="flex min-h-8 items-start gap-2 rounded-lg px-2 py-1 text-[13px]">
                    <span className="min-w-0 flex-1">
                      {onSwitchRepo && r.repo !== repo
                        ? <button type="button" onClick={() => onSwitchRepo(r.repo)} className="block max-w-full truncate rounded text-left underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40">{r.repo}</button>
                        : <span className="block truncate">{r.repo}</span>}
                      {!r.ok && <span className="block text-[12.5px] leading-snug text-destructive [overflow-wrap:anywhere]">Could not be read. {r.error}</span>}
                    </span>
                    {r.ok && <span className="shrink-0 pt-0.5 text-[12px] tabular-nums text-muted-foreground">{r.count}</span>}
                    <button type="button" aria-pressed={r.pinned} aria-label={r.pinned ? `Unpin ${r.repo}` : `Pin ${r.repo}: keep it in this list`} title={r.pinned ? "Unpin" : "Pin: keep it in this list"} onClick={() => void pin(r.repo, !r.pinned)}
                      className={cn("flex size-6 shrink-0 items-center justify-center rounded-md outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:size-11", r.pinned ? "text-foreground" : "text-muted-foreground/70 hover:text-foreground")}>
                      <PinIcon className={cn("size-3.5", r.pinned && "fill-current")} />
                    </button>
                  </li>
                ))}
              </ul>
              <p className="px-2 pt-1 text-[12px] leading-snug text-muted-foreground">Pinned repositories and the ones you used last, ten at most.{failed.length > 0 && ` ${failed.length} could not be read; the rest are complete.`}</p>
            </section>
          )}
        </div>
        <div className={cn("min-h-0 min-w-0 flex-1", !(pr || current) && "hidden @[720px]:block")}>
          {detail ?? <EmptyState icon={<InboxIcon />} title={items.length ? "Pick an item" : "Nothing needs you"}>{items.length ? "It opens here, with the answer first." : "No decisions, no pull requests to merge, and nothing has gone quiet."}</EmptyState>}
        </div>
      </div>
      {loop && onToast && <StartRunDialog repo={repo} loop={loop} mode={start ? "once" : null} onClose={() => setStart(false)} onToast={onToast} />}
    </div>
  );
}
