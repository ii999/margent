import { CheckIcon, MinusIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { MAX_TEXT_SIZE, MIN_TEXT_SIZE } from "../App.js";
import { Button } from "../components/ui/button.js";
import { AccentColorPicker, AgentColorPicker } from "../components/ui/color-swatches.js";
import { GlassInset, GlassSurface } from "../components/ui/glass.js";
import { SegmentedControl } from "../components/ui/segmented.js";
import { useT } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";
import { PAPER_SWATCHES, resolveTheme } from "../palette.js";
import type { Preferences } from "../shell.js";
import type { ViewForm } from "../surface/surface.js";

/**
 * Floating Liquid Glass `Aa` appearance popover unifying paper theme swatches, accent and agent
 * annotation color palettes, text size stepper, reading view mode, and inline patch style selectors.
 */
export function AppearancePopover({
  open,
  textSize,
  view,
  preferences,
  onStepTextSize,
  onSetView,
  onSetPreferences,
  onClose,
}: {
  readonly open: boolean;
  readonly textSize: number;
  readonly view: ViewForm;
  readonly preferences: Preferences;
  readonly onStepTextSize: (direction: 1 | -1) => void;
  readonly onSetView: (view: ViewForm) => void;
  readonly onSetPreferences: (changed: Preferences) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (containerRef.current?.contains(target)) return;
      if (target.closest(`button[aria-label="${CSS.escape(t("reader.theme"))}"]`) !== null) {
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, onClose, t]);

  if (!open) return null;

  const theme = resolveTheme(preferences.theme);
  const insertedStyle = preferences.insertedBlockStyle ?? "rule";
  const noteStyle = preferences.marginNoteStyle ?? "rule";

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label={t("reader.theme")}
      className="fixed top-[56px] left-3.5 z-40 w-[min(328px,calc(100vw-28px))] sm:left-[124px]"
    >
      <GlassSurface radius={20} className="block w-full p-3.5">
        <div className="grid w-full gap-3.5">
          <div className="grid gap-1.5">
            <span className="text-[11px] font-semibold tracking-wider text-ink3 uppercase">
              {t("reader.theme")}
            </span>
            <div
              role="radiogroup"
              aria-label={t("reader.theme")}
              className="grid grid-cols-4 gap-1.5"
            >
              {PAPER_SWATCHES.map((swatch) => {
                const selected = theme === swatch.value;
                return (
                  <button
                    key={swatch.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={cn(
                      "color-swatch flex cursor-pointer flex-col items-center gap-1 rounded-[12px] px-1.5 py-2 text-[11.5px] font-medium transition-transform active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                      selected
                        ? "ring-2 ring-accent ring-offset-2 ring-offset-transparent"
                        : "hover:opacity-90",
                    )}
                    style={{
                      backgroundColor: swatch.bg,
                      color: swatch.ink,
                      border: `1px solid ${swatch.border}`,
                    }}
                    onClick={() => {
                      onSetPreferences({ theme: swatch.value });
                    }}
                  >
                    <span className="flex h-5 items-center justify-center font-serif text-[15px] leading-none">
                      {selected ? <CheckIcon className="size-4" /> : "Aa"}
                    </span>
                    <span>{t(`theme.${swatch.value}`)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <AccentColorPicker
            preferences={preferences}
            compact
            onChange={(accent) => {
              onSetPreferences({ accent });
            }}
          />

          <AgentColorPicker
            preferences={preferences}
            compact
            onChange={(agentColor) => {
              onSetPreferences({ agentColor });
            }}
          />

          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold tracking-wider text-ink3 uppercase">
                {t("reader.textSize")}
              </span>
              <span className="text-[12px] font-medium text-ink2 tabular-nums">
                {String(textSize)} px
              </span>
            </div>
            <GlassInset className="grid grid-cols-[1fr_auto_1fr] items-center gap-1 rounded-full p-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-8 rounded-full text-ink"
                aria-label={t("reader.smallerText")}
                title={t("reader.smallerText")}
                disabled={textSize <= MIN_TEXT_SIZE}
                onClick={() => {
                  onStepTextSize(-1);
                }}
              >
                <MinusIcon className="size-3.5" />
                <span className="font-serif text-[12px]">A</span>
              </Button>
              <span className="h-4 w-px bg-line" aria-hidden="true" />
              <Button
                variant="ghost"
                size="sm"
                className="h-8 rounded-full text-ink"
                aria-label={t("reader.largerText")}
                title={t("reader.largerText")}
                disabled={textSize >= MAX_TEXT_SIZE}
                onClick={() => {
                  onStepTextSize(1);
                }}
              >
                <span className="font-serif text-[15px]">A</span>
                <PlusIcon className="size-3.5" />
              </Button>
            </GlassInset>
          </div>

          <div className="grid gap-1.5">
            <span className="text-[11px] font-semibold tracking-wider text-ink3 uppercase">
              {t("reader.view")}
            </span>
            <SegmentedControl
              ariaLabel={t("reader.view")}
              fullWidth
              value={view}
              onValueChange={(next) => {
                onSetView(next);
              }}
              options={[
                { value: "scroll", label: t("reader.view.scroll") },
                { value: "pages", label: t("reader.view.pages") },
              ]}
            />
          </div>

          <div className="grid gap-1.5">
            <span className="text-[11px] font-semibold tracking-wider text-ink3 uppercase">
              {t("patch.insertedStyle")}
            </span>
            <SegmentedControl
              ariaLabel={t("patch.insertedStyle")}
              fullWidth
              value={insertedStyle}
              onValueChange={(next) => {
                onSetPreferences({ insertedBlockStyle: next });
              }}
              options={[
                { value: "rule", label: t("patch.style.rule") },
                { value: "sheet", label: t("patch.style.sheet") },
                { value: "indented", label: t("patch.style.indented") },
              ]}
            />
          </div>

          <div className="grid gap-1.5">
            <span className="text-[11px] font-semibold tracking-wider text-ink3 uppercase">
              {t("patch.noteStyle")}
            </span>
            <SegmentedControl
              ariaLabel={t("patch.noteStyle")}
              fullWidth
              value={noteStyle}
              onValueChange={(next) => {
                onSetPreferences({ marginNoteStyle: next });
              }}
              options={[
                { value: "rule", label: t("patch.style.rule") },
                { value: "card", label: t("patch.style.card") },
                { value: "plain", label: t("patch.style.plain") },
              ]}
            />
          </div>
        </div>
      </GlassSurface>
    </div>
  );
}
