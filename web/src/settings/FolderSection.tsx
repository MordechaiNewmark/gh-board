import { useEffect, useState } from "react";
import { ChevronLeftIcon, FolderIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errMsg, q } from "@/lib/api";
import { setWorkspace, useWorkspace, type Workspace } from "@/lib/workspace";

type Listing = { path: string; parent: string | null; folders: { name: string; path: string }[] };
const Problem = ({ text }: { text: string }) => <p role="alert" className="text-[13px] text-destructive [overflow-wrap:anywhere]">{text}</p>;

/* Type a folder, or walk to it. A browser cannot hand over a full path, so the server lists folder names. */
function FolderPicker({ initial, action, busy, onPick }: { initial: string; action: string; busy: boolean; onPick: (path: string) => void }) {
  const [path, setPath] = useState(initial);
  const [at, setAt] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const walk = async (to: string) => {
    setError("");
    try { const l = await api<Listing>(`/api/workspace/browse?path=${q(to)}`); setAt(l); setPath(l.path); } catch (e) { setError(errMsg(e)); }
  };
  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (path.trim()) onPick(path.trim()); }}>
      <Label htmlFor={`folder-${action}`} className="sr-only">Folder</Label>
      <div className="flex flex-wrap gap-2">
        <Input id={`folder-${action}`} spellCheck={false} autoComplete="off" className="min-w-0 flex-1 basis-56 font-mono text-[13px] md:text-[13px]" value={path} onChange={(e) => setPath(e.target.value)} />
        <Button type="button" variant="outline" onClick={() => (at ? setAt(null) : void walk(""))}>{at ? "Close" : "Browse"}</Button>
        <Button type="submit" disabled={busy || !path.trim()} className="bg-brand text-brand-foreground hover:bg-brand/90">{busy && <Loader2Icon className="animate-spin" />}{action}</Button>
      </div>
      {at && (
        <div className="scroll-thin max-h-52 overflow-y-auto rounded-lg border bg-background p-1">
          {at.parent && <button type="button" onClick={() => void walk(at.parent!)} className="flex min-h-8 w-full items-center gap-2 rounded px-2 text-left text-[13px] hover:bg-accent pointer-coarse:min-h-11"><ChevronLeftIcon aria-hidden className="size-3.5" />Up one folder</button>}
          {at.folders.map((f) => <button key={f.path} type="button" onClick={() => void walk(f.path)} className="flex min-h-8 w-full items-center gap-2 rounded px-2 text-left text-[13px] hover:bg-accent pointer-coarse:min-h-11"><FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{f.name}</span></button>)}
          {!at.folders.length && <p className="px-2 py-1.5 text-xs text-muted-foreground">No folders in here.</p>}
        </div>
      )}
      {error && <Problem text={error} />}
    </form>
  );
}

function useFolder() {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [create, setCreate] = useState("");
  const run = async (name: string, path: string, body: unknown) => {
    if (busy) return false;
    setBusy(name); setError("");
    try { setWorkspace(await api<Workspace>(path, body)); setCreate(""); return true; }
    catch (e) { setError(errMsg(e)); return false; } finally { setBusy(""); }
  };
  const choose = async (path: string, make = false) => {
    const ok = await run("root", "/api/workspace/root", { path, create: make });
    if (!ok) setCreate(path);
    return ok;
  };
  return { busy, error, create, run, choose };
}
/* A folder that is not there yet is made only after a second click. */
function CreateOffer({ f, onDone }: { f: ReturnType<typeof useFolder>; onDone?: () => void }) {
  if (!f.error) return null;
  if (!/does not exist yet/.test(f.error) || !f.create) return <Problem text={f.error} />;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-[13px]">
      <span className="min-w-0 [overflow-wrap:anywhere]">{f.create} does not exist yet.</span>
      <Button type="button" size="sm" variant="outline" disabled={!!f.busy} onClick={async () => { if (await f.choose(f.create, true)) onDone?.(); }}>Create it</Button>
    </div>
  );
}

/* Settings > Remote access: the folder repositories are cloned into, and the clone linked to each. */
export function FolderSection({ open, repo }: { open: boolean; repo: string }) {
  const { ws } = useWorkspace();
  const f = useFolder();
  const [linking, setLinking] = useState(false);
  const [changing, setChanging] = useState(false);
  useEffect(() => { if (open) api<Workspace>("/api/workspace?found=1").then(setWorkspace).catch(() => {}); else { setLinking(false); setChanging(false); } }, [open]);
  if (!ws || ws.hosted) return null;
  const linked = ws.repos.filter((r) => r.path);
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Repositories on this computer</h3>
      <p className="text-xs leading-relaxed text-muted-foreground">When you start working on a repository, it is cloned into this folder as owner/name. Chat reads its committed files only; the delivery loop works in the clone itself.</p>
      {!ws.local ? <p className="text-xs text-muted-foreground">{ws.root ? <code className="font-mono">{ws.root}</code> : "No folder is chosen."} You are connected remotely. Change this on the computer running gh-board.</p> : (
        <>
          {ws.root && !changing ? (
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 rounded-lg border bg-muted/50 px-3 py-2 font-mono text-xs [overflow-wrap:anywhere]">{ws.root}</code>
              <Button type="button" variant="outline" onClick={() => setChanging(true)}>Change</Button>
            </div>
          ) : <FolderPicker initial={ws.root || ws.suggested || ""} action="Use this folder" busy={f.busy === "root"} onPick={(p) => void f.choose(p).then((ok) => ok && setChanging(false))} />}
          <CreateOffer f={f} onDone={() => setChanging(false)} />
          {changing && <p className="text-xs text-muted-foreground">Repositories that are already cloned stay where they are.</p>}

          {!!ws.found?.length && (
            <div className="flex flex-col gap-1.5">
              <h4 className="text-xs font-medium">Clones already in this folder</h4>
              <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-400">Link one to use it instead of a new clone. Agents of the delivery loop run commands in a linked clone, so they can read files there that git ignores, such as .env.</p>
              <ul className="scroll-thin max-h-48 divide-y overflow-y-auto rounded-lg border">
                {ws.found.map((c) => (
                  <li key={c.path} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{c.repo}</span><span className="block truncate font-mono text-muted-foreground" title={c.path}>{c.path}</span></span>
                    <Button type="button" size="sm" variant="outline" disabled={!!f.busy} onClick={() => void f.run(c.path, "/api/workspace/link", c)}>Link</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {linked.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <h4 className="text-xs font-medium">Linked repositories</h4>
              <ul className="scroll-thin max-h-48 divide-y overflow-y-auto rounded-lg border">
                {linked.map((r) => (
                  <li key={r.repo} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{r.repo}{r.state === "missing" && <span className="font-normal text-destructive"> · folder not found</span>}</span><span className="block truncate font-mono text-muted-foreground" title={r.path}>{r.path}</span></span>
                    <Button type="button" size="sm" variant="ghost" title="Forget this folder. Nothing in it is deleted." disabled={!!f.busy} onClick={() => void f.run(r.repo, "/api/workspace/unlink", { repo: r.repo })}>Unlink</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {repo && !linked.some((r) => r.repo.toLowerCase() === repo.toLowerCase()) && (linking ? (
            <div className="flex flex-col gap-1.5">
              <h4 className="text-xs font-medium">Your clone of {repo}</h4>
              <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-400">Agents of the delivery loop will be able to read everything in it, including files git ignores, such as .env.</p>
              <FolderPicker initial="" action="Link this clone" busy={f.busy === "link"} onPick={(path) => void f.run("link", "/api/workspace/link", { repo, path }).then((ok) => ok && setLinking(false))} />
            </div>
          ) : <div><Button type="button" variant="outline" size="sm" onClick={() => setLinking(true)}>Use an existing clone of {repo}</Button></div>)}
        </>
      )}
    </section>
  );
}

const SKIPPED = "gh-board:folder-skipped";
/* First run: asks once where repositories should go. */
export function FolderSetup({ ready }: { ready: boolean }) {
  const { ws } = useWorkspace();
  const f = useFolder();
  const [skipped, setSkipped] = useState(() => { try { return !!localStorage.getItem(SKIPPED); } catch { return true; } });
  const skip = () => { setSkipped(true); try { localStorage.setItem(SKIPPED, "1"); } catch { /* storage unavailable */ } };
  const open = ready && !skipped && !!ws && !ws.hosted && !!ws.local && !ws.root;
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) skip(); }}>
      <DialogContent className="scroll-thin max-h-[92dvh] gap-4 overflow-y-auto rounded-xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-base">Where should your repositories go?</DialogTitle>
          <DialogDescription>gh-board clones a repository into this folder when you start working on it. You can change this later in Settings.</DialogDescription>
        </DialogHeader>
        {open && <FolderPicker initial={ws.suggested || ""} action="Use this folder" busy={!!f.busy} onPick={(p) => void f.choose(p)} />}
        <CreateOffer f={f} />
        <div><Button type="button" variant="ghost" size="sm" onClick={skip}>Not now</Button></div>
      </DialogContent>
    </Dialog>
  );
}
