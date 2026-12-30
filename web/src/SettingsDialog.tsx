import { useEffect, useRef, useState } from "react";
import { Tabs } from "radix-ui";
import { ArrowLeftIcon, BellIcon, SunriseIcon, ChevronRightIcon, FolderGit2Icon, KeyRoundIcon, LogOutIcon, MonitorIcon, SmartphoneIcon, SparklesIcon, UsersIcon, type LucideIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ClaudeSection } from "./settings/ClaudeSection";
import { ProvidersSection } from "./settings/ProvidersSection";
import { FolderSection } from "./settings/FolderSection";
import { ConnectorSection } from "./settings/ConnectorSection";
import { TunnelSection } from "./settings/TunnelSection";
import { NotifySection } from "./settings/NotifySection";
import { SessionSection } from "./settings/SessionSection";
import { UsersSection } from "./settings/UsersSection";
import { BriefSection } from "./daily/BriefSection";
import { CLAUDE, useSelection } from "./settings/providers";
import { takeSettingsSection, type SectionId } from "./settings/bits";

/* passwordEmail: the email of someone signed in with a password, who can change it under Sign-in session. */
type Props = { open: boolean; repo: string; member?: boolean; passwordEmail?: string; onOpenChange: (open: boolean) => void; onChanged: () => void };
type Info = { hosted: boolean; signedIn: boolean };

const SECTIONS: { id: SectionId; label: string; icon: LucideIcon }[] = [
  { id: "account", label: "Account and models", icon: SparklesIcon },
  { id: "providers", label: "Providers", icon: KeyRoundIcon },
  { id: "remote", label: "Remote access", icon: SmartphoneIcon },
  { id: "repos", label: "Repositories", icon: FolderGit2Icon },
  { id: "hosted", label: "Hosted board", icon: MonitorIcon },
  { id: "notify", label: "Notifications", icon: BellIcon },
  { id: "brief", label: "Morning brief", icon: SunriseIcon },
  { id: "users", label: "Users", icon: UsersIcon },
  { id: "session", label: "Sign-in session", icon: LogOutIcon },
];
const LOCAL_ONLY: SectionId[] = ["remote", "repos", "hosted", "notify"];

/**
 * Settings, as two panes: the sections on the left, the chosen one on the right. On a phone the list comes first and a
 * section opens over it with a back control. A section that does not apply here (hosted board, member, no sign-in) is not listed.
 * Users is the owner's alone.
 */
export function SettingsDialog({ open, repo, member, passwordEmail, onOpenChange, onChanged }: Props) {
  const [info, setInfo] = useState<Info | null>(null);
  const [section, setSection] = useState<SectionId>("account");
  const [phone, setPhone] = useState<"list" | "pane">("list");
  const sel = useSelection();
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // Where to land: what the caller asked for, else the providers when the chat runs on one, else the account.
    const asked = takeSettingsSection();
    setSection(asked ?? (sel.provider !== CLAUDE ? "providers" : "account"));
    setPhone(asked ? "pane" : "list");
    let live = true;
    void Promise.all([
      api<{ hosted?: boolean }>("/api/tunnel").catch(() => ({ hosted: false })),
      api<{ signedIn?: boolean }>("/api/session").catch(() => ({ signedIn: false })),
    ]).then(([t, s]) => { if (live) setInfo({ hosted: !!t.hosted, signedIn: !!s.signedIn }); });
    return () => { live = false; };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = SECTIONS.filter((s) => (s.id === "session" ? !!info?.signedIn : s.id === "users" ? !!info && !member : LOCAL_ONLY.includes(s.id) ? !!info && !info.hosted && !member : true));
  const current = shown.some((s) => s.id === section) ? section : "account";
  // A section loads and polls only while it is the one on screen.
  const on = (id: SectionId) => open && current === id;
  const back = () => { setPhone("list"); requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[data-state="active"]')?.focus()); };
  const pane = "scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto px-5 pb-6 pt-5 outline-none data-[state=inactive]:hidden max-md:px-4 max-md:pt-1";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(680px,88dvh)] gap-0 overflow-hidden p-0 sm:max-w-[860px]">
        <Tabs.Root orientation="vertical" value={current} onValueChange={(v) => setSection(v as SectionId)} className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
          <div className={cn("flex min-h-0 flex-col max-md:flex-1 md:w-[216px] md:shrink-0 md:border-r md:bg-sidebar", phone === "pane" && "max-md:hidden")}>
            <div className="px-4 pb-2 pt-4">
              <DialogTitle>Settings</DialogTitle>
              <DialogDescription className="sr-only">Choose a section on the left; its settings show on the right.</DialogDescription>
            </div>
            <Tabs.List ref={list} aria-label="Settings sections" className="scroll-thin flex min-h-0 flex-col gap-0.5 overflow-y-auto px-2 pb-3">
              {shown.map((s) => (
                <Tabs.Trigger key={s.id} value={s.id} onClick={() => setPhone("pane")}
                  className="flex min-h-8 shrink-0 items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] text-foreground outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40 md:data-[state=active]:bg-selected max-md:min-h-12 max-md:text-[15px]">
                  <s.icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{s.label}</span>
                  <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground md:hidden" />
                </Tabs.Trigger>
              ))}
            </Tabs.List>
          </div>

          <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", phone === "list" && "max-md:hidden")}>
            <button type="button" onClick={back} className="ml-2 mt-2 flex min-h-11 items-center gap-1.5 self-start rounded-lg px-2 text-[15px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 md:hidden">
              <ArrowLeftIcon aria-hidden className="size-4" />Settings
            </button>
            <Tabs.Content forceMount value="account" className={pane}><ClaudeSection open={open} member={member} hosted={info?.hosted} onChanged={onChanged} /></Tabs.Content>
            <Tabs.Content forceMount value="providers" className={pane}><ProvidersSection member={member} /></Tabs.Content>
            {shown.some((s) => s.id === "remote") && <Tabs.Content forceMount value="remote" className={pane}><TunnelSection open={on("remote")} /></Tabs.Content>}
            {shown.some((s) => s.id === "repos") && <Tabs.Content forceMount value="repos" className={pane}><FolderSection open={on("repos")} repo={repo} /></Tabs.Content>}
            {shown.some((s) => s.id === "hosted") && <Tabs.Content forceMount value="hosted" className={pane}><ConnectorSection open={on("hosted")} /></Tabs.Content>}
            {shown.some((s) => s.id === "notify") && <Tabs.Content forceMount value="notify" className={pane}><NotifySection open={on("notify")} /></Tabs.Content>}
            <Tabs.Content forceMount value="brief" className={pane}><BriefSection open={on("brief")} member={member} /></Tabs.Content>
            {shown.some((s) => s.id === "users") && <Tabs.Content forceMount value="users" className={pane}><UsersSection open={on("users")} /></Tabs.Content>}
            {shown.some((s) => s.id === "session") && <Tabs.Content forceMount value="session" className={pane}><SessionSection open={on("session")} passwordEmail={passwordEmail} member={member} /></Tabs.Content>}
          </div>
        </Tabs.Root>
      </DialogContent>
    </Dialog>
  );
}
