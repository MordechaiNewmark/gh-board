import { useCallback, useEffect, useRef, useState } from "react";
import { CircleAlertIcon, CircleCheckIcon, XIcon } from "lucide-react";
import { plainError } from "@/loop/plain";
import { cn } from "@/lib/utils";

export type Toast = { id: number; text: string; kind: "error" | "info"; details?: string };

const VIEW_CHANGED = "gh-board:view-changed";
/** Call in a view: when it appears, error toasts from the view before it go away (they were about something no longer on screen). */
export function useViewChanged() { useEffect(() => { window.dispatchEvent(new Event(VIEW_CHANGED)); }, []); }

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const clearErrors = useCallback(() => setToasts((t) => (t.some((x) => x.kind === "error") ? t.filter((x) => x.kind !== "error") : t)), []);
  const push = useCallback((text: string, kind: Toast["kind"] = "info") => {
    const id = ++seq.current;
    // A GitHub error is said in plain words; what GitHub answered is kept behind "Details".
    const said = kind === "error" ? plainError(text) : { text, details: "" };
    setToasts((t) => [...t.slice(-3), { id, text: said.text, kind, details: said.details || undefined }]);
    window.setTimeout(() => dismiss(id), kind === "error" ? 8000 : 3500);
  }, [dismiss]);
  useEffect(() => { window.addEventListener(VIEW_CHANGED, clearErrors); return () => window.removeEventListener(VIEW_CHANGED, clearErrors); }, [clearErrors]);
  return { toasts, push, dismiss, clearErrors };
}

/** An error where it happened (a dialog, a pane): plain words, with what GitHub said one press away. Text only, never HTML. */
export function ErrorText({ error, className }: { error: string; className?: string }) {
  const said = plainError(error);
  return (
    <span className={cn("[overflow-wrap:anywhere]", className)}>
      {said.text}
      {said.details && (
        <details className="mt-1 text-[12px] text-muted-foreground">
          <summary className="inline-flex min-h-6 cursor-pointer items-center rounded underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-9">Details</summary>
          <span className="mt-0.5 block whitespace-pre-wrap font-mono text-[11.5px]">{said.details}</span>
        </details>
      )}
    </span>
  );
}

export function Toaster({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  return (
    <div aria-live="polite" role="status" className="pointer-events-none fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[60] md:bottom-4 flex flex-col items-center gap-2 px-4">
      {toasts.map((t) => (
        <div key={t.id} className={cn("toast-in pointer-events-auto flex max-w-md items-start gap-2.5 rounded-lg border bg-popover py-2.5 pl-3 pr-2 text-[13px] text-popover-foreground shadow-lg", t.kind === "error" && "border-destructive/40")}>
          {t.kind === "error" ? <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" /> : <CircleCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />}
          <span className="min-w-0 break-words">
            {t.text}
            {t.details && (
              <details className="mt-1 text-[12px] text-muted-foreground">
                <summary className="cursor-pointer rounded underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40">Details</summary>
                <span className="mt-0.5 block whitespace-pre-wrap font-mono text-[11.5px] [overflow-wrap:anywhere]">{t.details}</span>
              </details>
            )}
          </span>
          <button type="button" aria-label="Dismiss" className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground" onClick={() => onDismiss(t.id)}><XIcon className="size-3.5" /></button>
        </div>
      ))}
    </div>
  );
}
