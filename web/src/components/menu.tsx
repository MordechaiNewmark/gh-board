import { forwardRef, useRef, type ComponentPropsWithoutRef, type ComponentType, type ReactNode } from "react";
import { DropdownMenu } from "radix-ui";
import { CheckIcon, MoreHorizontalIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/* The one dropdown menu of the app (Radix: arrow keys, type-ahead, Escape, focus back on the trigger). */
type MenuProps = {
  trigger: ReactNode; // one element; it becomes the menu button
  children: ReactNode;
  label?: string;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  className?: string;
  onOpenChange?: (open: boolean) => void;
  /** Called as the menu closes; preventDefault() keeps focus from going back to the trigger. */
  onCloseAutoFocus?: (e: Event) => void;
};
/* The button of the menu opened last: where focus belongs after something a menu item opened (a palette) closes again. */
let lastTrigger: HTMLElement | null = null;
export const menuTrigger = () => lastTrigger;

export function Menu({ trigger, children, label, side = "bottom", align = "start", className, onOpenChange, onCloseAutoFocus }: MenuProps) {
  const button = useRef<HTMLButtonElement>(null);
  return (
    <DropdownMenu.Root onOpenChange={(open) => { if (open) lastTrigger = button.current; onOpenChange?.(open); }}>
      <DropdownMenu.Trigger asChild ref={button}>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content aria-label={label} side={side} align={align} sideOffset={6} collisionPadding={8} onCloseAutoFocus={onCloseAutoFocus}
          className={cn("scroll-thin z-[90] max-h-(--radix-dropdown-menu-content-available-height) min-w-44 max-w-[min(20rem,calc(100vw-1rem))] overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 motion-reduce:animate-none", className)}>
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const item = "relative flex min-h-8 cursor-default select-none items-center gap-2.5 rounded-lg px-2 py-1 text-[13.5px] outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent pointer-coarse:min-h-11";

type ItemProps = Omit<ComponentPropsWithoutRef<typeof DropdownMenu.Item>, "children"> & { icon?: ComponentType<{ className?: string }>; danger?: boolean; hint?: ReactNode; children: ReactNode };
export const MenuItem = forwardRef<HTMLDivElement, ItemProps>(({ icon: Icon, danger, hint, children, className, ...rest }, ref) => (
  <DropdownMenu.Item ref={ref} {...rest} className={cn(item, danger && "text-destructive", className)}>
    {Icon && <Icon className={cn("size-4 shrink-0", !danger && "text-muted-foreground")} />}
    <span className="min-w-0 flex-1 truncate">{children}</span>
    {hint && <span className="shrink-0 text-xs text-muted-foreground">{hint}</span>}
  </DropdownMenu.Item>
));
MenuItem.displayName = "MenuItem";

/* One of several choices; the chosen one carries a check. */
export function MenuChoice({ checked, onSelect, children, hint }: { checked: boolean; onSelect: () => void; children: ReactNode; hint?: ReactNode }) {
  return (
    <DropdownMenu.CheckboxItem checked={checked} onSelect={onSelect} className={cn(item, "pl-8")}>
      <DropdownMenu.ItemIndicator className="absolute left-2"><CheckIcon aria-hidden className="size-4" /></DropdownMenu.ItemIndicator>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="shrink-0 text-xs text-muted-foreground">{hint}</span>}
    </DropdownMenu.CheckboxItem>
  );
}
export const MenuSeparator = () => <DropdownMenu.Separator className="mx-1 my-1 h-px bg-border" />;
/* Plain words inside a menu: a heading, or a fact such as a folder path. */
export const MenuLabel = ({ children, className }: { children: ReactNode; className?: string }) => (
  <DropdownMenu.Label className={cn("px-2 pb-1 pt-1.5 text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]", className)}>{children}</DropdownMenu.Label>
);

/* The "..." at the end of a row or title. Pass it to <Menu trigger>. */
export const MoreButton = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<"button"> & { label: string }>(({ label, className, ...rest }, ref) => (
  <button ref={ref} type="button" aria-label={label} title={label} {...rest}
    className={cn("flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/[0.07] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=open]:bg-foreground/[0.07] data-[state=open]:text-foreground pointer-coarse:size-11", className)}>
    <MoreHorizontalIcon aria-hidden className="size-4" />
  </button>
));
MoreButton.displayName = "MoreButton";
