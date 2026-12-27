import {
  DEFAULT_TOKEN_BUDGET_TIER,
  type BudgetSettings,
  type GateSettings,
  type MobileSettings,
  type Settings,
  type TokenBudgetTier,
} from "@margent/protocol";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FilePlusIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  MinusIcon,
  PlusIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from "react";
import { call } from "../api.js";
import type { AppContext } from "../App.js";
import { Button } from "../components/ui/button.js";
import { AccentColorPicker, AgentColorPicker } from "../components/ui/color-swatches.js";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog.js";
import { Input } from "../components/ui/input.js";
import {
  PreferenceChoice,
  PreferenceSelect,
  ResponsiveTabBar,
} from "../components/ui/preference-select.js";
import { Switch } from "../components/ui/switch.js";
import { actionLabel, LANGUAGES, useT } from "../i18n/i18n.js";
import { useCompactLayout } from "../lib/compact.js";
import { cn } from "../lib/utils.js";
import { PAPER_SWATCHES, resolveTheme } from "../palette.js";
import { shell, type ComputerSettingsSection, type Language, type SettingsTab } from "../shell.js";
import {
  CONTENT_WIDTH_PRESETS,
  DEFAULT_TYPOGRAPHY_PREFERENCES,
  FONT_FAMILIES,
  fontStacksFor,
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
import { MeasurementSettings, UpdateSettings, useMeasurementData } from "./MeasurementSettings.js";
import { MemorySettings, useMemoryData } from "./MemorySettings.js";
import { PhoneSettings } from "./PhoneSettings.js";

const LANGUAGE_NAMES: Readonly<Record<Language, string>> = {
  en: "English",
  "zh-Hans": "简体中文",
};

function defaultTab(): SettingsTab {
  if (shell.usesWindowsChrome) return "general";
  return window.location.hash.startsWith("#/read/") ? "safety" : "general";
}

type ClientSettings = Settings | MobileSettings;

function WindowsLibraryLocation({ path }: { path: string }) {
  const t = useT();
  const [state, setState] = useState<"idle" | "opening" | "failed">("idle");
  return (
    <div className="settings-row flex-wrap">
      <div className="grid min-w-40 flex-1 gap-1">
        <span className="text-[13px] font-medium text-ink">{t("settings.library")}</span>
        <p className="m-0 font-mono text-xs break-all text-ink2 select-text">{path}</p>
        {state === "failed" && (
          <p role="alert" className="m-0 text-xs text-warn">
            {t("settings.revealLibraryFailed")}
          </p>
        )}
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={state === "opening"}
        onClick={() => {
          setState("opening");
          void shell.revealLibrary().then(
            (opened) => {
              setState(opened ? "idle" : "failed");
            },
            () => {
              setState("failed");
            },
          );
        }}
      >
        <FolderOpenIcon aria-hidden="true" />
        {t("settings.revealLibrary")}
      </Button>
    </div>
  );
}

export function SettingsDialog({
  app,
  open,
  initialTab,
  section,
  onOpenChange,
}: {
  app: AppContext;
  open: boolean;
  initialTab?: SettingsTab;
  section?: ComputerSettingsSection | undefined;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const [selectedTab, setTab] = useState<SettingsTab>(() => section ?? initialTab ?? defaultTab());
  const iosSection =
    !app.offline && shell.usesIOSChrome && !shell.usesAndroidChrome ? section : undefined;
  const tab = app.offline ? "general" : (iosSection ?? selectedTab);
  const [settings, setSettings] = useState<ClientSettings | undefined>();
  const [typedPath, setTypedPath] = useState("");
  const shown = useRef<ClientSettings | undefined>(undefined);
  const saves = useRef({ pending: 0, queue: Promise.resolve() });
  const tabpanelRef = useRef<HTMLDivElement>(null);
  const memory = useMemoryData(app.connection, open && !app.offline);
  const measurement = useMeasurementData(open && !app.offline);

  useEffect(() => {
    if (open) {
      setTab(section ?? initialTab ?? defaultTab());
    }
  }, [open, section, initialTab]);

  useLayoutEffect(() => {
    if (tabpanelRef.current !== null) {
      tabpanelRef.current.scrollTop = 0;
    }
  }, [open, tab]);

  const show = useCallback((value: ClientSettings | undefined) => {
    shown.current = value;
    setSettings(value);
  }, []);
  const settingsRequest = useRef(0);
  const load = useCallback(() => {
    if (app.offline) return;
    const request = ++settingsRequest.current;
    void call("settings", {}, null)
      .then((value) => {
        if (request === settingsRequest.current && saves.current.pending === 0) {
          show(value ?? undefined);
        }
      })
      .catch((error: unknown) => {
        if (!app.connection.offline) console.warn("Could not load settings", error);
      });
  }, [show, app.offline, app.connection]);

  useEffect(() => {
    load();
  }, [load]);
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
  const saveSetting = (
    next: ClientSettings,
    request: () => Promise<ClientSettings | null>,
  ): void => {
    show(next);
    const state = saves.current;
    state.pending += 1;
    state.queue = state.queue.then(async () => {
      const saved = await request().then(
        (value) => value ?? undefined,
        () => undefined,
      );
      ++settingsRequest.current;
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
    if (!("ownWriting" in current)) return;
    const ownWriting = change(current.ownWriting);
    saveSetting({ ...current, ownWriting }, () => call("setOwnWriting", {}, { ownWriting }));
  };
  const changeBudget = (change: (current: BudgetSettings) => BudgetSettings): void => {
    const current = shown.current;
    if (current === undefined) {
      return;
    }
    let budget = change(current.budget);
    if (!("ownWriting" in current) && current.budget.mode === "high" && budget.mode === "low") {
      budget = { ...budget, lowBudget: { ...budget.lowBudget, importScan: true } };
    }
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
  const addWriting = async (kind: "files" | "folders"): Promise<void> => {
    const paths = kind === "files" ? await shell.chooseFiles() : await shell.chooseFolder();
    if (paths.length > 0) {
      changeOwnWriting((current) => [...new Set([...current, ...paths])]);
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
  const windows = shell.usesWindowsChrome;
  const tabs: SettingsTab[] = app.offline
    ? ["general"]
    : ["general", "models", "memory", "safety", "insights"];
  if (windows) tabs.splice(1, 0, "phones");
  const compact = useCompactLayout();
  const typography = resolveTypography(app.preferences, shell);
  const fontKey = windows ? "windowsFont" : shell.usesAndroidChrome ? "androidFont" : "font";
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
      <DialogContent
        size="xl"
        hideDefaultClose={!!iosSection}
        data-settings-section={iosSection}
        closeLabel={t("action.close")}
        className="h-[min(680px,85dvh)] max-[560px]:h-[min(740px,88dvh)] gap-4 sm:gap-5"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus({ preventScroll: true });
        }}
      >
        {iosSection ? (
          <header className="ios-settings-header">
            <button
              type="button"
              aria-label={t("settings.title")}
              onClick={() => {
                onOpenChange(false);
                shell.showIOSSettings();
              }}
            >
              <ChevronLeftIcon aria-hidden="true" />
            </button>
            <DialogTitle>{t(`settings.tab.${iosSection}`)}</DialogTitle>
            <button
              type="button"
              aria-label={t("action.close")}
              onClick={() => {
                onOpenChange(false);
              }}
            >
              <CheckIcon aria-hidden="true" />
            </button>
          </header>
        ) : (
          <div className="grid gap-3.5">
            <DialogTitle>{t("settings.title")}</DialogTitle>
            <div className={compact && !windows ? "" : "overflow-x-auto pb-0.5"}>
              {app.offline ? (
                <p className="m-0 text-sm text-ink2">{t("connection.localSettings")}</p>
              ) : (
                <ResponsiveTabBar
                  ariaLabel={t("settings.tabs")}
                  value={tab}
                  onValueChange={setTab}
                  options={tabs.map((value) => {
                    const label =
                      windows && value === "models"
                        ? t("settings.tab.windowsModels")
                        : t(`settings.tab.${value}`);
                    return { value, label, selectLabel: label };
                  })}
                />
              )}
            </div>
          </div>
        )}

        <div
          ref={tabpanelRef}
          role="tabpanel"
          className={cn("grid gap-5 max-[560px]:gap-6", tab === "phones" && "auto-rows-max")}
        >
          {windows && tab === "phones" && open && <PhoneSettings />}
          {tab === "general" && (
            <>
              {shell.isMobileClient && (
                <section className="grid gap-2">
                  <div className="settings-group">
                    <div className="settings-row">
                      <span className="grid gap-1">
                        <span className="text-[13.5px] font-medium text-ink">
                          {t("settings.computers")}
                        </span>
                        <span className="text-[12px] leading-relaxed text-ink2">
                          {t("settings.computers.description")}
                        </span>
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 shrink-0 rounded-full px-3.5"
                        onClick={() => {
                          onOpenChange(false);
                          shell.showComputers();
                        }}
                      >
                        {t("settings.computers.manage")}
                      </Button>
                    </div>
                  </div>
                </section>
              )}
              <section className="grid gap-2">
                <div className="settings-group">
                  <div className="settings-row">
                    <span className="text-[13px] font-medium text-ink">
                      {t("settings.language")}
                    </span>
                    <PreferenceChoice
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

              <section className="grid gap-3">
                <h3 className="m-0 px-1 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
                  {t("reader.theme")}
                </h3>
                <div
                  role="radiogroup"
                  aria-label={t("reader.theme")}
                  className="grid grid-cols-4 gap-2.5 max-[420px]:grid-cols-2"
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
                          "color-swatch flex min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-[14px] px-3 py-3 text-[13px] font-medium transition-[transform,box-shadow,filter] duration-130 ease-[var(--ease-out)] hover:brightness-[0.98] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                          selected
                            ? "font-semibold shadow-[inset_0_0_0_2px_var(--accent)] hover:brightness-100"
                            : "hover:shadow-xs",
                        )}
                        style={{
                          backgroundColor: swatch.bg,
                          color: swatch.ink,
                          border: selected
                            ? "1px solid var(--accent)"
                            : `1px solid ${swatch.border}`,
                        }}
                        onClick={() => {
                          if (!selected) app.setPreferences({ theme: swatch.value });
                        }}
                      >
                        {selected && <CheckIcon className="size-3.5 shrink-0" />}
                        <span className="truncate">{t(`theme.${swatch.value}`)}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="settings-group">
                  <div className="p-4 max-[350px]:p-3.5">
                    <AccentColorPicker
                      preferences={app.preferences}
                      onChange={(accent) => {
                        app.setPreferences({ accent });
                      }}
                    />
                  </div>
                  <div className="border-t border-line p-4 max-[350px]:p-3.5">
                    <AgentColorPicker
                      preferences={app.preferences}
                      onChange={(agentColor) => {
                        app.setPreferences({ agentColor });
                      }}
                    />
                  </div>
                </div>
              </section>

              <section className="grid gap-3">
                <div className="flex items-center justify-between px-1">
                  <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
                    {t("appearance.typography")}
                  </h3>
                  {!typographyDefault && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 rounded-full px-2.5 text-[12px]"
                      onClick={() => {
                        app.setPreferences(DEFAULT_TYPOGRAPHY_PREFERENCES);
                      }}
                    >
                      <RotateCcwIcon className="size-3" aria-hidden="true" />
                      <span>{t("appearance.resetTypography")}</span>
                    </Button>
                  )}
                </div>
                <div className="settings-group typography-settings">
                  <div className={cn("settings-row", (!compact || windows) && "flex-wrap")}>
                    <span className="text-[13px] font-medium text-ink">{t("appearance.font")}</span>
                    {compact && !windows ? (
                      <PreferenceSelect
                        ariaLabel={t("appearance.font")}
                        value={typography.fontFamily}
                        onValueChange={(fontFamily) => {
                          app.setPreferences({ fontFamily });
                        }}
                        options={FONT_FAMILIES.map((family) => ({
                          value: family,
                          label: t(`appearance.${fontKey}.${family}`),
                        }))}
                      />
                    ) : (
                      <div
                        role="radiogroup"
                        aria-label={t("appearance.font")}
                        className="grid max-w-full grid-cols-5 gap-1.5 max-[460px]:w-full max-[460px]:grid-cols-3"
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
                                "flex min-w-0 cursor-pointer flex-col items-center gap-0.5 rounded-[10px] border px-2 py-1.5 transition-[transform,background-color,border-color,color] duration-130 ease-[var(--ease-out)] active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent sm:min-w-[60px]",
                                selected
                                  ? "border-accent bg-accent-tint/70 text-ink active:scale-100"
                                  : windows
                                    ? "border-line bg-paper/70 text-ink2 hover:border-line-strong hover:bg-paper hover:text-ink"
                                    : "border-line bg-surface text-ink2 hover:border-line-strong hover:text-ink",
                              )}
                              onClick={() => {
                                if (!selected) app.setPreferences({ fontFamily: family });
                              }}
                            >
                              <span
                                className="text-[15px] leading-tight"
                                style={{
                                  fontFamily: fontStacksFor(shell)[family],
                                }}
                              >
                                {t("appearance.fontPreview")}
                              </span>
                              <span className="max-w-full truncate text-[11px] font-medium">
                                {t(`appearance.${fontKey}.${family}`)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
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
                    <PreferenceChoice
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
                    <PreferenceChoice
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
                    <PreferenceChoice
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
                    <PreferenceChoice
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
                    <PreferenceChoice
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

              <section className="grid gap-3">
                <h3 className="m-0 px-1 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
                  {t(windows ? "library.title" : "settings.library")}
                </h3>
                <div className="settings-group">
                  <div className="settings-row">
                    <span className="text-[13px] font-medium text-ink">{t("library.layout")}</span>
                    <PreferenceChoice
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
                    <PreferenceChoice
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
                    <PreferenceChoice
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
                  {settings &&
                    "library" in settings &&
                    (windows ? (
                      <WindowsLibraryLocation path={settings.library} />
                    ) : (
                      <div className="settings-row">
                        <p className="m-0 font-mono text-xs break-all text-ink2">
                          {settings.library}
                        </p>
                      </div>
                    ))}
                </div>
              </section>
            </>
          )}

          {tab === "models" && <AgentSettings app={app} />}

          {tab === "memory" && open && <MemorySettings data={memory} />}

          {tab === "safety" && (
            <>
              <section className="grid gap-3">
                <div className="grid gap-1 px-1">
                  <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
                    {t("settings.budget")}
                  </h3>
                  <p id="budget-mode-description" className="m-0 text-xs leading-relaxed text-ink2">
                    {t("settings.budget.description")}
                  </p>
                </div>
                <div className="settings-group">
                  <div className="settings-row">
                    {(windows || compact) && (
                      <span className="text-[13px] font-medium text-ink">
                        {t("settings.budget")}
                      </span>
                    )}
                    <PreferenceChoice
                      fullWidth={!windows && !compact}
                      ariaLabel={t("settings.budget")}
                      ariaDescribedBy="budget-mode-description"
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
                  {settings && (
                    <div className="settings-row">
                      <span className="grid gap-0.5 text-xs">
                        <span className="font-medium text-ink">{t("assist.enabled")}</span>
                        <span className="text-ink2">{t("assist.description")}</span>
                      </span>
                      <Switch
                        aria-label={t("assist.enabled")}
                        checked={settings.budget.proactive !== false}
                        onCheckedChange={(proactive) => {
                          changeBudget((current) => ({ ...current, proactive }));
                        }}
                      />
                    </div>
                  )}
                  {settings?.budget.mode === "low" && (
                    <>
                      {(["markers", "prepared"] as const).map((key) => (
                        <div key={key} className="settings-row">
                          <span className="text-xs font-medium text-ink">{t(`assist.${key}`)}</span>
                          <Switch
                            aria-label={t(`assist.${key}`)}
                            disabled={settings.budget.proactive === false}
                            checked={settings.budget.lowBudget[key] ?? key === "markers"}
                            onCheckedChange={(value) => {
                              changeBudget((current) => ({
                                ...current,
                                lowBudget: { ...current.lowBudget, [key]: value },
                              }));
                            }}
                          />
                        </div>
                      ))}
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
                          disabled={
                            !("ownWriting" in settings) && settings.budget.lowBudget.importScan
                          }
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
                      <div className="grid grid-cols-[minmax(0,1fr)_minmax(7rem,54%)] items-center gap-3 sm:flex sm:flex-wrap sm:justify-between">
                        <span className="text-[13px] font-medium text-ink">
                          {t("settings.budget.tokenTier")}
                        </span>
                        <PreferenceChoice
                          ariaLabel={t("settings.budget.tokenTier")}
                          ariaDescribedBy="settings-token-budget-description"
                          className="max-sm:w-full"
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

              {settings && "ownWriting" in settings && (
                <>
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
                            <span className="font-medium text-ink">
                              {t(`settings.gate.${kind}`)}
                            </span>
                            <span className="text-ink2">
                              {t(`settings.gate.${kind}.consequence`)}
                            </span>
                          </span>
                          <Switch
                            aria-label={t(`settings.gate.${kind}`)}

                            checked={settings.gate[kind]}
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
                      <p className="m-0 text-xs text-ink2">
                        {t("settings.ownWriting.description")}
                      </p>
                    </div>
                    <div className="settings-group">
                      {settings.ownWriting.length === 0 && (
                        <div className="settings-row">
                          <p className="m-0 text-xs text-ink3">{t("settings.ownWriting.none")}</p>
                        </div>
                      )}
                      {settings.ownWriting.map((path) => (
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
                              changeOwnWriting((current) =>
                                current.filter((entry) => entry !== path),
                              );
                            }}
                          >
                            <XIcon className="size-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                    {shell.canChooseFiles ? (
                      <div className="flex flex-wrap gap-2">
                        {windows && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="rounded-full"
                            onClick={() => void addWriting("files")}
                          >
                            <FilePlusIcon className="size-3.5" />
                            {actionLabel(t("settings.ownWriting.addFile"), windows)}
                          </Button>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          className="rounded-full"
                          onClick={() => void addWriting("folders")}
                        >
                          <FolderPlusIcon className="size-3.5" />
                          {actionLabel(t("settings.ownWriting.add"), windows)}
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
            </>
          )}

          {tab === "insights" && open && <MeasurementSettings data={measurement} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}
