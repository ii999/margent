/** The reports of work in progress. They lie over the document, so that they never move the text. */

import type { ReactNode } from "react";
import { Button } from "../components/ui/button.js";
import { GlassPill } from "../components/ui/glass.js";
import { useT } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";
import { OperationReport, RunningOperations } from "./AgentControls.js";
import type { OperationTracker } from "./operations.js";

export function ReaderStatus({
  abovePageFoot,
  loadingChapter,
  onRestoreDetails,
  planReport,
  tracker,
  versionId,
  readOnly,
  ruleNotice,
  onDismissRuleNotice,
}: {
  abovePageFoot: boolean;
  /** The title of the chapter that the reader waits for. */
  loadingChapter: string | undefined;
  /** Undoes the changes of detail in a read-only document, when there are any. */
  onRestoreDetails: (() => void) | undefined;
  planReport: ReactNode;
  tracker: OperationTracker;
  /** The version whose layer the window follows. */
  versionId: string | undefined;
  readOnly: boolean;
  ruleNotice: string | undefined;
  onDismissRuleNotice: () => void;
}) {
  const t = useT();
  const { report } = tracker;
  return (
    <div
      data-reader-status-stack=""
      className={cn(
        "pointer-events-none fixed left-1/2 z-30 grid w-max max-w-[min(640px,calc(100vw-32px))] -translate-x-1/2 justify-items-center gap-2",
        abovePageFoot ? "bottom-16" : "bottom-4",
      )}
    >
      {loadingChapter !== undefined && (
        <div
          role="status"
          className="w-max max-w-full rounded-lg border border-line bg-paper px-3 py-1.5 text-sm text-ink2"
        >
          {t("reader.loadingChapter", { chapter: loadingChapter })}
        </div>
      )}
      {onRestoreDetails && (
        <GlassPill interactive className="pointer-events-auto px-2 py-1">
          <Button size="sm" variant="ghost" onClick={onRestoreDetails}>
            {t("reading.restoreDetails")}
          </Button>
        </GlassPill>
      )}
      {!readOnly && planReport}
      {!readOnly && <RunningOperations tracker={tracker} />}
      {ruleNotice !== undefined && (
        <div
          role="alert"
          className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-[16px] border border-warn/30 bg-warn-tint px-4 py-2 text-[13px] text-warn shadow-[var(--shadow)]"
        >
          <span className="min-w-0 flex-1">{ruleNotice}</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 rounded-full"
            onClick={onDismissRuleNotice}
          >
            {t("action.dismiss")}
          </Button>
        </div>
      )}
      {report !== undefined && (
        <OperationReport
          report={report}
          onRetry={
            !readOnly &&
            report.kind === "noCredential" &&
            report.options.request.versionId === versionId
              ? () => {
                  void tracker.start(report.options);
                }
              : undefined
          }
          onDismiss={() => {
            tracker.dismissReport();
          }}
        />
      )}
    </div>
  );
}
