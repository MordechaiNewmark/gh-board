import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAui, useAuiState } from "@assistant-ui/react";
import { MicIcon, PauseIcon, PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/* Talk it through: hands-free dictation for a phone on a walk. One big button; it keeps listening through pauses and
   through the browser ending recognition by itself; the words are written to this device as they come, so a locked
   screen or a reload loses nothing; and at the end the person reads and edits the text before anything is sent.
   The browser, not this app, turns the sound into words. */

type Recognition = { continuous: boolean; interimResults: boolean; lang: string; start(): void; stop(): void; abort(): void; onresult: ((e: any) => void) | null; onerror: ((e: any) => void) | null; onend: (() => void) | null };
const SR: (new () => Recognition) | undefined = typeof window === "undefined" ? undefined : (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
export const canTalk = !!SR;

/** What is sent with the text: the instruction that turns a rambling talk into separate tasks. */
export const talkPrompt = (text: string) => `I talked this through out loud. The text below is what my browser heard, so it rambles and has words it got wrong.

Turn it into separate tasks:
- one task for each distinct thing I want, in clear words;
- merge what I said more than once;
- leave out filler and anything I took back;
- list what was unclear or what you could not make out as questions for me, instead of guessing.
Show me that list first. Then propose the issues for my approval in the usual way.

<spoken_notes>
${text.replace(/<\/?spoken_notes>/gi, "").trim()}
</spoken_notes>`;

type Saved = { text: string; ms: number; at: number };
type State = { phase: "idle" | "listening" | "paused"; text: string; interim: string; ms: number; note: string; awake: boolean };
const KEY = (who: string) => `gh-board:talk:${who || "me"}`;
const join = (a: string, b: string) => { const t = b.replace(/\s+/g, " ").trim(); return !t ? a : a ? `${a}${/[\n ]$/.test(a) ? "" : " "}${t}` : t; };
export const clock = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/* One talk at a time, held outside React so that closing the dialog or a re-render never drops a word. */
function createTalk() {
  let who = ""; let state: State = { phase: "idle", text: "", interim: "", ms: 0, note: "", awake: false };
  const subs = new Set<() => void>();
  let rec: Recognition | null = null; let want = false; let auto = false; let since = 0; let timer = 0; let retry = 0; let quick = 0; let lock: any = null;
  const set = (next: Partial<State>) => { state = { ...state, ...next }; subs.forEach((f) => f()); };
  const read = (): Saved | null => { try { const v = JSON.parse(localStorage.getItem(KEY(who)) || "null"); return v && typeof v.text === "string" ? { text: v.text.slice(0, 200_000), ms: Number(v.ms) || 0, at: Number(v.at) || 0 } : null; } catch { return null; } };
  const save = () => { try { if (state.text.trim()) localStorage.setItem(KEY(who), JSON.stringify({ text: state.text, ms: state.ms, at: Date.now() })); else localStorage.removeItem(KEY(who)); } catch { /* storage unavailable: the text is still on screen */ } };
  const count = () => { if (since) { const now = Date.now(); set({ ms: state.ms + (now - since) }); since = now; } };
  const awake = async (on: boolean) => {
    try {
      if (!on) { await lock?.release?.(); lock = null; return set({ awake: false }); }
      if (lock || !(navigator as any).wakeLock) return;
      lock = await (navigator as any).wakeLock.request("screen");
      lock.addEventListener?.("release", () => { lock = null; set({ awake: false }); });
      set({ awake: true });
    } catch { lock = null; set({ awake: false }); }
  };
  function begin() {
    if (!SR || rec || !want) return;
    const r = new SR();
    // Android's browser repeats itself in continuous mode: there it listens one phrase at a time, and is started again below.
    r.continuous = !/Android/i.test(navigator.userAgent); r.interimResults = true; r.lang = navigator.language || "en-US";
    const started = Date.now(); let heard = false;
    r.onresult = (e) => {
      heard = true;
      let fresh = ""; let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) { const res = e.results[i]; if (res.isFinal) fresh = join(fresh, res[0].transcript); else interim = join(interim, res[0].transcript); }
      if (fresh) { set({ text: join(state.text, fresh), interim }); save(); } else set({ interim });
    };
    r.onerror = (e) => {
      const code = String(e?.error || "");
      if (code === "not-allowed" || code === "service-not-allowed") {
        want = false;
        // Refused when started by itself (after the page came back) is not a refusal by the person: they press to go on.
        set({ note: auto ? "Listening stopped while the page was away. Press the button to go on." : "The microphone is not allowed for this page. Allow it in your browser's site settings, then press the button again." });
      } else if (code === "audio-capture") { want = false; set({ note: "No microphone was found." }); }
      else if (code === "language-not-supported") { want = false; set({ note: "Your browser cannot turn this language into words." }); }
      // no-speech, aborted, network: it ends by itself and is started again below.
    };
    r.onend = () => {
      rec = null;
      // What was heard but not yet settled is kept, not dropped.
      if (state.interim) { set({ text: join(state.text, state.interim), interim: "" }); save(); }
      if (!want) return stopped();
      if (document.hidden) return; // started again when the page is back (below)
      quick = !heard && Date.now() - started < 1500 ? quick + 1 : 0; // ending at once with nothing heard, again and again: wait longer each time
      auto = true;
      retry = window.setTimeout(begin, Math.min(8000, 200 * 2 ** Math.min(quick, 6)));
    };
    rec = r;
    try { r.start(); } catch { rec = null; retry = window.setTimeout(begin, 1000); }
  }
  function stopped() { count(); since = 0; window.clearInterval(timer); window.clearTimeout(retry); void awake(false); save(); set({ phase: state.text || state.ms ? "paused" : "idle", interim: "" }); }
  const visible = () => {
    if (document.hidden) { count(); since = 0; save(); return; }
    if (!want) return;
    since = Date.now(); void awake(true); auto = true; window.clearTimeout(retry); begin();
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("pagehide", () => { count(); save(); });
  }
  return {
    subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
    get: () => state,
    /** Whose talk this is: what they left unsent on this device comes back. */
    load(person: string) { if (person === who && (state.text || state.phase !== "idle")) return; who = person; const s = read(); set({ phase: s?.text ? "paused" : "idle", text: s?.text ?? "", ms: s?.ms ?? 0, interim: "", note: "" }); },
    start() {
      if (!SR || want) return;
      want = true; auto = false; quick = 0; since = Date.now();
      set({ phase: "listening", note: "" });
      window.clearInterval(timer); timer = window.setInterval(() => { count(); if (Math.floor(state.ms / 1000) % 5 === 0) save(); }, 1000);
      void awake(true); begin();
    },
    pause() { want = false; window.clearTimeout(retry); if (rec) rec.stop(); else stopped(); },
    edit(text: string) { set({ text }); save(); },
    clear() { want = false; window.clearTimeout(retry); try { rec?.abort(); } catch { /* not running */ } rec = null; since = 0; window.clearInterval(timer); void awake(false); state = { ...state, text: "", interim: "", ms: 0 }; save(); set({ phase: "idle", note: "" }); },
  };
}
const talk = createTalk();
const useTalk = () => useSyncExternalStore(talk.subscribe, talk.get);

const LINE = "Your browser turns the sound into words, and may send the audio to its maker to do that. gh-board gets the words only, and nothing is recorded. The words stay on this device until you send them.";

export function TalkMode({ open, onClose, person }: { open: boolean; onClose: () => void; person: string }) {
  const aui = useAui();
  const running = useAuiState((s) => s.thread.isRunning);
  const t = useTalk();
  const [review, setReview] = useState(false);
  const [sure, setSure] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) { talk.load(person); setReview(false); setSure(false); } }, [open, person]);
  useEffect(() => { const el = log.current; if (el) el.scrollTop = el.scrollHeight; }, [t.text, t.interim]);
  const listening = t.phase === "listening";
  const has = !!(t.text.trim() || t.interim.trim());
  const close = () => { if (listening) talk.pause(); onClose(); };
  const send = () => {
    const text = t.text.trim(); if (!text || running) return;
    aui.thread().append(talkPrompt(text));
    talk.clear(); onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent data-talk className="flex h-dvh max-h-dvh w-full max-w-none flex-col gap-4 rounded-none p-5 sm:h-auto sm:max-h-[92dvh] sm:max-w-lg sm:rounded-xl">
        <DialogHeader>
          <DialogTitle>Talk it through</DialogTitle>
          <DialogDescription>{review ? "Read what was heard and fix what is wrong. Nothing is sent until you press Send." : "Say what is on your mind, as it comes. When you are done you get the text to check before anything is sent."}</DialogDescription>
        </DialogHeader>
        {review ? (
          <>
            <label className="sr-only" htmlFor="talk-text">What was heard</label>
            <textarea id="talk-text" value={t.text} onChange={(e) => talk.edit(e.target.value)} className="scroll-thin min-h-40 w-full flex-1 resize-none rounded-lg border bg-background p-3 text-[15px] leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring/60 sm:min-h-64" />
            <p className="text-[13px] text-muted-foreground">Sent with a request to turn it into separate tasks, merge what you repeated and list what was unclear. You approve the issues before any is created.</p>
            {running && <p role="status" className="text-[13px] text-muted-foreground">A reply is still being written in this chat. You can send when it is done.</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" className="mr-auto text-muted-foreground" onClick={() => { if (!sure) return setSure(true); talk.clear(); onClose(); }}>{sure ? "Yes, throw it away" : "Throw away"}</Button>
              {canTalk && <Button type="button" variant="outline" onClick={() => { setReview(false); setSure(false); }}>Keep talking</Button>}
              <Button type="button" onClick={send} disabled={!t.text.trim() || running}>Send</Button>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-1 flex-col items-center justify-center gap-4 py-2">
              {canTalk ? (
                <button type="button" data-talk-button aria-pressed={listening} onClick={() => (listening ? talk.pause() : talk.start())}
                  className={cn("relative flex size-40 shrink-0 flex-col items-center justify-center gap-1.5 rounded-full border-2 text-[15px] font-medium outline-none transition-colors focus-visible:ring-4 focus-visible:ring-ring/50 motion-reduce:transition-none",
                    listening ? "border-live bg-live/10 text-foreground" : "border-foreground/20 bg-card text-foreground hover:bg-accent")}>
                  {listening && <span aria-hidden className="absolute inset-[-10px] animate-ping rounded-full border-2 border-live/40 [animation-duration:2.2s] motion-reduce:hidden" />}
                  {listening ? <PauseIcon aria-hidden className="size-9" /> : t.phase === "paused" ? <PlayIcon aria-hidden className="size-9" /> : <MicIcon aria-hidden className="size-9" />}
                  {listening ? "Pause" : t.phase === "paused" ? "Go on" : "Start"}
                </button>
              ) : (
                <p className="max-w-sm rounded-lg border bg-card p-4 text-center text-sm leading-relaxed text-muted-foreground"><span className="font-medium text-foreground">This browser cannot turn speech into words.</span> Open the board in Chrome, Edge or Safari to talk it through, or type your message in the chat instead.</p>
              )}
              {canTalk && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><span className={cn("font-medium", listening && "text-foreground")}>{listening ? "Listening" : t.phase === "paused" ? "Paused" : "Not started"}</span><span aria-label={`${Math.floor(t.ms / 60000)} minutes ${Math.floor(t.ms / 1000) % 60} seconds`} className="tabular-nums">{clock(t.ms)}</span></p>}
              {t.note && <p role="alert" className="max-w-sm text-center text-[13px] text-destructive">{t.note}</p>}
            </div>
            <div ref={log} aria-label="What was heard so far" className="scroll-thin h-36 shrink-0 overflow-auto rounded-lg border bg-muted/40 p-3 text-[15px] leading-relaxed sm:h-40">
              {has ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{t.text}{t.interim && <span className="text-muted-foreground">{t.text ? " " : ""}{t.interim}</span>}</p> : <p className="text-muted-foreground">{canTalk ? "Your words appear here as you speak." : "Nothing was heard yet."}</p>}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{LINE}{canTalk && (t.awake ? " The screen stays on while this listens." : " If the screen locks, listening stops until you come back; what was heard is kept.")}</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={close}>Close</Button>
              <Button type="button" disabled={!has} onClick={() => { if (listening) talk.pause(); setReview(true); }}>Done, show me the text</Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* Under the message box: a talk that was not sent (the screen locked, the page reloaded, the dialog was closed). */
export function TalkLeft({ person, onOpen }: { person: string; onOpen: () => void }) {
  const t = useTalk();
  useEffect(() => { talk.load(person); }, [person]);
  if (!t.text.trim() || t.phase === "listening") return null;
  return (
    <button type="button" data-talk-left onClick={onOpen} className="flex min-h-8 items-center gap-2 self-start rounded-md px-1.5 text-[13px] text-foreground/85 underline decoration-foreground/30 underline-offset-4 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 pointer-coarse:min-h-11">
      <MicIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />You have a talk that was not sent ({clock(t.ms)}). Open it
    </button>
  );
}

/* Which chat the talk dialog is open in ("" = closed): several chats are mounted at once, and only one shows it. */
let shownIn = "";
const shownSubs = new Set<() => void>();
export const openTalk = (chatId: string) => { shownIn = chatId; shownSubs.forEach((f) => f()); };
export const useTalkOpen = (chatId: string) => useSyncExternalStore((f) => { shownSubs.add(f); return () => { shownSubs.delete(f); }; }, () => shownIn) === chatId && !!chatId;
