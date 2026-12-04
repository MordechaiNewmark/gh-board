import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const KEY = "gh-board:tour-done";
export const tourDone = () => { try { return localStorage.getItem(KEY) === "1"; } catch { return true; } };

const steps = (hosted: boolean) => [
  { title: "Welcome to gh-board", body: "A board over your GitHub issues, and a chat that turns plans into issues. Agents build from those issues and open pull requests; you decide what gets merged." },
  { title: "1. Connect GitHub and pick a repository", body: "Connect an account with the button at the top right. Then choose a repository from the list, or type owner/name in the search box and press Enter." },
  { title: "2. Plan in the chat", body: "Describe what you want. The chat reads the code and proposes issues. Nothing is written to GitHub until you approve it, unless you turn on Auto-approve." },
  hosted
    ? { title: "3. Build on your computer", body: "This is the hosted board: use it to plan, review and manage issues. To have agents write code, run gh-board on your computer. Settings > Remote access there lets you reach it from your phone." }
    : { title: "3. Run the delivery loop", body: "On the Loop board, set up the repository once, then press Start in the Run panel. Agents work on ready issues and open pull requests." },
  { title: "4. Review and merge", body: "The Inbox lists what needs you: pull requests to merge, failed checks and questions. Read the evidence, then merge or ask for changes." },
  { title: "Work on several things at once", body: hosted
    ? "The + above the chat opens another session, with its own repository. Up to four can run side by side."
    : "The + above the chat opens another session, with its own repository. You can also ask one chat to send agents to several repositories; they are listed above the chat while they work." },
];

export function Tour({ open, hosted, onClose }: { open: boolean; hosted: boolean; onClose: () => void }) {
  const [at, setAt] = useState(0);
  const all = steps(hosted);
  const step = all[Math.min(at, all.length - 1)];
  const close = () => {
    try { localStorage.setItem(KEY, "1"); } catch { /* storage unavailable */ }
    setAt(0);
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{step.title}</DialogTitle>
          <DialogDescription className="min-h-24 text-[13px] leading-relaxed">{step.body}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <span className="text-xs tabular-nums text-muted-foreground">{at + 1} of {all.length}</span>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={close}>Skip</Button>
          {at > 0 && <Button variant="outline" size="sm" onClick={() => setAt(at - 1)}>Back</Button>}
          <Button size="sm" className="bg-brand text-brand-foreground hover:bg-brand/90" onClick={() => (at + 1 < all.length ? setAt(at + 1) : close())}>{at + 1 < all.length ? "Next" : "Start using it"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
