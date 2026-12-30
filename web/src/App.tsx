import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { ChevronDownIcon, CircleAlertIcon, CircleHelpIcon, FileCode2Icon, FolderGit2Icon, InboxIcon, KanbanIcon, ListTreeIcon, LogOutIcon, Maximize2Icon, MenuIcon, MessageSquareIcon, MonitorIcon, MoreHorizontalIcon, PanelLeftIcon, PanelRightIcon, PencilIcon, PlusIcon, RefreshCwIcon, SearchIcon, SettingsIcon, ShieldCheckIcon, SquarePenIcon, Trash2Icon, XIcon, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { IconButton, Tip } from "@/components/bits";
import { EmptyState, GithubIcon, UserAvatar } from "@/components/issue-bits";
import { Menu, MenuChoice, MenuItem, MenuLabel, MenuSeparator, MoreButton } from "@/components/menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster, useToasts } from "@/components/toasts";
import { readFlag, useMedia, writeFlag } from "@/hooks/use-media";
import { useResizable } from "@/hooks/use-resizable";
import { cn } from "@/lib/utils";
import { api, errMsg, q, type Auth, type BoardData, type Label, type Meta, type Milestone, type Repo, type RepoAccount } from "@/lib/api";
import { NoRepositoriesYet, RepoAccessBar, nothingChosen, useRepoAccess } from "@/components/repo-access";
import { AuthDialog } from "./AuthDialog";
import { IssueDialog, type IssueTarget } from "./IssueDialog";
import { SettingsDialog } from "./SettingsDialog";
import { removeChat, renameChat } from "./chat/actions";
import { ChatList } from "./chat/ChatList";
import { ChatControlsContext, ChatStarters, ChatWelcome, ComposerFooter, ComposerPlus, useChatCommand } from "./chat/ComposerControls";
import { ComposerDock, useChatDecision } from "./chat/Decision";
import { Palette } from "./chat/Palette";
import { RepoButton } from "./chat/RepoButton";
import { SignInDialog, type SignInRequest } from "./chat/SignInDialog";
import { OPENROUTER, takeOpenRouterCallback } from "./chat/login";
import { refreshProviders } from "./settings/providers";
import { ChatRuntimeProvider, chatCtx, chatNotices, chooseRepo, markSeen, newChat, openConversation, useChatSessions } from "./chat/runtime";
import { conversationList, refreshConversations, useConversations } from "./chat/conversations";
import { refreshWorkspace, useWorkspace, useWorkspacePolling } from "@/lib/workspace";
import { FolderSetup } from "./settings/FolderSection";
import { ComputerDialog } from "./settings/ConnectorSection";
import { AgentsBar } from "./loop/AgentsBar";
import { Tour, firstVisit } from "./Tour";
import { claimBrowser, forgetPerson } from "./lib/person";
import { Thread } from "./chat/thread";
import { ToolCard } from "./chat/ToolCard";
import { ChatIndicator, ToolGroup } from "./chat/ToolGroup";
import { useLoop } from "@/lib/loop";
import { useBuildBridge } from "@/loop/build";
import { Notice } from "./loop/bits";
import { RunPanel } from "./loop/RunPanel";
import { Board, BoardSkeleton } from "./views/Board";
import { Inbox } from "./views/Inbox";
import { LoopBoard, LoopBoardSkeleton } from "./views/LoopBoard";
import { RepoReadiness } from "./views/RepoReadiness";
import { Code } from "./views/Code";
import { Hierarchy, HierarchySkeleton } from "./views/Hierarchy";

type BoardView = "board" | "tree" | "code" | "inbox" | "repo";
type BoardMode = "auto" | "loop" | "classic";
/* The board's views: rows in the sidebar in Board mode, tabs in the side panel, and the phone's bottom bar after Chat. */
const BOARD_VIEWS: { id: BoardView; label: string; short: string; icon: LucideIcon; wide?: boolean }[] = [
  { id: "inbox", label: "Inbox", short: "Inbox", icon: InboxIcon, wide: true }, { id: "board", label: "Board", short: "Board", icon: KanbanIcon },
  { id: "tree", label: "Hierarchy", short: "Tree", icon: ListTreeIcon }, { id: "code", label: "Code", short: "Code", icon: FileCode2Icon, wide: true },
  { id: "repo", label: "Repo", short: "Repo", icon: ShieldCheckIcon, wide: true },
];
/* A touch screen should not open its keyboard just because the chat is on screen. */
const TOUCH = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
const THREAD_COMPONENTS = { ToolFallback: ToolCard, ToolGroup, Indicator: ChatIndicator, Welcome: ChatWelcome, Starters: ChatStarters, ComposerPlus, ComposerFooter, ComposerDock, useComposerCommand: useChatCommand, useComposerDecision: useChatDecision };
const EMPTY: BoardData = { columns: [], prefix: "status:", issues: [] };
const NAV_OPEN = "gh-board:nav-open", PANEL_OPEN = "gh-board:panel-open";

const stored = (key: string) => { try { return localStorage.getItem(key) ?? ""; } catch { return ""; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* storage unavailable */ } };

/* Put text in the chat composer without depending on a specific assistant-ui runtime API. */
function prefillChat(text: string | null) {
  const el = document.querySelector<HTMLTextAreaElement>("#chat [data-active-session] textarea");
  if (!el) return;
  if (text === null) return el.focus();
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
        "after:absolute after:inset-y-0 after:-left-px after:w-[3px] after:bg-foreground/40 after:opacity-0 after:transition-opacity",
        "hover:after:opacity-100 focus-visible:after:opacity-100 data-[dragging]:after:opacity-100",
      )}
    >
      {/* Wider invisible hit area so the 1px line is easy to grab. */}
      <span aria-hidden className="absolute inset-y-0 -left-1.5 -right-1.5" />
    </div>
  );
}

/* A plain sidebar row: icon, words, and now and then something at the end. */
function NavRow({ icon: Icon, on, end, children, className, ...rest }: { icon: LucideIcon; on?: boolean; end?: ReactNode } & React.ComponentProps<"button">) {
  return (
    <button type="button" aria-current={on ? "page" : undefined} {...rest}
      className={cn("flex h-8 w-full items-center gap-3 rounded-lg px-2 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 pointer-coarse:h-11", on ? "bg-selected" : "hover:bg-accent", className)}>
      <Icon aria-hidden className="size-4 shrink-0 text-foreground/75" />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {end}
    </button>
  );
}

export default function App() {
  const [auth, setAuth] = useState<Auth>({ connected: false });
  const [booted, setBooted] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [signIn, setSignIn] = useState<SignInRequest | null>(null);
  const [drawer, setDrawer] = useState(false); // the sidebar as a full-height drawer on phones
  const [palette, setPalette] = useState<"chats" | "repos" | null>(null);
  const [navOpen, setNavOpen] = useState(() => readFlag(NAV_OPEN, true));
  const [panelOpen, setPanelOpen] = useState(() => readFlag(PANEL_OPEN, false));
  const [titleDraft, setTitleDraft] = useState<string | null>(null); // renaming the open chat in the header
  const titleBox = useRef<HTMLInputElement>(null);
  const desktop = useMedia("(min-width: 768px)");
  const [repos, setRepos] = useState<Repo[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [computerOpen, setComputerOpen] = useState(false);
  const [actor, setActor] = useState<RepoAccount | null>(null);
  const [repo, setRepo] = useState(() => stored("repo"));
  const [data, setData] = useState<BoardData>(EMPTY);
  const [loadedRepo, setLoadedRepo] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [labels, setLabels] = useState<Label[]>([]);
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [assignees, setAssignees] = useState<string[]>([]);
  const [mode, setMode] = useState<"chat" | "board">("chat");
  const [boardView, setBoardView] = useState<BoardView>("board"); // Board mode comes back to where it was
  const chat = mode === "chat";
  const paneled = chat && panelOpen && desktop; // the board views beside the chat
  const [filter, setFilter] = useState("");
  const [target, setTarget] = useState<IssueTarget | null>(null);
  const [autoApprove, setAutoApprove] = useState(false);
  const [boardMode, setBoardMode] = useState<BoardMode>(() => (stored("gh-board:board-mode") as BoardMode) || "auto");
  const [inboxSel, setInboxSel] = useState("");
  const [finding, setFinding] = useState(false); // the phone's filter, opened over the board header
  // The chat that was open comes back after a reload: until it has, its place holds grey bars, not the start screen.
  const [settling, setSettling] = useState(() => !!stored("gh-board:chat"));
  const loop = useLoop(repo, !!auth.connected);
  const { toasts, push: toast, dismiss } = useToasts();
  const filterRef = useRef<HTMLInputElement>(null);
  const latestLoad = useRef(0);

  const nav = useResizable({ storageKey: "gh-board:nav-width", defaultWidth: 280, min: 220, max: 460, side: "left", label: "Resize sidebar" });
  const panel = useResizable({ storageKey: "gh-board:panel-width", defaultWidth: 620, min: 360, max: 1400, side: "right", label: "Resize side panel" });
  const showNav = (on: boolean) => { writeFlag(NAV_OPEN, on); setNavOpen(on); };
  const showPanel = (on: boolean) => { writeFlag(PANEL_OPEN, on); setPanelOpen(on); };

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
    // Someone else used this browser before: what it remembered about them goes, and the page starts again without it.
    if (a.signedIn && claimBrowser(a.member ? `u:${a.uid ?? a.me ?? ""}` : "owner")) { window.location.reload(); return; }
    setAuth(a); setBooted(true);
    // The saved chats do not need GitHub: without this, Recents stayed on "Loading" for someone with no account connected.
    if (!a.connected) { setRepos([]); setAuthOpen(true); setSettling(false); void refreshConversations(); return; }
    setReposLoading(true);
    void load(stored("repo"));
    // Come back to the chat that was open. The list of repositories can take its time; the chat does not wait for it.
    const listed = api<Repo[]>("/api/repos").catch(() => []).then((rs) => { setRepos(rs.filter((r) => r.issues)); setReposLoading(false); });
    await refreshConversations();
    const last = conversationList().find((c) => c.id === stored("gh-board:chat"));
    if (last) { if (last.repo) { store("repo", last.repo); setRepo(last.repo); void load(last.repo); } await openConversation(last.id).catch(() => {}); }
    else if (stored("repo")) chooseRepo(stored("repo"));
    setSettling(false);
    await listed;
    // Listing repos is what reveals a revoked token, so pick up each account's fresh status afterwards.
    if ((a.accounts?.length ?? 0) > 1) { const again = await api<Auth>("/api/auth/status").catch(() => null); if (again?.connected) setAuth(again); }
  }, [load]);
  useEffect(() => { void boot(); }, [boot]);
  // Signed in through the board's GitHub App: the person chooses the repositories on GitHub, and the list follows.
  const reloadRepos = useCallback(() => { void api<Repo[]>("/api/repos").then((rs) => setRepos(rs.filter((r) => r.issues))).catch(() => {}); }, []);
  const repoAccess = useRepoAccess(booted && auth.connected, reloadRepos);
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

  // Coming back from OpenRouter: finish the sign-in and say how it went.
  useEffect(() => {
    const finish = takeOpenRouterCallback();
    if (!finish) return;
    finish().then(
      async () => { await refreshProviders(); setSignIn({ target: OPENROUTER, note: "Signed in to OpenRouter." }); },
      (e) => setSignIn({ target: OPENROUTER, error: errMsg(e) }),
    );
  }, []);

  const chats = useChatSessions();
  const saved = useConversations();
  const place = useWorkspace();
  useWorkspacePolling(!!auth.connected, !!auth.hosted);
  // A first message starts a clone, so look again when a chat starts and when it ends.
  const running = chats.list.filter((s) => s.running).length;
  useEffect(() => {
    if (!auth.connected || auth.hosted) return;
    const t = window.setTimeout(() => void refreshWorkspace(), 700);
    return () => window.clearTimeout(t);
  }, [running, auth.connected, auth.hosted]);
  const [tour, setTour] = useState(false);
  const asked = useRef(false);
  useEffect(() => { if (!booted || asked.current) return; asked.current = true; void firstVisit().then((yes) => { if (yes) setTour(true); }); }, [booted]);
  useEffect(() => { chatCtx.autoApprove = autoApprove; chatCtx.onDone = () => { void load(repo); void loop.reloadData(true); }; }, [repo, autoApprove, load, loop.reloadData]);
  useEffect(() => { chatNotices.onProblem = (text) => toast(text, "error"); }, [toast]);

  // The board follows the chat's repo. In Board mode a repo can be chosen without a chat; the chat catches up on the way back.
  const setBoardRepo = (name: string) => { if (name === repo) return; store("repo", name); setRepo(name); setFilter(""); setInboxSel(""); void load(name); };
  const failed = (e: unknown) => toast(`Could not open that chat: ${errMsg(e)}`, "error");
  const focusChat = () => { if (!TOUCH) setTimeout(() => prefillChat(null), 60); };
  const goChat = () => {
    setMode("chat");
    const now = chats.list.find((c) => c.key === chats.active);
    if (!now || now.repo === repo) return;
    if (now.blank && !now.running) { if (repo) chooseRepo(repo); } else if (now.repo) setBoardRepo(now.repo);
  };
  const goBoard = (v: BoardView = boardView) => { setDrawer(false); setFinding(false); setBoardView(v); setMode("board"); };
  // "Show on the board" under a receipt: beside the chat where there is room, otherwise the board itself.
  const showOnBoard = (name: string) => { if (name) setBoardRepo(name); setBoardView("board"); if (desktop) showPanel(true); else goBoard("board"); };
  const openIssueOf = (name: string, number: number) => { if (name) setBoardRepo(name); setTarget({ number }); };
  useEffect(() => { chatCtx.showBoard = showOnBoard; chatCtx.openIssue = openIssueOf; });
  useEffect(() => { chatCtx.chatShown = chat; if (chat) markSeen(); }, [chat]);
  /* From inside the board (a card's "review", a tab): stay beside the chat when the board is in the side panel. */
  const showView = (v: BoardView) => { setBoardView(v); if (!paneled) setMode("board"); };
  // A tap on the morning brief's notification lands on the Inbox, where the brief is.
  useEffect(() => { if (new URLSearchParams(window.location.search).has("brief")) { showView("inbox"); window.history.replaceState(null, "", window.location.pathname); } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The picker: an unsent chat takes the repo, a started chat keeps its own and a new one begins. In Board mode only the board changes.
  const pickRepo = (name: string) => { setBoardRepo(name); if (chat) { chooseRepo(name); focusChat(); } };
  const openChat = (id: string, name: string) => { setDrawer(false); setMode("chat"); if (name) setBoardRepo(name); openConversation(id).catch(failed); };
  const startChat = (name: string) => { setDrawer(false); setMode("chat"); if (name) setBoardRepo(name); newChat(name); focusChat(); };
  // The Loop board is the default wherever the delivery loop has tasks; the classic status:<Column> board stays one click away.
  const loopMode = boardMode === "loop" || (boardMode === "auto" && (loop.data?.cards.length ?? 0) > 0);
  const pickBoard = (m: "loop" | "classic") => { store("gh-board:board-mode", m); setBoardMode(m); };
  const review = (pr: number) => { setInboxSel(`pr-${pr}`); showView("inbox"); };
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

  // Shortcuts: Ctrl+K search, / filter, n new issue, r refresh, 0 chat, 1-5 board views in the order they are listed. The plain keys are ignored while typing or when a dialog is open.
  const keys = useRef({ goChat, goBoard, showView });
  keys.current = { goChat, goBoard, showView };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => (p === "chats" ? null : "chats")); return; }
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('[role="dialog"]')) return;
      const { goChat, goBoard, showView } = keys.current;
      if (e.key === "/") { e.preventDefault(); showView(boardView === "tree" ? "tree" : "board"); requestAnimationFrame(() => { filterRef.current?.focus(); filterRef.current?.select(); }); }
      else if (e.key === "n") { e.preventDefault(); newIssue(); }
      else if (e.key === "r") { e.preventDefault(); void load(repo); void loop.refresh(); }
      else if (e.key === "0") { e.preventDefault(); goChat(); } // the message box takes focus, and would get the 0
      else if (/^[1-5]$/.test(e.key)) goBoard(BOARD_VIEWS[Number(e.key) - 1].id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newIssue, load, repo, loop.refresh, boardView]);

  const current = loadedRepo === repo ? data : EMPTY;
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return current.issues;
    return current.issues.filter((i) => `${i.title} ${i.labels.join(" ")} ${i.assignees.map((a) => `@${a}`).join(" ")} #${i.number} ${i.milestone?.title ?? ""}`.toLowerCase().includes(f));
  }, [current.issues, filter]);
  const filtered = !!filter.trim();
  const multi = accounts.length > 1;
  const attention = accounts.filter((a) => a.status === "attention");
  const meta: Meta = { columns: current.columns, prefix: current.prefix, labels, milestones, assignees };
  const view = boardView;
  const firstLoad = !!repo && loadedRepo !== repo && !loadError;
  const name = repo.split("/").pop() ?? "";
  const askChat = (text: string) => { goChat(); setTimeout(() => prefillChat(text), 50); };
  useBuildBridge({ repo, loop: auth.member ? null : loop, toast, review, ask: askChat });
  const activeChat = chats.list.find((c) => c.key === chats.active);
  const savedChat = saved.list.find((c) => c.id === activeChat?.chatId);
  const chatTitle = savedChat?.title ?? "New chat";
  const chatRepo = activeChat?.repo ?? "";
  const inboxCount = loop.data?.inbox.length ?? 0;
  const commitTitle = () => { const t = titleDraft; setTitleDraft(null); if (savedChat && t !== null) void renameChat(savedChat, t, toast); };
  const signOut = () => { void api("/api/session/logout", {}).then(() => { forgetPerson(); window.location.assign("/"); }).catch((e) => toast(errMsg(e), "error")); };

  const body = () => {
    if (!booted) return view === "tree" ? <HierarchySkeleton /> : <BoardSkeleton columns={[]} />;
    if (!auth.connected) return (
      <EmptyState icon={<GithubIcon />} title="Connect your GitHub account" action={<Button className="bg-brand text-brand-foreground hover:bg-brand/90" onClick={() => setAuthOpen(true)}>Connect GitHub</Button>}>
        gh-board shows the issues of any repository you can access as a Kanban board. {auth.error}
      </EmptyState>
    );
    if (!repo && !reposLoading && !repos.length && nothingChosen(repoAccess)) return <NoRepositoriesYet state={repoAccess} />;
    if (!repo) return <EmptyState icon={<FolderGit2Icon />} title="Pick a repository" action={<Button variant="outline" onClick={() => setPalette("repos")}>Choose a repository</Button>}>Its issues show here as a board.</EmptyState>;
    if (view === "repo") return <RepoReadiness repo={repo} loop={loop} onAsk={askChat} onOpenSettings={() => setSettingsOpen(true)} onToast={toast} />;
    if (view === "inbox") {
      if (!loop.data) return loop.error ? <EmptyState icon={<CircleAlertIcon />} title="Could not load the inbox" action={<Button variant="outline" onClick={refresh}><RefreshCwIcon />Try again</Button>}>{loop.error}</EmptyState> : <HierarchySkeleton />;
      return <Inbox repo={repo} data={loop.data} readOnly={auth.readOnly} selected={inboxSel} onSelect={setInboxSel} onOpenIssue={(n) => setTarget({ number: n })} onDone={(m) => { toast(m); refresh(); }} onSwitchRepo={setBoardRepo} onAsk={askChat} onOpenSetup={() => showView("repo")} loop={auth.member ? undefined : loop} onToast={toast} />;
    }
    if (view === "code") return <Code repo={repo} onNewIssue={(f) => setTarget({ number: null, title: `Change in ${f.path}`, body: `File: \`${f.path}\`\n${f.url}\n\n` })} onAsk={(f) => askChat(`Read ${f.path} and `)} />;
    if (loadError && loadedRepo !== repo) return (
      <EmptyState icon={<CircleAlertIcon />} title={`Could not load ${repo}`} action={<Button variant="outline" onClick={() => void load(repo)}><RefreshCwIcon />Try again</Button>}>{loadError}</EmptyState>
    );
    if (firstLoad) return view === "tree" ? <HierarchySkeleton /> : <BoardSkeleton columns={data.columns} />;
    if (view === "tree") return <Hierarchy prefix={current.prefix} issues={shown} filtered={filtered} onOpen={(n) => setTarget({ number: n })} onAddSub={(p) => setTarget({ number: null, parent: p })} repo={repo} />;
    if (loopMode) return (
      <div className="flex h-full min-h-0 flex-col">
        {!auth.member && <RunPanel repo={repo} loop={loop} onToast={toast} />}
        {loop.error && !loop.data && <div className="px-3 md:px-5"><Notice kind="bad">Could not load the board: {loop.error}</Notice></div>}
        <div className="min-h-0 flex-1">{loop.data ? <LoopBoard data={loop.data} filter={filter} onOpen={(n) => setTarget({ number: n })} onReview={review} onAsk={askChat} /> : !loop.error && <LoopBoardSkeleton repo={repo} />}</div>
      </div>
    );
    return <Board columns={current.columns} prefix={current.prefix} issues={shown} filtered={filtered} onOpen={(n) => setTarget({ number: n })} onMove={move} onNew={(column) => newIssue({ column })} />;
  };

  const boardSeen = useRef(false);
  if (!chat) boardSeen.current = true;

  /* Start of every header: the drawer on a phone, and the way back when the sidebar is collapsed. */
  const headStart = (
    <>
      <IconButton label="Open the sidebar" tip={false} data-tour="menu" aria-haspopup="dialog" aria-expanded={drawer} className="-ml-1.5 md:hidden" onClick={() => setDrawer(true)}><MenuIcon /></IconButton>
      {!navOpen && (
        <span className="-ml-1.5 hidden items-center md:flex">
          <IconButton label="Open sidebar" onClick={() => showNav(true)}><PanelLeftIcon /></IconButton>
          <IconButton label="New chat" onClick={() => startChat(repo)}><SquarePenIcon /></IconButton>
        </span>
      )}
    </>
  );

  /* The board's own controls: which board, the filter, refresh, new issue. On a phone they fit one row: the filter opens
     over the row from its icon, and the board type and refresh sit in a menu. */
  const narrow = !desktop;
  const canFilter = view === "board" || view === "tree";
  const filterBox = (
    <div className={cn("relative min-w-0", paneled ? "w-44 flex-1" : narrow ? "flex-1" : "w-60")}>
      <SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input ref={filterRef} aria-label="Filter issues" aria-keyshortcuts="/" name="issue-filter" autoComplete="off" spellCheck={false} placeholder="Filter by title, label, @person" value={filter} autoFocus={narrow}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { setFilter(""); setFinding(false); e.currentTarget.blur(); } }}
        className="h-8 bg-background px-8 text-[13px] shadow-none md:text-[13px] max-md:h-10 max-md:text-base" />
      {filter || narrow
        ? <button type="button" aria-label={filter ? "Clear filter" : "Close the filter"} onClick={() => { if (filter) { setFilter(""); filterRef.current?.focus(); } else setFinding(false); }} className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground max-md:right-0 max-md:size-10"><XIcon className="size-3.5" /></button>
        : <kbd aria-hidden className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 md:inline-flex">/</kbd>}
    </div>
  );
  const boardTools = narrow ? (
    finding && canFilter ? filterBox : (
      <>
        {canFilter && <IconButton label={filter ? `Filter issues, now "${filter}"` : "Filter issues"} tip={false} className="relative" onClick={() => setFinding(true)}><SearchIcon />{filter && <span aria-hidden className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-foreground" />}</IconButton>}
        <Button size="sm" variant="outline" className="min-w-11 px-2.5 shadow-none" title="New issue" onClick={() => newIssue()}><PlusIcon /><span className="sr-only">New issue</span></Button>
        <Menu label="More for this board" align="end" trigger={<button type="button" aria-label="More for this board" className="-mr-1.5 flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=open]:bg-accent"><MoreHorizontalIcon aria-hidden className="size-4" /></button>}>
          {view === "board" && repo && <><MenuLabel>Board type</MenuLabel><MenuChoice checked={loopMode} onSelect={() => pickBoard("loop")}>Loop</MenuChoice><MenuChoice checked={!loopMode} onSelect={() => pickBoard("classic")}>Classic</MenuChoice><MenuSeparator /></>}
          <MenuItem icon={RefreshCwIcon} disabled={!repo || loading} onSelect={refresh}>Refresh</MenuItem>
        </Menu>
      </>
    )
  ) : (
    <>
      {view === "board" && repo && (
        <div role="group" aria-label="Board type" data-tour="boardtype" className="flex h-7 shrink-0 items-center rounded-lg bg-accent p-0.5 text-[13px]">
          {(["loop", "classic"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={(m === "loop") === loopMode} onClick={() => pickBoard(m)} title={m === "loop" ? "The delivery loop's own states. The loop moves the cards." : "Your status:<Column> board. You move the cards."}
              className={cn("h-full rounded-md px-2.5 transition-colors", (m === "loop") === loopMode ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}>
              {m === "loop" ? "Loop" : "Classic"}
            </button>
          ))}
        </div>
      )}
      {canFilter && filterBox}
      <IconButton label="Refresh" tip="Refresh (r)" aria-keyshortcuts="r" disabled={!repo || loading} onClick={refresh}><RefreshCwIcon className={cn((loading || loop.loading) && "animate-spin motion-reduce:animate-none")} /></IconButton>
      <Button size="sm" variant="outline" className="shadow-none" aria-keyshortcuts="n" title="New issue (n)" onClick={() => newIssue()}><PlusIcon />New issue</Button>
    </>
  );
  const refreshFailed = loadError && loadedRepo === repo && (
    <p role="alert" className="mx-3 mt-2 flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[13px] text-destructive md:mx-5"><CircleAlertIcon aria-hidden className="size-4 shrink-0" />Refresh failed: {loadError}</p>
  );
  const account = accounts.length > 1 ? `${accounts.length} accounts` : auth.login ?? "";

  return (
    <>
      <div className="flex h-dvh flex-col bg-background" style={{ "--nav-w": `${nav.width}px`, "--panel-w": `${panel.width}px` } as CSSProperties}>
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Chats and repositories" onKeyDown={(e) => { if (e.key === "Escape") setDrawer(false); }}
            className={cn("shrink-0 flex-col bg-sidebar", drawer ? "fixed inset-0 z-40 flex pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]" : "hidden", navOpen ? "md:static md:z-auto md:flex md:w-[min(var(--nav-w),40vw)] md:p-0" : "md:hidden")}>
            <div className="flex h-12 shrink-0 items-center gap-1 px-2">
              <IconButton label="Collapse sidebar" className="hidden md:flex" onClick={() => showNav(false)}><PanelLeftIcon /></IconButton>
              <span className="min-w-0 flex-1 truncate px-1 text-[13px] font-semibold tracking-tight text-foreground/80">gh-board</span>
              {/* Chat or Board: the one switch for what the main area shows. */}
              <div role="group" aria-label="Show" data-tour="modes" className="relative hidden h-7 w-[70px] shrink-0 grid-cols-2 rounded-lg bg-accent p-0.5 md:grid">
                <span aria-hidden className={cn("absolute inset-y-0.5 left-0.5 w-[33px] rounded-md bg-background shadow-xs transition-transform duration-200 ease-out", !chat && "translate-x-full")} />
                {([["chat", "Chat", MessageSquareIcon, "0"], ["board", inboxCount ? `Board, ${inboxCount} waiting in the inbox` : "Board", KanbanIcon, ""]] as const).map(([id, label, Icon, key]) => {
                  const on = (id === "chat") === chat;
                  return (
                    <Tip key={id} text={key ? `${label} (${key})` : `${label} (1 to 5 for its views)`}>
                      <button type="button" aria-label={label} aria-pressed={on} aria-keyshortcuts={key || undefined} onClick={() => (id === "chat" ? goChat() : goBoard())}
                        className={cn("relative flex items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60", on ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
                        <Icon aria-hidden className="size-4" />
                        {/* How many wait in the inbox, as a number: a bare dot said nothing about what it counted. */}
                        {id === "board" && inboxCount > 0 && <span aria-hidden className="absolute -right-0.5 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-live px-[3px] text-[9.5px] font-semibold leading-none tabular-nums text-white ring-2 ring-accent">{inboxCount > 9 ? "9+" : inboxCount}</span>}
                      </button>
                    </Tip>
                  );
                })}
              </div>
              <IconButton label="Close" tip={false} className="md:hidden" onClick={() => setDrawer(false)}><XIcon /></IconButton>
            </div>
            <div className="flex shrink-0 flex-col gap-0.5 px-2">
              <NavRow icon={SquarePenIcon} data-tour="sessions" onClick={() => startChat(repo)}>New chat</NavRow>
              <NavRow icon={SearchIcon} aria-keyshortcuts="Control+K" onClick={() => { setDrawer(false); setPalette("chats"); }}>Search</NavRow>
            </div>
            {/* Folds open and shut, so the chats below glide instead of jumping. */}
            <div inert={chat} aria-hidden={chat || undefined} className={cn("hidden shrink-0 transition-[grid-template-rows,margin,opacity] duration-200 ease-out md:grid", chat ? "mt-0 grid-rows-[0fr] opacity-0" : "mt-3 grid-rows-[1fr] opacity-100")}>
              <div role="group" aria-label="Board views" className="flex min-h-0 flex-col gap-0.5 overflow-hidden px-2">
                {BOARD_VIEWS.map((v, i) => (
                  <NavRow key={v.id} icon={v.icon} on={boardView === v.id} aria-keyshortcuts={String(i + 1)} data-tour={v.id === "inbox" && !chat ? "inbox" : undefined} onClick={() => goBoard(v.id)}
                    end={v.id === "inbox" && inboxCount > 0 ? <span className="shrink-0 pr-1 text-xs tabular-nums text-muted-foreground"><span className="sr-only">, </span>{inboxCount}<span className="sr-only"> waiting</span></span> : undefined}>
                    {v.label}
                  </NavRow>
                ))}
              </div>
            </div>
            <ChatList chatting={chat} onChat={(c) => openChat(c.id, c.repo)} onToast={toast} />
            <div className="flex h-11 shrink-0 items-center gap-1 border-t px-2 pointer-coarse:h-14">
              <Menu label="Account and settings" side="top" trigger={
                <button type="button" data-tour="account" aria-label={!auth.connected ? "Connect GitHub, settings and help" : `${account}: settings, GitHub accounts and help${attention.length ? `. ${attention.length} account${attention.length === 1 ? " needs" : "s need"} attention` : ""}`}
                  className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=open]:bg-accent pointer-coarse:h-11">
                  <span className="relative flex shrink-0 items-center -space-x-1.5">
                    {auth.connected && auth.login ? (multi ? accounts.slice(0, 2) : [{ login: auth.login, avatar: auth.avatar ?? "" }]).map((a) => <UserAvatar key={a.login} login={a.login} src={a.avatar || undefined} size={22} className="ring-2 ring-sidebar" />) : <GithubIcon className="size-5" />}
                    {attention.length > 0 && <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-amber-500 ring-2 ring-sidebar" />}
                  </span>
                  <span className="min-w-0 truncate">{auth.connected ? account : "Connect GitHub"}</span>
                  <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                </button>}>
                {auth.me && <><MenuLabel>Signed in as {auth.me}</MenuLabel><MenuSeparator /></>}
                <MenuItem icon={SettingsIcon} onSelect={() => { setDrawer(false); setSettingsOpen(true); }}>Settings</MenuItem>
                <MenuItem icon={GithubIcon} onSelect={() => { setDrawer(false); setAuthOpen(true); }} hint={attention.length > 0 ? <span className="flex items-center gap-1 text-amber-700 dark:text-amber-300"><CircleAlertIcon aria-hidden className="size-3.5" />Needs attention</span> : undefined}>{auth.connected ? "GitHub accounts" : "Connect GitHub"}</MenuItem>
                <MenuItem icon={CircleHelpIcon} onSelect={() => { setDrawer(false); setTour(true); }}>Walkthrough</MenuItem>
                {auth.signedIn && <><MenuSeparator /><MenuItem icon={LogOutIcon} onSelect={signOut}>Sign out</MenuItem></>}
              </Menu>
              {auth.hosted && (
                <IconButton data-tour="computer" label={place.computer?.paired ? `Your computer ${place.computer.name ?? ""}: ${place.computer.online ? "online" : "offline"}` : "Connect a computer"} side="top" className="relative" onClick={() => setComputerOpen(true)}>
                  <MonitorIcon />
                  {place.computer?.paired && <span aria-hidden className={cn("absolute right-1.5 top-1.5 size-2 rounded-full ring-2 ring-sidebar", place.computer.online ? "bg-success" : "bg-muted-foreground/60")} />}
                </IconButton>
              )}
            </div>
          </nav>
          {navOpen && <Splitter {...nav.handleProps} />}

          <main className={cn("min-h-0 min-w-0 flex-1 flex-col", chat ? "hidden" : "flex")}>
            <div className="flex min-h-11 shrink-0 items-center gap-x-2 border-b px-3 py-1.5 md:flex-wrap md:gap-y-1.5 md:px-4">
              {headStart}
              <h1 className={cn("min-w-0 items-center", finding && !desktop ? "hidden" : "flex")}><RepoButton repo={repo} account={actor?.login} className="text-[15px] font-medium text-foreground" onPick={() => setPalette("repos")} onNewChat={() => startChat(repo)} onToast={toast} /></h1>
              {repo && loadedRepo === repo && (view === "board" || view === "tree") && (
                <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground sm:inline">{filtered ? `${shown.length} of ${current.issues.length}` : current.issues.length} issue{current.issues.length === 1 ? "" : "s"}</span>
              )}
              <span className={cn("flex-1", finding && !desktop && "hidden")} />
              {!chat && boardTools}
            </div>
            {!chat && refreshFailed}
            {/* Stays loaded behind the chat once opened, so coming back is instant. The side panel shows its own. */}
            <div key={view} className="view-in min-h-0 flex-1 pt-3">{(!chat || (boardSeen.current && !paneled)) && body()}</div>
          </main>

          <section id="chat" data-tour="chat" aria-label="Chat" className={cn("min-h-0 min-w-0 flex-1 flex-col bg-background md:min-w-[22rem]", chat ? "flex" : "hidden")}>
            <div className="flex h-11 shrink-0 items-center gap-1 border-b px-3 md:px-4">
              {headStart}
              {titleDraft !== null && savedChat
                ? <Input ref={titleBox} autoFocus aria-label="Chat name" maxLength={80} value={titleDraft} className="h-8 max-w-sm bg-background px-2 text-sm md:text-sm" onFocus={(e) => e.target.select()} onChange={(e) => setTitleDraft(e.target.value)}
                    onBlur={commitTitle} onKeyDown={(e) => { if (e.key === "Enter") commitTitle(); else if (e.key === "Escape") setTitleDraft(null); }} />
                : <h1 className="min-w-8 shrink-[6] truncate px-1 text-sm font-normal text-muted-foreground" title={chatTitle}>{settling ? "" : chatTitle}</h1>}
              {/* A chat that has not started chooses its repository under the message box. */}
              {!activeChat?.blank && !settling && <RepoButton repo={chatRepo} account={actor?.login} className="shrink-0 max-w-[60%]" onPick={() => setPalette("repos")} onBoard={() => { if (chatRepo) setBoardRepo(chatRepo); goBoard(); }} onNewChat={() => startChat(chatRepo)} onToast={toast} />}
              {savedChat && (
                <Menu label="Chat actions" onCloseAutoFocus={(e) => { if (titleBox.current) { e.preventDefault(); titleBox.current.focus(); } }} trigger={<MoreButton label="Chat actions" />}>
                  <MenuItem icon={PencilIcon} onSelect={() => setTitleDraft(savedChat.title)}>Rename</MenuItem>
                  <MenuItem icon={Trash2Icon} danger onSelect={() => void removeChat(savedChat, toast)}>Delete</MenuItem>
                </Menu>
              )}
              <span className="flex-1" />
              <IconButton label="Side panel" tip={panelOpen ? "Close the side panel" : "Open the board beside the chat"} aria-pressed={panelOpen} aria-controls="side-panel" className="-mr-1.5 hidden md:flex" onClick={() => showPanel(!panelOpen)}><PanelRightIcon /></IconButton>
            </div>
            <AgentsBar onOpen={(name) => { setBoardRepo(repos.find((r) => r.name.toLowerCase() === name.toLowerCase())?.name ?? name); goBoard("board"); }} />
            <div className="view-in min-h-0 flex-1">
              <ChatControlsContext.Provider value={{ auth, actor, autoApprove, setAutoApprove, changeActor, changeClaudeModel, openSettings: () => setSettingsOpen(true), openSignIn: setSignIn, openGitHub: () => { setSignIn(null); setAuthOpen(true); }, noRepos: nothingChosen(repoAccess) ? <NoRepositoriesYet state={repoAccess} compact /> : undefined, pickRepo: () => setPalette("repos"), chooseRepo: pickRepo, repos, reposLoading }}>
                {/* Every session stays mounted, so a hidden one keeps streaming. */}
                {settling && (
                  <div role="status" aria-label="Opening your last chat" className="mx-auto flex h-full w-full max-w-[46rem] flex-col gap-3 px-3 pt-6 md:px-6">
                    <Skeleton className="ml-auto h-9 w-2/5 rounded-2xl" /><Skeleton className="h-4 w-11/12" /><Skeleton className="h-4 w-4/5" /><Skeleton className="h-4 w-2/3" />
                    <span className="flex-1" /><Skeleton className="mb-3 h-[5.5rem] w-full rounded-[18px]" />
                  </div>
                )}
                {chats.list.map((s) => {
                  const on = s.key === chats.active && !settling;
                  return (
                    <ChatRuntimeProvider key={s.key} slot={s}>
                      <div className={on ? "settle-in h-full" : "hidden"} data-chat={s.key} data-active-session={on ? "" : undefined}>
                        <Thread components={THREAD_COMPONENTS} autoFocus={on && chat && !TOUCH} />
                      </div>
                    </ChatRuntimeProvider>
                  );
                })}
              </ChatControlsContext.Provider>
            </div>
          </section>

          {paneled && (
            <>
              <Splitter {...panel.handleProps} />
              {/* The board beside the chat. Views made for a wide page scroll sideways in here instead of squeezing. */}
              <aside id="side-panel" aria-label="Board side panel" className="view-in flex min-h-0 w-[min(var(--panel-w),calc(100%-22rem-var(--nav-now)))] shrink-0 flex-col bg-background" style={{ "--nav-now": navOpen ? "min(var(--nav-w), 40vw)" : "0px" } as CSSProperties}>
                <div className="flex h-11 shrink-0 items-center gap-1 border-b px-2">
                  <div role="tablist" aria-label="Board views" className="scroll-thin flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
                    {BOARD_VIEWS.map((v) => (
                      <button key={v.id} type="button" role="tab" aria-selected={boardView === v.id} onClick={() => setBoardView(v.id)}
                        className={cn("flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60", boardView === v.id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground")}>
                        {v.label}{v.id === "inbox" && inboxCount > 0 && <span className="tabular-nums text-muted-foreground"><span className="sr-only">, </span>{inboxCount}<span className="sr-only"> waiting</span></span>}
                      </button>
                    ))}
                  </div>
                  <IconButton label="Expand to the full board" onClick={() => goBoard()}><Maximize2Icon /></IconButton>
                  <IconButton label="Close the side panel" onClick={() => showPanel(false)}><XIcon /></IconButton>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2">
                  <span className="min-w-0 truncate text-[13px] text-muted-foreground" title={repo}>{name || "No repository"}</span>
                  <span className="flex-1" />
                  {boardTools}
                </div>
                {refreshFailed}
                <div role="tabpanel" aria-label={BOARD_VIEWS.find((v) => v.id === boardView)?.label} className="scroll-thin min-h-0 flex-1 overflow-x-auto overflow-y-hidden">
                  <div className={cn("h-full", BOARD_VIEWS.find((v) => v.id === boardView)?.wide && "min-w-[44rem]")}>{body()}</div>
                </div>
              </aside>
            </>
          )}
        </div>

        <nav aria-label="Views" className="bottom-nav flex shrink-0 border-t bg-background pb-[env(safe-area-inset-bottom)] md:hidden">
          {[{ id: "chat" as const, short: "Chat", icon: MessageSquareIcon }, ...BOARD_VIEWS].map((v) => {
            const on = v.id === "chat" ? chat : !chat && boardView === v.id;
            const waiting = v.id === "inbox" ? inboxCount : 0;
            return (
              <button key={v.id} type="button" data-tour={v.id === "inbox" || v.id === "board" ? v.id : undefined} aria-current={on ? "page" : undefined} onClick={() => { setDrawer(false); if (v.id === "chat") goChat(); else goBoard(v.id); }}
                className={cn("relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11px]", on ? "font-medium text-foreground" : "text-muted-foreground")}>
                <v.icon aria-hidden className="size-5" strokeWidth={on ? 2.2 : 1.8} />
                {v.short}
                {waiting > 0 && <span className="absolute left-1/2 top-1.5 ml-2 size-2 rounded-full bg-live"><span className="sr-only">{waiting} waiting</span></span>}
              </button>
            );
          })}
        </nav>
      </div>

      <Palette mode={palette} repo={chat ? chatRepo || repo : repo} repos={repos} accounts={accounts} loading={reposLoading} onClose={() => setPalette(null)} onRepo={pickRepo} onChat={(c) => openChat(c.id, c.repo)} reposFooter={<RepoAccessBar state={repoAccess} />} />
      <AuthDialog open={authOpen} auth={auth} onOpenChange={setAuthOpen} onChanged={() => void boot()} />
      <SettingsDialog open={settingsOpen} repo={repo} member={auth.member} passwordEmail={auth.passwordUser ? auth.me : undefined} onOpenChange={setSettingsOpen} onChanged={() => void refreshAuth()} />
      <FolderSetup ready={booted && !!auth.connected && !authOpen && !signIn} />
      <ComputerDialog open={computerOpen} onOpenChange={setComputerOpen} />
      <SignInDialog request={signIn} auth={auth} onChange={setSignIn} onGitHub={() => { setSignIn(null); setAuthOpen(true); }} onAuthChanged={() => void refreshAuth()} />
      {target && (
        <IssueDialog
          key={`${repo}-${target.number ?? "new"}-${target.parent ?? ""}-${target.column ?? ""}`}
          repo={repo} target={target} meta={meta} actor={actor} onActorChange={changeActor}
          card={(target.number != null && loop.data?.repo === repo && loop.data.cards.find((c) => c.number === target.number)) || null}
          onAsk={(t) => { setTarget(null); askChat(t); }}
          onReview={(pr) => { setTarget(null); review(pr); }}
          onClose={() => setTarget(null)}
          onSaved={(message) => { setTarget(null); toast(message); void load(repo); void loop.reloadData(true); }}
          onNavigate={setTarget}
          onLabelCreated={(l) => setLabels((ls) => [...ls, l])}
          onAttach={(n) => { setTarget(null); askChat(`Attach the file(s) to #${n}`); }}
        />
      )}
      <Tour open={tour && booted} hosted={!!auth.hosted || !!auth.member} member={auth.member ? { name: auth.me ?? "", running: auth.runningChats ?? 2, github: auth.connected } : undefined} onClose={() => setTour(false)} />
      <Toaster toasts={toasts} onDismiss={dismiss} />
    </>
  );
}
