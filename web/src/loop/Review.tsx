import { useCallback, useEffect, useState } from "react";
import { ArrowLeftIcon, BotIcon, CircleAlertIcon, ClipboardListIcon, ExternalLinkIcon, FileDiffIcon, GitMergeIcon, GitPullRequestIcon, ImageIcon, MessageSquareWarningIcon, PaperclipIcon, RepeatIcon, ShieldCheckIcon, XCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, errMsg, q } from "@/lib/api";
import { ago, type Media, type IssueRuns, type Review as ReviewModel } from "@/lib/loop";
import { cn } from "@/lib/utils";
import { Menu, MenuItem } from "@/components/issue-bits";
import { StateRing, type RingState } from "@/components/state-ring";
import { ErrorText } from "@/components/toasts";
import { toneText, type Tone } from "./plain";
import { CiChip, ConfirmDialog, Fact, Notice, StatusMark, chip, tone } from "./bits";
import { Explain } from "@/chat/Explain";
import { PathStory } from "./PathStory";
import { takeReviewIntent } from "./build";

/* Only GitHub-hosted media is loaded inline; anything else in a PR comment is shown as a link the user can choose to open. */
const INLINE_HOST = /^https:\/\/(github\.com\/user-attachments\/|github\.com\/[^/]+\/[^/]+\/assets\/|[\w.-]+\.githubusercontent\.com\/)/i;
const REVIEWED = { approved: "The reviewer approved it", "changes-requested": "The reviewer asked for changes", "needs-human": "The agents stopped and asked for you", reviewed: "A review was posted, without a verdict", unreviewed: "No review has been posted yet" } as const;

/** The answer first: can this be merged, and if not, why. It says only what the evidence below says, never more. */
function answer(r: ReviewModel): { ring: RingState; tone: Tone; title: string; line: string; reasons: string[]; ready: boolean } {
  const pass = r.criteria.filter((c) => c.status === "pass" || c.status === "carried").length;
  const of = r.criteria.length;
  const tasks = of ? `${pass} of ${of} check${of === 1 ? "" : "s"} from the task passed` : "";
  if (r.pr.state !== "open") return { ring: "done", tone: "", title: r.pr.merged ? "Merged" : "Closed without merging", line: "Nothing left to decide here.", reasons: [], ready: false };
  const stuck = r.verdict.state === "needs-human";
  const reasons = [...r.merge.blockers, ...r.merge.cautions.filter((c) => !(stuck && /asked for you/.test(c))), ...(of && pass < of && !r.merge.cautions.some((c) => /from the task/.test(c)) ? [`${cap(tasks)}.`] : []), ...(r.verdict.stale ? ["The review was made on an earlier version of the branch."] : [])];
  if (r.merge.blockers.length || stuck) return { ring: "needs", tone: "bad", title: stuck ? "Needs your decision" : "Not ready to merge", line: stuck ? `${REVIEWED["needs-human"]}${r.patches.iteration ? ` after ${r.patches.iteration} ${r.patches.iteration === 1 ? "try" : "tries"}` : ""}. Send it back with a note, close it, or merge it yourself.` : "Sending it back with a note is the usual next step.", reasons, ready: false };
  if (reasons.length) return { ring: "asks", tone: "warn", title: "Look before merging", line: `${REVIEWED[r.verdict.state]}, but not everything is confirmed.`, reasons, ready: false };
  return { ring: "ready", tone: "good", title: "Looks ready to merge", line: `${REVIEWED.approved}${tasks ? `, ${tasks}` : ""} and the automatic checks on GitHub passed.`, reasons: [], ready: true };
}
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/* Inline `code` in criteria and evidence lines. */
function Code({ text }: { text: string }) {
  return <>{text.split(/(`[^`]+`)/g).map((p, i) => (p.startsWith("`") && p.endsWith("`") && p.length > 2
    ? <code key={i} className="rounded bg-muted px-1 py-px font-mono text-[12px] text-foreground">{p.slice(1, -1)}</code> : <span key={i}>{p}</span>))}</>;
}
function Section({ icon, title, aside, children }: { icon: React.ReactNode; title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="border-t pt-3">
      <header className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted-foreground">
        <span className="[&>svg]:size-3.5">{icon}</span>
        <h3 className="font-medium">{title}</h3>
        <span className="ml-auto flex items-center gap-1.5">{aside}</span>
      </header>
      {children}
    </section>
  );
}
function MediaTile({ m }: { m: Media }) {
  const [failed, setFailed] = useState(false);
  const inline = INLINE_HOST.test(m.url) && !failed;
  const link = <a href={m.url} target="_blank" rel="noreferrer noopener" className="flex items-center gap-1.5 truncate text-[12px] text-foreground underline-offset-2 hover:underline"><ExternalLinkIcon aria-hidden className="size-3 shrink-0" /><span className="truncate">{m.alt || m.url.replace(/^https:\/\//, "")}</span></a>;
  if (m.type === "artifact" || !inline) return <li className="flex min-h-10 flex-col justify-center rounded-lg bg-muted/70 px-3 py-2">{link}<span className="text-[11px] text-muted-foreground">{m.type}{!INLINE_HOST.test(m.url) && m.type !== "artifact" ? " · not loaded: external host" : ""} · {m.source}</span></li>;
  return (
    <li className="overflow-hidden rounded-lg bg-muted/70">
      {m.type === "video"
        ? <video src={m.url} controls preload="metadata" className="aspect-video w-full bg-black/80" onError={() => setFailed(true)} />
        : <a href={m.url} target="_blank" rel="noreferrer noopener"><img src={m.url} alt={m.alt || "Evidence attached to the pull request"} loading="lazy" referrerPolicy="no-referrer" className="aspect-video w-full object-cover" onError={() => setFailed(true)} /></a>}
      <div className="px-2.5 py-1.5">{link}<span className="text-[11px] text-muted-foreground">{m.source}</span></div>
    </li>
  );
}

type Action = null | "merge" | "changes" | "close";

/* Evidence first: criteria and their results, the gate, what was attached, the review trail. The diff comes last. */
export function Review({ repo, number, readOnly, onBack, onDone, onOpenIssue }: {
  repo: string; number: number; readOnly?: boolean; onBack?: () => void; onDone: (message: string) => void; onOpenIssue: (n: number) => void;
}) {
  const [r, setR] = useState<ReviewModel | null>(null);
  const [error, setError] = useState("");
  const [action, setAction] = useState<Action>(null);
  const [busy, setBusy] = useState(false);
  const [actErr, setActErr] = useState("");
  const [text, setText] = useState("");
  const [reset, setReset] = useState(false);
  const [notes, setNotes] = useState<LineNote[]>([]);
  const [runs, setRuns] = useState<IssueRuns | null>(null);

  const load = useCallback(async () => {
    setError("");
    try { setR(await api<ReviewModel>(`/api/loop/pr?repo=${q(repo)}&number=${number}`)); } catch (e) { setError(errMsg(e)); }
  }, [repo, number]);
  useEffect(() => {
    setRuns(null);
    const issue = r?.issue?.number ?? 0;
    if (!r || readOnly) return;
    api<IssueRuns>(`/api/loop/runs?repo=${q(repo)}&issue=${issue}&pr=${number}`).then(setRuns).catch(() => setRuns(null));
  }, [repo, number, r?.pr.head.sha, r?.issue?.number, readOnly]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setR(null); setAction(null); setText(""); setReset(false); setNotes([]); void load(); }, [load]);
  // "Ship it" pressed elsewhere lands here with the usual merge confirmation open, every warning in it.
  useEffect(() => { if (r && r.pr.number === number && r.pr.state === "open" && !readOnly && takeReviewIntent(repo, number) === "merge") setAction("merge"); }, [r, repo, number, readOnly]);

  if (error) return <div className="p-6"><Notice kind="bad" action={<Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>}>Could not load pull request #{number}. <ErrorText error={error} /></Notice></div>;
  if (!r) return <div className="flex flex-col gap-3 p-4 md:p-5" aria-busy="true"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-4 w-1/3" /><Skeleton className="mt-3 h-40 w-full rounded-xl" /><Skeleton className="h-24 w-full rounded-xl" /></div>;

  const close = () => { setAction(null); setActErr(""); };
  const submit = async (path: string, body: Record<string, unknown>, done: string) => {
    setBusy(true); setActErr("");
    try { await api(`/api/loop/pr/${path}`, { repo, number, confirm: true, ...body }); close(); onDone(done); void load(); } catch (e) { setActErr(errMsg(e)); }
    setBusy(false);
  };
  const a = answer(r);
  const pass = r.criteria.filter((c) => c.status === "pass" || c.status === "carried").length;
  const fail = r.criteria.filter((c) => c.status === "fail").length;
  const escalated = r.verdict.state === "needs-human" || r.patches.iteration >= r.patches.of;
  const open = r.pr.state === "open";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-3 pb-5 pt-1 md:px-5">
          <header>
            {onBack && <button type="button" onClick={onBack} className="mb-2 flex min-h-7 items-center gap-1 rounded-md text-[13px] text-muted-foreground hover:text-foreground @[720px]:hidden pointer-coarse:min-h-11"><ArrowLeftIcon className="size-3.5" />Inbox</button>}
            <h2 className="text-[17px] font-semibold leading-snug tracking-[-0.01em] [overflow-wrap:anywhere]">{r.pr.title}</h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted-foreground">
              <a href={r.pr.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-medium text-foreground/80 hover:underline"><GitPullRequestIcon aria-hidden className="size-3.5" />PR #{r.pr.number}<ExternalLinkIcon aria-hidden className="size-3" /></a>
              {r.issue && <>delivers <button type="button" onClick={() => onOpenIssue(r.issue!.number)} className="font-medium text-foreground/80 hover:underline">#{r.issue.number} {r.issue.title}</button></>}
              <span>· <span className="font-mono">{r.pr.head.ref}</span> → <span className="font-mono">{r.pr.base}</span></span>
              <span>· by @{r.pr.by}</span>
            </p>
            <Explain key={r.pr.number} kind="pr" repo={repo} number={r.pr.number} className="mt-1.5" />
          </header>

          <PathStory key={`${r.pr.state}-${r.pr.head.sha}`} repo={repo} pr={number} onShip={readOnly ? undefined : () => setAction("merge")} onChange={() => { setReset(escalated); setAction("changes"); }} />

          <section aria-label="Can this be merged" className="rounded-xl bg-muted/60 px-3.5 py-3">
            <p className="flex items-center gap-2 text-[15px] font-semibold"><StateRing state={a.ring} className="size-4" /><span className={a.tone ? toneText[a.tone] : undefined}>{a.title}</span></p>
            <p className="mt-1 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{a.line}</p>
            {a.reasons.length > 0 && (
              <ul className="mt-2 flex flex-col gap-1 text-[13px]">
                {a.reasons.map((x) => <li key={x} className="flex gap-2"><span aria-hidden className={cn("mt-[7px] size-1.5 shrink-0 rounded-full", r.merge.blockers.includes(x) ? "bg-destructive" : "bg-amber-500")} /><span className="min-w-0 [overflow-wrap:anywhere]">{x}</span></li>)}
              </ul>
            )}
            <p className="mt-2 flex flex-wrap items-center gap-x-2 text-[12.5px] text-muted-foreground">
              {r.gate.ci !== "failure" && <CiChip ci={r.gate.ci} />}
              {r.patches.iteration > 0 && <span className="inline-flex items-center gap-1"><RepeatIcon aria-hidden className="size-3" />try {r.patches.iteration} of {r.patches.of}</span>}
            </p>
          </section>

          {(r.plan || runs) && (
            <Section icon={<ClipboardListIcon aria-hidden />} title="Plan, agent runs and cost"
              aside={runs ? <>{runs.runs.length} session{runs.runs.length === 1 ? "" : "s"} · <span className="tabular-nums">${runs.costUsd.toFixed(2)}</span></> : null}>
              <div className="flex flex-col gap-3 py-2.5 text-[13px]">
                {r.plan && (
                  <details>
                    <summary className="cursor-pointer text-[12.5px] font-medium text-muted-foreground hover:text-foreground">The plan: task #{r.issue?.number}</summary>
                    <pre className="scroll-thin mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/70 px-3 py-2 font-sans text-[12.5px] leading-relaxed">{r.plan}</pre>
                  </details>
                )}
                {runs && runs.runs.length === 0 && <p className="text-muted-foreground">No saved agent session on this computer touched this task or PR.</p>}
                {runs && runs.runs.length > 0 && (
                  <ol className="flex flex-col gap-1.5">
                    {runs.runs.map((x) => (
                      <li key={x.id} className="flex items-start gap-2 text-[12.5px]">
                        <BotIcon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", x.ok ? "text-muted-foreground" : "text-destructive")} />
                        <span className="min-w-0 flex-1 text-muted-foreground [overflow-wrap:anywhere]">
                          <span className="text-foreground">{ago(x.at)} ago</span> · {x.turns} turns · <span className="tabular-nums">${x.costUsd.toFixed(2)}</span>{x.shared && " (session shared with other tasks)"}{!x.ok && " · ended with an error"}
                          {x.notes.length > 0 && <span className="block truncate font-mono text-[11.5px]" title={x.notes.join(" | ")}>{x.notes[0]}</span>}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
                {runs && runs.runs.length > 0 && <p className="text-[12px] text-muted-foreground">${runs.exactCostUsd.toFixed(2)} was spent in sessions that worked only on this task. A session is billed as a whole, so shared sessions are not split.</p>}
              </div>
            </Section>
          )}

          <Section icon={<ShieldCheckIcon aria-hidden />} title="Checks from the task"
            aside={r.criteria.length ? <><span className={cn(fail ? "text-destructive" : pass === r.criteria.length ? "text-success" : "")}>{pass} of {r.criteria.length} passed{fail > 0 && ` · ${fail} failed`}</span>{r.verdict.by && <span>· run by @{r.verdict.by} {ago(r.verdict.at)} ago</span>}</> : null}>
            {r.criteria.length === 0 ? (
              <p className="py-2.5 text-[13px] text-muted-foreground">{r.issue ? "The task has no checklist of checks, so there is nothing to hold this pull request against." : "This PR does not say which task it closes (no \"Closes #N\"), so there are no criteria to check."}</p>
            ) : (
              <ul className="divide-y">
                {r.criteria.map((c, i) => (
                  <li key={i} className="flex gap-3 py-2.5">
                    <StatusMark status={c.status} className="mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] [overflow-wrap:anywhere]"><Code text={c.criterion} /></p>
                      <p className={cn("mt-0.5 text-[12.5px] [overflow-wrap:anywhere]", c.status === "fail" ? "text-destructive" : "text-muted-foreground")}>
                        {c.evidence ? <Code text={c.evidence} /> : r.verdict.state === "unreviewed" ? "Waiting for the reviewer." : "The reviewer's comment does not report this criterion."}
                      </p>
                    </div>
                    {c.claim !== "unknown" && c.status === "unknown" && <span className={cn(chip, tone.neutral, "self-start")} title="Checked off in the PR description by the implementer. A claim, not evidence.">implementer: {c.claim}</span>}
                  </li>
                ))}
              </ul>
            )}
            {r.verdict.stale && <p className="border-t py-2 text-[12px] text-amber-800 dark:text-amber-300">The latest review was made on an earlier commit ({r.verdict.commit.slice(0, 7)}); the branch has moved to {r.pr.head.sha.slice(0, 7)} since.</p>}
          </Section>

          <Section icon={<CircleAlertIcon aria-hidden />} title="Checks that ran" aside={<span className="font-mono">{r.pr.head.sha.slice(0, 7)}</span>}>
            <div className="flex flex-col gap-2 py-2.5 text-[13px]">
              <div className="flex gap-3">
                <StatusMark status={r.gate.review?.status ?? "unknown"} className="mt-0.5" />
                <p className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">The checks command, run by the reviewer on a clean copy. </span><span className="text-muted-foreground">{r.gate.review ? <Code text={r.gate.review.text} /> : "Not reported in the review."}</span></p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pl-8">
                {r.gate.runs.length === 0 && <span className="text-[12.5px] text-muted-foreground">No automatic checks reported on GitHub for this commit.</span>}
                {r.gate.runs.map((c) => {
                  const bad = c.conclusion && !["success", "skipped", "neutral"].includes(c.conclusion);
                  return <a key={c.name} href={c.url || undefined} target="_blank" rel="noreferrer noopener" className={cn(chip, c.status !== "completed" ? tone.info : bad ? tone.bad : tone.good, "hover:underline")}>{c.name} · {c.status !== "completed" ? "running" : c.conclusion}</a>;
                })}
              </div>
            </div>
          </Section>

          {r.media.length > 0 && (
            <Section icon={<ImageIcon aria-hidden />} title="Evidence attached" aside={`${r.media.length} item${r.media.length === 1 ? "" : "s"}`}>
              <ul className="grid gap-3 py-2.5 sm:grid-cols-2">{r.media.map((m) => <MediaTile key={m.url} m={m} />)}</ul>
            </Section>
          )}

          <Section icon={<MessageSquareWarningIcon aria-hidden />} title="What the reviewer found, and each try" aside={r.patches.rounds.length > 0 ? `${r.patches.rounds.length} round${r.patches.rounds.length === 1 ? "" : "s"}` : null}>
            <div className="flex flex-col gap-3 py-2.5 text-[13px]">
              {r.findings.length > 0 ? (
                <ul className="flex flex-col gap-1.5">{r.findings.map((f, i) => <li key={i} className="flex gap-2"><span aria-hidden className="mt-[7px] size-1.5 shrink-0 rounded-full bg-orange-500" /><span className="min-w-0 [overflow-wrap:anywhere]"><Code text={f} /></span></li>)}</ul>
              ) : <p className="text-muted-foreground">{r.reviews.length ? "The latest review lists no open findings." : "No review has been posted yet."}</p>}
              {r.patches.rounds.length > 0 && (
                <ol className="flex flex-col gap-1.5 border-t pt-3">
                  {r.patches.rounds.map((p, i) => (
                    <li key={i} className="flex gap-2 text-[12.5px]">
                      <span className={cn(chip, p.n >= p.of ? tone.bad : tone.warn, "self-start")}>{p.n}/{p.of}</span>
                      <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]"><span className="text-foreground">{p.rebase ? "Brought up to date" : p.reset ? "Tries started again" : "Fix"}</span> {ago(p.at)} ago{p.note && <> · {p.note}</>}</span>
                    </li>
                  ))}
                </ol>
              )}
              {r.reviews.length > 0 && (
                <details className="border-t pt-2">
                  <summary className="cursor-pointer text-[12.5px] text-muted-foreground hover:text-foreground">Full review text ({r.reviews.length})</summary>
                  <ol className="mt-2 flex flex-col gap-2">
                    {r.reviews.map((rv) => (
                      <li key={rv.id} className="rounded-lg bg-muted/70 px-3 py-2">
                        <p className="text-[11.5px] text-muted-foreground">@{rv.by} · {ago(rv.at)} ago · {rv.state === "COMMENTED" ? "comment-form review" : rv.state.toLowerCase().replace("_", " ")}</p>
                        <pre className="mt-1 whitespace-pre-wrap break-words font-sans text-[12.5px] leading-relaxed">{rv.body}</pre>
                      </li>
                    ))}
                  </ol>
                </details>
              )}
            </div>
          </Section>

          <Section icon={<FileDiffIcon aria-hidden />} title="Changed files" aside={<><span className="text-success">+{r.pr.additions}</span><span className="text-destructive">−{r.pr.deletions}</span><span>· {r.pr.changed_files} file{r.pr.changed_files === 1 ? "" : "s"}</span></>}>
            <ul className="mt-1 divide-y">
              {r.files.map((f) => (
                <li key={f.filename}>
                  <details className="group/file">
                    <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-md px-1 py-1.5 text-[12.5px] hover:bg-accent/50 [&::-webkit-details-marker]:hidden">
                      <span className="min-w-0 flex-1 truncate font-mono">{f.filename}</span>
                      {f.status !== "modified" && <span className={cn(chip, tone.neutral)}>{f.status}</span>}
                      <span className="shrink-0 tabular-nums text-success">+{f.additions}</span><span className="shrink-0 tabular-nums text-destructive">−{f.deletions}</span>
                    </summary>
                    {f.patch
                      ? <DiffLines path={f.filename} patch={f.patch} notes={notes} onChange={setNotes} canNote={!readOnly} onAsk={() => setAction("changes")} />
                      : <p className="px-1 py-2 text-[12px] text-muted-foreground">No inline diff for this file.</p>}
                  </details>
                </li>
              ))}
            </ul>
            <p className="border-t py-2 text-[12px] text-muted-foreground">The diff is secondary here. <a href={r.diffUrl} target="_blank" rel="noreferrer noopener" className="text-foreground underline underline-offset-2">Open the full diff on GitHub</a>.</p>
          </Section>
        </div>
      </div>

      <footer className="@container shrink-0 border-t px-3 py-2 md:px-5">
        <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto basis-full text-[12px] text-muted-foreground @md:basis-auto">{readOnly ? "Read-only mode: actions are disabled." : <>Acting as <span className="font-medium text-foreground/80">@{r.as}</span></>}</span>
        {/* The button that stands out is the one the evidence supports. Merging against it stays possible, one step further away, with every warning in its confirmation. */}
        {!a.ready && (
          <Menu label="More pull request actions" side="top" disabled={!open || readOnly}>
            <MenuItem onSelect={() => setAction("merge")}><GitMergeIcon />Merge anyway</MenuItem>
          </Menu>
        )}
        <Button variant="ghost" disabled={!open || readOnly} onClick={() => setAction("close")}><XCircleIcon />Close it</Button>
        <Button variant={a.ready ? "outline" : "default"} disabled={!open || readOnly} onClick={() => { setReset(escalated); setAction("changes"); }}>Send back with a note</Button>
        {a.ready && <Button disabled={!open || readOnly} onClick={() => setAction("merge")}><GitMergeIcon />Merge</Button>}
        </div>
      </footer>

      <ConfirmDialog open={action === "merge"} busy={busy} error={actErr} onClose={close} title={`Squash-merge PR #${r.pr.number}?`} description={r.pr.title}
        confirmLabel={r.merge.cautions.length ? "Merge anyway" : `Merge PR #${r.pr.number}`} danger={r.merge.cautions.length > 0} disabled={!r.merge.ok}
        onConfirm={() => void submit("merge", { sha: r.merge.sha }, `PR #${r.pr.number} merged into ${r.pr.base}`)}>
        <div>
          <Fact label="Into"><span className="font-mono">{r.pr.base}</span> of {repo}, as @{r.as}</Fact>
          <Fact label="Commit"><span className="font-mono">{r.merge.sha.slice(0, 10)}</span> · squash</Fact>
          <Fact label="Change">{r.pr.changed_files} files, +{r.pr.additions} −{r.pr.deletions}</Fact>
          <Fact label="Checks from the task">{r.criteria.length ? `${pass} of ${r.criteria.length} passed${fail ? `, ${fail} failed` : ""}` : "none"}</Fact>
          <Fact label="Checks on GitHub">{r.gate.ci === "none" ? "none reported" : r.gate.ci === "success" ? "passed" : r.gate.ci === "failure" ? "failing" : "still running"}</Fact>
          {r.issue && <Fact label="Closes">#{r.issue.number} {r.issue.title}</Fact>}
        </div>
        {r.merge.blockers.map((b) => <Notice key={b} kind="bad">{b}</Notice>)}
        {r.merge.cautions.map((c) => <Notice key={c} kind="warn">{c}</Notice>)}
        <p className="text-muted-foreground">Only this exact commit is merged: if the branch moved since you loaded this page, GitHub refuses and nothing happens.</p>
      </ConfirmDialog>

      <ConfirmDialog open={action === "changes"} busy={busy} error={actErr} onClose={close} title={`Send pull request #${r.pr.number} back with a note`} confirmLabel="Post and hand back to the agents"
        description="Your note is posted on the pull request and the task is labeled status:changes-requested, so an agent fixes it on the next round."
        disabled={text.trim().length < 3 && !notes.length} onConfirm={() => void submit("request-changes", { body: text, resetBudget: reset, lines: notes }, `Changes requested on PR #${r.pr.number}`)}>
        <Textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} rows={5} placeholder={notes.length ? "Anything else? (optional)" : "What has to change, as concretely as you can. The agent works from this text."} className="text-[13px]" />
        {notes.length > 0 && (
          <ul aria-label="Line comments" className="flex max-h-32 flex-col gap-1 overflow-auto text-[12px]">
            {notes.map((n, i) => <li key={`${n.path}:${n.side}:${n.line}:${i}`} className="rounded-md bg-muted/70 px-2 py-1"><span className="font-mono">{n.path}:{n.line}</span> {n.text}</li>)}
          </ul>
        )}
        {escalated && (
          <label className="flex cursor-pointer items-start gap-2">
            <Checkbox checked={reset} onCheckedChange={(c) => setReset(c === true)} className="mt-0.5" />
            <span>Start the count of tries again and remove <span className="font-mono text-[12px]">needs-human</span>. Without this the agents will not touch a pull request that waits for your decision.</span>
          </label>
        )}
        <p className="flex items-start gap-1.5 text-muted-foreground"><PaperclipIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />If you are giving the same correction a second time, ask the planner for a task that adds it to the checks command instead.</p>
      </ConfirmDialog>

      <ConfirmDialog open={action === "close"} busy={busy} error={actErr} onClose={close} danger title={`Close PR #${r.pr.number} without merging?`} confirmLabel="Close pull request"
        description={r.issue ? `Task #${r.issue.number} is marked needs-human, so no agent takes it again until you decide what happens next.` : "The pull request is closed on GitHub."}
        onConfirm={() => void submit("close", { reason: text }, `PR #${r.pr.number} closed`)}>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="Reason (optional, posted on the task)" className="text-[13px]" />
      </ConfirmDialog>
    </div>
  );
}

export type LineNote = { path: string; line: number; side: "LEFT" | "RIGHT"; text: string };

/** A file's diff with a "+" on every line: add a comment there and it goes back to the agent with Request changes. */
function DiffLines({ path, patch, notes, onChange, canNote, onAsk }: { path: string; patch: string; notes: LineNote[]; onChange: (n: LineNote[]) => void; canNote: boolean; onAsk: () => void }) {
  const [at, setAt] = useState("");
  const [draft, setDraft] = useState("");
  let oldN = 0, newN = 0;
  const rows = patch.split("\n").map((l, i) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
    if (hunk) { oldN = Number(hunk[1]); newN = Number(hunk[2]); return { i, l, line: 0, side: "RIGHT" as const }; }
    if (l.startsWith("-")) return { i, l, line: oldN++, side: "LEFT" as const };
    if (l.startsWith("\\")) return { i, l, line: 0, side: "RIGHT" as const };
    if (l.startsWith("+")) return { i, l, line: newN++, side: "RIGHT" as const };
    oldN++; // an unchanged line is on both sides
    return { i, l, line: newN++, side: "RIGHT" as const };
  });
  const mine = notes.filter((n) => n.path === path);
  const add = (line: number, side: "LEFT" | "RIGHT") => {
    if (!draft.trim()) return;
    onChange([...notes, { path, line, side, text: draft.trim() }]); setAt(""); setDraft("");
  };
  return (
    <div className="scroll-thin mb-2 max-h-96 overflow-auto rounded-lg bg-muted/70 py-1 font-mono text-[11.5px] leading-relaxed">
      {rows.map(({ i, l, line, side }) => {
        const key = `${side}:${line}`;
        const here = mine.filter((n) => n.line === line && n.side === side);
        return (
          <div key={i}>
            <div className={cn("group/line flex items-start", l.startsWith("+") ? "text-success" : l.startsWith("-") ? "text-destructive" : l.startsWith("@@") ? "text-muted-foreground" : "")}>
              {canNote && line > 0
                ? <button type="button" aria-label={`Comment on line ${line}`} onClick={() => { setAt(at === key ? "" : key); setDraft(""); }} className="w-8 shrink-0 text-center text-muted-foreground opacity-40 hover:text-foreground hover:opacity-100 group-hover/line:opacity-100 focus-visible:opacity-100">+</button>
                : <span className="w-8 shrink-0" />}
              <span className="min-w-0 flex-1 whitespace-pre pr-4">{l || " "}</span>
            </div>
            {here.map((n, k) => (
              <div key={k} className="ml-8 mr-4 my-0.5 flex items-start gap-2 rounded-md bg-background px-2 py-1 font-sans text-[12px] text-foreground ring-1 ring-border">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{n.text}</span>
                <button type="button" aria-label="Remove comment" className="text-muted-foreground hover:text-foreground" onClick={() => onChange(notes.filter((x) => x !== n))}>×</button>
              </div>
            ))}
            {at === key && (
              <form className="ml-8 mr-4 my-1 flex gap-2 font-sans" onSubmit={(e) => { e.preventDefault(); add(line, side); }}>
                <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="What should change on this line?" className="min-w-0 flex-1 rounded border bg-background px-2 py-1 text-[12px]" />
                <button type="submit" disabled={!draft.trim()} className="rounded border px-2 text-[12px] disabled:opacity-50">Add</button>
              </form>
            )}
          </div>
        );
      })}
      {mine.length > 0 && (
        <div className="mx-4 mt-1 flex items-center gap-2 font-sans text-[12px] text-muted-foreground">
          {notes.length} comment{notes.length === 1 ? "" : "s"} ready.
          <button type="button" className="font-medium text-foreground underline underline-offset-2" onClick={onAsk}>Send them back to the agent</button>
        </div>
      )}
    </div>
  );
}
