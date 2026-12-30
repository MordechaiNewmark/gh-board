import { useEffect, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { api, errMsg } from "@/lib/api";
import { PaneHead, Problem, SubHead } from "@/settings/bits";
import { deviceName, isApple, pushState, subscribe, thisDevice, unsubscribe, zone } from "./push";

type Device = { id: string; name: string; at: number; tail: string };
type View = {
  on: boolean; show: boolean; hour: number; tz: string; titles: boolean; ntfy?: boolean; devices: Device[]; maxDevices: number;
  push: { ok: boolean; key: string }; schedule: { kind: "timer" | "daily" | "hourly" | "off"; utcHour: number };
};
const hourWord = (h: number) => `${String(h).padStart(2, "0")}:00`;
/** The hour it is in a time zone when it is `utcHour` in UTC. */
const localHour = (utcHour: number, tz: string) => {
  try { const d = new Date(); d.setUTCHours(utcHour, 0, 0, 0); return Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz || undefined, hour: "2-digit", hourCycle: "h23" }).format(d)) % 24; } catch { return utcHour; }
};

/* Settings > Morning brief: whether it shows in the Inbox, and whether it also comes as a notification, device by device. */
export function BriefSection({ open, member }: { open: boolean; member?: boolean }) {
  const [v, setV] = useState<View | null>(null);
  const [mine, setMine] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const can = pushState();

  useEffect(() => {
    if (!open) { setError(""); setSent(false); return; }
    let live = true;
    api<View>("/api/brief/settings").then((r) => { if (live) setV(r); }).catch((e) => { if (live) setError(errMsg(e)); });
    void thisDevice().then((t) => { if (live) setMine(t); });
    return () => { live = false; };
  }, [open]);

  const run = async (name: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(name); setError(""); setSent(false);
    try { await fn(); } catch (e) { setError(errMsg(e)); }
    setBusy("");
  };
  const save = (patch: Record<string, unknown>, name = "save") => run(name, async () => { setV(await api<View>("/api/brief/settings", patch)); });
  const spin = (name: string) => busy === name && <Loader2Icon className="animate-spin" />;
  if (!v) return <section className="flex flex-col gap-4"><PaneHead title="Morning brief" />{error && <Problem text={error} />}</section>;

  const here = v.devices.find((d) => d.tail === mine) ?? null;
  const others = v.devices.filter((d) => d !== here);
  const turnOn = () => run("on", async () => {
    const subscription = await subscribe(v.push.key);
    const next = await api<View>("/api/brief/device", { subscription, name: deviceName(), tz: zone() });
    setV(next); setMine(await thisDevice());
  });
  const turnOff = (d: Device, isHere: boolean) => run(`off-${d.id}`, async () => { if (isHere) { await unsubscribe(); setMine(""); } setV(await api<View>("/api/brief/device/remove", { id: d.id })); });
  const test = (d: Device) => run("test", async () => { await api("/api/brief/test", { id: d.id }); setSent(true); });
  const device = zone();
  const sends = v.on && (v.devices.length > 0 || !!v.ntfy);
  const check = "flex min-h-6 items-start gap-2 text-[13px] leading-snug pointer-coarse:min-h-11 pointer-coarse:items-center";

  return (
    <section className="flex flex-col gap-4">
      <PaneHead title="Morning brief" status={sends ? "Sent each morning" : v.show ? "In your Inbox" : "Off"}>
        Once a day: what got finished, what is stuck and what needs your yes, across your pinned and recent repositories. It is counted from GitHub, not written by AI. Nothing is approved or merged from it: each item opens the place where you decide.
      </PaneHead>

      <label className={check}>
        <Checkbox className="mt-0.5 pointer-coarse:mt-0" checked={v.show} disabled={!!busy} onCheckedChange={(c) => void save({ show: c === true })} />
        Show it at the top of the Inbox, the first time I open it each day
      </label>

      <div className="flex flex-col gap-3 border-t pt-4">
        <SubHead>As a notification</SubHead>
        {!v.push.ok ? <p className="text-[13px] text-muted-foreground">Notifications are not available on this board yet: it has no database to keep its key in.</p>
          : can === "unsupported" ? <p className="text-[13px] leading-relaxed text-muted-foreground">{isApple() ? "On an iPhone or iPad, add this board to your Home Screen first (Share, then Add to Home Screen), and open it from there. Then come back here." : "This browser cannot show notifications."}</p>
          : here ? (
            <div className="flex flex-col gap-2">
              <p className="text-[13px]"><span className="text-success">On for this device.</span> <span className="text-muted-foreground">{here.name}</span></p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={!!busy} onClick={() => test(here)}>{spin("test")}Send a test</Button>
                <Button type="button" variant="ghost" disabled={!!busy} onClick={() => turnOff(here, true)}>{spin(`off-${here.id}`)}Turn off on this device</Button>
              </div>
              {sent && <p role="status" className="text-[13px] text-success">Sent. It should show on this device within a few seconds.</p>}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {can === "blocked" && <p className="text-[13px] text-muted-foreground">Notifications are blocked for this site. Allow them in the browser's site settings, then turn it on here.</p>}
              <div><Button type="button" disabled={!!busy || can === "blocked" || v.devices.length >= v.maxDevices} onClick={turnOn}>{spin("on")}Turn on for this device</Button></div>
              <p className="text-[12.5px] leading-snug text-muted-foreground">Your browser asks you to allow notifications. Each device is turned on by itself{v.devices.length >= v.maxDevices ? `; ${v.maxDevices} at most, so remove one first` : ""}.</p>
            </div>
          )}

        {others.length > 0 && (
          <ul aria-label="Your other devices" className="flex flex-col">
            {others.map((d) => (
              <li key={d.id} className="flex min-h-9 items-center gap-2 border-t text-[13px]">
                <span className="min-w-0 flex-1 truncate">{d.name}<span className="text-muted-foreground"> · since {new Date(d.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span></span>
                <Button type="button" size="sm" variant="ghost" disabled={!!busy} onClick={() => turnOff(d, false)}>{spin(`off-${d.id}`)}Remove</Button>
              </li>
            ))}
          </ul>
        )}

        {v.ntfy !== undefined && (
          <label className={check}>
            <Checkbox className="mt-0.5 pointer-coarse:mt-0" checked={v.ntfy} disabled={!!busy} onCheckedChange={(c) => void save({ ntfy: c === true, ...(c === true && { on: true }) })} />
            <span>Also send it to the ntfy app<span className="block text-[12.5px] text-muted-foreground">The channel under Notifications, when that is turned on.</span></span>
          </label>
        )}
      </div>

      {(v.devices.length > 0 || !!v.ntfy) && (
        <div className="flex flex-col gap-3 border-t pt-4">
          <SubHead>When and what</SubHead>
          <label className={check}>
            <Checkbox className="mt-0.5 pointer-coarse:mt-0" checked={v.on} disabled={!!busy} onCheckedChange={(c) => void save({ on: c === true })} />
            Send it each morning
          </label>
          {v.schedule.kind === "off" ? (
            <p role="note" className="rounded-lg bg-muted/70 px-3 py-2 text-[13px] leading-relaxed">Sending is not switched on for this board yet, so nothing goes out. The brief still shows in your Inbox.{!member && " To switch it on, add CRON_SECRET (16 or more letters and digits) to the Vercel project and redeploy."}</p>
          ) : v.schedule.kind === "daily" ? (
            <p className="text-[13px] leading-relaxed text-muted-foreground">This board sends once a day, some time between {hourWord(localHour(v.schedule.utcHour, v.tz || device))} and {hourWord((localHour(v.schedule.utcHour, v.tz || device) + 1) % 24)} your time. Its hosting plan allows one run a day and does not promise the minute, so the hour cannot be chosen here.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
              <label className="flex items-center gap-2">At about
                <select aria-label="Hour" value={v.hour} disabled={!!busy} onChange={(e) => void save({ hour: Number(e.target.value) })}
                  className="h-8 rounded-md border border-input bg-background px-2 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:h-11">
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourWord(h)}</option>)}
                </select>
              </label>
              <span className="text-muted-foreground">{v.tz || device || "UTC"} time</span>
              {device && v.tz !== device && <Button type="button" size="sm" variant="ghost" disabled={!!busy} onClick={() => void save({ tz: device })}>Use this device's time zone ({device})</Button>}
            </div>
          )}
          <label className={check}>
            <Checkbox className="mt-0.5 pointer-coarse:mt-0" checked={v.titles} disabled={!!busy} onCheckedChange={(c) => void save({ titles: c === true })} />
            <span>Show titles in the notification<span className="block text-[12.5px] text-muted-foreground">Off, it says only how many, so a lock screen gives little away.</span></span>
          </label>
          <p className="text-[12.5px] leading-snug text-muted-foreground">A day with nothing new sends nothing.</p>
        </div>
      )}
      {error && <Problem text={error} />}
    </section>
  );
}
