import type { ComposedDocument, Patch, PatchLayer, Transaction } from "@margent/document";
import type { Rule, SourceSummary } from "@margent/protocol";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog.js";
import { ResponsiveTabBar, type ResponsiveTabOption } from "../components/ui/preference-select.js";
import { useOffline } from "../ConnectionNotice.js";
import { useT } from "../i18n/i18n.js";
import type { FolioTab } from "../shell.js";
import type { BlockedChip, RenderContext } from "../surface/render.js";
import { PatchListTab } from "./PatchControls.js";
import { DeleteRuleDialog, RuleListBody, type RuleListContentProps } from "./RuleControls.js";
import { useVersions, VersionsTab } from "./VersionControls.js";

/**
 * Centered document Folio workbench uniting Patches, Detached patches, Standing Rules, and
 * Source Versions under a top segmented tab bar.
 */
export function FolioDialog({
  tab,
  plan,
  notes,
  study,
  onTabChange,
  onClose,
  sourceId,
  source,
  shownVersion,
  readOnly,
  layer,
  detached,
  composed,
  context,
  ruleProps,
  onInspectPatch,
  onStartReanchor,
  onDeleteDetached,
  submit,
  onLink,
  onBlocked,
  onVersionChecked,
}: {
  readonly tab: FolioTab | undefined;
  readonly plan: ReactNode;
  readonly notes: ReactNode;
  readonly study: ReactNode;
  readonly onTabChange: (tab: FolioTab) => void;
  readonly onClose: () => void;
  readonly sourceId: string;
  readonly source: SourceSummary | undefined;
  readonly shownVersion: string | undefined;
  readonly readOnly: boolean;
  readonly layer: PatchLayer;
  readonly detached: ReadonlySet<string>;
  readonly composed: ComposedDocument | undefined;
  readonly context: RenderContext;
  readonly ruleProps: Omit<RuleListContentProps, "onRequestDelete">;
  readonly onInspectPatch: (id: string) => void;
  readonly onStartReanchor: (patch: Patch) => void;
  readonly onDeleteDetached: (patch: Patch) => void;
  readonly submit: (transaction: Transaction) => Promise<boolean>;
  readonly onLink: (link: HTMLAnchorElement) => void;
  readonly onBlocked?: (blocked: BlockedChip) => void;
  readonly onVersionChecked: (notice: string) => void;
}) {
  const t = useT();
  const offline = useOffline();
  const [deletingRule, setDeletingRule] = useState<Rule>();
  const tabpanelRef = useRef<HTMLDivElement>(null);

  const open = tab !== undefined;
  const activeTab =
    (readOnly && (tab === "plan" || tab === "study")) ||
    (offline && (tab === "rules" || tab === "versions"))
      ? "patches"
      : (tab ?? "patches");
  const versions = useVersions(
    sourceId,
    source?.versionId,
    open && !offline && source !== undefined,
  );
  const ruleCount = ruleProps.session.rules?.length ?? 0;

  useLayoutEffect(() => {
    if (tabpanelRef.current !== null) {
      tabpanelRef.current.scrollTop = 0;
    }
  }, [open, activeTab]);

  const options: ResponsiveTabOption<FolioTab>[] = [
    {
      value: "patches",
      label: t("patch.layer"),
      selectLabel:
        layer.patches.length > 0
          ? `${t("patch.layer")} (${String(layer.patches.length)})`
          : t("patch.layer"),
      ...(layer.patches.length > 0
        ? {
            badge: (
              <span className="text-[11px] leading-none font-normal text-ink3 tabular-nums">
                {layer.patches.length}
              </span>
            ),
          }
        : {}),
    },
    ...(detached.size > 0 || activeTab === "detached"
      ? [
          {
            value: "detached" as const,
            label: t("patch.detached", { count: detached.size }),
            selectLabel: t("patch.detached", { count: detached.size }),
          },
        ]
      : []),
    ...(!readOnly
      ? [
          {
            value: "plan" as const,
            label: t("reading.title"),
            selectLabel: t("reading.title"),
          },
          {
            value: "study" as const,
            label: t("study.title"),
            selectLabel: t("study.title"),
          },
          {
            value: "rules" as const,
            label: t("rules.button", { count: ruleCount }),
            selectLabel: t("rules.button", { count: ruleCount }),
          },
        ]
      : []),
    ...(!offline
      ? [
          {
            value: "versions" as const,
            label: t("versions.menu"),
            selectLabel: t("versions.menu"),
          },
        ]
      : []),
  ];

  const title = ((): string => {
    switch (activeTab) {
      case "patches":
        return t("patch.layer");
      case "detached":
        return t("patch.detached", { count: detached.size });
      case "study":
        return t("study.title");
      case "plan":
        return t("reading.title");
      case "rules":
        return t("rules.title");
      case "versions":
        return t("versions.menu");
    }
  })();

  const description = ((): string => {
    switch (activeTab) {
      case "patches":
      case "detached":
        return t("patch.layerDescription");
      case "study":
        return t("study.intro");
      case "plan":
        return t("reading.description");
      case "rules":
        return t("rules.description");
      case "versions":
        return t("versions.description");
    }
  })();

  return (
    <>
      <Dialog
        open={tab !== undefined}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent
          size="lg"
          closeLabel={t("action.close")}
          className="reading-folio h-[min(640px,85dvh)] max-[560px]:h-[min(680px,88dvh)] gap-4"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus({ preventScroll: true });
          }}
        >
          <div className="grid gap-3">
            <DialogTitle className="sr-only">{title}</DialogTitle>
            <ResponsiveTabBar
              className="folio-tabs"
              ariaLabel={t("reader.folioTabs")}
              value={activeTab}
              onValueChange={onTabChange}
              options={options}
            />
            <DialogDescription className={activeTab === "rules" ? undefined : "sr-only"}>
              {description}
            </DialogDescription>
          </div>

          <div ref={tabpanelRef} role="tabpanel" className="grid gap-3">
            {activeTab === "patches" && notes}
            {(activeTab === "patches" || activeTab === "detached") && (
              <PatchListTab
                sourceId={sourceId}
                readOnly={readOnly}
                mode={activeTab === "detached" ? "detached" : "all"}
                layer={layer}
                detached={detached}
                inactiveRanges={composed?.inactiveRanges}
                context={context}
                onCloseFolio={onClose}
                onInspect={(id) => {
                  onClose();
                  onInspectPatch(id);
                }}
                onStartReanchor={(patch) => {
                  onClose();
                  onStartReanchor(patch);
                }}
                onDeleteDetached={(patch) => {
                  onClose();
                  onDeleteDetached(patch);
                }}
                submit={submit}
                onLink={onLink}
                {...(onBlocked === undefined ? {} : { onBlocked })}
              />
            )}

            {activeTab === "study" && !readOnly && study}
            {activeTab === "plan" && !readOnly && plan}
            {activeTab === "rules" && !readOnly && (
              <RuleListBody {...ruleProps} composed={composed} onRequestDelete={setDeletingRule} />
            )}

            {activeTab === "versions" && source !== undefined && (
              <VersionsTab
                source={source}
                shownVersion={shownVersion}
                versions={versions}
                onChecked={onVersionChecked}
                onNavigate={onClose}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>

      <DeleteRuleDialog
        rule={deletingRule}
        layer={layer}
        onClose={() => {
          setDeletingRule(undefined);
        }}
        onDelete={async (rule) => {
          await ruleProps.session.remove(rule.id);
          setDeletingRule(undefined);
        }}
      />
    </>
  );
}
