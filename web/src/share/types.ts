/* Client pages and feedback buttons (share.mjs on the server). Everything here is the signed-in person's own. */
export type Conf = { title: string; intro: string; mode: "labels" | "issues"; labels: string[]; issues: number[]; showLabels: string[]; showText: boolean; names: Record<string, string> };
export type Page = {
  id: string; repo: string; title: string; conf: Conf | null; published: boolean; draft: boolean; link: boolean;
  enabled: boolean; until: number; ended: boolean; passcode: boolean; comments: boolean; auto: boolean;
  /** "unreachable": the repository could not be read at the last update, so the page was stopped. */
  paused: string; error: string; updatedAt: number; stale: boolean; counts: { doing: number; next: number; done: number } | null;
};
export type Row = { n: number; text: string; group: "doing" | "next" | "done" };
export type Project = { id: string; repo: string; name: string; origins: string[]; key: string; enabled: boolean; createdAt: number };
export type Shared = { pages: Page[]; projects: Project[]; used: { pages: number; projects: number }; limits: { pages: number; projects: number; inbox: number; staleDays: number; autoMinutes: number; items: number } };
/** What a visitor sent. Text from a stranger: shown as text, and sent on to GitHub only when its person presses for it. */
export type VisitorItem = {
  id: string; kind: "comment" | "approve" | "feedback"; src: string; srcName: string; repo: string; issue: number; about: string;
  text: string; name: string; page: string; pages?: string[]; browser: string; count: number; at: number; lastAt: number;
  /** Feedback only: the start of what other reports in this group said, newest first. */
  others?: { text: string; at: number }[];
};
export type VisitorBox = { items: VisitorItem[]; total: number; max: number };

/** Where a page stands, in a word or two. */
export function pageState(p: Page): { text: string; bad?: boolean; off?: boolean } {
  if (!p.published) return { text: "Not published", off: true };
  if (p.paused) return { text: "Stopped: repository not reachable", bad: true };
  if (p.stale) return { text: "Stopped: not updated for a week", bad: true };
  if (p.ended) return { text: "Ended", off: true };
  if (!p.enabled) return { text: "Switched off", off: true };
  return { text: "On" };
}
export const snippet = (key: string) => `<script src="${window.location.origin}/feedback.js" data-key="${key}" async></script>`;

/** A visitor's words inside a block GitHub shows as plain text: no mention notifies anyone, no markup is drawn. */
export function quoted(text: string) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}
/* A visitor's name, the page address and the words all go inside the quoted block: a name such as "@someone" or
   "![x](address)" then notifies nobody and draws nothing. Outside it stands only what the board or its person wrote. */
const own = (s: string) => s.replace(/[`*_~<>[\]()!@#|\\]/g, " ").replace(/\s+/g, " ").trim(); // the person's own title, kept from being markup all the same
export function asComment(i: VisitorItem) {
  const head = i.kind === "approve" ? `**A visitor of the client page “${own(i.srcName)}” approved this.**` : `**From a visitor of the client page “${own(i.srcName)}”.**`;
  const inside = [...(i.name ? [`Name given: ${i.name}`] : []), ...(i.text ? [i.text] : [])].join("\n\n");
  return `${head} They are not signed in, and what they wrote was not checked.${inside ? `\n\n${quoted(inside)}` : ""}`;
}
export function asIssue(i: VisitorItem) {
  const first = i.text.split("\n")[0].trim().replace(/@(?=\w)/g, "@ "); // a title notifies nobody, and this keeps it so
  const title = (first.length > 80 ? `${first.slice(0, 77)}…` : first) || (i.about ? `Visitor approved: ${i.about}` : "From a visitor");
  const from = i.kind === "feedback" ? `the feedback button “${own(i.srcName)}”` : `the client page “${own(i.srcName)}”`;
  const lines = [
    `**From a visitor**, sent with ${from}${i.count > 1 ? ` (${i.count} reports like this one)` : ""}. They are not signed in, and what they wrote was not checked.`,
    ...(i.about ? [`About: ${own(i.about)}${i.issue ? ` (#${i.issue})` : ""}`] : []),
    ...(i.browser ? [`Browser: ${own(i.browser)}`] : []),
  ];
  const inside = [
    [...((i.pages?.length ? i.pages : i.page ? [i.page] : []).map((p) => `Page: ${p}`)), ...(i.name ? [`Name given: ${i.name}`] : [])].join("\n"),
    i.text,
    ...(i.others ?? []).map((o) => `Another report in this group:\n${o.text}`),
  ].filter(Boolean).join("\n\n");
  return { title, body: `${lines.join("\n")}${inside ? `\n\n${quoted(inside)}` : ""}` };
}
export const since = (ms: number, now = Date.now()) => {
  const m = Math.max(0, Math.floor((now - ms) / 60000));
  if (m < 2) return "just now";
  if (m < 90) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  return h < 36 ? `${h} hours ago` : `${Math.round(h / 24)} days ago`;
};

/* The dialogs here are mounted only while open, so on closing the focus is put back by hand on the button that opened them. */
let opener: HTMLElement | null = null;
export const markOpener = () => { opener = document.activeElement instanceof HTMLElement ? document.activeElement : null; };
export const backToOpener = () => { const el = opener; opener = null; requestAnimationFrame(() => { if (el?.isConnected && !document.querySelector('[role="dialog"]')) el.focus(); }); };
