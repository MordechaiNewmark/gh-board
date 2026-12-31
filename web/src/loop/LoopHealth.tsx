import { useEffect, useState } from "react";
import { MessageSquarePlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errMsg, q } from "@/lib/api";

type Health = { total: number; enough: boolean; merged: number; firstTime: number; fixed: number; stuck: number; lines: number | null; hours: number | null; repeats: { key: string; prs: number[] }[] };

const span = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h * 10) / 10} h` : `${Math.round(h / 24)} days`);

/* How the agents' last pull requests on this repo went. Real counts from GitHub (loop/health.mjs), no guesses. */
export function LoopHealth({ repo, onAsk }: { repo: string; onAsk: (prompt: string) => void }) {
  const [h, setH] = useState<Health | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true; setH(null); setError("");
    api<Health>(`/api/loop/health?repo=${q(repo)}`).then((r) => { if (live) setH(r); }).catch((e) => { if (live) setError(errMsg(e)); });
    return () => { live = false; };
  }, [repo]);

  const rows: [string, string, string][] = h ? [
    ["Right the first time", `${h.firstTime} of ${h.merged}`, h.enough && h.merged ? `${Math.round((h.firstTime / h.merged) * 100)}% merged without a round of fixes` : "merged without a round of fixes"],
    ["Needed fixing", String(h.fixed), "merged after one or more rounds"],
    ["Stuck or thrown away", String(h.stuck), "waited for you, or closed without merging"],
    ["Usual size", h.lines === null ? "–" : `${Math.round(h.lines).toLocaleString("en-US")} lines`, "half are smaller, half are larger"],
    ["Usual time to merge", h.hours === null ? "–" : span(h.hours), "from opened to merged"],
  ] : [];
  return (
    <section aria-label="How the agents are doing">
      <header className="flex min-h-7 items-center gap-2 text-[12px] text-muted-foreground">
        <h2 className="font-medium">How the agents are doing</h2>
        {h && h.total > 0 && <span>their last {h.total} finished pull request{h.total === 1 ? "" : "s"}</span>}
      </header>
      <div className="border-t pt-3 text-[12.5px]">
        {error ? <p className="text-muted-foreground">Could not read this from GitHub: {error}</p>
          : !h ? <Skeleton className="h-24 w-full rounded-lg" />
          : h.total === 0 ? <p className="text-muted-foreground">No finished pull requests by agents yet.</p>
          : (
            <>
              <dl className="flex flex-col">
                {rows.map(([label, value, note]) => (
                  <div key={label} className="flex flex-wrap items-baseline gap-x-3 border-b py-1.5 last:border-b-0">
                    <dt className="w-40 shrink-0">{label}</dt><dd className="w-24 shrink-0 font-medium tabular-nums">{value}</dd><dd className="min-w-0 flex-1 basis-40 text-muted-foreground">{note}</dd>
                  </div>
                ))}
              </dl>
              {h.repeats.length > 0 && (
                <div className="mt-2 border-t pt-2.5">
                  <h3 className="text-[13px] font-medium">Mistakes that keep coming back</h3>
                  <ul className="mt-1 flex flex-col">
                    {h.repeats.map((r) => (
                      <li key={r.key} className="flex flex-wrap items-center gap-2 py-1">
                        <span>{r.key.replace(/-/g, " ")}</span><span className="min-w-0 flex-1 text-muted-foreground">in {r.prs.length} pull requests: {r.prs.slice(-4).map((n) => `#${n}`).join(", ")}</span>
                        <Button size="xs" variant="ghost" className="pointer-coarse:px-3" onClick={() => onAsk(`The reviewer keeps finding the same problem, "${r.key}", in pull requests ${r.prs.map((n) => `#${n}`).join(", ")}. Read those reviews and plan one module:infra task that adds an automatic check for it, so it cannot come back.`)}><MessageSquarePlusIcon />Turn into a check</Button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
      </div>
    </section>
  );
}
