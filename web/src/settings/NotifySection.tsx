import { useEffect, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { api, errMsg } from "@/lib/api";

type Notify = { enabled: boolean; server: string; topic: string; subscribe: string; kinds: string[]; available: { id: string; label: string }[] };

/* Settings > Phone notifications: a push to the ntfy app when an agent needs you. Hidden on the hosted board, which runs no agents. */
export function NotifySection({ open }: { open: boolean }) {
  const [n, setN] = useState<Notify | null>(null);
  const [hosted, setHosted] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  useEffect(() => {
    if (!open) { setError(""); setSent(false); return; }
    let live = true;
    api<{ hosted?: boolean }>("/api/tunnel").then((t) => { if (live && t.hosted) setHosted(true); }).catch(() => {});
    api<Notify>("/api/notify").then((r) => { if (live) setN(r); }).catch((e) => { if (live) setError(errMsg(e)); });
    return () => { live = false; };
  }, [open]);

  const run = async (name: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(name); setError("");
    try { await fn(); } catch (e) { setError(errMsg(e)); }
    setBusy("");
  };
  const save = (patch: Record<string, unknown>, name = "save") => run(name, async () => { setSent(false); setN(await api<Notify>("/api/notify", patch)); });
  const test = () => run("test", async () => { await api("/api/notify/test", {}); setSent(true); });
  const spin = (name: string) => busy === name && <Loader2Icon className="animate-spin" />;

  if (hosted) return null;
  return (
    <section className="flex flex-col gap-3 border-t pt-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Phone notifications</h3>
        <p className="text-xs font-medium">{n?.enabled ? "On" : "Off"}</p>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">Get a push when an agent needs you, opens a pull request or fails. Messages name the repo and say what happened, never issue text or code. They pass through the ntfy server below.</p>

      {n?.enabled && n.topic && (
        <div className="flex flex-col gap-2">
          <ol className="list-decimal pl-4 text-xs leading-relaxed text-muted-foreground">
            <li>Install the free <b className="font-medium text-foreground">ntfy</b> app on your phone.</li>
            <li>Subscribe to this topic{n.server !== "https://ntfy.sh" && <> on <span className="font-mono">{n.server}</span></>}:</li>
          </ol>
          <code className="rounded-lg border bg-muted/50 px-3 py-2 font-mono text-xs [overflow-wrap:anywhere]">{n.topic}</code>
          <p className="text-xs text-muted-foreground">Anyone who knows the topic can read your notifications. Use New topic if it leaks.</p>
          <div role="group" aria-label="Notify me when" className="flex flex-col gap-1.5">
            {n.available.map((k) => (
              <label key={k.id} className="flex items-center gap-2 text-xs">
                <Checkbox checked={n.kinds.includes(k.id)} disabled={!!busy}
                  onCheckedChange={(v) => void save({ kinds: v ? [...n.kinds, k.id] : n.kinds.filter((x) => x !== k.id) })} />
                {k.label}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={!!busy} onClick={test}>{spin("test")}Send a test</Button>
            <Button type="button" variant="outline" disabled={!!busy} onClick={() => save({ newTopic: true }, "topic")}>{spin("topic")}New topic</Button>
            <Button type="button" variant="outline" disabled={!!busy} onClick={() => save({ enabled: false }, "off")}>{spin("off")}Turn off</Button>
          </div>
          {sent && <p role="status" className="text-xs text-success">Sent. It should arrive on your phone within a few seconds.</p>}
        </div>
      )}
      {n && !n.enabled && <div><Button type="button" variant="outline" disabled={!!busy} onClick={() => save({ enabled: true }, "on")}>{spin("on")}Turn on</Button></div>}
      {error && <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[13px] text-destructive [overflow-wrap:anywhere]">{error}</p>}
    </section>
  );
}
