import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";
import { cn } from "../../lib/utils.js";
import { shell } from "../../shell.js";
import { isOverlayScrollbarTarget } from "./overlay-scrollbar.js";
import { SegmentedControl } from "./segmented.js";

const EMPTY_OPTION_VALUE = "__margent_empty_option__";

function encodeSelectValue(value: string): string {
  return value === "" ? EMPTY_OPTION_VALUE : value;
}

function decodeSelectValue(value: string): string {
  return value === EMPTY_OPTION_VALUE ? "" : value;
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
          collisionPadding={10}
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
  return shell.usesWindowsChrome ? (
    <PreferenceSelect {...props} />
  ) : (
    <SegmentedControl {...props} />
  );
}
