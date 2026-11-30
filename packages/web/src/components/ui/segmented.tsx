import type { ReactNode } from "react";
import { cn } from "../../lib/utils.js";

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly badge?: ReactNode;
  readonly disabled?: boolean;
}

/**
 * Concentric capsule segmented control for both tab bars (`mode="tabs"`) and radio groups
 * (`mode="radio"`). Uses inset surfaces without nested backdrop filters.
 */
export function SegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  ariaDescribedBy,
  mode = "radio",
  disabled = false,
  fullWidth = false,
  className,
}: {
  readonly value: T | undefined;
  readonly onValueChange: (value: T) => void;
  readonly options: readonly SegmentedOption<T>[];
  readonly ariaLabel: string;
  readonly ariaDescribedBy?: string;
  readonly mode?: "radio" | "tabs";
  readonly disabled?: boolean;
  readonly fullWidth?: boolean;
  readonly className?: string;
}) {
  const isTabs = mode === "tabs";
  return (
    <div
      role={isTabs ? "tablist" : "radiogroup"}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      className={cn("segmented", fullWidth && "segmented-full", className)}
    >
      {options.map((option) => {
        const selected = option.value === value;
        const itemDisabled = disabled || option.disabled === true;
        return (
          <button
            key={option.value}
            type="button"
            role={isTabs ? "tab" : "radio"}
            aria-selected={isTabs ? selected : undefined}
            aria-checked={isTabs ? undefined : selected}
            data-active={selected ? "true" : "false"}
            disabled={itemDisabled}
            className="segmented-item"
            onClick={() => {
              if (!itemDisabled) onValueChange(option.value);
            }}
          >
            <span>{option.label}</span>
            {option.badge !== undefined && option.badge}
          </button>
        );
      })}
    </div>
  );
}
