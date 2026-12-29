import { useSyncExternalStore } from "react";

/** Whether a media query matches, kept current as the window changes. */
export function useMedia(query: string) {
  return useSyncExternalStore(
    (f) => { const m = window.matchMedia(query); m.addEventListener("change", f); return () => m.removeEventListener("change", f); },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** A yes/no choice remembered in this browser. */
export function readFlag(key: string, fallback: boolean) {
  try { const v = localStorage.getItem(key); return v === null ? fallback : v === "1"; } catch { return fallback; }
}
export function writeFlag(key: string, on: boolean) {
  try { localStorage.setItem(key, on ? "1" : "0"); } catch { /* storage unavailable */ }
}
