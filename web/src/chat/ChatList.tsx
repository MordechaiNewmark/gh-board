import { useRef, useState } from "react";
import { Loader2Icon, PencilIcon, Trash2Icon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { StateRing, type RingState } from "@/components/state-ring";
import { Menu, MenuItem, MoreButton } from "@/components/menu";
import { cn } from "@/lib/utils";
import { removeChat, renameChat } from "./actions";
import { useConversations, type ConversationMeta } from "./conversations";
import { useApprovals, useChatSessions, useFinished, type Approval, type ChatSlot } from "./runtime";
import { writeTitle } from "./ToolCard";

/** Where a chat stands, when it stands anywhere: waiting for you, working, or finished while you were elsewhere. */
export function chatState(id: string, slot: ChatSlot | undefined, approvals: Map<string, Approval>, finished: Map<string, string>): { ring: RingState; line: string } | null {
  if (slot?.running) {
    const ask = [...slot.calls].map((c) => approvals.get(c)).find((a) => a?.state === "pending");
    return ask ? { ring: "asks", line: `Needs approval · ${writeTitle(ask.tool ?? "", ask.input)}` } : { ring: "running", line: "Writing a reply" };
  }
  const end = finished.get(id);
  return end ? { ring: "ready", line: `Finished · ${end}` } : null;
}

const SHOWN = 30; // chats before "Show more"
type Props = { chatting: boolean; onChat: (c: ConversationMeta) => void; onToast: (text: string, kind?: "error" | "info") => void };

/* The sidebar's list: every saved chat, newest first, whatever its repository. The repository is shown in the chat itself. */
export function ChatList({ chatting, onChat, onToast }: Props) {
  const { list, loaded, error } = useConversations();
  const sessions = useChatSessions();
  const approvals = useApprovals();
  const finished = useFinished();
  const [all, setAll] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const renameBox = useRef<HTMLInputElement>(null);
  const active = sessions.list.find((s) => s.key === sessions.active);
  const visible = all ? list : list.slice(0, SHOWN);

  const rename = () => {
    if (!renaming) return;
    const c = list.find((x) => x.id === renaming.id);
    setRenaming(null);
    if (c) void renameChat(c, renaming.title, onToast);
  };
  // A menu gives focus back to its "..." as it closes, which would end the rename it just started.
  const keepRenameFocus = (e: Event) => { if (renameBox.current) { e.preventDefault(); renameBox.current.focus(); } };

  return (
    <section aria-label="Recent chats" className="scroll-thin mt-4 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      <h2 className="flex h-8 items-center px-2 text-xs font-medium text-muted-foreground">Recents</h2>
      {error && <p role="alert" className="mx-2 mb-1 text-xs text-destructive">Saved chats could not be loaded: {error}</p>}
      <ul className="flex flex-col gap-0.5">
        {visible.map((c) => {
          const slot = sessions.list.find((s) => s.chatId === c.id);
          const state = chatState(c.id, slot, approvals, finished);
          const on = chatting && (sessions.opening ? sessions.opening === c.id : active?.chatId === c.id);
          if (renaming?.id === c.id) return (
            <li key={c.id}><Input ref={renameBox} autoFocus aria-label="Chat name" maxLength={80} className="h-8 bg-background px-2 text-sm md:text-sm" value={renaming.title} onFocus={(e) => e.target.select()} onChange={(e) => setRenaming({ id: c.id, title: e.target.value })}
              onBlur={rename} onKeyDown={(e) => { if (e.key === "Enter") rename(); else if (e.key === "Escape") { e.stopPropagation(); setRenaming(null); } }} /></li>
          );
          return (
            <li key={c.id} className={cn("group/row relative flex min-h-8 items-center rounded-lg pointer-coarse:min-h-11", on ? "bg-selected" : "hover:bg-accent")}>
              <button type="button" onClick={() => onChat(c)} aria-current={on ? "page" : undefined} aria-description={c.repo || undefined} title={[c.title, c.repo, new Date(c.updatedAt).toLocaleString()].filter(Boolean).join("\n")}
                className={cn("flex min-h-[inherit] min-w-0 flex-1 items-start gap-2 self-stretch rounded-lg pl-2 pr-1 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60", state ? "py-1.5" : "items-center")}>
                {/* Only a chat that stands somewhere gets a ring and a second line; the rest stay plain titles. */}
                {state && <StateRing state={state.ring} className="mt-[3px]" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{c.title}</span>
                  {state && <span className="block truncate text-xs text-muted-foreground"><span className="sr-only">, </span>{state.line}</span>}
                </span>
                {sessions.opening === c.id && <Loader2Icon aria-hidden className="size-3.5 shrink-0 animate-spin self-center text-muted-foreground motion-reduce:animate-none" />}
              </button>
              {/* Shown on the selected row, on hover and on keyboard focus; always on a touch screen. */}
              <Menu label={`Actions for ${c.title}`} onCloseAutoFocus={keepRenameFocus} trigger={<MoreButton label={`More for ${c.title}`}
                className={cn("mr-0.5 opacity-0 focus-visible:opacity-100 group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100", on && "opacity-100")} />}>
                <MenuItem icon={PencilIcon} onSelect={() => setRenaming({ id: c.id, title: c.title })}>Rename</MenuItem>
                <MenuItem icon={Trash2Icon} danger onSelect={() => void removeChat(c, onToast)}>Delete</MenuItem>
              </Menu>
            </li>
          );
        })}
      </ul>
      {!list.length && <p className="px-2 py-1 text-[13px] text-muted-foreground">{loaded ? "No chats yet." : "Loading…"}</p>}
      {list.length > visible.length && <button type="button" onClick={() => setAll(true)} className="mt-0.5 h-8 rounded-lg px-2 text-[13px] text-muted-foreground hover:text-foreground pointer-coarse:h-11">Show {list.length - visible.length} more</button>}
    </section>
  );
}
