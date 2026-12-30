/** The links to the neighbouring files at the end of a file of a set, in the scrolling view. */

import type { OutlineChapter } from "@margent/protocol";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useT } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";

export function FileNavigation({
  previous,
  next,
  width,
  titleOf,
  onOpen,
}: {
  previous: OutlineChapter | undefined;
  next: OutlineChapter | undefined;
  /** The width of the text in pixels. */
  width: number;
  titleOf: (chapterId: string) => string;
  onOpen: (chapterId: string) => void;
}) {
  const t = useT();
  const link = (chapter: OutlineChapter, direction: "previous" | "next") => {
    const back = direction === "previous";
    const Icon = back ? ChevronLeftIcon : ChevronRightIcon;
    const icon = (
      <Icon
        className={cn(
          "size-4 shrink-0 text-ink3 transition-transform group-hover:text-ink",
          back ? "group-hover:-translate-x-0.5" : "group-hover:translate-x-0.5",
        )}
        aria-hidden="true"
      />
    );
    return (
      <button
        type="button"
        className={cn(
          "group flex min-w-0 cursor-pointer items-center gap-2.5 rounded-[12px] px-3 py-2.5 transition-colors hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
          back ? "text-left" : "justify-end text-right",
        )}
        onClick={() => {
          onOpen(chapter.id);
        }}
      >
        {back && icon}
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] font-medium text-ink3">
            {t(back ? "reader.previousFile" : "reader.nextFile")}
          </span>
          <span className="block truncate text-[13.5px] font-medium text-ink">
            {titleOf(chapter.id)}
          </span>
          {chapter.path !== undefined && (
            <span className="block truncate text-[11.5px] text-ink3">{chapter.path}</span>
          )}
        </span>
        {!back && icon}
      </button>
    );
  };
  return (
    <nav
      aria-label={t("reader.fileNavigation")}
      className="mx-auto mt-14 grid w-full grid-cols-1 gap-3 border-t border-line pt-6 sm:grid-cols-2"
      style={{ maxWidth: `${String(width)}px` }}
    >
      {previous !== undefined ? (
        link(previous, "previous")
      ) : (
        <div className="hidden sm:block" aria-hidden="true" />
      )}
      {next !== undefined && link(next, "next")}
    </nav>
  );
}
