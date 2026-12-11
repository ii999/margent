import { SegmentedControl as GlisseSegmentedControl, TabBar as GlisseTabBar } from "glisse";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { cn } from "../../lib/utils.js";
import { shell } from "../../shell.js";

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly badge?: ReactNode;
  readonly disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  readonly value: T | undefined;
  readonly onValueChange: (value: T) => void;
  readonly options: readonly SegmentedOption<T>[];
  readonly ariaLabel: string;
  readonly ariaDescribedBy?: string;
  readonly mode?: "radio" | "tabs";
  readonly disabled?: boolean;
  readonly fullWidth?: boolean;
  readonly className?: string;
}

/**
 * Concentric capsule segmented control (`mode="radio"`) and tab bar (`mode="tabs"`).
 *
 * On Apple and standard web surfaces (when all options are enabled), delegates to `glisse`'s
 * `SegmentedControl` and `TabBar` so held or dragged selections lift into a clear magnifying
 * Liquid Glass lens with spring physics, while dynamically measuring exact slot widths so labels
 * never clip and `fullWidth` rows stretch edge to edge. Falls back to `.segmented` on Windows
 * Fluent chrome or when disabled items are present.
 */
export function SegmentedControl<T extends string>(props: SegmentedControlProps<T>) {
  const { options, disabled = false } = props;
  const hasDisabledOption = disabled || options.some((option) => option.disabled === true);
  if (shell.usesWindowsChrome || hasDisabledOption || options.length === 0) {
    return <FallbackSegmentedControl {...props} />;
  }
  return <LiquidSegmentedControl {...props} />;
}

function LiquidSegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  ariaDescribedBy,
  mode = "radio",
  fullWidth = false,
  className,
}: SegmentedControlProps<T>) {
  const isTabs = mode === "tabs";
  const hostRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [slotWidth, setSlotWidth] = useState<number | undefined>();

  const items = useMemo(
    () =>
      options.map((option) => ({
        value: option.value,
        label:
          option.badge !== undefined ? (
            <span className="margent-segment-label inline-flex items-center gap-1.5 whitespace-nowrap">
              <span>{option.label}</span>
              {option.badge}
            </span>
          ) : (
            <span className="margent-segment-label whitespace-nowrap">{option.label}</span>
          ),
      })),
    [options],
  );

  const labelSignature = options
    .map((option) => `${option.value}:${typeof option.label === "string" ? option.label : ""}`)
    .join("|");

  useLayoutEffect(() => {
    const bar = barRef.current;
    const host = hostRef.current;
    if (bar === null || options.length === 0) return;

    const inset = isTabs ? 8 : 0;
    const minSlot = isTabs ? 68 : 52;
    const horizontalPad = isTabs ? 22 : 18;

    const measure = (): void => {
      const labelNodes = bar.querySelectorAll<HTMLElement>(".lg-tab .margent-segment-label");
      let maxNatural = 0;
      for (const node of labelNodes) {
        maxNatural = Math.max(maxNatural, Math.ceil(node.offsetWidth));
      }
      const intrinsicSlot = Math.max(minSlot, maxNatural + horizontalPad);

      if (fullWidth && host !== null) {
        const available = host.clientWidth;
        if (available > 0) {
          const stretched = Math.max(maxNatural + 10, (available - inset) / options.length);
          setSlotWidth((prev) =>
            prev !== undefined && Math.abs(prev - stretched) < 0.5 ? prev : stretched,
          );
          return;
        }
      }

      if (!fullWidth && isTabs && host !== null && host.clientWidth > 0) {
        const available = host.clientWidth;
        const comfortableTotal = intrinsicSlot * options.length + inset;
        const tightSlot = Math.max(minSlot, maxNatural + 12);
        const tightTotal = tightSlot * options.length + inset;
        if (comfortableTotal > available && available >= tightTotal) {
          const fitted = (available - inset) / options.length;
          setSlotWidth((prev) =>
            prev !== undefined && Math.abs(prev - fitted) < 0.5 ? prev : fitted,
          );
          return;
        }
      }

      setSlotWidth((prev) =>
        prev !== undefined && Math.abs(prev - intrinsicSlot) < 0.5 ? prev : intrinsicSlot,
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    if (host !== null) observer.observe(host);
    for (const node of bar.querySelectorAll<HTMLElement>(".lg-tab .margent-segment-label")) {
      observer.observe(node);
    }
    return () => {
      observer.disconnect();
    };
  }, [fullWidth, isTabs, labelSignature, options.length]);

  const handleSelect = (nextValue: string): void => {
    const matched = options.find((option) => option.value === nextValue);
    if (matched !== undefined && matched.value !== value) {
      onValueChange(matched.value);
    }
  };

  const handleVerticalArrowKeys = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (options.length <= 1) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const bar = barRef.current;
    if (bar === null) return;
    const tabs = [...bar.querySelectorAll<HTMLButtonElement>(".lg-tab")];
    const activeEl = document.activeElement;
    const currentIndex =
      activeEl instanceof HTMLButtonElement
        ? tabs.indexOf(activeEl)
        : options.findIndex((o) => o.value === value);
    if (currentIndex === -1) return;
    event.preventDefault();
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = (currentIndex + delta + options.length) % options.length;
    const targetOption = options[nextIndex];
    if (targetOption !== undefined) {
      if (targetOption.value !== value) onValueChange(targetOption.value);
      tabs[nextIndex]?.focus();
    }
  };

  const barStyle =
    slotWidth === undefined
      ? undefined
      : ({ "--lg-tab-width": `${slotWidth.toFixed(2)}px` } as CSSProperties);

  const control = isTabs ? (
    <GlisseTabBar
      ref={barRef}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      items={items}
      value={value ?? null}
      onValueChange={handleSelect}
      onKeyDown={handleVerticalArrowKeys}
      style={barStyle}
      className={cn("margent-glisse-tabs", !fullWidth && className)}
    />
  ) : (
    <GlisseSegmentedControl
      ref={barRef}
      size="sm"
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      items={items}
      value={value ?? null}
      onValueChange={handleSelect}
      onKeyDown={handleVerticalArrowKeys}
      style={barStyle}
      className={cn("margent-glisse-segmented", !fullWidth && className)}
    />
  );

  if (fullWidth || isTabs) {
    return (
      <div
        ref={hostRef}
        className={cn(
          fullWidth ? "block w-full min-w-0" : "block max-w-full min-w-0",
          fullWidth && className,
        )}
      >
        {control}
      </div>
    );
  }

  return control;
}

function FallbackSegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  ariaDescribedBy,
  mode = "radio",
  disabled = false,
  fullWidth = false,
  className,
}: SegmentedControlProps<T>) {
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
