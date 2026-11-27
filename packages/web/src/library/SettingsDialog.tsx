import type { BudgetSettings, GateSettings, Settings } from "@interleaf/protocol";
import { FolderPlusIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import { call } from "../api.js";
import type { AppContext } from "../App.js";
import { Button } from "../components/ui/button.js";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog.js";
import { Input } from "../components/ui/input.js";
import { LANGUAGES, useT } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";
import { shell, type Language } from "../shell.js";
import { AgentSettings } from "./AgentSettings.js";
import { MeasurementSettings, UpdateSettings } from "./MeasurementSettings.js";
import { MemorySettings } from "./MemorySettings.js";

const LANGUAGE_NAMES: Readonly<Record<Language, string>> = {
  en: "English",
  "zh-Hans": "简体中文",
};

export function SettingsDialog({
  app,
  open,
  onOpenChange,
}: {
  app: AppContext;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const [settings, setSettings] = useState<Settings | undefined>();
  const [typedPath, setTypedPath] = useState("");
  // The settings as last shown, which each change to the own-writing list starts from, and the
  // saves of that list, which are sent one at a time so the service stores the last of them.
  const shown = useRef<Settings | undefined>(undefined);
  const saves = useRef({ pending: 0, queue: Promise.resolve() });

  const show = useCallback((value: Settings | undefined) => {
    shown.current = value;
    setSettings(value);
  }, []);
  const load = useCallback(() => {
    void call("settings", {}, null).then((value) => {
      // While saves are pending, the service may report a list that a later save replaces.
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
        // After a failed save, the setting shown is the one the service kept.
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
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("action.close")} className="gap-5">
        <DialogTitle>{t("settings.title")}</DialogTitle>

        <section className="grid gap-2">
          <h3 className="m-0 text-[13px] font-semibold">{t("settings.language")}</h3>
          <div
            className="flex flex-wrap gap-1.5"
            role="radiogroup"
            aria-label={t("settings.language")}
          >
            {(["system", ...LANGUAGES] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={language === option}
                className={cn(
                  "h-7 rounded-md border border-line px-2.5 text-[13px]",
                  language === option
                    ? "border-ink bg-ink text-paper"
                    : "bg-surface hover:border-ink3",
                )}
                onClick={() => {
                  app.setPreferences({ language: option });
                }}
              >
                {option === "system" ? t("settings.language.system") : LANGUAGE_NAMES[option]}
              </button>
            ))}
          </div>
        </section>

        <AgentSettings app={app} open={open} />
        {open && <MemorySettings connection={app.connection} />}

        <section className="grid gap-2">
          <h3 className="m-0 text-[13px] font-semibold">{t("settings.budget")}</h3>
          <p className="m-0 text-xs text-ink2">{t("settings.budget.description")}</p>
          <div
            className="flex flex-wrap gap-1.5"
            role="radiogroup"
            aria-label={t("settings.budget")}
          >
            {(["high", "low"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={settings?.budget.mode === mode}
                disabled={settings === undefined}
                className={cn(
                  "h-7 rounded-md border border-line px-2.5 text-[13px]",
                  settings?.budget.mode === mode
                    ? "border-ink bg-ink text-paper"
                    : "bg-surface hover:border-ink3",
                )}
                onClick={() => {
                  changeBudget((current) => ({ ...current, mode }));
                }}
              >
                {t(`settings.budget.${mode}`)}
              </button>
            ))}
          </div>
          {settings?.budget.mode === "low" && (
            <div className="grid gap-1.5">
              <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-line px-2.5 py-2">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t("settings.budget.importScan")}
                  className="mt-0.5 accent-ink"
                  checked={settings.budget.lowBudget.importScan}
                  onChange={(event) => {
                    const importScan = event.target.checked;
                    changeBudget((current) => ({
                      ...current,
                      lowBudget: { ...current.lowBudget, importScan },
                    }));
                  }}
                />
                <span className="grid gap-0.5 text-xs">
                  <span className="font-medium text-ink">{t("settings.budget.importScan")}</span>
                  <span className="text-ink2">{t("settings.budget.importScan.description")}</span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-line px-2.5 py-2">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t("settings.budget.rulesAhead")}
                  className="mt-0.5 accent-ink"
                  checked={settings.budget.lowBudget.rulesAhead}
                  onChange={(event) => {
                    const rulesAhead = event.target.checked;
                    changeBudget((current) => ({
                      ...current,
                      lowBudget: { ...current.lowBudget, rulesAhead },
                    }));
                  }}
                />
                <span className="grid gap-0.5 text-xs">
                  <span className="font-medium text-ink">{t("settings.budget.rulesAhead")}</span>
                  <span className="text-ink2">{t("settings.budget.rulesAhead.description")}</span>
                </span>
              </label>
            </div>
          )}
        </section>

        <section id="settings-gate" className="grid gap-2">
          <h3 className="m-0 text-[13px] font-semibold">{t("settings.gate")}</h3>
          <p className="m-0 text-xs text-ink2">{t("settings.gate.description")}</p>
          <div className="grid gap-1.5">
            {(["link", "image"] as const).map((kind) => (
              <label
                key={kind}
                className="flex cursor-pointer items-start gap-2.5 rounded-md border border-line px-2.5 py-2"
              >
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t(`settings.gate.${kind}`)}
                  className="mt-0.5 accent-ink"
                  disabled={settings === undefined}
                  checked={settings?.gate[kind] ?? true}
                  onChange={(event) => {
                    const enabled = event.target.checked;
                    changeGate((current) => ({ ...current, [kind]: enabled }));
                  }}
                />
                <span className="grid gap-0.5 text-xs">
                  <span className="font-medium text-ink">{t(`settings.gate.${kind}`)}</span>
                  <span className="text-ink2">{t(`settings.gate.${kind}.consequence`)}</span>
                </span>
              </label>
            ))}
          </div>
        </section>

        <section className="grid gap-2">
          <h3 className="m-0 text-[13px] font-semibold">{t("settings.ownWriting")}</h3>
          <p className="m-0 text-xs text-ink2">{t("settings.ownWriting.description")}</p>
          {settings?.ownWriting.length === 0 && (
            <p className="m-0 text-xs text-ink3">{t("settings.ownWriting.none")}</p>
          )}
          <ul className="m-0 grid list-none gap-1 p-0">
            {settings?.ownWriting.map((path) => (
              <li
                key={path}
                className="flex items-center gap-2 rounded-md border border-line px-2 py-1"
              >
                <span className="min-w-0 flex-1 truncate text-xs" title={path}>
                  {path}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6"
                  aria-label={t("settings.ownWriting.remove", { path })}
                  onClick={() => {
                    changeOwnWriting((current) => current.filter((entry) => entry !== path));
                  }}
                >
                  <XIcon />
                </Button>
              </li>
            ))}
          </ul>
          {shell.canChooseFiles ? (
            <div>
              <Button variant="outline" size="sm" onClick={() => void addFolders()}>
                <FolderPlusIcon />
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
              <Button type="submit" variant="outline" disabled={!typedPath.trim().startsWith("/")}>
                {t("settings.ownWriting.addPath")}
              </Button>
            </form>
          )}
        </section>

        {open && <MeasurementSettings />}
        <UpdateSettings app={app} />

        <section className="grid gap-1">
          <h3 className="m-0 text-[13px] font-semibold">{t("settings.library")}</h3>
          <p className="m-0 text-xs break-all text-ink2">{settings?.library}</p>
        </section>
      </DialogContent>
    </Dialog>
  );
}
