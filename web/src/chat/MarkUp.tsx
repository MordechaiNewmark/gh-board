import { useCallback, useEffect, useRef, useState } from "react";
import { CircleIcon, MoveUpRightIcon, PencilIcon, SquareIcon, Undo2Icon, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { canvasToFile, decode } from "./picture";

/* Marking a picture before it is sent: a circle, an arrow, a box or a free line on what is meant. It works by touch,
   by mouse and from the keyboard (arrow keys move a pointer, Enter starts and ends a mark), and every mark can be
   taken back. The marks are drawn into the picture itself, so the model sees exactly what the person sees. */
type Tool = "circle" | "arrow" | "box" | "pen";
type P = [number, number];
type Mark = { tool: Tool; pts: P[] };
const TOOLS: { id: Tool; label: string; icon: LucideIcon }[] = [
  { id: "circle", label: "Circle", icon: CircleIcon },
  { id: "arrow", label: "Arrow", icon: MoveUpRightIcon },
  { id: "box", label: "Box", icon: SquareIcon },
  { id: "pen", label: "Pen", icon: PencilIcon },
];
const INK = "#e5484d";

function drawMark(ctx: CanvasRenderingContext2D, m: Mark, width: number) {
  const [a, b] = [m.pts[0], m.pts[m.pts.length - 1]];
  const path = () => {
    ctx.beginPath();
    if (m.tool === "circle") ctx.ellipse((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.abs(b[0] - a[0]) / 2, Math.abs(b[1] - a[1]) / 2, 0, 0, Math.PI * 2);
    else if (m.tool === "box") ctx.rect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    else if (m.tool === "pen") { ctx.moveTo(a[0], a[1]); for (const p of m.pts.slice(1)) ctx.lineTo(p[0], p[1]); }
    else {
      const angle = Math.atan2(b[1] - a[1], b[0] - a[0]); const head = Math.min(width * 5, Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.6);
      ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      for (const turn of [2.6, -2.6]) { ctx.moveTo(b[0], b[1]); ctx.lineTo(b[0] + head * Math.cos(angle + turn), b[1] + head * Math.sin(angle + turn)); }
    }
  };
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  // A white edge under the colour, so a mark shows on any picture.
  ctx.strokeStyle = "#fff"; ctx.lineWidth = width + Math.max(2, width * 0.7); path(); ctx.stroke();
  ctx.strokeStyle = INK; ctx.lineWidth = width; path(); ctx.stroke();
}
const span = (m: Mark) => { const xs = m.pts.map((p) => p[0]); const ys = m.pts.map((p) => p[1]); return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)); };

export function MarkUp({ file, onDone, onClose }: { file: File; onDone: (marked: File) => void; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = useRef<{ source: CanvasImageSource; width: number; height: number; close: () => void } | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [tool, setTool] = useState<Tool>("circle");
  const [marks, setMarks] = useState<Mark[]>([]);
  const [draft, showDraft] = useState<Mark | null>(null);
  const live = useRef<Mark | null>(null); // the mark being drawn, as the pointer events see it
  const setDraft = (d: Mark | null) => { live.current = d; showDraft(d); };
  const [pointer, setPointer] = useState<P | null>(null); // the keyboard's pointer, once the keyboard is used
  const [said, setSaid] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dragging = useRef(false);

  useEffect(() => {
    let live = true;
    decode(file).then((d) => { if (!live) return d.close(); image.current = d; setSize({ w: d.width, h: d.height }); }, (e) => { if (live) setError(String(e?.message || e)); });
    return () => { live = false; image.current?.close(); image.current = null; };
  }, [file]);

  const stroke = size ? Math.max(3, Math.round(Math.max(size.w, size.h) / 220)) : 3;
  const paint = useCallback((ctx: CanvasRenderingContext2D, all: Mark[], withPointer: P | null) => {
    const img = image.current; if (!img) return;
    ctx.clearRect(0, 0, img.width, img.height);
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, img.width, img.height);
    ctx.drawImage(img.source, 0, 0, img.width, img.height);
    for (const m of all) drawMark(ctx, m, stroke);
    if (withPointer) {
      const r = stroke * 4; const [x, y] = withPointer;
      for (const [colour, w] of [["#fff", stroke + 2], ["#111", Math.max(1, stroke - 1)]] as const) {
        ctx.strokeStyle = colour; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x - r, y); ctx.lineTo(x + r, y); ctx.moveTo(x, y - r); ctx.lineTo(x, y + r); ctx.stroke();
      }
    }
  }, [stroke]);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (ctx && size) paint(ctx, draft ? [...marks, draft] : marks, pointer);
  }, [size, marks, draft, pointer, paint]);

  const at = (e: { clientX: number; clientY: number }): P => {
    const c = canvas.current!; const r = c.getBoundingClientRect();
    return [Math.min(c.width, Math.max(0, ((e.clientX - r.left) * c.width) / r.width)), Math.min(c.height, Math.max(0, ((e.clientY - r.top) * c.height) / r.height))];
  };
  const extend = (m: Mark, p: P): Mark => (m.tool === "pen" ? { ...m, pts: [...m.pts, p] } : { ...m, pts: [m.pts[0], p] });
  const commit = (m: Mark | null) => {
    setDraft(null);
    if (!m || m.pts.length < 2 || span(m) < stroke * 2) return; // a tap, not a mark
    setMarks((all) => [...all, m]);
    setSaid(`${TOOLS.find((t) => t.id === m.tool)!.label} added. ${marks.length + 1} mark${marks.length ? "s" : ""}.`);
  };
  const undo = () => {
    if (draft) return setDraft(null);
    setMarks((all) => all.slice(0, -1));
    if (marks.length) setSaid(`Last mark taken back. ${marks.length - 1} left.`);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (!size) return;
    const step = Math.max(size.w, size.h) * (e.shiftKey ? 0.08 : 0.02);
    const move: Record<string, P> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (move[e.key]) {
      e.preventDefault();
      const from = pointer ?? [size.w / 2, size.h / 2];
      const next: P = [Math.min(size.w, Math.max(0, from[0] + move[e.key][0])), Math.min(size.h, Math.max(0, from[1] + move[e.key][1]))];
      setPointer(next);
      if (draft) setDraft(extend(draft, next));
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const here = pointer ?? [size.w / 2, size.h / 2];
      if (!pointer) setPointer(here);
      if (draft) commit(draft); else { setDraft({ tool, pts: [here] }); setSaid(`${TOOLS.find((t) => t.id === tool)!.label} started. Move with the arrow keys, then press Enter.`); }
    } else if (e.key === "Escape" && draft) { e.preventDefault(); e.stopPropagation(); setDraft(null); setSaid("Mark dropped."); }
    else if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); undo(); }
  };

  async function finish() {
    const img = image.current; if (!img || busy) return;
    setBusy(true); setError("");
    try {
      const out = document.createElement("canvas"); out.width = img.width; out.height = img.height;
      paint(out.getContext("2d")!, marks, null);
      onDone(await canvasToFile(out, file.name));
    } catch (e) { setError(String((e as Error)?.message || e)); setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent data-markup className="flex max-h-[96dvh] flex-col gap-3 p-4 sm:max-w-3xl"
        onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); } }}
        // A mark that is half drawn is dropped by Escape; only then does Escape close the dialog.
        onEscapeKeyDown={(e) => { if (draft) { e.preventDefault(); setDraft(null); setSaid("Mark dropped."); } }}>
        <DialogHeader>
          <DialogTitle>Mark the picture</DialogTitle>
          <DialogDescription>Draw on what you mean. Then say what to change in your message.</DialogDescription>
        </DialogHeader>
        <div role="toolbar" aria-label="Marking tools" className="flex flex-wrap items-center gap-1.5">
          {TOOLS.map((t) => (
            <button key={t.id} type="button" aria-pressed={tool === t.id} onClick={() => setTool(t.id)}
              className={cn("flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 pointer-coarse:h-11 pointer-coarse:px-3", tool === t.id ? "border-foreground/40 bg-accent font-medium text-foreground" : "text-muted-foreground")}>
              <t.icon aria-hidden className="size-4" />{t.label}
            </button>
          ))}
          <button type="button" onClick={undo} disabled={!marks.length && !draft} aria-keyshortcuts="Control+Z" title="Take back the last mark (Ctrl+Z)"
            className="ml-auto flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50 pointer-coarse:h-11 pointer-coarse:px-3">
            <Undo2Icon aria-hidden className="size-4" />Undo
          </button>
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg bg-muted/60">
          {size ? (
            <canvas ref={canvas} width={size.w} height={size.h} tabIndex={0} role="application"
              aria-label={`The picture, with ${marks.length} mark${marks.length === 1 ? "" : "s"}. Arrow keys move the pointer, Enter starts and ends a mark, Backspace takes the last one back.`}
              className="block max-h-[58dvh] max-w-full cursor-crosshair touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onKeyDown={onKey}
              onPointerDown={(e) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); dragging.current = true; setPointer(null); setDraft({ tool, pts: [at(e)] }); }}
              onPointerMove={(e) => { if (dragging.current && live.current) setDraft(extend(live.current, at(e))); }}
              onPointerUp={(e) => { if (!dragging.current) return; dragging.current = false; commit(live.current ? extend(live.current, at(e)) : null); }}
              onPointerCancel={() => { dragging.current = false; setDraft(null); }} />
          ) : <p className="p-10 text-sm text-muted-foreground">{error || "Opening the picture…"}</p>}
        </div>
        <p className="text-xs text-muted-foreground pointer-coarse:hidden">With the keyboard: click the picture, move the pointer with the arrow keys (Shift moves further), press Enter to start a mark and Enter again to end it.</p>
        <p role="status" aria-live="polite" className="sr-only">{said}</p>
        {size && error && <p role="alert" className="text-[13px] text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" onClick={finish} disabled={!size || busy}>{busy ? "Preparing…" : marks.length ? "Use the marked picture" : "Use the picture as it is"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
