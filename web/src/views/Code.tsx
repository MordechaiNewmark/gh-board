import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeftIcon, ChevronRightIcon, ExternalLinkIcon, FileCode2Icon, FileIcon, FolderIcon, FolderOpenIcon, Loader2Icon, PlusIcon, SparklesIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, Menu, MenuItem } from "@/components/issue-bits";
import { useViewChanged } from "@/components/toasts";
import { cn } from "@/lib/utils";
import { api, errMsg, q, type RepoFile, type TreeEntry } from "@/lib/api";

type Dir = { open: boolean; items: TreeEntry[] };
type Props = { repo: string; onNewIssue: (file: RepoFile) => void; onAsk: (file: RepoFile) => void };

export function Code({ repo, onNewIssue, onAsk }: Props) {
  useViewChanged();
  const [tree, setTree] = useState<Record<string, Dir>>({});
  const [file, setFile] = useState<RepoFile | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [busyDir, setBusyDir] = useState<string | null>(null);
  const [error, setError] = useState("");

  const loadDir = async (path: string) => {
    setBusyDir(path);
    try {
      const items = await api<TreeEntry[]>(`/api/tree?repo=${q(repo)}&path=${q(path)}`);
      setTree((t) => ({ ...t, [path]: { open: true, items } }));
    } catch (e) { setError(errMsg(e)); }
    setBusyDir((b) => (b === path ? null : b));
  };
  useEffect(() => { setTree({}); setFile(null); setError(""); setPending(null); void loadDir(""); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [repo]);

  const toggle = (path: string) => (tree[path] ? setTree((t) => ({ ...t, [path]: { ...t[path], open: !t[path].open } })) : void loadDir(path));
  const open = async (path: string) => {
    setPending(path);
    try { setFile(await api<RepoFile>(`/api/file?repo=${q(repo)}&path=${q(path)}`)); }
    catch (e) { setFile({ path, content: errMsg(e), url: "" }); }
    setPending((p) => (p === path ? null : p));
  };

  const list = (path: string, depth: number): ReactNode =>
    (tree[path]?.items ?? []).map((e) => {
      const isDir = e.type === "dir";
      const isOpen = isDir && !!tree[e.path]?.open;
      const selected = (pending ?? file?.path) === e.path;
      return (
        <li key={e.path} role="treeitem" aria-expanded={isDir ? isOpen : undefined} aria-selected={selected}>
          <button
            type="button"
            className={cn("flex min-h-7 w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[13px] outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:min-h-11 pointer-coarse:text-sm", selected && "bg-selected hover:bg-selected")}
            style={{ paddingLeft: 6 + depth * 14 }}
            onClick={() => (isDir ? toggle(e.path) : void open(e.path))}
          >
            {isDir ? <ChevronRightIcon aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} /> : <span className="size-3.5 shrink-0" />}
            {busyDir === e.path || pending === e.path ? <Loader2Icon aria-hidden className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
              : isDir ? (isOpen ? <FolderOpenIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /> : <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />)
              : <FileIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
            <span className="truncate">{e.name}</span>
          </button>
          {isOpen && <ul role="group">{list(e.path, depth + 1)}</ul>}
        </li>
      );
    });

  const lines = file ? file.content.split("\n") : [];
  const rootLoading = !tree[""] && !error;

  return (
    <div className="@container h-full min-h-0">
    <div className="flex h-full min-h-0 flex-col @[720px]:flex-row">
      {/* In a narrow space (a phone, the panel beside the chat) the tree and the file take turns: one screen each. */}
      <div className={cn("scroll-thin min-h-0 flex-1 overflow-auto px-1.5 pb-3 @[720px]:w-64 @[720px]:flex-none @[720px]:border-r md:px-3", file && "hidden @[720px]:block")}>
        {error ? <p className="p-2 text-[13px] text-destructive">{error}</p>
          : rootLoading ? <div className="flex flex-col gap-2 p-2" aria-busy="true">{[60, 45, 70, 50, 65, 40].map((w, k) => <Skeleton key={k} className="h-3.5" style={{ width: `${w}%` }} />)}</div>
          : <ul role="tree" aria-label="Repository files">{list("", 0)}</ul>}
      </div>
      <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", !file && "hidden @[720px]:flex")}>
        {file ? (
          <>
            <div className="flex min-h-10 shrink-0 items-center gap-1 border-b px-3 py-1">
              <Button size="icon-sm" variant="ghost" className="-ml-1.5 @[720px]:hidden" aria-label="Back to files" onClick={() => setFile(null)}><ArrowLeftIcon /></Button>
              <span className="min-w-0 flex-1 break-all font-mono text-[12.5px] text-muted-foreground">{file.path}</span>
              <Button size="sm" variant="ghost" onClick={() => onAsk(file)}><SparklesIcon />Ask Claude</Button>
              <Menu label={`More for ${file.path}`}>
                <MenuItem onSelect={() => onNewIssue(file)}><PlusIcon />New issue about this file</MenuItem>
                {file.url && <MenuItem asChild><a href={file.url} target="_blank" rel="noopener"><ExternalLinkIcon />Open on GitHub</a></MenuItem>}
              </Menu>
            </div>
            <div className="scroll-thin flex min-h-0 flex-1 items-start overflow-auto font-mono text-[12.5px] leading-[1.6]">
              <pre aria-hidden className="sticky left-0 shrink-0 select-none bg-background px-3 py-3 text-right text-muted-foreground/60">{lines.map((_, i) => i + 1).join("\n")}</pre>
              <pre className="min-w-0 flex-1 px-4 py-3">{file.content}{file.truncated ? "\n… truncated" : ""}</pre>
            </div>
          </>
        ) : (
          <EmptyState icon={<FileCode2Icon />} title="Pick a file to read it">Claude can read the same files when you ask in chat.</EmptyState>
        )}
      </div>
    </div>
    </div>
  );
}
