import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MAX_SESSIONS, addSession, closeSession, useApprovals, useChatSessions } from "./runtime";

/* One tab per chat session, marked when it is running or waiting for an approval. */
export function SessionBar({ onShow }: { onShow: (key: number) => void }) {
  const { list, active } = useChatSessions();
  const approvals = useApprovals();
  return (
    <div className="scroll-thin flex shrink-0 items-center gap-1 overflow-x-auto border-b px-2 py-1">
      {list.map((s, i) => {
        const on = s.key === active;
        const waiting = s.running && [...s.calls].some((id) => approvals.get(id)?.state === "pending");
        const state = waiting ? "needs approval" : s.running ? "running" : "";
        const name = s.repo ? s.repo.split("/")[1] : `Chat ${i + 1}`;
        return (
          <div key={s.key} className={cn("flex shrink-0 items-center rounded-md text-xs", on ? "bg-accent text-foreground" : "text-muted-foreground")}>
            <button type="button" aria-current={on ? "true" : undefined} onClick={() => onShow(s.key)} title={`${s.repo || "No repository"}${state ? ` · ${state}` : ""}`}
              className="flex h-7 max-w-40 items-center gap-1.5 rounded-md px-2 font-medium pointer-coarse:h-10">
              {state && <span aria-hidden className={cn("size-2 shrink-0 rounded-full", waiting ? "bg-amber-500" : "animate-pulse bg-brand motion-reduce:animate-none")} />}
              <span className="truncate">{name}</span>
              {state && <span className="sr-only">, {state}</span>}
            </button>
            {list.length > 1 && (
              <button type="button" aria-label={`Close chat ${name}`} title={s.running ? "Close and stop this chat" : "Close this chat"}
                onClick={() => { if (!s.running || window.confirm("This chat is still running. Stop it and close?")) closeSession(s.key); }}
                className="mr-0.5 flex size-5 items-center justify-center rounded hover:bg-background pointer-coarse:size-8">
                <XIcon aria-hidden className="size-3" />
              </button>
            )}
          </div>
        );
      })}
      <Button variant="ghost" size="icon-sm" className="size-7 shrink-0" data-tour="sessions" aria-label="New chat session" title={list.length >= MAX_SESSIONS ? `Up to ${MAX_SESSIONS} chats at once` : "New chat session"} disabled={list.length >= MAX_SESSIONS} onClick={addSession}><PlusIcon /></Button>
    </div>
  );
}
