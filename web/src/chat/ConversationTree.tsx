import { useMemo, useState, type ReactNode } from "react";
import { ChevronRightIcon, CircleAlertIcon, DownloadIcon, FolderCheckIcon, Loader2Icon, LockIcon, PencilIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { UserAvatar } from "@/components/issue-bits";
import { cn } from "@/lib/utils";
import { api, errMsg, type Account, type Repo } from "@/lib/api";
import { linkedOf, refreshComputer, setWorkspace, useWorkspace, type Linked, type Workspace } from "@/lib/workspace";
import { deleteConversation, renameConversation, useConversations, type ConversationMeta } from "./conversations";
import { closeConversation, useApprovals, useChatSessions } from "./runtime";

const FOLDED = "gh-board:tree-folded";
const readFolded = (): string[] => { try { const v = JSON.parse(localStorage.getItem(FOLDED) ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
const SHOWN = 6; // conversations per repo before "Show more"
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const low = (s: string) => s.toLowerCase();

type Props = {
  repo: string; repos: Repo[]; loading: boolean; accounts: Account[]; chatting: boolean; connected: boolean;
  onRepo: (repo: string) => void; onChat: (c: ConversationMeta) => void; onNew: (repo: string) => void;
  onToast: (text: string, kind?: "error" | "info") => void;
};

/* The sidebar: GitHub account > repository > conversations. */
export function ConversationTree({ repo, repos, loading, accounts, chatting, connected, onRepo, onChat, onNew, onToast }: Props) {
  const { list, loaded, error } = useConversations();
  const sessions = useChatSessions();
  const approvals = useApprovals();
  const place = useWorkspace();
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState(() => new Set(readFolded()));
  const [more, setMore] = useState(() => new Set<string>());
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const f = low(query.trim());
  const typed = REPO_RE.test(query.trim()) ? query.trim() : "";

  const toggle = (key: string) => setFolded((old) => {
    const next = new Set(old);
    if (!next.delete(key)) next.add(key);
    try { localStorage.setItem(FOLDED, JSON.stringify([...next])); } catch { /* storage unavailable */ }
    return next;
  });

  const { groups, others } = useMemo(() => {
    const known = new Map(repos.map((r) => [low(r.name), r]));
    const names = new Map<string, string>(); // repos being worked on
    const add = (name: string) => { if (name) names.set(low(name), known.get(low(name))?.name ?? name); };
    for (const c of list) add(c.repo);
    for (const s of sessions.list) add(s.repo);
    for (const l of [...(place.ws?.repos ?? []), ...(place.computer?.repos ?? [])]) add(l.repo);
    add(repo);
    const chats = new Map<string, ConversationMeta[]>();
    for (const c of list) chats.set(low(c.repo), [...(chats.get(low(c.repo)) ?? []), c]);
    const by = new Map<string, { name: string; info?: Repo; chats: ConversationMeta[]; at: number }[]>();
    for (const [key, name] of names) {
      const mine = chats.get(key) ?? [];
      const hits = f && !key.includes(f) ? mine.filter((c) => low(c.title).includes(f)) : mine;
      if (f && !key.includes(f) && !hits.length) continue;
      const info = known.get(key);
      // While the list is loading, or for a repo opened by name, it belongs to the default account.
      const account = info?.account ?? (accounts.length === 1 || loading ? accounts.find((a) => a.default)?.login : undefined) ?? "";
      by.set(account, [...(by.get(account) ?? []), { name, info, chats: hits, at: mine[0]?.updatedAt ?? 0 }]);
    }
    const order = [...accounts.map((a) => a.login), ""];
    const groups = order.filter((login) => by.has(login) || (login && !f)).map((login) => ({
      login, account: accounts.find((a) => a.login === login), repos: (by.get(login) ?? []).sort((a, b) => b.at - a.at || a.name.localeCompare(b.name)),
    }));
    return { groups, others: repos.filter((r) => !names.has(low(r.name)) && (!f || low(r.name).includes(f))) };
  }, [repos, list, sessions, place, repo, accounts, loading, f]);

  const active = sessions.list.find((s) => s.key === sessions.active);
  const rename = async () => {
    if (!renaming) return;
    const { id, title } = renaming;
    setRenaming(null);
    if (!title.trim() || title.trim() === list.find((c) => c.id === id)?.title) return;
    try { await renameConversation(id, title); } catch (e) { onToast(`Could not rename: ${errMsg(e)}`, "error"); }
  };
  const remove = async (c: ConversationMeta) => {
    if (!window.confirm(`Delete the chat “${c.title}”? This cannot be undone.`)) return;
    try { await deleteConversation(c.id); closeConversation(c.id); } catch (e) { onToast(`Could not delete: ${errMsg(e)}`, "error"); }
  };
  const clone = async (l: Linked) => {
    if (l.big && !window.confirm(`${l.text}\n\nClone it anyway?`)) return;
    try {
      if (place.computer?.paired) { await api("/api/computer/clone", { repo: l.repo }); await refreshComputer(); }
      else setWorkspace(await api<Workspace>("/api/workspace/clone", { repo: l.repo, confirm: true }));
    } catch (e) { onToast(errMsg(e), "error"); }
  };
  const pick = (name: string) => { setQuery(""); setAdding(false); onRepo(name); };

  return (
    <>
      <div className="flex items-center gap-1.5 px-3 pb-2">
        <div className="relative min-w-0 flex-1">
          <SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Find a repository or chat" name="repo-search" type="search" autoComplete="off" data-1p-ignore data-lpignore="true" spellCheck={false}
            placeholder="Find repos and chats" className="h-8 bg-background pl-8 text-[13px] pointer-coarse:h-10 md:text-[13px]" value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && typed) pick(typed); else if (e.key === "Escape" && query) { e.stopPropagation(); setQuery(""); } }} />
        </div>
        <Button type="button" variant={adding ? "secondary" : "ghost"} size="icon-sm" className="size-8 shrink-0 pointer-coarse:size-10" data-tour="repos" aria-label="Add a repository" title="Add a repository" aria-expanded={adding} onClick={() => setAdding((v) => !v)}><PlusIcon /></Button>
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {(adding || f) && (
          <section aria-label="All repositories" className={cn("mb-3", !f && "rounded-lg border bg-background p-1")}>
            <h3 className="px-2 pb-1 pt-1.5 text-[11px] font-semibold text-muted-foreground">{f ? "Other repositories" : "Choose a repository to work on"}</h3>
            <div className={cn(!f && "scroll-thin max-h-72 overflow-y-auto")}>
              {loading && !repos.length && [70, 55, 80, 60].map((w, k) => <Skeleton key={k} className="m-2 h-4" style={{ width: `${w}%` }} />)}
              {others.slice(0, f ? 30 : 300).map((r) => (
                <button key={r.name} type="button" onClick={() => pick(r.name)} title={`${r.name} · ${r.role}${r.account ? ` · as @${r.account}` : ""}`}
                  className="flex min-h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-[13px] text-foreground/80 hover:bg-accent/60 hover:text-foreground pointer-coarse:min-h-11">
                  <span className="min-w-0 truncate"><span className="text-muted-foreground">{r.name.split("/")[0]}/</span>{r.name.split("/")[1]}</span>
                  {r.private && <LockIcon aria-label="Private" className="size-3 shrink-0 text-muted-foreground" />}
                </button>
              ))}
              {!others.length && !loading && !typed && <p className="px-2 py-1.5 text-xs text-muted-foreground">{f ? "None. Type a full owner/name to open any repository." : "Every repository you can open is already below."}</p>}
              {typed && !repos.some((r) => low(r.name) === low(typed)) && <button type="button" onClick={() => pick(typed)} className="min-h-7 w-full rounded-md px-2 text-left text-[13px] text-brand hover:bg-accent/60 pointer-coarse:min-h-11">Open {typed}</button>}
            </div>
          </section>
        )}

        {error && <p role="alert" className="mx-1 mb-2 text-xs text-destructive">Saved chats could not be loaded: {error}</p>}
        {groups.map(({ login, account, repos: mine }) => {
          const key = `@${login}`; const open = !!f || !folded.has(key);
          return (
            <section key={key} aria-label={login ? `@${login}` : "Other"} className="mb-2">
              <button type="button" aria-expanded={open} onClick={() => toggle(key)} className="flex min-h-7 w-full items-center gap-1.5 rounded-md px-1 text-left text-xs font-semibold text-muted-foreground hover:text-foreground pointer-coarse:min-h-11">
                <Chevron open={open} />
                {login ? <UserAvatar login={login} src={account?.avatar || undefined} size={16} className="ring-0" /> : null}
                <span className="min-w-0 truncate">{login || (connected ? "Not in your accounts" : "Disconnected")}</span>
                {account?.status === "attention" && <CircleAlertIcon role="img" aria-label="This account needs attention" className="size-3.5 shrink-0 text-amber-500" />}
              </button>
              {open && mine.map((r) => {
                const rkey = low(r.name); const ropen = !!f || !folded.has(rkey);
                const here = low(repo) === rkey;
                const all = more.has(rkey) || !!f; const visible = all ? r.chats : r.chats.slice(0, SHOWN);
                const link = linkedOf(place, r.name);
                return (
                  <div key={rkey} role="group" aria-label={r.name}>
                    <div className={cn("group/repo flex items-center rounded-md", here && !chatting ? "bg-accent" : "hover:bg-accent/60")}>
                      <button type="button" aria-expanded={ropen} aria-label={`${ropen ? "Fold" : "Unfold"} ${r.name}`} onClick={() => toggle(rkey)} className="flex size-7 shrink-0 items-center justify-center text-muted-foreground pointer-coarse:size-11"><Chevron open={ropen} /></button>
                      <button type="button" onClick={() => onRepo(r.name)} aria-current={here ? "true" : undefined} title={link?.path ? `${r.name}\n${link.path}` : r.name}
                        className={cn("flex min-h-7 min-w-0 flex-1 items-center gap-1.5 text-left text-[13px] pointer-coarse:min-h-11 pointer-coarse:text-[15px]", here ? "font-semibold" : "font-medium text-foreground/85")}>
                        <span className="min-w-0 truncate">{r.name.split("/")[1]}</span>
                        <span className="min-w-0 shrink-[3] truncate text-[11px] font-normal text-muted-foreground">{r.name.split("/")[0]}</span>
                      </button>
                      <CloneMark link={link} onClone={clone} />
                      <button type="button" data-tour="sessions" aria-label={`New chat in ${r.name}`} title="New chat" onClick={() => onNew(r.name)}
                        className="mr-0.5 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground pointer-coarse:size-11"><PlusIcon aria-hidden className="size-3.5" /></button>
                    </div>
                    {ropen && (
                      <ul className="ml-3.5 border-l pl-1.5">
                        {visible.map((c) => {
                          const slot = sessions.list.find((s) => s.chatId === c.id);
                          const waiting = !!slot?.running && [...slot.calls].some((id) => approvals.get(id)?.state === "pending");
                          const status = waiting ? "needs approval" : slot?.running ? "running" : "";
                          const on = chatting && (sessions.opening ? sessions.opening === c.id : active?.chatId === c.id);
                          if (renaming?.id === c.id) return (
                            <li key={c.id}><Input autoFocus aria-label="Chat name" maxLength={80} className="my-0.5 h-7 bg-background text-[13px] md:text-[13px]" value={renaming.title} onFocus={(e) => e.target.select()} onChange={(e) => setRenaming({ id: c.id, title: e.target.value })}
                              onBlur={() => void rename()} onKeyDown={(e) => { if (e.key === "Enter") void rename(); else if (e.key === "Escape") { e.stopPropagation(); setRenaming(null); } }} /></li>
                          );
                          return (
                            <li key={c.id} className={cn("group/chat flex items-center rounded-md", on ? "bg-accent" : "hover:bg-accent/60")}>
                              <button type="button" onClick={() => onChat(c)} aria-current={on ? "page" : undefined} title={`${c.title}\n${new Date(c.updatedAt).toLocaleString()}`}
                                className={cn("flex min-h-7 min-w-0 flex-1 items-center gap-1.5 px-2 text-left text-[13px] pointer-coarse:min-h-11", on ? "text-foreground" : "text-foreground/75")}>
                                {sessions.opening === c.id ? <Loader2Icon aria-hidden className="size-3 shrink-0 animate-spin" /> : status && <span aria-hidden className={cn("size-2 shrink-0 rounded-full", waiting ? "bg-amber-500" : "animate-pulse bg-brand motion-reduce:animate-none")} />}
                                <span className="min-w-0 truncate">{c.title}</span>
                                {status && <span className="sr-only">, {status}</span>}
                              </button>
                              <span className="hidden shrink-0 pr-0.5 group-focus-within/chat:flex group-hover/chat:flex pointer-coarse:flex">
                                <RowButton label={`Rename ${c.title}`} onClick={() => setRenaming({ id: c.id, title: c.title })}><PencilIcon aria-hidden className="size-3" /></RowButton>
                                <RowButton label={`Delete ${c.title}`} onClick={() => void remove(c)}><Trash2Icon aria-hidden className="size-3" /></RowButton>
                              </span>
                            </li>
                          );
                        })}
                        {!r.chats.length && <li className="px-2 py-1 text-xs text-muted-foreground">{loaded ? "No chats yet" : "Loading…"}</li>}
                        {r.chats.length > visible.length && <li><button type="button" onClick={() => setMore((m) => new Set(m).add(rkey))} className="min-h-7 px-2 text-xs text-muted-foreground hover:text-foreground pointer-coarse:min-h-11">Show {r.chats.length - visible.length} more</button></li>}
                      </ul>
                    )}
                  </div>
                );
              })}
              {open && !mine.length && <p className="px-2 py-1 pl-7 text-xs text-muted-foreground">No repositories yet. Add one with +.</p>}
            </section>
          );
        })}
      </div>
    </>
  );
}

const Chevron = ({ open }: { open: boolean }) => <ChevronRightIcon aria-hidden className={cn("size-3.5 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-90")} />;
const RowButton = ({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) => (
  <button type="button" aria-label={label} title={label} onClick={onClick} className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground pointer-coarse:size-10">{children}</button>
);

/* Whether the repo is cloned, with a button where there is something to do. */
function CloneMark({ link, onClone }: { link?: Linked; onClone: (l: Linked) => void }) {
  if (!link) return null;
  if (link.state === "linked") return <FolderCheckIcon role="img" aria-label={`Cloned to ${link.path}`} className="mx-1 size-3.5 shrink-0 text-muted-foreground/70" />;
  if (link.state === "cloning") return <span role="status" title={link.text} className="mx-1 shrink-0"><Loader2Icon aria-hidden className="size-3.5 animate-spin text-brand" /><span className="sr-only">{link.text}</span></span>;
  if (link.state === "missing") return <span title={`Folder not found: ${link.path}`} className="mx-1 shrink-0"><CircleAlertIcon role="img" aria-label="The linked folder is missing" className="size-3.5 text-amber-500" /></span>;
  return <button type="button" onClick={() => onClone(link)} title={`${link.text}\nClick to clone.`} aria-label={`Not cloned: ${link.text}. Clone now`} className="mx-0.5 flex size-6 shrink-0 items-center justify-center rounded text-amber-600 hover:bg-background dark:text-amber-400 pointer-coarse:size-10"><DownloadIcon aria-hidden className="size-3.5" /></button>;
}
