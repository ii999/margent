import type { OutlineChapter } from "@interleaf/protocol";
import { SearchIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { GlassInset, GlassSurface } from "../components/ui/glass.js";
import { useT } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";

/**
 * Floating Liquid Glass table-of-contents popover replacing the fixed 240px left sidebar.
 * Provides instant chapter and heading filtering without shifting the reading page.
 */
export function IndexPopover({
  open,
  chapters,
  current,
  onSelect,
  onClose,
}: {
  readonly open: boolean;
  readonly chapters: readonly OutlineChapter[];
  readonly current: string | undefined;
  readonly onSelect: (chapterId: string, blockId?: string) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    inputRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (containerRef.current?.contains(target)) return;
      if (target.closest(`button[aria-label="${CSS.escape(t("reader.contents"))}"]`) !== null) {
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, onClose, t]);

  const trimmed = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    return chapters
      .map((chapter, index) => {
        const title = chapter.title || t("reader.untitledChapter", { number: index + 1 });
        const headings = chapter.headings.filter((heading) => heading.level <= 3);
        const shown = headings[0]?.text === chapter.title ? headings.slice(1) : headings;
        if (trimmed === "") {
          return { chapter, title, headings: shown, forceExpand: false };
        }
        const chapterMatches = title.toLowerCase().includes(trimmed);
        const matchingHeadings = shown.filter((heading) =>
          heading.text.toLowerCase().includes(trimmed),
        );
        if (!chapterMatches && matchingHeadings.length === 0) return null;
        return {
          chapter,
          title,
          headings: chapterMatches ? shown : matchingHeadings,
          forceExpand: matchingHeadings.length > 0,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }, [chapters, trimmed, t]);

  if (!open) return null;

  return (
    <div
      ref={containerRef}
      className="fixed top-[56px] left-3.5 z-40 w-[min(324px,calc(100vw-28px))]"
    >
      <GlassSurface radius={20} className="block w-full p-2.5">
        <nav aria-label={t("reader.contents")} className="flex w-full flex-col gap-2">
          <div className="flex items-center justify-between px-1.5 pt-0.5">
            <h2 className="m-0 text-[11px] font-semibold tracking-wider text-ink3 uppercase">
              {t("reader.contents")}
            </h2>
            <span className="text-[11px] text-ink3 tabular-nums">{chapters.length}</span>
          </div>

          <GlassInset className="flex items-center gap-1.5 rounded-full px-2.5 py-1.5">
            <SearchIcon className="size-3.5 shrink-0 text-ink3" aria-hidden="true" />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              placeholder={t("reader.contentsFilter")}
              aria-label={t("reader.contentsFilter")}
              className="w-full min-w-0 border-0 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-ink3"
            />
            {query !== "" && (
              <button
                type="button"
                aria-label={t("action.close")}
                className="flex size-4 items-center justify-center rounded-full text-ink3 hover:text-ink"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
              >
                <XIcon className="size-3" />
              </button>
            )}
          </GlassInset>

          <div className="max-h-[min(62vh,460px)] overflow-y-auto overscroll-contain rounded-[12px] bg-surface/92 p-1.5 shadow-[inset_0_0_0_1px_var(--line)]">
            {filtered.length === 0 ? (
              <p className="m-0 px-2.5 py-4 text-center text-[12.5px] text-ink3">
                {t("reader.contentsEmpty")}
              </p>
            ) : (
              <ol className="m-0 list-none p-0">
                {filtered.map(({ chapter, title, headings, forceExpand }) => {
                  const isCurrent = chapter.id === current;
                  return (
                    <li key={chapter.id}>
                      <button
                        type="button"
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-2 rounded-[9px] px-2.5 py-1.5 text-left text-[13px] leading-snug text-ink2 transition-colors hover:bg-ink/6 hover:text-ink",
                          isCurrent && "bg-agent-tint/70 font-semibold text-ink",
                        )}
                        onClick={() => {
                          onSelect(chapter.id);
                          onClose();
                        }}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            isCurrent ? "bg-agent" : "bg-transparent",
                          )}
                        />
                        <span className="min-w-0 flex-1 truncate">{title}</span>
                      </button>
                      {(isCurrent || forceExpand) && headings.length > 0 && (
                        <ol className="m-0 mb-1 list-none p-0">
                          {headings.map((heading) => (
                            <li key={heading.blockId}>
                              <button
                                type="button"
                                className="block w-full cursor-pointer truncate rounded-[8px] py-1 pr-2.5 text-left text-[12px] text-ink2 transition-colors hover:bg-ink/6 hover:text-ink"
                                style={{
                                  paddingLeft: `${String(18 + (heading.level - 1) * 10)}px`,
                                }}
                                title={heading.text}
                                onClick={() => {
                                  onSelect(chapter.id, heading.blockId);
                                  onClose();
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
            )}
          </div>
        </nav>
      </GlassSurface>
    </div>
  );
}
