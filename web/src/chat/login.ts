import { api } from "@/lib/api";
import { CLAUDE, type Provider, type ProvidersView } from "@/settings/providers";

/* /login in the chat box: which sign-in it means, and the browser half of OpenRouter's PKCE flow. */

export const OPENROUTER = "openrouter";
export const GITHUB = "github";

/** "/login" or "/login <name>": the name asked for ("" for none), or null when the text is something else. */
export const parseLogin = (text: string) => { const m = /^\/login(?:\s+(.*))?$/i.exec(text); return m ? (m[1] ?? "").trim() : null; };

export const isOpenRouter = (p: Provider) => { try { return new URL(p.baseUrl ?? "").origin === "https://openrouter.ai"; } catch { return false; } };

/** The sign-ins offered, in order. Providers come from Settings; OpenRouter and GitHub are always there. */
export function loginTargets(view: ProvidersView | null) {
  const others = (view?.providers ?? []).filter((p) => p.id !== CLAUDE && !isOpenRouter(p));
  return [{ id: CLAUDE, label: "Claude" }, ...others.map((p) => ({ id: p.id, label: p.label })), { id: OPENROUTER, label: "OpenRouter" }, { id: GITHUB, label: "GitHub" }];
}

/** The target a typed name means; with no name, the provider selected in the chat. null when nothing matches. */
export function resolveTarget(name: string, selected: string, view: ProvidersView | null): string | null {
  const asTarget = (id: string) => { const p = view?.providers.find((x) => x.id === id); return p && isOpenRouter(p) ? OPENROUTER : id; };
  if (!name) return asTarget(selected);
  const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const want = flat(name);
  const targets = loginTargets(view);
  const hit = targets.find((t) => flat(t.id) === want || flat(t.label) === want) ?? targets.find((t) => want && flat(t.label).includes(want));
  return hit?.id ?? null;
}

const PENDING = "gh-board:openrouter-signin";
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

/** The OpenRouter authorization address. The verifier stays in this browser until the callback returns. */
export async function openRouterAuthUrl(): Promise<string> {
  if (!crypto.subtle) throw new Error("OpenRouter sign-in needs https or localhost. Paste a key instead.");
  const verifier = random();
  const state = random();
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  localStorage.setItem(PENDING, JSON.stringify({ verifier, state, at: Date.now() }));
  const p = new URLSearchParams({ callback_url: `${window.location.origin}/oauth/openrouter`, code_challenge: challenge, code_challenge_method: "S256", state, key_label: "gh-board" });
  return `https://openrouter.ai/auth?${p}`;
}

/** If the address carries an OpenRouter callback, remove it and return the exchange to run; else null. */
export function takeOpenRouterCallback(): (() => Promise<{ id: string }>) | null {
  const url = new URL(window.location.href);
  const code = url.searchParams.get("openrouter_code");
  const state = url.searchParams.get("openrouter_state");
  if (!code) return null;
  url.searchParams.delete("openrouter_code");
  url.searchParams.delete("openrouter_state");
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  let saved: { verifier: string; state: string; at: number } | null = null;
  try { saved = JSON.parse(localStorage.getItem(PENDING) ?? "null"); } catch { /* treated as none */ }
  // Only a sign-in this browser started is finished: a link someone else made has no matching state.
  if (!saved || saved.state !== state || Date.now() - saved.at > 15 * 60e3) return null;
  localStorage.removeItem(PENDING);
  const { verifier } = saved;
  return () => api<{ id: string }>("/api/login/openrouter", { code, verifier });
}
