/**
 * The reader: a document in the scrolling view, with its table of contents.
 *
 * The view shows one chapter at a time. The passage at the top of the view is sent to the service
 * shortly after scrolling stops, when the reader leaves the document, and when the shell asks
 * before it quits or restarts the service, so that the document opens at the same passage again.
 */

import {
  assetPath,
  type DocumentResponse,
  type OutlineChapter,
  type SourcePosition,
} from "@interleaf/protocol";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ListIcon,
  MinusIcon,
  PaletteIcon,
  PlusIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "../api.js";
import {
  DEFAULT_TEXT_SIZE,
  MAX_TEXT_SIZE,
  MIN_TEXT_SIZE,
  navigate,
  TEXT_SIZES,
  type AppContext,
} from "../App.js";
import { ConnectionNotice } from "../ConnectionNotice.js";
import { Button } from "../components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.js";
import { useT } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";
import { shell, type Theme } from "../shell.js";
import type { RenderContext } from "../surface/render.js";
import { DocumentSurface, type ViewPosition } from "../surface/surface.js";
import { languageName } from "./languages.js";

/** How long after the last scroll the position is stored. */
const POSITION_DELAY_MS = 400;

type LoadState = "loading" | "ready" | "notFound" | "failed";

export function ReaderScreen({ app, sourceId }: { app: AppContext; sourceId: string }) {
  const t = useT();
  const [document_, setDocument] = useState<DocumentResponse | undefined>();
  const [state, setState] = useState<LoadState>("loading");
  const [chapterId, setChapterId] = useState<string | undefined>();
  const [tocOpen, setTocOpen] = useState(true);
  const containerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<DocumentSurface | undefined>(undefined);
  const pending = useRef<{ position: SourcePosition; timer: number } | undefined>(undefined);
  const versionRef = useRef<string | undefined>(undefined);
  const chapterRef = useRef<string | undefined>(undefined);
  const textSize = app.preferences.textSize ?? DEFAULT_TEXT_SIZE;

  const flushPosition = useCallback(async () => {
    const waiting = pending.current;
    const versionId = versionRef.current;
    if (waiting === undefined || versionId === undefined) {
      return;
    }
    window.clearTimeout(waiting.timer);
    pending.current = undefined;
    await call("setPosition", { sourceId }, { versionId, position: waiting.position }).catch(
      () => undefined,
    );
  }, [sourceId]);

  const reportPosition = useCallback(
    (position: ViewPosition) => {
      const current = chapterRef.current;
      if (current === undefined) {
        return;
      }
      if (pending.current !== undefined) {
        window.clearTimeout(pending.current.timer);
      }
      pending.current = {
        position: { chapterId: current, ...position },
        timer: window.setTimeout(() => void flushPosition(), POSITION_DELAY_MS),
      };
    },
    [flushPosition],
  );

  /** Loads a chapter into the surface and places the given position at the top. */
  const openChapter = useCallback(
    async (id: string, position?: ViewPosition, flash = false) => {
      const surface = surfaceRef.current;
      if (surface === undefined) {
        return;
      }
      if (chapterRef.current === id && surface.contains(position?.blockId ?? "")) {
        if (position !== undefined) {
          surface.scrollTo(position, { flash });
        }
        return;
      }
      const response = await call("chapter", { sourceId, chapterId: id }, null);
      if (response === null) {
        return;
      }
      versionRef.current = response.versionId;
      chapterRef.current = id;
      setChapterId(id);
      surface.show(
        response.chapter,
        renderContext(sourceId, response.versionId, document_?.source.language),
        surface.fontSize,
      );
      if (position !== undefined) {
        surface.scrollTo(position, { flash });
      } else {
        const top = surface.topPosition();
        if (top !== undefined) {
          reportPosition(top);
        }
      }
    },
    [sourceId, document_?.source.language, reportPosition],
  );

  const followLink = useCallback(
    async (blockId: string) => {
      const located = await call("locate", { sourceId, blockId }, null).catch(() => null);
      if (located !== null) {
        await openChapter(located.chapterId, { blockId, offset: 0 }, true);
      }
    },
    [sourceId, openChapter],
  );

  // The surface lives as long as the screen; its callbacks read the latest functions from refs.
  const callbacks = useRef({ reportPosition, followLink });
  callbacks.current = { reportPosition, followLink };
  useEffect(() => {
    const container = containerRef.current;
    const host = hostRef.current;
    if (container === null || host === null) {
      return;
    }
    const surface = new DocumentSurface({
      container,
      host,
      onPosition: (position) => {
        callbacks.current.reportPosition(position);
      },
      onNavigate: (blockId) => void callbacks.current.followLink(blockId),
      openExternal: (url) => {
        shell.openExternal(url);
      },
    });
    surfaceRef.current = surface;
    return () => {
      surface.destroy();
      surfaceRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    surfaceRef.current?.setFontSize(textSize);
  }, [textSize]);

  // Load the document and open it at the stored position.
  useEffect(() => {
    let cancelled = false;
    call("document", { sourceId }, null).then(
      (response) => {
        if (cancelled || response === null) {
          return;
        }
        setDocument(response);
        setState("ready");
        window.document.title = response.source.title;
      },
      (error: unknown) => {
        if (!cancelled) {
          setState(
            error instanceof Error && "status" in error && error.status === 404
              ? "notFound"
              : "failed",
          );
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [sourceId]);

  const opened = useRef(false);
  useEffect(() => {
    if (document_ === undefined || opened.current) {
      return;
    }
    opened.current = true;
    surfaceRef.current?.setFontSize(textSize);
    const position = document_.position;
    const first = document_.chapters[0];
    if (position !== undefined) {
      void openChapter(position.chapterId, { blockId: position.blockId, offset: position.offset });
    } else if (first !== undefined) {
      void openChapter(first.id);
    }
  }, [document_, openChapter, textSize]);

  // Store the position when the reader leaves the document or the page is hidden, and let the
  // shell ask for it before it quits.
  useEffect(() => {
    const onHidden = (): void => {
      if (window.document.visibilityState === "hidden") {
        void flushPosition();
      }
    };
    window.document.addEventListener("visibilitychange", onHidden);
    window.interleaf = { prepareToClose: flushPosition };
    return () => {
      window.document.removeEventListener("visibilitychange", onHidden);
      delete window.interleaf;
      void flushPosition();
    };
  }, [flushPosition]);

  const chapters = document_?.chapters ?? [];
  const index = chapters.findIndex((chapter) => chapter.id === chapterId);
  const previous = index > 0 ? chapters[index - 1] : undefined;
  const next = index >= 0 ? chapters[index + 1] : undefined;

  const stepTextSize = (direction: 1 | -1): void => {
    const sizes: readonly number[] = TEXT_SIZES;
    const current = sizes.indexOf(textSize);
    const target =
      sizes[Math.min(sizes.length - 1, Math.max(0, (current === -1 ? 2 : current) + direction))];
    if (target !== undefined) {
      app.setPreferences({ textSize: target });
    }
  };

  return (
    <div className="grid h-full grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)]">
      <header className="col-span-2 flex h-12 min-w-0 items-center gap-1.5 border-b border-line bg-chrome px-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            navigate({ screen: "library" });
          }}
        >
          <ChevronLeftIcon />
          {t("library.title")}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("reader.contents")}
          title={t("reader.contents")}
          aria-pressed={tocOpen}
          onClick={() => {
            setTocOpen((open) => !open);
          }}
        >
          <ListIcon />
        </Button>
        <p className="m-0 min-w-0 flex-1 truncate text-center text-[13px]">
          {document_?.source.title}
          {document_ !== undefined && document_.source.authors.length > 0 && (
            <span className="ml-1.5 text-ink2">{document_.source.authors.join(", ")}</span>
          )}
        </p>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("reader.smallerText")}
          title={t("reader.smallerText")}
          disabled={textSize <= MIN_TEXT_SIZE}
          onClick={() => {
            stepTextSize(-1);
          }}
        >
          <MinusIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("reader.largerText")}
          title={t("reader.largerText")}
          disabled={textSize >= MAX_TEXT_SIZE}
          onClick={() => {
            stepTextSize(1);
          }}
        >
          <PlusIcon />
        </Button>
        <ThemeMenu
          theme={app.preferences.theme ?? "light"}
          onChange={(theme) => {
            app.setPreferences({ theme });
          }}
        />
      </header>
      <div className="col-span-2">
        <ConnectionNotice state={app.connectionState} />
      </div>

      {tocOpen ? (
        <nav
          aria-label={t("reader.contents")}
          className="w-60 overflow-y-auto border-r border-line bg-chrome px-2.5 py-3.5 text-[13px]"
        >
          <h2 className="mx-2 mt-1 mb-2 text-[11px] font-semibold tracking-wide text-ink3">
            {t("reader.contents")}
          </h2>
          <TableOfContents
            chapters={chapters}
            current={chapterId}
            onSelect={(chapter, blockId) =>
              void openChapter(
                chapter,
                blockId === undefined ? undefined : { blockId, offset: 0 },
                blockId !== undefined,
              )
            }
          />
        </nav>
      ) : (
        <div />
      )}

      <div ref={containerRef} className="relative min-h-0 overflow-y-auto">
        {state === "notFound" && (
          <p className="mt-16 text-center text-ink2">{t("reader.notFound")}</p>
        )}
        {state === "failed" && (
          <p className="mt-16 text-center text-warn">{t("reader.loadFailed")}</p>
        )}
        <div className="px-11 pt-11">
          <div ref={hostRef} />
        </div>
        {state === "ready" && (
          <div className="mx-auto flex max-w-[680px] justify-between gap-4 px-11 pt-6 pb-40">
            {previous !== undefined ? (
              <Button variant="outline" onClick={() => void openChapter(previous.id)}>
                <ChevronLeftIcon />
                <span className="max-w-60 truncate">
                  {previous.title || t("reader.previousChapter")}
                </span>
              </Button>
            ) : (
              <span />
            )}
            {next !== undefined && (
              <Button variant="outline" onClick={() => void openChapter(next.id)}>
                <span className="max-w-60 truncate">{next.title || t("reader.nextChapter")}</span>
                <ChevronRightIcon />
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function renderContext(
  sourceId: string,
  versionId: string,
  language: string | undefined,
): RenderContext {
  return {
    assetUrl: (name) => assetPath(sourceId, versionId, name),
    languageLabel: languageName,
    ...(language === undefined ? {} : { language }),
  };
}

function TableOfContents({
  chapters,
  current,
  onSelect,
}: {
  chapters: readonly OutlineChapter[];
  current: string | undefined;
  onSelect: (chapterId: string, blockId?: string) => void;
}) {
  const t = useT();
  return (
    <ol className="m-0 list-none p-0">
      {chapters.map((chapter, index) => {
        const headings = chapter.headings.filter((heading) => heading.level <= 3);
        // A chapter whose first heading repeats its title shows the title once.
        const shown = headings[0]?.text === chapter.title ? headings.slice(1) : headings;
        return (
          <li key={chapter.id}>
            <button
              type="button"
              className={cn(
                "block w-full cursor-pointer rounded-md px-2 py-1.5 text-left leading-snug text-ink2 hover:bg-ink/6",
                chapter.id === current && "bg-ink/8 font-semibold text-ink",
              )}
              onClick={() => {
                onSelect(chapter.id);
              }}
            >
              {chapter.title || t("reader.untitledChapter", { number: index + 1 })}
            </button>
            {chapter.id === current && shown.length > 0 && (
              <ol className="m-0 mb-1 list-none p-0">
                {shown.map((heading) => (
                  <li key={heading.blockId}>
                    <button
                      type="button"
                      className="block w-full cursor-pointer truncate rounded-md py-1 pr-2 text-left text-xs text-ink2 hover:bg-ink/6"
                      style={{ paddingLeft: `${String(8 + (heading.level - 1) * 10)}px` }}
                      title={heading.text}
                      onClick={() => {
                        onSelect(chapter.id, heading.blockId);
                      }}
                    >
                      {heading.text}
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function ThemeMenu({ theme, onChange }: { theme: Theme; onChange: (theme: Theme) => void }) {
  const t = useT();
  const themes: readonly Theme[] = ["light", "sepia", "dark"];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("reader.theme")}
          title={t("reader.theme")}
        >
          <PaletteIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {themes.map((option) => (
          <DropdownMenuItem
            key={option}
            onSelect={() => {
              onChange(option);
            }}
            className={cn(option === theme && "font-semibold")}
          >
            {t(`theme.${option}`)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
