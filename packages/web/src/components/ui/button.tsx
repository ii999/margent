import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.js";

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-[13px] font-medium select-none transition-[background-color,border-color,color,transform,box-shadow] duration-150 ease-[var(--ease-out)] outline-none active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-ink text-paper hover:bg-ink/88",
        prominent: "bg-accent text-accent-fg hover:bg-accent/90",
        outline:
          "border border-line-strong bg-surface text-ink hover:bg-chrome hover:border-ink3/70",
        ghost:
          "text-ink2 hover:bg-ink/7 hover:text-ink aria-pressed:bg-ink/11 aria-pressed:text-ink",
        inset: "glass-inset text-ink hover:bg-ink/9",
        destructive: "bg-warn text-paper hover:bg-warn/90",
      },
      size: {
        default: "h-8 px-3",
        sm: "h-7 px-2.5 text-xs",
        icon: "size-8 rounded-full",
        pill: "h-7 rounded-full px-3 text-xs",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Component = asChild ? Slot.Root : "button";
  return (
    <Component
      className={cn("margent-button", buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}
