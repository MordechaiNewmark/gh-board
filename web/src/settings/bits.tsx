import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/* The panes of the Settings dialog. Not every board has all of them (hosted, member, remote). */
export type SectionId = "account" | "providers" | "remote" | "repos" | "hosted" | "notify" | "brief" | "users" | "session";
let wanted: SectionId | null = null;
/** Call just before opening Settings to land on one section, e.g. requestSettingsSection("providers"). */
export const requestSettingsSection = (id: SectionId) => { wanted = id; };
export const takeSettingsSection = () => { const w = wanted; wanted = null; return w; };

/* Title, state and one-paragraph explanation at the top of a pane. */
export function PaneHead({ title, status, children }: { title: string; status?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex flex-col gap-1.5 pr-8 max-md:pr-0">
      <div className="flex items-baseline gap-3">
        <h3 className="text-[15px] font-semibold leading-snug">{title}</h3>
        {status && <p role="status" className="text-[12.5px] text-muted-foreground">{status}</p>}
      </div>
      {children && <p className="text-[13px] leading-relaxed text-muted-foreground">{children}</p>}
    </header>
  );
}
export const SubHead = ({ children, className }: { children: ReactNode; className?: string }) => <h4 className={cn("text-[12px] font-medium text-muted-foreground", className)}>{children}</h4>;
export const Problem = ({ text }: { text: string }) => <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-[13px] text-destructive [overflow-wrap:anywhere]">{text}</p>;
export const codeBox = "rounded-lg bg-muted/70 px-3 py-2 font-mono text-xs [overflow-wrap:anywhere]";
export const inlineCode = "rounded bg-secondary px-1 font-mono text-foreground";
