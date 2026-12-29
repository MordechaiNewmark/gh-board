import { forwardRef, type ComponentPropsWithoutRef, type ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/* Three small dots that mean "working right now". Coloured, because live work is one of the few things that is. */
export const LiveDots = ({ className }: { className?: string }) => (
  <span aria-hidden className={cn("live-dots inline-flex shrink-0 items-center gap-[3px] text-live", className)}><i /><i /><i /></span>
);

/* A tooltip for an icon-only control. The control keeps its own accessible name. */
export function Tip({ text, side = "bottom", children }: { text: string; side?: "top" | "bottom" | "left" | "right"; children: ReactElement }) {
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side={side} sideOffset={4}>{text}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/* A quiet square icon button, as in the header and the top of the sidebar. */
export const IconButton = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<"button"> & { label: string; tip?: string | false; side?: "top" | "bottom" | "left" | "right" }>(
  ({ label, tip, side, className, children, ...rest }, ref) => {
    const button = (
      <button ref={ref} type="button" aria-label={label} {...rest}
        className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50 aria-pressed:bg-accent aria-pressed:text-foreground pointer-coarse:size-11 [&_svg]:size-4", className)}>
        {children}
      </button>
    );
    return tip === false ? button : <Tip text={tip ?? label} side={side}>{button}</Tip>;
  },
);
IconButton.displayName = "IconButton";
