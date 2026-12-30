/* Plain words for the loop: one sentence per card that says who has to act, GitHub errors a person can read, and the
   last loop snapshot per repository so a dialog opened from anywhere can say where its issue stands. */
import { useEffect, useState } from "react";
import { api, q } from "@/lib/api";
import type { RingState } from "@/components/state-ring";
import type { Ci, InboxItem, LoopCard, LoopData } from "@/lib/loop";

export type Tone = "" | "bad" | "warn" | "good";
export type Said = { ring: RingState; text: string; detail: string; tone: Tone };
export const toneText: Record<Tone, string> = { "": "text-muted-foreground", bad: "text-destructive", warn: "text-amber-800 dark:text-amber-300", good: "text-success" };

const SIZE: Record<string, string> = { s: "small", m: "medium", l: "large", xs: "very small", xl: "very large" };
export const sizeWord = (s: string) => SIZE[s.toLowerCase()] ?? s;
export const idle = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))}m` : h < 48 ? `${Math.round(h)}h` : `${Math.round(h / 24)}d`);
export const checks = (ci: Ci) => (ci === "success" ? "checks passed" : ci === "failure" ? "checks failing" : ci === "pending" ? "checks running" : "no checks reported");
export const things = (n: number) => `${n} thing${n === 1 ? "" : "s"}`;
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const errorsOf = (c: LoopCard) => c.lint?.problems.filter((p) => p.level === "error") ?? [];

/** Where a task stands, in the words of the person who has to act on it. Never says more than the facts on the card. */
export function say(c: LoopCard): Said {
  const pr = c.pr;
  const tries = pr && pr.iteration > 0 ? `try ${pr.iteration} of ${pr.of}` : "";
  switch (c.state) {
    case "needs-human": return { ring: "needs", text: "Needs your decision", detail: pr && pr.iteration > 0 ? `stuck after ${pr.iteration} ${pr.iteration === 1 ? "try" : "tries"}` : "an agent asked for you", tone: "bad" };
    case "approved":
      if (pr?.ci === "failure") return { ring: "needs", text: "Reviewed, but checks are failing", detail: "look before merging", tone: "warn" };
      if (pr?.ci === "pending") return { ring: "asks", text: "Reviewed", detail: "checks still running", tone: "" };
      return { ring: "ready", text: "Ready to merge", detail: pr?.ci === "success" ? "reviewed, checks passed" : "reviewed, no checks reported", tone: "good" };
    case "changes-requested": return { ring: "running", text: "Agent is fixing it", detail: [tries, pr?.ci === "failure" ? "checks failing" : ""].filter(Boolean).join(", "), tone: pr?.ci === "failure" ? "warn" : "" };
    case "in-review": return { ring: "running", text: "In review", detail: pr ? checks(pr.ci) : "", tone: pr?.ci === "failure" ? "warn" : "" };
    case "claimed":
      if (c.claim?.stale) return { ring: "asks", text: `Quiet for ${idle(c.claim.idleHours)}`, detail: "will be handed back", tone: "warn" };
      return { ring: "running", text: c.claim?.kind === "human" ? `${c.claim.by ? `@${c.claim.by}` : "Someone"} is on it` : "Agent working", detail: c.claim ? `last active ${idle(c.claim.idleHours)} ago` : "", tone: "" };
    case "ready": { const n = errorsOf(c).length; return n ? { ring: "needs", text: `Missing ${things(n)}`, detail: "ask the planner", tone: "bad" } : { ring: "open", text: "", detail: "", tone: "" }; }
    case "blocked": return { ring: "blocked", text: c.blockedBy.length ? `Waits for ${c.blockedBy.slice(0, 3).map((d) => `#${d.number}`).join(", ")}${c.blockedBy.length > 3 ? ` and ${c.blockedBy.length - 3} more` : ""}` : "Blocked", detail: "", tone: "" };
    default: return { ring: "done", text: "Done", detail: "", tone: "" };
  }
}
/** The status as one short word or two, for a list that already shows the title. */
export const sayShort = (c: LoopCard) => { const s = say(c); return s.text || "Ready"; };

/** One inbox row: which group it belongs to, and the line under its title. */
export function sayInbox(i: InboxItem): Said & { waits: boolean } {
  if (i.kind === "needs-human") return { ring: "needs", text: "Needs your decision", detail: i.detail.replace(/ of \d+ tries on pull request #\d+$/, " tries").replace(/ on pull request #\d+$/, "").replace(/: read the last comment on the issue$/, ""), tone: "bad", waits: true };
  if (i.kind === "merge") return i.ci === "failure" ? { ring: "needs", text: "Reviewed, but checks are failing", detail: "", tone: "warn", waits: true }
    : { ring: "ready", text: "Ready to merge", detail: i.ci === "success" ? "reviewed, checks passed" : i.ci === "pending" ? "reviewed, checks still running" : "reviewed", tone: "good", waits: true };
  if (i.kind === "ci-failed") return { ring: "running", text: "Agent is fixing it", detail: "checks failing", tone: "warn", waits: false };
  return { ring: "asks", text: "Gone quiet", detail: i.pr ? "will be handed back" : "no pull request yet, will be handed back", tone: "warn", waits: false };
}

/* ---- GitHub errors ---- */
/** A GitHub error in plain words; the raw text stays available behind "Details". Anything else is passed through. */
export function plainError(raw: string): { text: string; details: string } {
  const m = /GitHub (\d{3})\b/.exec(raw);
  if (!m) return { text: raw, details: "" };
  const s = Number(m[1]);
  const what = /\/issues\/\d+/.test(raw) ? "that issue" : /\/pulls\/\d+/.test(raw) ? "that pull request" : "it";
  const text = s === 401 ? "GitHub did not accept the sign-in. Reconnect the account in Settings."
    : s === 404 ? `GitHub could not find ${what}, or this account cannot see it.`
    : s === 403 || s === 429 ? (/rate limit/i.test(raw) ? "GitHub's hourly limit is used up. Try again later." : /SAML|SSO/i.test(raw) ? "This organization asks you to authorize the token for single sign-on first." : "This account is not allowed to do that on GitHub.")
    : s === 405 || s === 409 ? "GitHub says this cannot be merged as it stands."
    : s === 422 ? "GitHub did not accept that change."
    : s >= 500 ? "GitHub is having trouble. Try again in a moment." : `GitHub refused the request (${s}).`;
  return { text, details: raw };
}

/* ---- the last snapshot per repository ---- */
const snaps = new Map<string, LoopData>();
const waiters = new Set<() => void>();
export function rememberSnapshot(d: LoopData) { if (snaps.get(d.repo) === d) return; snaps.set(d.repo, d); if (snaps.size > 12) snaps.delete(snaps.keys().next().value!); for (const w of waiters) w(); }
export const snapshotOf = (repo: string) => snaps.get(repo) ?? null;

/** The loop snapshot for a repository: the one on screen if there is one, else read once (the server keeps it a few seconds). */
export function useSnapshot(repo: string, enabled = true): LoopData | null {
  const [, bump] = useState(0);
  useEffect(() => { const w = () => bump((n) => n + 1); waiters.add(w); return () => { waiters.delete(w); }; }, []);
  useEffect(() => {
    if (!repo || !enabled || snaps.has(repo)) return;
    let live = true;
    api<LoopData>(`/api/loop?repo=${q(repo)}`, undefined, { background: true }).then((d) => { if (live) rememberSnapshot(d); }).catch(() => { /* the dialog works without it */ });
    return () => { live = false; };
  }, [repo, enabled]);
  return repo && enabled ? snapshotOf(repo) : null;
}

/* ---- what the board looked like last time, so loading can draw the same shape ---- */
export type Shape = { needs: number; doing: number; ready: number; blocked: number; done: number };
const shapeKey = (repo: string) => `gh-board:shape:${repo}`;
export function saveShape(repo: string, s: Shape) { try { localStorage.setItem(shapeKey(repo), JSON.stringify(s)); } catch { /* private mode */ } }
export function lastShape(repo: string): Shape | null {
  try { const s = JSON.parse(localStorage.getItem(shapeKey(repo)) || "null"); return s && typeof s.ready === "number" ? s : null; } catch { return null; }
}

/* ---- the inbox across repositories (server: loop/inbox.mjs) ---- */
export type Suggestion = { id: string; kind: "not-ready" | "ready-no-run" | "epic-done" | "setup"; repo: string; title: string; detail: string; issues: number[]; action: "ask" | "run" | "issue" | "setup" | null };
export type InboxRepo = { repo: string; ok: boolean; error: string; count: number; pinned: boolean };
export type AllInbox = { at: string; repos: InboxRepo[]; items: (InboxItem & { repo: string })[]; suggestions: Suggestion[]; pins: string[] };
