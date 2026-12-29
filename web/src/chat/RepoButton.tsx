import { ArrowLeftRightIcon, ChevronDownIcon, CircleAlertIcon, CopyIcon, DownloadIcon, KanbanIcon, Loader2Icon, SquarePenIcon } from "lucide-react";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "@/components/menu";
import { cn } from "@/lib/utils";
import { linkedOf, useWorkspace } from "@/lib/workspace";
import { cloneRepo, copyText } from "./actions";

type Props = {
  repo: string; account?: string; className?: string;
  onPick: () => void; onBoard?: () => void; onNewChat?: () => void;
  onToast: (text: string, kind?: "error" | "info") => void;
};

/* The repository of a chat or board, as quiet text in the header. Its menu holds where it is cloned, and what there is to
   do about the clone; progress and problems show on the button itself. */
export function RepoButton({ repo, account, className, onPick, onBoard, onNewChat, onToast }: Props) {
  const place = useWorkspace();
  const look = cn("flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 text-sm text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=open]:bg-accent data-[state=open]:text-foreground pointer-coarse:h-11", className);
  if (!repo) return <button type="button" data-tour="repo" onClick={onPick} className={look}><span className="truncate">Choose a repository</span><ChevronDownIcon aria-hidden className="size-3.5 shrink-0" /></button>;
  const link = linkedOf(place, repo);
  const [owner, name] = repo.split("/");
  const trouble = link?.state === "missing" || link?.state === "failed";
  const status = link?.state === "cloning" ? link.text || "Cloning" : link?.state === "missing" ? "The linked folder is missing" : link?.state === "failed" ? link.text || "Not cloned" : "";
  const clone = () => { if (link) void cloneRepo(link, !!place.computer?.paired, onToast); };
  return (
    <Menu label={`Repository ${repo}`} trigger={
      <button type="button" data-tour="repo" aria-label={`Repository ${repo}${status ? `. ${status}` : ""}`} title={status || repo} className={look}>
        <span className="truncate">{name}</span>
        {link?.state === "cloning" && <Loader2Icon aria-hidden className="size-3.5 shrink-0 animate-spin text-live motion-reduce:animate-none" />}
        {trouble && <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />}
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
      </button>}>
      <MenuLabel><span className="text-foreground">{owner} / {name}</span>{account && <><br />GitHub account @{account}</>}</MenuLabel>
      <MenuSeparator />
      {link?.state === "linked" && <><MenuLabel>Cloned to <span className="font-mono text-[11.5px] text-foreground/80">{link.path}</span></MenuLabel><MenuItem icon={CopyIcon} onSelect={() => void copyText(link.path, onToast)}>Copy folder path</MenuItem></>}
      {link?.state === "cloning" && <MenuLabel>{status}</MenuLabel>}
      {link?.state === "missing" && <MenuLabel>Folder not found: <span className="font-mono text-[11.5px]">{link.path}</span>. Put it back, or unlink it in Settings.</MenuLabel>}
      {link?.state === "failed" && <><MenuLabel>{status}</MenuLabel><MenuItem icon={DownloadIcon} onSelect={clone}>{link.big ? "Clone now" : "Try the clone again"}</MenuItem></>}
      {!link && <MenuLabel>Not cloned yet. The first message in a chat clones it.</MenuLabel>}
      <MenuSeparator />
      {onBoard && <MenuItem icon={KanbanIcon} onSelect={onBoard}>Open board</MenuItem>}
      {onNewChat && <MenuItem icon={SquarePenIcon} onSelect={onNewChat}>New chat in this repo</MenuItem>}
      <MenuItem icon={ArrowLeftRightIcon} onSelect={onPick}>Change repository</MenuItem>
    </Menu>
  );
}
