import { createContext, useContext, useMemo, useRef } from "react";
import { ComposerPrimitive, useAuiState } from "@assistant-ui/react";
import { CheckIcon, ChevronDownIcon, FolderGit2Icon, LockIcon, PaperclipIcon, PlusIcon, ScanSearchIcon, ZapIcon } from "lucide-react";
import { Menu, MenuChoice, MenuItem, MenuLabel, MenuSeparator } from "@/components/menu";
import { Skeleton } from "@/components/ui/skeleton";
import type { Auth, Repo, RepoAccount } from "@/lib/api";
import { ago } from "@/lib/loop";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { requestSettingsSection } from "@/settings/bits";
import { CLAUDE, useProviders, useSelection } from "@/settings/providers";
import { ANALYSES, useAnalyze } from "./Analyze";
import { useConversations } from "./conversations";
import { GITHUB, parseLogin, resolveTarget } from "./login";
import { ProviderNotice, ProviderPicker } from "./ProviderPicker";

type Controls = {
  auth: Auth;
  actor: RepoAccount | null;
  autoApprove: boolean;
  setAutoApprove: (on: boolean) => void;
  changeActor: (login: string) => void;
  changeClaudeModel: (model: string) => void;
  openSettings: () => void;
  openSignIn: (request: { target: string; error?: string }) => void;
  openGitHub: () => void;
  pickRepo: () => void; // opens the picker
  chooseRepo: (repo: string) => void;
  repos: Repo[];
  reposLoading: boolean;
};

/* The thread's composer slots take no props, so the app's chat state reaches them through here. */
export const ChatControlsContext = createContext<Controls | null>(null);

const useControls = () => {
  const c = useContext(ChatControlsContext);
  if (!c) throw new Error("ChatControlsContext is missing");
  return c;
};

/* Typed commands, handled here and never sent to the model. */
export function useChatCommand() {
  const { openSignIn, openGitHub } = useControls();
  const { view } = useProviders();
  const { provider } = useSelection();
  return (text: string) => {
    const name = parseLogin(text);
    if (name === null) return false;
    const target = resolveTarget(name, provider, view);
    if (target === GITHUB) openGitHub();
    else openSignIn(target === null ? { target: "", error: `There is no sign-in called "${name}". Pick one above.` } : { target });
    return true;
  };
}

const QUIET = "flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=open]:bg-accent data-[state=open]:text-foreground pointer-coarse:h-10";

/* The "+" in the message box: attach files, and the ready-made starting points. */
export function ComposerPlus() {
  const { repo, disabled, run } = useAnalyze();
  const attach = useRef<HTMLButtonElement>(null);
  return (
    <>
    {/* The real attach control stays mounted: one inside the menu would be gone, with its file, as the menu closes. */}
    <ComposerPrimitive.AddAttachment ref={attach} hidden tabIndex={-1} aria-hidden />
    <Menu label="Add to the message" side="top" trigger={
      <button type="button" aria-label="Attach files and starting points" title="Attach files and starting points"
        className="aui-composer-plus flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=open]:bg-accent data-[state=open]:text-foreground">
        <PlusIcon aria-hidden className="size-[18px]" />
      </button>}>
      <MenuItem icon={PaperclipIcon} onSelect={() => attach.current?.click()}>Attach files</MenuItem>
      <MenuSeparator />
      <MenuItem icon={ScanSearchIcon} disabled={disabled} onSelect={() => run(ANALYSES[1].prompt)}>Analyze repo</MenuItem>
      <MenuLabel>{repo ? "Other starting points" : "Choose a repository to use these"}</MenuLabel>
      {ANALYSES.filter((_, i) => i !== 1).map((a) => <MenuItem key={a.title} disabled={disabled} onSelect={() => run(a.prompt)}>{a.title}</MenuItem>)}
    </Menu>
    </>
  );
}

/* The empty chat, above the message box: a short greeting, and for the chosen repository a few ways to begin. */
/* Where a key for each provider is made. */
const KEY_PAGES = [["Anthropic", "https://platform.claude.com/settings/keys"], ["OpenAI", "https://platform.openai.com/api-keys"], ["Google Gemini", "https://aistudio.google.com/apikey"]] as const;

/* A member's first screen: GitHub is connected by signing in; what is missing is an AI key of their own. Gone once any key is saved. */
function KeyNudge() {
  const { auth, openSettings } = useControls();
  const { view } = useProviders();
  if (!auth.member || !view) return null;
  const hasKey = !!auth.claude?.tail || view.providers.some((p) => p.id !== CLAUDE && p.hasKey);
  if (hasKey) return null;
  const go = (section: "account" | "providers") => { requestSettingsSection(section); openSettings(); };
  return (
    <section data-tour="aikey" aria-label="Add an AI key" className="mb-4 flex w-full max-w-xl flex-col gap-2.5 self-center rounded-xl border bg-card p-4 text-left text-[13px] leading-relaxed">
      {auth.connected && <p className="flex items-center gap-2 text-muted-foreground"><CheckIcon aria-hidden className="size-4 shrink-0 text-success" /><span className="min-w-0 [overflow-wrap:anywhere]">GitHub is connected{auth.login ? <> as <span className="text-foreground">@{auth.login}</span></> : null}. Your repositories are below.</span></p>}
      <h3 className="text-[15px] font-semibold leading-snug">Add an AI key to start chatting</h3>
      <p className="text-muted-foreground">The chat answers with an AI account of your own. Add an API key from one provider; what you send in a chat goes to that provider and is charged to your account there. The board works without one, as a board over your issues.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => go("account")}>Add an Anthropic key</Button>
        <Button type="button" variant="outline" onClick={() => go("providers")}>Add an OpenAI or Gemini key</Button>
      </div>
      <p className="text-[12.5px] text-muted-foreground">Get a key: {KEY_PAGES.map(([name, href], i) => <span key={name}>{i > 0 && ", "}<a className="font-medium text-foreground underline underline-offset-2" href={href} target="_blank" rel="noopener noreferrer">{name}</a></span>)}. Your key is stored for you alone. <a className="underline underline-offset-2" href="/privacy" target="_blank" rel="noopener">What this board stores</a></p>
    </section>
  );
}

export function ChatWelcome() {
  const { pickRepo } = useControls();
  const { repo, disabled, run } = useAnalyze();
  return (
    <div className="mb-5 flex flex-col items-center gap-1.5 px-2 text-center">
      <KeyNudge />
      <h2 className="fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-[26px] font-medium leading-tight tracking-tight duration-200 motion-reduce:animate-none">What should we build?</h2>
      <p className="flex max-w-full flex-wrap items-center justify-center gap-x-0.5 text-sm text-muted-foreground">
        {repo && <span>Planning for</span>}
        <button type="button" data-tour="repo" onClick={pickRepo} aria-label={repo ? `Repository ${repo}. Change` : "Choose a repository"} className={cn(QUIET, repo ? "text-foreground" : "text-foreground underline decoration-foreground/30 underline-offset-4")}>
          <span className="truncate">{repo || "Choose a repository"}</span><ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </p>
      {/* Holds its place until a repository is chosen, so choosing one moves nothing. */}
      <ul aria-label="Starting points" className={cn("mt-2.5 flex flex-wrap justify-center gap-1.5", !repo && "invisible")}>
        {ANALYSES.slice(0, 4).map((a) => (
          <li key={a.title}>
            <button type="button" disabled={disabled} title={a.title} onClick={() => run(a.prompt)}
              className="h-7 rounded-full border px-3 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50 pointer-coarse:h-11 pointer-coarse:px-4">{a.short}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const SHOWN = 6;
/* The empty chat, under the message box: the repositories to start from. Those of the latest chats come first, then the
   ones that changed last on GitHub. */
export function ChatStarters() {
  const { repos, reposLoading, chooseRepo, pickRepo } = useControls();
  const { repo } = useAnalyze();
  const { list } = useConversations();
  const rows = useMemo(() => {
    const known = new Map(repos.map((r) => [r.name.toLowerCase(), r]));
    const last = new Map<string, number>(); // the list is newest first
    for (const c of list) if (c.repo && !last.has(c.repo.toLowerCase())) last.set(c.repo.toLowerCase(), c.updatedAt);
    const names = new Map<string, string>();
    for (const n of [...list.map((c) => c.repo), ...repos.map((r) => r.name)]) if (n && !names.has(n.toLowerCase())) names.set(n.toLowerCase(), n);
    return [...names].slice(0, SHOWN).map(([key, n]) => ({ name: known.get(key)?.name ?? n, private: known.get(key)?.private, at: last.get(key) }));
  }, [repos, list]);
  if (!rows.length && !reposLoading) return null;
  return (
    <section aria-label="Repositories to start from" className="mt-3 w-full">
      <div className="flex items-center justify-between px-2.5 pb-1">
        <h3 className="text-xs font-medium text-muted-foreground">Your repositories</h3>
        <button type="button" onClick={pickRepo} className={cn(QUIET, "-mr-1.5 text-xs text-muted-foreground")}>See all</button>
      </div>
      {!rows.length ? <div aria-hidden className="flex flex-col gap-2 px-2.5 py-1">{[52, 40, 60].map((w) => <Skeleton key={w} className="h-5" style={{ width: `${w}%` }} />)}</div> : (
        <ul className="grid gap-x-2 @[36rem]:grid-cols-2">
          {rows.map((r) => {
            const [owner, name] = r.name.split("/"); const on = r.name.toLowerCase() === repo.toLowerCase();
            return (
              <li key={r.name} className="min-w-0">
                <button type="button" aria-pressed={on} title={r.name} onClick={() => chooseRepo(r.name)}
                  className={cn("flex h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-start text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 pointer-coarse:h-12", on && "bg-accent")}>
                  <FolderGit2Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate">{name}</span>
                  <span className="min-w-0 shrink-[3] truncate text-xs text-muted-foreground">{owner}</span>
                  {r.private && <LockIcon role="img" aria-label="Private" className="size-3 shrink-0 text-muted-foreground" />}
                  <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground">{on ? <CheckIcon role="img" aria-label="Chosen" className="size-4" /> : r.at ? <><span className="sr-only">last chat </span>{ago(new Date(r.at).toISOString())}</> : null}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* Under the message box: provider problems, then one plain line. A short note on the left; the model, whether writes
   wait for approval, and the GitHub account on the right. */
export function ComposerFooter() {
  const { auth, actor, autoApprove, setAutoApprove, changeActor, changeClaudeModel, openSettings, openSignIn } = useControls();
  const { view } = useProviders();
  const { provider } = useSelection();
  const typingCommand = useAuiState((s) => s.composer.text.startsWith("/"));
  const choices = actor?.candidates.filter((c) => c.login) ?? [];
  const planner = auth.chatMode !== "classic";
  const claude = auth.claude ? `${auth.claude.label}${auth.claude.tail ? ` ${auth.claude.tail}` : ""}${auth.claude.billing === "api" ? ", API billing" : ""}` : "";
  return (
    <div className="-mt-2 flex flex-col gap-1.5">
      <ProviderNotice onOpenSettings={openSettings} />
      {typingCommand && <p className="px-1 text-xs text-muted-foreground"><span className="font-mono text-foreground/80">/login</span> signs in to the selected provider. Or name one: <span className="font-mono">/login openai</span>, <span className="font-mono">/login github</span>.</p>}
      <div className="flex min-h-7 flex-wrap items-center justify-end gap-x-0.5 gap-y-1 text-xs text-muted-foreground">
        <span className="mr-auto hidden min-w-0 truncate pl-1 @[34rem]:inline" title={planner ? "This chat plans with you and creates issues only. It has no tool that commits files: code is written by the delivery loop from the issues you approve here." : undefined}>
          {planner ? "Plans and creates issues. It does not write code." : "Check each change before you approve it."}
        </span>
        <ProviderPicker claudeModel={auth.claude?.model ?? ""} claudeSignIn={claude} onClaudeModel={changeClaudeModel} onOpenSettings={openSettings} onSignIn={() => openSignIn({ target: resolveTarget("", provider, view) ?? "" })} />
        <button type="button" aria-pressed={autoApprove} aria-label="Auto-approve writes" onClick={() => setAutoApprove(!autoApprove)}
          title={autoApprove ? `Auto-approve is on: this chat writes to GitHub without asking.${auth.member ? " It still asks before deleting, closing, or creating many issues at once." : ""} Click to turn it off.` : `Auto-approve is off: you approve each change. Click to turn it on.${auth.member ? " With it on, the chat still asks before deleting, closing, or creating many issues at once." : ""}`}
          className={cn(QUIET, autoApprove && "bg-amber-500/15 font-medium text-amber-800 hover:bg-amber-500/25 hover:text-amber-900 dark:text-amber-200 dark:hover:text-amber-100")}>
          {autoApprove && <ZapIcon aria-hidden className="size-3.5 shrink-0 fill-current" />}
          <span className="truncate">{autoApprove ? "Auto-approve on" : "Ask before writing"}</span>
        </button>
        {actor && (choices.length > 1 ? (
          <Menu label="GitHub account used for this repository" side="top" align="end" trigger={
            <button type="button" aria-label={`GitHub writes are made as @${actor.login}. Change`} title={`Issues and comments made from this chat are attributed to @${actor.login}`} className={QUIET}><span className="truncate">@{actor.login}</span><ChevronDownIcon aria-hidden className="size-3 shrink-0" /></button>}>
            <MenuLabel>GitHub writes in {actor.repo} are made as</MenuLabel>
            {choices.map((c) => <MenuChoice key={c.login} checked={c.login === actor.login} onSelect={() => { if (c.login !== actor.login) changeActor(c.login); }} hint={c.role}>@{c.login}</MenuChoice>)}
          </Menu>
        ) : <span className="truncate px-1.5" title={`Issues and comments made from this chat are attributed to @${actor.login}`}><span className="sr-only">GitHub writes are made as </span>@{actor.login}</span>)}
      </div>
    </div>
  );
}
