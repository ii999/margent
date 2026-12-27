import type { OutlineChapter } from "@margent/protocol";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "../components/ui/button.js";
import { BottomSheetGlass, GlassInset, GlassSurface } from "../components/ui/glass.js";
import { PopoverScrollArea } from "../components/ui/popover-scroll.js";
import { useT } from "../i18n/i18n.js";
import { useCompactLayout } from "../lib/compact.js";
import { cn } from "../lib/utils.js";
import {
  buildOutlineTree,
  defaultExpandedFolders,
  type OutlineFileNode,
  type OutlineFolderNode,
  type OutlineTreeNode,
} from "./outline-tree.js";

/**
 * Floating Liquid Glass table-of-contents / file-tree popover replacing the fixed left sidebar.
 * For Markdown folders with subdirectories, groups files into collapsible folder nodes while
 * keeping non-active files' headings collapsed until selected or matched by search.
 */
export function IndexPopover({
  open,
  anchor = "left",
  isFileSet = false,
  chapters,
  current,
  onSelect,
  onClose,
}: {
  readonly open: boolean;
  readonly anchor?: "left" | "center";
  readonly isFileSet?: boolean;
  readonly chapters: readonly OutlineChapter[];
  readonly current: string | undefined;
  readonly onSelect: (chapterId: string, blockId?: string) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const compact = useCompactLayout();
  const [query, setQuery] = useState("");
  const [expandedFolders, setExpandedFolders] = useState<ReadonlySet<string>>(() => new Set());
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeButtonRef = useRef<HTMLButtonElement>(null);

  const untitledTitle = useCallback(
    (index: number) =>
      chapters[index]?.imageStart
        ? t("reading.illustration")
        : t("reader.untitledChapter", { number: index + 1 }),
    [chapters, t],
  );

  const fullTree = useMemo(
    () => buildOutlineTree(chapters, current, "", untitledTitle),
    [chapters, current, untitledTitle],
  );

  const tree = useMemo(
    () =>
      query.trim() === "" ? fullTree : buildOutlineTree(chapters, current, query, untitledTitle),
    [chapters, current, query, untitledTitle, fullTree],
  );

  const isFiltering = query.trim() !== "";
  const fileMode = isFileSet || fullTree.hasPaths;

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    setExpandedFolders(defaultExpandedFolders(fullTree, chapters.length));
    if (!window.matchMedia("(pointer: coarse)").matches) {
      inputRef.current?.focus({ preventScroll: true });
    }
    const scrollFrame = requestAnimationFrame(() => {
      activeButtonRef.current?.scrollIntoView({ block: "nearest" });
    });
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
      if (target.closest("[data-toc-trigger]") !== null) return;
      if (target.closest(`button[aria-label="${CSS.escape(t("reader.contents"))}"]`) !== null) {
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      cancelAnimationFrame(scrollFrame);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, onClose, t, fullTree, chapters.length]);

  const toggleFolder = useCallback((folderPath: string) => {
    setExpandedFolders((previous) => {
      const next = new Set(previous);
      if (next.has(folderPath)) {
        next.delete(folderPath);
      } else {
        next.add(folderPath);
      }
      return next;
    });
  }, []);

  const allExpanded =
    fullTree.allFolderPaths.length > 0 &&
    fullTree.allFolderPaths.every((folderPath) => expandedFolders.has(folderPath));

  const toggleAllFolders = useCallback(() => {
    setExpandedFolders(allExpanded ? new Set() : new Set(fullTree.allFolderPaths));
  }, [allExpanded, fullTree.allFolderPaths]);

  if (!open) return null;

  const renderFile = (entry: OutlineFileNode, depth: number): ReactNode => {
    const isCurrent = entry.chapter.id === current;
    const indentPx = 10 + depth * 14;
    const showPathHint =
      entry.path !== undefined &&
      (isFiltering ||
        (!tree.hasFolders && entry.fileName !== undefined && entry.fileName !== entry.title));
    const pathHint = isFiltering ? entry.path : entry.fileName;

    return (
      <li key={entry.chapter.id}>
        {entry.chapter.group &&
          (isFiltering || chapters[entry.index - 1]?.group !== entry.chapter.group) && (
            <div className="mx-2 mt-3 mb-1 text-xs font-semibold text-ink2 [overflow-wrap:anywhere]">
              {entry.chapter.group}
            </div>
          )}
        <button
          ref={isCurrent ? activeButtonRef : undefined}
          type="button"
          title={entry.path ?? entry.title}
          aria-current={isCurrent ? "page" : undefined}
          className={cn(
            "flex w-full cursor-pointer items-center gap-2 rounded-[9px] pr-2.5 text-left text-[13px] leading-snug text-ink2 transition-colors hover:bg-ink/6 hover:text-ink",
            compact ? "py-2" : "py-1.5",
            isCurrent && "bg-accent-tint/70 font-semibold text-ink",
          )}
          style={{ paddingLeft: `${String(indentPx)}px` }}
          onClick={() => {
            onSelect(entry.chapter.id);
            onClose();
          }}
        >
          {fileMode ? (
            <FileTextIcon
              aria-hidden="true"
              className={cn("size-3.5 shrink-0", isCurrent ? "text-accent" : "text-ink3")}
            />
          ) : (
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                isCurrent ? "bg-accent" : "bg-transparent",
              )}
            />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate">{entry.title}</span>
            {showPathHint && pathHint !== undefined && (
              <span className="block truncate text-[11px] font-normal text-ink3">{pathHint}</span>
            )}
          </span>
          {fileMode && isCurrent && (
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent" />
          )}
        </button>
        {(isCurrent || entry.forceExpandHeadings) && entry.headings.length > 0 && (
          <ol className="m-0 mb-1 list-none p-0">
            {entry.headings.map((heading) => (
              <li key={heading.blockId}>
                <button
                  type="button"
                  className={cn(
                    "block w-full cursor-pointer truncate rounded-[8px] pr-2.5 text-left text-[12px] text-ink2 transition-colors hover:bg-ink/6 hover:text-ink",
                    compact ? "py-1.5" : "py-1",
                  )}
                  style={{
                    paddingLeft: `${String(indentPx + 14 + (heading.level - 1) * 10)}px`,
                  }}
                  title={heading.text}
                  onClick={() => {
                    onSelect(entry.chapter.id, heading.blockId);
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
  };

  const renderFolder = (folder: OutlineFolderNode, depth: number): ReactNode => {
    const isExpanded = isFiltering || expandedFolders.has(folder.path);
    const indentPx = 8 + depth * 14;
    return (
      <li key={`folder:${folder.path}`}>
        <button
          type="button"
          aria-expanded={isExpanded}
          title={folder.path}
          className={cn(
            "flex w-full cursor-pointer items-center gap-1.5 rounded-[9px] py-1.5 pr-2.5 text-left text-[12.5px] leading-snug font-medium text-ink2 transition-colors hover:bg-ink/6 hover:text-ink",
            folder.containsCurrent && !isExpanded && "text-ink",
          )}
          style={{ paddingLeft: `${String(indentPx)}px` }}
          onClick={() => {
            toggleFolder(folder.path);
          }}
        >
          {isExpanded ? (
            <ChevronDownIcon className="size-3.5 shrink-0 text-ink3" aria-hidden="true" />
          ) : (
            <ChevronRightIcon className="size-3.5 shrink-0 text-ink3" aria-hidden="true" />
          )}
          {isExpanded ? (
            <FolderOpenIcon className="size-3.5 shrink-0 text-ink3" aria-hidden="true" />
          ) : (
            <FolderIcon className="size-3.5 shrink-0 text-ink3" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1 truncate">{folder.name}</span>
          {folder.containsCurrent && !isExpanded && (
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent" />
          )}
          <span className="shrink-0 text-[11px] font-normal text-ink3 tabular-nums">
            {folder.fileCount}
          </span>
        </button>
        {isExpanded && (
          <ol className="m-0 list-none p-0">
            {folder.children.map((child) => renderNode(child, depth + 1))}
          </ol>
        )}
      </li>
    );
  };

  const renderNode = (node: OutlineTreeNode, depth: number): ReactNode =>
    node.kind === "folder" ? renderFolder(node, depth) : renderFile(node, depth);

  const headingLabel = fileMode ? t("reader.files") : t("reader.contents");
  const filterPlaceholder = fileMode ? t("reader.filesFilter") : t("reader.contentsFilter");
  const emptyText = fileMode ? t("reader.filesEmpty") : t("reader.contentsEmpty");

  const navContent = (
    <nav aria-label={t("reader.contents")} className="flex w-full flex-col gap-2">
      <div className="flex items-center justify-between gap-2 px-1.5 pt-0.5">
        <h2 className="m-0 text-[12.5px] font-semibold tracking-[-0.01em] text-ink2">
          {headingLabel}
        </h2>
        <div className="flex items-center gap-1.5">
          {fullTree.hasFolders && !isFiltering && (
            <button
              type="button"
              aria-label={allExpanded ? t("reader.collapseFolders") : t("reader.expandFolders")}
              title={allExpanded ? t("reader.collapseFolders") : t("reader.expandFolders")}
              className="flex size-6 cursor-pointer items-center justify-center rounded-md text-ink3 transition-colors hover:bg-ink/6 hover:text-ink"
              onClick={toggleAllFolders}
            >
              {allExpanded ? (
                <ChevronsDownUpIcon className="size-3.5" aria-hidden="true" />
              ) : (
                <ChevronsUpDownIcon className="size-3.5" aria-hidden="true" />
              )}
            </button>
          )}
          <span className="text-[11.5px] text-ink3 tabular-nums">
            {isFiltering
              ? `${String(tree.matchedFiles)} / ${String(chapters.length)}`
              : chapters.length}
          </span>
          {compact && (
            <Button
              variant="ghost"
              size="icon"
              className="-mr-1 size-7 rounded-full text-ink2"
              aria-label={t("action.close")}
              onClick={onClose}
            >
              <XIcon className="size-4" />
            </Button>
          )}
        </div>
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
          placeholder={filterPlaceholder}
          aria-label={filterPlaceholder}
          className="w-full min-w-0 border-0 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-ink3"
        />
        {query !== "" && (
          <button
            type="button"
            aria-label={t("action.close")}
            className="flex size-5 items-center justify-center rounded-full text-ink3 hover:text-ink"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
          >
            <XIcon className="size-3" />
          </button>
        )}
      </GlassInset>

      <PopoverScrollArea
        className="rounded-[12px] bg-surface/92 shadow-[inset_0_0_0_1px_var(--line)]"
        viewportClassName={cn(
          "p-1.5",
          compact
            ? "max-h-[min(60dvh,calc(100dvh-var(--safe-area-top)-var(--safe-area-bottom)-184px))]"
            : "max-h-[min(74dvh,calc(100dvh-176px),620px)]",
        )}
      >
        {tree.nodes.length === 0 ? (
          <p className="m-0 px-2.5 py-4 text-center text-[12.5px] text-ink3">{emptyText}</p>
        ) : (
          <ol className="m-0 list-none p-0">{tree.nodes.map((node) => renderNode(node, 0))}</ol>
        )}
      </PopoverScrollArea>
    </nav>
  );

  return (
    <div
      ref={containerRef}
      className={cn(
        "fixed z-40",
        compact
          ? "inset-x-2.5 bottom-2.5"
          : [
              "margent-popover-panel top-[56px]",
              anchor !== "center" && "margent-popover-panel-left",
              fileMode ? "w-[min(460px,calc(100vw-28px))]" : "w-[min(412px,calc(100vw-28px))]",
              anchor === "center" ? "left-1/2 -translate-x-1/2" : "left-3.5",
            ],
      )}
    >
      {compact ? (
        <BottomSheetGlass radius={22} onDismiss={onClose} className="p-3 pt-2.5">
          {navContent}
        </BottomSheetGlass>
      ) : (
        <GlassSurface radius={20} className="block w-full p-3">
          {navContent}
        </GlassSurface>
      )}
    </div>
  );
}
