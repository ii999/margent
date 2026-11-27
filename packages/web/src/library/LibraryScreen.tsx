import type { ImportInput, ImportResponse, SourceSummary } from "@interleaf/protocol";
import {
  BookOpenIcon,
  FileIcon,
  FolderIcon,
  GlobeIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  PenLineIcon,
  PlusIcon,
  SettingsIcon,
  Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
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
import { useT } from "../i18n/i18n.js";
import { shell } from "../shell.js";
import {
  describeImportError,
  describeScanError,
  describeScanStatus,
  checkForUpdate,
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

export function LibraryScreen({ app }: { app: AppContext }) {
  const t = useT();
  const [sources, setSources] = useState<SourceSummary[] | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [outcomes, setOutcomes] = useState<ImportOutcome[]>([]);
  const [dialog, setDialog] = useState<"address" | "file" | "folder" | "settings" | undefined>();
  const [removing, setRemoving] = useState<SourceSummary | undefined>();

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

  return (
    <div className="grid h-full grid-rows-[auto_auto_1fr]">
      <header className="flex h-12 items-center gap-2 border-b border-line bg-chrome px-4">
        <h1 className="m-0 text-sm font-semibold">{t("library.title")}</h1>
        <div className="flex-1" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm">
              <PlusIcon />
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
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("settings.title")}
          title={t("settings.title")}
          onClick={() => {
            setDialog("settings");
          }}
        >
          <SettingsIcon />
        </Button>
      </header>

      <div>
        <ConnectionNotice state={app.connectionState} />
        <ReleaseNotice app={app} />
        {app.notice !== undefined && (
          <div
            role="status"
            className="flex items-center gap-2 border-b border-line bg-surface px-4 py-2.5 text-[13px]"
          >
            <p className="m-0 min-w-0 flex-1">{app.notice}</p>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                app.setNotice(undefined);
              }}
            >
              {t("action.dismiss")}
            </Button>
          </div>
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

      <main className="overflow-y-auto px-8 pt-7 pb-10">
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
          <div className="mx-auto mt-16 max-w-md text-center text-ink2">
            <BookOpenIcon className="mx-auto mb-3 size-8 text-ink3" />
            <p className="mb-1 text-[15px] font-semibold text-ink">{t("library.empty.title")}</p>
            <p>{t("library.empty.body")}</p>
          </div>
        )}
        {sources !== undefined && sources.length > 0 && (
          <ul className="mx-auto grid max-w-[1100px] list-none grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3.5 p-0">
            {sources.map((source) => (
              <SourceCard key={source.id} source={source} onRemove={setRemoving} />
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
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {t("agent.cancel")}
          </Button>
          <Button variant="destructive" onClick={() => void remove()} disabled={busy}>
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
  return (
    <li className="relative rounded-[10px] border border-line bg-surface p-3.5 text-left text-ink hover:border-ink3">
      <button
        type="button"
        className="grid w-full cursor-pointer grid-cols-[56px_1fr] gap-3.5 pr-7 text-left text-ink"
        onClick={() => {
          navigate({ screen: "reader", sourceId: source.id });
        }}
      >
        <span
          aria-hidden
          className="h-[76px] w-14 overflow-hidden rounded-[3px_6px_6px_3px] p-1.5 font-serif text-[10px] leading-tight font-semibold text-white shadow-[inset_3px_0_0_rgb(0_0_0/18%)]"
          style={{ background: coverColor(source.id) }}
        >
          {source.title}
        </span>
        <span className="min-w-0">
          <span className="block font-serif text-[15px] leading-snug font-semibold">
            {source.title}
          </span>
          {source.authors.length > 0 && (
            <span className="block text-xs text-ink2">{source.authors.join(", ")}</span>
          )}
          <span className="mt-2 flex flex-wrap gap-1.5 text-[11px] text-ink2">
            <span className="rounded-full border border-line px-2">
              {kindLabel(t, source.kind)}
            </span>
            {own && (
              <span className="inline-flex items-center gap-1 rounded-full border border-reader-line bg-reader-tint px-2 text-reader">
                <PenLineIcon className="size-3" />
                {t("trust.ownWriting")}
              </span>
            )}
            {source.fiction && (
              <span className="rounded-full border border-line px-2">{t("fiction.label")}</span>
            )}
          </span>
          <span className="mt-1.5 block truncate text-[11px] text-ink3">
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
            <span className="mt-1 block text-[11px] text-ink2">{scanLabel}</span>
          )}
        </span>
      </button>
      {updateNotice !== undefined && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 pl-[70px]">
          <p role="status" className="m-0 min-w-0 flex-1 text-xs text-ink2">
            {updateNotice}
          </p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setUpdateNotice(undefined);
            }}
          >
            {t("action.dismiss")}
          </Button>
        </div>
      )}
      {(canScan || scanError !== undefined) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 pl-[70px]">
          {canScan && (
            <Button
              variant="outline"
              size="sm"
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
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="absolute top-2 right-2 size-7"
            aria-label={t("library.sourceMenu", { title: source.title })}
          >
            <MoreHorizontalIcon />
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
    <ul className="m-0 flex list-none flex-col gap-1.5 border-b border-line bg-surface px-4 py-2.5">
      {outcomes.map((outcome) => (
        <li key={outcome.id} className="flex items-start gap-2 text-[13px]">
          <div className="min-w-0 flex-1">
            <ImportOutcomeText outcome={outcome} />
          </div>
          {outcome.state === "done" && (
            <Button
              variant="ghost"
              size="sm"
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

const COVER_COLORS = ["#6b4f3a", "#3d5a6c", "#5a6b3d", "#6c3d4f", "#4a4a6b", "#7a5c2e", "#2f5d55"];

/** A stable color for a source's cover, derived from its ID. */
function coverColor(id: string): string {
  let hash = 0;
  for (const character of id) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  return COVER_COLORS[hash % COVER_COLORS.length] ?? "#555";
}
