import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api";

/* Where repositories live: the folder and clones on this computer, or on the hosted board, those of the paired one. */
export type Linked = { repo: string; path: string; how?: string; state: "linked" | "missing" | "cloning" | "failed"; text?: string; big?: boolean };
export type Workspace = { hosted?: boolean; local?: boolean; root?: string; suggested?: string; repos: Linked[]; found?: { repo: string; path: string }[] };
export type Computer = { paired: boolean; database?: boolean; local?: boolean; name?: string; online?: boolean; folder?: string; repos?: Linked[] };

type State = { ws: Workspace | null; computer: Computer | null };
let state: State = { ws: null, computer: null };
const subs = new Set<() => void>();
const set = (next: Partial<State>) => { state = { ...state, ...next }; subs.forEach((f) => f()); };
export const setWorkspace = (ws: Workspace) => set({ ws });
export const setComputer = (computer: Computer) => set({ computer });

export async function refreshWorkspace() {
  const ws = await api<Workspace>("/api/workspace", undefined, { background: true }).catch(() => null);
  if (ws) set({ ws });
}
export async function refreshComputer() {
  const computer = await api<Computer>("/api/computer", undefined, { background: true }).catch(() => null);
  if (computer) set({ computer });
}
/** A repo's clone, wherever this board looks for it. */
export function linkedOf({ ws, computer }: State, repo: string): Linked | undefined {
  const same = (r: Linked) => r.repo.toLowerCase() === repo.toLowerCase();
  return ws?.repos.find(same) ?? (computer?.paired ? computer.repos?.find(same) : undefined);
}
export const useWorkspace = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);

/** Keep it fresh: often while something is cloning, seldom otherwise, and not in a background tab. */
export function useWorkspacePolling(on: boolean, hosted: boolean) {
  const { ws, computer } = useWorkspace();
  const busy = [...(ws?.repos ?? []), ...(computer?.repos ?? [])].some((r) => r.state === "cloning");
  useEffect(() => {
    if (!on) return;
    const go = () => { if (document.hidden) return; void (hosted ? refreshComputer() : refreshWorkspace()); };
    go();
    const t = window.setInterval(go, busy ? (hosted ? 4000 : 1200) : hosted ? 45000 : 15000);
    document.addEventListener("visibilitychange", go);
    return () => { window.clearInterval(t); document.removeEventListener("visibilitychange", go); };
  }, [on, hosted, busy]);
}
