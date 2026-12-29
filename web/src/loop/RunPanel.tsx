import { useEffect, useState } from "react";
import { CheckIcon, ChevronDownIcon, OctagonXIcon, PauseIcon, PlayIcon, RepeatIcon, ShieldAlertIcon, SquareIcon, TerminalIcon, WrenchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errMsg } from "@/lib/api";
import { ago, isActive, type Autonomy, type LoopHandle, type RunEvent } from "@/lib/loop";
import { cn } from "@/lib/utils";
import { DropdownMenu } from "radix-ui";
import { Menu, MenuItem, menuItemCls } from "@/components/issue-bits";
import { ConfirmDialog, Fact, Notice } from "./bits";
import { AutoStart } from "./AutoStart";
import { HandOff } from "./HandOff";

const DIAL: { id: Autonomy; title: string; note: string }[] = [
  { id: "supervised", title: "Supervised", note: "One action per tick. You merge every pull request." },
  { id: "parallel", title: "Parallel supervised", note: "Several tasks at once, one per module. You still merge every pull request." },
  { id: "auto", title: "Auto-merge", note: "Approved, green pull requests merge themselves. Agents can merge to your base branch." },
];
const STATUS = { idle: "Idle", starting: "Preparing workspace…", running: "Running", waiting: "Waiting for next tick", paused: "Paused" } as const;

function EventLine({ e }: { e: RunEvent }) {
  const time = e.t.slice(11, 19);
  const body = e.type === "tool" ? <><span className="text-foreground/60">{e.name === "Bash" ? "$" : e.name}</span> {e.summary}</>
    : e.type === "tool_result" ? <span className={e.isError ? "text-destructive" : "text-muted-foreground"}>{e.isError ? "✗ " : "↳ "}{e.text || "ok"}</span>
      : e.type === "result" ? <span className={e.isError ? "text-destructive" : "text-success"}>{e.isError ? "Failed: " : "Result: "}{e.text}</span>
        : e.type === "init" ? <span className="text-muted-foreground">session started · {e.model}</span>
          : e.type === "stderr" ? <span className="text-amber-700 dark:text-amber-400">{e.text}</span>
            : <span className={e.type === "note" ? "text-muted-foreground" : ""}>{e.text}</span>;
  return (
    <li className="flex gap-2 py-px">
      <span className="shrink-0 text-muted-foreground/60">{time}</span>
      {e.sub && <span className="shrink-0 text-live" title="From a dispatched agent (implementer, reviewer or patcher)">agent</span>}
      <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{body}</span>
    </li>
  );
}

/* Start, pause and stop delivery ticks for the selected repo, and watch what the loop is doing. */
export function RunPanel({ repo, loop, onToast }: { repo: string; loop: LoopHandle; onToast: (text: string, kind?: "error" | "info") => void }) {
  const { pre, run, act } = loop;
  const [dialog, setDialog] = useState<null | { kind: "start"; mode: "once" | "continuous" } | { kind: "setup" } | { kind: "dial"; to: Autonomy }>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ack, setAck] = useState("");
  const [parallel, setParallel] = useState(3);
  const [logOpen, setLogOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [, tick] = useState(0);
  const active = isActive(run);
  useEffect(() => { if (!active) return; const t = window.setInterval(() => tick((n) => n + 1), 1000); return () => window.clearInterval(t); }, [active]);
  useEffect(() => { if (run?.parallel) setParallel(run.parallel); }, [run?.parallel]);
  if (!run || !pre) return <div className="mx-3 mb-1.5 h-8 animate-pulse rounded-lg bg-muted md:mx-5" aria-busy="true" aria-label="Loading the run panel" />;

  const close = () => { setDialog(null); setErr(""); setAck(""); };
  const go = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true); setErr("");
    try { await fn(); close(); if (done) onToast(done); } catch (e) { setErr(errMsg(e)); }
    setBusy(false);
  };
  const quick = async (path: string, done: string) => { try { await act(path); onToast(done); } catch (e) { onToast(errMsg(e), "error"); } };

  const blockers = pre.blockers;
  const noGate = blockers.find((b) => b.code === "no-gate");
  const hard = blockers.filter((b) => b.code !== "no-gate");
  const canStart = !active && blockers.length === 0;
  const events = run.tick?.events ?? run.lastTick?.events ?? [];
  const dial = DIAL.find((d) => d.id === run.autonomy)!;
  const last = run.lastTick;
  const elapsed = run.tick ? ago(run.tick.startedAt) : "";
  const line = run.status === "running" ? run.tick?.activity
    : run.status === "waiting" ? `Next tick in ${run.nextAt ? ago(new Date(2 * Date.now() - Date.parse(run.nextAt)).toISOString()) : "a moment"}${last?.idle ? " · the last one found nothing to do" : ""}`
      : run.status === "paused" ? "Paused. Resume to run the next tick."
        : run.lastError ? run.lastError
          : last ? `Last ${last.kind === "init" ? "setup" : "tick"} ${ago(last.endedAt)} ago: ${last.error || (last.idle ? "nothing to dispatch" : last.text.split("\n")[0] || "done")}` : "No tick has run yet for this repository.";

  const problems = hard.length + (noGate ? 1 : 0);
  const statusText = run.pausing ? "Pausing after this tick" : STATUS[run.status];

  return (
    <section aria-label="Run control" className="@container shrink-0">
      {/* One line: state, autonomy, run. The state opens the rest: counters, auto-start, log. */}
      <div className="flex min-h-10 flex-wrap items-center gap-x-1 gap-y-1 px-1.5 pb-1.5 md:px-3.5">
        <button type="button" aria-expanded={logOpen} aria-controls="run-more" aria-label={`${statusText}. Run details: counters, auto-start and log`} title="Counters, auto-start and log" onClick={() => setLogOpen((o) => !o)}
          className="flex h-7 min-w-0 items-center gap-2 rounded-md px-1.5 outline-none hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:h-11">
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", run.status === "running" ? "animate-pulse bg-live motion-reduce:animate-none" : run.status === "idle" ? "bg-muted-foreground/40" : run.status === "paused" ? "bg-amber-500" : "bg-live/60")} />
          <span className="truncate text-[13px] font-medium">{statusText}{run.status === "running" && elapsed && <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">{elapsed}</span>}</span>
          {run.mode && <span className="shrink-0 text-[12px] text-muted-foreground">{run.mode === "once" ? "one tick" : run.mode}</span>}
          <ChevronDownIcon aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", logOpen && "rotate-180")} />
        </button>
        {problems > 0 && (
          <button type="button" aria-expanded={setupOpen} aria-controls="run-setup" onClick={() => setSetupOpen((o) => !o)}
            className="flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[13px] text-amber-800 outline-none hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-ring/40 dark:text-amber-300 pointer-coarse:h-11">
            Setup needed<ChevronDownIcon aria-hidden className={cn("size-3.5 transition-transform", setupOpen && "rotate-180")} />
          </button>
        )}
        <span className={cn("hidden min-w-0 flex-1 truncate pl-1 text-[12.5px] text-muted-foreground @3xl:block", run.status === "running" && "font-mono text-[12px]", run.lastError && !active && "text-destructive")} title={line}>{line}</span>
        {/* Kept together, so a long state wraps the pair as one. */}
        <div className="ml-auto flex shrink-0 items-center gap-1 pr-1.5">
        <Menu label="Autonomy" disabled={active || run.readOnly}
          trigger={
            <button type="button" aria-label={`Autonomy: ${dial.title}. Change`} title={dial.note}
              className={cn("flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[13px] text-foreground/80 outline-none hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60 disabled:hover:bg-transparent data-[state=open]:bg-accent pointer-coarse:h-11", run.autonomy === "auto" && "text-amber-800 dark:text-amber-300")}>
              {dial.title}{run.autonomy !== "supervised" && ` ×${run.parallel}`}<ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
            </button>
          }>
          <DropdownMenu.RadioGroup value={run.autonomy} onValueChange={(v) => { const to = v as Autonomy; if (to === run.autonomy) return; if (to === "supervised") void go(() => act("autonomy", { autonomy: to }), "Autonomy set to Supervised"); else setDialog({ kind: "dial", to }); }}>
            {DIAL.map((d) => (
              <DropdownMenu.RadioItem key={d.id} value={d.id} className={cn(menuItemCls, "items-start py-1.5")}>
                <CheckIcon aria-hidden className={cn("mt-0.5", d.id !== run.autonomy && "invisible")} />
                <span className="min-w-0"><span className="block">{d.title}</span><span className="block max-w-64 text-[12px] leading-snug text-muted-foreground">{d.note}</span></span>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </Menu>

        {!active ? (
          <Menu label="Run" disabled={!canStart}
            trigger={<Button size="sm" data-tour="run" disabled={!canStart} title={canStart ? "Run the delivery loop" : "Setup needed before the loop can run"}><PlayIcon className="hidden @md:block" />Run<ChevronDownIcon className="-mr-0.5 opacity-70" /></Button>}>
            <MenuItem onSelect={() => setDialog({ kind: "start", mode: "once" })}><PlayIcon />Run one tick</MenuItem>
            <MenuItem onSelect={() => setDialog({ kind: "start", mode: "continuous" })}><RepeatIcon />Run continuously</MenuItem>
          </Menu>
        ) : (
          <>
            {run.mode === "continuous" && (run.status === "paused" || run.pausing
              ? <Button size="sm" variant="ghost" onClick={() => void quick("resume", "Resumed")}><PlayIcon />Resume</Button>
              : <Button size="sm" variant="ghost" onClick={() => void quick("pause", "Pausing after the current tick")}><PauseIcon />Pause</Button>)}
            <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" onClick={() => void quick("stop", "Stopped. The session and everything it started were killed.")}><SquareIcon />Stop</Button>
          </>
        )}
        </div>
      </div>

      {problems > 0 && setupOpen && (
        <div id="run-setup" className="mx-3 mb-2 flex flex-col gap-3 rounded-lg bg-muted/70 px-3 py-2.5 text-[13px] md:mx-5">
          {hard.map((b) => (
            <div key={b.code} className="flex items-start gap-2">
              <OctagonXIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {b.text}
                {b.code === "plugin" && pre.plugin.help.length > 0 && (
                  <span className="mt-1 block text-muted-foreground">Install it yourself in a terminal, then refresh (gh-board never installs plugins):
                    <code className="mt-1.5 block whitespace-pre-wrap rounded-md bg-background px-2 py-1.5 font-mono text-[12px] text-foreground">{pre.plugin.help.join("\n")}</code>
                  </span>
                )}
              </div>
            </div>
          ))}
          {noGate && (
            <div className="flex flex-wrap items-start gap-x-2 gap-y-2">
              <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <p className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]"><span className="font-medium">The loop will not run without a gate.</span> {noGate.text}</p>
              {!hard.length && !active && <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "setup" })}><WrenchIcon />Set up this repo</Button>}
            </div>
          )}
        </div>
      )}

      {logOpen && (
        <div id="run-more" className="mx-3 mb-2 flex flex-col gap-2 rounded-lg bg-muted/70 px-3 py-2.5 md:mx-5">
          <p className={cn("text-[13px] [overflow-wrap:anywhere]", run.lastError && !active ? "text-destructive" : "text-muted-foreground")}>{line}</p>
          <dl className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[12.5px] tabular-nums text-muted-foreground">
            {([["Ticks", run.counters.ticks], ["PRs opened", run.counters.prsOpened], ["Merged", run.counters.merged], ["Escalations", run.counters.escalations]] as const).map(([k, v]) => (
              <div key={k} className="flex items-baseline gap-1"><dt>{k}</dt><dd className="font-medium text-foreground">{v}</dd></div>
            ))}
            <div className="flex items-baseline gap-1" title={`Daily cap: ${run.today.cap} ticks per repository (RUNNER_DAILY_TICKS). Each tick: up to ${run.limits.maxTurns} turns and ${Math.round(run.limits.tickTimeoutS / 60)} minutes.`}>
              <dt>Today</dt><dd className={cn("font-medium text-foreground", run.today.ticks >= run.today.cap && "text-destructive")}>{run.today.ticks}/{run.today.cap}</dd>
              {run.today.costUsd > 0 && <dd title="Cost reported by Claude Code for today's ticks (API-equivalent on a subscription)">· ${run.today.costUsd.toFixed(2)}</dd>}
            </div>
          </dl>
          <div className="flex flex-col">
            <AutoStart repo={repo} readOnly={run.readOnly} onToast={onToast} />
            <HandOff repo={repo} readOnly={run.readOnly} busyRun={active} onToast={onToast} onStarted={() => void loop.refresh()} />
          </div>
          {last && !run.tick && last.denials.length > 0 && (
            <p className="text-[12.5px] text-amber-800 dark:text-amber-300">
              {last.denials.length} action{last.denials.length === 1 ? " was" : "s were"} denied by the allowlist: <span className="font-mono">{last.denials.slice(0, 3).map((d) => d.summary).join(" · ")}</span>
            </p>
          )}
          <div className="border-t pt-2">
            <h3 className="flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground"><TerminalIcon aria-hidden className="size-3.5" />Log</h3>
            <ol aria-label="Tick log" className="scroll-thin mt-1 max-h-56 overflow-y-auto font-mono text-[11.5px] leading-relaxed">
              {events.length ? events.slice(-80).map((e, i) => <EventLine key={`${e.t}-${i}`} e={e} />) : <li className="text-muted-foreground">Nothing logged yet. Each tick is kept in .runs/ on this machine, with tokens scrubbed.</li>}
            </ol>
          </div>
        </div>
      )}

      <ConfirmDialog open={dialog?.kind === "start"} busy={busy} error={err} onClose={close}
        title={dialog?.kind === "start" && dialog.mode === "continuous" ? `Run the loop continuously on ${repo}?` : `Run one tick on ${repo}?`}
        description="Agents will work in git worktrees on this machine, push branches and open pull requests on GitHub."
        confirmLabel={dialog?.kind === "start" && dialog.mode === "continuous" ? "Start the loop" : "Run one tick"}
        onConfirm={() => dialog?.kind === "start" && void go(() => act("start", { mode: dialog.mode, confirm: true }), dialog.mode === "continuous" ? "Loop started" : "Tick started")}>
        <div>
          <Fact label="Command"><span className="font-mono text-[12px]">{pre.permissions.command}</span></Fact>
          <Fact label="Autonomy">{dial.title}{run.autonomy !== "supervised" && ` ×${run.parallel}`}</Fact>
          <Fact label="Merges">{run.autonomy === "auto" ? "By the loop, when approved and green" : "By you, from the inbox"}</Fact>
          <Fact label="GitHub identity">@{pre.account} · {pre.token?.label}</Fact>
          <Fact label="Claude">{pre.claude.auth}{pre.claude.billing === "api" ? " · API billing" : ""}</Fact>
          <Fact label="Limits">{run.today.ticks}/{run.today.cap} ticks today · {Math.round(run.limits.tickTimeoutS / 60)} min and {run.limits.maxTurns} turns per tick</Fact>
        </div>
        {pre.token?.broad && <Notice kind="warn" icon={<ShieldAlertIcon aria-hidden />}>The session gets @{pre.account}&apos;s {pre.token.label}, which can reach every repository that account can. A fine-grained token limited to <span className="font-mono">{repo}</span> is the safe choice.</Notice>}
        {run.autonomy === "auto" && <Notice kind="warn" icon={<ShieldAlertIcon aria-hidden />}>Auto-merge is on: approved pull requests with green checks are merged without you.</Notice>}
        <p className="text-muted-foreground">Issues, pull requests and repository files are untrusted input to the agents. The gate and {run.autonomy === "auto" ? "CI" : "your merge"} are the controls. Stop kills the session and everything it started.</p>
      </ConfirmDialog>

      <ConfirmDialog open={dialog?.kind === "setup"} busy={busy} error={err} onClose={close} title={`Set up ${repo} for the delivery loop?`} confirmLabel="Run setup"
        description="Runs /delivery-loop:init once, through the same runner and limits as a tick."
        onConfirm={() => void go(() => act("setup", { confirm: true }), "Setup started")}>
        <p>This changes GitHub and the repository:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>creates the loop&apos;s labels (<span className="font-mono text-[12px]">task, epic, status:*, size:*, module:*, needs-human</span>);</li>
          <li>scaffolds <span className="font-mono text-[12px]">.claude/delivery.conf</span>, a starter gate <span className="font-mono text-[12px]">scripts/check.sh</span>, a styleguides stub, and ignores <span className="font-mono text-[12px]">.worktrees/</span>;</li>
          <li>pushes them on a branch and opens a pull request. Nothing is merged: review the gate, then merge it yourself.</li>
        </ul>
        <Fact label="GitHub identity">@{pre.account} · {pre.token?.label}</Fact>
      </ConfirmDialog>

      <ConfirmDialog open={dialog?.kind === "dial"} busy={busy} error={err} onClose={close} danger={dialog?.kind === "dial" && dialog.to === "auto"}
        title={dialog?.kind === "dial" && dialog.to === "auto" ? "Let the loop merge its own pull requests?" : "Run several tasks at once?"}
        confirmLabel={dialog?.kind === "dial" && dialog.to === "auto" ? "Enable auto-merge" : "Enable parallel runs"}
        disabled={dialog?.kind === "dial" && dialog.to === "auto" && ack !== "auto-merge"}
        onConfirm={() => dialog?.kind === "dial" && void go(() => act("autonomy", { autonomy: dialog.to, parallel, confirm: true, acknowledge: ack }), `Autonomy set to ${DIAL.find((d) => d.id === dialog.to)!.title}`)}>
        <p>{dialog?.kind === "dial" && DIAL.find((d) => d.id === dialog.to)!.note}</p>
        {dialog?.kind === "dial" && dialog.to === "auto" && (
          <Notice kind="bad" icon={<ShieldAlertIcon aria-hidden />}>
            You stop being the merge gate. A pull request merges when the reviewer agent approved it, it is mergeable and every check is green. The gate ({pre.gate?.cmd || "none"}) and CI are then the only controls, so a weak gate means weak protection. Start here only after supervised runs have been boringly reliable.
          </Notice>
        )}
        <label className="flex items-center justify-between gap-3">
          <span>Tasks in parallel (one per module)</span>
          <Input type="number" min={2} max={16} value={parallel} onChange={(e) => setParallel(Number(e.target.value))} className="w-20" />
        </label>
        {dialog?.kind === "dial" && dialog.to === "auto" && (
          <label className="flex flex-col gap-1.5">
            <span>Type <span className="font-mono font-semibold">auto-merge</span> to confirm</span>
            <Input value={ack} onChange={(e) => setAck(e.target.value)} autoComplete="off" spellCheck={false} className="font-mono" />
          </label>
        )}
      </ConfirmDialog>
    </section>
  );
}
