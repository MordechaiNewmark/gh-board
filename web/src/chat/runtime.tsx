import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import {
  AssistantRuntimeProvider,
  useLocalRuntime,
  WebSpeechDictationAdapter,
  type AttachmentAdapter,
  type ChatModelAdapter,
  type CompleteAttachment,
  type PendingAttachment,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { readConversation, refreshConversations, type Conversation } from "./conversations";
import { isPicture, keptPictures, pictureSrc, reencode } from "./picture";

/* Small keyed stores the tool cards subscribe to (approvals and generated files). */
function createStore<T>() {
  let map = new Map<string, T>();
  const subs = new Set<() => void>();
  return {
    set(key: string, value: T) { map = new Map(map).set(key, value); subs.forEach((f) => f()); },
    drop(key: string) { if (!map.has(key)) return; map = new Map(map); map.delete(key); subs.forEach((f) => f()); },
    snapshot: () => map,
    subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
  };
}
export type Approval = { id: string; state: "pending" | "approved" | "rejected" | "blocked" | "expired"; input?: unknown; tool?: string; note?: string };
/* What a create call made, in order: the receipt under the reply, kept with the saved chat. */
export type CreatedIssue = { number: number; title: string; depth: number; ready?: boolean; gaps?: number };
export type GeneratedFile = { id: string; name: string; size: number };
export const approvals = createStore<Approval>();
export const generated = createStore<GeneratedFile>();
export const created = createStore<CreatedIssue[]>();
/* Chats that finished while you were looking elsewhere, by chat id: what they ended with. Gone once the chat is opened. */
const FINISHED = "gh-board:finished";
export const finished = createStore<string>();
try { for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem(FINISHED) || "{}"))) if (typeof v === "string") finished.set(k, v); } catch { /* storage unavailable */ }
const keepFinished = () => { try { localStorage.setItem(FINISHED, JSON.stringify(Object.fromEntries([...finished.snapshot()].slice(-40)))); } catch { /* storage unavailable */ } };
export const useFinished = () => useSyncExternalStore(finished.subscribe, finished.snapshot);
/* Latest progress line per tool call (sync_repo: cloning, checking out, indexing). */
export const progress = createStore<string>();
/* The repo of the chat a component is in. */
const SlotContext = createContext<ChatSlot | null>(null);
export const useChatRepo = () => { useChatSessions(); return useContext(SlotContext)?.repo ?? ""; };
/* The id the chat a component is in is saved under. */
export const useChatId = () => useContext(SlotContext)?.chatId ?? "";
export const useApprovals = () => useSyncExternalStore(approvals.subscribe, approvals.snapshot);
export const useProgress = (toolCallId: string) => useSyncExternalStore(progress.subscribe, progress.snapshot).get(toolCallId);
export const useApproval = (toolCallId: string) => useSyncExternalStore(approvals.subscribe, approvals.snapshot).get(toolCallId);
export const useGenerated = (toolCallId: string) => useSyncExternalStore(generated.subscribe, generated.snapshot).get(toolCallId);
export const useCreated = (toolCallId: string) => useSyncExternalStore(created.subscribe, created.snapshot).get(toolCallId);
/* The approvals this chat is waiting on, oldest first. */
export function usePendingApprovals() {
  const slot = useContext(SlotContext);
  const all = useApprovals();
  useChatSessions();
  if (!slot?.running) return [];
  return [...slot.calls].flatMap((toolCallId) => { const approval = all.get(toolCallId); return approval?.state === "pending" ? [{ toolCallId, approval }] : []; });
}

/** Answer a waiting change. A rejection may carry a note: what to change, which the model is told. */
export async function answerApproval(toolCallId: string, approval: Approval, ok: boolean, note = "") {
  const said = ok ? "" : note.trim().slice(0, 2000);
  approvals.set(toolCallId, { ...approval, state: ok ? "approved" : "rejected", ...(said ? { note: said } : {}) });
  await fetch("/api/approve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: approval.id, ok, ...(said ? { note: said } : {}) }) }).catch(() => {});
}

/* What the board tells every chat session about (set by App). */
export const chatCtx = {
  autoApprove: false,
  provider: "claude", // set by the provider picker (settings/providers.ts)
  model: "",
  onDone: () => {},
  chatShown: true, // false while the board covers the chat: a reply that ends then is "finished, not seen"
  showBoard: (_repo: string) => {}, // "Show on the board" on a receipt
  openIssue: (_repo: string, _number: number) => {}, // an issue in a receipt
};
/** The open chat is on screen again: it is no longer "finished, not seen". */
export function markSeen() { const id = activeSlot().chatId; if (finished.snapshot().has(id)) { finished.drop(id); keepFinished(); } }

/* Open chats: each keeps its own conversation and repo, and can run while another is on screen. Saved ones that are not
   open live on the server (conversations.ts). */
export type ChatSlot = {
  key: number;
  repo: string;
  chatId: string; // also the id it is saved under
  sessionId: string | null;
  running: boolean;
  blank: boolean; // nothing sent yet, so nothing is saved
  calls: Set<string>; // tool calls waiting on, or past, an approval
  sentTo: Map<string, string>; // which repo and backend each message was sent to
  closed: AbortController;
  initial?: ThreadMessageLike[]; // a reopened conversation
  used: number;
};
// Browsers allow about six connections to one server over HTTP/1.1, and each running chat holds one.
export const MAX_RUNNING = 4;
const MAX_OPEN = 8; // idle chats beyond this are closed; opening one again loads it from the server
let nextKey = 1;
const makeSlot = (repo: string, from: Partial<ChatSlot> = {}): ChatSlot => ({
  key: nextKey++, repo, sessionId: null, running: false, blank: true, calls: new Set(), sentTo: new Map(), closed: new AbortController(), used: Date.now(),
  chatId: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `chat-${Date.now()}-${String(Math.random()).slice(2)}`,
  ...from,
});
const first = makeSlot("");
let sessions = { list: [first], active: first.key, opening: "" };
const sessionSubs = new Set<() => void>();
function emit(next: Partial<typeof sessions> = {}) { sessions = { ...sessions, ...next }; sessionSubs.forEach((f) => f()); }
const activeSlot = () => sessions.list.find((s) => s.key === sessions.active) ?? sessions.list[0];
export const useChatSessions = () => useSyncExternalStore((f) => { sessionSubs.add(f); return () => { sessionSubs.delete(f); }; }, () => sessions);
const typing = (s: ChatSlot) => !!document.querySelector<HTMLTextAreaElement>(`[data-chat="${s.key}"] textarea`)?.value.trim();

function show(slot: ChatSlot, isNew = false) {
  slot.used = Date.now();
  if (finished.snapshot().has(slot.chatId)) { finished.drop(slot.chatId); keepFinished(); }
  let list = isNew ? [...sessions.list, slot] : sessions.list;
  // Never close a chat that is running or has unsent text.
  const idle = list.filter((s) => s !== slot && !s.running && !typing(s)).sort((a, b) => a.used - b.used);
  const drop = new Set([...idle.filter((s) => s.blank), ...idle.filter((s) => !s.blank).slice(0, Math.max(0, list.length - MAX_OPEN))]);
  list = list.filter((s) => !drop.has(s));
  try { localStorage.setItem("gh-board:chat", slot.blank ? "" : slot.chatId); } catch { /* storage unavailable */ }
  emit({ list, active: slot.key, opening: "" });
}
/** A new chat about `repo`. Text typed in an unsent one for the same repo is kept. */
export function newChat(repo: string) {
  const have = sessions.list.find((s) => s.blank && !s.running && s.repo === repo);
  opening++;
  show(have ?? makeSlot(repo), !have);
}
let opening = 0;
/** Show a saved chat, from the open ones or from the server. */
export async function openConversation(id: string) {
  const mine = ++opening;
  const have = sessions.list.find((s) => s.chatId === id);
  if (have) return show(have);
  emit({ opening: id });
  try {
    const c = await readConversation(id);
    // The pictures kept with it, so they show again where they were sent. The chat opens without them if they cannot be had.
    const shown = c.messages.some((m) => m.role === "user" && m.files?.some((f) => f.type.startsWith("image/"))) ? await keptSrcs(id) : new Map<string, string>();
    if (mine !== opening) return;
    if (sessions.list.some((s) => s.chatId === id)) return show(sessions.list.find((s) => s.chatId === id)!);
    show(restore(c, shown), true);
  } finally { if (mine === opening && sessions.opening) emit({ opening: "" }); }
}
/** Choosing a repo: a chat with nothing sent takes it and keeps its text; a started chat keeps its own, so a new one begins. */
export function chooseRepo(repo: string) {
  const now = activeSlot();
  if (now.repo === repo) return;
  if (now.blank && !now.running) { now.repo = repo; return emit(); }
  newChat(repo);
}
/** Stops what the chat is running and removes it from the open ones. */
export function closeConversation(id: string) {
  const slot = sessions.list.find((s) => s.chatId === id);
  if (!slot) return;
  slot.closed.abort();
  const list = sessions.list.filter((s) => s !== slot);
  if (sessions.active === slot.key) { emit({ list: list.length ? list : [makeSlot(slot.repo)] }); newChat(slot.repo); } else emit({ list });
}
export const activeRepo = () => activeSlot().repo;

async function keptSrcs(chat: string) {
  const out = new Map<string, string>();
  await Promise.all((await keptPictures(chat)).slice(-12).map(async (p) => { try { out.set(`${p.message}\n${p.name}`, await pictureSrc(p.id)); } catch { /* shown as a name only */ } }));
  return out;
}

function restore(c: Conversation, shown = new Map<string, string>()): ChatSlot {
  const slot = makeSlot(c.repo, { chatId: c.id, sessionId: c.sessionId ?? null, blank: false });
  slot.initial = c.messages.map((m, i): ThreadMessageLike => {
    const createdAt = new Date(m.at);
    if (m.role === "user") {
      slot.sentTo.set(m.id, `${c.repo}|${m.claude}`);
      return {
        role: "user", id: m.id, createdAt, content: [{ type: "text", text: m.text }],
        attachments: (m.files ?? []).map((f, k) => ({ id: `${m.id}-${k}`, type: f.type.startsWith("image/") ? "image" as const : "document" as const, name: f.name, contentType: f.type, status: { type: "complete" as const }, content: shown.has(`${m.id}\n${f.name}`) ? [{ type: "image" as const, image: shown.get(`${m.id}\n${f.name}`)! }] : [] })),
      };
    }
    return {
      role: "assistant", id: `${c.id}-${i}`, createdAt, status: { type: "complete", reason: "stop" },
      content: m.parts.map((p) => {
        if (p.type === "text") return p;
        const toolCallId = `${slot.key}:${i}:${p.id}`;
        if (p.approval) approvals.set(toolCallId, { id: "", state: p.approval.state === "pending" ? "expired" : (p.approval.state as Approval["state"]), input: p.approval.input, tool: p.name, ...(p.approval.note ? { note: p.approval.note } : {}) });
        if (Array.isArray(p.created) && p.created.length) created.set(toolCallId, p.created);
        if (p.file) generated.set(toolCallId, { id: "", ...p.file });
        return { type: "tool-call" as const, toolCallId, toolName: p.name, args: p.args as any, argsText: JSON.stringify(p.args), result: p.result ?? "Stopped", isError: !!p.isError };
      }),
    };
  });
  return slot;
}

/* Problems worth telling the user about, such as a chat that could not be saved. */
export const chatNotices = { onProblem: (_: string) => {} };
/** The next message of every session starts a new server session (used when the backend changes). */
export const resetBackendSessions = () => { for (const s of sessions.list) s.sessionId = null; };

/* Attachments: keep the raw bytes here and send them with the next message. */
type Upload = { name: string; type: string; b64: string };
const uploads = new Map<string, Upload>();
const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

const attachments: AttachmentAdapter = {
  accept: "*",
  async add({ file: given }): Promise<PendingAttachment> {
    if (given.size > 20e6) throw new Error("Attachments are limited to 20 MB.");
    // A picture is drawn again here before it goes anywhere: smaller, and without what the camera wrote into the file.
    let file = given;
    if (isPicture(given)) try { file = await reencode(given); } catch (e) { chatNotices.onProblem(String((e as Error)?.message || e)); throw e; }
    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      type: file.type.startsWith("image/") ? "image" : "document",
      name: file.name,
      contentType: file.type,
      file,
      status: { type: "requires-action", reason: "composer-send" },
    };
  },
  async send(attachment): Promise<CompleteAttachment> {
    const b64 = await toBase64(attachment.file);
    uploads.set(attachment.id, { name: attachment.name, type: attachment.contentType ?? "", b64 });
    const image = (attachment.contentType ?? "").startsWith("image/");
    return {
      ...attachment,
      status: { type: "complete" },
      content: image
        ? [{ type: "image", image: `data:${attachment.contentType};base64,${b64}` }]
        : [{ type: "text", text: `[Attached file: ${attachment.name}]` }],
    };
  },
  async remove(attachment) { uploads.delete(attachment.id); },
};

type Part =
  | { type: "text"; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; args: Record<string, unknown>; argsText: string; result?: unknown; isError?: boolean };

/* A replay never carries a conversation about one repo or backend into another. */
function earlierTurns(sentTo: Map<string, string>, messages: readonly any[], key: string) {
  const out: { role: string; text: string }[] = [];
  let replies: { role: string; text: string }[] = [];
  for (let i = messages.length - 1; i >= 0 && out.length < 24; i--) {
    const m = messages[i];
    const text = (m.content ?? []).filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n").slice(0, 6000);
    if (m.role !== "user") { replies.unshift({ role: m.role, text }); continue; }
    if (sentTo.get(m.id) !== key) break;
    out.unshift({ role: m.role, text }, ...replies);
    replies = [];
  }
  return out;
}

/* One run = one POST /api/chat; the server streams events until the agent is done. */
const makeAdapter = (slot: ChatSlot): ChatModelAdapter => ({
  async *run({ messages, abortSignal: stopped }) {
    const abortSignal = AbortSignal.any([stopped, slot.closed.signal]);
    // Tool call ids are only unique within a session, and the approval and progress stores are shared.
    const own = (id: unknown) => (id ? `${slot.key}:${id}` : undefined);
    const last = messages[messages.length - 1];
    const message = (last?.content ?? []).filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n");
    const files = ((last as any)?.attachments ?? []).map((a: any) => uploads.get(a.id)).filter(Boolean);

    if (!slot.running && sessions.list.filter((s) => s.running).length >= MAX_RUNNING) throw new Error(`${MAX_RUNNING} chats are already running. Wait for one to finish, or stop it.`);
    const repo = slot.repo;
    const key = `${repo}|${chatCtx.provider === "claude"}`;
    if (last) slot.sentTo.set(last.id, key);
    // Only a follow-up has history; the server ignores it while it still holds the session.
    const history = slot.sessionId ? earlierTurns(slot.sentTo, messages.slice(0, -1), key) : [];
    // The messages before this one, so an edited or retried message replaces what followed it in the saved chat.
    const turns = messages.slice(0, -1).filter((m) => m.role === "user").map((m) => m.id);
    slot.running = true; slot.blank = false; slot.used = Date.now();
    if (sessions.active === slot.key) try { localStorage.setItem("gh-board:chat", slot.chatId); } catch { /* storage unavailable */ }
    emit();

    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, files, repo, sessionId: slot.sessionId, autoApprove: chatCtx.autoApprove, chatId: slot.chatId, provider: chatCtx.provider, model: chatCtx.model, history, messageId: last?.id, turns }),
      signal: abortSignal,
    }).catch((e) => { slot.running = false; emit(); throw e; });
    if (!res.ok || !res.body) { slot.running = false; emit(); throw new Error((await res.json().catch(() => ({}))).error || res.statusText); }

    void refreshConversations(); // it is saved as soon as the server answers
    const parts: Part[] = [];
    const snapshot = () => ({ content: parts.map((p) => ({ ...p })) }) as any;
    const tools = () => parts.filter((p): p is Extract<Part, { type: "tool-call" }> => p.type === "tool-call");
    const addText = (text: string) => {
      const tail = parts[parts.length - 1];
      if (tail?.type === "text") tail.text += `\n\n${text}`;
      else parts.push({ type: "text", text });
    };

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let n = 0;
    let made = 0; // issues created in this run
    let ended = false; // the server said all it had to say (not a reload, a dropped connection or a closed chat)
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) { ended = true; break; }
        buf += decoder.decode(value, { stream: true });
        let i: number;
        let changed = false;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const line = buf.slice(0, i).replace(/^data: /, "");
          buf = buf.slice(i + 2);
          let ev: any;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev.type === "tool" || ev.type === "tool_result" || ev.type === "progress") ev.id = own(ev.id);
          if (ev.type === "approval") ev.toolUseId = own(ev.toolUseId);
          if (ev.type === "unsaved") chatNotices.onProblem(`This chat could not be saved: ${ev.error}`);
          else if (ev.type === "pictures") { const s = Array.isArray(ev.skipped) ? ev.skipped[0] : null; if (s) chatNotices.onProblem(`The picture was sent, but it is not kept with this chat. ${String(s.why ?? "")}`.trim()); }
          else if (ev.type === "session") slot.sessionId = ev.sessionId;
          else if (ev.type === "text") { addText(ev.text); changed = true; }
          else if (ev.type === "delta") { // streamed text from non-Claude providers: append as-is
            const tail = parts[parts.length - 1];
            if (tail?.type === "text") tail.text += ev.text; else parts.push({ type: "text", text: String(ev.text ?? "") });
            changed = true;
          }
          else if (ev.type === "tool") {
            parts.push({ type: "tool-call", toolCallId: ev.id || `${slot.key}:tool-${++n}`, toolName: ev.name, args: ev.input ?? {}, argsText: JSON.stringify(ev.input ?? {}) });
            changed = true;
          } else if (ev.type === "tool_result") {
            const t = tools().find((p) => p.toolCallId === ev.id);
            if (t) { t.result = ev.isError ? "Failed" : "Done"; t.isError = !!ev.isError; changed = true; }
          } else if (ev.type === "approval") {
            const waiting = approvals.snapshot();
            const t = tools().find((p) => p.toolCallId === ev.toolUseId) ?? tools().reverse().find((p) => p.toolName === ev.tool && p.result === undefined && !waiting.has(p.toolCallId));
            if (t) { slot.calls.add(t.toolCallId); approvals.set(t.toolCallId, { id: ev.id, state: ev.blocked ? "blocked" : "pending", input: ev.input, tool: t.toolName }); }
            changed = true;
          } else if (ev.type === "progress") {
            const t = tools().find((p) => p.toolCallId === ev.id) ?? tools().reverse().find((p) => p.toolName === (ev.tool ?? "sync_repo") && p.result === undefined) ?? tools().reverse().find((p) => p.result === undefined);
            if (t) progress.set(t.toolCallId, String(ev.text ?? ""));
          } else if (ev.type === "created") {
            const t = tools().reverse().find((p) => p.toolName === ev.tool && !created.snapshot().has(p.toolCallId));
            if (t && Array.isArray(ev.issues) && ev.issues.length) { created.set(t.toolCallId, ev.issues); made += ev.issues.length; changed = true; }
          } else if (ev.type === "file") {
            const t = tools().reverse().find((p) => p.toolName === "generate_file" && !generated.snapshot().has(p.toolCallId));
            if (t) generated.set(t.toolCallId, { id: ev.id, name: ev.name, size: ev.size });
            else addText(`File ready: [${ev.name}](/api/download?id=${encodeURIComponent(ev.id)})`);
            changed = true;
          } else if (ev.type === "error" || (ev.type === "done" && ev.error)) { addText(`Error: ${ev.error}`); changed = true; }
        }
        if (changed) yield snapshot();
      }
    } finally {
      for (const t of tools()) if (t.result === undefined) t.result = abortSignal.aborted ? "Stopped" : "Done";
      // A question nobody answered before the run ended is no longer a question.
      for (const id of slot.calls) { const a = approvals.snapshot().get(id); if (a?.state === "pending") approvals.set(id, { ...a, state: "expired" }); }
      if ((ended || stopped.aborted) && !slot.closed.signal.aborted && (sessions.active !== slot.key || !chatCtx.chatShown || document.hidden)) {
        finished.set(slot.chatId, made ? `${made} issue${made === 1 ? "" : "s"} created` : abortSignal.aborted ? "stopped" : "reply ready"); keepFinished();
      }
      slot.running = false;
      emit();
      void refreshConversations();
      chatCtx.onDone();
    }
    if (!parts.length) addText("Done.");
    yield snapshot();
  },
});

/* Dictation in the message box, where the browser can do it. The browser, not this app, turns the sound into words. */
const dictation = typeof window !== "undefined" && WebSpeechDictationAdapter.isSupported() ? new WebSpeechDictationAdapter() : null;
export const canDictate = !!dictation;

export function ChatRuntimeProvider({ slot, children }: { slot: ChatSlot; children: ReactNode }) {
  const adapter = useMemo(() => makeAdapter(slot), [slot]);
  const runtime = useLocalRuntime(adapter, { adapters: { attachments, ...(dictation ? { dictation } : {}) }, initialMessages: slot.initial });
  return <SlotContext.Provider value={slot}><AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider></SlotContext.Provider>;
}
