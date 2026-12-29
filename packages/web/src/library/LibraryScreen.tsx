import {
  assetPath,
  type ImportInput,
  type ImportResponse,
  type SourceSummary,
  type UnreadableDocument,
} from "@margent/protocol";
import {
  BookOpenIcon,
  FileIcon,
  FolderIcon,
  GlobeIcon,
  LayoutGridIcon,
  LoaderCircleIcon,
  ListIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { call, isSourceRemoved, ServiceError } from "../api.js";
import { readingLibrary } from "../reading-library.js";
import { navigate, type AppContext } from "../App.js";
import { ConnectionNotice, useOffline } from "../ConnectionNotice.js";
import { Button } from "../components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog.js";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.js";
import { BottomSheetGlass, GlassPill, GlassSurface } from "../components/ui/glass.js";
import { PreferenceSelect } from "../components/ui/preference-select.js";
import { SegmentedControl } from "../components/ui/segmented.js";
import { Switch } from "../components/ui/switch.js";
import { actionLabel, useT, type Translator } from "../i18n/i18n.js";
import { useCompactLayout } from "../lib/compact.js";
import { cn } from "../lib/utils.js";
import { isBookKind } from "../reader/view-mode.js";
import { usePullToRefresh } from "./pull-to-refresh.js";
import {
  shell,
  type Language,
  type ComputerSettingsSection,
  type LibraryFilter,
  type LibraryLayout,
  type LibrarySize,
  type LibrarySort,
  type NativeMenuItem,
} from "../shell.js";
import {
  checkForUpdate,
  describeImportError,
  describeScanError,
  describeScanStatus,
  describeWarning,
  kindLabel,
  originLabel,
} from "./describe.js";
import { AddressDialog, PathDialog } from "./ImportDialogs.js";
import { LibraryIntroduction, ReleaseNotice, UnreadableDocuments } from "./LibraryNotices.js";
import "./shelf.css";
import { SettingsDialog } from "./SettingsDialog.js";

/** The outcome of one import, shown until the reader dismisses it. */
interface ImportOutcome {
  readonly id: number;
  readonly label: string;
  readonly state: "running" | "done";
  readonly response?: ImportResponse;
  readonly failure?: string;
}

/** Transient feedback shown after a secondary-menu action (update check or scan error). */
interface CardFeedback {
  readonly kind: "status" | "error";
  readonly text: string;
}

/** What the removal of a document needs to know of it, also of one that cannot be read. */
type RemovableDocument = Pick<SourceSummary, "id" | "title">;

/** The Windows shelf's notice of unreadable documents, apart from the imports' positive IDs. */
const UNREADABLE_NOTICE = -1;

let nextOutcomeId = 1;

function matchesFilter(source: SourceSummary, filter: LibraryFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "books":
      return isBookKind(source.kind);
    case "docs":
      return !isBookKind(source.kind);
    case "own":
      return source.trust === "ownWriting";
  }
}

function sortSources(
  sources: readonly SourceSummary[],
  sort: LibrarySort,
  language: Language,
): SourceSummary[] {
  const collator = new Intl.Collator(language, { sensitivity: "base", numeric: true });
  return [...sources].sort((a, b) => {
    if (sort === "recent") {
      const timeDiff = b.importedAt - a.importedAt;
      return timeDiff !== 0 ? timeDiff : collator.compare(a.title, b.title);
    }
    if (sort === "title") {
      const titleDiff = collator.compare(a.title, b.title);
      return titleDiff !== 0 ? titleDiff : b.importedAt - a.importedAt;
    }
    const authorA = a.authors[0]?.trim() ?? "";
    const authorB = b.authors[0]?.trim() ?? "";
    if (authorA === "" && authorB !== "") return 1;
    if (authorA !== "" && authorB === "") return -1;
    const authorDiff = collator.compare(authorA, authorB);
    return authorDiff !== 0 ? authorDiff : collator.compare(a.title, b.title);
  });
}

const GRID_LIST_CLASS: Readonly<Record<LibrarySize, string>> = {
  small:
    "mx-auto grid max-w-[1120px] list-none grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-x-3 gap-y-4 p-0 sm:grid-cols-[repeat(auto-fill,minmax(134px,1fr))] sm:gap-x-5 sm:gap-y-6",
  medium:
    "mx-auto grid max-w-[1120px] list-none grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-x-3.5 gap-y-5 p-0 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] sm:gap-x-6 sm:gap-y-8",
  large:
    "mx-auto grid max-w-[1120px] list-none grid-cols-[repeat(auto-fill,minmax(196px,1fr))] gap-x-4 gap-y-6 p-0 sm:grid-cols-[repeat(auto-fill,minmax(236px,1fr))] sm:gap-x-7 sm:gap-y-9",
};

const EAGER_COVER_COUNT: Readonly<Record<LibraryLayout, Readonly<Record<LibrarySize, number>>>> = {
  grid: { small: 10, medium: 6, large: 4 },
  list: { small: 12, medium: 8, large: 6 },
};

export interface LibraryPlace {
  readonly filter: LibraryFilter;
  readonly search: string;
  readonly top: number;
}

export function LibraryScreen({ app, place }: { app: AppContext; place: RefObject<LibraryPlace> }) {
  const { findOpen } = app;
  const t = useT();
  const { setNotice } = app;
  const [sources, setSources] = useState<SourceSummary[] | undefined>(undefined);
  const [unreadable, setUnreadable] = useState<readonly UnreadableDocument[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [outcomes, setOutcomes] = useState<ImportOutcome[]>([]);
  const [settingsSection, setSettingsSection] = useState<ComputerSettingsSection>();
  const [dialog, setDialog] = useState<"address" | "file" | "folder" | "settings" | undefined>();
  const [displayOpen, setDisplayOpen] = useState(false);
  const [removing, setRemoving] = useState<RemovableDocument | undefined>();
  const [detailsId, setDetailsId] = useState<string>();
  const [feedback, setFeedback] = useState<CardFeedback | undefined>();
  const [filter, setFilter] = useState(() => place.current.filter);
  const [search, setSearch] = useState(() => place.current.search);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(search !== "");
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);
  const compact = useCompactLayout();
  const layout: LibraryLayout = app.preferences.libraryLayout ?? "grid";
  const size: LibrarySize = app.preferences.librarySize ?? "medium";
  const sort: LibrarySort = app.preferences.librarySort ?? "recent";

  const libraryRequest = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(() => {
    const request = ++libraryRequest.current;
    setLoadFailed(false);
    readingLibrary.library().then(
      (response) => {
        if (request !== libraryRequest.current) return;
        setSources(response?.sources ?? []);
        setUnreadable(response?.unreadable ?? []);
        setRefreshing(false);
        setLoadFailed(false);
      },
      () => {
        if (request === libraryRequest.current) {
          setRefreshing(false);
          setLoadFailed(true);
        }
      },
    );
  }, []);

  const forget = useCallback((id: string) => {
    setSources((current) => current?.filter((entry) => entry.id !== id));
    setUnreadable((current) => current.filter((entry) => entry.id !== id));
  }, []);

  const refresh = useCallback(() => {
    setRefreshing(true);
    load();
  }, [load]);

  useEffect(() => {
    document.title = t("app.name");
  }, [t]);

  useEffect(load, [load]);
  useEffect(
    () =>
      app.connection.onMessage((message) => {
        if (message.type === "libraryChanged" || message.type === "hello") {
          load();
        }
      }),
    [app.connection, load],
  );

  const runImport = useCallback(
    (input: ImportInput) => {
      const id = nextOutcomeId++;
      const label =
        input.kind === "address" ? input.url : (input.path.split(/[/\\]/u).at(-1) ?? "");
      setOutcomes((current) => [{ id, label, state: "running" }, ...current]);
      const finish = (update: Partial<ImportOutcome>): void => {
        setOutcomes((current) =>
          current.map((outcome) =>
            outcome.id === id ? { ...outcome, ...update, state: "done" } : outcome,
          ),
        );
      };
      call("importSource", {}, { input }).then(
        (response) => {
          finish(response === null ? { failure: t("import.failed") } : { response });
        },
        () => {
          finish({ failure: t("import.failed") });
        },
      );
    },
    [t],
  );

  const chooseAndImport = useCallback(
    async (kind: "file" | "folder") => {
      if (!shell.canChooseFiles) {
        setDialog(kind);
        return;
      }
      const paths = kind === "file" ? await shell.chooseFiles() : await shell.chooseFolder();
      for (const path of paths) {
        runImport({ kind: "path", path });
      }
    },
    [runImport],
  );

  // Sync Library filter/search state to native macOS toolbar.
  useEffect(() => {
    shell.updateChromeState({
      screen: "library",
      filter,
      search,
      totalCount: sources?.length ?? 0,
    });
  }, [filter, search, sources?.length]);

  // Listen to native macOS toolbar filter, search, and import commands.
  useEffect(() => {
    return shell.onAction((action) => {
      switch (action.type) {
        case "setLibraryFilter":
          setFilter(action.filter);
          break;
        case "setLibrarySearch":
          setSearch(action.query);
          break;
        case "import":
          if (app.connection.offline) return;
          if (action.kind === "address") setDialog("address");
          else void chooseAndImport(action.kind);
          break;
        case "importPaths":
          for (const path of action.paths) {
            runImport({ kind: "path", path });
          }
          break;
        case "importAddress":
          runImport({ kind: "address", url: action.url });
          break;
        case "openSource":
          if (sources?.some((source) => source.id === action.sourceId))
            navigate({ screen: "reader", sourceId: action.sourceId });
          break;
        case "showSourceDetails":
          setDetailsId(action.sourceId);
          break;
        case "openLibrarySettings":
          setSettingsSection(action.section);
          setDialog("settings");
          break;
        case "refreshLibrary":
          if (app.connection.offline) return;
          refresh();
          break;
        case "dismissImport":
          if (action.id === 0) setNotice(undefined);
          else setOutcomes((current) => current.filter((outcome) => outcome.id !== action.id));
          break;
        default:
          break;
      }
    });
  }, [app.connection, chooseAndImport, refresh, runImport, setNotice, sources]);

  const requestRemove = useCallback(
    async (source: RemovableDocument) => {
      const titleChars = Array.from(source.title);
      const displayTitle =
        titleChars.length > 120 ? `${titleChars.slice(0, 119).join("")}…` : source.title;
      const nativeChoice = await shell.confirmDestructive({
        title: t("library.removeTitle", { title: displayTitle }),
        message: t("library.removeBody"),
        confirmLabel: t("library.removeConfirm"),
        cancelLabel: t("agent.cancel"),
      });
      if (nativeChoice === null) {
        setRemoving(source);
        return;
      }
      if (!nativeChoice) return;
      try {
        await call("removeSource", { sourceId: source.id }, null);
        forget(source.id);
      } catch (error) {
        if (isSourceRemoved(error) || (error instanceof ServiceError && error.status === 404)) {
          forget(source.id);
        } else {
          app.setNotice(t("library.removeFailed"));
        }
      }
    },
    [app, forget, t],
  );

  const visibleSources = useMemo(() => {
    if (sources === undefined) return undefined;
    const query = search.trim().toLowerCase();
    const filtered = sources.filter((source) => {
      if (!matchesFilter(source, filter)) return false;
      if (query === "") return true;
      return (
        source.title.toLowerCase().includes(query) ||
        source.authors.some((author) => author.toLowerCase().includes(query)) ||
        originLabel(source).toLowerCase().includes(query)
      );
    });
    return sortSources(filtered, sort, t.language);
  }, [sources, filter, search, sort, t.language]);

  const usesNative = shell.usesNativeChrome;
  const iosChrome = shell.usesIOSChrome;
  const android = shell.usesAndroidChrome;
  const shelf = useRef<HTMLElement>(null);
  const apple = usesNative || (shell.isMobileClient && !android);
  const loaded = sources !== undefined;
  const restored = useRef(false);
  // Each window keeps its place until the web view closes. Wait for the shelf to have a height.
  useLayoutEffect(() => {
    const main = shelf.current;
    if (!main || !loaded) return;
    main.scrollTop = restored.current ? 0 : place.current.top;
    restored.current = true;
    return () => {
      if (apple) place.current = { filter, search, top: main.scrollTop };
    };
  }, [apple, filter, loaded, place, search, sort]);
  const windows = shell.usesWindowsChrome;
  const details = sources?.find((source) => source.id === detailsId);
  const webDialogOpen =
    dialog !== undefined || details !== undefined || removing !== undefined || findOpen;
  const pullIndicator = usePullToRefresh(
    shelf,
    android && !app.offline && (loaded || loadFailed) && !webDialogOpen && !refreshing,
    refresh,
  );
  useEffect(() => {
    if (!iosChrome) return;
    shell.updateIOSChrome({
      screen: "library",
      filter,
      search,
      totalCount: sources?.length ?? 0,
      overlayOpen: webDialogOpen,
      preferences: app.preferences,
    });
  }, [iosChrome, filter, search, sources?.length, webDialogOpen, app.preferences]);
  useEffect(() => {
    if (!windows) return;
    shell.updateWindowsChrome({
      screen: "library",
      showSetup:
        !loadFailed &&
        sources !== undefined &&
        app.agent.status?.model === null &&
        !app.preferences.welcomeClosed,
      showWebDialog: webDialogOpen,
      settingsOpen: dialog === "settings",
      filter,
      search,
      layout,
      size,
      sort,
      rows: (visibleSources ?? []).map((source) => ({
        id: source.id,
        title: source.title,
        detail: [...source.authors, kindLabel(t, source.kind)].filter(Boolean).join(" · "),
        kindLabel: kindLabel(t, source.kind),
        coverColor: coverColor(source.id),
        ...(source.cover === undefined
          ? {}
          : { coverPath: assetPath(source.id, source.versionId, source.cover) }),
      })),
      message: loadFailed
        ? t("library.loadFailed")
        : sources?.length === 0 && unreadable.length === 0
          ? t("library.empty.title")
          : visibleSources?.length === 0
            ? t("library.noMatches")
            : "",
      canRetry: loadFailed,
      emptyLibrary: !loadFailed && sources?.length === 0 && unreadable.length === 0,
      notices: [
        ...(app.notice === undefined ? [] : [{ id: 0, text: app.notice, canDismiss: true }]),
        ...(unreadable.length === 0
          ? []
          : [
              {
                id: UNREADABLE_NOTICE,
                text: [
                  t.plural("library.unreadable", unreadable.length),
                  t("library.unreadable.advice"),
                  ...unreadable.map(({ title }) => title ?? t("library.unreadable.untitled")),
                ].join("\n"),
                canDismiss: false,
              },
            ]),
        ...outcomes.map((outcome) => {
          const { text, warnings } = describeOutcome(t, outcome);
          return {
            id: outcome.id,
            text: [text, ...warnings].join("\n"),
            canDismiss: outcome.state === "done",
          };
        }),
      ],
    });
  }, [
    windows,
    webDialogOpen,
    dialog,
    filter,
    search,
    layout,
    size,
    sort,
    visibleSources,
    loadFailed,
    sources?.length,
    unreadable,
    outcomes,
    app.notice,
    app.agent.status?.model,
    app.preferences.welcomeClosed,
    t,
  ]);
  const findPassages = (
    <Button
      size="sm"
      variant="ghost"
      className="ml-auto rounded-full pointer-coarse:min-h-11"
      onClick={() => {
        app.openFind(search || undefined);
      }}
    >
      <SearchIcon aria-hidden="true" />
      {t("find.library")}
    </Button>
  );
  const hasTopBanner =
    (!app.connection.mobileHost && app.connectionState !== "connected") ||
    app.notice !== undefined ||
    unreadable.length > 0 ||
    outcomes.length > 0;

  return (
    <div
      data-apple-shelf={apple || undefined}
      className="library-canvas paper-canvas relative flex h-full w-full flex-col overflow-hidden bg-paper"
    >
      {!windows && !iosChrome && <div className="top-edge-fade" aria-hidden="true" />}

      {!usesNative && !windows && !iosChrome && (
        <header className="pointer-events-none fixed inset-x-0 top-0 z-30 flex flex-col gap-2 px-3.5 py-2.5 select-none sm:px-5">
          <div className="flex items-center justify-between gap-2">
            <div className="pointer-events-auto flex min-w-0 items-center gap-3">
              <h1 className="m-0 font-serif text-[17px] font-semibold tracking-tight text-ink max-sm:hidden">
                {t("library.title")}
              </h1>
              {compact ? (
                <PreferenceSelect
                  ariaLabel={t("library.filter")}
                  className="preference-select-pill max-w-[172px]"
                  value={filter}
                  onValueChange={setFilter}
                  options={[
                    { value: "all", label: t("library.filter.all") },
                    { value: "books", label: t("library.filter.books") },
                    { value: "docs", label: t("library.filter.docs") },
                    { value: "own", label: t("library.filter.own") },
                  ]}
                />
              ) : (
                <div className="min-w-0 overflow-x-auto [scrollbar-width:none]">
                  <SegmentedControl
                    ariaLabel={t("library.filter")}
                    value={filter}
                    onValueChange={setFilter}
                    options={[
                      { value: "all", label: t("library.filter.all") },
                      { value: "books", label: t("library.filter.books") },
                      { value: "docs", label: t("library.filter.docs") },
                      { value: "own", label: t("library.filter.own") },
                    ]}
                  />
                </div>
              )}
            </div>

            <div className="pointer-events-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
              <GlassPill className="hidden h-9 w-52 px-3 sm:inline-flex">
                <SearchIcon className="mr-1.5 size-3.5 shrink-0 text-ink3" aria-hidden="true" />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                  }}
                  placeholder={t("library.search")}
                  aria-label={t("library.search")}
                  className="w-full min-w-0 border-0 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-ink3"
                />
                {search !== "" && (
                  <button
                    type="button"
                    aria-label={t("action.close")}
                    className="ml-1 flex size-4 items-center justify-center rounded-full text-ink3 hover:text-ink"
                    onClick={() => {
                      setSearch("");
                    }}
                  >
                    <XIcon className="size-3" />
                  </button>
                )}
              </GlassPill>

              <GlassPill interactive className="p-1 sm:hidden">
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "size-7 rounded-full text-ink",
                    (mobileSearchOpen || search !== "") && "bg-ink/10 text-accent",
                  )}
                  aria-label={t("library.search")}
                  aria-expanded={mobileSearchOpen || search !== ""}
                  onClick={() => {
                    setDisplayOpen(false);
                    if (mobileSearchOpen || search !== "") {
                      setMobileSearchOpen(false);
                      setSearch("");
                    } else {
                      setMobileSearchOpen(true);
                      requestAnimationFrame(() => {
                        mobileSearchInputRef.current?.focus();
                      });
                    }
                  }}
                >
                  <SearchIcon className="size-4" />
                </Button>
              </GlassPill>

              <GlassPill interactive className="p-1">
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "size-7 rounded-full text-ink",
                    displayOpen && "bg-ink/10 text-accent",
                  )}
                  aria-label={t("library.display")}
                  aria-expanded={displayOpen}
                  aria-haspopup="dialog"
                  title={t("library.display")}
                  onClick={() => {
                    setDisplayOpen((open) => !open);
                  }}
                >
                  {layout === "list" ? (
                    <ListIcon className="size-4" />
                  ) : (
                    <LayoutGridIcon className="size-4" />
                  )}
                </Button>
              </GlassPill>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="prominent"
                    size="sm"
                    className="h-9 rounded-full px-3.5 shadow-sm max-sm:size-9 max-sm:px-0"
                    disabled={app.offline}
                    aria-label={t("import.menu")}
                  >
                    <PlusIcon className="size-4 sm:size-3.5" />
                    <span className="max-sm:sr-only">{t("import.menu")}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {!shell.isMobileClient && (
                    <>
                      <DropdownMenuItem onSelect={() => void chooseAndImport("file")}>
                        <FileIcon />
                        {t("import.file")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => void chooseAndImport("folder")}>
                        <FolderIcon />
                        {t("import.folder")}
                      </DropdownMenuItem>
                    </>
                  )}
                  <DropdownMenuItem
                    onSelect={() => {
                      setDialog("address");
                    }}
                  >
                    <GlobeIcon />
                    {t("import.address")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <GlassPill interactive className="p-1">
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 rounded-full text-ink"
                  aria-label={t("settings.title")}
                  title={`${t("settings.title")} (⌘,)`}
                  onClick={() => {
                    setDisplayOpen(false);
                    if (!shell.openSettings("general")) {
                      setSettingsSection(undefined);
                      setDialog("settings");
                    }
                  }}
                >
                  <SettingsIcon className="size-4" />
                </Button>
              </GlassPill>
            </div>
          </div>

          {(mobileSearchOpen || search !== "") && (
            <div className="pointer-events-auto sm:hidden">
              <GlassPill className="flex h-9 w-full items-center px-3">
                <SearchIcon className="mr-2 size-3.5 shrink-0 text-ink3" aria-hidden="true" />
                <input
                  ref={mobileSearchInputRef}
                  type="search"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setSearch("");
                      setMobileSearchOpen(false);
                    }
                  }}
                  placeholder={t("library.search")}
                  aria-label={t("library.search")}
                  className="w-full min-w-0 border-0 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink3"
                />
                <button
                  type="button"
                  aria-label={t("action.close")}
                  className="ml-1 flex size-6 shrink-0 items-center justify-center rounded-full text-ink3 active:bg-ink/8"
                  onClick={() => {
                    setSearch("");
                    setMobileSearchOpen(false);
                  }}
                >
                  <XIcon className="size-3.5" />
                </button>
              </GlassPill>
            </div>
          )}
        </header>
      )}

      {!usesNative && !windows && !iosChrome && (
        <LibraryDisplayPopover
          open={displayOpen}
          layout={layout}
          size={size}
          sort={sort}
          onChange={(changed) => {
            app.setPreferences(changed);
          }}
          onClose={() => {
            setDisplayOpen(false);
          }}
        />
      )}

      {android && (
        <div ref={pullIndicator} className="shelf-refresh" aria-hidden={!refreshing} role="status">
          <RefreshCwIcon
            aria-hidden="true"
            className={cn("size-5", refreshing && "motion-safe:animate-spin")}
          />
          {refreshing && <span className="sr-only">{t("library.loading")}</span>}
        </div>
      )}
      <main
        ref={shelf}
        hidden={windows}
        className={cn(
          "relative min-h-0 flex-1 overflow-y-auto px-4 sm:px-9 sm:pt-[74px]",
          iosChrome
            ? "pt-[72px] pb-[92px]"
            : cn(
                "pb-14",
                mobileSearchOpen || search !== "" ? "max-sm:pt-[110px]" : "max-sm:pt-[64px]",
              ),
        )}
      >
        {(usesNative || iosChrome) && (
          <div
            className={cn(
              apple && visibleSources && sources?.length ? "shelf-heading" : "sr-only",
              layout === "list" && "shelf-heading-list",
            )}
          >
            <h1>{t("library.title")}</h1>
            {apple && visibleSources && sources?.length !== 0 && (
              <>
                <span role="status">{t.plural("library.items", visibleSources.length)}</span>
                {search.trim() !== "" && findPassages}
              </>
            )}
          </div>
        )}

        <div
          className={
            hasTopBanner
              ? "mx-auto mb-6 grid max-w-[1120px] gap-2.5"
              : "mx-auto mb-4 grid max-w-[1120px] gap-2.5 empty:mb-0"
          }
        >
          {!app.connection.mobileHost && <ConnectionNotice state={app.connectionState} />}
          {!windows && <ReleaseNotice app={app} />}
          {app.notice !== undefined && (
            <GlassPill className="mx-auto max-w-[min(780px,100%)] px-4 py-1.5">
              <div role="status" className="flex w-full items-center gap-2.5 text-[13px] text-ink">
                <p className="m-0 min-w-0 flex-1">{app.notice}</p>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 rounded-full px-2.5 text-[12px]"
                  onClick={() => {
                    app.setNotice(undefined);
                  }}
                >
                  {t("action.dismiss")}
                </Button>
              </div>
            </GlassPill>
          )}
          {unreadable.length > 0 && !loadFailed && (
            <UnreadableDocuments
              documents={unreadable}
              offline={app.offline}
              onRetry={refresh}
              onRemove={(entry) => {
                void requestRemove(entry);
              }}
            />
          )}
          {outcomes.length > 0 && (
            <ImportOutcomes
              outcomes={outcomes}
              onDismiss={(id) => {
                setOutcomes((current) => current.filter((outcome) => outcome.id !== id));
              }}
            />
          )}
        </div>

        {!loaded && !loadFailed && (
          <p role="status" className="shelf-status">
            <LoaderCircleIcon aria-hidden="true" className="size-4 motion-safe:animate-spin" />
            {t("library.loading")}
          </p>
        )}
        {app.offline && loaded && sources.length === 0 && (
          <p className="shelf-status">{t("library.offlineEmpty")}</p>
        )}
        {loadFailed && (
          <div className="shelf-status">
            <p role="alert" className="text-warn">
              {t("library.loadFailed")}
            </p>
            <Button
              variant="outline"
              className="rounded-full pointer-coarse:min-h-11"
              onClick={load}
            >
              {t("find.retry")}
            </Button>
          </div>
        )}

        {!windows && loaded && !loadFailed && !app.offline && (
          <LibraryIntroduction
            app={app}
            empty={sources.length === 0 && unreadable.length === 0}
            onImport={(kind) => {
              if (kind === "address") setDialog("address");
              else void chooseAndImport(kind);
            }}
          />
        )}

        {!usesNative && !iosChrome && !windows && sources && sources.length > 0 && (
          <div className="mx-auto mb-3 flex max-w-[1120px] justify-end">{findPassages}</div>
        )}
        {sources !== undefined && sources.length > 0 && visibleSources?.length === 0 && (
          <div className="mt-16 text-center">
            <p role="status" className="text-[14px] text-ink2">
              {t("library.noMatches")}
            </p>
            {(apple || android) && (
              <Button
                variant="outline"
                className="mt-3 rounded-full pointer-coarse:min-h-11"
                onClick={() => {
                  setFilter("all");
                  setSearch("");
                }}
              >
                {t("library.resetFilters")}
              </Button>
            )}
          </div>
        )}

        {!windows && visibleSources !== undefined && visibleSources.length > 0 && (
          <ul
            data-layout={layout}
            data-size={size}
            data-sort={sort}
            className={
              layout === "list"
                ? "mx-auto max-w-[920px] list-none divide-y divide-line p-0"
                : GRID_LIST_CLASS[size]
            }
          >
            {visibleSources.map((source, index) => (
              <SourceCard
                key={source.id}
                source={source}
                apple={apple}
                offline={app.offline}
                index={index}
                eagerCount={EAGER_COVER_COUNT[layout][size]}
                layout={layout}
                size={size}
                onFeedback={setFeedback}
                onRemove={(entry) => {
                  void requestRemove(entry);
                }}
              />
            ))}
          </ul>
        )}
      </main>

      {feedback !== undefined && (
        <div
          className={cn(
            "pointer-events-none fixed inset-x-0 z-40 flex justify-center px-4",
            iosChrome ? "bottom-24" : "bottom-5",
          )}
        >
          <GlassPill className="pointer-events-auto max-w-[min(560px,100%)] px-4 py-1.5">
            <div
              role={feedback.kind === "error" ? "alert" : "status"}
              className={
                feedback.kind === "error"
                  ? "flex w-full items-center gap-2.5 text-[13px] text-warn"
                  : "flex w-full items-center gap-2.5 text-[13px] text-ink"
              }
            >
              <p className="m-0 min-w-0 flex-1">{feedback.text}</p>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 rounded-full px-2.5 text-[12px]"
                onClick={() => {
                  setFeedback(undefined);
                }}
              >
                {t("action.dismiss")}
              </Button>
            </div>
          </GlassPill>
        </div>
      )}

      <AddressDialog
        open={dialog === "address"}
        onOpenChange={(open) => {
          setDialog(open ? "address" : undefined);
        }}
        onImport={(url) => {
          setDialog(undefined);
          runImport({ kind: "address", url });
        }}
      />
      <PathDialog
        kind={dialog === "folder" ? "folder" : "file"}
        open={dialog === "file" || dialog === "folder"}
        onOpenChange={(open) => {
          if (!open) {
            setDialog(undefined);
          }
        }}
        onImport={(path) => {
          setDialog(undefined);
          runImport({ kind: "path", path });
        }}
      />
      <SettingsDialog
        app={app}
        open={dialog === "settings"}
        section={settingsSection}
        onOpenChange={(open) => {
          setDialog(open ? "settings" : undefined);
        }}
      />
      {windows && details !== undefined && (
        <WindowsSourceDetailsDialog
          key={details.id}
          source={details}
          onSaved={(updated) => {
            setSources((current) =>
              current?.map((item) => (item.id === updated.id ? updated : item)),
            );
            load();
          }}
          onClose={() => {
            setDetailsId(undefined);
          }}
          onRemove={(source) => {
            setDetailsId(undefined);
            void requestRemove(source);
          }}
        />
      )}
      {removing !== undefined && (
        <RemoveSourceDialog
          source={removing}
          onClose={() => {
            setRemoving(undefined);
          }}
          onRemoved={() => {
            setRemoving(undefined);
            forget(removing.id);
          }}
        />
      )}
    </div>
  );
}

/** Purpose-built Fluent 2 side-sheet inspector for a library source on Windows. */
function WindowsSourceDetailsDialog({
  source,
  onSaved,
  onClose,
  onRemove,
}: {
  source: SourceSummary;
  onSaved: (source: SourceSummary) => void;
  onClose: () => void;
  onRemove: (source: SourceSummary) => void;
}) {
  const t = useT();
  const [scanning, setScanning] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [failedCoverSrc, setFailedCoverSrc] = useState<string | undefined>();
  const [inlineNotice, setInlineNotice] = useState<CardFeedback | undefined>();

  const [pending, setPending] = useState<{ field: "trust" | "fiction"; checked: boolean }>();
  const saveFlag = async (field: "trust" | "fiction", checked: boolean): Promise<void> => {
    setPending({ field, checked });
    setInlineNotice(undefined);
    try {
      const params = { sourceId: source.id };
      const result =
        field === "fiction"
          ? await call("setSourceFiction", params, { fiction: checked })
          : await call("setSourceTrust", params, { trust: checked ? "ownWriting" : "untrusted" });
      if (result) onSaved(result.source);
      else setInlineNotice({ kind: "error", text: t("library.detailsSaveFailed") });
    } catch {
      setInlineNotice({ kind: "error", text: t("library.detailsSaveFailed") });
    } finally {
      setPending(undefined);
    }
  };

  const own = source.trust === "ownWriting";
  const scanLabel = own ? undefined : describeScanStatus(t, source.scan);
  const canScan = !own && (source.scan.state === "notScanned" || source.scan.state === "failed");
  const scanNeedsAttention =
    !own &&
    (source.scan.state === "failed" ||
      (source.scan.state === "complete" && source.scan.flagged > 0));
  const origin = originLabel(source);
  const dateLine =
    source.updatedAt === undefined
      ? t("library.importedDate", { date: t.date(source.importedAt) })
      : t("library.updatedDate", { date: t.date(source.updatedAt) });
  const coverSrc =
    source.cover === undefined ? undefined : assetPath(source.id, source.versionId, source.cover);
  const showCoverImage = coverSrc !== undefined && failedCoverSrc !== coverSrc;

  const runScan = async (): Promise<void> => {
    setScanning(true);
    setInlineNotice(undefined);
    try {
      await call("scanSource", { sourceId: source.id }, null);
    } catch (error) {
      setInlineNotice({ kind: "error", text: describeScanError(t, error) });
    } finally {
      setScanning(false);
    }
  };

  const runUpdateCheck = async (): Promise<void> => {
    setCheckingUpdate(true);
    setInlineNotice(undefined);
    try {
      const text = await checkForUpdate(t, source);
      setInlineNotice({ kind: "status", text });
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent closeLabel={t("action.close")} className="gap-5">
        <div className="pr-8">
          <DialogTitle>{source.title}</DialogTitle>
          <DialogDescription className="mt-1">
            {[...source.authors, kindLabel(t, source.kind)].filter(Boolean).join(" · ")}
          </DialogDescription>
        </div>

        <div className="flex items-start gap-4 rounded-[8px] border border-line bg-surface p-3.5">
          {showCoverImage ? (
            <div className="source-cover relative aspect-[2/3] w-16 shrink-0 overflow-hidden rounded-[3px_6px_6px_3px] bg-chrome">
              <img
                src={coverSrc}
                alt=""
                decoding="async"
                onError={() => {
                  setFailedCoverSrc(coverSrc);
                }}
                className="block h-full w-full object-cover"
              />
              <span
                className="source-cover-sheen pointer-events-none absolute inset-0"
                aria-hidden="true"
              />
            </div>
          ) : (
            <div
              aria-hidden="true"
              className="source-cover relative flex aspect-[2/3] w-16 shrink-0 flex-col justify-between overflow-hidden rounded-[3px_6px_6px_3px] p-2"
              style={{
                background: `linear-gradient(155deg, color-mix(in oklab, ${coverColor(source.id)} 86%, white) 0%, ${coverColor(source.id)} 58%, color-mix(in oklab, ${coverColor(source.id)} 78%, black) 100%)`,
              }}
            >
              <span className="mt-1 block h-px w-3/4 bg-white/45" />
              <span className="mb-1 block h-px w-1/2 bg-white/30" />
              <span
                className="source-cover-sheen pointer-events-none absolute inset-0"
                aria-hidden="true"
              />
            </div>
          )}

          <div className="grid min-w-0 flex-1 gap-1.5 text-[12.5px] leading-snug">
            <span className="break-all font-medium text-ink" title={origin}>
              {origin}
            </span>
            <span className="text-ink2">{dateLine}</span>
            {scanLabel !== undefined && (
              <span className={scanNeedsAttention ? "font-medium text-warn" : "text-ink2"}>
                {scanLabel}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            variant="prominent"
            size="sm"
            onClick={() => {
              onClose();
              navigate({ screen: "reader", sourceId: source.id });
            }}
          >
            <BookOpenIcon className="size-3.5" />
            {t("library.open")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={checkingUpdate}
            onClick={() => {
              void runUpdateCheck();
            }}
          >
            <RefreshCwIcon className={cn("size-3.5", checkingUpdate && "animate-spin")} />
            {t("update.check")}
          </Button>
          {canScan && (
            <Button
              variant="outline"
              size="sm"
              disabled={scanning}
              onClick={() => {
                void runScan();
              }}
            >
              <SearchIcon className="size-3.5" />
              {t("scan.action")}
            </Button>
          )}
        </div>

        {inlineNotice !== undefined && (
          <div
            role={inlineNotice.kind === "error" ? "alert" : "status"}
            className={cn(
              "rounded-[8px] border px-3.5 py-2.5 text-[12.5px] leading-relaxed",
              inlineNotice.kind === "error"
                ? "border-warn/30 bg-warn-tint text-warn"
                : "border-line bg-surface text-ink",
            )}
          >
            {inlineNotice.text}
          </div>
        )}

        <div className="settings-group">
          <div className="settings-row">
            <span className="text-[13px] font-medium text-ink">{t("trust.ownWriting")}</span>
            <Switch
              aria-label={t("trust.ownWriting")}
              checked={pending?.field === "trust" ? pending.checked : own}
              disabled={pending !== undefined}
              onCheckedChange={(checked) => void saveFlag("trust", checked)}
            />
          </div>
          <div className="settings-row">
            <span className="text-[13px] font-medium text-ink">{t("fiction.label")}</span>
            <Switch
              aria-label={t("fiction.label")}
              checked={pending?.field === "fiction" ? pending.checked : source.fiction}
              disabled={pending !== undefined}
              onCheckedChange={(checked) => void saveFlag("fiction", checked)}
            />
          </div>
        </div>

        <div className="pt-1">
          <Button
            variant="destructive"
            size="sm"
            onClick={() => {
              onRemove(source);
            }}
          >
            <Trash2Icon className="size-3.5" />
            {actionLabel(t("library.remove"), true)}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Asks the reader to confirm the removal of a source, with Cancel as the default. */
function RemoveSourceDialog({
  source,
  onClose,
  onRemoved,
}: {
  source: RemovableDocument;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const offline = useOffline();
  const remove = async (): Promise<void> => {
    setBusy(true);
    setFailed(false);
    try {
      await call("removeSource", { sourceId: source.id }, null);
      onRemoved();
    } catch (error) {
      // Another window or computer removed the source first, or it is no longer in the library.
      if (isSourceRemoved(error) || (error instanceof ServiceError && error.status === 404))
        onRemoved();
      else setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent closeLabel={t("action.close")}>
        <DialogTitle>{t("library.removeTitle", { title: source.title })}</DialogTitle>
        <DialogDescription>{t("library.removeBody")}</DialogDescription>
        {failed && (
          <p role="alert" className="m-0 text-xs text-warn">
            {t("library.removeFailed")}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" className="rounded-full" onClick={onClose} disabled={busy}>
            {t("agent.cancel")}
          </Button>
          <Button
            variant="destructive"
            className="rounded-full"
            onClick={() => void remove()}
            disabled={busy || offline}
          >
            {t("library.removeConfirm")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function LibraryDisplayPopover({
  open,
  layout,
  size,
  sort,
  onChange,
  onClose,
}: {
  readonly open: boolean;
  readonly layout: LibraryLayout;
  readonly size: LibrarySize;
  readonly sort: LibrarySort;
  readonly onChange: (changed: {
    readonly libraryLayout?: LibraryLayout;
    readonly librarySize?: LibrarySize;
    readonly librarySort?: LibrarySort;
  }) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const compact = useCompactLayout();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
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
      if (target.closest("[data-radix-popper-content-wrapper], .margent-select-content") !== null) {
        return;
      }
      if (target.closest(`button[aria-label="${CSS.escape(t("library.display"))}"]`) !== null) {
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

  if (!open) return null;

  if (compact) {
    return (
      <div
        ref={containerRef}
        role="dialog"
        aria-label={t("library.display")}
        className="fixed inset-x-2.5 bottom-2.5 z-40"
      >
        <BottomSheetGlass radius={22} onDismiss={onClose} className="p-3.5 pt-2.5">
          <div className="grid gap-3">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-[13.5px] font-semibold text-ink">{t("library.display")}</span>
              <Button
                variant="ghost"
                size="icon"
                className="size-7 rounded-full text-ink2"
                aria-label={t("action.close")}
                onClick={onClose}
              >
                <XIcon className="size-4" />
              </Button>
            </div>
            <div className="settings-group">
              <div className="settings-row">
                <span className="text-[13px] font-medium text-ink">{t("library.layout")}</span>
                <PreferenceSelect
                  ariaLabel={t("library.layout")}
                  value={layout}
                  onValueChange={(libraryLayout) => {
                    onChange({ libraryLayout });
                  }}
                  options={[
                    { value: "grid", label: t("library.layout.grid") },
                    { value: "list", label: t("library.layout.list") },
                  ]}
                />
              </div>
              <div className="settings-row">
                <span className="text-[13px] font-medium text-ink">{t("library.size")}</span>
                <PreferenceSelect
                  ariaLabel={t("library.size")}
                  value={size}
                  onValueChange={(librarySize) => {
                    onChange({ librarySize });
                  }}
                  options={[
                    { value: "small", label: t("library.size.small") },
                    { value: "medium", label: t("library.size.medium") },
                    { value: "large", label: t("library.size.large") },
                  ]}
                />
              </div>
              <div className="settings-row">
                <span className="text-[13px] font-medium text-ink">{t("library.sort")}</span>
                <PreferenceSelect
                  ariaLabel={t("library.sort")}
                  value={sort}
                  onValueChange={(librarySort) => {
                    onChange({ librarySort });
                  }}
                  options={[
                    { value: "recent", label: t("library.sort.recent") },
                    { value: "title", label: t("library.sort.title") },
                    { value: "author", label: t("library.sort.author") },
                  ]}
                />
              </div>
            </div>
          </div>
        </BottomSheetGlass>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label={t("library.display")}
      className="margent-popover-panel margent-popover-panel-right fixed top-[56px] right-5 z-40 w-[min(336px,calc(100vw-28px))]"
    >
      <GlassSurface radius={20} className="block w-full p-3.5">
        <div className="grid gap-3.5">
          <div className="grid gap-1.5">
            <span className="text-[12px] font-medium text-ink2">{t("library.layout")}</span>
            <SegmentedControl
              ariaLabel={t("library.layout")}
              fullWidth
              value={layout}
              onValueChange={(libraryLayout) => {
                onChange({ libraryLayout });
              }}
              options={[
                { value: "grid", label: t("library.layout.grid") },
                { value: "list", label: t("library.layout.list") },
              ]}
            />
          </div>

          <div className="grid gap-1.5">
            <span className="text-[12px] font-medium text-ink2">{t("library.size")}</span>
            <SegmentedControl
              ariaLabel={t("library.size")}
              fullWidth
              value={size}
              onValueChange={(librarySize) => {
                onChange({ librarySize });
              }}
              options={[
                { value: "small", label: t("library.size.small") },
                { value: "medium", label: t("library.size.medium") },
                { value: "large", label: t("library.size.large") },
              ]}
            />
          </div>

          <div className="grid gap-1.5">
            <span className="text-[12px] font-medium text-ink2">{t("library.sort")}</span>
            <SegmentedControl
              ariaLabel={t("library.sort")}
              fullWidth
              value={sort}
              onValueChange={(librarySort) => {
                onChange({ librarySort });
              }}
              options={[
                { value: "recent", label: t("library.sort.recent") },
                { value: "title", label: t("library.sort.title") },
                { value: "author", label: t("library.sort.author") },
              ]}
            />
          </div>
        </div>
      </GlassSurface>
    </div>
  );
}

const GRID_CARD_STYLE: Readonly<
  Record<
    LibrarySize,
    {
      readonly fallbackPadding: string;
      readonly fallbackTitle: string;
      readonly fallbackRule: string;
      readonly fallbackAuthor: string;
      readonly title: string;
      readonly author: string;
    }
  >
> = {
  small: {
    fallbackPadding: "p-3",
    fallbackTitle: "line-clamp-4 text-[13px] leading-[1.3] font-semibold tracking-[-0.01em]",
    fallbackRule: "mt-2 block h-px w-5 bg-white/35",
    fallbackAuthor: "line-clamp-2 font-sans text-[10.5px] leading-snug text-white/75",
    title: "m-0 font-serif text-[13px] leading-[1.35] font-semibold tracking-[-0.01em] text-ink",
    author: "mt-0.5 mb-0 truncate text-[11.5px] leading-snug text-ink2",
  },
  medium: {
    fallbackPadding: "p-4",
    fallbackTitle: "line-clamp-5 text-[15px] leading-[1.3] font-semibold tracking-[-0.01em]",
    fallbackRule: "mt-3 block h-px w-7 bg-white/35",
    fallbackAuthor: "line-clamp-2 font-sans text-[11.5px] leading-snug text-white/75",
    title: "m-0 font-serif text-[14px] leading-[1.35] font-semibold tracking-[-0.01em] text-ink",
    author: "mt-0.5 mb-0 truncate text-[12px] leading-snug text-ink2",
  },
  large: {
    fallbackPadding: "p-5",
    fallbackTitle: "line-clamp-5 text-[17px] leading-[1.3] font-semibold tracking-[-0.01em]",
    fallbackRule: "mt-3.5 block h-px w-8 bg-white/35",
    fallbackAuthor: "line-clamp-2 font-sans text-[12.5px] leading-snug text-white/75",
    title: "m-0 font-serif text-[15px] leading-[1.35] font-semibold tracking-[-0.01em] text-ink",
    author: "mt-0.5 mb-0 truncate text-[12.5px] leading-snug text-ink2",
  },
};

const LIST_ROW_STYLE: Readonly<
  Record<
    LibrarySize,
    {
      readonly row: string;
      readonly cover: string;
      readonly title: string;
      readonly author: string;
    }
  >
> = {
  small: {
    row: "gap-3 px-2.5 py-2",
    cover: "w-8",
    title: "m-0 font-serif text-[13.5px] leading-[1.35] font-semibold tracking-[-0.01em] text-ink",
    author: "mt-0.5 mb-0 truncate text-[12px] leading-snug text-ink2",
  },
  medium: {
    row: "gap-3.5 px-3 py-2.5",
    cover: "w-11",
    title: "m-0 font-serif text-[14.5px] leading-[1.35] font-semibold tracking-[-0.01em] text-ink",
    author: "mt-0.5 mb-0 truncate text-[12.5px] leading-snug text-ink2",
  },
  large: {
    row: "gap-4 px-3.5 py-3",
    cover: "w-14",
    title: "m-0 font-serif text-[15.5px] leading-[1.35] font-semibold tracking-[-0.01em] text-ink",
    author: "mt-0.5 mb-0 truncate text-[13px] leading-snug text-ink2",
  },
};

function truncateMenuLabel(text: string): string {
  const chars = Array.from(text);
  return chars.length > 120 ? `${chars.slice(0, 119).join("")}…` : text;
}

function SourceCard({
  offline,
  source,
  apple,
  index,
  eagerCount,
  layout,
  size,
  onFeedback,
  onRemove,
}: {
  source: SourceSummary;
  apple: boolean;
  offline: boolean;
  index: number;
  eagerCount: number;
  layout: LibraryLayout;
  size: LibrarySize;
  onFeedback: (feedback: CardFeedback | undefined) => void;
  onRemove: (source: SourceSummary) => void;
}) {
  const t = useT();
  const [scanning, setScanning] = useState(false);
  const [failedCoverSrc, setFailedCoverSrc] = useState<string | undefined>();
  const own = source.trust === "ownWriting";
  const scanLabel = own ? undefined : describeScanStatus(t, source.scan);
  const canScan = !own && (source.scan.state === "notScanned" || source.scan.state === "failed");
  const scanNeedsAttention =
    !own &&
    (source.scan.state === "failed" ||
      (source.scan.state === "complete" && source.scan.flagged > 0));
  const origin = originLabel(source);
  const authors = source.authors.join(", ");
  const subtitle = authors || (shell.usesAndroidChrome || apple ? kindLabel(t, source.kind) : "");
  const kindAndOrigin = `${kindLabel(t, source.kind)} · ${origin}`;
  const dateLine =
    source.updatedAt === undefined
      ? t("library.importedDate", { date: t.date(source.importedAt) })
      : t("library.updatedDate", { date: t.date(source.updatedAt) });
  const coverSrc =
    source.cover === undefined ? undefined : assetPath(source.id, source.versionId, source.cover);
  const showCoverImage = coverSrc !== undefined && failedCoverSrc !== coverSrc;

  const setTrust = (trust: "ownWriting" | "untrusted"): void => {
    void call("setSourceTrust", { sourceId: source.id }, { trust });
  };
  const setFiction = (fiction: boolean): void => {
    void call("setSourceFiction", { sourceId: source.id }, { fiction });
  };
  const runScan = async (): Promise<void> => {
    setScanning(true);
    onFeedback(undefined);
    try {
      await call("scanSource", { sourceId: source.id }, null);
    } catch (error) {
      onFeedback({ kind: "error", text: describeScanError(t, error) });
    } finally {
      setScanning(false);
    }
  };

  const openNativeMenu = async (x: number, y: number): Promise<void> => {
    const items: NativeMenuItem[] = [
      { id: "info-origin", title: truncateMenuLabel(kindAndOrigin), disabled: true },
      { id: "info-date", title: truncateMenuLabel(dateLine), disabled: true },
      ...(scanLabel === undefined
        ? []
        : [
            {
              id: "info-scan",
              title: truncateMenuLabel(scanLabel),
              disabled: true,
              ...(scanNeedsAttention ? { destructive: true } : {}),
            },
          ]),
      { id: "open", title: t("library.open"), symbol: "book", separatorBefore: true },
      ...(canScan
        ? [
            {
              id: "scan",
              title: t("scan.action"),
              symbol: "magnifyingglass",
              ...(scanning ? { disabled: true } : {}),
            },
          ]
        : []),
      { id: "update", title: t("update.check"), symbol: "arrow.clockwise" },
      {
        id: "trust",
        title: t("trust.ownWriting"),
        checked: own,
        separatorBefore: true,
      },
      {
        id: "fiction",
        title: t("fiction.label"),
        checked: source.fiction,
      },
      {
        id: "remove",
        title: t("library.remove"),
        symbol: "trash",
        destructive: true,
        separatorBefore: true,
      },
    ];
    const choice = await shell.showContextMenu(items, x, y);
    switch (choice) {
      case "open":
        navigate({ screen: "reader", sourceId: source.id });
        break;
      case "scan":
        void runScan();
        break;
      case "update":
        void checkForUpdate(t, source).then((text) => {
          onFeedback({ kind: "status", text });
        });
        break;
      case "trust":
        setTrust(own ? "untrusted" : "ownWriting");
        break;
      case "fiction":
        setFiction(!source.fiction);
        break;
      case "remove":
        onRemove(source);
        break;
      default:
        break;
    }
  };

  const gridStyle = GRID_CARD_STYLE[size];
  const listStyle = LIST_ROW_STYLE[size];
  const isList = layout === "list";
  const coverClass = cn(
    "source-cover relative aspect-[2/3] overflow-hidden",
    isList
      ? `${listStyle.cover} shrink-0 rounded-[3px_6px_6px_3px]`
      : "w-full rounded-[4px_9px_9px_4px]",
  );

  const coverArt = showCoverImage ? (
    <div className={cn(coverClass, "bg-chrome")}>
      <img
        src={coverSrc}
        alt=""
        loading={index >= eagerCount ? "lazy" : undefined}
        fetchPriority={index === 0 ? "high" : undefined}
        decoding="async"
        onError={() => {
          setFailedCoverSrc(coverSrc);
        }}
        className="block h-full w-full object-cover"
      />
      <span
        className="source-cover-sheen pointer-events-none absolute inset-0"
        aria-hidden="true"
      />
    </div>
  ) : apple ? (
    <div
      aria-hidden="true"
      className={cn("source-cover cloth-cover", isList && listStyle.cover)}
      style={{ backgroundColor: coverColor(source.id) }}
    >
      <div className="cloth-art" data-pattern={coverHash(source.id) % 3} />
      {!isList && (
        <div className="cloth-type">
          <span>{kindLabel(t, source.kind)}</span>
          <strong>{source.title}</strong>
          {authors && <small>{authors}</small>}
        </div>
      )}
      <span className="source-cover-sheen pointer-events-none absolute inset-0" />
    </div>
  ) : (
    <div
      aria-hidden="true"
      className={coverClass}
      style={{
        background: `linear-gradient(155deg, color-mix(in oklab, ${coverColor(source.id)} 86%, white) 0%, ${coverColor(source.id)} 58%, color-mix(in oklab, ${coverColor(source.id)} 78%, black) 100%)`,
      }}
    >
      <div
        className={cn(
          "source-cover-lines h-full flex-col justify-between p-1.5",
          isList ? "flex" : "hidden",
        )}
      >
        <span className="mt-1 block h-px w-3/4 bg-white/45" />
        <span className="mb-1 block h-px w-1/2 bg-white/30" />
      </div>
      {!isList && (
        <div
          className={cn(
            "source-cover-type flex h-full flex-col justify-between font-serif text-white/95",
            gridStyle.fallbackPadding,
          )}
        >
          <div className="min-w-0">
            <span className={gridStyle.fallbackTitle}>{source.title}</span>
            <span className={gridStyle.fallbackRule} />
          </div>
          {subtitle && <span className={gridStyle.fallbackAuthor}>{subtitle}</span>}
        </div>
      )}
      <span
        className="source-cover-sheen pointer-events-none absolute inset-0"
        aria-hidden="true"
      />
    </div>
  );

  const unavailable = offline && !readingLibrary.hasBook(source.id);
  const menuControl = shell.usesNativeChrome ? (
    <Button
      variant="ghost"
      size="icon"
      className={cn(
        "source-card-menu-trigger size-7 shrink-0 rounded-full text-ink2",
        !isList && "-mt-0.5 -mr-1",
      )}
      aria-label={t("library.sourceMenu", { title: source.title })}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        void openNativeMenu(rect.right, rect.bottom + 4);
      }}
    >
      <MoreHorizontalIcon className="size-4" />
    </Button>
  ) : (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            "source-card-menu-trigger size-7 shrink-0 rounded-full text-ink2",
            !isList && "-mt-0.5 -mr-1",
          )}
          aria-label={t("library.sourceMenu", { title: source.title })}
        >
          <MoreHorizontalIcon className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="grid gap-0.5">
          <span className="truncate font-medium text-ink2" title={origin}>
            {kindAndOrigin}
          </span>
          <span className="truncate">{dateLine}</span>
          {scanLabel !== undefined && (
            <span className={scanNeedsAttention ? "truncate text-warn" : "truncate"}>
              {scanLabel}
            </span>
          )}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={unavailable}
          onSelect={() => {
            navigate({ screen: "reader", sourceId: source.id });
          }}
        >
          <BookOpenIcon />
          {t("library.open")}
        </DropdownMenuItem>
        {canScan && (
          <DropdownMenuItem
            disabled={scanning || offline}
            onSelect={() => {
              void runScan();
            }}
          >
            <SearchIcon />
            {t("scan.action")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          disabled={offline}
          onSelect={() => {
            void checkForUpdate(t, source).then((text) => {
              onFeedback({ kind: "status", text });
            });
          }}
        >
          <RefreshCwIcon />
          {t("update.check")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {!shell.isMobileClient && (
          <DropdownMenuCheckboxItem
            checked={own}
            onCheckedChange={() => {
              setTrust(own ? "untrusted" : "ownWriting");
            }}
          >
            {t("trust.ownWriting")}
          </DropdownMenuCheckboxItem>
        )}
        <DropdownMenuCheckboxItem
          disabled={offline}
          checked={source.fiction}
          onCheckedChange={() => {
            setFiction(!source.fiction);
          }}
        >
          {t("fiction.label")}
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={offline}
          className="text-warn [&_svg]:text-warn"
          onSelect={() => {
            onRemove(source);
          }}
        >
          <Trash2Icon />
          {t("library.remove")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <li className={cn("min-w-0", unavailable && "opacity-55")}>
      <article
        className={
          isList
            ? cn("source-card source-row group flex items-center", listStyle.row)
            : "source-card group flex flex-col"
        }
        onContextMenu={(event) => {
          if (!shell.usesNativeChrome) return;
          event.preventDefault();
          void openNativeMenu(event.clientX, event.clientY);
        }}
      >
        {coverArt}

        {isList ? (
          <>
            <div className="min-w-0 flex-1">
              <h2 className={listStyle.title}>
                <a
                  href={unavailable ? undefined : `#/read/${source.id}`}
                  aria-disabled={unavailable || undefined}
                  title={source.title}
                  className="source-card-link block truncate text-inherit no-underline"
                >
                  {source.title}
                </a>
              </h2>
              {(unavailable || subtitle) && (
                <p className={listStyle.author}>
                  {unavailable ? t("library.notCached") : subtitle}
                </p>
              )}
            </div>
            {apple && <span className="shelf-date">{dateLine}</span>}
            {menuControl}
          </>
        ) : (
          <div className="mt-2.5 flex items-start gap-1 px-0.5">
            <div className="min-w-0 flex-1">
              <h2 className={gridStyle.title}>
                <a
                  href={unavailable ? undefined : `#/read/${source.id}`}
                  aria-disabled={unavailable || undefined}
                  title={source.title}
                  className="source-card-link line-clamp-2 text-inherit no-underline"
                >
                  {source.title}
                </a>
              </h2>
              {(unavailable || subtitle) && (
                <p className={gridStyle.author}>
                  {unavailable
                    ? t("library.notCached")
                    : apple && !authors && !showCoverImage
                      ? t.date(source.updatedAt ?? source.importedAt)
                      : subtitle}
                </p>
              )}
            </div>
            {menuControl}
          </div>
        )}
      </article>
    </li>
  );
}

function ImportOutcomes({
  outcomes,
  onDismiss,
}: {
  outcomes: readonly ImportOutcome[];
  onDismiss: (id: number) => void;
}) {
  const t = useT();
  return (
    <ul className="mx-auto m-0 flex w-full max-w-[780px] list-none flex-col gap-2 p-0">
      {outcomes.map((outcome) => (
        <li
          key={outcome.id}
          className="flex items-start gap-2.5 rounded-[14px] border border-line bg-surface px-4 py-2.5 text-[13px] shadow-[var(--card-shadow)]"
        >
          <div className="min-w-0 flex-1">
            <ImportOutcomeText outcome={outcome} />
          </div>
          {outcome.state === "done" && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 rounded-full"
              onClick={() => {
                onDismiss(outcome.id);
              }}
            >
              {t("action.dismiss")}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function ImportOutcomeText({ outcome }: { outcome: ImportOutcome }) {
  const t = useT();
  const { text, tone, warnings } = describeOutcome(t, outcome);
  if (warnings.length === 0) return <span className={tone}>{text}</span>;
  return (
    <details>
      <summary className="cursor-pointer">{text}</summary>
      <ul className="mt-1 max-h-40 overflow-y-auto pl-5 text-xs text-ink2">
        {warnings.map((warning, index) => (
          <li key={index} className="break-all">
            {warning}
          </li>
        ))}
      </ul>
    </details>
  );
}

function describeOutcome(t: Translator, outcome: ImportOutcome) {
  const response = outcome.response;
  if (outcome.state === "running")
    return { text: t("import.running", { name: outcome.label }), tone: "text-ink2", warnings: [] };
  if (outcome.failure !== undefined)
    return { text: outcome.failure, tone: "text-warn", warnings: [] };
  if (response === undefined) return { text: "", warnings: [] };
  if (!response.ok)
    return { text: describeImportError(t, response.error), tone: "text-warn", warnings: [] };
  const title = response.source.title;
  const warnings = response.warnings.map((warning) => describeWarning(t, warning));
  return {
    text:
      warnings.length === 0
        ? t("import.done", { title })
        : t.plural("import.doneWithWarnings", warnings.length, { title }),
    warnings,
  };
}

const COVER_COLORS = ["#6b4f3a", "#3d5a6c", "#526542", "#6e3e4d", "#484a6b", "#7c5e32", "#2c5f5a"];

/** A stable heritage cloth cover color for a source, derived from its ID. */
function coverHash(id: string): number {
  let hash = 0;
  for (const character of id) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  return hash;
}

function coverColor(id: string): string {
  return COVER_COLORS[coverHash(id) % COVER_COLORS.length] ?? "#555";
}
