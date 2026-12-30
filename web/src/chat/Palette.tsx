import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CheckIcon, FolderGit2Icon, LockIcon, MessageSquareIcon, PlusIcon, SearchIcon, XIcon, type LucideIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { menuTrigger } from "@/components/menu";
import { cn } from "@/lib/utils";
import type { Account, Repo } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";
import { ago } from "@/lib/loop";
import { StateRing, type RingState } from "@/components/state-ring";
import { useConversations, type ConversationMeta } from "./conversations";
import { chatState } from "./ChatList";
import { useApprovals, useChatSessions, useFinished } from "./runtime";

const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const low = (s: string) => s.toLowerCase();
const RECENT = 5;
type Option = { key: string; group: string; icon: LucideIcon; label: string; note?: string; time?: string; ring?: RingState; state?: string; lock?: boolean; on?: boolean; run: () => void };
type Props = {
  mode: "chats" | "repos" | null; // search the saved chats, or choose a repository
  repo: string; repos: Repo[]; accounts: Account[]; loading: boolean;
  onClose: () => void; onRepo: (repo: string) => void; onChat: (c: ConversationMeta) => void;
  reposFooter?: ReactNode; // under the list of repositories
};

/* One small palette, used two ways: find a chat (by its title or its repository), and choose a repository, which is the
   only place a repository is chosen. Type, arrow keys, Enter. A full owner/name opens any repository. */
export function Palette({ mode, repo, repos, accounts, loading, onClose, onRepo, onChat, reposFooter }: Props) {
  const { list } = useConversations();
  const place = useWorkspace();
  const sessions = useChatSessions();
  const approvals = useApprovals();
  const finished = useFinished();
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const id = useId();
  const listbox = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  // Noted as it opens, before the search box takes focus. A menu item is gone by the time this closes; its menu's button is not.
  const was = useRef(false);
  if (!!mode !== was.current) {
    was.current = !!mode;
    const el = document.activeElement;
    if (mode) opener.current = el instanceof HTMLElement ? (el.closest('[role="menu"]') ? menuTrigger() : el) : null;
  }
  useEffect(() => { if (mode) { setQuery(""); setAt(0); } }, [mode]);
  const f = low(query.trim());
  const typed = mode === "repos" && REPO_RE.test(query.trim()) ? query.trim() : "";

  const options = useMemo(() => {
    const out: Option[] = [];
    if (mode === "chats") {
      for (const c of (f ? list.filter((c) => low(c.title).includes(f) || low(c.repo).includes(f)) : list).slice(0, 40))
      {
        // Each chat with where it stands and when it was last touched, so two with the same title can be told apart.
        const st = chatState(c.id, sessions.list.find((s) => s.chatId === c.id), approvals, finished);
        out.push({ key: c.id, group: f ? "Chats" : "Recent chats", icon: MessageSquareIcon, label: c.title, note: c.repo, time: ago(new Date(c.updatedAt).toISOString()), ring: st?.ring, state: st?.line.split(" · ")[0], run: () => onChat(c) });
      }
      return out;
    }
    const known = new Map(repos.map((r) => [low(r.name), r]));
    const row = (name: string, group: string): Option => ({ key: `${group}:${name}`, group, icon: FolderGit2Icon, label: known.get(low(name))?.name ?? name, lock: known.get(low(name))?.private, on: low(name) === low(repo), run: () => onRepo(known.get(low(name))?.name ?? name) });
    // Recent first: the repositories of the latest chats, then the ones cloned here.
    const recent = [...new Map([repo, ...list.map((c) => c.repo), ...(place.ws?.repos ?? []).map((l) => l.repo), ...(place.computer?.repos ?? []).map((l) => l.repo)].filter(Boolean).map((n) => [low(n), n])).values()];
    const hit = (name: string) => !f || low(name).includes(f);
    const first = f ? [] : recent.slice(0, RECENT);
    for (const name of first) out.push(row(name, "Recent"));
    const rest = [...repos.map((r) => r.name), ...recent.filter((n) => !known.has(low(n)))].filter((n) => hit(n) && !first.some((x) => low(x) === low(n)));
    const many = accounts.length > 1;
    const groupOf = (name: string) => (many ? known.get(low(name))?.account ?? "" : "");
    const order = [...accounts.map((a) => a.login), ""];
    rest.sort((a, b) => order.indexOf(groupOf(a)) - order.indexOf(groupOf(b)));
    for (const name of rest.slice(0, 300)) out.push(row(name, many ? (groupOf(name) ? `@${groupOf(name)}` : "Other") : f ? "Repositories" : "All repositories"));
    if (typed && !known.has(low(typed))) out.push({ key: `open:${typed}`, group: "Any repository", icon: PlusIcon, label: `Open ${typed}`, run: () => onRepo(typed) });
    return out;
  }, [mode, f, typed, list, repos, accounts, repo, place, onChat, onRepo, sessions, approvals, finished]);

  const pick = (o?: Option) => { if (!o) return; onClose(); o.run(); };
  const move = (to: number) => {
    const next = Math.max(0, Math.min(options.length - 1, to));
    setAt(next);
    listbox.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const cur = Math.min(at, options.length - 1);
  const active = options[cur];
  const title = mode === "repos" ? "Choose a repository" : "Search chats";

  return (
    <Dialog open={!!mode} onOpenChange={(o) => { if (!o) onClose(); }}>
      {/* Opened from a row or a menu item, not from a trigger of its own, so it hands focus back itself. */}
      <DialogContent showCloseButton={false} onCloseAutoFocus={(e) => { const el = opener.current; if (el?.isConnected) { e.preventDefault(); el.focus(); } }}
        className="top-[14%] flex max-h-[min(32rem,72vh)] translate-y-0 flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-xl">
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">Type to filter. Use the arrow keys and Enter to open one.</DialogDescription>
        <div className="flex shrink-0 items-center gap-2.5 border-b px-4">
          <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <input role="combobox" aria-expanded aria-controls={`${id}-list`} aria-activedescendant={active ? `${id}-${cur}` : undefined} aria-label={mode === "repos" ? "Find a repository" : "Find a chat"}
            autoFocus name="palette-search" autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" value={query} placeholder={mode === "repos" ? "Find a repository, or type owner/name" : "Search chats by title or repository"}
            onChange={(e) => { setQuery(e.target.value); setAt(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); move(cur + 1); }
              else if (e.key === "ArrowUp") { e.preventDefault(); move(cur - 1); }
              else if (e.key === "Enter") { e.preventDefault(); pick(active); }
            }}
            className="h-12 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground" />
          <button type="button" aria-label="Close" onClick={onClose} className="-mr-2 flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-11"><XIcon aria-hidden className="size-4" /></button>
        </div>
        <div ref={listbox} id={`${id}-list`} role="listbox" aria-label={title} className="scroll-thin min-h-0 flex-1 overflow-y-auto p-1.5">
          {options.map((o, i) => (
            <div key={o.key} role="presentation">
              {o.group !== options[i - 1]?.group && <div role="presentation" className="px-2.5 pb-1 pt-2 text-xs font-medium text-muted-foreground">{o.group}</div>}
              <div id={`${id}-${i}`} role="option" aria-selected={o === active} data-index={i} onPointerMove={() => { if (at !== i) setAt(i); }} onClick={() => pick(o)}
                className={cn("flex min-h-9 cursor-default items-center gap-3 rounded-lg px-2.5 text-sm pointer-coarse:min-h-11", o === active && "bg-accent")}>
                {o.ring ? <StateRing state={o.ring} className="size-4" /> : <o.icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
                <span className="min-w-0 truncate">{o.label}</span>
                {o.state && <span className="shrink-0 text-xs text-muted-foreground">{o.state}</span>}
                {o.lock && <LockIcon role="img" aria-label="Private" className="size-3 shrink-0 text-muted-foreground" />}
                {(o.note || o.time) && <span className="ml-auto flex min-w-0 shrink-[3] items-baseline gap-2.5 pl-3 text-xs text-muted-foreground"><span className={cn("min-w-0 truncate", o.time && "max-sm:hidden")}>{o.note}</span>{o.time && <span className="w-14 shrink-0 text-right tabular-nums">{o.time}</span>}</span>}
                {o.on && <CheckIcon role="img" aria-label="Current" className="ml-auto size-4 shrink-0 text-muted-foreground" />}
              </div>
            </div>
          ))}
          {!options.length && <p className="px-2.5 py-6 text-center text-[13px] text-muted-foreground">{loading ? "Loading repositories…" : mode === "repos" ? "Nothing found. Type a full owner/name to open any repository." : f ? "No chat matches that." : "No chats yet."}</p>}
        </div>
        {mode === "repos" && reposFooter}
      </DialogContent>
    </Dialog>
  );
}
