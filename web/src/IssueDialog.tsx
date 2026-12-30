import { useEffect, useState, type ReactNode } from "react";
import { CheckIcon, CircleCheckIcon, CircleDotIcon, ExternalLinkIcon, Loader2Icon, MessageSquareIcon, PaperclipIcon, PencilIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ActorChip } from "@/components/actor";
import { LabelChip, Menu, MenuItem, Prose, StateIcon, UserAvatar } from "@/components/issue-bits";
import { StateRing } from "@/components/state-ring";
import { ErrorText } from "@/components/toasts";
import { errorsOf, say, sizeWord, toneText, useSnapshot } from "@/loop/plain";
import { PathStory } from "@/loop/PathStory";
import type { Dep, LoopCard, LoopData } from "@/lib/loop";
import { cn } from "@/lib/utils";
import { api, errMsg, hex, q, type Issue, type Label as GhLabel, type Meta, type RepoAccount } from "@/lib/api";
import { Explain } from "@/chat/Explain";

export type IssueTarget = { number: number | null; parent?: number | null; title?: string; body?: string; column?: string };
type Props = {
  repo: string; target: IssueTarget; meta: Meta;
  /** The GitHub account this repo's writes go out as, and a way to pick another one that can access it. */
  actor?: RepoAccount | null; onActorChange?: (login: string) => void;
  onClose: () => void; onSaved: (message: string) => void; onNavigate: (t: IssueTarget) => void;
  onLabelCreated: (l: GhLabel) => void; onAttach: (number: number) => void;
  /** Where the delivery loop has this issue, when the caller already knows. Without it the dialog finds out itself. */
  card?: LoopCard | null;
  /** Hand a prompt to the planner chat. Without it the dialog does not offer to. */
  onAsk?: (prompt: string) => void;
  /** Open the review of a pull request. */
  onReview?: (pr: number) => void;
};

/* Where the task stands, and what it waits for, said first: the answer to "why is nothing happening with this?". */
function Standing({ card, snap, onNavigate, onReview }: { card: LoopCard; snap: LoopData | null; onNavigate: (t: IssueTarget) => void; onReview?: (pr: number) => void }) {
  const s = say(card);
  const errors = errorsOf(card);
  const notes = card.open ? card.lint?.problems.filter((p) => p.level === "warn") ?? [] : [];
  const waits = card.state === "blocked" ? card.blockedBy : [];
  const more = card.state === "blocked" ? (waits.length ? `starts by itself when ${waits.length === 1 ? "this task is" : `these ${waits.length} tasks are`} done` : "the task it waited for is done; it moves to Ready on the next round")
    : card.state === "ready" ? (errors.length ? "an agent cannot start until this is fixed" : "an agent picks it up the next time the loop runs")
    : card.state === "needs-human" ? `${s.detail}. The agents will not touch it until you decide` : card.state === "approved" ? `${s.detail}. Merging is yours to do` : s.detail;
  const dep = (d: Dep) => {
    const c = snap?.cards.find((x) => x.number === d.number);
    const ds = c ? say(c) : null;
    return (
      <li key={d.number} className="flex min-h-8 items-center gap-2 pointer-coarse:min-h-11">
        <StateRing state={ds?.ring ?? (d.state === "closed" ? "done" : "open")} />
        <button type="button" onClick={() => onNavigate({ number: d.number })} className="min-w-0 flex-1 truncate rounded text-left underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40">
          <span className="tabular-nums text-muted-foreground">#{d.number}</span> {d.title || c?.title}
        </button>
        <span className={cn("shrink-0 text-[12.5px]", toneText[ds?.tone ?? ""])}>{ds ? ds.text || "Ready" : d.state === "closed" ? "Done" : d.state === "open" ? "Open" : ""}</span>
        {c?.pr && c.state === "approved" && onReview && <button type="button" onClick={() => onReview(c.pr!.number)} className={linkCls}>Review</button>}
      </li>
    );
  };
  return (
    <section aria-label="Where this stands" className="rounded-lg bg-muted/60 px-3 py-2.5 text-[13px]">
      <p className="flex items-start gap-2">
        <StateRing state={s.ring} className="mt-[3px]" />
        <span className="min-w-0 [overflow-wrap:anywhere]"><span className={cn("font-medium", s.tone ? toneText[s.tone] : "text-foreground")}>{card.state === "blocked" ? "Blocked" : s.text || "Ready"}</span>{more && <span className="text-muted-foreground"> · {more}</span>}</span>
        {card.pr && onReview && <button type="button" onClick={() => onReview(card.pr!.number)} className={cn(linkCls, "ml-auto shrink-0")}>{card.state === "approved" || card.state === "needs-human" ? "Review" : `Pull request #${card.pr.number}`}</button>}
      </p>
      {waits.length > 0 && <ul className="mt-1.5 border-t pt-1">{waits.map(dep)}</ul>}
      {card.open && errors.length + notes.length > 0 && (
        <ul className="mt-1.5 flex flex-col gap-1 border-t pt-2 text-[12.5px] text-muted-foreground">
          {errors.map((p) => <li key={p.code + p.message} className="[overflow-wrap:anywhere]"><span className="text-destructive">Missing:</span> {p.message}</li>)}
          {notes.map((p) => <li key={p.code + p.message} className="[overflow-wrap:anywhere]">Note: {p.message}</li>)}
        </ul>
      )}
    </section>
  );
}

const selectCls = "h-8 w-full rounded-md border border-input bg-background px-2 text-[13px] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25";
const labelCls = "text-[12px] font-medium text-muted-foreground";
const linkCls = "rounded text-[12px] text-foreground/80 underline-offset-2 hover:text-foreground hover:underline pointer-coarse:min-h-9 pointer-coarse:px-2 pointer-coarse:text-[13px]";
const logins = (s: string) => s.split(/[,\s]+/).map((x) => x.trim().replace(/^@/, "")).filter(Boolean);
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

function Field({ label, htmlFor, children, hint }: { label: string; htmlFor?: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        {htmlFor ? <Label htmlFor={htmlFor} className={labelCls}>{label}</Label> : <span className={labelCls}>{label}</span>}
        {hint}
      </div>
      {children}
    </div>
  );
}

export function IssueDialog({ repo, target, meta, actor, onActorChange, onClose, onSaved, onNavigate, onLabelCreated, onAttach, card, onAsk, onReview }: Props) {
  const { number } = target;
  // An issue that exists opens to be read; "Edit" brings the form. A new one starts as the form.
  const [editing, setEditing] = useState(!number);
  const snap = useSnapshot(repo, !!number);
  const loopCard = number ? card ?? snap?.cards.find((c) => c.number === number) ?? null : null;
  const isStatus = (l: string) => l.toLowerCase().startsWith(meta.prefix.toLowerCase());
  const [issue, setIssue] = useState<Issue | null>(null);
  const [loading, setLoading] = useState(!!number);
  const [title, setTitle] = useState(target.title ?? "");
  const [body, setBody] = useState(target.body ?? "");
  const [column, setColumn] = useState(target.column ?? meta.columns[0] ?? "");
  const [milestone, setMilestone] = useState("");
  const [who, setWho] = useState<string[]>([]);
  const [whoDraft, setWhoDraft] = useState("");
  const [parent, setParent] = useState(target.parent ? String(target.parent) : "");
  const [labels, setLabels] = useState<string[]>([]);
  const [labelQuery, setLabelQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newColor, setNewColor] = useState("#4353e0");
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const fill = (it: Issue) => {
    setTitle(it.title); setBody(it.body); setColumn(it.column);
    setMilestone(it.milestone ? String(it.milestone.number) : ""); setWho(it.assignees); setWhoDraft("");
    setParent(it.parent ? String(it.parent) : ""); setLabels(it.labels.filter((l) => !isStatus(l)));
  };
  const load = async () => {
    if (!number) return;
    try {
      const it = await api<Issue>(`/api/issue?repo=${q(repo)}&number=${number}`);
      setIssue(it); setTitle(it.title); setBody(it.body); setColumn(it.column);
      setMilestone(it.milestone ? String(it.milestone.number) : ""); setWho(it.assignees);
      setParent(it.parent ? String(it.parent) : ""); setLabels(it.labels.filter((l) => !isStatus(l)));
    } catch (e) { setError(errMsg(e)); }
    setLoading(false);
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await fn(); } catch (e) { setError(errMsg(e)); }
    setBusy(false);
  };
  const toggle = (name: string) => setLabels((ls) => (ls.includes(name) ? ls.filter((l) => l !== name) : [...ls, name]));
  const toggleWho = (login: string) => { setWho((w) => (w.includes(login) ? w.filter((x) => x !== login) : [...w, login])); setWhoDraft(""); };
  const commitWho = () => { const add = logins(whoDraft); if (add.length) setWho((w) => [...new Set([...w, ...add])]); setWhoDraft(""); };
  const addLabel = () => run(async () => {
    const name = newLabel.trim();
    if (!name) return;
    const l = await api<GhLabel>("/api/label/create", { repo, name, color: newColor });
    onLabelCreated(l); setLabels((ls) => [...ls, l.name]); setNewLabel(""); setCreating(false);
  });
  const save = () => run(async () => {
    if (!title.trim()) throw new Error("Title is required.");
    const assignees = [...new Set([...who, ...logins(whoDraft)])];
    const ms = milestone ? Number(milestone) : null;
    const par = parent ? Number(parent) : null;
    if (!number) {
      await api("/api/issue/create", { repo, title: title.trim(), body, labels, assignees, column, ...(ms ? { milestone: ms } : {}), ...(par ? { parent_number: par } : {}) });
      onSaved("Issue created");
    } else if (issue) {
      const before = issue.labels.filter((l) => !isStatus(l));
      await api("/api/issue/update", {
        repo, number, title: title.trim(), body, assignees, milestone: ms,
        add_labels: labels.filter((l) => !before.includes(l)), remove_labels: before.filter((l) => !labels.includes(l)),
      });
      if (column !== issue.column) await api("/api/move", { repo, number, column });
      if (par !== (issue.parent ?? null)) await api("/api/issue/parent", { repo, number, parent: par });
      onSaved(`#${number} saved`);
    }
  });
  const setState = () => run(async () => {
    const next = issue?.state === "open" ? "closed" : "open";
    await api("/api/issue/update", { repo, number, state: next });
    onSaved(`#${number} ${next === "closed" ? "closed" : "reopened"}`);
  });
  const addComment = () => run(async () => {
    if (!comment.trim()) return;
    await api("/api/issue/comment", { repo, number, body: comment.trim() });
    setComment(""); await load();
  });

  const pickable = meta.labels.filter((l) => !isStatus(l.name));
  const lq = labelQuery.trim().toLowerCase();
  const shownLabels = pickable.filter((l) => !lq || l.name.toLowerCase().includes(lq)).sort((a, b) => Number(labels.includes(b.name)) - Number(labels.includes(a.name)));
  const milestones = meta.milestones.filter((m) => m.state === "open" || String(m.number) === milestone);
  const people = [...new Set([...who, ...meta.assignees])];
  const wq = whoDraft.trim().replace(/^@/, "").toLowerCase();
  const shownPeople = people.filter((p) => who.includes(p) || (wq ? p.toLowerCase().includes(wq) : people.length <= 8)).slice(0, 12);
  const comments = issue?.comment_list ?? [];
  const failed = !!number && !loading && !issue;
  const reading = !!number && !!issue && !editing;
  const epic = loopCard?.epic ? snap?.epics.find((e) => e.number === loopCard.epic) : null;
  const facts = issue && reading ? [
    loopCard?.epic ? <>Part of <button type="button" className="rounded underline-offset-2 hover:underline" onClick={() => onNavigate({ number: loopCard.epic! })}>{epic ? `${epic.title.replace(/^Epic:\s*/i, "")} (#${loopCard.epic})` : `#${loopCard.epic}`}</button></> : null,
    loopCard?.size ? sizeWord(loopCard.size) : null, loopCard?.module || null,
  ].filter(Boolean) : [];
  // What the delivery loop keeps on the issue for itself is already said in words above; the rest are the labels a person chose.
  const chosen = meta.labels.filter((l) => labels.includes(l.name) && !(loopCard && /^(task|epic|needs-human|agent-authored|(size|module|status|claim):.*)$/i.test(l.name)));
  const askAbout = () => {
    if (!onAsk || !issue) return;
    const gaps = loopCard ? [...errorsOf(loopCard), ...(loopCard.lint?.problems.filter((p) => p.level === "warn") ?? [])] : [];
    onAsk(gaps.length && loopCard?.open ? `Issue #${number} is not ready for the delivery loop. Fix it with update_issue:\n${gaps.map((p) => `- ${p.message}`).join("\n")}` : `About issue #${number} (${issue.title}): `);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="flex max-h-[min(92dvh,860px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(920px,calc(100%-2rem))]"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !loading && !failed && !reading) { e.preventDefault(); void save(); } }}
        onOpenAutoFocus={(e) => { const t = document.getElementById("i-title"); if (t) { e.preventDefault(); t.focus(); } }}
      >
        <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-5 pb-1 pr-12 pt-3 text-[13px] max-md:px-4 max-md:pr-14">
          <DialogTitle className="text-[13px] font-medium leading-6 text-muted-foreground">{number ? `Issue #${number}` : target.parent ? "New sub-issue" : "New issue"}</DialogTitle>
          {issue ? <span className="inline-flex items-center gap-1 text-muted-foreground">· <StateIcon state={issue.state} />{issue.state === "open" ? "Open" : "Closed"}</span> : null}
          <DialogDescription className="min-w-0 truncate text-[13px] leading-6">· {repo}{target.parent && !number ? ` · sub-issue of #${target.parent}` : ""}</DialogDescription>
          <span className="ml-auto flex items-center gap-1">
            {actor && <ActorChip actor={actor} onChange={onActorChange} title={`Changes and comments you save here are made on GitHub as @${actor.login}`} />}
            {number && issue && (
              <Menu label="More issue actions">
                <MenuItem asChild><a href={issue.url} target="_blank" rel="noopener"><ExternalLinkIcon />Open on GitHub</a></MenuItem>
                <MenuItem onSelect={() => onAttach(number)}><PaperclipIcon />Attach file</MenuItem>
              </Menu>
            )}
          </span>
        </div>

        {loading ? (
          <div className="grid gap-6 p-5 md:grid-cols-[minmax(0,1fr)_240px]" aria-busy="true" aria-label="Loading issue">
            <div className="flex flex-col gap-4"><Skeleton className="h-9 w-3/4" /><Skeleton className="h-52 w-full" /><Skeleton className="h-4 w-1/3" /></div>
            <div className="flex flex-col gap-4">{[0, 1, 2, 3].map((k) => <div key={k} className="flex flex-col gap-2"><Skeleton className="h-3 w-16" /><Skeleton className="h-8 w-full" /></div>)}</div>
          </div>
        ) : failed ? (
          <div className="p-5">
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-[13px] text-destructive"><ErrorText error={error || "Could not load this issue."} /></p>
          </div>
        ) : (
          <form className="@container flex min-h-0 flex-1 flex-col" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <div className="scroll-thin grid min-h-0 flex-1 grid-cols-1 overflow-y-auto @2xl:grid-cols-[minmax(0,1fr)_248px]">
              {/* Main column: title, description, sub-issues, activity */}
              <div className="flex min-w-0 flex-col gap-5 px-5 pb-5 pt-1 max-md:px-4">
                {reading && issue && (
                  <>
                    <div className="flex items-start gap-2 pt-1.5">
                      <h2 className="min-w-0 flex-1 text-[19px] font-semibold leading-snug tracking-[-0.01em] [overflow-wrap:anywhere]">{issue.title}</h2>
                      <Button type="button" variant="ghost" size="sm" className="shrink-0 text-muted-foreground" onClick={() => setEditing(true)}><PencilIcon />Edit</Button>
                    </div>
                    {loopCard && <Standing card={loopCard} snap={snap} onNavigate={onNavigate} onReview={onReview} />}
                    {number != null && <PathStory repo={repo} issue={number} onReview={onReview} onAsk={onAsk} />}
                    <section aria-label="Description">
                      {issue.body.trim() ? <Prose text={issue.body} /> : <p className="text-[13.5px] text-muted-foreground">No description yet.</p>}
                    </section>
                    {facts.length > 0 && <p className="-mt-1 text-[12.5px] text-muted-foreground">{facts.map((f, i) => <span key={i}>{i > 0 && " · "}{f}</span>)}</p>}
                    <Explain key={issue.number} kind="issue" repo={repo} number={issue.number} className="-mt-2" />
                  </>
                )}
                {!reading && (<>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="i-title" className="sr-only">Title</Label>
                  <Input id="i-title" name="issue-title" autoComplete="off" placeholder="Issue title" value={title} onChange={(e) => setTitle(e.target.value)} required
                    className="h-10 rounded-none border-0 border-b border-transparent px-0 text-[19px] font-semibold tracking-[-0.01em] hover:border-border focus-visible:border-ring focus-visible:ring-0 md:text-[19px]" />
                </div>
                <Field label="Description" htmlFor="i-body" hint={<span className="text-[12px] text-muted-foreground">Markdown supported</span>}>
                  <Textarea id="i-body" placeholder="Add context, steps, acceptance criteria…" value={body} onChange={(e) => setBody(e.target.value)}
                    className="scroll-thin max-h-[46dvh] min-h-48 resize-y border-input font-mono text-[13px] leading-relaxed shadow-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 md:text-[13px]" />
                </Field>
                </>)}

                {number && issue && (
                  <>
                    <section aria-label="Sub-issues" className="flex flex-col gap-2">
                      <div className="flex items-center justify-between">
                        <h3 className={labelCls}>Sub-issues{(issue.sub_issues ?? []).length > 0 && ` · ${(issue.sub_issues ?? []).filter((s) => s.state === "closed").length}/${(issue.sub_issues ?? []).length} done`}</h3>
                        <Button type="button" variant="ghost" size="xs" onClick={() => onNavigate({ number: null, parent: number })}><PlusIcon />Add sub-issue</Button>
                      </div>
                      {(issue.sub_issues ?? []).length === 0
                        ? <p className="border-t pt-2 text-[13px] text-muted-foreground">No sub-issues yet.</p>
                        : (
                          <ul className="divide-y border-y">
                            {(issue.sub_issues ?? []).map((s) => (
                              <li key={s.number}>
                                <button type="button" className="flex min-h-9 w-full items-center gap-2 py-1.5 text-left text-[13px] hover:bg-accent/40 pointer-coarse:min-h-11" onClick={() => onNavigate({ number: s.number })}>
                                  <StateIcon state={s.state} />
                                  <span className="min-w-0 flex-1 truncate">{s.title}</span>
                                  <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">#{s.number} · {s.column}</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                    </section>

                    <section aria-label="Activity" className="flex flex-col gap-3">
                      <h3 className={labelCls}>Activity · {comments.length} comment{comments.length === 1 ? "" : "s"}</h3>
                      {comments.map((c, i) => (
                        <div key={i} className="flex gap-2.5">
                          <UserAvatar login={c.by} size={22} className="mt-0.5 ring-0" />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12px] text-muted-foreground"><span className="font-medium text-foreground">{c.by}</span> · {c.at.slice(0, 10)}</div>
                            <div className="mt-0.5 whitespace-pre-wrap text-[13px] leading-relaxed [overflow-wrap:anywhere]">{c.body}</div>
                          </div>
                        </div>
                      ))}
                      <div className="flex flex-col gap-2">
                        <Label htmlFor="i-comment" className="sr-only">Write a comment</Label>
                        <Textarea id="i-comment" rows={2} placeholder="Write a comment…" value={comment} onChange={(e) => setComment(e.target.value)} className="min-h-16 border-input text-[13px] shadow-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 md:text-[13px]"
                          onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); void addComment(); } }} />
                        <div className="flex justify-end"><Button type="button" variant="outline" disabled={busy || !comment.trim()} onClick={addComment}>Comment</Button></div>
                      </div>
                    </section>
                  </>
                )}
              </div>

              {/* Sidebar: status and metadata */}
              <aside aria-label="Issue details" className="flex flex-col gap-4 border-t px-5 pb-5 pt-4 max-md:px-4 @2xl:border-l @2xl:border-t-0 @2xl:pt-1">
                {reading && issue && (
                  <dl className="flex flex-col gap-3.5 text-[13px] @2xl:pt-2">
                    <div className="flex flex-col gap-1"><dt className={labelCls}>Column</dt><dd>{issue.column}</dd></div>
                    <div className="flex flex-col gap-1"><dt className={labelCls}>Assignees</dt>
                      <dd className="flex flex-col gap-1">{who.length ? who.map((p) => <span key={p} className="flex items-center gap-2"><UserAvatar login={p} size={20} className="ring-0" /><span className="min-w-0 truncate">{p}</span></span>) : <span className="text-muted-foreground">Nobody</span>}</dd></div>
                    <div className="flex flex-col gap-1"><dt className={labelCls}>Labels</dt>
                      <dd className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        {chosen.map((l) => <LabelChip key={l.name} label={l} />)}
                        <button type="button" className={linkCls} onClick={() => setEditing(true)}><PlusIcon aria-hidden className="mr-0.5 inline size-3" />Add</button>
                      </dd></div>
                    {issue.milestone && <div className="flex flex-col gap-1"><dt className={labelCls}>Milestone</dt><dd>{issue.milestone.title}</dd></div>}
                    {issue.parent ? <div className="flex flex-col gap-1"><dt className={labelCls}>Parent issue</dt><dd><button type="button" className="rounded underline-offset-2 hover:underline" onClick={() => onNavigate({ number: issue.parent! })}>#{issue.parent}</button></dd></div> : null}
                  </dl>
                )}
                {!reading && (<>
                <Field label="Column" htmlFor="i-col">
                  <select id="i-col" className={selectCls} value={column} onChange={(e) => setColumn(e.target.value)}>{meta.columns.map((c) => <option key={c}>{c}</option>)}</select>
                </Field>

                <Field label="Assignees" htmlFor="i-who">
                  {shownPeople.length > 0 && (
                    <div className="flex flex-col">
                      {shownPeople.map((p) => {
                        const on = who.includes(p);
                        return (
                          <button key={p} type="button" role="checkbox" aria-checked={on} onClick={() => toggleWho(p)}
                            className={cn("-mx-1.5 flex min-h-7 items-center gap-2 rounded-md px-1.5 py-1 text-left text-[13px] hover:bg-accent/70 pointer-coarse:min-h-11", !on && "text-muted-foreground")}>
                            <UserAvatar login={p} size={20} className="ring-0" />
                            <span className="min-w-0 flex-1 truncate">{p}</span>
                            {on && <CheckIcon aria-hidden className="size-3.5" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  <Input id="i-who" name="assignee-login" autoComplete="off" spellCheck={false} placeholder={people.length > 8 ? "Search or add a login" : "Add a login"} value={whoDraft}
                    onChange={(e) => setWhoDraft(e.target.value)}
                    onKeyDown={(e) => { if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === ",") { e.preventDefault(); commitWho(); } }} />
                </Field>

                <Field label="Labels" hint={<button type="button" className={linkCls} onClick={() => setCreating((c) => !c)}>{creating ? "Cancel" : "New label"}</button>}>
                  {pickable.length > 10 && (
                    <Input aria-label="Filter labels" name="label-filter" autoComplete="off" placeholder="Filter labels" value={labelQuery} onChange={(e) => setLabelQuery(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) e.preventDefault(); }} />
                  )}
                  {pickable.length === 0 && !creating && <p className="text-[13px] text-muted-foreground">This repository has no labels yet.</p>}
                  <div className="scroll-thin -mr-2 flex max-h-40 flex-wrap gap-1 overflow-y-auto pr-2">
                    {shownLabels.map((l) => {
                      const on = labels.includes(l.name);
                      return (
                        <button key={l.name} type="button" aria-pressed={on} onClick={() => toggle(l.name)}
                          className={cn("inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[12px] leading-5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-9 pointer-coarse:px-3 pointer-coarse:text-[13px]", on ? "bg-selected text-foreground" : "text-muted-foreground hover:bg-accent/70 hover:text-foreground")}>
                          <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: `#${hex(l.color)}` }} />
                          <span className="truncate">{l.name}</span>
                          {on && <CheckIcon aria-hidden className="size-3" />}
                        </button>
                      );
                    })}
                  </div>
                  {creating && (
                    <div className="flex gap-1.5">
                      <input aria-label="Label color" type="color" className="h-8 w-9 shrink-0 cursor-pointer rounded-md border border-input bg-transparent p-0.5" value={newColor} onChange={(e) => setNewColor(e.target.value)} />
                      <Input aria-label="New label name" name="new-label" autoComplete="off" autoFocus placeholder="Label name" value={newLabel} onChange={(e) => setNewLabel(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); void addLabel(); } }} />
                      <Button type="button" variant="outline" disabled={busy || !newLabel.trim()} onClick={addLabel}>Add</Button>
                    </div>
                  )}
                </Field>

                <Field label="Milestone" htmlFor="i-ms">
                  <select id="i-ms" className={selectCls} value={milestone} onChange={(e) => setMilestone(e.target.value)}>
                    <option value="">None</option>{milestones.map((m) => <option key={m.number} value={m.number}>{m.title}</option>)}
                  </select>
                </Field>

                <Field label="Parent issue" htmlFor="i-parent" hint={parent && number ? <button type="button" className={linkCls} onClick={() => onNavigate({ number: Number(parent) })}>Open #{parent}</button> : undefined}>
                  <div className="relative">
                    <span aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 font-mono text-[13px] text-muted-foreground">#</span>
                    <Input id="i-parent" type="number" min={1} placeholder="None" value={parent} onChange={(e) => setParent(e.target.value)} className="pl-6" />
                  </div>
                </Field>
                </>)}
              </aside>
            </div>

            {error && <p role="alert" className="mx-5 mb-2 shrink-0 rounded-lg bg-destructive/10 px-3 py-2 text-[13px] text-destructive [overflow-wrap:anywhere] max-md:mx-4"><ErrorText error={error} /></p>}
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-t px-5 py-3 max-md:px-4">
              {number && issue && (
                <Button type="button" variant="ghost" disabled={busy} onClick={setState}>
                  {issue.state === "open" ? <><CircleCheckIcon />Close issue</> : <><CircleDotIcon />Reopen issue</>}
                </Button>
              )}
              {reading ? (
                <div className="ml-auto flex items-center gap-2">
                  {onAsk && <Button type="button" variant="outline" onClick={askAbout}><MessageSquareIcon />Ask the planner about this</Button>}
                </div>
              ) : (
              <div className="ml-auto flex items-center gap-2">
                <Button type="button" variant="ghost" onClick={() => { if (number && issue) { fill(issue); setError(""); setEditing(false); } else onClose(); }}>Cancel</Button>
                <Button type="submit" disabled={busy} aria-keyshortcuts="Control+Enter">
                  {busy && <Loader2Icon className="animate-spin" />}
                  {number ? "Save changes" : "Create issue"}
                  <span aria-hidden className="hidden font-mono text-[11px] font-normal opacity-60 sm:inline">{isMac ? "⌘" : "Ctrl"} ↵</span>
                </Button>
              </div>
              )}
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
