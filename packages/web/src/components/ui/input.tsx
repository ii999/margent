import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.js";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return (
    <input
      className={cn(
        "h-8 w-full min-w-0 rounded-[9px] border border-line-strong bg-surface px-2.5 text-[13px] text-ink transition-[border-color,box-shadow] duration-150 outline-none placeholder:text-ink3 focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25 disabled:opacity-45",
        className,
      )}
      {...props}
    />
  );
}
