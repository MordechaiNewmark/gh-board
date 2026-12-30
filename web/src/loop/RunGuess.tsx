import { useEffect, useState } from "react";
import { api, q } from "@/lib/api";
import type { TickSummary } from "@/lib/loop";
import { Fact } from "./bits";
import { spanRange, span, usd, usdRange, type Guess } from "./build";

const BASIS = (g: Guess) => {
  const rounds = `${g.n} finished round${g.n === 1 ? "" : "s"}`;
  if (g.basis === "same") return `From your last ${rounds} of this size with this model.`;
  if (g.basis === "repo") return `Rough: from your last ${rounds} here, of any size.`;
  if (g.basis === "kind") return `Rough: from your last ${rounds} on other repositories.`;
  return g.known ? "gh-board guesses only from your own finished rounds like this one, and there are too few yet." : "gh-board guesses only from your own finished rounds. There are none yet.";
};
/* Money is only called money when it is charged. On a subscription the number is what the same work would cost at API prices. */
const SUBSCRIPTION = "Nothing charged: it runs on your Claude subscription";

/* In the start dialog: how long this is likely to take and what it is likely to use, from this person's own finished
   runs. With too little to go on it says "No idea yet" and gives no number. */
export function RunGuess({ repo, open, kind = "tick" }: { repo: string; open: boolean; kind?: string }) {
  const [g, setG] = useState<Guess | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true; setG(null); setFailed(false);
    api<Guess>(`/api/runner/estimate?repo=${q(repo)}&kind=${q(kind)}`).then((x) => { if (live) setG(x); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [repo, open, kind]);
  if (failed) return null;
  const acc = g?.accuracy.time;
  return (
    <div aria-label="Time and cost guess" aria-busy={!g}>
      <Fact label="Time">{!g ? "…" : g.ms ? spanRange(g.ms) : "No idea yet"}</Fact>
      <Fact label="Cost">{!g ? "…" : g.billing === "subscription" ? SUBSCRIPTION : g.usd ? usdRange(g.usd) : "No idea yet"}</Fact>
      {g && <p className="pt-1.5 text-[12px] leading-snug text-muted-foreground">{g.billing === "subscription" && g.usd && `The same work at API prices would be ${usdRange(g.usd)}. `}{BASIS(g)}{acc && acc.of > 0 && ` Past guesses: the time was inside the range ${acc.hit} of ${acc.of} time${acc.of === 1 ? "" : "s"}.`}</p>}
    </div>
  );
}

/* After a run: what it really took and used, beside the guess it was started with. */
export function RunActual({ last, billing }: { last: TickSummary; billing: string }) {
  if (typeof last.ms !== "number" || last.stopped) return null;
  const g = last.guess;
  const used = last.costUsd > 0 ? (billing === "api" ? `cost ${usd(last.costUsd)}` : `used what would be ${usd(last.costUsd)} at API prices (nothing charged on your subscription)`) : "";
  return (
    <p className="text-[12.5px] text-muted-foreground">
      The last {last.kind === "init" ? "setup" : "round"} took <span className="font-medium text-foreground">{span(last.ms)}</span>
      {g?.ms ? ` (guess: ${spanRange(g.ms)})` : ""}{used && <> and {used}{g?.usd ? ` (guess: ${usdRange(g.usd)})` : ""}</>}.{!g && " There was no guess to compare it with."}
    </p>
  );
}
