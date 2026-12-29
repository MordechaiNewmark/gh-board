import { useEffect, useState } from "react";
import { ChevronRightIcon, CircleAlertIcon, CircleCheckIcon, FileTextIcon, FolderSearchIcon, GitBranchIcon, ListIcon, SearchIcon, type LucideIcon } from "lucide-react";
import { LiveDots } from "@/components/bits";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import type { LintProblem } from "@/lib/loop";
import { answerApproval, useApproval, useGenerated, useProgress } from "./runtime";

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
    case "run_loop_skill": return `Run ${str(a.skill) || "a loop skill"}${where}`;
    default: return sentence(toolName.replace(/_/g, " "));
  }
}

/** One line for a finished run of steps: "Synced the repo, read 3 files, searched the code". */
export function summarizeTools(calls: readonly { toolName: string; args?: unknown }[]): string {
  const seen = new Map<string, number>(); const writes: string[] = [];
  for (const c of calls) {
    const kind = KIND[c.toolName];
    if (kind) seen.set(kind[1], (seen.get(kind[1]) ?? 0) + 1);
    else if (!READ_STEPS[c.toolName]) writes.push(writeTitle(c.toolName, c.args));
    else seen.set("%", (seen.get("%") ?? 0) + 1);
  }
  const reads = [...seen].filter(([k]) => k !== "%").map(([many, n]) => (n === 1 ? Object.values(KIND).find((k) => k[1] === many)![0] : many.replace("%", String(n))));
  const parts = [...reads.slice(0, 3), ...(reads.length > 3 || seen.has("%") ? ["more"] : [])];
  if (writes.length) return writes.length === 1 ? writes[0] : `${writes[0]} and ${writes.length - 1} more`;
  return parts.length ? sentence(parts.join(", ")) : `${calls.length} step${calls.length === 1 ? "" : "s"}`;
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
/* Drafts in the order the server numbers them (parent, then its children), so lint results line up by index. */
const flatten = (items: Draft[], out: Draft[] = []): Draft[] => { for (const d of items) { out.push(d); flatten(d.children ?? [], out); } return out; };

function ReadyBadge({ lint }: { lint?: DraftLint }) {
  if (!lint || lint.kind !== "task") return null;
  const errors = lint.problems.filter((p) => p.level === "error");
  return errors.length
    ? <span title={lint.problems.map((p) => p.message).join("\n")} className="inline-flex items-center gap-1 rounded border border-destructive/40 bg-destructive/10 px-1.5 text-[10.5px] font-medium leading-[16px] text-destructive"><CircleAlertIcon aria-hidden className="size-2.5" />not loop-ready · {errors.length}</span>
    : <span title={lint.problems.length ? lint.problems.map((p) => p.message).join("\n") : "Has what the delivery loop needs"} className="inline-flex items-center gap-1 rounded border border-success/30 bg-success/10 px-1.5 text-[10.5px] font-medium leading-[16px] text-success"><CircleCheckIcon aria-hidden className="size-2.5" />loop-ready</span>;
}
const countDrafts = (items: Draft[]): number => items.reduce((n, i) => n + 1 + countDrafts(i.children ?? []), 0);

function DraftIssue({ draft, depth = 0, order, lint }: { draft: Draft; depth?: number; order: Draft[]; lint: DraftLint[] }) {
  const kids = draft.children ?? [];
  const mine = lint.find((l) => l.idx === order.indexOf(draft));
  const tags = [...(draft.labels ?? []), ...(draft.column ? [`→ ${draft.column}`] : []), ...(draft.assignees ?? []).map((a) => `@${a}`), ...(draft.depends_on?.length ? [`after ${draft.depends_on.join(", ")}`] : [])];
  return (
    <li className={cn(depth > 0 && "ml-3 border-l pl-2.5")}>
      <details className="group/draft">
        <summary className="flex cursor-pointer list-none items-start gap-1.5 rounded-md px-1 py-1 hover:bg-accent/60 [&::-webkit-details-marker]:hidden">
          <ChevronRightIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform group-open/draft:rotate-90" />
          <span className="min-w-0 flex-1">
            <span className={"text-[13.5px] font-medium leading-snug"}>{draft.title || "(untitled)"}</span>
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
      {kids.length > 0 && <ul className="mt-0.5 flex flex-col gap-0.5">{kids.map((k, i) => <DraftIssue key={i} draft={k} depth={depth + 1} order={order} lint={lint} />)}</ul>}
    </li>
  );
}

/* Readable preview of what create_issue / create_issues will write: titles, labels, hierarchy, expandable bodies. */
function IssuePreview({ toolName, args }: { toolName: string; args: Args }) {
  const drafts: Draft[] = toolName === "create_issues" ? (Array.isArray(args.issues) ? args.issues : []) : [args as Draft];
  const total = countDrafts(drafts);
  const epics = drafts.filter((d) => d.children?.length).length;
  const order = flatten(drafts);
  const [lint, setLint] = useState<DraftLint[]>([]);
  const [lintError, setLintError] = useState("");
  const repo = str(args.repo);
  const sig = JSON.stringify(drafts).length;
  // Readiness for the delivery loop, checked by the server exactly as the issues would be created. It flags; it never blocks.
  useEffect(() => {
    let live = true;
    if (!repo || !drafts.length) return;
    api<{ error: string; drafts: DraftLint[] }>("/api/loop/lint", { repo, drafts }).then((r) => { if (live) { setLint(r.drafts); setLintError(r.error); } }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, sig]);
  const tasks = lint.filter((l) => l.kind === "task");
  const notReady = tasks.filter((l) => l.ready === false).length;
  return (
    <div className="mt-2">
      <p className="mb-1.5 text-[13px] text-muted-foreground">
        {epics > 0 ? `${epics} epic${epics === 1 ? "" : "s"}, ${total} in all` : `${total} issue${total === 1 ? "" : "s"}`}{args.parent_number ? ` under #${args.parent_number}` : ""}. Open one to read its full text.
        {tasks.length > 0 && <span className={notReady ? "text-destructive" : "text-success"}> {notReady ? `${notReady} of ${tasks.length} tasks are not ready for the loop.` : `All ${tasks.length} task${tasks.length === 1 ? " is" : "s are"} ready for the loop.`}</span>}
      </p>
      {lintError && <p className="mb-1 text-xs text-destructive">{lintError}</p>}
      <ul aria-label="Proposed issues" className="scroll-thin flex max-h-[26rem] flex-col gap-0.5 overflow-auto rounded-lg bg-muted/60 p-1.5">
        {drafts.map((d, i) => <DraftIssue key={i} draft={d} order={order} lint={lint} />)}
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

/* Shown for every tool call. Reading is one quiet line. A change is a card: what it will do, the preview, Create / Reject. */
export function ToolCard({ toolCallId, toolName, args, result, isError }: Props) {
  const approval = useApproval(toolCallId);
  const file = useGenerated(toolCallId);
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
  const state = approval?.state === "blocked" ? "Blocked (read-only)" : approval?.state === "rejected" ? "Rejected" : approval?.state === "expired" ? "Not answered" : isError ? "Failed" : done ? "Done" : pending ? "" : "Running";
  const bad = approval?.state === "rejected" || approval?.state === "blocked" || isError;

  return (
    <div data-approval={pending ? "pending" : undefined} className={cn("my-2 rounded-xl border bg-card px-4 py-3.5 text-sm", pending ? "border-foreground/20 shadow-[0_4px_16px_rgb(0_0_0/0.08)]" : "shadow-[0_1px_2px_rgb(0_0_0/0.04)]")}>
      <div className="flex items-start justify-between gap-3">
        <h4 className="min-w-0 text-[15px] font-medium leading-snug [overflow-wrap:anywhere]">{writeTitle(toolName, full)}</h4>
        {state && <span className={cn("flex shrink-0 items-center gap-1.5 pt-0.5 text-xs", bad ? "font-medium text-destructive" : "text-muted-foreground")}>{state === "Running" && <LiveDots />}{state === "Done" && <CircleCheckIcon aria-hidden className="size-3.5 text-success" />}{state}</span>}
      </div>
      {preview ? <IssuePreview toolName={toolName} args={full!} /> : hasArgs && <Facts args={full!} />}
      {pending && (
        <div className="mt-3 flex gap-2">
          <Button size="sm" className="min-w-20" onClick={() => answerApproval(toolCallId, approval, true)}>{preview ? "Create" : "Approve"}</Button>
          <Button size="sm" variant="outline" className="shadow-none" onClick={() => answerApproval(toolCallId, approval, false)}>Reject</Button>
        </div>
      )}
      {file && (
        <div className="mt-2.5">
          {file.id ? <a className="font-medium underline underline-offset-2" href={`/api/download?id=${encodeURIComponent(file.id)}`} download={file.name}>{file.name}</a> : <span className="font-medium">{file.name}</span>}{" "}
          <span className="text-xs text-muted-foreground">{file.id ? `${Math.max(1, Math.round(file.size / 1024))} KB` : "no longer available; ask for it again"}</span>
        </div>
      )}
      <details className="group/details mt-2.5 text-xs text-muted-foreground">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded hover:text-foreground [&::-webkit-details-marker]:hidden">Details<ChevronRightIcon aria-hidden className="size-3 transition-transform group-open/details:rotate-90 motion-reduce:transition-none" /></summary>
        <p className="mt-1.5">Tool <span className="font-mono text-foreground/80">{toolName}</span></p>
        {hasArgs && <pre className="scroll-thin mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted px-2.5 py-2 font-mono text-[11.5px]">{JSON.stringify(full, null, 2)}</pre>}
      </details>
    </div>
  );
}
