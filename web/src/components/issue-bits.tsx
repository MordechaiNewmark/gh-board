import { safeHref } from "./href";
import { useState, type ComponentProps, type ReactNode } from "react";
import { DropdownMenu } from "radix-ui";
import { CheckIcon, CircleCheckIcon, CircleDotIcon, EllipsisIcon, ListTreeIcon, MessageSquareIcon, MilestoneIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { hex, type Issue, type Label } from "@/lib/api";

/* A label is a plain fact: its colour is kept as a dot, the name stays grey. */
export function LabelChip({ label, className }: { label: Label; className?: string }) {
  return (
    <span className={cn("inline-flex max-w-full items-center gap-1 text-[12px] leading-[18px] text-muted-foreground", className)}>
      <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: `#${hex(label.color)}` }} />
      <span className="truncate">{label.name}</span>
    </span>
  );
}

/* Small grey heading above a group of rows. */
export function SectionLabel({ children, className, aside }: { children: ReactNode; className?: string; aside?: ReactNode }) {
  return (
    <div className={cn("flex items-baseline gap-2 text-[12px] font-medium text-muted-foreground", className)}>
      <h3 className="min-w-0 truncate">{children}</h3>
      {aside && <span className="ml-auto flex shrink-0 items-center gap-1.5 font-normal">{aside}</span>}
    </div>
  );
}

/* "..." menu for the actions that are rarely needed. Radix gives it arrow keys, Escape and focus return. */
export const menuItemCls = "flex min-h-8 cursor-default select-none items-center gap-2 rounded-md px-2 text-[13px] outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground pointer-coarse:min-h-11";
export const menuCls = "z-50 min-w-44 max-w-[min(20rem,calc(100vw-1rem))] rounded-xl bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/10 data-[state=open]:animate-in data-[state=open]:fade-in-0";
export function Menu({ label, trigger, children, align = "end", side, className, disabled }: { label: string; trigger?: ReactNode; children: ReactNode; align?: "start" | "end"; side?: "top" | "bottom"; className?: string; disabled?: boolean }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild disabled={disabled}>
        {trigger ?? (
          <button type="button" aria-label={label} title={label} className={cn("flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 data-[state=open]:bg-accent pointer-coarse:size-11", className)}>
            <EllipsisIcon aria-hidden className="size-4" />
          </button>
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align={align} side={side} sideOffset={4} collisionPadding={8} className={menuCls}>{children}</DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
export function MenuItem({ className, danger, ...props }: ComponentProps<typeof DropdownMenu.Item> & { danger?: boolean }) {
  return <DropdownMenu.Item className={cn(menuItemCls, danger && "text-destructive [&>svg]:text-destructive", className)} {...props} />;
}

const HUES = [222, 262, 334, 12, 36, 152, 184, 204];
const hueOf = (s: string) => HUES[[...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % HUES.length];

/** GitHub avatar with coloured initials as the fallback (also shown while offline). */
export function UserAvatar({ login, src, size = 20, className }: { login: string; src?: string; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const url = src ?? `https://github.com/${encodeURIComponent(login)}.png?size=${size * 2}`;
  return (
    <span
      title={`@${login}`}
      className={cn("inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold uppercase text-white ring-2 ring-background", className)}
      style={{ width: size, height: size, fontSize: Math.max(9, size * 0.42), backgroundColor: `hsl(${hueOf(login)} 45% 45%)` }}
    >
      {failed ? login.replace(/[^a-z0-9]/gi, "").slice(0, 2) || "?" : <img src={url} alt="" loading="lazy" className="size-full object-cover" onError={() => setFailed(true)} />}
    </span>
  );
}

export function AvatarStack({ logins, size = 20, max = 3 }: { logins: string[]; size?: number; max?: number }) {
  if (!logins.length) return null;
  const extra = logins.length - max;
  return (
    <span className="flex shrink-0 items-center -space-x-1.5" aria-label={`Assigned to ${logins.join(", ")}`}>
      {logins.slice(0, max).map((a) => <UserAvatar key={a} login={a} size={size} />)}
      {extra > 0 && (
        <span className="inline-flex items-center justify-center rounded-full bg-secondary text-[10px] font-semibold text-muted-foreground ring-2 ring-background" style={{ width: size, height: size }}>+{extra}</span>
      )}
    </span>
  );
}

export function StateIcon({ state, className }: { state: Issue["state"]; className?: string }) {
  return state === "closed"
    ? <CircleCheckIcon aria-label="Closed" className={cn("size-3.5 shrink-0 text-done", className)} />
    : <CircleDotIcon aria-label="Open" className={cn("size-3.5 shrink-0 text-muted-foreground", className)} />;
}

const metaCls = "inline-flex items-center gap-1 text-[12px] tabular-nums text-muted-foreground [&>svg]:size-3.5";

export function SubProgress({ sub }: { sub: Issue["sub"] }) {
  if (!sub || sub.total <= 0) return null;
  return <span className={metaCls} title={`${sub.completed} of ${sub.total} sub-issues done`}><ListTreeIcon aria-hidden />{sub.completed}/{sub.total}</span>;
}
export function MilestoneTag({ milestone }: { milestone: Issue["milestone"] }) {
  if (!milestone) return null;
  return <span className={cn(metaCls, "min-w-0")} title={`Milestone: ${milestone.title}`}><MilestoneIcon aria-hidden className="shrink-0" /><span className="truncate">{milestone.title}</span></span>;
}
export function CommentCount({ count }: { count: number }) {
  if (!count) return null;
  return <span className={metaCls} title={`${count} comment${count === 1 ? "" : "s"}`}><MessageSquareIcon aria-hidden />{count}</span>;
}

export const visibleLabels = (issue: Issue, prefix: string) => issue.labelObjs.filter((l) => !l.name.toLowerCase().startsWith(prefix.toLowerCase()));

/** Inline labels, sub-issue progress, milestone and assignees (used by the hierarchy rows). */
export function IssueMeta({ issue, prefix }: { issue: Issue; prefix: string }) {
  return (
    <>
      {visibleLabels(issue, prefix).map((l) => <LabelChip key={l.name} label={l} />)}
      <SubProgress sub={issue.sub} />
      <MilestoneTag milestone={issue.milestone} />
      <AvatarStack logins={issue.assignees} />
    </>
  );
}

export function EmptyState({ icon, title, children, action, className }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex h-full min-h-56 flex-col items-center justify-center gap-3 p-8 text-center", className)}>
      <div className="text-muted-foreground/70 [&>svg]:size-6">{icon}</div>
      <div>
        <p className="text-[15px] font-medium [overflow-wrap:anywhere]">{title}</p>
        {children && <p className="mx-auto mt-1 max-w-sm text-[13px] leading-relaxed text-muted-foreground">{children}</p>}
      </div>
      {action}
    </div>
  );
}

/** GitHub mark (lucide no longer ships brand icons). */
export function GithubIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

/* A description from GitHub, laid out to be read: headings, lists, checklists, code. It is somebody else's text, so it
   is only ever placed as text; nothing in it becomes markup, a link or an image. */
/* Links open on a click and nothing is fetched before it: an image in an issue is a link to it too. Only http(s) and mailto (safeHref). */
const link = (key: number, label: string, url: string) => {
  const href = /^(https?:|mailto:)/i.test(url) ? safeHref(url) : undefined;
  return href ? <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:no-underline">{label || href}</a> : <span key={key}>{label || url}</span>;
};
const inline = (text: string) => text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|!?\[[^\]\n]*\]\([^()\s]+\)|https?:\/\/[^\s<>()\[\]"'`]+)/g).map((p, i) => {
  if (p.length > 2 && p.startsWith("`") && p.endsWith("`")) return <code key={i} className="rounded bg-muted px-1 py-px font-mono text-[12.5px]">{p.slice(1, -1)}</code>;
  if (p.length > 4 && p.startsWith("**") && p.endsWith("**")) return <strong key={i} className="font-semibold">{p.slice(2, -2)}</strong>;
  const md = i % 2 ? /^(!?)\[([^\]]*)\]\(([^()\s]+)\)$/.exec(p) : null;
  if (md) return link(i, md[1] ? `Image: ${md[2] || "open"}` : md[2], md[3]);
  if (i % 2 && /^https?:/.test(p)) { const tail = /[.,;:!?]+$/.exec(p)?.[0] ?? ""; const url = p.slice(0, p.length - tail.length); return <span key={i}>{link(0, url, url)}{tail}</span>; }
  return <span key={i}>{p}</span>;
});
export function Prose({ text, className }: { text: string; className?: string }) {
  const out: ReactNode[] = [];
  const lines = text.replace(/\r/g, "").split("\n");
  let list: ReactNode[] = []; let para: string[] = [];
  const flush = () => {
    if (para.length) { out.push(<p key={out.length} className="whitespace-pre-wrap">{inline(para.join("\n"))}</p>); para = []; }
    if (list.length) { out.push(<ul key={out.length} className="flex flex-col gap-1">{list}</ul>); list = []; }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush(); const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      out.push(<pre key={out.length} className="scroll-thin overflow-x-auto rounded-lg bg-muted/70 px-3 py-2 font-mono text-[12.5px] leading-relaxed">{code.join("\n")}</pre>);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    const li = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[( |x|X)\]\s+)?(.*)$/.exec(line);
    if (h) { flush(); out.push(<h4 key={out.length} className={cn("font-semibold", h[1].length <= 2 ? "text-[14.5px]" : "text-[13.5px]")}>{inline(h[2])}</h4>); }
    else if (li) {
      if (para.length) flush();
      const box = li[1] !== undefined;
      list.push(
        <li key={list.length} className="flex gap-2">
          {box ? <span aria-hidden className={cn("mt-[3px] flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border", li[1] !== " " && "border-transparent bg-muted-foreground/70 text-background")}>{li[1] !== " " && <CheckIcon className="size-3" strokeWidth={3} />}</span>
            : <span aria-hidden className="mt-[9px] size-1 shrink-0 rounded-full bg-muted-foreground/70" />}
          <span className="min-w-0">{box && <span className="sr-only">{li[1] === " " ? "Not done: " : "Done: "}</span>}{inline(li[2])}</span>
        </li>);
    } else if (!line.trim()) flush();
    else { if (list.length) flush(); para.push(line); }
  }
  flush();
  return <div className={cn("flex flex-col gap-2.5 text-[13.5px] leading-relaxed [overflow-wrap:anywhere]", className)}>{out}</div>;
}
