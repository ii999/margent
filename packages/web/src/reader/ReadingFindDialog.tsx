import type { ReadingSearchHit } from "@margent/protocol";
import { XIcon } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { readingLibrary } from "../reading-library.js";
import { Button } from "../components/ui/button.js";
import { Input } from "../components/ui/input.js";
import { PopoverScrollArea } from "../components/ui/popover-scroll.js";
import type { Connection } from "../connection.js";
import { useT } from "../i18n/i18n.js";

interface Scope {
  readonly sourceId?: string;
  readonly versionId?: string;
}

export function ReadingFindDialog({
  connection,
  scope,
  input,
  initialQuery,
  onQuery,
  onClose,
  onChoose,
}: {
  connection: Connection;
  scope: Scope;
  input: RefObject<HTMLInputElement | null>;
  initialQuery: string;
  onQuery: (value: string) => void;
  onClose: () => void;
  onChoose: (hit: ReadingSearchHit) => void;
}) {
  const t = useT();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState(initialQuery);
  const [revision, setRevision] = useState(0);
  useEffect(
    () =>
      connection.onMessage((message) => {
        if (
          message.type === "hello" ||
          message.type === "libraryChanged" ||
          ((message.type === "sourceRemoved" ||
            message.type === "sourceUpdated" ||
            message.type === "layerTransaction") &&
            (scope.sourceId === undefined || scope.sourceId === message.sourceId))
        ) {
          setRevision((current) => current + 1);
        }
      }),
    [connection, scope.sourceId],
  );
  const results = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = dialog.current;
    if (!panel) return;
    if (typeof panel.showPopover === "function") panel.showPopover();
    else panel.show();
    input.current?.focus();
    input.current?.select();
  }, [input]);

  const needle = query.trim();
  return (
    <dialog
      ref={dialog}
      popover="auto"
      aria-labelledby={titleId}
      className="margent-find-dialog fixed inset-auto top-[max(3.75rem,calc(var(--safe-area-top)+3.5rem))] right-[max(1rem,calc(var(--safe-area-right)+1rem))] z-50 m-0 max-h-[min(72dvh,calc(100dvh-var(--safe-area-top)-var(--safe-area-bottom)-5rem),560px)] overflow-hidden rounded-[20px] border border-line-strong bg-surface p-0 text-ink shadow-[var(--shadow)] max-sm:left-[max(1rem,calc(var(--safe-area-left)+1rem))] max-sm:w-auto sm:w-[min(430px,calc(100vw-24px))] [&:is(:popover-open,[open])]:flex [&:is(:popover-open,[open])]:flex-col"
      onToggle={(event) => {
        if (event.newState === "closed") onClose();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          const rows = results.current?.querySelectorAll<HTMLButtonElement>("li button");
          if (!rows) return;
          const current = Array.from(rows).findIndex((row) => row === event.target);
          if (current < 0) return;
          event.preventDefault();
          if (event.key === "ArrowUp" && current === 0) input.current?.focus();
          else rows[current + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="find-dialog-header z-10 grid shrink-0 gap-2.5 border-b border-line bg-surface px-4 py-3.5">
        <div className="flex items-center justify-between">
          <h2 id={titleId} className="m-0 text-sm font-semibold">
            {t(connection.offline ? "find.cached" : scope.sourceId ? "find.book" : "find.library")}
          </h2>
          <Button
            variant="ghost"
            size="icon"
            className="relative size-7 after:absolute after:-inset-1.5 after:content-['']"
            aria-label={t("action.close")}
            onClick={onClose}
          >
            <XIcon />
          </Button>
        </div>
        <Input
          ref={input}
          type="search"
          aria-label={t("find.query")}
          placeholder={t("find.query")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            onQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            const first = results.current?.querySelector<HTMLButtonElement>("li button");
            if (!first) return;
            if (event.key === "Enter" || event.key === "ArrowDown") {
              event.preventDefault();
              if (event.key === "Enter") first.click();
              else first.focus();
            }
          }}
        />
      </div>
      <PopoverScrollArea
        className="flex min-h-0 flex-1 flex-col"
        viewportClassName="min-h-0 flex-1"
      >
        <div ref={results}>
          {needle !== "" && (
            <FindResults
              key={JSON.stringify([needle, revision, connection.offline])}
              scope={scope}
              query={needle}
              onChoose={onChoose}
            />
          )}
        </div>
      </PopoverScrollArea>
    </dialog>
  );
}

function FindResults({
  scope: { sourceId, versionId },
  query,
  onChoose,
}: {
  scope: Scope;
  query: string;
  onChoose: (hit: ReadingSearchHit) => void;
}) {
  const t = useT();
  const [hits, setHits] = useState<ReadingSearchHit[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [request, setRequest] = useState({ offset: 0 });
  const [status, setStatus] = useState<"pending" | "ready" | "failed">("pending");
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const page = await readingLibrary.search(
          {
            query,
            offset: request.offset,
            limit: 30,
            ...(sourceId === undefined ? {} : { sourceId }),
            ...(versionId === undefined ? {} : { versionId }),
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (!page) throw new Error("The reading search returned no response.");
        setHits((previous) =>
          request.offset === 0 ? page.results : [...previous, ...page.results],
        );
        setNextOffset(page.nextOffset);
        setStatus("ready");
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error("Could not find matching passages", error);
        setStatus("failed");
      }
    };
    const timer = window.setTimeout(() => void load(), request.offset === 0 ? 160 : 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, sourceId, versionId, request]);

  const fetchPage = (offset: number) => {
    setStatus("pending");
    setRequest({ offset });
  };
  return (
    <>
      {hits.length > 0 && (
        <ul className="m-0 list-none divide-y divide-line p-0">
          {hits.map((hit, index) => (
            <li key={index}>
              <button
                type="button"
                className="block w-full px-4 py-2.5 text-left hover:bg-chrome focus-visible:bg-chrome"
                onClick={() => {
                  onChoose(hit);
                }}
              >
                <span className="flex flex-wrap gap-x-2 text-xs text-ink2 [overflow-wrap:anywhere]">
                  <strong>{t(`find.kind.${hit.kind}`)}</strong>
                  {sourceId === undefined && <span>{hit.sourceTitle}</span>}
                  {hit.chapterTitle &&
                    (sourceId !== undefined || hit.chapterTitle !== hit.sourceTitle) && (
                      <span>{hit.chapterTitle}</span>
                    )}
                </span>
                <span className="mt-1 block text-[13px] leading-relaxed break-words">
                  {hit.before}
                  <mark className="rounded-sm bg-accent/20 text-ink">{hit.match}</mark>
                  {hit.after}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="px-4 py-2 text-xs text-ink2" role="status">
        {status === "pending"
          ? t("find.searching")
          : status === "failed"
            ? t("find.failed")
            : hits.length === 0
              ? t("find.none")
              : t.plural("find.results", hits.length)}
      </div>
      {(status === "failed" || (status === "ready" && nextOffset !== null)) && (
        <Button
          size="sm"
          variant="outline"
          className="mx-4 mb-3"
          onClick={() => {
            fetchPage(status === "failed" ? request.offset : (nextOffset ?? 0));
          }}
        >
          {t(status === "failed" ? "find.retry" : "find.more")}
        </Button>
      )}
    </>
  );
}
