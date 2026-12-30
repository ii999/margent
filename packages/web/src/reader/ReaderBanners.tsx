/** What the reader has to know about the document or the connection, above the text. */

import type { ReactNode } from "react";
import type { ConnectionState } from "../connection.js";
import { ConnectionNotice } from "../ConnectionNotice.js";
import { Button } from "../components/ui/button.js";
import { GlassPill } from "../components/ui/glass.js";
import { useT } from "../i18n/i18n.js";
import type { LayerSession } from "../layer-session.js";
import { cn } from "../lib/utils.js";
import { shell } from "../shell.js";

export function ReaderBanners({
  version,
  notice,
  onDismissNotice,
  failedChapters,
  titleOf,
  onRetryChapter,
  connection,
  layerError,
}: {
  /** The bar of an earlier version, or the notice of a new one. */
  version: ReactNode;
  notice: string | undefined;
  onDismissNotice: () => void;
  failedChapters: ReadonlySet<string>;
  titleOf: (chapterId: string) => string;
  onRetryChapter: (chapterId: string) => void;
  /** The state to report, absent where the shell reports it. */
  connection: ConnectionState | undefined;
  layerError: LayerSession["error"];
}) {
  const t = useT();
  if (
    !version &&
    notice === undefined &&
    failedChapters.size === 0 &&
    (connection === undefined || connection === "connected") &&
    layerError === undefined
  )
    return null;
  return (
    <div
      className={cn(
        "relative z-20 grid shrink-0 gap-2 px-4 pb-1.5",
        shell.usesWindowsChrome ? "pt-3" : "pt-[60px]",
      )}
    >
      {version}
      {notice !== undefined && (
        <GlassPill className="mx-auto max-w-[min(740px,100%)] px-3.5 py-1.5">
          <div role="status" className="flex w-full flex-wrap items-center gap-3 text-[13px]">
            <span className="min-w-0 flex-1 text-ink">{notice}</span>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 rounded-full px-2.5 text-[12px]"
              onClick={onDismissNotice}
            >
              {t("action.dismiss")}
            </Button>
          </div>
        </GlassPill>
      )}
      {[...failedChapters].map((id) => (
        <div key={id} className="mx-auto flex items-center gap-3 text-sm" role="alert">
          <span>{t("reader.chapterFailed", { chapter: titleOf(id) })}</span>
          <Button
            size="sm"
            onClick={() => {
              onRetryChapter(id);
            }}
          >
            {t("reader.retryChapter")}
          </Button>
        </div>
      ))}
      {connection !== undefined && <ConnectionNotice state={connection} />}
      {layerError !== undefined && (
        <p
          role="alert"
          className="mx-auto m-0 w-full max-w-[740px] rounded-[12px] border border-warn/25 bg-warn-tint px-4 py-2 text-[13px] text-warn"
        >
          {t(`patch.error.${layerError}`)}
        </p>
      )}
    </div>
  );
}
