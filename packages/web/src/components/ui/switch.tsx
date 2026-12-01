import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.js";

export interface SwitchProps extends Omit<ComponentProps<"button">, "onChange" | "role"> {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}

/**
 * Tactile toggle switch aligned with macOS 27 Liquid Glass: the thumb elongates into a translucent
 * capsule during press and snaps smoothly with ease-out timing.
 */
export function Switch({
  checked,
  onCheckedChange,
  disabled = false,
  className,
  ...props
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className={cn("toggle-switch", className)}
      onClick={() => {
        if (!disabled) onCheckedChange(!checked);
      }}
      {...props}
    />
  );
}
