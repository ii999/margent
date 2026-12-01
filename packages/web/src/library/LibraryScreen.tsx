import type { ImportInput, ImportResponse, SourceSummary } from "@margent/protocol";
import {
  BookOpenIcon,
  FileIcon,
  FolderIcon,
  GlobeIcon,
  MoreHorizontalIcon,
  PenLineIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { call, isSourceRemoved, ServiceError } from "../api.js";
import { navigate, type AppContext } from "../App.js";
import { ConnectionNotice } from "../ConnectionNotice.js";
import { Button } from "../components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.js";
import { GlassPill } from "../components/ui/glass.js";
import { SegmentedControl } from "../components/ui/segmented.js";
import { useT } from "../i18n/i18n.js";
import { isBookKind } from "../reader/view-mode.js";
import { shell, type LibraryFilter, type NativeMenuItem } from "../shell.js";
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
import { ReleaseNotice, WelcomePanel } from "./LibraryNotices.js";
import { SettingsDialog } from "./SettingsDialog.js";

/** The outcome of one import, shown until the reader dismisses it. */
interface ImportOutcome {
  readonly id: number;
  readonly label: string;
  readonly state: "running" | "done";
  readonly response?: ImportResponse;
  readonly failure?: string;
}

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

export function LibraryScreen({ app }: { app: AppContext }) {
  const t = useT();
  const [sources, setSources] = useState<SourceSummary[] | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [outcomes, setOutcomes] = useState<ImportOutcome[]>([]);
  const [dialog, setDialog] = useState<"address" | "file" | "folder" | "settings" | undefined>();
  const [removing, setRemoving] = useState<SourceSummary | undefined>();
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [search, setSearch] = useState("");

  const load = useCallback(() => {
    call("library", {}, null).then(
      (response) => {
        setSources(response?.sources ?? []);
        setLoadFailed(false);
      },
      () => {
        setLoadFailed(true);
      },
    );
  }, []);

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
      const label = input.kind === "address" ? input.url : (input.path.split("/").at(-1) ?? "");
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
          if (action.kind === "address") setDialog("address");
          else void chooseAndImport(action.kind);
          break;
        default:
          break;
      }
    });
  }, [chooseAndImport]);

  const requestRemove = useCallback(
    async (source: SourceSummary) => {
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
        setSources((current) => current?.filter((entry) => entry.id !== source.id));
      } catch (error) {
        if (isSourceRemoved(error) || (error instanceof ServiceError && error.status === 404)) {
          setSources((current) => current?.filter((entry) => entry.id !== source.id));
        } else {
          app.setNotice(t("library.removeFailed"));
        }
      }
    },
    [app, t],
  );

  const visibleSources = useMemo(() => {
    if (sources === undefined) return undefined;
    const query = search.trim().toLowerCase();
    return sources.filter((source) => {
      if (!matchesFilter(source, filter)) return false;
      if (query === "") return true;
      return (
        source.title.toLowerCase().includes(query) ||
        source.authors.some((author) => author.toLowerCase().includes(query)) ||
        originLabel(source).toLowerCase().includes(query)
      );
    });
  }, [sources, filter, search]);

  const usesNative = shell.usesNativeChrome;
  const hasTopBanner =
    app.connectionState !== "connected" || app.notice !== undefined || outcomes.length > 0;

  return (
    <div className="paper-canvas relative flex h-full w-full flex-col overflow-hidden bg-paper">
      <div className="top-edge-fade" aria-hidden="true" />

      {!usesNative && (
        <header className="pointer-events-none fixed inset-x-0 top-0 z-30 flex items-center justify-between gap-3 px-5 py-2.5 select-none">
          <div className="pointer-events-auto flex items-center gap-3">
            <h1 className="m-0 font-serif text-[17px] font-semibold tracking-tight text-ink">
              {t("library.title")}
            </h1>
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

          <div className="pointer-events-auto flex items-center gap-2">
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

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="prominent" size="sm" className="h-9 rounded-full px-3.5 shadow-sm">
                  <PlusIcon className="size-3.5" />
                  {t("import.menu")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void chooseAndImport("file")}>
                  <FileIcon />
                  {t("import.file")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void chooseAndImport("folder")}>
                  <FolderIcon />
                  {t("import.folder")}
                </DropdownMenuItem>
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

            <GlassPill className="p-1">
              <Button
                variant="ghost"
                size="icon"
                className="size-7 rounded-full text-ink"
                aria-label={t("settings.title")}
                title={`${t("settings.title")} (⌘,)`}
                onClick={() => {
                  if (!shell.openSettings("general")) {
                    setDialog("settings");
                  }
                }}
              >
                <SettingsIcon className="size-4" />
              </Button>
            </GlassPill>
          </div>
        </header>
      )}

      <main className="relative min-h-0 flex-1 overflow-y-auto px-6 pt-[74px] pb-14 sm:px-9">
        {usesNative && <h1 className="sr-only">{t("library.title")}</h1>}

        <div
          className={
            hasTopBanner
              ? "mx-auto mb-6 grid max-w-[1120px] gap-2.5"
              : "mx-auto mb-4 grid max-w-[1120px] gap-2.5 empty:mb-0"
          }
        >
          <ConnectionNotice state={app.connectionState} />
          <ReleaseNotice app={app} />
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
          {outcomes.length > 0 && (
            <ImportOutcomes
              outcomes={outcomes}
              onDismiss={(id) => {
                setOutcomes((current) => current.filter((outcome) => outcome.id !== id));
              }}
            />
          )}
        </div>

        {loadFailed && <p className="text-center text-warn">{t("library.loadFailed")}</p>}

        <WelcomePanel
          app={app}
          sources={sources}
          onImport={(kind) => {
            if (kind === "address") setDialog("address");
            else void chooseAndImport(kind);
          }}
        />

        {sources?.length === 0 && (
          <div className="mx-auto mt-20 max-w-md rounded-[18px] border border-line bg-surface/80 px-8 py-10 text-center text-ink2 shadow-[var(--card-shadow)]">
            <BookOpenIcon className="mx-auto mb-3.5 size-9 text-ink3" />
            <p className="mb-1.5 font-serif text-[17px] font-semibold text-ink">
              {t("library.empty.title")}
            </p>
            <p className="m-0 text-[13.5px] leading-relaxed">{t("library.empty.body")}</p>
          </div>
        )}

        {sources !== undefined && sources.length > 0 && visibleSources?.length === 0 && (
          <p className="mt-16 text-center text-[13.5px] text-ink3">{t("library.noMatches")}</p>
        )}

        {visibleSources !== undefined && visibleSources.length > 0 && (
          <ul className="mx-auto grid max-w-[1120px] list-none grid-cols-[repeat(auto-fill,minmax(310px,1fr))] gap-4 p-0">
            {visibleSources.map((source) => (
              <SourceCard
                key={source.id}
                source={source}
                onRemove={(entry) => {
                  void requestRemove(entry);
                }}
              />
            ))}
          </ul>
        )}
      </main>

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
        onOpenChange={(open) => {
          setDialog(open ? "settings" : undefined);
        }}
      />
      {removing !== undefined && (
        <RemoveSourceDialog
          source={removing}
          onClose={() => {
            setRemoving(undefined);
          }}
          onRemoved={() => {
            setRemoving(undefined);
            setSources((current) => current?.filter((source) => source.id !== removing.id));
          }}
        />
      )}
    </div>
  );
}

/** Asks the reader to confirm the removal of a source, with Cancel as the default. */
function RemoveSourceDialog({
  source,
  onClose,
  onRemoved,
}: {
  source: SourceSummary;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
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
            disabled={busy}
          >
            {t("library.removeConfirm")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SourceCard({
  source,
  onRemove,
}: {
  source: SourceSummary;
  onRemove: (source: SourceSummary) => void;
}) {
  const t = useT();
  const [scanError, setScanError] = useState<string | undefined>();
  const [scanning, setScanning] = useState(false);
  const [updateNotice, setUpdateNotice] = useState<string | undefined>();
  const own = source.trust === "ownWriting";
  const scanLabel = own ? undefined : describeScanStatus(t, source.scan);
  const canScan = !own && (source.scan.state === "notScanned" || source.scan.state === "failed");
  const setTrust = (trust: "ownWriting" | "untrusted"): void => {
    void call("setSourceTrust", { sourceId: source.id }, { trust });
  };
  const setFiction = (fiction: boolean): void => {
    void call("setSourceFiction", { sourceId: source.id }, { fiction });
  };
  const runScan = async (): Promise<void> => {
    setScanning(true);
    setScanError(undefined);
    try {
      await call("scanSource", { sourceId: source.id }, null);
    } catch (error) {
      setScanError(describeScanError(t, error));
    } finally {
      setScanning(false);
    }
  };

  const openNativeMenu = async (x: number, y: number): Promise<void> => {
    const items: NativeMenuItem[] = [
      { id: "open", title: t("library.open"), symbol: "book" },
      ...(canScan ? [{ id: "scan", title: t("scan.action"), symbol: "magnifyingglass" }] : []),
      { id: "update", title: t("update.check"), symbol: "arrow.clockwise" },
      {
        id: "trust",
        title: t(own ? "trust.unmarkSource" : "trust.markSource"),
        symbol: "pencil.line",
        separatorBefore: true,
      },
      {
        id: "fiction",
        title: t(source.fiction ? "fiction.unmark" : "fiction.mark"),
        symbol: "book.closed",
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
        void checkForUpdate(t, source).then(setUpdateNotice);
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

  return (
    <li
      className="group relative rounded-[14px] border border-line bg-surface p-4 text-left text-ink shadow-[var(--card-shadow)] transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-[var(--card-shadow-hover)]"
      onContextMenu={(event) => {
        if (!shell.usesNativeChrome) return;
        event.preventDefault();
        void openNativeMenu(event.clientX, event.clientY);
      }}
    >
      <button
        type="button"
        className="grid w-full cursor-pointer grid-cols-[58px_1fr] gap-4 pr-7 text-left text-ink"
        onClick={() => {
          navigate({ screen: "reader", sourceId: source.id });
        }}
      >
        <span
          aria-hidden
          className="relative flex h-[80px] w-[58px] flex-col justify-between overflow-hidden rounded-[3px_7px_7px_3px] p-2 font-serif text-[10px] leading-[1.2] font-semibold text-white/95 shadow-[inset_4px_0_0_rgb(0_0_0/22%),inset_6px_0_0_rgb(255_255_255/14%),0_3px_8px_rgb(0_0_0/14%)]"
          style={{
            background: `linear-gradient(155deg, color-mix(in oklab, ${coverColor(source.id)} 86%, white) 0%, ${coverColor(source.id)} 58%, color-mix(in oklab, ${coverColor(source.id)} 78%, black) 100%)`,
          }}
        >
          <span className="line-clamp-4">{source.title}</span>
          <span className="h-[1px] w-5 bg-white/35" />
        </span>
        <span className="min-w-0">
          <span className="block font-serif text-[15.5px] leading-snug font-semibold text-ink">
            {source.title}
          </span>
          {source.authors.length > 0 && (
            <span className="mt-0.5 block truncate text-[12.5px] text-ink2">
              {source.authors.join(", ")}
            </span>
          )}
          <span className="mt-2.5 flex flex-wrap gap-1.5 text-[11px] text-ink2">
            <span className="rounded-full border border-line bg-paper px-2 py-0.5">
              {kindLabel(t, source.kind)}
            </span>
            {own && (
              <span className="inline-flex items-center gap-1 rounded-full border border-reader-line/50 bg-reader-tint px-2 py-0.5 text-reader">
                <PenLineIcon className="size-3" />
                {t("trust.ownWriting")}
              </span>
            )}
            {source.fiction && (
              <span className="rounded-full border border-line bg-paper px-2 py-0.5">
                {t("fiction.label")}
              </span>
            )}
          </span>
          <span className="mt-2 block truncate text-[11.5px] text-ink3">
            {source.updatedAt === undefined
              ? t("library.importedFrom", {
                  origin: originLabel(source),
                  date: t.date(source.importedAt),
                })
              : t("library.updated", {
                  origin: originLabel(source),
                  date: t.date(source.updatedAt),
                })}
          </span>
          {scanLabel !== undefined && (
            <span className="mt-1 block text-[11.5px] text-ink2">{scanLabel}</span>
          )}
        </span>
      </button>

      {updateNotice !== undefined && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2.5 pl-[74px]">
          <p role="status" className="m-0 min-w-0 flex-1 text-xs text-ink2">
            {updateNotice}
          </p>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 rounded-full"
            onClick={() => {
              setUpdateNotice(undefined);
            }}
          >
            {t("action.dismiss")}
          </Button>
        </div>
      )}

      {(canScan || scanError !== undefined) && (
        <div className="mt-3 flex flex-wrap items-center gap-2 pl-[74px]">
          {canScan && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 rounded-full px-3 text-[12px]"
              disabled={scanning}
              onClick={() => {
                void runScan();
              }}
            >
              {t("scan.action")}
            </Button>
          )}
          {scanError !== undefined && (
            <p role="alert" className="m-0 min-w-0 flex-1 text-xs text-warn">
              {scanError}
            </p>
          )}
        </div>
      )}

      {shell.usesNativeChrome ? (
        <Button
          variant="ghost"
          size="icon"
          className="absolute top-2.5 right-2.5 size-7 rounded-full text-ink2 opacity-75 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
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
              className="absolute top-2.5 right-2.5 size-7 rounded-full text-ink2 opacity-75 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
              aria-label={t("library.sourceMenu", { title: source.title })}
            >
              <MoreHorizontalIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() => {
                navigate({ screen: "reader", sourceId: source.id });
              }}
            >
              <BookOpenIcon />
              {t("library.open")}
            </DropdownMenuItem>
            {canScan && (
              <DropdownMenuItem
                onSelect={() => {
                  void runScan();
                }}
              >
                {t("scan.action")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onSelect={() => {
                void checkForUpdate(t, source).then(setUpdateNotice);
              }}
            >
              <RefreshCwIcon />
              {t("update.check")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {own ? (
              <DropdownMenuItem
                onSelect={() => {
                  setTrust("untrusted");
                }}
              >
                <PenLineIcon />
                {t("trust.unmarkSource")}
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                onSelect={() => {
                  setTrust("ownWriting");
                }}
              >
                <PenLineIcon />
                {t("trust.markSource")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onSelect={() => {
                setFiction(!source.fiction);
              }}
            >
              <BookOpenIcon />
              {t(source.fiction ? "fiction.unmark" : "fiction.mark")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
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
      )}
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
  if (outcome.state === "running") {
    return <span className="text-ink2">{t("import.running", { name: outcome.label })}</span>;
  }
  if (outcome.failure !== undefined) {
    return <span className="text-warn">{outcome.failure}</span>;
  }
  const response = outcome.response;
  if (response === undefined) {
    return null;
  }
  if (!response.ok) {
    return <span className="text-warn">{describeImportError(t, response.error)}</span>;
  }
  if (response.warnings.length === 0) {
    return <span>{t("import.done", { title: response.source.title })}</span>;
  }
  return (
    <details>
      <summary className="cursor-pointer">
        {t.plural("import.doneWithWarnings", response.warnings.length, {
          title: response.source.title,
        })}
      </summary>
      <ul className="mt-1 max-h-40 overflow-y-auto pl-5 text-xs text-ink2">
        {response.warnings.map((warning, index) => (
          <li key={index} className="break-all">
            {describeWarning(t, warning)}
          </li>
        ))}
      </ul>
    </details>
  );
}

const COVER_COLORS = ["#6b4f3a", "#3d5a6c", "#526542", "#6e3e4d", "#484a6b", "#7c5e32", "#2c5f5a"];

/** A stable heritage cloth cover color for a source, derived from its ID. */
function coverColor(id: string): string {
  let hash = 0;
  for (const character of id) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  return COVER_COLORS[hash % COVER_COLORS.length] ?? "#555";
}
