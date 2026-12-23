import { CheckIcon, MinusIcon, PlusIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { MAX_TEXT_SIZE, MIN_TEXT_SIZE } from "../App.js";
import { Button } from "../components/ui/button.js";
import { AccentColorPicker, AgentColorPicker } from "../components/ui/color-swatches.js";
import { BottomSheetGlass, GlassInset, GlassSurface } from "../components/ui/glass.js";
import { PopoverScrollArea } from "../components/ui/popover-scroll.js";
import { PreferenceSelect } from "../components/ui/preference-select.js";
import { SegmentedControl } from "../components/ui/segmented.js";
import { Switch } from "../components/ui/switch.js";
import { useT } from "../i18n/i18n.js";
import { useCompactLayout } from "../lib/compact.js";
import { cn } from "../lib/utils.js";
import { PAPER_SWATCHES, resolveTheme } from "../palette.js";
import type { Preferences } from "../shell.js";
import { PAGE_TURN_ANIMATIONS, resolvePageTurnAnimation } from "../surface/page-transition.js";
import type { ViewForm } from "../surface/surface.js";
import {
  CONTENT_WIDTH_PRESETS,
  DEFAULT_TYPOGRAPHY_PREFERENCES,
  FONT_FAMILIES,
  FONT_STACKS,
  isDefaultTypography,
  LETTER_SPACING_PRESETS,
  LINE_HEIGHT_PRESETS,
  PARAGRAPH_SPACING_PRESETS,
  resolveTypography,
  TEXT_ALIGN_PRESETS,
} from "../typography.js";

/**
 * Floating Liquid Glass `Aa` appearance popover unifying paper theme swatches, accent and agent
 * annotation color palettes, reading typeface and spacing controls, reading view mode, and inline
 * patch style selectors.
 */
export function AppearancePopover({
  open,
  textSize,
  view,
  canSpread,
  preferences,
  onStepTextSize,
  onSetView,
  onSetPreferences,
  onClose,
}: {
  readonly open: boolean;
  readonly textSize: number;
  readonly view: ViewForm;
  readonly canSpread: boolean;
  readonly preferences: Preferences;
  readonly onStepTextSize: (direction: 1 | -1) => void;
  readonly onSetView: (view: ViewForm) => void;
  readonly onSetPreferences: (changed: Preferences) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const compact = useCompactLayout();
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
      if (target.closest("[data-radix-popper-content-wrapper], .margent-select-content") !== null) {
        return;
      }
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
  const typography = resolveTypography(preferences);
  const typographyDefault = isDefaultTypography(preferences);
  const pageTurnAnimation = resolvePageTurnAnimation(preferences.pageTurnAnimation);
  const insertedStyle = preferences.insertedBlockStyle ?? "rule";
  const noteStyle = preferences.marginNoteStyle ?? "rule";

  const spreadOption = view === "pages" && (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <span className="text-[13px] font-medium text-ink">{t("reader.twoPage")}</span>
        {!canSpread && (
          <p id="spread-hint" className="mt-1 text-xs text-ink2">
            {t("reader.needsLandscape")}
          </p>
        )}
      </div>
      <Switch
        aria-label={t("reader.twoPage")}
        aria-describedby={canSpread ? undefined : "spread-hint"}
        checked={canSpread && preferences.twoPage === true}
        disabled={!canSpread}
        onCheckedChange={(twoPage) => {
          onSetPreferences({ twoPage });
        }}
      />
    </div>
  );

  if (compact) {
    return (
      <div
        ref={containerRef}
        role="dialog"
        aria-label={t("reader.theme")}
        className="fixed inset-x-2.5 bottom-2.5 z-40"
      >
        <BottomSheetGlass radius={22} onDismiss={onClose} className="p-3.5 pt-2.5">
          <div className="mb-2.5 flex items-center justify-between gap-2 px-0.5">
            <span className="text-[13.5px] font-semibold text-ink">{t("reader.theme")}</span>
            <div className="flex items-center gap-1">
              {!typographyDefault && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 rounded-full px-2.5 text-[12px]"
                  onClick={() => {
                    onSetPreferences(DEFAULT_TYPOGRAPHY_PREFERENCES);
                  }}
                >
                  <RotateCcwIcon className="size-3" aria-hidden="true" />
                  <span>{t("appearance.resetTypography")}</span>
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                className="size-7 rounded-full text-ink2"
                aria-label={t("action.close")}
                onClick={onClose}
              >
                <XIcon className="size-4" />
              </Button>
            </div>
          </div>

          <PopoverScrollArea
            viewportClassName="max-h-[min(65dvh,calc(100dvh-var(--safe-area-top)-var(--safe-area-bottom)-148px))] w-full"
            railClassName="-right-2.5"
          >
            <div className="grid w-full gap-3 pb-0.5">
              <div
                role="radiogroup"
                aria-label={t("reader.theme")}
                className="grid grid-cols-4 gap-1.5 max-[340px]:grid-cols-2"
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
                        "color-swatch flex min-w-0 cursor-pointer flex-col items-center gap-1 rounded-[12px] px-1.5 py-2 text-[11.5px] font-medium transition-transform active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                        selected ? "ring-2 ring-accent ring-offset-1 ring-offset-transparent" : "",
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
                      <span className="max-w-full truncate">{t(`theme.${swatch.value}`)}</span>
                    </button>
                  );
                })}
              </div>

              <GlassInset className="grid grid-cols-[1fr_auto_1fr] items-center gap-1 rounded-full p-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-9 rounded-full text-ink"
                  aria-label={t("reader.smallerText")}
                  title={t("reader.smallerText")}
                  disabled={textSize <= MIN_TEXT_SIZE}
                  onClick={() => {
                    onStepTextSize(-1);
                  }}
                >
                  <MinusIcon className="size-3.5" />
                  <span className="font-serif text-[12.5px]">A</span>
                </Button>
                <span className="min-w-12 px-1 text-center text-[12px] font-medium text-ink2 tabular-nums">
                  {String(textSize)} px
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-9 rounded-full text-ink"
                  aria-label={t("reader.largerText")}
                  title={t("reader.largerText")}
                  disabled={textSize >= MAX_TEXT_SIZE}
                  onClick={() => {
                    onStepTextSize(1);
                  }}
                >
                  <span className="font-serif text-[15.5px]">A</span>
                  <PlusIcon className="size-3.5" />
                </Button>
              </GlassInset>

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

              {spreadOption}
              <div className="settings-group">
                <div className="settings-row">
                  <span className="text-[13px] font-medium text-ink">{t("appearance.font")}</span>
                  <PreferenceSelect
                    ariaLabel={t("appearance.font")}
                    value={typography.fontFamily}
                    onValueChange={(fontFamily) => {
                      onSetPreferences({ fontFamily });
                    }}
                    options={FONT_FAMILIES.map((family) => ({
                      value: family,
                      label: t(`appearance.font.${family}`),
                    }))}
                  />
                </div>
                {view === "pages" && (
                  <div className="settings-row">
                    <span className="text-[13px] font-medium text-ink">
                      {t("reader.pageTurnAnimation")}
                    </span>
                    <PreferenceSelect
                      ariaLabel={t("reader.pageTurnAnimation")}
                      value={pageTurnAnimation}
                      onValueChange={(next) => {
                        onSetPreferences({ pageTurnAnimation: next });
                      }}
                      options={PAGE_TURN_ANIMATIONS.map((option) => ({
                        value: option,
                        label: t(`reader.pageTurnAnimation.${option}`),
                      }))}
                    />
                  </div>
                )}
                <div className="settings-row">
                  <span className="text-[13px] font-medium text-ink">
                    {t("appearance.lineHeight")}
                  </span>
                  <PreferenceSelect
                    ariaLabel={t("appearance.lineHeight")}
                    value={typography.lineHeight}
                    onValueChange={(lineHeight) => {
                      onSetPreferences({ lineHeight });
                    }}
                    options={LINE_HEIGHT_PRESETS.map((preset) => ({
                      value: preset,
                      label: t(`appearance.lineHeight.${preset}`),
                    }))}
                  />
                </div>
                <div className="settings-row">
                  <span className="text-[13px] font-medium text-ink">
                    {t("appearance.paragraphSpacing")}
                  </span>
                  <PreferenceSelect
                    ariaLabel={t("appearance.paragraphSpacing")}
                    value={typography.paragraphSpacing}
                    onValueChange={(paragraphSpacing) => {
                      onSetPreferences({ paragraphSpacing });
                    }}
                    options={PARAGRAPH_SPACING_PRESETS.map((preset) => ({
                      value: preset,
                      label: t(`appearance.paragraphSpacing.${preset}`),
                    }))}
                  />
                </div>
                <div className="settings-row">
                  <span className="text-[13px] font-medium text-ink">
                    {t("appearance.letterSpacing")}
                  </span>
                  <PreferenceSelect
                    ariaLabel={t("appearance.letterSpacing")}
                    value={typography.letterSpacing}
                    onValueChange={(letterSpacing) => {
                      onSetPreferences({ letterSpacing });
                    }}
                    options={LETTER_SPACING_PRESETS.map((preset) => ({
                      value: preset,
                      label: t(`appearance.letterSpacing.${preset}`),
                    }))}
                  />
                </div>
                <div className="settings-row">
                  <span className="text-[13px] font-medium text-ink">
                    {t("appearance.contentWidth")}
                  </span>
                  <PreferenceSelect
                    ariaLabel={t("appearance.contentWidth")}
                    value={typography.contentWidth}
                    onValueChange={(contentWidth) => {
                      onSetPreferences({ contentWidth });
                    }}
                    options={CONTENT_WIDTH_PRESETS.map((preset) => ({
                      value: preset,
                      label: t(`appearance.contentWidth.${preset}`),
                    }))}
                  />
                </div>
                <div className="settings-row">
                  <span className="text-[13px] font-medium text-ink">
                    {t("appearance.textAlign")}
                  </span>
                  <PreferenceSelect
                    ariaLabel={t("appearance.textAlign")}
                    value={typography.textAlign}
                    onValueChange={(textAlign) => {
                      onSetPreferences({ textAlign });
                    }}
                    options={TEXT_ALIGN_PRESETS.map((preset) => ({
                      value: preset,
                      label: t(`appearance.textAlign.${preset}`),
                    }))}
                  />
                </div>
                <div className="settings-row">
                  <span className="text-[13px] font-medium text-ink">
                    {t("patch.insertedStyle")}
                  </span>
                  <PreferenceSelect
                    ariaLabel={t("patch.insertedStyle")}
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
                <div className="settings-row">
                  <span className="text-[13px] font-medium text-ink">{t("patch.noteStyle")}</span>
                  <PreferenceSelect
                    ariaLabel={t("patch.noteStyle")}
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

              <div className="settings-group">
                <div className="p-3">
                  <AccentColorPicker
                    preferences={preferences}
                    onChange={(accent) => {
                      onSetPreferences({ accent });
                    }}
                  />
                </div>
                <div className="border-t border-line p-3">
                  <AgentColorPicker
                    preferences={preferences}
                    onChange={(agentColor) => {
                      onSetPreferences({ agentColor });
                    }}
                  />
                </div>
              </div>
            </div>
          </PopoverScrollArea>
        </BottomSheetGlass>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label={t("reader.theme")}
      className="margent-popover-panel margent-popover-panel-left fixed top-[56px] left-3.5 z-40 w-[min(412px,calc(100vw-28px))] sm:left-[124px]"
    >
      <GlassSurface radius={20} className="block w-full p-3.5">
        <PopoverScrollArea
          viewportClassName="max-h-[min(calc(74dvh+64px),calc(100dvh-112px),684px)] w-full"
          railClassName="-right-3"
        >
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

            <div className="grid gap-3 border-t border-line pt-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold tracking-wider text-ink3 uppercase">
                  {t("appearance.typography")}
                </span>
                {!typographyDefault && (
                  <button
                    type="button"
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-ink2 transition-colors hover:bg-ink/6 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                    onClick={() => {
                      onSetPreferences(DEFAULT_TYPOGRAPHY_PREFERENCES);
                    }}
                  >
                    <RotateCcwIcon className="size-3" aria-hidden="true" />
                    <span>{t("appearance.resetTypography")}</span>
                  </button>
                )}
              </div>

              <div className="grid gap-1.5">
                <span className="text-[11px] font-medium text-ink2">{t("appearance.font")}</span>
                <div
                  role="radiogroup"
                  aria-label={t("appearance.font")}
                  className="grid grid-cols-5 gap-1"
                >
                  {FONT_FAMILIES.map((family) => {
                    const selected = typography.fontFamily === family;
                    return (
                      <button
                        key={family}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={cn(
                          "flex cursor-pointer flex-col items-center gap-0.5 rounded-[10px] border px-1 py-1.5 transition-colors active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
                          selected
                            ? "border-accent bg-accent-tint/70 text-ink"
                            : "border-line bg-surface/65 text-ink2 hover:border-line-strong hover:text-ink",
                        )}
                        onClick={() => {
                          onSetPreferences({ fontFamily: family });
                        }}
                      >
                        <span
                          className="text-[15px] leading-tight"
                          style={{ fontFamily: FONT_STACKS[family] }}
                        >
                          {t("appearance.fontPreview")}
                        </span>
                        <span className="max-w-full truncate text-[10.5px] font-medium">
                          {t(`appearance.font.${family}`)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-ink2">{t("reader.textSize")}</span>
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
                <span className="text-[11px] font-medium text-ink2">
                  {t("appearance.lineHeight")}
                </span>
                <SegmentedControl
                  ariaLabel={t("appearance.lineHeight")}
                  fullWidth
                  value={typography.lineHeight}
                  onValueChange={(lineHeight) => {
                    onSetPreferences({ lineHeight });
                  }}
                  options={LINE_HEIGHT_PRESETS.map((preset) => ({
                    value: preset,
                    label: t(`appearance.lineHeight.${preset}`),
                  }))}
                />
              </div>

              <div className="grid gap-1.5">
                <span className="text-[11px] font-medium text-ink2">
                  {t("appearance.paragraphSpacing")}
                </span>
                <SegmentedControl
                  ariaLabel={t("appearance.paragraphSpacing")}
                  fullWidth
                  value={typography.paragraphSpacing}
                  onValueChange={(paragraphSpacing) => {
                    onSetPreferences({ paragraphSpacing });
                  }}
                  options={PARAGRAPH_SPACING_PRESETS.map((preset) => ({
                    value: preset,
                    label: t(`appearance.paragraphSpacing.${preset}`),
                  }))}
                />
              </div>

              <div className="grid gap-1.5">
                <span className="text-[11px] font-medium text-ink2">
                  {t("appearance.letterSpacing")}
                </span>
                <SegmentedControl
                  ariaLabel={t("appearance.letterSpacing")}
                  fullWidth
                  value={typography.letterSpacing}
                  onValueChange={(letterSpacing) => {
                    onSetPreferences({ letterSpacing });
                  }}
                  options={LETTER_SPACING_PRESETS.map((preset) => ({
                    value: preset,
                    label: t(`appearance.letterSpacing.${preset}`),
                  }))}
                />
              </div>

              <div className="grid gap-1.5">
                <span className="text-[11px] font-medium text-ink2">
                  {t("appearance.contentWidth")}
                </span>
                <SegmentedControl
                  ariaLabel={t("appearance.contentWidth")}
                  fullWidth
                  value={typography.contentWidth}
                  onValueChange={(contentWidth) => {
                    onSetPreferences({ contentWidth });
                  }}
                  options={CONTENT_WIDTH_PRESETS.map((preset) => ({
                    value: preset,
                    label: t(`appearance.contentWidth.${preset}`),
                  }))}
                />
              </div>

              <div className="grid gap-1.5">
                <span className="text-[11px] font-medium text-ink2">
                  {t("appearance.textAlign")}
                </span>
                <SegmentedControl
                  ariaLabel={t("appearance.textAlign")}
                  fullWidth
                  value={typography.textAlign}
                  onValueChange={(textAlign) => {
                    onSetPreferences({ textAlign });
                  }}
                  options={TEXT_ALIGN_PRESETS.map((preset) => ({
                    value: preset,
                    label: t(`appearance.textAlign.${preset}`),
                  }))}
                />
              </div>
            </div>

            <div className="grid gap-3 border-t border-line pt-3">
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

              {spreadOption}
              {view === "pages" && (
                <div className="grid gap-1.5">
                  <span className="text-[11px] font-medium text-ink2">
                    {t("reader.pageTurnAnimation")}
                  </span>
                  <SegmentedControl
                    ariaLabel={t("reader.pageTurnAnimation")}
                    fullWidth
                    value={pageTurnAnimation}
                    onValueChange={(next) => {
                      onSetPreferences({ pageTurnAnimation: next });
                    }}
                    options={PAGE_TURN_ANIMATIONS.map((option) => ({
                      value: option,
                      label: t(`reader.pageTurnAnimation.${option}`),
                    }))}
                  />
                </div>
              )}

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
          </div>
        </PopoverScrollArea>
      </GlassSurface>
    </div>
  );
}
