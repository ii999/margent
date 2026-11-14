import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.js";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return (
    <input
      className={cn(
        "h-8 w-full min-w-0 rounded-md border border-line bg-surface px-2.5 text-[13px] text-ink outline-none placeholder:text-ink3 focus-visible:border-ink3 focus-visible:ring-2 focus-visible:ring-ink3/30 disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
