/* What this browser remembers that is about a person rather than about the screen: the repository, the open chat,
   the chosen provider and models, which agents were seen. It goes when they sign out or delete their account, and when
   someone else signs in on the same browser. The theme and the panels' widths and open state stay; whether
   the walkthrough was shown is kept by the server, with the person. */
const WHO = "gh-board:person";
const KEEP = new Set(["gh-board:nav-open", "gh-board:panel-open", "gh-board:nav-width", "gh-board:panel-width", "theme"]);

export function forgetPerson() {
  try {
    for (const k of Object.keys(localStorage)) if ((k === "repo" || k === "autoApprove" || k.startsWith("gh-board:")) && !KEEP.has(k)) localStorage.removeItem(k);
    localStorage.removeItem(WHO);
    sessionStorage.clear();
  } catch { /* storage unavailable */ }
}

/** Call once the server has said who is signed in. True when it cleared what a different person left behind: reload, so nothing of theirs is still on screen. */
export function claimBrowser(who: string): boolean {
  try {
    const before = localStorage.getItem(WHO);
    if (before === who) return false;
    const stale = before !== null;
    if (stale) forgetPerson();
    localStorage.setItem(WHO, who);
    return stale;
  } catch { return false; }
}
