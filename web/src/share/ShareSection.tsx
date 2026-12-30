import { useCallback, useEffect, useRef, useState } from "react";
import { CheckIcon, CopyIcon, LoaderIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { StateRing } from "@/components/state-ring";
import { ConfirmDialog, Notice } from "@/loop/bits";
import { api, errMsg, q, type BoardData, type Label } from "@/lib/api";
import { cn } from "@/lib/utils";
import { backToOpener, markOpener, pageState, since, snippet, type Conf, type Page, type Project, type Row, type Shared } from "./types";

type Toast = (text: string, kind?: "error" | "info") => void;
const area = "scroll-thin w-full resize-y rounded-lg border bg-background px-3 py-2 text-sm leading-relaxed outline-none placeholder:text-muted-foreground/80 focus-visible:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring/40 max-md:text-base";
const field = "flex flex-col gap-1.5 text-[13px]";
const hint = "text-[12.5px] leading-snug text-muted-foreground";
const pick = "flex min-h-8 cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 text-[13px] hover:bg-accent/50 pointer-coarse:min-h-11 pointer-coarse:items-center";
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const copy = (text: string, onToast: Toast, done: string) => { void navigator.clipboard?.writeText(text).then(() => onToast(done), () => onToast("Could not copy. Select the text and copy it yourself.", "error")); };

/* Repo page: the two things of this repository that people without a sign-in can reach. Nothing is public until its person says so. */
export function ShareSection({ repo, onToast }: { repo: string; onToast: Toast }) {
  const [data, setData] = useState<Shared | null>(null);
  const [error, setError] = useState("");
  const [edit, setEdit] = useState<Page | "new" | null>(null);
  const [linkOf, setLinkOf] = useState<string>("");
  const [fresh, setFresh] = useState<{ id: string; url: string } | null>(null);
  const [button, setButton] = useState<Project | "new" | null>(null);
  const [busy, setBusy] = useState("");
  const ticket = useRef(0);

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    try { const r = await api<Shared>(`/api/share?repo=${q(repo)}`); if (mine === ticket.current) { setData(r); setError(""); } }
    catch (e) { if (mine === ticket.current) setError(errMsg(e)); }
  }, [repo]);
  useEffect(() => {
    setData(null); setFresh(null); setEdit(null); setLinkOf(""); setButton(null);
    void load();
    // Pages kept up to date are read again here, while their person is using the board: never for a visitor.
    api<{ refreshed: number }>("/api/share/refresh-due", {}, { background: true }).then((r) => { if (r.refreshed) void load(); }).catch(() => {});
  }, [load]);

  if (!repo) return null;
  const putPage = (p: Page) => setData((d) => d && { ...d, pages: d.pages.some((x) => x.id === p.id) ? d.pages.map((x) => (x.id === p.id ? p : x)) : [...d.pages, p], used: { ...d.used, pages: d.used.pages + (d.pages.some((x) => x.id === p.id) ? 0 : 1) } });
  const update = async (p: Page) => {
    setBusy(p.id);
    try { const r = await api<{ page: Page }>("/api/share/page/refresh", { id: p.id }); putPage(r.page); onToast("The page shows the newest state."); }
    catch (e) { onToast(errMsg(e), "error"); void load(); }
    setBusy("");
  };
  const linked = data?.pages.find((p) => p.id === linkOf) ?? null;
  const full = !!data && data.used.pages >= data.limits.pages;
  const fullButtons = !!data && data.used.projects >= data.limits.projects;

  return (
    <>
      <section aria-label="Client page">
        <header className="flex min-h-7 flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
          <h2 className="font-medium">Client page</h2>
          <span className="min-w-0">a link that shows progress to someone without GitHub or a sign-in</span>
        </header>
        <div className="flex flex-col gap-3 border-t pt-3 text-[13px]">
          <p className="text-muted-foreground">You choose which issues show. The page is a saved copy with your title and words: no issue text, code, names or comments unless you tick them. Nothing is public until you publish.</p>
          {error && <Notice kind="bad" action={<Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>}>{error}</Notice>}
          {fresh && (
            <div role="status" className="flex flex-col gap-2 rounded-lg bg-muted/70 px-3 py-2.5">
              <p><span className="font-medium">Copy the link now.</span> It is shown only this once; the board keeps no copy. If you lose it, make a new one under Link.</p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 basis-56 rounded-md bg-background px-2 py-1.5 font-mono text-[12px] [overflow-wrap:anywhere]">{fresh.url}</code>
                <Button size="sm" onClick={() => copy(fresh.url, onToast, "Link copied")}><CopyIcon />Copy link</Button>
                <Button size="sm" variant="ghost" onClick={() => setFresh(null)}>Done</Button>
              </div>
            </div>
          )}
          {data && data.pages.length > 0 && (
            <ul>
              {data.pages.map((p) => {
                const s = pageState(p);
                return (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t py-2 first:border-t-0">
                    <StateRing state={s.bad ? "needs" : s.off ? "open" : "ready"} className="self-start mt-[3px]" />
                    <span className="min-w-0 flex-1 basis-48">
                      <span className="block truncate text-[13.5px] font-medium">{p.title || "Untitled"}</span>
                      <span className={cn("block text-[12.5px] leading-snug", s.bad ? "text-destructive" : "text-muted-foreground")}>
                        {s.text}{p.updatedAt > 0 && ` · updated ${since(p.updatedAt)}`}{p.counts && ` · ${p.counts.doing} being worked on, ${p.counts.next} next, ${p.counts.done} done`}{p.passcode && " · passcode"}{p.until > 0 && !p.ended && ` · ends ${day(p.until)}`}{p.draft && p.published && " · changes not published"}
                      </span>
                      {p.error && !s.bad && <span className="block text-[12.5px] leading-snug text-muted-foreground">{p.error}</span>}
                    </span>
                    <span className="flex shrink-0 flex-wrap gap-1.5">
                      {p.published && <Button size="sm" variant="ghost" disabled={busy === p.id} onClick={() => void update(p)}>{busy === p.id ? <LoaderIcon className="animate-spin motion-reduce:animate-none" /> : <RefreshCwIcon />}Update</Button>}
                      <Button size="sm" variant="outline" onClick={() => { markOpener(); setEdit(p); }}>Edit</Button>
                      {p.link && <Button size="sm" variant="outline" onClick={() => { markOpener(); setLinkOf(p.id); }}>Link</Button>}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button size="sm" variant="outline" disabled={!data || full} onClick={() => { markOpener(); setEdit("new"); }}><PlusIcon />New client page</Button>
            {data && <span className={hint}>{full ? `You have ${data.limits.pages} pages, the most one person keeps. Delete one first.` : `A page stops by itself if it is not updated for ${data.limits.staleDays} days.`}</span>}
          </div>
        </div>
      </section>

      <section aria-label="Feedback button">
        <header className="flex min-h-7 flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
          <h2 className="font-medium">Feedback button</h2>
          <span className="min-w-0">a small button for an app you build; reports arrive in your Inbox</span>
        </header>
        <div className="flex flex-col gap-3 border-t pt-3 text-[13px]">
          <p className="text-muted-foreground">Visitors send a short message. With it go the page address (without anything after the “?”) and the browser&apos;s name. No cookies and no screenshot: a picture of a page could hold private things. A report becomes an issue only when you press for it.</p>
          {data && data.projects.length > 0 && (
            <ul>
              {data.projects.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t py-2 first:border-t-0">
                  <StateRing state={f.enabled ? "ready" : "open"} className="self-start mt-[3px]" />
                  <span className="min-w-0 flex-1 basis-48">
                    <span className="block truncate text-[13.5px] font-medium">{f.name}</span>
                    <span className="block text-[12.5px] leading-snug text-muted-foreground [overflow-wrap:anywhere]">{f.enabled ? "On" : "Switched off"} · {f.origins.join(", ")}</span>
                  </span>
                  <span className="flex shrink-0 flex-wrap gap-1.5">
                    <Button size="sm" variant="ghost" onClick={() => copy(snippet(f.key), onToast, "Snippet copied")}><CopyIcon />Copy snippet</Button>
                    <Button size="sm" variant="outline" onClick={() => { markOpener(); setButton(f); }}>Edit</Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button size="sm" variant="outline" disabled={!data || fullButtons} onClick={() => { markOpener(); setButton("new"); }}><PlusIcon />New feedback button</Button>
            {data && fullButtons && <span className={hint}>You have {data.limits.projects} buttons, the most one person keeps. Delete one first.</span>}
          </div>
        </div>
      </section>

      {edit && <PageEditor key={edit === "new" ? "new" : edit.id} repo={repo} page={edit === "new" ? null : edit} onClose={() => { setEdit(null); backToOpener(); }} onToast={onToast}
        onSaved={(p, path) => { putPage(p); if (path) setFresh({ id: p.id, url: `${window.location.origin}${path}` }); }} />}
      {linked && <LinkDialog page={linked} staleDays={data?.limits.staleDays ?? 7} onClose={() => { setLinkOf(""); backToOpener(); }} onToast={onToast} onChanged={putPage}
        onFresh={(p, path) => { putPage(p); setFresh({ id: p.id, url: `${window.location.origin}${path}` }); setLinkOf(""); }}
        onDeleted={() => { setLinkOf(""); setFresh(null); void load(); }} />}
      {button && <ButtonDialog key={button === "new" ? "new" : button.id} repo={repo} project={button === "new" ? null : button} onClose={() => { setButton(null); backToOpener(); }} onToast={onToast} onChanged={() => void load()} />}
    </>
  );
}

/* Choose what shows, see the page exactly as a client will, then publish. The draft is shown to nobody. */
function PageEditor({ repo, page, onClose, onSaved, onToast }: { repo: string; page: Page | null; onClose: () => void; onSaved: (p: Page, path?: string) => void; onToast: Toast }) {
  const start = page?.conf;
  const [title, setTitle] = useState(start?.title ?? "");
  const [intro, setIntro] = useState(start?.intro ?? "");
  const [mode, setMode] = useState<Conf["mode"]>(start?.mode ?? "labels");
  const [labels, setLabels] = useState<string[]>(start?.labels ?? []);
  const [issues, setIssues] = useState<number[]>(start?.issues ?? []);
  const [showLabels, setShowLabels] = useState<string[]>(start?.showLabels ?? []);
  const [showText, setShowText] = useState(start?.showText ?? false);
  const [names, setNames] = useState<Record<string, string>>(start?.names ?? {});
  const [allLabels, setAllLabels] = useState<Label[] | null>(null);
  const [allIssues, setAllIssues] = useState<BoardData["issues"] | null>(null);
  const [find, setFind] = useState("");
  const [id, setId] = useState(page?.id ?? "");
  const [html, setHtml] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [dirty, setDirty] = useState(!page);
  const [ready, setReady] = useState(!!page?.draft); // a draft is stored: this one, or one previewed earlier and not yet published
  const [busy, setBusy] = useState<"" | "preview" | "publish">("");
  const [error, setError] = useState("");

  useEffect(() => { api<Label[]>(`/api/labels?repo=${q(repo)}`).then(setAllLabels).catch(() => setAllLabels([])); }, [repo]);
  useEffect(() => { if (mode === "issues" && !allIssues) api<BoardData>(`/api/issues?repo=${q(repo)}`).then((b) => setAllIssues(b.issues)).catch(() => setAllIssues([])); }, [mode, repo, allIssues]);
  useEffect(() => {
    if (!page) return;
    api<{ html: string; draftHtml: string; items: Row[] }>(`/api/share/page?id=${q(page.id)}`).then((r) => { setHtml(r.draftHtml || r.html); setRows(r.items); }).catch(() => {});
  }, [page]);

  const change = <T,>(set: (v: T) => void) => (v: T) => { set(v); setDirty(true); };
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const chosen = mode === "labels" ? labels.length : issues.length;
  const preview = async () => {
    setBusy("preview"); setError("");
    try {
      const r = await api<{ page: Page; draftHtml: string; items: Row[] }>("/api/share/page/preview", { ...(id && { id }), repo, title, intro, mode, labels, issues, showLabels, showText, names });
      setId(r.page.id); setHtml(r.draftHtml); setRows(r.items); setDirty(false); setReady(true); onSaved(r.page);
    } catch (e) { setError(errMsg(e)); }
    setBusy("");
  };
  const publish = async () => {
    setBusy("publish"); setError("");
    try { const r = await api<{ page: Page; path?: string }>("/api/share/page/publish", { id }); onSaved(r.page, r.path); onToast(r.path ? "Published. Copy the link now." : "Published. The link is the same."); onClose(); }
    catch (e) { setError(errMsg(e)); setBusy(""); }
  };
  const hasDraft = ready && !dirty && !!id;
  const shownIssues = (allIssues ?? []).filter((i) => !find.trim() || `${i.number} ${i.title}`.toLowerCase().includes(find.trim().toLowerCase())).slice(0, 200);

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl max-md:h-[92dvh]">
        <div className="px-5 pb-3 pr-12 pt-5">
          <DialogTitle>{page ? "Edit the client page" : "New client page"}</DialogTitle>
          <DialogDescription className="mt-1">For {repo}. Choose what shows, look at the preview, then publish.</DialogDescription>
        </div>
        <div className="scroll-thin grid min-h-0 flex-1 gap-5 overflow-y-auto px-5 pb-4 md:grid-cols-[minmax(0,330px)_minmax(0,1fr)]">
          <div className="flex flex-col gap-4">
            <label className={field}><span className="font-medium">Title</span><Input value={title} maxLength={80} placeholder="Website rebuild: where we are" onChange={(e) => change(setTitle)(e.target.value)} /></label>
            <label className={field}><span className="font-medium">A few words for your client</span>
              <textarea rows={3} value={intro} maxLength={600} className={area} placeholder="What this is, and how to reach you." onChange={(e) => change(setIntro)(e.target.value)} />
            </label>
            <fieldset className="flex flex-col gap-2">
              <legend className="text-[13px] font-medium">What to show</legend>
              <div role="radiogroup" aria-label="What to show" className="mt-1.5 flex items-center gap-0.5 self-start rounded-lg bg-muted p-0.5">
                {([["labels", "Issues with a label"], ["issues", "Issues I pick"]] as const).map(([m, text]) => (
                  <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => change(setMode)(m)}
                    className={cn("h-7 rounded-md px-2.5 text-[12.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:h-9", mode === m ? "bg-background font-medium text-foreground shadow-card" : "text-muted-foreground hover:text-foreground")}>{text}</button>
                ))}
              </div>
              {mode === "labels" ? (
                <>
                  <p className={hint}>Every issue with one of these labels shows, also ones added later.</p>
                  <div className="scroll-thin max-h-44 overflow-y-auto rounded-lg border p-1">
                    {allLabels === null ? <p className="px-2 py-1.5 text-muted-foreground">Loading labels</p> : allLabels.length === 0 ? <p className="px-2 py-1.5 text-muted-foreground">This repository has no labels yet. Pick issues instead.</p> : allLabels.map((l) => (
                      <label key={l.name} className={pick}><Checkbox className="mt-0.5" checked={labels.includes(l.name)} disabled={!labels.includes(l.name) && labels.length >= 8} onCheckedChange={() => change(setLabels)(toggle(labels, l.name))} /><span className="min-w-0 [overflow-wrap:anywhere]">{l.name}</span></label>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <Input aria-label="Find an issue" value={find} placeholder="Find an issue" onChange={(e) => setFind(e.target.value)} />
                  <div className="scroll-thin max-h-52 overflow-y-auto rounded-lg border p-1">
                    {allIssues === null ? <p className="px-2 py-1.5 text-muted-foreground">Loading issues</p> : shownIssues.length === 0 ? <p className="px-2 py-1.5 text-muted-foreground">No issue matches.</p> : shownIssues.map((i) => (
                      <label key={i.number} className={pick}><Checkbox className="mt-0.5" checked={issues.includes(i.number)} disabled={!issues.includes(i.number) && issues.length >= 60} onCheckedChange={() => change(setIssues)(toggle(issues, i.number))} /><span className="min-w-0 [overflow-wrap:anywhere]"><span className="tabular-nums text-muted-foreground">#{i.number}</span> {i.title}</span></label>
                    ))}
                  </div>
                </>
              )}
              <p className={hint}>{chosen === 0 ? "Nothing is chosen yet, so nothing would show." : `${chosen} chosen.`}</p>
            </fieldset>
            <fieldset className="flex flex-col gap-1">
              <legend className="text-[13px] font-medium">Also show</legend>
              <p className={cn(hint, "mt-1")}>Off unless you tick it. People&apos;s names, comments and code are never shown.</p>
              <label className={pick}><Checkbox className="mt-0.5" checked={showText} onCheckedChange={(v) => change(setShowText)(v === true)} /><span>A short description under each item <span className="text-muted-foreground">(the start of the issue text, without code and usernames)</span></span></label>
              {(allLabels ?? []).length > 0 && (
                <details className="rounded-md">
                  <summary className="cursor-pointer rounded-md px-1.5 py-1 text-[13px] outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/40">Labels beside items{showLabels.length > 0 && ` (${showLabels.length})`}</summary>
                  <div className="scroll-thin mt-1 max-h-36 overflow-y-auto rounded-lg border p-1">
                    {(allLabels ?? []).map((l) => <label key={l.name} className={pick}><Checkbox className="mt-0.5" checked={showLabels.includes(l.name)} disabled={!showLabels.includes(l.name) && showLabels.length >= 8} onCheckedChange={() => change(setShowLabels)(toggle(showLabels, l.name))} /><span className="min-w-0 [overflow-wrap:anywhere]">{l.name}</span></label>)}
                  </div>
                </details>
              )}
            </fieldset>
          </div>

          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[13px] font-medium">Preview</h3>
              <span className={hint}>{!html ? "Press Preview to see the page." : dirty ? "You changed something. Preview again." : "Exactly what your client will see. The forms work only on the real page."}</span>
              <Button size="sm" variant={dirty ? "default" : "outline"} className="ml-auto" disabled={!!busy || !title.trim() || chosen === 0} onClick={() => void preview()}>{busy === "preview" && <LoaderIcon className="animate-spin motion-reduce:animate-none" />}Preview</Button>
            </div>
            {html
              ? <iframe title="Preview of the client page" sandbox="" srcDoc={html} className={cn("h-[min(460px,50dvh)] w-full rounded-lg border bg-white transition-opacity", dirty && "opacity-50")} />
              : <div className="flex h-40 items-center justify-center rounded-lg border border-dashed px-4 text-center text-[13px] text-muted-foreground">Nothing is read from GitHub, and nothing is saved, until you press Preview.</div>}
            {rows.length > 0 && (
              <details className="rounded-md" open={Object.keys(names).length > 0}>
                <summary className="cursor-pointer rounded-md px-1.5 py-1 text-[13px] font-medium outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/40">Say an item in your own words</summary>
                <p className={cn(hint, "px-1.5 pb-1.5 pt-1")}>The page shows your words instead of the issue title. Empty a box to go back to the title.</p>
                <ul className="flex flex-col gap-1.5">
                  {rows.map((r) => (
                    <li key={r.n} className="flex items-center gap-2"><span className="w-10 shrink-0 text-right text-[12px] tabular-nums text-muted-foreground">#{r.n}</span>
                      <Input aria-label={`Words for issue ${r.n}`} value={names[r.n] ?? r.text} maxLength={160} onChange={(e) => { const v = e.target.value; setNames((n) => { const next = { ...n }; if (v.trim()) next[r.n] = v; else delete next[r.n]; return next; }); setDirty(true); }} />
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>
        {error && <p role="alert" className="mx-5 mb-2 rounded-lg bg-destructive/10 px-3 py-2 text-[13px] text-destructive [overflow-wrap:anywhere]">{error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-3">
          <span className={cn(hint, "mr-auto min-w-0 flex-1 basis-40")}>{page?.published ? "Publishing replaces what the link shows. The link stays the same." : "Publishing makes the link. Until then nobody else can see this."}</span>
          <Button variant="ghost" disabled={!!busy} onClick={onClose}>Close</Button>
          <Button disabled={!!busy || !hasDraft} onClick={() => void publish()}>{busy === "publish" && <LoaderIcon className="animate-spin motion-reduce:animate-none" />}{page?.published ? "Publish changes" : "Publish"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* The link of a published page: on or off, an end date, a passcode, comments, a new link, delete. Each takes effect at once. */
function LinkDialog({ page, staleDays, onClose, onChanged, onFresh, onDeleted, onToast }: { page: Page; staleDays: number; onClose: () => void; onChanged: (p: Page) => void; onFresh: (p: Page, path: string) => void; onDeleted: () => void; onToast: Toast }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [until, setUntil] = useState(page.until ? day(page.until) : "");
  const [code, setCode] = useState("");
  const [ask, setAsk] = useState<"" | "replace" | "delete">("");
  const set = async (body: Record<string, unknown>, done?: string) => {
    setBusy(true); setError("");
    try { const r = await api<{ page: Page }>("/api/share/page/set", { id: page.id, ...body }); onChanged(r.page); if (done) onToast(done); setBusy(false); return true; }
    catch (e) { setError(errMsg(e)); setBusy(false); return false; }
  };
  const s = pageState(page);
  const row = "flex flex-wrap items-center gap-x-3 gap-y-2 border-t py-3 first:border-t-0";
  return (
    <>
      <Dialog open={!ask} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
        <DialogContent className="scroll-thin max-h-[90dvh] gap-0 overflow-y-auto p-0 sm:max-w-lg">
          <div className="px-5 pb-2 pr-12 pt-5">
            <DialogTitle className="[overflow-wrap:anywhere]">Link to “{page.title}”</DialogTitle>
            <DialogDescription className="mt-1">{s.text}{page.updatedAt > 0 && `. Updated ${since(page.updatedAt)}`}. The link itself is not kept here, only a code made from it. Search engines are told not to list the page.</DialogDescription>
          </div>
          <div className="flex flex-col px-5 pb-2 text-[13px]">
            <div className={row}>
              <span className="min-w-0 flex-1 basis-40"><span className="block font-medium">{page.enabled ? "The link is on" : "The link is off"}</span><span className={hint}>{page.enabled ? "Anyone who has it can open the page." : "It shows “not available” to everyone."}</span></span>
              <Button variant="outline" disabled={busy} onClick={() => void set({ enabled: !page.enabled }, page.enabled ? "The link is off." : "The link is on.")}>{page.enabled ? "Switch off" : "Switch on"}</Button>
            </div>
            <form className={row} onSubmit={(e) => { e.preventDefault(); void set({ until }, until ? "End date saved." : "No end date."); }}>
              <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1.5"><span className="font-medium">End date</span><Input type="date" value={until} min={day(Date.now())} onChange={(e) => setUntil(e.target.value)} /><span className={hint}>The page works through that day, then stops. Leave empty for no end.</span></label>
              <Button type="submit" variant="outline" disabled={busy || until === (page.until ? day(page.until) : "")}>Save</Button>
            </form>
            <form className={row} onSubmit={(e) => { e.preventDefault(); void set({ passcode: code }, "Passcode set.").then((ok) => { if (ok) setCode(""); }); }}>
              <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1.5"><span className="font-medium">Passcode {page.passcode && <span className="font-normal text-muted-foreground">(set)</span>}</span>
                <Input value={code} autoComplete="off" spellCheck={false} maxLength={64} placeholder={page.passcode ? "A new passcode" : "8 characters or more"} onChange={(e) => setCode(e.target.value)} />
                <span className={hint}>Asked for before the page shows. After 5 wrong tries a visitor waits 15 minutes, and a page takes 300 tries a day at most. Whoever typed it stays in for 7 days. Send it to your client apart from the link.</span>
              </label>
              <span className="flex gap-1.5">
                {page.passcode && <Button type="button" variant="ghost" disabled={busy} onClick={() => void set({ passcode: "" }, "Passcode removed.")}>Remove</Button>}
                <Button type="submit" variant="outline" disabled={busy || code.length < 6}>Set</Button>
              </span>
            </form>
            <div className={cn(row, "flex-col items-stretch gap-1")}>
              <label className={pick}><Checkbox className="mt-0.5" checked={page.comments} disabled={busy} onCheckedChange={(v) => void set({ comments: v === true })} /><span>Clients can comment and approve items <span className="block text-muted-foreground">What they write arrives in your Inbox. It goes to GitHub only if you press for it.</span></span></label>
              <label className={pick}><Checkbox className="mt-0.5" checked={page.auto} disabled={busy} onCheckedChange={(v) => void set({ auto: v === true })} /><span>Keep it up to date while I use the board <span className="block text-muted-foreground">Read again at most once an hour, with your GitHub account. A visitor never causes a read. Not updated for {staleDays} days, it stops.</span></span></label>
            </div>
            {error && <p role="alert" className="mb-2 rounded-lg bg-destructive/10 px-3 py-2 text-destructive [overflow-wrap:anywhere]">{error}</p>}
          </div>
          <div className="flex flex-wrap justify-end gap-2 border-t px-5 py-3">
            <Button variant="ghost" className="mr-auto text-destructive hover:text-destructive" disabled={busy} onClick={() => setAsk("delete")}>Delete page</Button>
            <Button variant="outline" disabled={busy} onClick={() => setAsk("replace")}>Make a new link</Button>
            <Button disabled={busy} onClick={onClose}><CheckIcon />Done</Button>
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={ask === "replace"} busy={busy} error={error} title="Make a new link?" confirmLabel="Make a new link" onClose={() => { setAsk(""); setError(""); }}
        description="The link you have now stops working at once. You get a new one to send. Anyone who typed the passcode types it again."
        onConfirm={async () => { setBusy(true); setError(""); try { const r = await api<{ page: Page; path: string }>("/api/share/page/replace", { id: page.id }); setBusy(false); onFresh(r.page, r.path); } catch (e) { setError(errMsg(e)); setBusy(false); } }} />
      <ConfirmDialog open={ask === "delete"} busy={busy} error={error} danger title={`Delete “${page.title}”?`} confirmLabel="Delete page" onClose={() => { setAsk(""); setError(""); }}
        description="The link stops working at once and the saved copy is deleted. Messages already in your Inbox stay."
        onConfirm={async () => { setBusy(true); setError(""); try { await api("/api/share/page/delete", { id: page.id }); setBusy(false); onToast("Page deleted."); onDeleted(); } catch (e) { setError(errMsg(e)); setBusy(false); } }} />
    </>
  );
}

/* A feedback button: its name, the sites it is on, and the line to paste into the app. */
function ButtonDialog({ repo, project, onClose, onChanged, onToast }: { repo: string; project: Project | null; onClose: () => void; onChanged: () => void; onToast: Toast }) {
  const [f, setF] = useState<Project | null>(project);
  const [name, setName] = useState(project?.name ?? "");
  const [origins, setOrigins] = useState((project?.origins ?? []).join("\n"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ask, setAsk] = useState<"" | "replace" | "delete">("");
  const run = async (path: string, body: Record<string, unknown>, done: string) => {
    setBusy(true); setError("");
    try { const r = await api<{ project?: Project }>(path, body); if (r.project) { setF(r.project); setName(r.project.name); setOrigins(r.project.origins.join("\n")); } onChanged(); onToast(done); setBusy(false); return true; }
    catch (e) { setError(errMsg(e)); setBusy(false); return false; }
  };
  const list = origins.split(/[\s,]+/).filter(Boolean);
  const changed = !f || name.trim() !== f.name || list.join("\n") !== f.origins.join("\n");
  return (
    <>
      <Dialog open={!ask} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
        <DialogContent className="scroll-thin max-h-[90dvh] gap-0 overflow-y-auto p-0 sm:max-w-lg">
          <div className="px-5 pb-2 pr-12 pt-5">
            <DialogTitle>{f ? "Feedback button" : "New feedback button"}</DialogTitle>
            <DialogDescription className="mt-1">Reports go to your Inbox, under {repo}.</DialogDescription>
          </div>
          <form className="flex flex-col gap-4 px-5 pb-4 pt-1 text-[13px]" onSubmit={(e) => { e.preventDefault(); void run("/api/share/feedback/save", { ...(f && { id: f.id }), repo, name, origins: list }, f ? "Saved." : "Button made. Copy the snippet into your app."); }}>
            <label className={field}><span className="font-medium">Name</span><Input value={name} maxLength={60} placeholder="My app" onChange={(e) => setName(e.target.value)} /></label>
            <label className={field}><span className="font-medium">Sites the button is on</span>
              <textarea rows={3} value={origins} spellCheck={false} className={cn(area, "font-mono text-[12.5px]")} placeholder={"https://myapp.example\nhttp://localhost:5173"} onChange={(e) => setOrigins(e.target.value)} />
              <span className={hint}>One address a line, five at most. Reports from pages of other sites are refused. A program can pretend to be your site, so reports are also limited: 5 from one visitor in ten minutes, 100 a day for a button.</span>
            </label>
            <div className="flex justify-end"><Button type="submit" variant={f ? "outline" : "default"} disabled={busy || !changed || list.length === 0}>{busy && <LoaderIcon className="animate-spin motion-reduce:animate-none" />}{f ? "Save" : "Make the button"}</Button></div>
            {f && (
              <div className="flex flex-col gap-2 border-t pt-3">
                <span className="font-medium">Paste this before <span className="font-mono text-[12px]">&lt;/body&gt;</span> in your app</span>
                <code className="rounded-lg bg-muted/70 px-3 py-2 font-mono text-[12px] [overflow-wrap:anywhere]">{snippet(f.key)}</code>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" size="sm" onClick={() => copy(snippet(f.key), onToast, "Snippet copied")}><CopyIcon />Copy snippet</Button>
                  <label className={cn(pick, "ml-auto")}><Checkbox className="mt-0.5" checked={f.enabled} disabled={busy} onCheckedChange={(v) => void run("/api/share/feedback/save", { id: f.id, name: f.name, origins: f.origins, enabled: v === true }, v === true ? "The button takes reports." : "The button is off.")} /><span>Takes reports</span></label>
                </div>
                <p className={hint}>It adds a small “Feedback” button to the corner of the page and sets no cookie. If your app has a Content-Security-Policy, allow this board&apos;s address there for scripts and connections.</p>
              </div>
            )}
            {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-destructive [overflow-wrap:anywhere]">{error}</p>}
          </form>
          <div className="flex flex-wrap justify-end gap-2 border-t px-5 py-3">
            {f && <Button variant="ghost" className="mr-auto text-destructive hover:text-destructive" disabled={busy} onClick={() => setAsk("delete")}>Delete</Button>}
            {f && <Button variant="outline" disabled={busy} onClick={() => setAsk("replace")}>New key</Button>}
            <Button disabled={busy} onClick={onClose}>Done</Button>
          </div>
        </DialogContent>
      </Dialog>
      {f && <ConfirmDialog open={ask === "replace"} busy={busy} error={error} title="Make a new key?" confirmLabel="Make a new key" onClose={() => { setAsk(""); setError(""); }}
        description="The snippet in your app stops sending reports until you paste the new one." onConfirm={() => void run("/api/share/feedback/replace", { id: f.id }, "New key made. Paste the new snippet.").then((ok) => { if (ok) setAsk(""); })} />}
      {f && <ConfirmDialog open={ask === "delete"} busy={busy} error={error} danger title={`Delete “${f.name}”?`} confirmLabel="Delete button" onClose={() => { setAsk(""); setError(""); }}
        description="The button stops taking reports at once. Reports already in your Inbox stay." onConfirm={() => void run("/api/share/feedback/delete", { id: f.id }, "Button deleted.").then((ok) => { if (ok) onClose(); })} />}
    </>
  );
}
