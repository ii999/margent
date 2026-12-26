import {
  LANDING_FORMS,
  type MeasurementReport,
  type Period,
  type Share,
  type UsageSummary,
} from "@margent/protocol";
import { DownloadIcon } from "lucide-react";
import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { call } from "../api.js";
import type { AppContext } from "../App.js";
import { Button } from "../components/ui/button.js";
import { Input } from "../components/ui/input.js";
import { PreferenceChoice } from "../components/ui/preference-select.js";
import { Switch } from "../components/ui/switch.js";
import { actionLabel, useT, type MessageKey, type Translator } from "../i18n/i18n.js";
import { useCompactLayout } from "../lib/compact.js";
import { cn } from "../lib/utils.js";
import { shell } from "../shell.js";

const DAY_MS = 24 * 60 * 60 * 1000;

type PeriodChoice = "week" | "month" | "all" | "dates";
interface DateRange {
  readonly from: string;
  readonly to: string;
}
interface LoadedValue<T> {
  readonly value?: T;
  readonly failed?: true;
}

export interface MeasurementData {
  readonly choice: PeriodChoice;
  readonly setChoice: Dispatch<SetStateAction<PeriodChoice>>;
  readonly dates: DateRange;
  readonly setDates: Dispatch<SetStateAction<DateRange>>;
  readonly hasPeriod: boolean;
  readonly shownReport: LoadedValue<MeasurementReport> | undefined;
  readonly shownUsage: LoadedValue<UsageSummary> | undefined;
}

/**
 * Prefetches and caches the Insights measurement report and usage summary while Settings is open,
 * committing both endpoints together and keeping the previous period visible during refreshes.
 */
export function useMeasurementData(open: boolean): MeasurementData {
  const [choice, setChoice] = useState<PeriodChoice>("month");
  const [dates, setDates] = useState<DateRange>({ from: "", to: "" });
  const [result, setResult] = useState<{
    readonly report: LoadedValue<MeasurementReport>;
    readonly usage: LoadedValue<UsageSummary>;
  }>();

  useEffect(() => {
    if (!open) return;
    const period = periodOf(choice, { from: dates.from, to: dates.to });
    if (period === undefined) return;
    let current = true;
    void Promise.allSettled([
      call("measurementReport", {}, period),
      call("usageSummary", {}, period),
    ]).then(([reportOutcome, usageOutcome]) => {
      if (!current) return;
      const report: LoadedValue<MeasurementReport> =
        reportOutcome.status === "fulfilled" && reportOutcome.value !== null
          ? { value: reportOutcome.value }
          : { failed: true };
      const usage: LoadedValue<UsageSummary> =
        usageOutcome.status === "fulfilled" && usageOutcome.value !== null
          ? { value: usageOutcome.value }
          : { failed: true };
      setResult({ report, usage });
    });
    return () => {
      current = false;
    };
  }, [open, choice, dates.from, dates.to]);

  const hasPeriod = hasValidPeriod(choice, dates);
  return {
    choice,
    setChoice,
    dates,
    setDates,
    hasPeriod,
    shownReport: hasPeriod ? result?.report : undefined,
    shownUsage: hasPeriod ? result?.usage : undefined,
  };
}

/** The switch of the shell's update check. */
export function UpdateSettings({ app }: { app: AppContext }) {
  const t = useT();
  return (
    <section className="grid gap-2">
      <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
        {t("settings.updates")}
      </h3>
      <div className="settings-group">
        <div className="settings-row">
          <span className="grid gap-0.5 text-xs">
            <span className="font-medium text-ink">{t("settings.updates.check")}</span>
            <span className="text-ink2">{t("settings.updates.description")}</span>
          </span>
          <Switch
            aria-label={t("settings.updates.check")}
            checked={app.preferences.updateCheck ?? true}
            onCheckedChange={(updateCheck) => {
              app.setPreferences({ updateCheck });
            }}
          />
        </div>
      </div>
    </section>
  );
}

/** The measurement report and the usage summary over one period that the reader chooses. */
export function MeasurementSettings({ data }: { readonly data: MeasurementData }) {
  const t = useT();
  const { choice, setChoice, dates, setDates, hasPeriod, shownReport, shownUsage } = data;
  const [exported, setExported] = useState<"saved" | "failed">();

  const exportReport = async (): Promise<void> => {
    const period = periodOf(choice, dates);
    if (period === undefined) return;
    setExported(undefined);
    try {
      const file = await call("measurementExport", {}, period);
      if (file === null) throw new Error("The service sent no export.");
      const day = new Date(file.exportedAt).toISOString().slice(0, 10);
      const saved = await shell.saveFile(
        `margent-measurements-${day}.json`,
        `${JSON.stringify(file, null, 2)}\n`,
      );
      if (saved) setExported("saved");
    } catch (error) {
      console.error("Could not export the measurements", error);
      setExported("failed");
    }
  };

  const windows = shell.usesWindowsChrome;
  const compact = useCompactLayout();
  return (
    <>
      <section className="grid min-w-0 gap-3">
        <div className="grid gap-0.5">
          <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
            {t("settings.measurement")}
          </h3>
          <p className="m-0 text-xs text-ink2">{t("settings.measurement.description")}</p>
        </div>

        {windows || compact ? (
          <div className="settings-group">
            <div className="settings-row">
              <span className="text-[13px] font-medium text-ink">
                {t("settings.measurement.period")}
              </span>
              <PreferenceChoice
                ariaLabel={t("settings.measurement.period")}
                value={choice}
                onValueChange={setChoice}
                options={(["week", "month", "all", "dates"] as const).map((option) => ({
                  value: option,
                  label: t(`settings.measurement.period.${option}`),
                }))}
              />
            </div>
            {choice === "dates" && (
              <div className="settings-row flex-wrap">
                <label className="flex min-w-0 flex-1 basis-44 items-center justify-between gap-2 text-xs font-medium text-ink2">
                  <span className="shrink-0">{t("settings.measurement.from")}</span>
                  <Input
                    type="date"
                    className="h-8 min-w-0 flex-1 sm:w-38 sm:flex-none"
                    value={dates.from}
                    onChange={(event) => {
                      setDates((current) => ({ ...current, from: event.target.value }));
                    }}
                  />
                </label>
                <label className="flex min-w-0 flex-1 basis-44 items-center justify-between gap-2 text-xs font-medium text-ink2">
                  <span className="shrink-0">{t("settings.measurement.to")}</span>
                  <Input
                    type="date"
                    className="h-8 min-w-0 flex-1 sm:w-38 sm:flex-none"
                    value={dates.to}
                    onChange={(event) => {
                      setDates((current) => ({ ...current, to: event.target.value }));
                    }}
                  />
                </label>
              </div>
            )}
            <div className="settings-row">
              <span className="text-[13px] font-medium text-ink">
                {actionLabel(t("settings.measurement.export"), true)}
              </span>
              <div className="flex items-center gap-2">
                {exported !== undefined && (
                  <span
                    role="status"
                    className={cn("text-xs", exported === "failed" ? "text-warn" : "text-accent")}
                  >
                    {t(
                      exported === "saved"
                        ? "settings.measurement.exported"
                        : "settings.measurement.exportFailed",
                    )}
                  </span>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  disabled={!hasPeriod}
                  onClick={() => void exportReport()}
                >
                  <DownloadIcon className="size-3.5" />
                  {actionLabel(t("settings.measurement.export"), windows)}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <PreferenceChoice
                ariaLabel={t("settings.measurement.period")}
                value={choice}
                onValueChange={setChoice}
                options={(["week", "month", "all", "dates"] as const).map((option) => ({
                  value: option,
                  label: t(`settings.measurement.period.${option}`),
                }))}
              />
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  disabled={!hasPeriod}
                  onClick={() => void exportReport()}
                >
                  <DownloadIcon className="size-3.5" />
                  {t("settings.measurement.export")}
                </Button>
                {exported !== undefined && (
                  <span
                    role="status"
                    className={cn("text-xs", exported === "failed" ? "text-warn" : "text-accent")}
                  >
                    {t(
                      exported === "saved"
                        ? "settings.measurement.exported"
                        : "settings.measurement.exportFailed",
                    )}
                  </span>
                )}
              </div>
            </div>

            {choice === "dates" && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label className="flex items-center gap-1.5">
                  {t("settings.measurement.from")}
                  <Input
                    type="date"
                    className="h-8 w-40"
                    value={dates.from}
                    onChange={(event) => {
                      setDates((current) => ({ ...current, from: event.target.value }));
                    }}
                  />
                </label>
                <label className="flex items-center gap-1.5">
                  {t("settings.measurement.to")}
                  <Input
                    type="date"
                    className="h-8 w-40"
                    value={dates.to}
                    onChange={(event) => {
                      setDates((current) => ({ ...current, to: event.target.value }));
                    }}
                  />
                </label>
              </div>
            )}
          </>
        )}

        {shownReport?.failed === true && (
          <p className="m-0 text-xs text-warn">{t("settings.measurement.failed")}</p>
        )}
        {shownReport?.value !== undefined && <Report report={shownReport.value} />}
      </section>

      <section className="grid min-w-0 gap-2.5">
        <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
          {t("settings.usage")}
        </h3>
        {shownUsage?.failed === true && (
          <p className="m-0 text-xs text-warn">{t("settings.usage.failed")}</p>
        )}
        {shownUsage?.value !== undefined && <Usage summary={shownUsage.value} />}
      </section>
    </>
  );
}

function Report({ report }: { report: MeasurementReport }) {
  const t = useT();
  const { sessions, willingness, reuse, accuracy, pace, started } = report;
  const rows: readonly [MessageKey, Share][] = [
    ["settings.measurement.sessionsWithStart", willingness.sessionsWithStart],
    ["settings.measurement.patchesKept", willingness.patchesKept],
    ["settings.measurement.displayedAgain", reuse.displayedAgain],
    ["settings.measurement.opened", reuse.opened],
    ["settings.measurement.inspected", accuracy.inspected],
    ["settings.measurement.ready", pace.ready],
  ];
  return (
    <div className="settings-panel grid min-w-0 gap-2.5 rounded-[13px] border border-line bg-paper p-3.5 text-xs">
      <p className="m-0 text-ink2">
        {sessions.count === 0
          ? t("settings.measurement.noSessions")
          : t.plural("settings.measurement.sessions", sessions.count, {
              long: sessions.long,
              minutes: Math.round((sessions.medianLength ?? 0) / 60_000),
            })}{" "}
        {t("settings.measurement.started", {
          operations: started.operations,
          conversations: started.conversations,
          rules: started.rules,
        })}
      </p>
      <div className="insights-table-wrap overflow-x-auto">
        <table role="table" className="measurement-share-table w-full border-collapse">
          <tbody role="rowgroup">
            {rows.map(([label, share]) => {
              const ratio = share.of > 0 ? share.count / share.of : undefined;
              const met =
                ratio !== undefined &&
                (share.bound === "atLeast" ? ratio >= share.threshold : ratio <= share.threshold);
              return (
                <tr key={label} role="row" className="border-t border-line">
                  <th
                    scope="row"
                    role="rowheader"
                    className="py-2 pr-3 text-left font-normal text-ink"
                  >
                    <div>{t(label)}</div>
                    {ratio !== undefined && (
                      <div
                        aria-hidden="true"
                        className="relative mt-1.5 h-1.5 w-full max-w-[220px] overflow-hidden rounded-full bg-chrome"
                      >
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${String(Math.min(100, Math.round(ratio * 100)))}%`,
                            backgroundColor: met ? "var(--accent-line)" : "var(--reader-line)",
                          }}
                        />
                        <span
                          className="absolute inset-y-0 w-[1.5px] bg-ink2/60"
                          style={{ left: `${String(Math.round(share.threshold * 100))}%` }}
                        />
                      </div>
                    )}
                  </th>
                  <td
                    role="cell"
                    className="py-2 pr-3 text-right align-top whitespace-nowrap tabular-nums"
                  >
                    {share.of === 0
                      ? t("settings.measurement.noData")
                      : t("settings.measurement.share", {
                          count: share.count,
                          of: share.of,
                          percent: percent(share.count / share.of, t),
                        })}
                  </td>
                  <td role="cell" className="py-2 text-right align-top whitespace-nowrap text-ink2">
                    {t(
                      share.bound === "atLeast"
                        ? "settings.measurement.atLeast"
                        : "settings.measurement.atMost",
                      { percent: percent(share.threshold, t) },
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="m-0 border-t border-line pt-2 text-ink2 tabular-nums">
        {t("settings.measurement.listings", accuracy.listings)}
      </p>
    </div>
  );
}

function Usage({ summary }: { summary: UsageSummary }) {
  const t = useT();
  if (summary.total.calls === 0) {
    return (
      <p className="settings-panel m-0 rounded-[13px] border border-line bg-paper px-4 py-5 text-center text-xs text-ink3">
        {t("settings.usage.none")}
      </p>
    );
  }
  const money = new Intl.NumberFormat(t.language, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 4,
  });
  const tokens = new Intl.NumberFormat(t.language);
  const row = (
    key: string,
    label: string,
    totals: { calls: number; input: number; output: number; cost: number },
  ) => (
    <tr key={key} role="row" className="border-t border-line">
      <th
        scope="row"
        role="rowheader"
        className="w-full max-w-0 truncate py-2 pr-3 text-left font-normal"
        title={label}
      >
        {label}
      </th>
      <td role="cell" className="w-px py-2 pr-3 text-right whitespace-nowrap tabular-nums">
        {t.plural("settings.usage.calls", totals.calls)}
      </td>
      <td
        role="cell"
        className="w-px py-2 pr-3 text-right whitespace-nowrap text-ink2 tabular-nums"
      >
        {t("settings.usage.tokens", {
          input: tokens.format(totals.input),
          output: tokens.format(totals.output),
        })}
      </td>
      <td role="cell" className="w-px py-2 text-right font-medium whitespace-nowrap tabular-nums">
        {money.format(totals.cost)}
      </td>
    </tr>
  );
  return (
    <div className="settings-panel grid min-w-0 gap-3 rounded-[13px] border border-line bg-paper p-3.5 text-xs">
      <p className="m-0 font-medium text-ink tabular-nums">
        {t.plural("settings.usage.total", summary.total.calls, {
          cost: money.format(summary.total.cost),
        })}
      </p>
      {summary.incompleteVoice && (
        <p className="m-0 text-xs leading-relaxed text-warn">
          {t("settings.usage.incompleteVoice")}
        </p>
      )}
      <div className="insights-table-wrap overflow-x-auto">
        <table
          role="table"
          className="usage-breakdown-table w-full border-collapse"
          aria-label={t("settings.usage.byOperation")}
        >
          <caption className="pb-1.5 text-left text-[11px] font-semibold tracking-wide text-ink2 uppercase">
            {t("settings.usage.byOperation")}
          </caption>
          <tbody role="rowgroup">
            {summary.byOperation.map((entry) =>
              row(entry.operation, operationLabel(entry.operation, t), entry),
            )}
          </tbody>
        </table>
      </div>
      <div className="insights-table-wrap overflow-x-auto">
        <table
          role="table"
          className="usage-breakdown-table w-full border-collapse"
          aria-label={t("settings.usage.bySource")}
        >
          <caption className="pb-1.5 text-left text-[11px] font-semibold tracking-wide text-ink2 uppercase">
            {t("settings.usage.bySource")}
          </caption>
          <tbody role="rowgroup">
            {summary.bySource.map((entry) =>
              row(entry.sourceId, entry.title ?? t("settings.usage.removed"), entry),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const OPERATIONS = new Set([
  "summary",
  "expanded",
  "guide",
  "trace",
  "argument",
  "overview",
  "practice",
  "restate",
  "assist",
  "conversation",
  "compaction",
  "rule",
  "review",
  "scan",
  "session",
  "voice",
]);

function operationLabel(operation: string, t: Translator): string {
  if (Object.hasOwn(LANDING_FORMS, operation)) return t(`agent.action.${operation}` as MessageKey);
  if (OPERATIONS.has(operation)) return t(`settings.usage.operation.${operation}` as MessageKey);
  return t("settings.usage.operation.unknown");
}

function percent(share: number, t: Translator): string {
  return new Intl.NumberFormat(t.language, { style: "percent", maximumFractionDigits: 0 }).format(
    share,
  );
}

/** Whether a period choice currently resolves to a valid range. */
function hasValidPeriod(choice: PeriodChoice, dates: DateRange): boolean {
  if (choice !== "dates") return true;
  const from = localDay(dates.from);
  const to = localDay(dates.to, 1);
  return from !== undefined && to !== undefined && to > from;
}

/** The period of a choice; undefined while the chosen dates are incomplete or reversed. */
function periodOf(choice: PeriodChoice, dates: DateRange): Period | undefined {
  const now = Date.now();
  if (choice === "week") return { from: now - 7 * DAY_MS, to: null };
  if (choice === "month") return { from: now - 28 * DAY_MS, to: null };
  if (choice === "all") return { from: null, to: null };
  const from = localDay(dates.from);
  const to = localDay(dates.to, 1);
  if (from === undefined || to === undefined || to <= from) return undefined;
  return { from, to };
}

/**
 * The start of a local day given as YYYY-MM-DD, or of the day `after` days later, counted in
 * calendar days, so that a day of 23 or 25 hours ends at the next midnight.
 */
function localDay(value: string, after = 0): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return undefined;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + after).getTime();
}
