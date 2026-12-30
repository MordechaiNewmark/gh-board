import { useState } from "react";
import { ChevronRightIcon, CircleHelpIcon } from "lucide-react";
import { LiveDots } from "@/components/bits";
import { api, errMsg } from "@/lib/api";
import { ago } from "@/lib/loop";
import { cn } from "@/lib/utils";
import { useSelection } from "@/settings/providers";

/* "Explain this to me": a quiet button on an issue, a pull request or a change waiting for approval. Pressing it asks
   the person's own AI provider, once per version of the item (server: explain.mjs); pressing again shows what was kept.
   What comes back is written by a model from text other people wrote, so it is shown as plain text and marked. */
type Answer = { does: string; why: string; risks: string; notice: string; unsure: string; loose: boolean };
type Explanation = { version: string; at: number; model: string; answer: Answer; thin: string[]; partial: string; cached: boolean; unsaved?: boolean };
type Props = { kind: "issue" | "pr" | "approval"; repo?: string; number?: number; tool?: string; input?: unknown; className?: string };

const PARTS: [keyof Answer, string][] = [["does", "What it does"], ["why", "Why it matters"], ["risks", "What could go wrong"], ["notice", "What you would notice"]];

export function Explain({ kind, repo, number, tool, input, className }: Props) {
  const { provider, model } = useSelection();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ busy?: boolean; error?: string; got?: Explanation }>({});
  async function ask() {
    setOpen(true); setState((s) => ({ ...s, busy: true, error: "" }));
    try { setState({ got: await api<Explanation>("/api/explain", { kind, repo, number, tool, input, provider, model }) }); }
    catch (e) { setState((s) => ({ ...s, busy: false, error: errMsg(e) })); }
  }
  const { got } = state;
  const notes = got ? [got.partial, ...got.thin, got.answer.loose ? "The model did not answer in the four parts it was asked for, so its words are shown as they came." : ""].filter(Boolean) : [];
  return (
    <section data-explain aria-label="Explanation in plain words" className={cn("text-[13px]", className)}>
      <button type="button" aria-expanded={open} disabled={state.busy} onClick={() => (open && got ? setOpen(false) : got ? setOpen(true) : void ask())}
        className="-ml-1.5 flex min-h-7 items-center gap-1.5 rounded-md px-1.5 text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none pointer-coarse:min-h-11">
        {got ? <ChevronRightIcon aria-hidden className={cn("size-3.5 transition-transform motion-reduce:transition-none", open && "rotate-90")} /> : <CircleHelpIcon aria-hidden className="size-3.5" />}
        Explain this to me
      </button>
      {open && state.busy && <p role="status" className="mt-1 flex items-center gap-2 text-muted-foreground"><LiveDots />Reading it. This uses your own AI account.</p>}
      {open && state.error && <p role="alert" className="mt-1 text-destructive [overflow-wrap:anywhere]">{state.error} <button type="button" className="underline underline-offset-2" onClick={() => void ask()}>Try again</button></p>}
      {open && got && (
        <div className="mt-1.5 rounded-xl border bg-card px-3.5 py-3 leading-relaxed">
          <dl className="flex flex-col gap-2.5">
            {PARTS.filter(([k]) => String(got.answer[k]).trim()).map(([k, label]) => (
              <div key={k}>
                <dt className="text-[12px] font-medium text-muted-foreground">{got.answer.loose ? "In plain words" : label}</dt>
                <dd className="whitespace-pre-wrap text-[13.5px] text-foreground [overflow-wrap:anywhere]">{String(got.answer[k])}</dd>
              </div>
            ))}
            {got.answer.unsure.trim() && (
              <div>
                <dt className="text-[12px] font-medium text-muted-foreground">Not clear from what is written</dt>
                <dd className="whitespace-pre-wrap text-[13.5px] [overflow-wrap:anywhere]">{got.answer.unsure}</dd>
              </div>
            )}
          </dl>
          {notes.length > 0 && (
            <ul className="mt-2.5 flex flex-col gap-1 border-t border-dashed pt-2 text-[12.5px] text-amber-800 dark:text-amber-200">
              {notes.map((n) => <li key={n} className="[overflow-wrap:anywhere]">{n}</li>)}
            </ul>
          )}
          <p className="mt-2.5 text-[12px] text-muted-foreground">Written by AI{got.model ? ` (${got.model})` : ""}{got.at ? `, ${ago(new Date(got.at).toISOString())} ago` : ""}. It can be wrong: check what matters.{got.cached ? " Kept from when you asked before, so this cost nothing." : got.unsaved ? " It could not be kept, so asking again will cost again." : " Kept for you, so asking again costs nothing until this changes."}</p>
        </div>
      )}
    </section>
  );
}
