/* Push on this device: asking the browser for a subscription, and telling which of the person's devices this one is. */

export type PushState = "ok" | "unsupported" | "blocked";
/** Whether this browser can take a push at all. On an iPhone or iPad only a board added to the Home Screen can. */
export function pushState(): PushState {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window) || !window.isSecureContext) return "unsupported";
  return Notification.permission === "denied" ? "blocked" : "ok";
}
export const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

const worker = () => navigator.serviceWorker.register("/sw.js", { scope: "/" });
const bytes = (b64: string) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** The same short mark the server gives each device, so the list can say "this device" without ever sending an address back. */
export async function tailOf(endpoint: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}
/** The mark of this device's subscription, or "" when it has none. Asks for nothing. */
export async function thisDevice(): Promise<string> {
  if (pushState() === "unsupported") return "";
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    return sub ? await tailOf(sub.endpoint) : "";
  } catch { return ""; }
}
/** Ask the person (the browser's own question), then the browser for a subscription under the board's key. */
export async function subscribe(key: string): Promise<PushSubscriptionJSON> {
  const answer = await Notification.requestPermission();
  if (answer !== "granted") throw new Error(answer === "denied" ? "Notifications are blocked for this site. Allow them in the browser's site settings, then try again." : "Notifications were not allowed, so nothing was turned on.");
  const reg = await worker();
  await navigator.serviceWorker.ready;
  // A subscription made under another key (the board's key changed) cannot be reused.
  const old = await reg.pushManager.getSubscription();
  if (old) await old.unsubscribe().catch(() => {});
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  return sub.toJSON();
}
export async function unsubscribe() {
  try { const reg = await navigator.serviceWorker.getRegistration("/"); const sub = await reg?.pushManager.getSubscription(); await sub?.unsubscribe(); } catch { /* the server forgets it either way */ }
}
/** "Chrome on Windows": a name a person recognises in their list of devices. */
export function deviceName() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "A browser";
  const on = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (isApple() && /Macintosh/.test(ua)) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  return on ? `${browser} on ${on}` : browser;
}
export const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } };
