import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLinkIcon, MonitorPlayIcon, PencilLineIcon, PlayIcon, RocketIcon, SquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { StateRing, type RingState } from "@/components/state-ring";
import { api, errMsg, q } from "@/lib/api";
import { isActive } from "@/lib/loop";
import { cn } from "@/lib/utils";
import { ConfirmDialog, Notice } from "./bits";
import { StartRunDialog } from "./RunPanel";
import { UndoButton } from "./Undo";
import { setReviewIntent, useBridge, type StepState, type Story, type Trying } from "./build";

const RING: Record<StepState, RingState> = { done: "done", now: "running", todo: "blocked", stopped: "needs", failed: "needs" };
const ringOf = (id: string, state: StepState): RingState => (state === "now" && id === "planned" ? "open" : state === "now" && id === "ready" ? "ready" : state === "done" && id === "live" ? "ready" : RING[state]);
const SAID: Record<StepState, string> = { done: "done", now: "now", todo: "not yet", stopped: "stopped", failed: "something went wrong" };

/* One piece of work as one short story: planned, building, checking, ready to try, live. Made from what GitHub says
   now. Below it, the link to try (when a preview service posted one) and the next thing to press. Every button opens
   the confirmation that action always had; nothing here changes anything by itself. */
export function PathStory({ repo, issue, pr, onReview, onAsk, onShip, onChange, className }: {
  repo: string; issue?: number; pr?: number;
  /** Open a pull request's review (and leave whatever is open). Falls back to the app's own. */
  onReview?: (pr: number) => void; onAsk?: (prompt: string) => void;
  /** Inside the review: "Ship it" and "Change this" open the review's own merge and send-back dialogs. */
  onShip?: () => void; onChange?: () => void; className?: string;
}) {
  const bridge = useBridge();
  const [s, setS] = useState<Story | null>(null);
  const [err, setErr] = useState("");
  const [dialog, setDialog] = useState<null | "change" | "try" | "run">(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [actErr, setActErr] = useState("");
  const ticket = useRef(0);
  const what = issue ? `issue=${issue}` : `pr=${pr}`;

  const load = useCallback(async (fresh = false, background = false) => {
    const mine = ++ticket.current;
    try { const x = await api<Story>(`/api/path?repo=${q(repo)}&${what}${fresh ? "&fresh=1" : ""}`, undefined, { background }); if (mine === ticket.current) { setS(x); setErr(""); } }
    catch (e) { if (mine === ticket.current && !background) setErr(errMsg(e)); }
  }, [repo, what]);
  useEffect(() => { setS(null); setErr(""); void load(); }, [load]);
  // The owner's own agents: when a round starts or ends, what GitHub says has changed.
  const loop = bridge && bridge.repo === repo ? bridge.loop : null;
  const running = !!loop && isActive(loop.run);
  const was = useRef(running);
  useEffect(() => { if (was.current !== running) { was.current = running; void load(true, true); } }, [running, load]);

  // While agents or checks are at work the story moves by itself: look again now and then, and often while a local try starts.
  const moving = !!s && (s.at === "building" || s.at === "checking" || s.preview?.state === "pending" || (s.at === "live" && s.mark === "now"));
  const starting = s?.trying?.status === "preparing" || s?.trying?.status === "starting";
  useEffect(() => {
    if (!moving && !starting) return;
    const t = window.setInterval(() => { if (!document.hidden) void load(false, true); }, starting ? 2500 : 20000);
    return () => window.clearInterval(t);
  }, [moving, starting, load]);

  if (err) return <p className={cn("rounded-lg bg-muted/60 px-3 py-2 text-[12.5px] text-muted-foreground", className)}>Where this stands could not be read just now. <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => void load(true)}>Try again</button></p>;
  if (!s) return <div className={cn("h-16 animate-pulse rounded-lg bg-muted/60", className)} aria-busy="true" aria-label="Loading where this stands" />;

  const toast = bridge?.toast ?? (() => {});
  const review = onReview ?? bridge?.review;
  const ask = onAsk ?? bridge?.ask;
  const canStart = !!loop && !!loop.pre && !!loop.run && !loop.run.readOnly && !isActive(loop.run) && loop.pre.blockers.length === 0;
  const n = s.pr?.number ?? 0;
  const close = () => { setDialog(null); setActErr(""); };
  const ship = () => { if (onShip) return onShip(); if (review) { setReviewIntent(repo, n, "merge"); review(n); } };
  const change = async () => {
    setBusy(true); setActErr("");
    try {
      await api("/api/loop/pr/request-changes", { repo, number: n, body: text, confirm: true, resetBudget: s.mark === "stopped" });
      close(); setText(""); toast(`Your note is on pull request #${n}. An agent picks it up on its next round.`); void load(true); void loop?.reloadData(true);
    } catch (e) { setActErr(errMsg(e)); }
    setBusy(false);
  };
  const tryIt = async () => {
    setBusy(true); setActErr("");
    try { const r = await api<{ trying: Trying }>("/api/runner/try", { repo, pr: n, confirm: true }); close(); setS({ ...s, trying: r.trying }); } catch (e) { setActErr(errMsg(e)); }
    setBusy(false);
  };
  const stopTry = async () => { try { await api("/api/runner/try/stop", { repo }); } catch (e) { toast(errMsg(e), "error"); } void load(true); };
  const t = s.trying;
  const links = s.preview?.links ?? [];
  const idea = !s.pr && !!s.issue && s.mark === "todo";

  return (
    <section aria-label="From idea to live" className={cn("rounded-lg bg-muted/60 px-3 py-2.5 text-[13px]", className)}>
      <ol className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {s.steps.map((st) => (
          <li key={st.id} aria-current={st.id === s.at ? "step" : undefined} className={cn("flex items-center gap-1.5 text-[12.5px]", st.id === s.at ? "font-medium text-foreground" : st.state === "done" ? "text-foreground/70" : "text-muted-foreground")}>
            <StateRing state={ringOf(st.id, st.state)} />{st.label}<span className="sr-only">: {SAID[st.state]}</span>
          </li>
        ))}
      </ol>
      <p className={cn("mt-1.5 [overflow-wrap:anywhere]", (s.mark === "failed" || s.mark === "stopped") && "text-destructive")}>{s.line}</p>
      {s.stop && <p className="mt-1 text-[12.5px] text-muted-foreground [overflow-wrap:anywhere]">{s.stop}</p>}

      {links.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1.5 border-t pt-2">
          {links.map((l) => (
            <li key={l.url} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {/* The link was posted on GitHub by a preview service: it is shown with its host, and opened without telling it where from. */}
              <a href={l.url} target="_blank" rel="noreferrer noopener nofollow" referrerPolicy="no-referrer"
                className="inline-flex min-h-7 items-center gap-1.5 rounded-md bg-background px-2.5 font-medium shadow-card outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-11">
                <ExternalLinkIcon aria-hidden className="size-3.5" />{s.pr?.state === "merged" ? "See it live" : "Try it"}
              </a>
              <span className="min-w-0 font-mono text-[12px] text-muted-foreground [overflow-wrap:anywhere]">{l.host}</span>
            </li>
          ))}
          <li className="text-[12px] leading-snug text-muted-foreground">A preview service posted this link on GitHub. gh-board has not checked where it leads: look at the address before you sign in to anything there.</li>
        </ul>
      )}
      {s.preview?.state === "pending" && !links.length && <p className="mt-1.5 text-[12.5px] text-muted-foreground">A preview is being built. The link shows here when it is ready.</p>}
      {s.preview?.state === "failed" && !links.length && s.pr?.state === "open" && <p className="mt-1.5 text-[12.5px] text-muted-foreground">The preview service could not build this, so there is no link to try.</p>}
      {s.preview?.hint && !t && <p className="mt-1.5 text-[12.5px] leading-snug text-muted-foreground [overflow-wrap:anywhere]">{s.preview.hint}</p>}

      {t && (
        <div className="mt-2 flex flex-col gap-1.5 border-t pt-2" aria-live="polite">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StateRing state={t.status === "ready" ? "ready" : t.status === "failed" ? "needs" : t.status === "stopped" ? "done" : "running"} />
            <span className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">{t.status === "ready" ? "Running on this computer." : t.status === "failed" ? t.error || "It could not be started." : t.status === "stopped" ? t.error || "Stopped." : "Starting it on this computer…"}</span>
            {t.status === "ready" && <a href={t.url} target="_blank" rel="noreferrer noopener" className="inline-flex min-h-7 items-center gap-1.5 rounded-md bg-background px-2.5 font-medium shadow-card outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-11"><ExternalLinkIcon aria-hidden className="size-3.5" />Open it</a>}
            {(t.status === "ready" || t.status === "preparing" || t.status === "starting") && <Button type="button" size="sm" variant="outline" onClick={() => void stopTry()}><SquareIcon />Stop</Button>}
          </p>
          {t.status === "ready" && <p className="font-mono text-[12px] text-muted-foreground">{t.url.replace(/^http:\/\//, "")} · opens on this computer only{t.stopsAt && ` · stops by itself at ${new Date(t.stopsAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}</p>}
          {t.status === "failed" && t.tail.length > 0 && <pre className="scroll-thin max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background px-2 py-1.5 font-mono text-[11.5px] leading-relaxed">{t.tail.join("\n")}</pre>}
        </div>
      )}

      {(s.can.build || s.can.ship || s.can.change || s.can.undo || idea || (s.tryLocal && !links.length)) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {s.can.ship && s.at === "ready" && <Button type="button" size="sm" onClick={ship} disabled={!onShip && !review}><RocketIcon />Ship it</Button>}
          {s.can.change && <Button type="button" size="sm" variant="outline" onClick={() => (onChange ? onChange() : setDialog("change"))}><PencilLineIcon />Change this</Button>}
          {s.can.build && loop && <Button type="button" size="sm" disabled={!canStart} title={canStart ? undefined : "Something has to be set up first. The Repo page says what."} onClick={() => setDialog("run")}><PlayIcon />{s.at === "planned" ? "Start building" : "Run the next round"}</Button>}
          {s.tryLocal && !links.length && (!t || t.status === "failed" || t.status === "stopped") && <Button type="button" size="sm" variant="outline" onClick={() => setDialog("try")}><MonitorPlayIcon />Try it on this computer</Button>}
          {idea && ask && <Button type="button" size="sm" variant="outline" onClick={() => ask(`Turn issue #${s.issue!.number} into a task the agents can build: what should be true when it is done, and how to check it.`)}>Plan it in chat</Button>}
          {s.can.undo && review && <UndoButton repo={repo} number={n} strong={s.troubled} onPrepared={review} onAsk={ask} onToast={toast} />}
        </div>
      )}
      {s.can.build && !loop && <p className="mt-1.5 text-[12.5px] text-muted-foreground">Start the agents from the board to move this on.</p>}

      <ConfirmDialog open={dialog === "change"} busy={busy} error={actErr} onClose={close} title="What should be different?" confirmLabel="Send it to the agents"
        description={`Your words are posted on pull request #${n}, and an agent changes it on its next round. Nothing is merged.`}
        disabled={text.trim().length < 3} onConfirm={() => void change()}>
        <Textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} rows={5} placeholder="Say it the way you would to a person. For example: the button should be at the top, and say Export." className="text-[13px]" />
        {s.mark === "stopped" && <p className="text-muted-foreground">The agents had stopped on this one. Sending this lets them try again.</p>}
      </ConfirmDialog>

      <ConfirmDialog open={dialog === "try"} busy={busy} error={actErr} onClose={close} danger title={`Run pull request #${n} on this computer?`} confirmLabel="Run it here"
        description="This runs the code of that branch on this computer, as you, so you can open it in your browser." onConfirm={() => void tryIt()}>
        <Notice kind="warn">The code was written by an agent and has not been merged. Whatever it does, it does with your access to this computer. Only run it if you would run this repository&apos;s code yourself.</Notice>
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          <li>It gets no GitHub token and no Claude key.</li>
          <li>It is started with the command in <span className="font-mono text-[12px]">PREVIEW_CMD</span> from the main branch, in a folder of its own.</li>
          <li>It opens on this computer only, and stops when you press Stop, when gh-board stops, or by itself after a while.</li>
        </ul>
      </ConfirmDialog>

      {loop && <StartRunDialog repo={repo} loop={loop} mode={dialog === "run" ? "once" : null} onClose={() => { close(); void load(true); }} onToast={toast} />}
    </section>
  );
}
