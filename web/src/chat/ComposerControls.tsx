import { createContext, useContext, useRef } from "react";
import { ComposerPrimitive, useAuiState } from "@assistant-ui/react";
import { ChevronDownIcon, PaperclipIcon, PlusIcon, ScanSearchIcon, ZapIcon } from "lucide-react";
import { Menu, MenuChoice, MenuItem, MenuLabel, MenuSeparator } from "@/components/menu";
import type { Auth, RepoAccount } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useProviders, useSelection } from "@/settings/providers";
import { ANALYSES, useAnalyze } from "./Analyze";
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
  pickRepo: () => void;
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

/* The empty chat, above the message box: a short greeting and the repository, which is chosen here. */
export function ChatWelcome() {
  const { pickRepo } = useControls();
  const { repo } = useAnalyze();
  return (
    <div className="mb-6 flex flex-col items-center gap-1.5 px-2 text-center">
      <h2 className="fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-[26px] font-medium leading-tight tracking-tight duration-200 motion-reduce:animate-none">What should we build?</h2>
      <p className="flex max-w-full flex-wrap items-center justify-center gap-x-0.5 text-sm text-muted-foreground">
        {repo && <span>Planning for</span>}
        <button type="button" data-tour="repo" onClick={pickRepo} aria-label={repo ? `Repository ${repo}. Change` : "Choose a repository"} className={cn(QUIET, repo ? "text-foreground" : "text-foreground underline decoration-foreground/30 underline-offset-4")}>
          <span className="truncate">{repo || "Choose a repository"}</span><ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </p>
    </div>
  );
}

/* The empty chat, under the message box: a few quiet ways to begin. */
export function ChatStarters() {
  const { disabled, run } = useAnalyze();
  return (
    <ul aria-label="Starting points" className="mx-auto flex w-full max-w-xl flex-col">
      {ANALYSES.slice(0, 4).map((a) => (
        <li key={a.title} className="border-b border-border/70 last:border-0">
          <button type="button" disabled={disabled} onClick={() => run(a.prompt)}
            className="flex min-h-10 w-full items-center rounded-lg px-2.5 text-start text-sm text-muted-foreground outline-none transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none pointer-coarse:min-h-11">
            {a.title}
          </button>
        </li>
      ))}
    </ul>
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
          title={autoApprove ? "Auto-approve is on: this chat writes to GitHub without asking. Click to turn it off." : "Auto-approve is off: you approve each change. Click to turn it on."}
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
