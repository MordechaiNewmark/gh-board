import { useEffect, useState } from "react";
import { Loader2Icon, TriangleAlertIcon } from "lucide-react";
import { Menu, MenuItem } from "@/components/issue-bits";
import { PaneHead, Problem, codeBox } from "./bits";
import { Button } from "@/components/ui/button";
import { api, errMsg } from "@/lib/api";

type Tunnel = {
  hosted?: boolean; local: boolean; enabled: boolean; url: string | null; link?: string | null;
  ready?: boolean; live?: boolean; public?: boolean; error?: string;
  publicElsewhere?: { address: string; to: string }[];
};

/* Settings > Remote access: publish the board to your tailnet. Self-contained, like ProvidersSection. */
export function TunnelSection({ open }: { open: boolean }) {
  const [t, setT] = useState<Tunnel | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(false);
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) { setShow(false); setAsking(false); setError(""); setCopied(false); return; }
    let live = true;
    api<Tunnel>("/api/tunnel").then((r) => { if (live) setT(r); }).catch((e) => { if (live) setError(errMsg(e)); });
    return () => { live = false; };
  }, [open]);

  const run = async (name: "enable" | "disable" | "rotate") => {
    if (busy) return;
    setBusy(name); setError(""); setCopied(false);
    try { setT(await api<Tunnel>(`/api/tunnel/${name}`, { confirm: true })); setAsking(false); }
    catch (e) {
      setError(errMsg(e));
      await api<Tunnel>("/api/tunnel").then(setT).catch(() => {});
    }
    setBusy("");
  };
  const copy = async () => {
    if (!t?.link) return;
    try { await navigator.clipboard.writeText(t.link); setCopied(true); } catch { setShow(true); }
  };
  const spin = (name: string) => busy === name && <Loader2Icon className="animate-spin" />;
  const state = !t ? "" : !t.enabled ? "Off" : !t.local || t.live ? "On" : "On, but the address is not being served";

  if (t?.hosted) return <p className="text-[13px] text-muted-foreground">This is the hosted board. Sign-in, accounts and models are set in the Vercel project's environment variables; the delivery loop runs on your computer.</p>;

  return (
    <section className="flex flex-col gap-4">
      <PaneHead title="Remote access" status={state}>Open this board from your phone or another computer through Tailscale. It is reachable only inside your tailnet, needs an access key, and works while this computer is on and awake.</PaneHead>

      {t && !t.local && <p className="text-[13px] text-muted-foreground">You are connected remotely. Change this setting on the computer running gh-board.</p>}

      {t?.local && t.publicElsewhere?.map((p) => (
        <p key={p.address} className="flex items-start gap-1.5 text-[12.5px] leading-snug text-amber-800 dark:text-amber-300">
          <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
          <span className="[overflow-wrap:anywhere]">Separate from this board: Tailscale Funnel makes {p.address} public on the internet, forwarding to {p.to}.</span>
        </p>
      ))}
      {t?.public && <p role="alert" className="text-[13px] text-destructive">Funnel is on for the board's address, so it is public. Turn it off with <code className="font-mono">tailscale funnel --https=8443 off</code>.</p>}

      {t?.local && t.enabled && t.link && (
        <div className="flex flex-col gap-2">
          <code className={codeBox}>{show ? t.link : `${t.url}/?key=••••••••`}</code>
          <p className="text-[12.5px] leading-relaxed text-muted-foreground">Open this link once on each device. Anyone who has it and is on your tailnet can act on your GitHub accounts and spend your Claude usage.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={copy}>{copied ? "Copied" : "Copy link"}</Button>
            <Button type="button" variant="ghost" onClick={() => setShow((v) => !v)}>{show ? "Hide key" : "Show key"}</Button>
            {!t.live && <Button type="button" variant="outline" disabled={!!busy} onClick={() => run("enable")}>{spin("enable")}Reconnect</Button>}
            {busy && busy !== "enable" && <Loader2Icon aria-label="Working" className="size-4 animate-spin self-center text-muted-foreground" />}
            <Menu label="More remote access actions" align="start" disabled={!!busy}>
              <MenuItem onSelect={() => void run("rotate")}>New key</MenuItem>
              <MenuItem onSelect={() => void run("disable")}>Turn off remote access</MenuItem>
            </Menu>
          </div>
        </div>
      )}

      {t?.local && !t.enabled && !asking && (
        <div><Button type="button" disabled={!t.ready} onClick={() => setAsking(true)}>Turn on</Button></div>
      )}
      {t?.local && !t.enabled && asking && (
        <div className="flex flex-col gap-2.5 rounded-lg bg-muted/70 px-3 py-2.5">
          <p className="text-[13px] leading-relaxed">Devices in your tailnet that have the key will be able to use this board as you: change GitHub, run the delivery loop and spend Claude usage.</p>
          <div className="flex gap-2">
            <Button type="button" disabled={!!busy} onClick={() => run("enable")}>{spin("enable")}Turn on remote access</Button>
            <Button type="button" variant="ghost" disabled={!!busy} onClick={() => setAsking(false)}>Cancel</Button>
          </div>
        </div>
      )}

      {t?.local && t.error && <p className="text-[13px] text-destructive [overflow-wrap:anywhere]">{t.error}</p>}
      {error && <Problem text={error} />}
    </section>
  );
}
