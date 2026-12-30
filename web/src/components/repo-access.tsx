import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLinkIcon, FolderGit2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/issue-bits";
import { api } from "@/lib/api";

/* Sign-in through the board's GitHub App: the person chose, on GitHub, which repositories the board may use.
   Everything here is shown only then; for every other way of connecting GitHub it renders nothing. */
type Place = { id: number; account: string; type: "User" | "Organization"; selection: "all" | "selected"; suspended: boolean };
export type RepoAccess = { chosen: boolean; login?: string; status?: "ok" | "ended" | "error"; error?: string; places?: Place[]; manageUrl?: string };
export type RepoAccessState = { access: RepoAccess | null; asked: boolean; leave: () => void };

/**
 * What GitHub says this person let the board use. Read when they are signed in, again when they come back to this tab
 * after opening GitHub's page, and when GitHub sent them back here (?access=...). `onChanged` reloads the repository list.
 */
export function useRepoAccess(on: boolean, onChanged: () => void): RepoAccessState {
  const [access, setAccess] = useState<RepoAccess | null>(null);
  const [asked, setAsked] = useState(false); // an organization owner has to approve first
  const away = useRef(false);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const load = useCallback(async () => { const a = await api<RepoAccess>("/api/github/access").catch(() => null); if (a) setAccess(a); }, []);
  useEffect(() => {
    if (!on) return;
    const came = new URLSearchParams(window.location.search).get("access");
    if (came) { if (came === "asked") setAsked(true); window.history.replaceState(null, "", window.location.pathname + window.location.hash); }
    void load();
  }, [on, load]);
  useEffect(() => {
    if (!on) return;
    const back = () => {
      if (!away.current || document.visibilityState !== "visible") return;
      away.current = false;
      void load().then(() => changed.current());
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener("focus", back); document.removeEventListener("visibilitychange", back); };
  }, [on, load]);
  return { access, asked, leave: useCallback(() => { away.current = true; }, []) };
}

const safe = (url?: string) => (url && /^https?:\/\//.test(url) ? url : "");

/** Opens GitHub's own page for this app in a new tab; the list refreshes when the person comes back. */
function ManageLink({ state, variant = "outline", children }: { state: RepoAccessState; variant?: "outline" | "default"; children: string }) {
  const href = safe(state.access?.manageUrl);
  if (!href) return null;
  return (
    <Button asChild variant={variant} size="sm" className="shrink-0">
      <a href={href} target="_blank" rel="noopener noreferrer" onClick={state.leave}>{children}<ExternalLinkIcon aria-hidden /><span className="sr-only"> (opens GitHub in a new tab)</span></a>
    </Button>
  );
}

function words(state: RepoAccessState) {
  const a = state.access;
  if (!a?.chosen) return null;
  if (a.status === "ended") return { text: "GitHub access has ended. Sign out, then sign in with GitHub again.", link: "" };
  if (a.status === "error") return { text: "GitHub did not say which repositories you chose. Try again in a moment.", link: "" };
  const places = (a.places ?? []).filter((p) => !p.suspended);
  const wait = state.asked ? " An organization owner has to approve first. Its repositories show here after that." : "";
  if (!places.length) return { text: `No repositories chosen yet.${wait}`, link: "Choose repositories" };
  const all = places.filter((p) => p.selection === "all").map((p) => p.account);
  return { text: `${all.length ? `All repositories of ${all.join(", ")}${places.length > all.length ? ", and the ones you chose elsewhere" : ""}.` : "Only the repositories you chose."}${wait}`, link: "Add or remove repositories" };
}

/** Under the list of repositories: what the list is, and the way to change it. */
export function RepoAccessBar({ state }: { state: RepoAccessState }) {
  const w = words(state);
  if (!w) return null;
  return (
    <div role="note" aria-label="Repositories this board can use" className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t px-4 py-2.5">
      <p className="min-w-0 flex-1 basis-48 text-[12.5px] leading-relaxed text-muted-foreground">{w.text}</p>
      {w.link && <ManageLink state={state}>{w.link}</ManageLink>}
    </div>
  );
}

/** In place of the repositories while there are none to show: the one thing to do next. */
export function NoRepositoriesYet({ state, compact = false }: { state: RepoAccessState; compact?: boolean }) {
  const w = words(state);
  const ended = state.access?.status === "ended";
  return (
    <EmptyState className={compact ? "mt-3 h-auto min-h-0 rounded-xl border p-5" : undefined} icon={<FolderGit2Icon />} title={ended ? "Sign in with GitHub again" : "Choose your repositories"} action={w?.link ? <ManageLink state={state} variant="default">{w.link}</ManageLink> : undefined}>
      {ended ? "GitHub access has ended. Sign out from the menu under your name, then sign in again." : <>You decide on GitHub which repositories this board can use: all of them or single ones. {state.asked ? "An organization owner has to approve first. Its repositories show here after that." : "They show here when you come back."}</>}
    </EmptyState>
  );
}

/** Nothing to show, as far as GitHub says: nothing chosen yet, or the access has ended. */
export const nothingChosen = (state: RepoAccessState) => !!state.access?.chosen && (state.access.status === "ended" || (state.access.status === "ok" && !(state.access.places ?? []).some((p) => !p.suspended)));
