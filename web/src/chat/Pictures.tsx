import { useContext, useEffect, useState } from "react";
import { useAui, useAuiState } from "@assistant-ui/react";
import { useShallow } from "zustand/react/shallow";
import { ImagePlusIcon, PenLineIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errMsg } from "@/lib/api";
import { useSelection } from "@/settings/providers";
import { ChatControlsContext } from "./ComposerControls";
import { MarkUp } from "./MarkUp";
import { keptPictures, modelSees, pictureSrc, type KeptPicture, type Sees } from "./picture";
import { useChatId, type CreatedIssue } from "./runtime";

const QUIET = "flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 pointer-coarse:h-11";

/* Under the pictures in the message box: the way to mark one, and a plain line when the chosen model cannot look at pictures. */
export function ComposerPictures() {
  const aui = useAui();
  const pictures = useAuiState(useShallow((s) => s.composer.attachments.filter((a) => a.type === "image" && !!a.file)));
  const { provider, model } = useSelection();
  const [sees, setSees] = useState<Sees>("yes");
  const [marking, setMarking] = useState<{ id: string; file: File } | null>(null);
  const any = pictures.length > 0;
  useEffect(() => {
    let live = true;
    if (!any) return;
    void modelSees(provider, model).then((v) => { if (live) setSees(v); });
    return () => { live = false; };
  }, [any, provider, model]);
  if (!any && !marking) return null;
  return (
    <div data-pictures className="flex flex-wrap items-center gap-x-1 gap-y-0.5 px-2 pt-1">
      {pictures.map((a, i) => (
        <button key={a.id} type="button" className={QUIET} onClick={() => setMarking({ id: a.id, file: a.file! })} aria-label={pictures.length > 1 ? `Mark picture ${i + 1}, ${a.name}` : "Mark the picture"}>
          <PenLineIcon aria-hidden className="size-3.5" />{pictures.length > 1 ? `Mark picture ${i + 1}` : "Mark the picture"}
        </button>
      ))}
      {any && sees === "no" && <p role="alert" className="basis-full px-2 pb-1 text-[13px] text-destructive">This model cannot look at pictures. Pick another model below, or remove the picture and describe it in words.</p>}
      {any && sees === "unknown" && <p className="basis-full px-2 pb-1 text-[13px] text-muted-foreground">This board does not know whether this model can look at pictures. If the answer ignores the picture, pick Claude, GPT or Gemini.</p>}
      {marking && <MarkUp file={marking.file} onClose={() => setMarking(null)} onDone={async (marked) => {
        const at = marking; setMarking(null);
        // The marked picture takes the place of the one it was drawn on.
        try { await aui.composer().attachment({ id: at.id }).remove(); } catch { /* already gone */ }
        await aui.composer().addAttachment(marked);
      }} />}
    </div>
  );
}

/* On a receipt, when the chat holds a picture: where the picture is, and the way to put it into an issue. GitHub has
   no upload for this, so it is committed to the repository, only after the person has read what that means and pressed. */
export function PictureToIssue({ repo, made }: { repo: string; made: CreatedIssue[] }) {
  const chat = useChatId();
  const controls = useContext(ChatControlsContext);
  const [kept, setKept] = useState<KeptPicture[]>([]);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState("");
  const [number, setNumber] = useState(made[0]?.number ?? 0);
  const [src, setSrc] = useState("");
  const [isPublic, setPublic] = useState(() => controls?.repos.find((r) => r.name.toLowerCase() === repo.toLowerCase())?.private === false);
  const [agreed, setAgreed] = useState(false);
  const [state, setState] = useState<{ busy?: boolean; error?: string; done?: { url: string; number: number; comment: string } }>({});
  useEffect(() => { let live = true; if (chat) void keptPictures(chat).then((p) => { if (live) { setKept(p); setPick(p.at(-1)?.id ?? ""); } }); return () => { live = false; }; }, [chat]);
  useEffect(() => { let live = true; setSrc(""); if (open && pick) pictureSrc(pick).then((s) => { if (live) setSrc(s); }, () => {}); return () => { live = false; }; }, [open, pick]);
  if (!kept.length || !repo || !made.length) return null;
  const readOnly = !!controls?.auth.readOnly;
  async function add() {
    setState({ busy: true });
    try {
      const r = await api<{ url: string; number: number; comment: string }>("/api/chat/picture/attach", { id: pick, repo, number, confirm: true, ...(isPublic && agreed ? { public: true } : {}) });
      setState({ done: r });
    } catch (e) {
      const text = errMsg(e);
      if (/is public: anyone on the internet/.test(text) && !isPublic) { setPublic(true); setState({}); } else setState({ error: text });
    }
  }
  return (
    <div data-picture-issue className="ml-[23px] mt-1.5 text-[13px] text-muted-foreground">
      <p>{kept.length === 1 ? "Your picture is" : "Your pictures are"} kept with this chat, for you only. The issue describes {kept.length === 1 ? "it" : "them"} in words: GitHub has no way to add a picture from here.</p>
      {state.done
        ? <p className="mt-1 text-foreground/85">The picture is now in a comment on #{state.done.number}.{state.done.comment && <> <a className="underline underline-offset-2" href={state.done.comment} target="_blank" rel="noopener noreferrer">Open it on GitHub</a></>}</p>
        : !readOnly && <button type="button" className={`${QUIET} -ml-2 mt-0.5`} onClick={() => { setOpen(true); setState({}); setAgreed(false); }}><ImagePlusIcon aria-hidden className="size-3.5" />Put the picture in the issue</button>}
      <Dialog open={open && !state.done} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Put the picture in the issue</DialogTitle>
            <DialogDescription>This saves the picture as a file in {repo}, on a separate branch called board-attachments that holds pictures only, and shows it in a comment on the issue. Everyone who can see the repository can then see the picture.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 text-sm">
            {src ? <img src={src} alt="The picture that will be added" className="max-h-48 w-full rounded-lg border bg-muted object-contain" /> : <div className="h-24 rounded-lg bg-muted" aria-hidden />}
            {kept.length > 1 && (
              <label className="flex flex-col gap-1 text-[13px]">Which picture
                <select value={pick} onChange={(e) => setPick(e.target.value)} className="h-9 rounded-md border bg-background px-2 text-sm pointer-coarse:h-11">{kept.map((p, i) => <option key={p.id} value={p.id}>{`Picture ${i + 1}: ${p.name}`}</option>)}</select>
              </label>
            )}
            {made.length > 1 && (
              <label className="flex flex-col gap-1 text-[13px]">Which issue
                <select value={number} onChange={(e) => setNumber(Number(e.target.value))} className="h-9 rounded-md border bg-background px-2 text-sm pointer-coarse:h-11">{made.map((i) => <option key={i.number} value={i.number}>{`#${i.number} ${i.title}`.slice(0, 80)}</option>)}</select>
              </label>
            )}
            {isPublic && (
              <label className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-[13px] leading-relaxed text-amber-900 dark:text-amber-100">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 size-4 shrink-0" />
                <span><span className="font-medium">{repo} is public.</span> Anyone on the internet could see this picture, and it stays in the repository's history even if the issue is deleted. Tick this to add it anyway.</span>
              </label>
            )}
            {state.error && <p role="alert" className="text-[13px] text-destructive [overflow-wrap:anywhere]">{state.error}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Keep it in the chat only</Button>
            <Button type="button" onClick={add} disabled={!!state.busy || !pick || (isPublic && !agreed)}>{state.busy ? "Adding…" : `Add it to #${number}`}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
