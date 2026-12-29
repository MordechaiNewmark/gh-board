import { api, errMsg } from "@/lib/api";
import { refreshComputer, setWorkspace, type Linked, type Workspace } from "@/lib/workspace";
import { deleteConversation, renameConversation, type ConversationMeta } from "./conversations";
import { closeConversation } from "./runtime";

/* What the "..." menus do, shared by the sidebar rows and the chat header. */
type Toast = (text: string, kind?: "error" | "info") => void;

export async function renameChat(c: ConversationMeta, title: string, toast: Toast) {
  if (!title.trim() || title.trim() === c.title) return;
  try { await renameConversation(c.id, title); } catch (e) { toast(`Could not rename: ${errMsg(e)}`, "error"); }
}
export async function removeChat(c: ConversationMeta, toast: Toast) {
  if (!window.confirm(`Delete the chat “${c.title}”? This cannot be undone.`)) return;
  try { await deleteConversation(c.id); closeConversation(c.id); } catch (e) { toast(`Could not delete: ${errMsg(e)}`, "error"); }
}
export async function cloneRepo(l: Linked, paired: boolean, toast: Toast) {
  if (l.big && !window.confirm(`${l.text}\n\nClone it anyway?`)) return;
  try {
    if (paired) { await api("/api/computer/clone", { repo: l.repo }); await refreshComputer(); }
    else setWorkspace(await api<Workspace>("/api/workspace/clone", { repo: l.repo, confirm: true }));
  } catch (e) { toast(errMsg(e), "error"); }
}
export async function copyText(text: string, toast: Toast) {
  try { await navigator.clipboard.writeText(text); toast("Copied"); } catch { toast("Could not copy. Select the text instead.", "error"); }
}
