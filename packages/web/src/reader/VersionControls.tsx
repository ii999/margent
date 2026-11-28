/**
 * The versions of a source in the reader: the menu that lists them and checks for a newer one,
 * the bar above an earlier version, and the notice after the window moved to a new version.
 */

import type { SourceSummary, VersionSummary } from "@interleaf/protocol";
import { HistoryIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { call } from "../api.js";
import { navigate, type VersionUpdate } from "../App.js";
import { Button } from "../components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.js";
import { useT } from "../i18n/i18n.js";
import { checkForUpdate } from "../library/describe.js";

/** The versions of a source, read when `revision` changes; undefined until read or on failure. */
export function useVersions(
  sourceId: string,
  revision: unknown,
): readonly VersionSummary[] | undefined {
  const [versions, setVersions] = useState<readonly VersionSummary[]>();
  useEffect(() => {
    let cancelled = false;
    call("versions", { sourceId }, null).then(
      (response) => {
        if (!cancelled && response !== null) setVersions(response.versions);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [sourceId, revision]);
  return versions;
}

export function VersionMenu({
  source,
  shownVersion,
  onChecked,
}: {
  source: SourceSummary;
  /** The version the window shows. */
  shownVersion: string | undefined;
  onChecked: (notice: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const versions = useVersions(source.id, open ? source.versionId : undefined);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm">
          <HistoryIcon />
          {t("versions.menu")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          onSelect={() => {
            void checkForUpdate(t, source).then(onChecked);
          }}
        >
          <RefreshCwIcon />
          {t("update.check")}
        </DropdownMenuItem>
        {versions !== undefined && versions.length > 1 && <DropdownMenuSeparator />}
        {versions !== undefined &&
          versions.length > 1 &&
          [...versions].reverse().map((version) => (
            <DropdownMenuItem
              key={version.id}
              disabled={version.id === shownVersion}
              onSelect={() => {
                navigate(
                  version.current
                    ? { screen: "reader", sourceId: source.id }
                    : { screen: "reader", sourceId: source.id, versionId: version.id },
                );
              }}
            >
              {version.current
                ? t("versions.current", { date: t.date(version.importedAt) })
                : t.date(version.importedAt)}
            </DropdownMenuItem>
          ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The bar above an earlier version, which is read-only. */
export function EarlierVersionBar({
  sourceId,
  versionId,
}: {
  sourceId: string;
  versionId: string;
}) {
  const t = useT();
  const versions = useVersions(sourceId, versionId);
  const version = versions?.find((entry) => entry.id === versionId);
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 border-b border-line bg-chrome px-4 py-2 text-[13px]"
    >
      <span className="min-w-0 flex-1">
        {version === undefined ? "" : t("versions.earlier", { date: t.date(version.importedAt) })}
      </span>
      <Button
        size="sm"
        onClick={() => {
          navigate({ screen: "reader", sourceId });
        }}
      >
        {t("versions.openCurrent")}
      </Button>
    </div>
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
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 border-b border-line bg-chrome px-4 py-2 text-[13px]"
    >
      <span className="min-w-0 flex-1">{sentences.join(" ")}</span>
      {detached > 0 && (
        <Button size="sm" variant="outline" onClick={onShowDetached}>
          {t("update.showDetached")}
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={onDismiss}>
        {t("action.dismiss")}
      </Button>
    </div>
  );
}
