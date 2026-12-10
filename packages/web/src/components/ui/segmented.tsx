import { useRef, type ReactNode } from "react";
import { cn } from "../../lib/utils.js";

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly badge?: ReactNode;
  readonly disabled?: boolean;
}

/**
 * Concentric capsule segmented control for both tab bars (`mode="tabs"`) and radio groups
 * (`mode="radio"`). Uses inset surfaces without nested backdrop filters and WAI-ARIA roving
 * tabindex so keyboard focus always lands on the active option.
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
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const enabledIndices = options
    .map((option, index) => (disabled || option.disabled === true ? -1 : index))
    .filter((index) => index !== -1);
  const activeIndex = options.findIndex(
    (option) => option.value === value && !disabled && option.disabled !== true,
  );
  const focusableIndex = activeIndex !== -1 ? activeIndex : (enabledIndices[0] ?? -1);

  return (
    <div
      role={isTabs ? "tablist" : "radiogroup"}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      className={cn("segmented", fullWidth && "segmented-full", className)}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        const itemDisabled = disabled || option.disabled === true;
        return (
          <button
            key={option.value}
            ref={(node) => {
              itemRefs.current[index] = node;
            }}
            type="button"
            role={isTabs ? "tab" : "radio"}
            aria-selected={isTabs ? selected : undefined}
            aria-checked={isTabs ? undefined : selected}
            data-active={selected ? "true" : "false"}
            tabIndex={index === focusableIndex ? 0 : -1}
            disabled={itemDisabled}
            className="segmented-item"
            onClick={() => {
              if (!itemDisabled && !selected) onValueChange(option.value);
            }}
            onKeyDown={(event) => {
              if (enabledIndices.length <= 1) return;
              const currentPos = enabledIndices.indexOf(index);
              if (currentPos === -1) return;
              let nextPos: number | undefined;
              if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                nextPos = (currentPos + 1) % enabledIndices.length;
              } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                nextPos = (currentPos - 1 + enabledIndices.length) % enabledIndices.length;
              } else if (event.key === "Home") {
                nextPos = 0;
              } else if (event.key === "End") {
                nextPos = enabledIndices.length - 1;
              }
              if (nextPos === undefined) return;
              event.preventDefault();
              const targetIndex = enabledIndices[nextPos];
              if (targetIndex === undefined) return;
              const targetOption = options[targetIndex];
              if (targetOption !== undefined) {
                if (targetOption.value !== value) onValueChange(targetOption.value);
                itemRefs.current[targetIndex]?.focus();
              }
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
