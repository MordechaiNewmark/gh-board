import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

const KEY = "gh-board:tour-done";
export const tourDone = () => { try { return localStorage.getItem(KEY) === "1"; } catch { return true; } };

/* Each step points at the real control (an element marked data-tour="…") and says what to do with it. A step whose control
   is not on screen (another layout, no repo chosen yet) is shown as a centered card instead. */
type Step = { target?: string; title: string; body: string; action?: string };
const steps = (hosted: boolean): Step[] => [
  { title: "Welcome to gh-board", body: "A board over your GitHub issues, and a chat that turns plans into issues. Agents build from those issues and open pull requests; you decide what gets merged. This takes a minute, and you can try each control as we go." },
  { target: "account", title: "1. Connect GitHub", body: "Your boards and the chat need a GitHub account.", action: "Click here to connect an account (or add another), then close that window to carry on." },
  { target: "repos", title: "2. Add a repository", body: "The sidebar lists the repositories you work on under each GitHub account, with your chats under each one. Your first message in a repository clones it into your folder.", action: "Click here and choose a repository." },
  { target: "composer|chat", title: "3. Plan in the chat", body: "Describe what you want. The chat reads the code and proposes issues. Nothing is written to GitHub until you approve it, unless you turn on Auto-approve.", action: "Type a request here, for example: “audit this repo and propose issues”." },
  { target: "boardtype", title: "4. Two boards over the same issues", body: "The Board tab at the top of the sidebar shows the issues of the repository you are chatting about. Loop shows the delivery loop's own states (ready, claimed, in review, approved). Classic shows plain columns.", action: "Switch between them." },
  hosted
    ? { title: "5. Build on your computer", body: "This is the hosted board: use it to plan, review and manage issues. To let chat search the code on your computer, choose Connect a computer in the sidebar. To have agents write code, run gh-board there. Settings > Remote access there lets you reach it from your phone." }
    : { target: "run", title: "5. Run the delivery loop", body: "Set up the repository once, then run a tick. Agents work on ready issues and open pull requests. Auto-start can do this for you when new work appears.", action: "Press Run one tick when you are ready." },
  { target: "inbox", title: "6. Review and merge", body: "The Inbox, in the Board tab, lists what needs you: pull requests to merge, failed checks and questions. Read the evidence, then merge or ask for changes.", action: "Open it here. A number means something is waiting." },
  { target: "sessions", title: "Work on several things at once", body: hosted
    ? "The + next to a repository starts another chat there. Chats are saved, and up to four can run side by side."
    : "The + next to a repository starts another chat there. Chats are saved, and up to four can run side by side. You can also ask one chat to send agents to several repositories; they are listed above the chat while they work.", action: "Click + to start one." },
  { target: "settings", title: "Settings and help", body: "Models, providers, phone notifications, remote access and the folder for your repositories live in Settings. The ? button next to it brings this walkthrough back." },
];

const PAD = 6;
const CARD_W = 340;
type Box = { x: number; y: number; w: number; h: number };

/** The first element with this tour id that is actually on screen (there can be a desktop and a phone copy). */
function findTarget(id?: string): HTMLElement | null {
  if (!id) return null;
  if (id.includes("|")) { for (const one of id.split("|")) { const el = findTarget(one); if (el) return el; } return null; }
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${id}"]`))) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth && getComputedStyle(el).visibility !== "hidden") return el;
  }
  return null;
}

/** Where the card goes: beside a tall target, otherwise below it, otherwise above, always inside the screen. */
function place(box: Box, card: { w: number; h: number }): { left: number; top: number } {
  const vw = window.innerWidth; const vh = window.innerHeight; const m = 12;
  const clampX = (x: number) => Math.max(m, Math.min(x, vw - card.w - m));
  const clampY = (y: number) => Math.max(m, Math.min(y, vh - card.h - m));
  if (box.h > vh * 0.5) {
    const right = vw - (box.x + box.w); const left = box.x;
    if (right >= card.w + m * 2) return { left: box.x + box.w + m, top: clampY(box.y + 24) };
    if (left >= card.w + m * 2) return { left: box.x - card.w - m, top: clampY(box.y + 24) };
    return { left: clampX(box.x + box.w / 2 - card.w / 2), top: clampY(vh - card.h - m * 2) };
  }
  if (box.y + box.h + m + card.h <= vh - m) return { left: clampX(box.x + box.w / 2 - card.w / 2), top: box.y + box.h + m };
  if (box.y - m - card.h >= m) return { left: clampX(box.x + box.w / 2 - card.w / 2), top: box.y - m - card.h };
  return { left: clampX(box.x + box.w / 2 - card.w / 2), top: clampY(vh / 2 - card.h / 2) };
}

export function Tour({ open, hosted, onClose }: { open: boolean; hosted: boolean; onClose: () => void }) {
  const [at, setAt] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [hidden, setHidden] = useState(false);
  const [size, setSize] = useState({ w: CARD_W, h: 200 });
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const all = steps(hosted);
  const last = at >= all.length - 1;
  const step = all[Math.min(at, all.length - 1)];

  const close = useCallback(() => {
    try { localStorage.setItem(KEY, "1"); } catch { /* storage unavailable */ }
    setAt(0); setBox(null);
    onClose();
  }, [onClose]);

  // Follow the control as the page moves, and stand aside while one of the app's own windows is open on top of it.
  useEffect(() => {
    if (!open) return;
    const measure = () => {
      setHidden(!!document.querySelector('[role="dialog"], [role="alertdialog"]'));
      const el = findTarget(step.target);
      if (!el) { setBox((b) => (b ? null : b)); return; }
      const r = el.getBoundingClientRect();
      setBox((b) => (b && Math.abs(b.x - r.x) < 0.5 && Math.abs(b.y - r.y) < 0.5 && Math.abs(b.w - r.width) < 0.5 && Math.abs(b.h - r.height) < 0.5 ? b : { x: r.x, y: r.y, w: r.width, h: r.height }));
    };
    const el = findTarget(step.target);
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
    measure();
    const t = window.setInterval(measure, 250);
    window.addEventListener("resize", measure); window.addEventListener("scroll", measure, true);
    return () => { window.clearInterval(t); window.removeEventListener("resize", measure); window.removeEventListener("scroll", measure, true); };
  }, [open, step.target]);

  useLayoutEffect(() => { if (card.current) { const r = card.current.getBoundingClientRect(); setSize((s) => (Math.abs(s.h - r.height) > 1 || Math.abs(s.w - r.width) > 1 ? { w: r.width, h: r.height } : s)); } });
  useEffect(() => { if (open && !hidden) next.current?.focus({ preventScroll: true }); }, [open, hidden, at]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (hidden) return;
      if (e.key === "Escape") { e.preventDefault(); close(); }
      else if (e.key === "ArrowRight" && !last) setAt((n) => n + 1);
      else if (e.key === "ArrowLeft") setAt((n) => Math.max(0, n - 1));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, hidden, last, close]);

  if (!open || hidden) return null;
  const pos = box ? place(box, size) : null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[80]" data-testid="tour">
      {box ? (
        // The dimmed screen is this box's shadow, so the control stays clickable through the hole.
        <div aria-hidden className="absolute rounded-lg ring-2 ring-brand transition-all duration-200 motion-reduce:transition-none" style={{ left: box.x - PAD, top: box.y - PAD, width: box.w + PAD * 2, height: box.h + PAD * 2, boxShadow: "0 0 0 9999px rgba(0,0,0,0.5)" }}>
          <span className="absolute inset-0 animate-ping rounded-lg ring-2 ring-brand/60 motion-reduce:animate-none" />
        </div>
      ) : <div aria-hidden className="absolute inset-0 bg-black/50" />}
      <div ref={card} role="region" aria-label="Walkthrough" aria-live="polite"
        className="pointer-events-auto absolute flex flex-col gap-2 rounded-xl border bg-popover p-4 text-popover-foreground shadow-xl"
        style={{ width: `min(${CARD_W}px, calc(100vw - 24px))`, ...(pos ? { left: pos.left, top: pos.top } : { left: "50%", top: "50%", transform: "translate(-50%, -50%)" }) }}>
        <h2 className="text-[15px] font-semibold leading-snug">{step.title}</h2>
        <p className="text-[13px] leading-relaxed text-muted-foreground">{step.body}</p>
        {step.action && box && <p className="rounded-md bg-brand/10 px-2.5 py-1.5 text-[12.5px] font-medium text-foreground">{step.action}</p>}
        <div className="mt-1 flex items-center gap-2">
          <span className="text-xs tabular-nums text-muted-foreground">{at + 1} of {all.length}</span>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={close}>Skip</Button>
          {at > 0 && <Button variant="outline" size="sm" onClick={() => setAt(at - 1)}>Back</Button>}
          <Button ref={next} size="sm" className="bg-brand text-brand-foreground hover:bg-brand/90" onClick={() => (last ? close() : setAt(at + 1))}>{last ? "Start using it" : "Next"}</Button>
        </div>
      </div>
    </div>
  );
}
