import type { MeasurementReport, Period, Share, UsageSummary } from "@interleaf/protocol";
import { DownloadIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { call } from "../api.js";
import type { AppContext } from "../App.js";
import { Button } from "../components/ui/button.js";
import { Input } from "../components/ui/input.js";
import { useT, type MessageKey, type Translator } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";
import { shell } from "../shell.js";

const DAY_MS = 24 * 60 * 60 * 1000;

type PeriodChoice = "week" | "month" | "all" | "dates";

/** The switch of the shell's update check. */
export function UpdateSettings({ app }: { app: AppContext }) {
  const t = useT();
  return (
    <section className="grid gap-2">
      <h3 className="m-0 text-[13px] font-semibold">{t("settings.updates")}</h3>
      <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-line px-2.5 py-2">
        <input
          type="checkbox"
          role="switch"
          aria-label={t("settings.updates.check")}
          className="mt-0.5 accent-ink"
          checked={app.preferences.updateCheck ?? true}
          onChange={(event) => {
            app.setPreferences({ updateCheck: event.target.checked });
          }}
        />
        <span className="grid gap-0.5 text-xs">
          <span className="font-medium text-ink">{t("settings.updates.check")}</span>
          <span className="text-ink2">{t("settings.updates.description")}</span>
        </span>
      </label>
    </section>
  );
}

/** The measurement report and the usage summary over one period that the reader chooses. */
export function MeasurementSettings() {
  const t = useT();
  const [choice, setChoice] = useState<PeriodChoice>("month");
  const [dates, setDates] = useState({ from: "", to: "" });
  // The choice names the period; a relative period is measured up to the time it is read.
  const key = `${choice}/${dates.from}/${dates.to}`;
  const [report, setReport] = useState<{ key: string; value?: MeasurementReport; failed?: true }>();
  const [usage, setUsage] = useState<{ key: string; value?: UsageSummary; failed?: true }>();
  const [exported, setExported] = useState<"saved" | "failed">();

  useEffect(() => {
    const period = periodOf(choice, { from: dates.from, to: dates.to });
    if (period === undefined) return;
    let current = true;
    const requested = `${choice}/${dates.from}/${dates.to}`;
    call("measurementReport", {}, period).then(
      (value) => {
        if (current)
          setReport(value === null ? { key: requested, failed: true } : { key: requested, value });
      },
      () => {
        if (current) setReport({ key: requested, failed: true });
      },
    );
    call("usageSummary", {}, period).then(
      (value) => {
        if (current)
          setUsage(value === null ? { key: requested, failed: true } : { key: requested, value });
      },
      () => {
        if (current) setUsage({ key: requested, failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [choice, dates.from, dates.to]);

  const exportReport = async (): Promise<void> => {
    const period = periodOf(choice, dates);
    if (period === undefined) return;
    setExported(undefined);
    try {
      const file = await call("measurementExport", {}, period);
      if (file === null) throw new Error("The service sent no export.");
      const day = new Date(file.exportedAt).toISOString().slice(0, 10);
      const saved = await shell.saveFile(
        `interleaf-measurements-${day}.json`,
        `${JSON.stringify(file, null, 2)}\n`,
      );
      if (saved) setExported("saved");
    } catch (error) {
      console.error("Could not export the measurements", error);
      setExported("failed");
    }
  };

  const shownReport = report?.key === key ? report : undefined;
  const shownUsage = usage?.key === key ? usage : undefined;
  return (
    <>
      <section className="grid gap-2">
        <h3 className="m-0 text-[13px] font-semibold">{t("settings.measurement")}</h3>
        <p className="m-0 text-xs text-ink2">{t("settings.measurement.description")}</p>
        <div
          className="flex flex-wrap gap-1.5"
          role="radiogroup"
          aria-label={t("settings.measurement.period")}
        >
          {(["week", "month", "all", "dates"] as const).map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={choice === option}
              className={cn(
                "h-7 rounded-md border border-line px-2.5 text-[13px]",
                choice === option ? "border-ink bg-ink text-paper" : "bg-surface hover:border-ink3",
              )}
              onClick={() => {
                setChoice(option);
              }}
            >
              {t(`settings.measurement.period.${option}`)}
            </button>
          ))}
        </div>
        {choice === "dates" && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1.5">
              {t("settings.measurement.from")}
              <Input
                type="date"
                className="h-7 w-40"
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
                className="h-7 w-40"
                value={dates.to}
                onChange={(event) => {
                  setDates((current) => ({ ...current, to: event.target.value }));
                }}
              />
            </label>
          </div>
        )}
        {shownReport?.failed === true && (
          <p className="m-0 text-xs text-warn">{t("settings.measurement.failed")}</p>
        )}
        {shownReport?.value !== undefined && <Report report={shownReport.value} />}
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={periodOf(choice, dates) === undefined}
            onClick={() => void exportReport()}
          >
            <DownloadIcon />
            {t("settings.measurement.export")}
          </Button>
          {exported !== undefined && (
            <span
              role="status"
              className={cn("text-xs", exported === "failed" ? "text-warn" : "text-ink2")}
            >
              {t(
                exported === "saved"
                  ? "settings.measurement.exported"
                  : "settings.measurement.exportFailed",
              )}
            </span>
          )}
        </div>
      </section>
      <section className="grid gap-2">
        <h3 className="m-0 text-[13px] font-semibold">{t("settings.usage")}</h3>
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
    <div className="grid gap-1.5 text-xs">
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
      <table className="w-full border-collapse">
        <tbody>
          {rows.map(([label, share]) => (
            <tr key={label} className="border-t border-line">
              <th scope="row" className="py-1.5 pr-2 text-left font-normal text-ink">
                {t(label)}
              </th>
              <td className="py-1.5 pr-2 text-right whitespace-nowrap tabular-nums">
                {share.of === 0
                  ? t("settings.measurement.noData")
                  : t("settings.measurement.share", {
                      count: share.count,
                      of: share.of,
                      percent: percent(share.count / share.of, t),
                    })}
              </td>
              <td className="py-1.5 text-right whitespace-nowrap text-ink2">
                {t(
                  share.bound === "atLeast"
                    ? "settings.measurement.atLeast"
                    : "settings.measurement.atMost",
                  { percent: percent(share.threshold, t) },
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="m-0 text-ink2">{t("settings.measurement.listings", accuracy.listings)}</p>
    </div>
  );
}

function Usage({ summary }: { summary: UsageSummary }) {
  const t = useT();
  if (summary.total.calls === 0) {
    return <p className="m-0 text-xs text-ink3">{t("settings.usage.none")}</p>;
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
    <tr key={key} className="border-t border-line">
      <th scope="row" className="max-w-0 truncate py-1.5 pr-2 text-left font-normal" title={label}>
        {label}
      </th>
      <td className="py-1.5 pr-2 text-right whitespace-nowrap tabular-nums">
        {t.plural("settings.usage.calls", totals.calls)}
      </td>
      <td className="py-1.5 pr-2 text-right whitespace-nowrap tabular-nums">
        {t("settings.usage.tokens", {
          input: tokens.format(totals.input),
          output: tokens.format(totals.output),
        })}
      </td>
      <td className="py-1.5 text-right whitespace-nowrap tabular-nums">
        {money.format(totals.cost)}
      </td>
    </tr>
  );
  return (
    <div className="grid gap-2 text-xs">
      <p className="m-0 text-ink2">
        {t("settings.usage.total", {
          calls: summary.total.calls,
          cost: money.format(summary.total.cost),
        })}
      </p>
      <table
        className="w-full table-fixed border-collapse"
        aria-label={t("settings.usage.byOperation")}
      >
        <caption className="pb-1 text-left font-medium">{t("settings.usage.byOperation")}</caption>
        <tbody>
          {summary.byOperation.map((entry) =>
            row(entry.operation, operationLabel(entry.operation, t), entry),
          )}
        </tbody>
      </table>
      <table
        className="w-full table-fixed border-collapse"
        aria-label={t("settings.usage.bySource")}
      >
        <caption className="pb-1 text-left font-medium">{t("settings.usage.bySource")}</caption>
        <tbody>
          {summary.bySource.map((entry) =>
            row(entry.sourceId, entry.title ?? t("settings.usage.removed"), entry),
          )}
        </tbody>
      </table>
    </div>
  );
}

const ACTIONS = new Set([
  "meaning",
  "background",
  "example",
  "paraphrase",
  "derivation",
  "symbols",
  "walkthrough",
  "translation",
  "failureAnalysis",
  "character",
]);
const OPERATIONS = new Set(["conversation", "compaction", "rule", "review", "scan", "session"]);

function operationLabel(operation: string, t: Translator): string {
  if (ACTIONS.has(operation)) return t(`agent.action.${operation}` as MessageKey);
  if (OPERATIONS.has(operation)) return t(`settings.usage.operation.${operation}` as MessageKey);
  return t("settings.usage.operation.unknown");
}

function percent(share: number, t: Translator): string {
  return new Intl.NumberFormat(t.language, { style: "percent", maximumFractionDigits: 0 }).format(
    share,
  );
}

/** The period of a choice; undefined while the chosen dates are incomplete or reversed. */
function periodOf(choice: PeriodChoice, dates: { from: string; to: string }): Period | undefined {
  const now = Date.now();
  if (choice === "week") return { from: now - 7 * DAY_MS, to: null };
  if (choice === "month") return { from: now - 28 * DAY_MS, to: null };
  if (choice === "all") return { from: null, to: null };
  const from = localDay(dates.from);
  const to = localDay(dates.to, 1);
  if (from === undefined || to === undefined || to <= from) return undefined;
  // The second date is included: the period ends at the start of the next day.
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
