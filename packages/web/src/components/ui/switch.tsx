import { Switch as GlisseSwitch } from "glisse";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.js";
import { shell } from "../../shell.js";

export interface SwitchProps extends Omit<
  ComponentProps<"button">,
  "onChange" | "role" | "value" | "defaultValue" | "defaultChecked"
> {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}

/**
 * Tactile Liquid Glass toggle switch: on Apple and web surfaces, delegates to `glisse`'s Switch
 * whose thumb lifts into a clear magnifying glass lens while pressed or dragged; on Windows Fluent
 * chrome, renders the native `.toggle-switch` control.
 */
export function Switch({
  checked,
  onCheckedChange,
  disabled = false,
  className,
  ...props
}: SwitchProps) {
  if (shell.usesWindowsChrome) {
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
  return (
    <GlisseSwitch
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      className={cn("margent-switch", className)}
      {...props}
    />
  );
}
