import { api, q } from "@/lib/api";

/* Pictures in the message box. Every picture is drawn again in the browser before it leaves: what goes out is only
   what is seen, so the place and time a camera wrote into the file stay behind, and it is small enough to be kept
   with the chat (server: chat-pictures.mjs). */
export const MAX_SIDE = 1600;
export const MAX_BYTES = 430_000;
const ready = new WeakSet<File>(); // files this page made itself: not drawn a second time

export const isPicture = (file: { type?: string; name?: string }) => /^image\//i.test(file.type ?? "") || /\.(png|jpe?g|webp|gif|heic|heif|bmp|avif)$/i.test(file.name ?? "");
export const isReady = (file: File) => ready.has(file);

type Drawable = { source: CanvasImageSource; width: number; height: number; close: () => void };
/** The picture as something a canvas can draw, turned the way the camera held it. */
export async function decode(file: Blob): Promise<Drawable> {
  if (typeof createImageBitmap === "function") {
    try { const b = await createImageBitmap(file, { imageOrientation: "from-image" }); return { source: b, width: b.width, height: b.height, close: () => b.close() }; } catch { /* the older way below */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error("unreadable")); img.src = url; });
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} };
  } catch {
    throw new Error("This picture could not be read here. Try a PNG or JPEG, or a screenshot.");
  } finally { URL.revokeObjectURL(url); }
}

const toBlob = (canvas: HTMLCanvasElement, quality: number) => new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("This picture could not be prepared."))), "image/jpeg", quality));

/** A canvas as a JPEG file within the size the board keeps: first less detail, then fewer points. */
export async function canvasToFile(canvas: HTMLCanvasElement, name: string): Promise<File> {
  let c = canvas; let blob = await toBlob(c, 0.86);
  for (const quality of [0.76, 0.66, 0.56]) { if (blob.size <= MAX_BYTES) break; blob = await toBlob(c, quality); }
  while (blob.size > MAX_BYTES && Math.max(c.width, c.height) > 320) {
    const smaller = document.createElement("canvas");
    smaller.width = Math.round(c.width * 0.8); smaller.height = Math.round(c.height * 0.8);
    smaller.getContext("2d")!.drawImage(c, 0, 0, smaller.width, smaller.height);
    c = smaller; blob = await toBlob(c, 0.66);
  }
  const file = new File([blob], `${name.replace(/\.[^.]*$/, "") || "picture"}.jpg`, { type: "image/jpeg" });
  ready.add(file);
  return file;
}

/** Draw a picture again, no larger than MAX_SIDE on its longer side, on white. */
export async function reencode(file: File): Promise<File> {
  if (ready.has(file)) return file;
  const d = await decode(file);
  try {
    if (!d.width || !d.height) throw new Error("This picture could not be read here. Try a PNG or JPEG, or a screenshot.");
    const scale = Math.min(1, MAX_SIDE / Math.max(d.width, d.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(d.width * scale)); canvas.height = Math.max(1, Math.round(d.height * scale));
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(d.source, 0, 0, canvas.width, canvas.height);
    return await canvasToFile(canvas, file.name);
  } finally { d.close(); }
}

/* ---- what the server keeps ---- */
export type KeptPicture = { id: string; name: string; type: string; message: string; at: number };
export const keptPictures = (chat: string) => api<{ pictures: KeptPicture[] }>(`/api/chat/pictures?chat=${q(chat)}`, undefined, { background: true }).then((r) => r.pictures, () => [] as KeptPicture[]);
const srcs = new Map<string, Promise<string>>();
/** A kept picture as something an <img> can show. Only its owner is ever given it. */
export function pictureSrc(id: string): Promise<string> {
  if (!srcs.has(id)) srcs.set(id, api<{ type: string; b64: string }>(`/api/chat/picture?id=${q(id)}`, undefined, { background: true }).then((p) => `data:${p.type};base64,${p.b64}`).catch((e) => { srcs.delete(id); throw e; }));
  return srcs.get(id)!;
}

/* ---- can the chosen model look at a picture ---- */
export type Sees = "yes" | "no" | "unknown";
const seen = new Map<string, Promise<Sees>>();
export function modelSees(provider: string, model: string): Promise<Sees> {
  const key = `${provider}\n${model}`;
  if (!seen.has(key)) seen.set(key, api<{ sees: Sees }>(`/api/chat/sees?provider=${q(provider)}&model=${q(model)}`, undefined, { background: true }).then((r) => r.sees, () => { seen.delete(key); return "unknown" as Sees; }));
  return seen.get(key)!;
}
