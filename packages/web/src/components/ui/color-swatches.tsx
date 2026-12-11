import { CheckIcon, Link2Icon, MonitorIcon, SmartphoneIcon } from "lucide-react";
import { useT } from "../../i18n/i18n.js";
import { cn } from "../../lib/utils.js";
import {
  ACCENT_CHOICES,
  AGENT_COLOR_CHOICES,
  accentSwatchHex,
  agentSwatchHex,
  contrastingForeground,
  resolveAccent,
  resolveAgentColor,
  resolveTheme,
} from "../../palette.js";
import { shell, type AccentColor, type AgentColor, type Preferences } from "../../shell.js";

function SwatchDot({
  label,
  color,
  selected,
  special,
  compact,
  onSelect,
}: {
  readonly label: string;
  readonly color: string;
  readonly selected: boolean;
  readonly special?: "system" | "match";
  readonly compact?: boolean;
  readonly onSelect: () => void;
}) {
  const fg = contrastingForeground(color);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={label}
      title={label}
      onClick={selected ? undefined : onSelect}
      className={cn(
        "color-swatch group relative flex cursor-pointer items-center justify-center rounded-full border border-ink/18 transition-[transform,box-shadow] duration-130 ease-[var(--ease-out)] hover:scale-[1.07] active:scale-[0.93] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        compact ? "size-6" : "size-7",
        selected &&
          "ring-2 ring-accent ring-offset-2 ring-offset-surface hover:scale-100 active:scale-100",
      )}
      style={{
        backgroundColor: color,
        color: fg,
      }}
    >
      {selected ? (
        <CheckIcon
          className={compact ? "size-3.5" : "size-4"}
          strokeWidth={2.5}
          aria-hidden="true"
        />
      ) : special === "system" ? (
        shell.isMobileClient ? (
          <SmartphoneIcon
            className={compact ? "size-3" : "size-3.5"}
            strokeWidth={2.2}
            aria-hidden="true"
          />
        ) : (
          <MonitorIcon
            className={compact ? "size-3" : "size-3.5"}
            strokeWidth={2.2}
            aria-hidden="true"
          />
        )
      ) : special === "match" ? (
        <Link2Icon
          className={compact ? "size-3" : "size-3.5"}
          strokeWidth={2.2}
          aria-hidden="true"
        />
      ) : null}
    </button>
  );
}

export function AccentColorPicker({
  preferences,
  compact = false,
  onChange,
}: {
  readonly preferences: Preferences;
  readonly compact?: boolean;
  readonly onChange: (accent: AccentColor) => void;
}) {
  const t = useT();
  const theme = resolveTheme(preferences.theme);
  const current = resolveAccent(preferences.accent);
  return (
    <div className={compact ? "grid gap-2" : "grid gap-3"}>
      <div className="flex items-center justify-between gap-2">
        <span
          className={
            compact
              ? "text-[11px] font-semibold tracking-wider text-ink3 uppercase"
              : "text-[13px] font-medium text-ink"
          }
        >
          {t("appearance.accent")}
        </span>
        <span className="text-[12px] text-ink2">{t(`appearance.color.${current}`)}</span>
      </div>
      <div
        role="radiogroup"
        aria-label={t("appearance.accent")}
        className={cn(
          "flex flex-wrap items-center py-0.5 pl-0.5",
          compact ? "gap-2.5" : "gap-3 max-[350px]:gap-2",
        )}
      >
        {ACCENT_CHOICES.map((choice) => (
          <SwatchDot
            key={choice}
            label={t(`appearance.color.${choice}`)}
            color={accentSwatchHex(choice, theme, preferences.systemAccent)}
            selected={current === choice}
            {...(choice === "system" ? { special: "system" as const } : {})}
            compact={compact}
            onSelect={() => {
              onChange(choice);
            }}
          />
        ))}
      </div>
    </div>
  );
}

export function AgentColorPicker({
  preferences,
  compact = false,
  onChange,
}: {
  readonly preferences: Preferences;
  readonly compact?: boolean;
  readonly onChange: (agentColor: AgentColor) => void;
}) {
  const t = useT();
  const theme = resolveTheme(preferences.theme);
  const accent = resolveAccent(preferences.accent);
  const current = resolveAgentColor(preferences.agentColor);
  return (
    <div className={compact ? "grid gap-2" : "grid gap-3"}>
      <div className="flex items-center justify-between gap-2">
        <span
          className={
            compact
              ? "text-[11px] font-semibold tracking-wider text-ink3 uppercase"
              : "text-[13px] font-medium text-ink"
          }
        >
          {t("appearance.agentColor")}
        </span>
        <span className="text-[12px] text-ink2">{t(`appearance.color.${current}`)}</span>
      </div>
      <div
        role="radiogroup"
        aria-label={t("appearance.agentColor")}
        className={cn(
          "flex flex-wrap items-center py-0.5 pl-0.5",
          compact ? "gap-2.5" : "gap-3 max-[350px]:gap-2",
        )}
      >
        {AGENT_COLOR_CHOICES.map((choice) => (
          <SwatchDot
            key={choice}
            label={t(`appearance.color.${choice}`)}
            color={agentSwatchHex(choice, accent, theme, preferences.systemAccent)}
            selected={current === choice}
            {...(choice === "match" ? { special: "match" as const } : {})}
            compact={compact}
            onSelect={() => {
              onChange(choice);
            }}
          />
        ))}
      </div>
    </div>
  );
}
