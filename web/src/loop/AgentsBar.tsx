import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

export type Agent = { repo: string; status: string; activity: string; endedAt: string; problem: string };
type Shown = Agent & { state: "blocked" | "working" | "done" };

const SEEN = "gh-board:agents-seen";
const readSeen = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(SEEN) ?? "{}"); } catch { return {}; } };
const LOOK = {
  blocked: { dot: "bg-amber-500", label: "needs you" },
  working: { dot: "animate-pulse bg-live motion-reduce:animate-none", label: "working" },
  done: { dot: "bg-success", label: "done" },
};
const ORDER = { blocked: 0, working: 1, done: 2 };

/* Loop agents on every repo, the ones needing attention first. A finished one stays until it is opened. */
export function AgentsBar({ onOpen }: { onOpen: (repo: string) => void }) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [seen, setSeen] = useState(readSeen);
  useEffect(() => {
    let live = true;
    const poll = () => api<{ agents: Agent[] }>("/api/runner/agents", undefined, { background: true }).then((r) => { if (live) setAgents(r.agents ?? []); }).catch(() => {});
    void poll();
    const timer = setInterval(poll, 4000);
    return () => { live = false; clearInterval(timer); };
  }, []);

  const shown = agents.flatMap<Shown>((a) => {
    if (a.status !== "idle") return [{ ...a, state: "working" }];
    if (!a.endedAt && !a.problem) return [];
    if (seen[a.repo] === (a.endedAt || a.problem)) return [];
    return [{ ...a, state: a.problem ? "blocked" : "done" }];
  }).sort((a, b) => ORDER[a.state] - ORDER[b.state]);
  if (!shown.length) return null;

  const open = (a: Shown) => {
    if (a.state !== "working") {
      const next = { ...seen, [a.repo]: a.endedAt || a.problem };
      setSeen(next);
      try { localStorage.setItem(SEEN, JSON.stringify(next)); } catch { /* storage unavailable */ }
    }
    onOpen(a.repo);
  };
  return (
    <ul aria-label="Loop agents" className="scroll-thin flex max-h-28 shrink-0 flex-col overflow-y-auto border-b px-2 py-1 text-[13px] md:px-3">
      {shown.map((a) => (
        <li key={a.repo}>
          <button type="button" onClick={() => open(a)} title={a.problem || a.activity || a.repo} className="flex min-h-7 w-full items-center gap-2 rounded-lg px-1.5 text-left hover:bg-accent pointer-coarse:min-h-11">
            <span aria-hidden className={cn("size-2 shrink-0 rounded-full", LOOK[a.state].dot)} />
            <span className="shrink-0">{a.repo.split("/")[1]}</span>
            <span className="shrink-0 text-muted-foreground">{LOOK[a.state].label}</span>
            <span className="min-w-0 truncate text-muted-foreground">{a.state === "working" ? a.activity : a.problem}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
