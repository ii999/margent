import {
  DEFAULT_TOKEN_BUDGET_TIER,
  type BudgetSettings,
  type GateSettings,
  type Settings,
  type TokenBudgetTier,
} from "@margent/protocol";
import {
  CheckIcon,
  ChevronRightIcon,
  FolderPlusIcon,
  MinusIcon,
  PlusIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import { call } from "../api.js";
import type { AppContext } from "../App.js";
import { Button } from "../components/ui/button.js";
import { AccentColorPicker, AgentColorPicker } from "../components/ui/color-swatches.js";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog.js";
import { Input } from "../components/ui/input.js";
import { SegmentedControl } from "../components/ui/segmented.js";
import { Switch } from "../components/ui/switch.js";
import { LANGUAGES, useT } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";
import { PAPER_SWATCHES, resolveTheme } from "../palette.js";
import { shell, type Language, type SettingsTab } from "../shell.js";
import {
  CONTENT_WIDTH_PRESETS,
  DEFAULT_TYPOGRAPHY_PREFERENCES,
  FONT_FAMILIES,
  FONT_STACKS,
  isDefaultTypography,
  LETTER_SPACING_PRESETS,
  LINE_HEIGHT_PRESETS,
  MAX_TEXT_SIZE,
  MIN_TEXT_SIZE,
  PARAGRAPH_SPACING_PRESETS,
  resolveTypography,
  TEXT_ALIGN_PRESETS,
  TEXT_SIZES,
} from "../typography.js";
import { AgentSettings } from "./AgentSettings.js";
import { MeasurementSettings, UpdateSettings } from "./MeasurementSettings.js";
import { MemorySettings } from "./MemorySettings.js";

const LANGUAGE_NAMES: Readonly<Record<Language, string>> = {
  en: "English",
  "zh-Hans": "简体中文",
};

function defaultTab(): SettingsTab {
  return window.location.hash.startsWith("#/read/") ? "safety" : "general";
}

export function SettingsDialog({
  app,
  open,
  initialTab,
  onOpenChange,
}: {
  app: AppContext;
  open: boolean;
  initialTab?: SettingsTab;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const [tab, setTab] = useState<SettingsTab>(() => initialTab ?? defaultTab());
  const [settings, setSettings] = useState<Settings | undefined>();
  const [typedPath, setTypedPath] = useState("");
  const shown = useRef<Settings | undefined>(undefined);
  const saves = useRef({ pending: 0, queue: Promise.resolve() });

  useEffect(() => {
    if (open) {
      setTab(initialTab ?? defaultTab());
    }
  }, [open, initialTab]);

  const show = useCallback((value: Settings | undefined) => {
    shown.current = value;
    setSettings(value);
  }, []);
  const load = useCallback(() => {
    void call("settings", {}, null).then((value) => {
      if (saves.current.pending === 0) {
        show(value ?? undefined);
      }
    });
  }, [show]);

  useEffect(() => {
    if (open) {
      load();
    }
  }, [open, load]);
  useEffect(
    () =>
      app.connection.onMessage((message) => {
        if (message.type === "settingsChanged") {
          load();
        }
      }),
    [app.connection, load],
  );

  /** Shows a changed setting at once and saves it after the saves before it. */
  const saveSetting = (next: Settings, request: () => Promise<Settings | null>): void => {
    show(next);
    const state = saves.current;
    state.pending += 1;
    state.queue = state.queue.then(async () => {
      const saved = await request().then(
        (value) => value ?? undefined,
        () => undefined,
      );
      state.pending -= 1;
      if (state.pending === 0) {
        if (saved === undefined) {
          load();
        } else {
          show(saved);
        }
      }
    });
  };
  const changeOwnWriting = (change: (current: readonly string[]) => string[]): void => {
    const current = shown.current;
    if (current === undefined) {
      return;
    }
    const ownWriting = change(current.ownWriting);
    saveSetting({ ...current, ownWriting }, () => call("setOwnWriting", {}, { ownWriting }));
  };
  const changeBudget = (change: (current: BudgetSettings) => BudgetSettings): void => {
    const current = shown.current;
    if (current === undefined) {
      return;
    }
    const budget = change(current.budget);
    saveSetting({ ...current, budget }, () => call("setBudget", {}, budget));
  };
  const changeGate = (change: (current: GateSettings) => GateSettings): void => {
    const current = shown.current;
    if (current === undefined) {
      return;
    }
    const gate = change(current.gate);
    saveSetting({ ...current, gate }, () => call("setGate", {}, gate));
  };
  const addFolders = async (): Promise<void> => {
    const paths = await shell.chooseFolder();
    if (paths.length > 0) {
      changeOwnWriting((current) => [...current, ...paths]);
    }
  };
  const addTyped = (event: SyntheticEvent): void => {
    event.preventDefault();
    const path = typedPath.trim();
    if (shown.current !== undefined && path.startsWith("/")) {
      changeOwnWriting((current) => [...current, path]);
      setTypedPath("");
    }
  };

  const language = app.preferences.language ?? "system";
  const theme = resolveTheme(app.preferences.theme);
  const typography = resolveTypography(app.preferences);
  const typographyDefault = isDefaultTypography(app.preferences);
  const stepTextSize = (direction: 1 | -1): void => {
    const sizes: readonly number[] = TEXT_SIZES;
    const current = sizes.indexOf(typography.textSize);
    const next =
      current === -1
        ? direction > 0
          ? (sizes.find((size) => size > typography.textSize) ?? MAX_TEXT_SIZE)
          : ([...sizes].reverse().find((size) => size < typography.textSize) ?? MIN_TEXT_SIZE)
        : (sizes[Math.min(sizes.length - 1, Math.max(0, current + direction))] ??
          typography.textSize);
    if (next !== typography.textSize) {
      app.setPreferences({ textSize: next });
    }
  };
  const tokenBudget: TokenBudgetTier = settings?.budget.tokenBudget ?? DEFAULT_TOKEN_BUDGET_TIER;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" closeLabel={t("action.close")} className="gap-5">
        <div className="grid gap-3.5 pr-8">
          <DialogTitle>{t("settings.title")}</DialogTitle>
          <div className="overflow-x-auto pb-0.5">
            <SegmentedControl
              mode="tabs"
              ariaLabel={t("settings.tabs")}
              value={tab}
              onValueChange={setTab}
              options={[
                { value: "general", label: t("settings.tab.general") },
                { value: "models", label: t("settings.tab.models") },
                { value: "memory", label: t("settings.tab.memory") },
                { value: "safety", label: t("settings.tab.safety") },
                { value: "insights", label: t("settings.tab.insights") },
              ]}
            />
          </div>
        </div>

        <div role="tabpanel" className="grid gap-5">
          {tab === "general" && (
            <>
              <section className="grid gap-2">
                <div className="settings-group">
                  <div className="settings-row">
                    <span className="text-[13px] font-medium text-ink">
                      {t("settings.language")}
                    </span>
                    <SegmentedControl
                      ariaLabel={t("settings.language")}
                      value={language}
                      onValueChange={(option) => {
                        app.setPreferences({ language: option });
                      }}
                      options={(["system", ...LANGUAGES] as const).map((option) => ({
                        value: option,
                        label:
                          option === "system"
                            ? t("settings.language.system")
                            : LANGUAGE_NAMES[option],
                      }))}
                    />
                  </div>
                </div>
              </section>

              <section className="grid gap-2.5">
                <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
                  {t("reader.theme")}
                </h3>
                <div
                  role="radiogroup"
                  aria-label={t("reader.theme")}
                  className="grid grid-cols-4 gap-2"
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
                          "color-swatch flex cursor-pointer items-center justify-center gap-1.5 rounded-[13px] px-2.5 py-3 text-[13px] font-medium transition-transform active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                          selected && "ring-2 ring-accent ring-offset-2 ring-offset-surface",
                        )}
                        style={{
                          backgroundColor: swatch.bg,
                          color: swatch.ink,
                          border: `1px solid ${swatch.border}`,
                        }}
                        onClick={() => {
                          app.setPreferences({ theme: swatch.value });
                        }}
                      >
                        {selected && <CheckIcon className="size-3.5 shrink-0" />}
                        <span>{t(`theme.${swatch.value}`)}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="settings-group">
                  <div className="p-3.5">
                    <AccentColorPicker
                      preferences={app.preferences}
                      onChange={(accent) => {
                        app.setPreferences({ accent });
                      }}
                    />
                  </div>
                  <div className="border-t border-line p-3.5">
                    <AgentColorPicker
                      preferences={app.preferences}
                      onChange={(agentColor) => {
                        app.setPreferences({ agentColor });
                      }}
                    />
                  </div>
                </div>
              </section>

              <section className="grid gap-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
                    {t("appearance.typography")}
                  </h3>
                  {!typographyDefault && (
                    <button
                      type="button"
                      className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-ink2 transition-colors hover:bg-ink/6 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                      onClick={() => {
                        app.setPreferences(DEFAULT_TYPOGRAPHY_PREFERENCES);
                      }}
                    >
                      <RotateCcwIcon className="size-3" aria-hidden="true" />
                      <span>{t("appearance.resetTypography")}</span>
                    </button>
                  )}
                </div>
                <div className="settings-group">
                  <div className="settings-row flex-wrap">
                    <span className="text-[13px] font-medium text-ink">{t("appearance.font")}</span>
                    <div
                      role="radiogroup"
                      aria-label={t("appearance.font")}
                      className="grid grid-cols-5 gap-1.5"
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
                              "flex min-w-[60px] cursor-pointer flex-col items-center gap-0.5 rounded-[10px] border px-2 py-1.5 transition-colors active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
                              selected
                                ? "border-accent bg-accent-tint/70 text-ink"
                                : "border-line bg-surface text-ink2 hover:border-line-strong hover:text-ink",
                            )}
                            onClick={() => {
                              app.setPreferences({ fontFamily: family });
                            }}
                          >
                            <span
                              className="text-[15px] leading-tight"
                              style={{ fontFamily: FONT_STACKS[family] }}
                            >
                              {t("appearance.fontPreview")}
                            </span>
                            <span className="text-[11px] font-medium">
                              {t(`appearance.font.${family}`)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="settings-row">
                    <span className="text-[13px] font-medium text-ink">{t("reader.textSize")}</span>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 rounded-full px-3"
                        aria-label={t("reader.smallerText")}
                        disabled={typography.textSize <= MIN_TEXT_SIZE}
                        onClick={() => {
                          stepTextSize(-1);
                        }}
                      >
                        <MinusIcon className="size-3.5" />
                      </Button>
                      <span className="min-w-[48px] text-center text-[13px] font-medium text-ink tabular-nums">
                        {String(typography.textSize)} px
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 rounded-full px-3"
                        aria-label={t("reader.largerText")}
                        disabled={typography.textSize >= MAX_TEXT_SIZE}
                        onClick={() => {
                          stepTextSize(1);
                        }}
                      >
                        <PlusIcon className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                  <div className="settings-row">
                    <span className="text-[13px] font-medium text-ink">
                      {t("appearance.lineHeight")}
                    </span>
                    <SegmentedControl
                      ariaLabel={t("appearance.lineHeight")}
                      value={typography.lineHeight}
                      onValueChange={(lineHeight) => {
                        app.setPreferences({ lineHeight });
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
                    <SegmentedControl
                      ariaLabel={t("appearance.paragraphSpacing")}
                      value={typography.paragraphSpacing}
                      onValueChange={(paragraphSpacing) => {
                        app.setPreferences({ paragraphSpacing });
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
                    <SegmentedControl
                      ariaLabel={t("appearance.letterSpacing")}
                      value={typography.letterSpacing}
                      onValueChange={(letterSpacing) => {
                        app.setPreferences({ letterSpacing });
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
                    <SegmentedControl
                      ariaLabel={t("appearance.contentWidth")}
                      value={typography.contentWidth}
                      onValueChange={(contentWidth) => {
                        app.setPreferences({ contentWidth });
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
                    <SegmentedControl
                      ariaLabel={t("appearance.textAlign")}
                      value={typography.textAlign}
                      onValueChange={(textAlign) => {
                        app.setPreferences({ textAlign });
                      }}
                      options={TEXT_ALIGN_PRESETS.map((preset) => ({
                        value: preset,
                        label: t(`appearance.textAlign.${preset}`),
                      }))}
                    />
                  </div>
                </div>
              </section>

              <UpdateSettings app={app} />

              <section className="grid gap-2">
                <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
                  {t("settings.library")}
                </h3>
                <div className="settings-group">
                  <div className="settings-row">
                    <span className="text-[13px] font-medium text-ink">{t("library.layout")}</span>
                    <SegmentedControl
                      ariaLabel={t("library.layout")}
                      value={app.preferences.libraryLayout ?? "grid"}
                      onValueChange={(libraryLayout) => {
                        app.setPreferences({ libraryLayout });
                      }}
                      options={[
                        { value: "grid", label: t("library.layout.grid") },
                        { value: "list", label: t("library.layout.list") },
                      ]}
                    />
                  </div>
                  <div className="settings-row">
                    <span className="text-[13px] font-medium text-ink">{t("library.size")}</span>
                    <SegmentedControl
                      ariaLabel={t("library.size")}
                      value={app.preferences.librarySize ?? "medium"}
                      onValueChange={(librarySize) => {
                        app.setPreferences({ librarySize });
                      }}
                      options={[
                        { value: "small", label: t("library.size.small") },
                        { value: "medium", label: t("library.size.medium") },
                        { value: "large", label: t("library.size.large") },
                      ]}
                    />
                  </div>
                  <div className="settings-row">
                    <span className="text-[13px] font-medium text-ink">{t("library.sort")}</span>
                    <SegmentedControl
                      ariaLabel={t("library.sort")}
                      value={app.preferences.librarySort ?? "recent"}
                      onValueChange={(librarySort) => {
                        app.setPreferences({ librarySort });
                      }}
                      options={[
                        { value: "recent", label: t("library.sort.recent") },
                        { value: "title", label: t("library.sort.title") },
                        { value: "author", label: t("library.sort.author") },
                      ]}
                    />
                  </div>
                  <div className="settings-row">
                    <p className="m-0 font-mono text-xs break-all text-ink2">{settings?.library}</p>
                  </div>
                </div>
              </section>
            </>
          )}

          {tab === "models" && <AgentSettings app={app} open={open} />}

          {tab === "memory" && open && <MemorySettings connection={app.connection} />}

          {tab === "safety" && (
            <>
              <section className="grid gap-2.5">
                <div className="grid gap-0.5">
                  <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
                    {t("settings.budget")}
                  </h3>
                  <p className="m-0 text-xs text-ink2">{t("settings.budget.description")}</p>
                </div>
                <div className="settings-group">
                  <div className="settings-row">
                    <SegmentedControl
                      fullWidth
                      ariaLabel={t("settings.budget")}
                      value={settings?.budget.mode}
                      disabled={settings === undefined}
                      onValueChange={(mode) => {
                        changeBudget((current) => ({ ...current, mode }));
                      }}
                      options={[
                        { value: "low", label: t("settings.budget.low") },
                        { value: "high", label: t("settings.budget.high") },
                      ]}
                    />
                  </div>
                  {settings?.budget.mode === "low" && (
                    <>
                      <div className="settings-row">
                        <span className="grid gap-0.5 text-xs">
                          <span className="font-medium text-ink">
                            {t("settings.budget.importScan")}
                          </span>
                          <span className="text-ink2">
                            {t("settings.budget.importScan.description")}
                          </span>
                        </span>
                        <Switch
                          aria-label={t("settings.budget.importScan")}
                          checked={settings.budget.lowBudget.importScan}
                          onCheckedChange={(importScan) => {
                            changeBudget((current) => ({
                              ...current,
                              lowBudget: { ...current.lowBudget, importScan },
                            }));
                          }}
                        />
                      </div>
                      <div className="settings-row">
                        <span className="grid gap-0.5 text-xs">
                          <span className="font-medium text-ink">
                            {t("settings.budget.rulesAhead")}
                          </span>
                          <span className="text-ink2">
                            {t("settings.budget.rulesAhead.description")}
                          </span>
                        </span>
                        <Switch
                          aria-label={t("settings.budget.rulesAhead")}
                          checked={settings.budget.lowBudget.rulesAhead}
                          onCheckedChange={(rulesAhead) => {
                            changeBudget((current) => ({
                              ...current,
                              lowBudget: { ...current.lowBudget, rulesAhead },
                            }));
                          }}
                        />
                      </div>
                    </>
                  )}
                  <details className="settings-disclosure group">
                    <summary className="settings-disclosure-summary">
                      <span className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                        <ChevronRightIcon
                          className="size-3.5 shrink-0 text-ink3 group-open:rotate-90 motion-safe:transition-transform"
                          aria-hidden="true"
                        />
                        <span>{t("settings.budget.advanced")}</span>
                      </span>
                      <span className="text-xs text-ink2">
                        {t(`settings.budget.tokenTier.${tokenBudget}`)}
                      </span>
                    </summary>
                    <div className="settings-disclosure-body">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="text-[13px] font-medium text-ink">
                          {t("settings.budget.tokenTier")}
                        </span>
                        <SegmentedControl
                          ariaLabel={t("settings.budget.tokenTier")}
                          ariaDescribedBy="settings-token-budget-description"
                          value={tokenBudget}
                          disabled={settings === undefined}
                          onValueChange={(tier) => {
                            changeBudget((current) => ({ ...current, tokenBudget: tier }));
                          }}
                          options={[
                            { value: "low", label: t("settings.budget.tokenTier.low") },
                            { value: "medium", label: t("settings.budget.tokenTier.medium") },
                            { value: "high", label: t("settings.budget.tokenTier.high") },
                            { value: "max", label: t("settings.budget.tokenTier.max") },
                          ]}
                        />
                      </div>
                      <p
                        id="settings-token-budget-description"
                        className="m-0 text-xs leading-relaxed text-ink2"
                      >
                        {t(`settings.budget.tokenTier.${tokenBudget}.description`)}
                      </p>
                    </div>
                  </details>
                </div>
              </section>

              <section id="settings-gate" className="grid gap-2.5">
                <div className="grid gap-0.5">
                  <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
                    {t("settings.gate")}
                  </h3>
                  <p className="m-0 text-xs text-ink2">{t("settings.gate.description")}</p>
                </div>
                <div className="settings-group">
                  {(["link", "image"] as const).map((kind) => (
                    <div key={kind} className="settings-row">
                      <span className="grid gap-0.5 text-xs">
                        <span className="font-medium text-ink">{t(`settings.gate.${kind}`)}</span>
                        <span className="text-ink2">{t(`settings.gate.${kind}.consequence`)}</span>
                      </span>
                      <Switch
                        aria-label={t(`settings.gate.${kind}`)}
                        disabled={settings === undefined}
                        checked={settings?.gate[kind] ?? true}
                        onCheckedChange={(enabled) => {
                          changeGate((current) => ({ ...current, [kind]: enabled }));
                        }}
                      />
                    </div>
                  ))}
                </div>
              </section>

              <section className="grid gap-2.5">
                <div className="grid gap-0.5">
                  <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
                    {t("settings.ownWriting")}
                  </h3>
                  <p className="m-0 text-xs text-ink2">{t("settings.ownWriting.description")}</p>
                </div>
                <div className="settings-group">
                  {settings?.ownWriting.length === 0 && (
                    <div className="settings-row">
                      <p className="m-0 text-xs text-ink3">{t("settings.ownWriting.none")}</p>
                    </div>
                  )}
                  {settings?.ownWriting.map((path) => (
                    <div key={path} className="settings-row">
                      <span
                        className="min-w-0 flex-1 truncate font-mono text-xs text-ink"
                        title={path}
                      >
                        {path}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 rounded-full"
                        aria-label={t("settings.ownWriting.remove", { path })}
                        onClick={() => {
                          changeOwnWriting((current) => current.filter((entry) => entry !== path));
                        }}
                      >
                        <XIcon className="size-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
                {shell.canChooseFiles ? (
                  <div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      onClick={() => void addFolders()}
                    >
                      <FolderPlusIcon className="size-3.5" />
                      {t("settings.ownWriting.add")}
                    </Button>
                  </div>
                ) : (
                  <form onSubmit={addTyped} className="flex gap-2">
                    <Input
                      placeholder="/Users/…"
                      value={typedPath}
                      onChange={(event) => {
                        setTypedPath(event.target.value);
                      }}
                    />
                    <Button
                      type="submit"
                      variant="outline"
                      className="rounded-full"
                      disabled={!typedPath.trim().startsWith("/")}
                    >
                      {t("settings.ownWriting.addPath")}
                    </Button>
                  </form>
                )}
              </section>
            </>
          )}

          {tab === "insights" && open && <MeasurementSettings />}
        </div>
      </DialogContent>
    </Dialog>
  );
}
