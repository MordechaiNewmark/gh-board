import { useEffect, useState, useSyncExternalStore } from "react";
import { ChevronRightIcon, DownloadIcon, FileTextIcon, FolderSearchIcon, GitBranchIcon, ListIcon, PanelRightIcon, SearchIcon, type LucideIcon } from "lucide-react";
import { LiveDots } from "@/components/bits";
import { StateRing } from "@/components/state-ring";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import type { LintProblem } from "@/lib/loop";
import { chatCtx, useApproval, useChatRepo, useCreated, useGenerated, useProgress, type CreatedIssue } from "./runtime";
import { Explain } from "./Explain";
import { PictureToIssue } from "./Pictures";

/* What the check of a waiting create card found, by tool call: the line under the question at the message box. */
let cardNotes = new Map<string, string>();
const noteSubs = new Set<() => void>();
const setCardNote = (id: string, text: string) => { if (cardNotes.get(id) === text) return; cardNotes = new Map(cardNotes).set(id, text); noteSubs.forEach((f) => f()); };
export const useCardNote = (id: string) => useSyncExternalStore((f) => { noteSubs.add(f); return () => { noteSubs.delete(f); }; }, () => cardNotes).get(id) ?? "";

type Props = { toolCallId: string; toolName: string; args?: unknown; result?: unknown; isError?: boolean };
type Args = Record<string, any>;

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const clip = (s: string, n = 64) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/* Read-only steps render as one quiet line each, so a long exploration stays scannable. */
const READ_STEPS: Record<string, { icon: LucideIcon; verb: string; target: (a: Args) => string }> = {
  sync_repo: { icon: GitBranchIcon, verb: "Sync", target: (a) => `${str(a.repo)}${a.ref ? ` @ ${str(a.ref)}` : ""}` },
  Read: { icon: FileTextIcon, verb: "Read", target: (a) => `${str(a.file_path)}${a.offset ? `:${a.offset}${a.limit ? `-${Number(a.offset) + Number(a.limit)}` : ""}` : ""}` },
  Grep: { icon: SearchIcon, verb: "Search", target: (a) => `${clip(str(a.pattern), 48)}${a.glob ? ` in ${str(a.glob)}` : a.path && a.path !== "." ? ` in ${str(a.path)}` : ""}` },
  Glob: { icon: FolderSearchIcon, verb: "Find files", target: (a) => `${str(a.pattern)}${a.path && a.path !== "." ? ` in ${str(a.path)}` : ""}` },
  search_computer: { icon: SearchIcon, verb: "Search (your computer)", target: (a) => `${clip(str(a.pattern), 48)}${a.glob ? ` in ${str(a.glob)}` : ""}` },
  read_computer_file: { icon: FileTextIcon, verb: "Read (your computer)", target: (a) => str(a.path) },
  read_file: { icon: FileTextIcon, verb: "Read (API)", target: (a) => str(a.path) },
  search_code: { icon: SearchIcon, verb: "Search (API)", target: (a) => clip(str(a.q), 48) },
  list_tree: { icon: FolderSearchIcon, verb: "List", target: (a) => str(a.path) || "/" },
  search_issues: { icon: SearchIcon, verb: "Search issues", target: (a) => `${clip(str(a.words), 48)}${a.scope === "all" ? " in all your repositories" : ""}` },
  list_issues: { icon: ListIcon, verb: "List issues", target: (a) => [a.state, a.label].filter(Boolean).join(" · ") },
  get_issue: { icon: ListIcon, verb: "Open issue", target: (a) => `#${str(a.number)}` },
  list_sub_issues: { icon: ListIcon, verb: "List sub-issues", target: (a) => `#${str(a.number)}` },
  list_labels: { icon: ListIcon, verb: "List labels", target: () => "" },
  list_milestones: { icon: ListIcon, verb: "List milestones", target: () => "" },
  list_assignees: { icon: ListIcon, verb: "List assignees", target: () => "" },
  list_repos: { icon: ListIcon, verb: "List repositories", target: () => "" },
  check_issues: { icon: ListIcon, verb: "Check loop readiness", target: (a) => (Array.isArray(a.numbers) && a.numbers.length ? a.numbers.map((n: number) => `#${n}`).join(" ") : "all open issues") },
};

const KIND: Record<string, [one: string, many: string]> = {
  sync_repo: ["synced the repo", "synced the repo"],
  Read: ["read a file", "read % files"], read_file: ["read a file", "read % files"], read_computer_file: ["read a file", "read % files"],
  Grep: ["searched the code", "searched the code % times"], search_code: ["searched the code", "searched the code % times"], search_computer: ["searched the code", "searched the code % times"],
  Glob: ["looked for files", "looked for files % times"], list_tree: ["listed files", "listed files % times"],
  search_issues: ["searched the issues", "searched the issues % times"],
  list_issues: ["listed issues", "listed issues % times"], get_issue: ["opened an issue", "opened % issues"], list_sub_issues: ["listed sub-issues", "listed sub-issues"],
  check_issues: ["checked loop readiness", "checked loop readiness"],
};
const sentence = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const issueCount = (a: Args) => countDrafts(Array.isArray(a.issues) ? a.issues : []);
const num = (a: Args) => (a.number ? `#${str(a.number)}` : "an issue");

/** A plain title for a step that changes something: "Create 2 issues in alice/app". */
export function writeTitle(toolName: string, args: unknown): string {
  const a = (args && typeof args === "object" ? args : {}) as Args;
  const where = a.repo ? ` in ${str(a.repo)}` : "";
  switch (toolName) {
    case "create_issues": { const n = issueCount(a); return `Create ${n} issue${n === 1 ? "" : "s"}${where}`; }
    case "create_issue": return `Create 1 issue${where}`;
    case "update_issue": return `Update ${num(a)}${where}`;
    case "comment_issue": return `Comment on ${num(a)}${where}`;
    case "move_issue": return `Move ${num(a)}${a.column ? ` to ${str(a.column)}` : ""}`;
    case "delete_issue": return `Delete ${num(a)}${where}`;
    case "set_parent": return `Set the parent of ${num(a)}`;
    case "add_labels": return `Add labels to ${num(a)}`;
    case "remove_labels": return `Remove labels from ${num(a)}`;
    case "create_label": return `Create the label ${clip(str(a.name), 40)}${where}`;
    case "update_label": return `Change the label ${clip(str(a.name), 40)}${where}`;
    case "delete_label": return `Delete the label ${clip(str(a.name), 40)}${where}`;
    case "create_milestone": return `Create the milestone ${clip(str(a.title), 40)}${where}`;
    case "update_milestone": return `Change a milestone${where}`;
    case "attach_to_issue": return `Attach files to ${num(a)}`;
    case "commit_file": return `Commit ${clip(str(a.path), 48)}${where}`;
    case "generate_file": return `Make the file ${clip(str(a.filename ?? a.name), 48) || ""}`.trim();
    case "run_loop_skill": return `Run ${str(a.skill) || "a loop skill"}${where}`;
    default: return sentence(toolName.replace(/_/g, " "));
  }
}

type Call = { toolName: string; args?: unknown; isError?: boolean; result?: unknown; state?: string; made?: number };
export const isReadStep = (toolName: string) => !!READ_STEPS[toolName];

/** One line for a finished run of steps: "Synced the repo, read 3 files · 2 denied". It says what happened, not what was tried. */
export function summarizeTools(calls: readonly Call[]): string {
  const seen = new Map<string, number>(); const writes: string[] = [];
  let denied = 0, stopped = 0;
  for (const c of calls) {
    const kind = KIND[c.toolName];
    if ((kind || READ_STEPS[c.toolName]) && !c.state) {
      if (c.isError) { if (c.result === "Stopped") stopped++; else denied++; continue; }
      if (kind) seen.set(kind[1], (seen.get(kind[1]) ?? 0) + 1); else seen.set("%", (seen.get("%") ?? 0) + 1);
      continue;
    }
    const t = writeTitle(c.toolName, c.args);
    const a = (c.args && typeof c.args === "object" ? c.args : {}) as Args;
    writes.push(c.state === "rejected" ? `Rejected: ${t}` : c.state === "blocked" ? `Blocked: ${t}` : c.state === "expired" ? `Not answered: ${t}` : c.result === "Stopped" ? `Stopped: ${t}` : c.isError ? `Failed: ${t}`
      : c.made ? `Created ${c.made} issue${c.made === 1 ? "" : "s"}${a.repo ? ` in ${str(a.repo)}` : ""}` : t);
  }
  const reads = [...seen].filter(([k]) => k !== "%").map(([many, n]) => (n === 1 ? Object.values(KIND).find((k) => k[1] === many)![0] : many.replace("%", String(n))));
  const parts = [...reads.slice(0, 3), ...(reads.length > 3 || seen.has("%") ? ["more"] : [])];
  const tail = [denied ? `${denied} denied` : "", stopped ? `${stopped} stopped` : ""].filter(Boolean).join(", ");
  const head = writes.length ? (writes.length === 1 ? writes[0] : `${writes[0]} and ${writes.length - 1} more`) : parts.length ? sentence(parts.join(", ")) : "";
  if (!head) return tail ? sentence(`${denied + stopped} step${denied + stopped === 1 ? "" : "s"} ${denied ? "denied" : "stopped"}`) : `${calls.length} step${calls.length === 1 ? "" : "s"}`;
  return tail ? `${head} · ${tail}` : head;
}

/** Short human description of a tool call, shared with the tool group header. */
export function describeTool(toolName: string, args: unknown): string {
  const step = READ_STEPS[toolName];
  const a = (args && typeof args === "object" ? args : {}) as Args;
  if (!step) return toolName;
  const target = step.target(a);
  return target ? `${step.verb} ${target}` : step.verb;
}

type Draft = { title?: string; body?: string; labels?: string[]; assignees?: string[]; column?: string; children?: Draft[]; key?: string; depends_on?: string[] };
type DraftLint = { idx: number; kind: string; ready: boolean | null; problems: LintProblem[] };
type Alike = { idx: number; number: number; title: string; state: string };
/* Drafts in the order the server numbers them (parent, then its children), so lint results line up by index. */
const flatten = (items: Draft[], out: Draft[] = []): Draft[] => { for (const d of items) { out.push(d); flatten(d.children ?? [], out); } return out; };

function ReadyBadge({ lint }: { lint?: DraftLint }) {
  if (!lint || lint.kind !== "task") return null;
  const errors = lint.problems.filter((p) => p.level === "error");
  return errors.length
    ? <span title={lint.problems.map((p) => p.message).join("\n")} className="text-[11.5px] leading-[18px] text-destructive">not loop-ready · {errors.length} gap{errors.length === 1 ? "" : "s"}</span>
    : <span title={lint.problems.length ? lint.problems.map((p) => p.message).join("\n") : "Has what the delivery loop needs"} className="text-[11.5px] leading-[18px] text-success">loop-ready</span>;
}
const countDrafts = (items: Draft[]): number => items.reduce((n, i) => n + 1 + countDrafts(i.children ?? []), 0);

function DraftIssue({ draft, depth = 0, order, lint, alike }: { draft: Draft; depth?: number; order: Draft[]; lint: DraftLint[]; alike: Alike[] }) {
  const kids = draft.children ?? [];
  const mine = lint.find((l) => l.idx === order.indexOf(draft));
  const twin = alike.find((l) => l.idx === order.indexOf(draft));
  const tags = [...(draft.labels ?? []), ...(draft.column ? [`→ ${draft.column}`] : []), ...(draft.assignees ?? []).map((a) => `@${a}`), ...(draft.depends_on?.length ? [`after ${draft.depends_on.join(", ")}`] : [])];
  return (
    <li className={cn(depth > 0 && "ml-3 border-l pl-2.5")}>
      <details className="group/draft">
        <summary className="flex cursor-pointer list-none items-start gap-1.5 rounded-md px-1 py-1 hover:bg-accent/60 [&::-webkit-details-marker]:hidden">
          <ChevronRightIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform group-open/draft:rotate-90" />
          <span className="min-w-0 flex-1">
            <span className={"text-[13.5px] font-medium leading-snug"}>{draft.title || "(untitled)"}</span>
            {twin && <span className="mt-0.5 block text-[12.5px] leading-snug text-amber-700 dark:text-amber-300">May be a duplicate of #{twin.number} <span className="[overflow-wrap:anywhere]">{clip(twin.title, 80)}</span>{twin.state === "closed" ? " (closed)" : ""}</span>}
            {(tags.length > 0 || kids.length > 0 || mine) && (
              <span className="mt-1 flex flex-wrap items-center gap-1">
                <ReadyBadge lint={mine} />
                {kids.length > 0 && <span className="text-[11.5px] leading-[18px] text-muted-foreground">{kids.length} sub-issue{kids.length === 1 ? "" : "s"}</span>}
                {tags.map((t) => <span key={t} className="rounded border px-1.5 text-[10.5px] leading-[16px] text-muted-foreground">{t}</span>)}
              </span>
            )}
          </span>
        </summary>
        <div className="scroll-thin mb-1.5 ml-5 mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background px-2.5 py-2 text-xs leading-relaxed text-foreground/85">
          {draft.body?.trim() || <span className="text-muted-foreground">No description.</span>}
          {mine && mine.problems.length > 0 && (
            <ul className="mt-2 border-t border-dashed pt-2">
              {mine.problems.map((p) => <li key={p.code} className={p.level === "error" ? "text-destructive" : "text-muted-foreground"}>{p.level === "error" ? "Gap: " : "Note: "}{p.message}</li>)}
            </ul>
          )}
        </div>
      </details>
      {kids.length > 0 && <ul className="mt-0.5 flex flex-col gap-0.5">{kids.map((k, i) => <DraftIssue key={i} draft={k} depth={depth + 1} order={order} lint={lint} alike={alike} />)}</ul>}
    </li>
  );
}

/* Readable preview of what create_issue / create_issues will write: titles, labels, hierarchy, expandable bodies.
   While it waits for an answer it is checked twice: readiness for the loop, and titles that an existing issue already has. */
function IssuePreview({ id, toolName, args, check }: { id: string; toolName: string; args: Args; check: boolean }) {
  const drafts: Draft[] = toolName === "create_issues" ? (Array.isArray(args.issues) ? args.issues : []) : [args as Draft];
  const total = countDrafts(drafts);
  const epics = drafts.filter((d) => d.children?.length).length;
  const order = flatten(drafts);
  const [lint, setLint] = useState<DraftLint[]>([]);
  const [lintError, setLintError] = useState("");
  const [alike, setAlike] = useState<Alike[]>([]);
  const repo = str(args.repo);
  const sig = JSON.stringify(drafts).length;
  // Readiness for the delivery loop, checked by the server exactly as the issues would be created. It flags; it never blocks.
  useEffect(() => {
    let live = true;
    if (!repo || !drafts.length) return;
    api<{ error: string; drafts: DraftLint[] }>("/api/loop/lint", { repo, drafts }).then((r) => { if (live) { setLint(r.drafts); setLintError(r.error); } }).catch(() => {});
    // Look-alikes are only worth a call to GitHub while the answer is still open.
    if (check) api<{ similar: Alike[] }>("/api/issues/similar", { repo, titles: order.map((d) => str(d.title)) }).then((r) => { if (live) setAlike(r.similar ?? []); }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, sig, check]);
  const tasks = lint.filter((l) => l.kind === "task");
  const notReady = tasks.filter((l) => l.ready === false).length;
  useEffect(() => {
    if (check) setCardNote(id, [notReady ? `${notReady} of ${tasks.length} task${tasks.length === 1 ? "" : "s"} not ready for the loop` : "", alike.length ? `${alike.length} may be ${alike.length === 1 ? "a duplicate" : "duplicates"}` : ""].filter(Boolean).join(" · "));
  }, [id, check, notReady, tasks.length, alike.length]);
  return (
    <div className="mt-2">
      <p className="mb-1.5 text-[13px] text-muted-foreground">
        {epics > 0 ? `${epics} epic${epics === 1 ? "" : "s"}, ${total} in all` : `${total} issue${total === 1 ? "" : "s"}`}{args.parent_number ? ` under #${args.parent_number}` : ""}. Open one to read its full text.
        {tasks.length > 0 && <span className={notReady ? "text-destructive" : "text-success"}> {notReady ? `${notReady} of ${tasks.length} tasks are not ready for the loop.` : `All ${tasks.length} task${tasks.length === 1 ? " is" : "s are"} ready for the loop.`}</span>}
      </p>
      {lintError && <p className="mb-1 text-xs text-destructive">{lintError}</p>}
      <ul aria-label="Proposed issues" className="scroll-thin flex max-h-[26rem] flex-col gap-0.5 overflow-auto rounded-lg bg-muted/60 p-1.5">
        {drafts.map((d, i) => <DraftIssue key={i} draft={d} order={order} lint={lint} alike={alike} />)}
      </ul>
    </div>
  );
}

/* What a change will write, as plain facts. The raw call is under Details. */
function Facts({ args }: { args: Args }) {
  const rows = Object.entries(args).filter(([k, v]) => k !== "repo" && v != null && v !== "" && (typeof v !== "object" || (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x !== "object"))));
  if (!rows.length) return null;
  return (
    <dl className="mt-2 flex flex-col gap-1 text-[13px]">
      {rows.slice(0, 8).map(([k, v]) => (
        <div key={k} className="flex gap-3">
          <dt className="w-24 shrink-0 text-muted-foreground">{sentence(k.replace(/_/g, " "))}</dt>
          <dd className="scroll-thin max-h-40 min-w-0 flex-1 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{clip(Array.isArray(v) ? v.join(", ") : String(v), 1200)}</dd>
        </div>
      ))}
    </dl>
  );
}

const DETAILS = "inline-flex cursor-pointer list-none items-center gap-1 rounded text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-details-marker]:hidden";
const Raw = ({ toolName, args }: { toolName: string; args?: Args }) => (
  <>
    <p className="mt-1.5 text-xs text-muted-foreground">Tool <span className="font-mono text-foreground/80">{toolName}</span></p>
    {args && Object.keys(args).length > 0 && <pre className="scroll-thin mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted px-2.5 py-2 font-mono text-[11.5px] text-muted-foreground">{JSON.stringify(args, null, 2)}</pre>}
  </>
);

/* After a create went through: what exists now, by number, and the way to the board. Kept with the saved chat. */
function Receipt({ toolName, args, made }: { toolName: string; args?: Args; made: CreatedIssue[] }) {
  const here = useChatRepo();
  const repo = str(args?.repo) || here;
  return (
    <div data-receipt className="receipt-in my-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StateRing state="ready" className="size-4" />
        <h4 className="min-w-0 flex-1 text-[15px] font-medium leading-snug [overflow-wrap:anywhere]">Created {made.length} issue{made.length === 1 ? "" : "s"}{repo ? ` in ${repo}` : ""}</h4>
        {repo && <button type="button" onClick={() => chatCtx.showBoard(repo)} className="-mr-1.5 flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 pointer-coarse:h-11"><PanelRightIcon aria-hidden className="size-3.5" />Show on the board</button>}
      </div>
      <ul aria-label="Created issues" className="ml-[7px] mt-1.5 flex flex-col border-l pl-[15px]">
        {made.map((i) => (
          <li key={i.number} className="flex items-baseline gap-2 py-[3px] text-[13.5px]" style={{ paddingLeft: Math.min(i.depth, 4) * 16 }}>
            <button type="button" onClick={() => chatCtx.openIssue(repo, i.number)} className="flex min-w-0 flex-1 items-baseline gap-2 rounded text-left underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 pointer-coarse:min-h-11 pointer-coarse:items-center">
              <span className="shrink-0 tabular-nums text-muted-foreground">#{i.number}</span>
              <span className="min-w-0 truncate" title={i.title}>{i.title || "(untitled)"}</span>
            </button>
            {i.ready === true && <span className="shrink-0 text-xs text-success">loop-ready</span>}
            {i.ready === false && <span className="shrink-0 text-xs text-destructive">not loop-ready{i.gaps ? ` · ${i.gaps} gap${i.gaps === 1 ? "" : "s"}` : ""}</span>}
          </li>
        ))}
      </ul>
      <PictureToIssue repo={repo} made={made} />
      <details className="group/details ml-[23px] mt-1">
        <summary className={DETAILS}>Details<ChevronRightIcon aria-hidden className="size-3 transition-transform group-open/details:rotate-90 motion-reduce:transition-none" /></summary>
        <Raw toolName={toolName} args={args} />
      </details>
    </div>
  );
}

/* Shown for every tool call. Reading is one quiet line. A change that waits or runs is a card with its preview; the answer
   is given at the message box. Afterwards it is a receipt (what was created) or one line (rejected, failed), with the rest under Details. */
export function ToolCard({ toolCallId, toolName, args, result, isError }: Props) {
  const approval = useApproval(toolCallId);
  const file = useGenerated(toolCallId);
  const made = useCreated(toolCallId);
  const note = useProgress(toolCallId);
  const done = result !== undefined;
  const failed = !!isError && approval?.state !== "rejected" && approval?.state !== "blocked";
  const step = READ_STEPS[toolName];

  if (step && !approval) {
    const Icon = step.icon;
    const a = (args && typeof args === "object" ? args : {}) as Args;
    const target = step.target(a);
    return (
      <div className="py-0.5 text-[13px] text-muted-foreground" title={`${toolName} ${JSON.stringify(args ?? {})}`.slice(0, 600)}>
        <div className="flex items-center gap-2">
          {done ? <Icon aria-hidden className="size-3.5 shrink-0" /> : <LiveDots className="w-3.5 justify-center" />}
          <span className="min-w-0 flex-1 truncate">
            {step.verb}{target && <> <span className="font-mono text-xs">{target}</span></>}
          </span>
          {failed && <span className="shrink-0 font-medium text-destructive">{result === "Stopped" ? "Stopped" : "Denied"}</span>}
        </div>
        {note && (toolName === "sync_repo" || !done) && <div className="truncate pl-[22px] text-xs">{note}</div>}
      </div>
    );
  }

  const full = (approval?.input && typeof approval.input === "object" ? approval.input : args) as Args | undefined;
  const hasArgs = !!full && typeof full === "object" && Object.keys(full).length > 0;
  const preview = hasArgs && (toolName === "create_issue" || toolName === "create_issues");
  const pending = approval?.state === "pending" && !done;
  const state = approval?.state === "blocked" ? "Blocked (read-only)" : approval?.state === "rejected" ? "Rejected" : approval?.state === "expired" ? "Not answered" : result === "Stopped" ? "Stopped" : isError ? "Failed" : done ? "Done" : pending ? "" : "Running";
  const title = writeTitle(toolName, full);
  const body = preview ? <IssuePreview id={toolCallId} toolName={toolName} args={full!} check={pending} /> : hasArgs && toolName !== "generate_file" && <Facts args={full!} />;

  if (made?.length && !isError) return <Receipt toolName={toolName} args={full} made={made} />;

  // A file that was made: its name, its size and the way to get it. Not the text that went into it.
  if (file && !isError) return (
    <div className="my-2 flex items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5 text-sm">
      <FileTextIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{file.name}</span>
        <span className="block text-xs text-muted-foreground">{file.id ? `${Math.max(1, Math.round(file.size / 1024))} KB` : "No longer available. Ask for it again."}</span>
      </span>
      {file.id && <a href={`/api/download?id=${encodeURIComponent(file.id)}`} download={file.name} className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 pointer-coarse:h-11"><DownloadIcon aria-hidden className="size-3.5" />Download</a>}
    </div>
  );

  // Over without having happened: one line, and what you said if you said why.
  if (done && state !== "Done") return (
    <div data-closed className="my-1 text-sm">
      <details className="group/details">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-details-marker]:hidden">
          <StateRing state={state === "Failed" ? "needs" : "blocked"} />
          <span className="min-w-0 truncate text-muted-foreground">{title}</span>
          <span className={cn("shrink-0 text-xs", state === "Failed" ? "font-medium text-destructive" : "text-muted-foreground")}>{state}</span>
          <span className="ml-auto inline-flex shrink-0 items-center gap-1 pl-2 text-xs text-muted-foreground group-hover/details:text-foreground">Details<ChevronRightIcon aria-hidden className="size-3 transition-transform group-open/details:rotate-90 motion-reduce:transition-none" /></span>
        </summary>
        <div className="mb-1 ml-[22px]">{body}<Raw toolName={toolName} args={full} /></div>
      </details>
      {approval?.note && <p className="ml-[22px] whitespace-pre-wrap text-[13px] text-muted-foreground [overflow-wrap:anywhere]"><span className="text-foreground/80">You asked for a change:</span> {approval.note}</p>}
    </div>
  );

  return (
    <div data-approval={pending ? "pending" : undefined} className={cn("my-2 rounded-xl border bg-card px-4 py-3.5 text-sm", pending ? "border-foreground/20 shadow-[0_4px_16px_rgb(0_0_0/0.08)]" : "shadow-[0_1px_2px_rgb(0_0_0/0.04)]")}>
      <div className="flex items-start justify-between gap-3">
        <h4 className="min-w-0 text-[15px] font-medium leading-snug [overflow-wrap:anywhere]">{title}</h4>
        {state && <span className="flex shrink-0 items-center gap-1.5 pt-0.5 text-xs text-muted-foreground">{state === "Running" && <StateRing state="running" />}{state === "Done" && <StateRing state="ready" />}{state}</span>}
      </div>
      {body}
      {pending && hasArgs && <Explain kind="approval" tool={toolName} input={full} repo={str(full?.repo) || undefined} className="mt-2" />}
      {pending && <p className="mt-2.5 text-[13px] text-muted-foreground">Waiting for your answer at the message box.</p>}
      <details className="group/details mt-2.5">
        <summary className={DETAILS}>Details<ChevronRightIcon aria-hidden className="size-3 transition-transform group-open/details:rotate-90 motion-reduce:transition-none" /></summary>
        <Raw toolName={toolName} args={hasArgs ? full : undefined} />
      </details>
    </div>
  );
}
