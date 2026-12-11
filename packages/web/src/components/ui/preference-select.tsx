import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";
import { safeViewportBounds, useCompactLayout } from "../../lib/compact.js";
import { cn } from "../../lib/utils.js";
import { shell } from "../../shell.js";
import { isOverlayScrollbarTarget } from "./overlay-scrollbar.js";
import { SegmentedControl, type SegmentedOption } from "./segmented.js";

const EMPTY_OPTION_VALUE = "__margent_empty_option__";

function encodeSelectValue(value: string): string {
  return value === "" ? EMPTY_OPTION_VALUE : value;
}

function decodeSelectValue(value: string): string {
  return value === EMPTY_OPTION_VALUE ? "" : value;
}

/**
 * Collision padding for Radix Portals rendered into `document.body` outside `#root`, ensuring
 * floating menus stay clear of the status bar, Dynamic Island, home indicator, and rounded corners.
 */
export function portalCollisionPadding(base = 10): {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
} {
  if (typeof window === "undefined") {
    return { top: base, right: base, bottom: base, left: base };
  }
  const safe = safeViewportBounds();
  return {
    top: Math.max(base, Math.ceil(safe.top + 8)),
    right: Math.max(base, Math.ceil(window.innerWidth - safe.right + 8)),
    bottom: Math.max(base, Math.ceil(window.innerHeight - safe.bottom + 8)),
    left: Math.max(base, Math.ceil(safe.left + 8)),
  };
}

export interface ChoiceProps<T extends string> {
  id?: string;
  className?: string;
  ariaLabel: string;
  ariaDescribedBy?: string;
  value: T | undefined;
  onValueChange: (value: T) => void;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  disabled?: boolean;
  fullWidth?: boolean;
  placeholder?: string;
}

export function PreferenceSelect<T extends string>({
  id,
  className,
  ariaLabel,
  ariaDescribedBy,
  value,
  onValueChange,
  options,
  disabled = false,
  fullWidth = false,
  placeholder,
}: ChoiceProps<T>) {
  const encodedValue = value === undefined ? "" : encodeSelectValue(value);

  return (
    <SelectPrimitive.Root
      value={encodedValue}
      disabled={disabled}
      onValueChange={(nextEncoded) => {
        const raw = decodeSelectValue(nextEncoded);
        const selected = options.find((option) => option.value === raw);
        if (selected !== undefined) {
          onValueChange(selected.value);
        }
      }}
    >
      <SelectPrimitive.Trigger
        id={id}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        className={cn("preference-select group", fullWidth && "preference-select-full", className)}
      >
        <span className="preference-select-label">
          <SelectPrimitive.Value placeholder={placeholder ?? "—"} />
        </span>
        <SelectPrimitive.Icon asChild>
          <ChevronDownIcon className="preference-select-chevron" aria-hidden="true" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>

      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={5}
          collisionPadding={portalCollisionPadding(10)}
          className="margent-select-content z-[70]"
          onPointerDownOutside={(event) => {
            if (isOverlayScrollbarTarget(event.detail.originalEvent.target)) {
              event.preventDefault();
            }
          }}
        >
          <SelectPrimitive.ScrollUpButton className="margent-select-scroll-button">
            <ChevronUpIcon className="size-3.5" aria-hidden="true" />
          </SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className="margent-select-viewport">
            {options.map((option) => (
              <SelectPrimitive.Item
                key={encodeSelectValue(option.value)}
                value={encodeSelectValue(option.value)}
                disabled={option.disabled === true}
                className="margent-select-item"
              >
                <span className="margent-select-indicator" aria-hidden="true">
                  <SelectPrimitive.ItemIndicator>
                    <CheckIcon className="size-3.5" strokeWidth={2.4} />
                  </SelectPrimitive.ItemIndicator>
                </span>
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className="margent-select-scroll-button">
            <ChevronDownIcon className="size-3.5" aria-hidden="true" />
          </SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

export function PreferenceChoice<T extends string>(props: ChoiceProps<T>) {
  const compact = useCompactLayout();
  return shell.usesWindowsChrome || compact ? (
    <PreferenceSelect {...props} />
  ) : (
    <SegmentedControl {...props} />
  );
}

export interface ResponsiveTabOption<T extends string> extends SegmentedOption<T> {
  /** Plain-text label shown in the compact dropdown switcher (including any count). */
  readonly selectLabel: string;
}

/**
 * Renders a horizontal segmented tab bar on roomy viewports and collapses into a full-width
 * dropdown section switcher on narrow phone screens (`<= 560px`).
 */
export function ResponsiveTabBar<T extends string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  className,
}: {
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly options: readonly ResponsiveTabOption<T>[];
  readonly ariaLabel: string;
  readonly className?: string;
}) {
  const compact = useCompactLayout();
  if (!shell.usesWindowsChrome && compact) {
    return (
      <PreferenceSelect
        ariaLabel={ariaLabel}
        fullWidth
        {...(className === undefined ? {} : { className })}
        value={value}
        onValueChange={onValueChange}
        options={options.map((option) => ({
          value: option.value,
          label: option.selectLabel,
          ...(option.disabled === true ? { disabled: true } : {}),
        }))}
      />
    );
  }
  return (
    <SegmentedControl
      mode="tabs"
      ariaLabel={ariaLabel}
      value={value}
      onValueChange={onValueChange}
      options={options}
      {...(className === undefined ? {} : { className })}
    />
  );
}
