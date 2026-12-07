import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes } from "react";
import { ChevronDownIcon, CircleAlertIcon, CircleHelpIcon, FileCode2Icon, FolderGit2Icon, InboxIcon, KanbanIcon, ListTreeIcon, LockIcon, LogOutIcon, MessageSquareIcon, PlusIcon, RefreshCwIcon, SearchIcon, SettingsIcon, ShieldCheckIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState, GithubIcon, UserAvatar } from "@/components/issue-bits";
import { Toaster, useToasts } from "@/components/toasts";
import { useResizable } from "@/hooks/use-resizable";
import { cn } from "@/lib/utils";
import { api, errMsg, q, type Auth, type BoardData, type Label, type Meta, type Milestone, type Repo, type RepoAccount } from "@/lib/api";
import { AuthDialog } from "./AuthDialog";
import { IssueDialog, type IssueTarget } from "./IssueDialog";
import { SettingsDialog } from "./SettingsDialog";
import { ChatWelcome } from "./chat/Analyze";
import { ChatControlsContext, ComposerFooter, ComposerModel, ComposerModes, useChatCommand } from "./chat/ComposerControls";
import { SignInDialog, type SignInRequest } from "./chat/SignInDialog";
import { OPENROUTER, takeOpenRouterCallback } from "./chat/login";
import { refreshProviders } from "./settings/providers";
import { ChatRuntimeProvider, activateSession, chatCtx, setChatRepo, useChatSessions } from "./chat/runtime";
import { SessionBar } from "./chat/SessionBar";
import { AgentsBar } from "./loop/AgentsBar";
import { Tour, tourDone } from "./Tour";
import { Thread } from "./chat/thread";
import { ToolCard } from "./chat/ToolCard";
import { ToolGroup } from "./chat/ToolGroup";
import { useLoop } from "@/lib/loop";
import { Notice } from "./loop/bits";
import { RunPanel } from "./loop/RunPanel";
import { Board, BoardSkeleton } from "./views/Board";
import { Inbox } from "./views/Inbox";
import { LoopBoard } from "./views/LoopBoard";
import { RepoReadiness } from "./views/RepoReadiness";
import { Code } from "./views/Code";
import { Hierarchy, HierarchySkeleton } from "./views/Hierarchy";

type View = "board" | "tree" | "code" | "inbox" | "repo" | "chat";
type BoardMode = "auto" | "loop" | "classic";
/* The phone's bottom bar; wider screens use the tabs in the header. */
const PHONE_VIEWS = [
  { id: "board", label: "Board", icon: KanbanIcon }, { id: "chat", label: "Chat", icon: MessageSquareIcon }, { id: "inbox", label: "Inbox", icon: InboxIcon },
  { id: "tree", label: "Tree", icon: ListTreeIcon }, { id: "code", label: "Code", icon: FileCode2Icon }, { id: "repo", label: "Repo", icon: ShieldCheckIcon },
] as const;
/* A touch screen should not open its keyboard just because the chat is on screen. */
const TOUCH = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const THREAD_COMPONENTS = { ToolFallback: ToolCard, ToolGroup, Welcome: ChatWelcome, ComposerExtra: ComposerModes, ComposerEnd: ComposerModel, ComposerFooter, useComposerCommand: useChatCommand };
const EMPTY: BoardData = { columns: [], prefix: "status:", issues: [] };

const stored = (key: string) => { try { return localStorage.getItem(key) ?? ""; } catch { return ""; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* storage unavailable */ } };

/* Put text in the chat composer without depending on a specific assistant-ui runtime API. */
function prefillChat(text: string) {
  const el = document.querySelector<HTMLTextAreaElement>("#chat [data-active-session] textarea");
  if (!el) return;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.focus();
}

function Splitter(props: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      className={cn(
        "group/split relative z-10 hidden w-px shrink-0 cursor-col-resize touch-none bg-border outline-none md:block",
        "after:absolute after:inset-y-0 after:-left-px after:w-[3px] after:bg-brand after:opacity-0 after:transition-opacity",
        "hover:after:opacity-100 focus-visible:after:opacity-100 data-[dragging]:after:opacity-100",
      )}
    >
      {/* Wider invisible hit area so the 1px line is easy to grab. */}
      <span aria-hidden className="absolute inset-y-0 -left-1.5 -right-1.5" />
    </div>
  );
}

export default function App() {
  const [auth, setAuth] = useState<Auth>({ connected: false });
  const [booted, setBooted] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [signIn, setSignIn] = useState<SignInRequest | null>(null);
  const [pickingRepo, setPickingRepo] = useState(false); // the full-screen repository list on phones
  const [repos, setRepos] = useState<Repo[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [repoQuery, setRepoQuery] = useState("");
  const [acctFilter, setAcctFilter] = useState("");
  const [actor, setActor] = useState<RepoAccount | null>(null);
  const [repo, setRepo] = useState(() => stored("repo"));
  const [data, setData] = useState<BoardData>(EMPTY);
  const [loadedRepo, setLoadedRepo] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [labels, setLabels] = useState<Label[]>([]);
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [assignees, setAssignees] = useState<string[]>([]);
  const [view, setView] = useState<View>("board");
  const [filter, setFilter] = useState("");
  const [target, setTarget] = useState<IssueTarget | null>(null);
  const [autoApprove, setAutoApprove] = useState(false);
  const [boardMode, setBoardMode] = useState<BoardMode>(() => (stored("gh-board:board-mode") as BoardMode) || "auto");
  const [inboxSel, setInboxSel] = useState("");
  const loop = useLoop(repo, !!auth.connected);
  const { toasts, push: toast, dismiss } = useToasts();
  const filterRef = useRef<HTMLInputElement>(null);
  const latestLoad = useRef(0);

  const nav = useResizable({ storageKey: "gh-board:nav-width", defaultWidth: 240, min: 180, max: 420, side: "left", label: "Resize repository list" });
  const chatPane = useResizable({ storageKey: "gh-board:chat-width", defaultWidth: 400, min: 300, max: 720, side: "right", label: "Resize Claude chat" });

  const load = useCallback(async (name: string) => {
    if (!name) return;
    const ticket = ++latestLoad.current;
    setLoading(true); setLoadError("");
    try {
      const r = q(name);
      const [d, ls, ms, as] = await Promise.all([
        api<BoardData>(`/api/issues?repo=${r}`),
        api<Label[]>(`/api/labels?repo=${r}`).catch(() => []),
        api<Milestone[]>(`/api/milestones?repo=${r}`).catch(() => []),
        api<string[]>(`/api/assignees?repo=${r}`).catch(() => []),
      ]);
      if (ticket !== latestLoad.current) return;
      setData(d); setLabels(ls); setMilestones(ms); setAssignees(as); setLoadedRepo(name);
    } catch (e) {
      if (ticket !== latestLoad.current) return;
      setLoadError(errMsg(e));
    }
    setLoading(false);
  }, []);

  const boot = useCallback(async () => {
    const a = await api<Auth>("/api/auth/status").catch((e) => ({ connected: false, error: errMsg(e) }) as Auth);
    setAuth(a); setBooted(true);
    if (!a.connected) { setRepos([]); setAuthOpen(true); return; }
    setReposLoading(true);
    setRepos((await api<Repo[]>("/api/repos").catch(() => [])).filter((r) => r.issues));
    setReposLoading(false);
    // Listing repos is what reveals a revoked token, so pick up each account's fresh status afterwards.
    if ((a.accounts?.length ?? 0) > 1) { const again = await api<Auth>("/api/auth/status").catch(() => null); if (again?.connected) setAuth(again); }
    void load(stored("repo"));
  }, [load]);
  useEffect(() => { void boot(); }, [boot]);
  const refreshAuth = useCallback(async () => { const a = await api<Auth>("/api/auth/status").catch(() => null); if (a) setAuth(a); }, []);

  // Which connected account this repo's reads and writes go through (shown as "as @login" wherever writes happen).
  const accounts = useMemo(() => auth.accounts ?? [], [auth.accounts]);
  const accountKey = accounts.map((a) => `${a.login}:${a.status}:${a.default}`).join(",");
  useEffect(() => {
    if (!repo || !auth.connected) { setActor(null); return; }
    let live = true;
    api<RepoAccount>(`/api/repo/account?repo=${q(repo)}`).then((a) => { if (live) setActor(a); }).catch(() => { if (live) setActor(null); });
    return () => { live = false; };
  }, [repo, auth.connected, accountKey]);
  const changeActor = async (login: string) => {
    try {
      setActor(await api<RepoAccount>("/api/repo/account", { repo, login }));
      setRepos((rs) => rs.map((r) => (r.name.toLowerCase() === repo.toLowerCase() ? { ...r, account: login, role: r.accounts?.find((a) => a.login === login)?.role ?? r.role } : r)));
      toast(`${repo} now uses @${login}`);
      void load(repo);
    } catch (e) { toast(`Could not switch account: ${errMsg(e)}`, "error"); }
  };
  const changeClaudeModel = async (model: string) => {
    try {
      await api("/api/settings/claude", { model });
      await refreshAuth();
    } catch (e) { toast(`Could not change the model: ${errMsg(e)}`, "error"); }
  };
  useEffect(() => { if (acctFilter &&!accounts.some((a) => a.login === acctFilter)) setAcctFilter(""); }, [accounts, acctFilter]);

  // Coming back from OpenRouter: finish the sign-in and say how it went.
  useEffect(() => {
    const finish = takeOpenRouterCallback();
    if (!finish) return;
    finish().then(
      async () => { await refreshProviders(); setSignIn({ target: OPENROUTER, note: "Signed in to OpenRouter." }); },
      (e) => setSignIn({ target: OPENROUTER, error: errMsg(e) }),
    );
  }, []);

  // Keep the chat in sync with what the board is showing.
  const chats = useChatSessions();
  const [tour, setTour] = useState(() => !tourDone());
  useEffect(() => { setChatRepo(repo); chatCtx.autoApprove = autoApprove; chatCtx.onDone = () => { void load(repo); void loop.reloadData(true); }; }, [repo, autoApprove, load, loop.reloadData]);

  const pickRepo = (name: string) => { setPickingRepo(false); store("repo", name); setRepo(name); setFilter(""); setInboxSel(""); void load(name); };
  // A chat session keeps its repo, so showing one brings the board to it.
  const showSession = (key: number) => {
    const next = chats.list.find((s) => s.key === key);
    activateSession(key);
    if (next?.repo && next.repo !== repo) pickRepo(next.repo);
  };
  // The Loop board is the default wherever the delivery loop has tasks; the classic status:<Column> board stays one click away.
  const loopMode = boardMode === "loop" || (boardMode === "auto" && (loop.data?.cards.length ?? 0) > 0);
  const pickBoard = (m: "loop" | "classic") => { store("gh-board:board-mode", m); setBoardMode(m); };
  const review = (pr: number) => { setInboxSel(`pr-${pr}`); setView("inbox"); };
  const refresh = () => { void load(repo); void loop.refresh(); };
  const newIssue = useCallback((extra: Partial<IssueTarget> = {}) => {
    if (repo) setTarget({ number: null, ...extra });
    else toast("Pick a repository first.", "error");
  }, [repo, toast]);
  const move = async (number: number, column: string) => {
    const issue = data.issues.find((i) => i.number === number);
    if (!issue || issue.column === column) return;
    const prev = issue.column;
    const put = (col: string) => setData((d) => ({ ...d, issues: d.issues.map((i) => (i.number === number ? { ...i, column: col } : i)) }));
    put(column);
    try { await api("/api/move", { repo, number, column }); toast(`#${number} moved to ${column}`); }
    catch (e) { put(prev); toast(`Move failed: ${errMsg(e)}`, "error"); }
  };

  // Shortcuts: / filter, n new issue, r refresh, 1-3 switch view. Ignored while typing or when a dialog is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key === "/") { e.preventDefault(); setView((v) => (v === "tree" ? v : "board")); requestAnimationFrame(() => { filterRef.current?.focus(); filterRef.current?.select(); }); }
      else if (e.key === "n") { e.preventDefault(); newIssue(); }
      else if (e.key === "r") { e.preventDefault(); void load(repo); void loop.refresh(); }
      else if (e.key === "1") setView("board");
      else if (e.key === "2") setView("tree");
      else if (e.key === "3") setView("code");
      else if (e.key === "4") setView("inbox");
      else if (e.key === "5") setView("repo");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newIssue, load, repo, loop.refresh]);

  const current = loadedRepo === repo ? data : EMPTY;
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return current.issues;
    return current.issues.filter((i) => `${i.title} ${i.labels.join(" ")} ${i.assignees.map((a) => `@${a}`).join(" ")} #${i.number} ${i.milestone?.title ?? ""}`.toLowerCase().includes(f));
  }, [current.issues, filter]);
  const filtered = !!filter.trim();
  const groups = useMemo(() => {
    const f = repoQuery.trim().toLowerCase();
    const by = new Map<string, Repo[]>();
    for (const r of repos) {
      if (f && !r.name.toLowerCase().includes(f)) continue;
      if (acctFilter && !(r.accounts ?? []).some((a) => a.login === acctFilter)) continue;
      const owner = r.name.split("/")[0];
      by.set(owner, [...(by.get(owner) ?? []), r]);
    }
    return [...by.entries()];
  }, [repos, repoQuery, acctFilter]);
  const multi = accounts.length > 1;
  const attention = accounts.filter((a) => a.status === "attention");
  const avatarOf = (login?: string) => accounts.find((a) => a.login === login)?.avatar || undefined;
  const meta: Meta = { columns: current.columns, prefix: current.prefix, labels, milestones, assignees };
  const chat = view === "chat";
  const firstLoad = !!repo && loadedRepo !== repo && !loadError;
  const [owner, name] = repo.includes("/") ? repo.split("/") : ["", repo];
  const typedRepo = REPO_RE.test(repoQuery.trim()) ? repoQuery.trim() : "";
  const askChat = (text: string) => { setView((v) => (window.matchMedia("(max-width: 767px)").matches ? "chat" : v)); setTimeout(() => prefillChat(text), 50); };

  const body = () => {
    if (!booted) return view === "tree" ? <HierarchySkeleton /> : <BoardSkeleton columns={[]} />;
    if (!auth.connected) return (
      <EmptyState icon={<GithubIcon />} title="Connect your GitHub account" action={<Button className="bg-brand text-brand-foreground hover:bg-brand/90" onClick={() => setAuthOpen(true)}>Connect GitHub</Button>}>
        gh-board shows the issues of any repository you can access as a Kanban board. {auth.error}
      </EmptyState>
    );
    if (!repo) return <EmptyState icon={<FolderGit2Icon />} title="Pick a repository" action={<Button variant="outline" className="md:hidden" onClick={() => setPickingRepo(true)}>Choose repository</Button>}>Choose one from the list, or type <span className="font-mono">owner/name</span> in the search box and press Enter.</EmptyState>;
    if (view === "repo") return <RepoReadiness repo={repo} loop={loop} onAsk={askChat} onOpenSettings={() => setSettingsOpen(true)} onToast={toast} />;
    if (view === "inbox") {
      if (!loop.data) return loop.error ? <EmptyState icon={<CircleAlertIcon />} title="Could not load the inbox" action={<Button variant="outline" onClick={refresh}><RefreshCwIcon />Try again</Button>}>{loop.error}</EmptyState> : <HierarchySkeleton />;
      return <Inbox repo={repo} data={loop.data} readOnly={auth.readOnly} selected={inboxSel} onSelect={setInboxSel} onOpenIssue={(n) => setTarget({ number: n })} onDone={(m) => { toast(m); refresh(); }} />;
    }
    if (view === "code") return <Code repo={repo} onNewIssue={(f) => setTarget({ number: null, title: `Change in ${f.path}`, body: `File: \`${f.path}\`\n${f.url}\n\n` })} onAsk={(f) => askChat(`Read ${f.path} and `)} />;
    if (loadError && loadedRepo !== repo) return (
      <EmptyState icon={<CircleAlertIcon />} title={`Could not load ${repo}`} action={<Button variant="outline" onClick={() => void load(repo)}><RefreshCwIcon />Try again</Button>}>{loadError}</EmptyState>
    );
    if (firstLoad) return view === "tree" ? <HierarchySkeleton /> : <BoardSkeleton columns={data.columns} />;
    if (view === "tree") return <Hierarchy prefix={current.prefix} issues={shown} filtered={filtered} onOpen={(n) => setTarget({ number: n })} onAddSub={(p) => setTarget({ number: null, parent: p })} />;
    if (loopMode) return (
      <div className="flex h-full min-h-0 flex-col">
        {!auth.member && <RunPanel repo={repo} loop={loop} onToast={toast} />}
        {loop.error && !loop.data && <div className="px-3 md:px-5"><Notice kind="bad">Could not load the loop state: {loop.error}</Notice></div>}
        <div className="min-h-0 flex-1">{loop.data ? <LoopBoard data={loop.data} filter={filter} onOpen={(n) => setTarget({ number: n })} onReview={review} onAsk={askChat} /> : !loop.error && <BoardSkeleton columns={["Blocked", "Ready", "Claimed", "In review", "Approved"]} />}</div>
      </div>
    );
    return <Board columns={current.columns} prefix={current.prefix} issues={shown} filtered={filtered} onOpen={(n) => setTarget({ number: n })} onMove={move} onNew={(column) => newIssue({ column })} />;
  };

  return (
    <>
      <div className="flex h-dvh flex-col bg-background" style={{ "--nav-w": `${nav.width}px`, "--chat-w": `${chatPane.width}px` } as CSSProperties}>
        <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b bg-card px-3 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))] md:px-4">
          <div className="hidden items-center gap-2 text-[15px] font-semibold tracking-[-0.01em] md:flex">
            <span className="flex size-6 items-center justify-center rounded-md bg-brand text-brand-foreground"><KanbanIcon aria-hidden className="size-4" /></span>
            gh-board
          </div>
          <button type="button" data-tour="repos" aria-haspopup="dialog" aria-expanded={pickingRepo} onClick={() => setPickingRepo(true)} className="flex min-h-10 min-w-0 flex-1 items-center gap-2 text-left text-[15px] font-semibold md:hidden">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-brand text-brand-foreground"><KanbanIcon aria-hidden className="size-4" /></span>
            <span className="min-w-0 truncate">{repo ? name : "Choose repository"}</span>
            <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </button>
          <Tabs value={view} onValueChange={(v) => setView(v as View)} className="hidden md:flex">
            <TabsList className="h-8 w-full md:w-auto">
              <TabsTrigger value="board" className="px-2 text-[13px] sm:px-3">Board</TabsTrigger>
              <TabsTrigger value="tree" className="px-2 text-[13px] sm:px-3">Hierarchy</TabsTrigger>
              <TabsTrigger value="code" className="px-2 text-[13px] sm:px-3">Code</TabsTrigger>
              <TabsTrigger value="inbox" data-tour="inbox" className="gap-1.5 px-2 text-[13px] sm:px-3">Inbox{(loop.data?.inbox.length ?? 0) > 0 && <span className="rounded-full bg-brand px-1.5 text-[10.5px] font-semibold leading-4 text-brand-foreground tabular-nums">{loop.data!.inbox.length}</span>}</TabsTrigger>
              <TabsTrigger value="repo" className="px-2 text-[13px] sm:px-3">Repo</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="ml-auto flex items-center gap-1">
            <Button variant="ghost" size="sm" className="h-8 gap-2 px-2" data-tour="account" onClick={() => setAuthOpen(true)}
              aria-label={!auth.connected ? "Connect GitHub" : multi ? `GitHub accounts: ${accounts.map((a) => a.login).join(", ")}${attention.length ? `. ${attention.length} need attention` : ""}` : `GitHub account: ${auth.login}`}>
              {auth.connected && auth.login ? (
                multi ? (
                  <>
                    <span className="flex items-center -space-x-1.5">
                      {accounts.slice(0, 3).map((a) => <UserAvatar key={a.login} login={a.login} src={a.avatar || undefined} size={22} className="ring-2 ring-card" />)}
                    </span>
                    <span className="hidden text-[13px] md:inline">{accounts.length} accounts</span>
                  </>
                ) : <><UserAvatar login={auth.login} src={auth.avatar} size={22} className="ring-0" /><span className="hidden text-[13px] md:inline">{auth.login}</span></>
              ) : <><GithubIcon />Connect GitHub</>}
              {attention.length > 0 && <span aria-hidden title="An account needs attention" className="size-2 rounded-full bg-amber-500" />}
            </Button>
            {auth.signedIn && (
              <Button variant="ghost" size="sm" className="h-8 gap-1.5 px-2" title={auth.me ? `Signed in as ${auth.me}. Sign out` : "Sign out"} aria-label="Sign out"
                onClick={() => { void api("/api/session/logout", {}).then(() => window.location.assign("/")).catch((e) => toast(errMsg(e), "error")); }}>
                <LogOutIcon /><span className="hidden text-[13px] md:inline">Sign out</span>
              </Button>
            )}
            <Button variant="ghost" size="icon-sm" className="size-8" aria-label="Walkthrough" title="Walkthrough" onClick={() => setTour(true)}><CircleHelpIcon /></Button>
            <Button variant="ghost" size="icon-sm" className="size-8" aria-label="Settings" title="Settings" data-tour="settings" onClick={() => setSettingsOpen(true)}><SettingsIcon /></Button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <nav aria-label="Repositories" data-tour="repos" onKeyDown={(e) => { if (e.key === "Escape") setPickingRepo(false); }}
            className={cn("shrink-0 flex-col bg-sidebar md:static md:z-auto md:flex md:w-[min(var(--nav-w),32vw)] md:p-0", pickingRepo ? "fixed inset-0 z-40 flex pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]" : "hidden")}>
            <div className="flex items-center justify-between px-3 pt-2 md:hidden">
              <h2 className="text-base font-semibold">Repositories</h2>
              <Button variant="ghost" size="icon-sm" aria-label="Close repository list" onClick={() => setPickingRepo(false)}><XIcon /></Button>
            </div>
            <div className="p-3 pb-2">
              <div className="relative">
                <SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input aria-label="Find repository" name="repo-search" type="search" autoComplete="off" data-1p-ignore data-lpignore="true" spellCheck={false}
                  placeholder="Find or type owner/name" className="h-8 bg-background pl-8 text-[13px] md:text-[13px]" value={repoQuery} onChange={(e) => setRepoQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && typedRepo) { pickRepo(typedRepo); setRepoQuery(""); } else if (e.key === "Escape") setRepoQuery(""); }} />
              </div>
              {multi && (
                <select aria-label="Filter repositories by account" value={acctFilter} onChange={(e) => setAcctFilter(e.target.value)}
                  className="mt-2 h-7 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground/80 shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30">
                  <option value="">All accounts</option>
                  {accounts.map((a) => <option key={a.login} value={a.login}>@{a.login}</option>)}
                </select>
              )}
            </div>
            <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3">
              {reposLoading && repos.length === 0 && (
                <div className="flex flex-col gap-2.5 px-2 pt-2" aria-busy="true" aria-label="Loading repositories">
                  {[70, 55, 80, 60, 75, 50, 65].map((w, k) => <Skeleton key={k} className="h-4" style={{ width: `${w}%` }} />)}
                </div>
              )}
              {groups.map(([o, list]) => (
                <div key={o} className="mb-2" role="group" aria-label={o}>
                  <div className="truncate px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{o}</div>
                  {list.map((r) => {
                    const selected = r.name === repo;
                    return (
                      <button key={r.name} type="button" onClick={() => pickRepo(r.name)} aria-current={selected ? "page" : undefined} title={`${r.name} · ${r.role}${r.private ? " · private" : ""}${multi && r.account ? ` · as @${r.account}${(r.accounts?.length ?? 0) > 1 ? ` (also: ${r.accounts!.filter((a) => a.login !== r.account).map((a) => `@${a.login}`).join(", ")})` : ""}` : ""}`}
                        className={cn(
                          "relative flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 py-[5px] text-left text-[15px] transition-colors md:min-h-0 md:text-[13px]",
                          selected ? "bg-accent font-medium text-foreground" : "text-foreground/80 hover:bg-accent/60 hover:text-foreground",
                        )}>
                        {selected && <span aria-hidden className="absolute inset-y-1.5 -left-2 w-[3px] rounded-r bg-brand" />}
                        <span className="min-w-0 truncate">{r.name.slice(o.length + 1)}</span>
                        {r.private && <LockIcon aria-label="Private" className="size-3 shrink-0 text-muted-foreground" />}
                        {r.role !== "admin" && <span className="ml-auto shrink-0 rounded border px-1 text-[10px] leading-4 text-muted-foreground">{r.role}</span>}
                        {multi && r.account && <UserAvatar login={r.account} src={avatarOf(r.account)} size={14} className={cn("ring-0", r.role === "admin" && "ml-auto")} />}
                      </button>
                    );
                  })}
                </div>
              ))}
              {auth.connected && !reposLoading && groups.length === 0 && (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">
                  {typedRepo ? <>Press <kbd>Enter</kbd> to open <span className="font-mono text-foreground">{typedRepo}</span>.</> : repoQuery ? "No match. Type a full owner/name to open any repository." : "No repositories with issues found."}
                </p>
              )}
            </div>
          </nav>
          <Splitter {...nav.handleProps} />

          <main className={cn("min-h-0 min-w-0 flex-1 flex-col", chat ? "hidden md:flex" : "flex")}>
            <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2.5 md:px-5 md:py-3">
              <div className="hidden min-w-0 flex-1 basis-0 items-baseline gap-2 md:flex">
                <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em]">
                  {repo ? <>{owner && <span className="hidden font-normal text-muted-foreground sm:inline">{owner} / </span>}{name}</> : "No repository"}
                </h1>
                {repo && loadedRepo === repo && (view === "board" || view === "tree") && (
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{filtered ? `${shown.length} of ${current.issues.length}` : current.issues.length} issue{current.issues.length === 1 ? "" : "s"}</span>
                )}
              </div>
              {view === "board" && repo && (
                <div role="group" aria-label="Board type" data-tour="boardtype" className="flex h-8 items-center rounded-md border bg-muted p-0.5 text-[12.5px] pointer-coarse:h-10">
                  {(["loop", "classic"] as const).map((m) => (
                    <button key={m} type="button" aria-pressed={(m === "loop") === loopMode} onClick={() => pickBoard(m)} title={m === "loop" ? "The delivery loop's own states. The loop moves the cards." : "Your status:<Column> board. You move the cards."}
                      className={cn("h-full rounded px-2.5 font-medium transition-colors pointer-coarse:min-w-14", (m === "loop") === loopMode ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}>
                      {m === "loop" ? "Loop" : "Classic"}
                    </button>
                  ))}
                </div>
              )}
              {(view === "board" || view === "tree") && (
                <div className="relative order-last w-full md:order-none md:w-64">
                  <SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input ref={filterRef} aria-label="Filter issues" aria-keyshortcuts="/" name="issue-filter" autoComplete="off" spellCheck={false} placeholder="Filter by title, label, @person" value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Escape") { setFilter(""); e.currentTarget.blur(); } }}
                    className="h-8 bg-background px-8 text-[13px] md:text-[13px]" />
                  {filter
                    ? <button type="button" aria-label="Clear filter" onClick={() => { setFilter(""); filterRef.current?.focus(); }} className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"><XIcon className="size-3.5" /></button>
                    : <kbd aria-hidden className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 md:inline-flex">/</kbd>}
                </div>
              )}
              <Button variant="outline" size="icon-sm" aria-label="Refresh" aria-keyshortcuts="r" title="Refresh (r)" disabled={!repo || loading} onClick={refresh}>
                <RefreshCwIcon className={cn((loading || loop.loading) && "animate-spin")} />
              </Button>
              <Button size="sm" className="ml-auto bg-brand text-brand-foreground hover:bg-brand/90 md:ml-0" aria-keyshortcuts="n" title="New issue (n)" onClick={() => newIssue()}><PlusIcon />New issue</Button>
            </div>
            {loadError && loadedRepo === repo && (
              <p role="alert" className="mx-3 mb-2 flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[13px] text-destructive md:mx-5"><CircleAlertIcon aria-hidden className="size-4 shrink-0" />Refresh failed: {loadError}</p>
            )}
            <div className="min-h-0 flex-1">{body()}</div>
          </main>

          <Splitter {...chatPane.handleProps} />
          <aside id="chat" data-tour="chat" aria-label="Claude chat" className={cn("min-h-0 flex-1 flex-col bg-background md:flex md:w-[min(var(--chat-w),45vw)] md:flex-none", chat ? "flex" : "hidden")}>
            <SessionBar onShow={showSession} />
            <AgentsBar onOpen={(name) => { const known = repos.find((r) => r.name.toLowerCase() === name.toLowerCase())?.name ?? name; pickRepo(known); setView("board"); }} />
            <div className="min-h-0 flex-1">
              <ChatControlsContext.Provider value={{ auth, actor, autoApprove, setAutoApprove, changeActor, changeClaudeModel, openSettings: () => setSettingsOpen(true), openSignIn: setSignIn, openGitHub: () => { setSignIn(null); setAuthOpen(true); } }}>
                {/* Every session stays mounted, so a hidden one keeps streaming. */}
                {chats.list.map((s) => {
                  const on = s.key === chats.active;
                  return (
                    <ChatRuntimeProvider key={s.key} slot={s}>
                      <div className={on ? "h-full" : "hidden"} data-active-session={on ? "" : undefined}>
                        <Thread components={THREAD_COMPONENTS} autoFocus={on && !TOUCH} />
                      </div>
                    </ChatRuntimeProvider>
                  );
                })}
              </ChatControlsContext.Provider>
            </div>
          </aside>
        </div>

        <nav aria-label="Views" className="bottom-nav flex shrink-0 border-t bg-card pb-[env(safe-area-inset-bottom)] md:hidden">
          {PHONE_VIEWS.map((v) => {
            const on = view === v.id;
            const waiting = v.id === "inbox" ? loop.data?.inbox.length ?? 0 : 0;
            return (
              <button key={v.id} type="button" data-tour={v.id === "inbox" ? "inbox" : v.id === "chat" ? "chat" : undefined} aria-current={on ? "page" : undefined} onClick={() => { setPickingRepo(false); setView(v.id); }}
                className={cn("relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium", on ? "text-brand" : "text-muted-foreground")}>
                <v.icon aria-hidden className="size-5" />
                {v.label}
                {waiting > 0 && <span className="absolute left-1/2 top-1 ml-1.5 rounded-full bg-brand px-1.5 text-[10px] font-semibold leading-4 text-brand-foreground tabular-nums">{waiting}</span>}
              </button>
            );
          })}
        </nav>
      </div>

      <AuthDialog open={authOpen} auth={auth} onOpenChange={setAuthOpen} onChanged={() => void boot()} />
      <SettingsDialog open={settingsOpen} member={auth.member} onOpenChange={setSettingsOpen} onChanged={() => void refreshAuth()} />
      <SignInDialog request={signIn} auth={auth} onChange={setSignIn} onGitHub={() => { setSignIn(null); setAuthOpen(true); }} onAuthChanged={() => void refreshAuth()} />
      {target && (
        <IssueDialog
          key={`${target.number ?? "new"}-${target.parent ?? ""}-${target.column ?? ""}`}
          repo={repo} target={target} meta={meta} actor={actor} onActorChange={changeActor}
          onClose={() => setTarget(null)}
          onSaved={(message) => { setTarget(null); toast(message); void load(repo); }}
          onNavigate={setTarget}
          onLabelCreated={(l) => setLabels((ls) => [...ls, l])}
          onAttach={(n) => { setTarget(null); askChat(`Attach the file(s) to #${n}`); }}
        />
      )}
      <Tour open={tour && booted} hosted={!!auth.hosted || !!auth.member} onClose={() => setTour(false)} />
      <Toaster toasts={toasts} onDismiss={dismiss} />
    </>
  );
}
