import { useSyncExternalStore } from "react";
import { api, errMsg, q } from "@/lib/api";

/* The saved chats (server: conversations.mjs). The list is refreshed when a turn starts and ends. */
export type ConversationMeta = { id: string; repo: string; title: string; createdAt: number; updatedAt: number };
type SavedPart =
  | { type: "text"; text: string }
  | { type: "tool-call"; id: string; name: string; args: Record<string, unknown>; result?: string; isError?: boolean; approval?: { id: string; state: string; input?: unknown; note?: string }; file?: { name: string; size: number }; created?: { number: number; title: string; depth: number; ready?: boolean; gaps?: number }[] };
export type SavedMessage =
  | { role: "user"; id: string; text: string; claude: boolean; at: number; files?: { name: string; type: string }[] }
  | { role: "assistant"; parts: SavedPart[]; at: number };
export type Conversation = ConversationMeta & { sessionId?: string; messages: SavedMessage[] };

type State = { list: ConversationMeta[]; loaded: boolean; error: string };
let state: State = { list: [], loaded: false, error: "" };
const subs = new Set<() => void>();
const set = (next: Partial<State>) => { state = { ...state, ...next }; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useConversations = () => useSyncExternalStore(subscribe, () => state);
export const conversationList = () => state.list;

let ticket = 0;
export async function refreshConversations() {
  const mine = ++ticket;
  try {
    const { conversations } = await api<{ conversations: ConversationMeta[] }>("/api/conversations", undefined, { background: true });
    if (mine === ticket) set({ list: conversations, loaded: true, error: "" });
  } catch (e) { if (mine === ticket) set({ loaded: true, error: errMsg(e) }); }
}
export const readConversation = (id: string) => api<Conversation>(`/api/conversation?id=${q(id)}`);
export async function renameConversation(id: string, title: string) {
  const m = await api<ConversationMeta>("/api/conversation/rename", { id, title });
  set({ list: state.list.map((c) => (c.id === id ? { ...c, title: m.title } : c)) });
}
export async function deleteConversation(id: string) {
  await api("/api/conversation/delete", { id });
  ticket++; // a list asked for before the delete would bring it back
  set({ list: state.list.filter((c) => c.id !== id) });
}
