/** The controls that turn pages in the page view, and the page number between them. */

import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { Button } from "../components/ui/button.js";
import { GlassPill } from "../components/ui/glass.js";
import { useT, type Translator } from "../i18n/i18n.js";
import { shell } from "../shell.js";
import type { PageReport } from "../surface/surface.js";

export function pageLabel(t: Translator, page: PageReport): string {
  return page.span === 2
    ? t("reader.spreadOf", { number: page.number, end: page.number + 1, count: page.count })
    : t("reader.pageOf", { number: page.number, count: page.count });
}

/** The page edges preserve text selections across turns. */
export function PageControls({
  page,
  hasPrevious,
  hasNext,
  onTurn,
  onEdge,
}: {
  onEdge: () => void;
  page: PageReport | undefined;
  hasPrevious: boolean;
  hasNext: boolean;
  onTurn: (direction: 1 | -1) => void;
}) {
  const t = useT();
  const atDocumentStart = page?.first === true && !hasPrevious;
  const atDocumentEnd = page?.last === true && !hasNext;
  // Pressing an edge keeps the selection, so that it can be extended on the next page.
  const keep = (event: ReactPointerEvent): void => {
    event.preventDefault();
  };
  return (
    <>
      <button
        type="button"
        className="page-edge left-0"
        aria-label={t("reader.previousPage")}
        disabled={atDocumentStart}
        tabIndex={-1}
        onPointerDown={keep}
        onClick={() => {
          onEdge();
          onTurn(-1);
        }}
      />
      <button
        type="button"
        className="page-edge right-0"
        aria-label={t("reader.nextPage")}
        disabled={atDocumentEnd}
        tabIndex={-1}
        onPointerDown={keep}
        onClick={() => {
          onEdge();
          onTurn(1);
        }}
      />
      {!shell.usesWindowsChrome && !shell.usesIOSChrome && (
        <div className="page-foot">
          <div className="page-foot-pill" data-page-foot-pill="">
            <GlassPill className="gap-1 px-1.5 py-1">
              <Button
                variant="ghost"
                size="icon"
                className="size-7 rounded-full text-ink"
                aria-label={t("reader.previousPage")}
                title={t("reader.previousPage")}
                disabled={atDocumentStart}
                onPointerDown={keep}
                onClick={() => {
                  onTurn(-1);
                }}
              >
                <ChevronLeftIcon className="size-3.5" />
              </Button>
              <p
                className="m-0 min-w-36 px-1 text-center text-xs text-ink2 tabular-nums"
                aria-live="polite"
              >
                {page === undefined ? "" : pageLabel(t, page)}
              </p>
              <Button
                variant="ghost"
                size="icon"
                className="size-7 rounded-full text-ink"
                aria-label={t("reader.nextPage")}
                title={t("reader.nextPage")}
                disabled={atDocumentEnd}
                data-last={String(page?.last ?? false)}
                onPointerDown={keep}
                onClick={() => {
                  onTurn(1);
                }}
              >
                <ChevronRightIcon className="size-3.5" />
              </Button>
            </GlassPill>
          </div>
        </div>
      )}
    </>
  );
}
