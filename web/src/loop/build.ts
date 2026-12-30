/* Types and small helpers for the story of one piece of work, undo, and the run guess (server: build.mjs). */
import { useEffect, useSyncExternalStore } from "react";
import type { LoopHandle } from "@/lib/loop";

export type StepState = "done" | "now" | "todo" | "stopped" | "failed";
export type TryLink = { url: string; host: string; name: string; from: string; production: boolean };
export type Trying = { repo: string; pr: number; sha: string; status: "preparing" | "starting" | "ready" | "failed" | "stopped"; url: string; startedAt: string; error: string; tail: string[]; stopsAt: string };
export type Story = {
  repo: string; at: "planned" | "building" | "checking" | "ready" | "live"; mark: StepState; line: string; stop: string;
  steps: { id: string; label: string; state: StepState }[];
  issue: { number: number; title: string } | null;
  pr: { number: number; url: string; state: "open" | "merged" | "closed"; base: string; draft: boolean; fork: boolean } | null;
  preview: { state: "ready" | "pending" | "failed" | "none" | "unknown"; links: TryLink[]; hint: string } | null;
  can: { ship: boolean; change: boolean; undo: boolean; build: boolean };
  troubled: boolean; tryLocal: boolean; trying: Trying | null;
};
export type UndoLook = {
  number: number; title: string; base: string; mainBranch: string; otherBranch: boolean; mergedAt: string; later: number | null;
  existing: { number: number; url: string; merged: boolean } | null; state: "can" | "not-merged" | "prepared" | "undone" | "no-permission"; reason: string;
};
export type Range = [number, number];
export type Guess = {
  repo: string; kind: string; size: string; model: string; billing: "api" | "subscription"; basis: "same" | "repo" | "kind" | "none"; n: number; ms: Range | null; usd: Range | null;
  accuracy: { time: { of: number; hit: number }; cost: { of: number; hit: number } };
  last: { at: string; ms: number; usd: number | null; ok: boolean; guess: { ms: Range | null; usd: Range | null } | null } | null; known: number;
};

/* "4 min", "1 h 10 min", "40 sec": a length of time in the words a person would use. */
export function span(ms: number) {
  const s = Math.max(0, ms) / 1000;
  if (s < 50) return `${Math.max(1, Math.round(s / 5) * 5)} sec`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
export function spanRange(r: Range) {
  const [a, b] = [span(r[0]), span(r[1])];
  if (a === b) return `about ${a}`;
  const unit = / (sec|min)$/.exec(b)?.[1]; // "4 to 11 min", not "4 min to 11 min"
  return unit && a.endsWith(` ${unit}`) && !a.includes(" h") && !b.includes(" h") ? `${a.slice(0, -unit.length - 1)} to ${b}` : `${a} to ${b}`;
}
export const usd = (v: number) => (v > 0 && v < 0.01 ? "under $0.01" : `$${v.toFixed(2)}`);
export const usdRange = (r: Range) => (usd(r[0]) === usd(r[1]) ? `about ${usd(r[0])}` : `${usd(r[0])} to ${usd(r[1])}`);

/* What the app hands to the pieces of this feature wherever they are mounted: the run state of the repository on screen
   (the owner's only), toasts, and the two ways on (open a pull request's review, hand a prompt to the chat). One App, one value. */
export type Bridge = { repo: string; loop: LoopHandle | null; toast: (text: string, kind?: "error" | "info") => void; review: (pr: number) => void; ask: (prompt: string) => void };
let bridge: Bridge | null = null;
const listeners = new Set<() => void>();
export function useBuildBridge(value: Bridge) {
  bridge = value;
  useEffect(() => { for (const l of listeners) l(); });
  useEffect(() => () => { bridge = null; }, []);
}
export const useBridge = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => bridge, () => null);

/* "Ship it" pressed away from the review: the review opens with its usual merge confirmation, once. */
let intent: { repo: string; pr: number; action: "merge" } | null = null;
export const setReviewIntent = (repo: string, pr: number, action: "merge") => { intent = { repo, pr, action }; };
export const takeReviewIntent = (repo: string, pr: number) => { const i = intent; if (!i || i.repo !== repo || i.pr !== pr) return null; intent = null; return i.action; };
