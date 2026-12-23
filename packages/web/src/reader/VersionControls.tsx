/**
 * The versions of a source in the reader: the Folio tab that lists them and checks for a newer
 * one, the bar above an earlier version, and the notice after the window moved to a new version.
 */

import type { SourceSummary, VersionSummary } from "@margent/protocol";
import { CheckCircle2Icon, HistoryIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { call } from "../api.js";
import { useOffline } from "../ConnectionNotice.js";
import { navigate, type VersionUpdate } from "../App.js";
import { Button } from "../components/ui/button.js";
import { GlassPill } from "../components/ui/glass.js";
import { useT } from "../i18n/i18n.js";
import { checkForUpdate } from "../library/describe.js";

/** The versions of a source, read when `revision` changes; undefined until read or on failure. */
export function useVersions(
  sourceId: string,
  revision: unknown,
  enabled = true,
): readonly VersionSummary[] | undefined {
  const [loaded, setLoaded] = useState<{
    readonly sourceId: string;
    readonly versions: readonly VersionSummary[];
  }>();
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    call("versions", { sourceId }, null).then(
      (response) => {
        if (!cancelled && response !== null) setLoaded({ sourceId, versions: response.versions });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [sourceId, revision, enabled]);
  return loaded?.sourceId === sourceId ? loaded.versions : undefined;
}

/** Versions tab rendered inside the centered Folio workbench. */
export function VersionsTab({
  source,
  shownVersion,
  versions,
  onChecked,
  onNavigate,
}: {
  readonly source: SourceSummary;
  /** The version the window shows. */
  readonly shownVersion: string | undefined;
  /** The source's versions, fetched by the Folio while it is open; undefined while loading. */
  readonly versions: readonly VersionSummary[] | undefined;
  readonly onChecked: (notice: string) => void;
  readonly onNavigate: () => void;
}) {
  const t = useT();
  const [checking, setChecking] = useState(false);

  return (
    <div className="grid gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-line bg-paper p-3.5">
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[13px] font-medium text-ink">{source.title}</p>
        </div>
        <Button
          variant="prominent"
          size="sm"
          className="rounded-full"
          disabled={checking}
          onClick={() => {
            setChecking(true);
            void checkForUpdate(t, source)
              .then((notice) => {
                onChecked(notice);
                onNavigate();
              })
              .finally(() => {
                setChecking(false);
              });
          }}
        >
          <RefreshCwIcon className="size-3.5" />
          {t("update.check")}
        </Button>
      </div>

      {versions !== undefined && versions.length <= 1 && (
        <p className="m-0 rounded-[12px] border border-line bg-paper px-4 py-6 text-center text-[13px] text-ink2">
          {t("versions.onlyOne")}
        </p>
      )}

      {versions !== undefined && versions.length > 1 && (
        <div className="settings-group">
          {[...versions].reverse().map((version) => {
            const isShown = version.id === shownVersion;
            return (
              <div key={version.id} className="settings-row">
                <div className="flex min-w-0 items-center gap-2.5">
                  {version.current ? (
                    <CheckCircle2Icon className="size-4 shrink-0 text-accent" aria-hidden="true" />
                  ) : (
                    <HistoryIcon className="size-4 shrink-0 text-ink3" aria-hidden="true" />
                  )}
                  <span className="truncate text-[13px] font-medium text-ink">
                    {version.current
                      ? t("versions.current", { date: t.date(version.importedAt) })
                      : t.date(version.importedAt)}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant={isShown ? "inset" : "outline"}
                  className="rounded-full"
                  disabled={isShown}
                  onClick={() => {
                    onNavigate();
                    navigate(
                      version.current
                        ? { screen: "reader", sourceId: source.id }
                        : { screen: "reader", sourceId: source.id, versionId: version.id },
                    );
                  }}
                >
                  {version.current ? t("versions.openCurrent") : t("patch.openVersion")}
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The banner above an earlier version, which is read-only. */
export function EarlierVersionBar({
  sourceId,
  versionId,
}: {
  sourceId: string;
  versionId: string;
}) {
  const t = useT();
  const offline = useOffline();
  const versions = useVersions(sourceId, versionId, !offline);
  const version = versions?.find((entry) => entry.id === versionId);
  return (
    <GlassPill className="mx-auto max-w-[min(740px,100%)] px-3.5 py-1.5">
      <div role="status" className="flex w-full flex-wrap items-center gap-3 text-[13px] text-ink">
        <HistoryIcon className="size-4 shrink-0 text-ink2" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          {version === undefined
            ? t("versions.savedEarlier")
            : t("versions.earlier", { date: t.date(version.importedAt) })}
        </span>
        <Button
          size="sm"
          variant="prominent"
          className="h-7 rounded-full px-3 text-[12px]"
          onClick={() => {
            navigate({ screen: "reader", sourceId });
          }}
        >
          {t("versions.openCurrent")}
        </Button>
      </div>
    </GlassPill>
  );
}

/** The notice after the window moved to a new version of its source. */
export function UpdateNotice({
  update,
  detachedNow,
  onShowDetached,
  onDismiss,
}: {
  update: VersionUpdate;
  /** The patches detached in the window now, once its layer has arrived and is composed. */
  detachedNow: number | undefined;
  onShowDetached: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  // Patches that the reader re-anchored or deleted since the update no longer count.
  const detached = Math.min(update.detached, detachedNow ?? update.detached);
  const sentences = [t("update.notice")];
  if (detached > 0) sentences.push(t.plural("update.detached", detached));
  else if (update.reanchored > 0 || update.detached > 0) sentences.push(t("update.moved"));
  if (update.rulesLeft > 0) sentences.push(t.plural("update.rulesLeft", update.rulesLeft));
  return (
    <GlassPill className="mx-auto max-w-[min(760px,100%)] px-3.5 py-1.5">
      <div
        role="status"
        className="flex w-full flex-wrap items-center gap-2.5 text-[13px] text-ink"
      >
        <span className="min-w-0 flex-1">{sentences.join(" ")}</span>
        {detached > 0 && (
          <Button
            size="sm"
            variant="inset"
            className="h-7 rounded-full px-3 text-[12px]"
            onClick={onShowDetached}
          >
            {t("update.showDetached")}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="h-7 rounded-full px-2.5 text-[12px]"
          onClick={onDismiss}
        >
          {t("action.dismiss")}
        </Button>
      </div>
    </GlassPill>
  );
}
