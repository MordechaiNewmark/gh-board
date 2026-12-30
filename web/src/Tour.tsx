import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

const KEY = "gh-board:tour-done";
const tourDone = () => { try { return localStorage.getItem(KEY) === "1"; } catch { return false; } };
const markDone = () => { try { localStorage.setItem(KEY, "1"); } catch { /* storage unavailable */ } };

/** Whether to open the walkthrough by itself: only the first time this person signs in. The server remembers it with the
    person, so signing out, another browser or a reload halfway does not bring it back. Unsure (no answer) means no. */
export async function firstVisit(): Promise<boolean> {
  try {
    const here = tourDone();
    const { shown } = await api<{ shown: boolean }>("/api/tour");
    if (!shown) await api("/api/tour", {});
    markDone();
    return !shown && !here;
  } catch { return false; }
}

/* Each step points at the real control (an element marked data-tour="…") and says what to do with it. A step whose control
   is not on screen (another layout, no repo chosen yet) is shown as a centered card instead. */
type Step = { target?: string; title: string; body: string; action?: string };
/* "a|b" means: point at a, or at b when a is not on screen. "menu" is the phone's button that opens the sidebar, where the
   sidebar's own controls are; "modes" is the Chat / Board switch, for controls that only exist in Board mode ("board" is its phone counterpart, in the bottom bar). */
type Member = { name: string; running: number; github: boolean };
const NUMBER = ["", "one", "two", "three", "four"];
const steps = (hosted: boolean, member?: Member): Step[] => member ? memberSteps(member) : ownerSteps(hosted);
/* For someone who joined a shared board: GitHub is connected by signing in, the first thing to do is add an AI key, and there is no delivery loop to run. */
const memberSteps = (m: Member): Step[] => [
  { title: "Welcome to gh-board", body: `A board over your GitHub issues, and a chat that turns plans into issues. This is a shared board: you have a space of your own here, and nobody else who uses it sees your repositories, keys or chats.${m.github ? ` You signed in with GitHub${m.name ? ` as ${m.name}` : ""}, so your repositories are already connected.` : ""}` },
  { target: "aikey|account|menu", title: "1. Add an AI key", body: "The chat answers with an AI account of your own: an API key from Anthropic, OpenAI or Google Gemini. What you send in a chat goes to that provider and is charged to your account there.", action: "Add a key in Settings, under Account and models or Providers. Each has a link to where you get one." },
  { target: "repo", title: "2. Choose a repository", body: "Every chat is about one repository. Choose it under the message box; a chat that has started shows it beside its title. A chat keeps its repository once you send the first message.", action: "Click the repository name and choose one. Typing a full owner/name opens any repository you can reach." },
  { target: "composer|chat", title: "3. Plan in the chat", body: "Describe what you want. The chat reads the code and proposes issues. Nothing is written to GitHub until you approve it. With Auto-approve on, under the message box, it still asks before deleting, closing, or creating many issues at once.", action: "Type a request here, for example: “audit this repo and propose issues”." },
  { target: "boardtype|modes|board", title: "4. The board", body: "Board, at the top of the sidebar, shows the issues of the repository you are chatting about as columns you can drag between. Hierarchy and Code are views of the same repository.", action: "Switch to Board to see them." },
  { target: "sessions|menu", title: "Work on several things at once", body: `New chat starts another chat in the current repository; choose another repository in it before you send. Chats are saved under Recents, and ${NUMBER[m.running] ?? m.running} of yours can be answered at the same time.`, action: "Click New chat to start one." },
  { target: "account|menu", title: "Settings, privacy and leaving", body: "Your keys and GitHub accounts live in Settings, in the menu under your name. Settings, Sign-in session has Delete my account, which removes everything this board holds about you. Walkthrough, in the same menu, brings this back." },
];
const ownerSteps = (hosted: boolean): Step[] => [
  { title: "Welcome to gh-board", body: "A board over your GitHub issues, and a chat that turns plans into issues. Agents build from those issues and open pull requests; you decide what gets merged. This takes a minute, and you can try each control as we go." },
  { target: "account|menu", title: "1. Connect GitHub", body: "Your boards and the chat need a GitHub account. Accounts, Settings and this walkthrough are in the menu under your name, at the bottom of the sidebar.", action: "Open the menu and choose GitHub accounts, then close that window to carry on." },
  { target: "repo", title: "2. Choose a repository", body: "Every chat is about one repository. Choose it under the message box; a chat that has started shows it beside its title. A chat keeps its repository once you send the first message, which also clones it into your folder.", action: "Click the repository name and choose one. Typing a full owner/name opens any repository." },
  { target: "composer|chat", title: "3. Plan in the chat", body: "Describe what you want. The chat reads the code and proposes issues. Nothing is written to GitHub until you approve it, unless you turn on Auto-approve under the message box.", action: "Type a request here, for example: “audit this repo and propose issues”." },
  { target: "boardtype|modes|board", title: "4. Two boards over the same issues", body: "Board, at the top of the sidebar, shows the issues of the repository you are chatting about. Loop shows the delivery loop's own states (ready, claimed, in review, approved). Classic shows plain columns.", action: "Switch to Board to see them." },
  hosted
    ? { target: "computer", title: "5. Build on your computer", body: "This is the hosted board: use it to plan, review and manage issues. To let chat search the code on your computer, connect it with the computer button at the bottom of the sidebar. To have agents write code, run gh-board there. Settings > Remote access there lets you reach it from your phone." }
    : { target: "run|modes|board", title: "5. Run the delivery loop", body: "On the board, set up the repository once, then start a tick from the Run menu. Agents work on ready issues and open pull requests. Auto-start can do this for you when new work appears.", action: "Open Board, then use the Run menu when you are ready." },
  { target: "inbox|modes", title: "6. Review and merge", body: "The Inbox, one of the board's views, lists what needs you: pull requests to merge, failed checks and questions. Read the evidence, then merge or ask for changes.", action: "Open it here. A dot or a number means something is waiting." },
  { target: "sessions|menu", title: "Work on several things at once", body: hosted
    ? "New chat starts another chat in the current repository; choose another repository in it before you send. Chats are saved under Recents, and up to four can run side by side."
    : "New chat starts another chat in the current repository; choose another repository in it before you send. Chats are saved under Recents, and up to four can run side by side. You can also ask one chat to send agents to several repositories; they are listed above the chat while they work.", action: "Click New chat to start one." },
  { target: "account|menu", title: "Settings and help", body: "Models, providers, phone notifications, remote access and the folder for your repositories live in Settings, in the menu under your name. Walkthrough, in the same menu, brings this back." },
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

export function Tour({ open, hosted, member, onClose }: { open: boolean; hosted: boolean; member?: Member; onClose: () => void }) {
  const [at, setAt] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [hidden, setHidden] = useState(false);
  const [size, setSize] = useState({ w: CARD_W, h: 200 });
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const all = steps(hosted, member);
  const last = at >= all.length - 1;
  const step = all[Math.min(at, all.length - 1)];

  const close = useCallback(() => {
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
        <div aria-hidden className="absolute rounded-lg ring-2 ring-background transition-all duration-200 motion-reduce:transition-none" style={{ left: box.x - PAD, top: box.y - PAD, width: box.w + PAD * 2, height: box.h + PAD * 2, boxShadow: "0 0 0 9999px rgba(0,0,0,0.5)" }}>
          <span className="absolute inset-0 animate-ping rounded-lg ring-2 ring-background/60 motion-reduce:animate-none" />
        </div>
      ) : <div aria-hidden className="absolute inset-0 bg-black/50" />}
      <div ref={card} role="region" aria-label="Walkthrough" aria-live="polite"
        className="pointer-events-auto absolute flex flex-col gap-2 rounded-xl border bg-popover p-4 text-popover-foreground shadow-xl"
        style={{ width: `min(${CARD_W}px, calc(100vw - 24px))`, ...(pos ? { left: pos.left, top: pos.top } : { left: "50%", top: "50%", transform: "translate(-50%, -50%)" }) }}>
        <h2 className="text-[15px] font-semibold leading-snug">{step.title}</h2>
        <p className="text-[13px] leading-relaxed text-muted-foreground">{step.body}</p>
        {step.action && box && <p className="rounded-md bg-accent px-2.5 py-1.5 text-[12.5px] font-medium text-foreground">{step.action}</p>}
        <div className="mt-1 flex items-center gap-2">
          <span className="text-xs tabular-nums text-muted-foreground">{at + 1} of {all.length}</span>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={close}>Skip</Button>
          {at > 0 && <Button variant="outline" size="sm" onClick={() => setAt(at - 1)}>Back</Button>}
          <Button ref={next} size="sm" onClick={() => (last ? close() : setAt(at + 1))}>{last ? "Start using it" : "Next"}</Button>
        </div>
      </div>
    </div>
  );
}
