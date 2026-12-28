import { useEffect, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errMsg } from "@/lib/api";
import { refreshComputer, setComputer, useWorkspace, type Computer } from "@/lib/workspace";

type Connector = { hosted?: boolean; local: boolean; paired: boolean; address: string; connected: boolean; error: string };
const Problem = ({ text }: { text: string }) => <p role="alert" className="text-[13px] text-destructive [overflow-wrap:anywhere]">{text}</p>;

/* Settings > Remote access, on your own computer: let the hosted board read code here. */
export function ConnectorSection({ open }: { open: boolean }) {
  const [c, setC] = useState<Connector | null>(null);
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) { setError(""); setCode(""); return; }
    let live = true;
    const load = () => api<Connector>("/api/connector", undefined, { background: true }).then((r) => { if (live) setC(r); }).catch(() => {});
    void load();
    const t = window.setInterval(load, 4000);
    return () => { live = false; window.clearInterval(t); };
  }, [open]);
  const run = async (path: string, body: unknown) => {
    setBusy(true); setError("");
    try { const r = await api<Connector>(path, body); setC({ ...r, local: true }); setCode(""); } catch (e) { setError(errMsg(e)); }
    setBusy(false);
  };
  if (!c || c.hosted) return null;
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Hosted board</h3>
        <p className="text-xs font-medium">{c.paired ? (c.connected ? "Connected" : c.error ? "Not connected" : "Connecting…") : "Off"}</p>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">Let your hosted gh-board search and read the committed code of repositories cloned here, and clone more. It cannot run commands or change files. This computer calls out to it, so no port is opened.</p>
      {c.paired ? (
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 rounded-lg border bg-muted/50 px-3 py-2 font-mono text-xs [overflow-wrap:anywhere]">{c.address}</code>
          {c.local && <Button type="button" variant="outline" disabled={busy} onClick={() => void run("/api/connector/unpair", {})}>{busy && <Loader2Icon className="animate-spin" />}Disconnect</Button>}
        </div>
      ) : c.local ? (
        <form className="grid gap-2 sm:grid-cols-[1fr_11rem_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); void run("/api/connector/pair", { address, code }); }}>
          <div className="flex flex-col gap-1.5"><Label htmlFor="board-address">Address</Label><Input id="board-address" inputMode="url" autoComplete="off" spellCheck={false} placeholder="your-board.vercel.app" value={address} onChange={(e) => setAddress(e.target.value)} /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="board-code">Code</Label><Input id="board-code" autoComplete="off" spellCheck={false} placeholder="XXXX-XXXX-XXXX" className="font-mono uppercase" value={code} onChange={(e) => setCode(e.target.value)} /></div>
          <Button type="submit" disabled={busy || !address.trim() || !code.trim()} className="bg-brand text-brand-foreground hover:bg-brand/90">{busy && <Loader2Icon className="animate-spin" />}Connect</Button>
          <p className="text-xs text-muted-foreground sm:col-span-3">On the hosted board, choose “Connect a computer” in the sidebar to get a code.</p>
        </form>
      ) : <p className="text-xs text-muted-foreground">Set this up on the computer running gh-board.</p>}
      {(error || c.error) && <Problem text={error || c.error} />}
    </section>
  );
}

/* On the hosted board: pair a computer, or see the one that is paired. */
export function ComputerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { computer } = useWorkspace();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const paired = !!computer?.paired;
  useEffect(() => {
    if (!open) { setCode(""); setError(""); return; }
    void refreshComputer();
    const t = window.setInterval(() => void refreshComputer(), 3000);
    return () => window.clearInterval(t);
  }, [open]);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(""); try { await fn(); } catch (e) { setError(errMsg(e)); } setBusy(false); };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-4 rounded-xl sm:max-w-md">
        <DialogHeader className="min-w-0">
          <DialogTitle className="text-base">{paired ? computer!.name : "Connect a computer"}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{paired
            ? `${computer!.online ? "Online" : "Offline. Start gh-board on it and keep it awake"}. Chat can search and read the committed code of repositories cloned there${computer!.folder ? `, in ${computer!.folder}` : ""}.`
            : "Let chat on this board search the code on your own computer. It must be running gh-board."}</DialogDescription>
        </DialogHeader>
        {paired ? (
          <div><Button type="button" variant="outline" disabled={busy} onClick={() => void run(async () => { setComputer(await api<Computer>("/api/computer/unpair", {})); })}>{busy && <Loader2Icon className="animate-spin" />}Disconnect it</Button></div>
        ) : code ? (
          <div className="flex flex-col gap-3 text-[13px] leading-relaxed">
            <p>On that computer, open gh-board, then <b>Settings &gt; Hosted board</b>. Enter this address and code:</p>
            <dl className="rounded-lg border bg-muted/50 px-3 py-2 font-mono"><dt className="sr-only">Address</dt><dd className="[overflow-wrap:anywhere]">{window.location.host}</dd><dt className="sr-only">Code</dt><dd className="mt-1 text-lg font-semibold tracking-wider">{code}</dd></dl>
            <p className="text-xs text-muted-foreground">The code works once, for 10 minutes. Anyone who has it can connect their computer to your chats, so do not share it.</p>
          </div>
        ) : <div><Button type="button" disabled={busy || computer?.database === false} onClick={() => void run(async () => setCode((await api<{ code: string }>("/api/computer/code", {})).code))} className="bg-brand text-brand-foreground hover:bg-brand/90">{busy && <Loader2Icon className="animate-spin" />}Get a code</Button>
          {computer?.database === false && <p className="mt-2 text-xs text-muted-foreground">This needs a database. In the Vercel project open Storage, add an Upstash Redis database, then redeploy.</p>}</div>}
        {error && <Problem text={error} />}
      </DialogContent>
    </Dialog>
  );
}
