import {
  blockText,
  childBlocks,
  inlineText,
  isLeafBlock,
  type Anchor,
  type Block,
  type LeafBlock,
  arrangementBlock,
  pointReferences,
  toggleReadingPatch,
  goalPatches,
  type Patch,
  type PatchLayer,
  type Transaction,
} from "@margent/document";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog.js";
import { GlassPill } from "../components/ui/glass.js";
import { call } from "../api.js";
import { navigate } from "../App.js";
import { useOffline } from "../ConnectionNotice.js";
import { useT } from "../i18n/i18n.js";
import { markAnalysis } from "../surface/reading-evidence.js";
import { citeSource } from "../surface/excerpt.js";
import { cn } from "../lib/utils.js";
import {
  readBlockedChip,
  renderChapter,
  type BlockedChip,
  type RenderContext,
} from "../surface/render.js";

export interface NoteEditorState {
  readonly anchor: Anchor;
  readonly expected?: Patch;
  readonly text: string;
}

export function paragraphs(text: string): Block[] {
  return text.split(/\n\s*\n/u).map((paragraph) => ({
    type: "paragraph",
    id: crypto.randomUUID(),
    content: [{ type: "text", text: paragraph }],
  }));
}

export function plainText(blocks: readonly Block[]): string {
  return blocks
    .map((block) => (isLeafBlock(block) ? blockText(block) : plainText(childBlocks(block))))
    .join("\n\n");
}

/**
 * Renders the patch list (all patches or detached patches) inside the centered Folio workbench.
 */
export function PatchListTab({
  sourceId,
  readOnly,
  mode,
  layer,
  detached,
  inactiveRanges,
  context,
  onCloseFolio,
  onInspect,
  onStartReanchor,
  onDeleteDetached,
  submit,
  onLink,
  onBlocked,
}: {
  readonly sourceId: string;
  readonly readOnly: boolean;
  readonly mode: "all" | "detached";
  readonly layer: PatchLayer;
  readonly detached: ReadonlySet<string>;
  readonly inactiveRanges: ReadonlySet<string> | undefined;
  readonly context: RenderContext;
  readonly onCloseFolio: () => void;
  readonly onInspect: (id: string) => void;
  readonly onStartReanchor: (patch: Patch) => void;
  readonly onDeleteDetached: (patch: Patch) => void;
  readonly submit: (transaction: Transaction) => Promise<boolean>;
  readonly onLink: (link: HTMLAnchorElement) => void;
  readonly onBlocked?: (blocked: BlockedChip) => void;
}) {
  const t = useT();
  const entries = layer.patches.filter((entry) => mode !== "detached" || detached.has(entry.id));

  const followLink = (link: HTMLAnchorElement): void => {
    if (link.dataset["external"] === undefined) {
      onCloseFolio();
    }
    onLink(link);
  };

  if (entries.length === 0) {
    return (
      <p className="m-0 rounded-[12px] border border-line bg-paper px-4 py-8 text-center text-[13px] text-ink2">
        {t("patch.empty")}
      </p>
    );
  }

  return (
    <div className="grid gap-3">
      {entries.map((entry) => (
        <section
          key={entry.id}
          className={cn(
            "patch-list-entry rounded-[14px] border border-line bg-paper p-4 transition-[border-color,opacity]",
            !entry.enabled && "patch-list-entry-paused",
          )}
          data-author={entry.author}
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="m-0 flex items-center gap-2 text-[12.5px] font-semibold tracking-[-0.005em]">
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: "var(--author-line)" }}
              />
              <span>
                {t(`patch.author.${entry.author}`)} · {t(`patch.${entry.operation}`)}
              </span>
            </h3>
            {!entry.enabled && (
              <span className="rounded-full border border-line bg-chrome/80 px-2 py-0.5 text-[11px] font-medium text-ink3">
                {t("rules.paused")}
              </span>
            )}
          </div>
          {entry.enabled && inactiveRanges?.has(entry.id) && (
            <p className="text-xs text-ink2">{t("range.inactive")}</p>
          )}
          {entry.anchor.quote.trim() !== "" && <blockquote>{entry.anchor.quote}</blockquote>}
          {detached.has(entry.id) && (
            <FormerPassage sourceId={sourceId} anchor={entry.anchor} onOpen={onCloseFolio} />
          )}
          <PatchContent
            patch={entry}
            context={context}
            onLink={followLink}
            onBlocked={(blocked) => {
              onCloseFolio();
              onBlocked?.(blocked);
            }}
          />
          <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-line/70 pt-3">
            {!readOnly && detached.has(entry.id) && (
              <>
                <Button
                  size="sm"
                  variant="prominent"
                  className="h-7 rounded-full px-3 text-[12px]"
                  onClick={() => {
                    onStartReanchor(entry);
                  }}
                >
                  {t("patch.reanchor")}
                </Button>
                {entry.operation !== "conversation" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 rounded-full px-3 text-[12px]"
                    onClick={() => {
                      void submit({
                        operations: [{ type: "remove", patchId: entry.id, expected: entry }],
                      }).then((success) => {
                        if (success) onDeleteDetached(entry);
                      });
                    }}
                  >
                    {t("patch.delete")}
                  </Button>
                )}
              </>
            )}
            {entry.operation !== "conversation" && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 rounded-full px-3 text-[12px]"
                onClick={() => {
                  onInspect(entry.id);
                }}
              >
                {t("patch.editDetails")}
              </Button>
            )}
            {!readOnly && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 rounded-full px-3 text-[12px]"
                onClick={() => {
                  void submit(toggleReadingPatch(layer, entry));
                }}
              >
                {t(entry.enabled ? "patch.disable" : "patch.enable")}
              </Button>
            )}
          </div>
        </section>
      ))}
    </div>
  );
}

/** Modal inspection sheet for a single patch. */
export function PatchInspectDialog({
  layer,
  patch,
  readOnly,
  context,
  onClose,
  onEditNote,
  submit,
  onLink,
  onBlocked,
}: {
  readonly layer: PatchLayer;
  readonly patch: Patch | undefined;
  readonly readOnly: boolean;
  readonly context: RenderContext;
  readonly onClose: () => void;
  readonly onEditNote: (editor: NoteEditorState) => void;
  readonly submit: (transaction: Transaction) => Promise<boolean>;
  readonly onLink: (link: HTMLAnchorElement) => void;
  readonly onBlocked?: (blocked: BlockedChip) => void;
}) {
  const t = useT();
  const followLink = (link: HTMLAnchorElement): void => {
    if (link.dataset["external"] === undefined) onClose();
    onLink(link);
  };
  return (
    <Dialog
      open={patch !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent closeLabel={t("action.close")}>
        <DialogTitle>{patch === undefined ? "" : t(`patch.${patch.operation}`)}</DialogTitle>
        <DialogDescription>
          {patch?.operation === "guide"
            ? patch.goal
            : patch?.operation === "reorder" && patch.anchor.figureAsset
              ? t("reading.illustration")
              : patch?.anchor.quote}
        </DialogDescription>
        {patch !== undefined && (
          <div className="grid gap-3" data-author={patch.author}>
            <p className="m-0 flex items-center gap-2 text-[12.5px] font-semibold">
              <span
                aria-hidden="true"
                className="size-2 rounded-full"
                style={{ backgroundColor: "var(--author-line)" }}
              />
              {t(`patch.author.${patch.author}`)}
            </p>
            {"points" in patch && patch.previousVersion && (
              <div className="text-sm text-warn">{t("reading.previous")}</div>
            )}
            <div className="rounded-[12px] border border-line bg-paper p-3">
              <PatchContent
                patch={patch}
                context={context}
                onLink={followLink}
                onBlocked={(blocked) => {
                  onClose();
                  onBlocked?.(blocked);
                }}
              />
            </div>
            {!readOnly && (
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="prominent"
                  className="rounded-full"
                  onClick={() => {
                    void submit(toggleReadingPatch(layer, patch));
                  }}
                >
                  {t(patch.enabled ? "patch.disable" : "patch.enable")}
                </Button>
                {patch.author === "agent" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="rounded-full"
                    disabled={!patch.enabled}
                    onClick={() => {
                      void submit(toggleReadingPatch(layer, patch));
                    }}
                  >
                    {t("patch.revert")}
                  </Button>
                )}
                {patch.author === "agent" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="rounded-full"
                    onClick={() => {
                      void submit({
                        operations: [
                          { type: "setPinned", patchId: patch.id, pinned: !patch.pinned },
                        ],
                      });
                    }}
                  >
                    {t(patch.pinned ? "patch.unpin" : "patch.pin")}
                  </Button>
                )}
                {patch.operation === "marginNote" && patch.author === "reader" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="rounded-full"
                    onClick={() => {
                      onEditNote({
                        anchor: patch.anchor,
                        expected: patch,
                        text: plainText(patch.note),
                      });
                    }}
                  >
                    {t("patch.edit")}
                  </Button>
                )}
                {patch.operation !== "conversation" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="rounded-full text-warn hover:text-warn"
                    onClick={() => {
                      void submit({
                        operations: (patch.operation === "guide" && patch.trigger.kind === "goal"
                          ? goalPatches(layer, patch.trigger.goalId)
                          : [patch]
                        ).map((item) => ({ type: "remove", patchId: item.id, expected: item })),
                      }).then((success) => {
                        if (success) onClose();
                      });
                    }}
                  >
                    {t("patch.delete")}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Modal editor for creating or updating a reader margin note. */
export function NoteEditorDialog({
  editor,
  saving,
  onChange,
  onSave,
  onClose,
}: {
  readonly editor: NoteEditorState | undefined;
  readonly saving: boolean;
  readonly onChange: (text: string) => void;
  readonly onSave: () => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  return (
    <Dialog
      open={editor !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent closeLabel={t("action.close")}>
        <DialogTitle>
          {t(editor?.expected === undefined ? "patch.addNote" : "patch.edit")}
        </DialogTitle>
        <DialogDescription>{editor?.anchor.quote}</DialogDescription>
        <label htmlFor="note-text" className="text-xs font-semibold text-ink2">
          {t("patch.marginNote")}
        </label>
        <textarea
          id="note-text"
          className="note-editor"
          autoFocus
          value={editor?.text ?? ""}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="rounded-full" onClick={onClose}>
            {t("rules.cancel")}
          </Button>
          <Button
            variant="prominent"
            className="rounded-full"
            disabled={saving || editor?.text.trim() === ""}
            onClick={onSave}
          >
            {t("patch.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Floating Liquid Glass status pills for re-anchoring and deleted-patch Undo. */
export function PatchStatusToasts({
  abovePageFoot = false,
  reanchoring,
  deleted,
  onCancelReanchor,
  onUndoDelete,
  onDismissDeleted,
}: {
  readonly abovePageFoot?: boolean;
  readonly reanchoring: Patch | undefined;
  readonly deleted: Patch | undefined;
  readonly onCancelReanchor: () => void;
  readonly onUndoDelete: () => void;
  readonly onDismissDeleted: () => void;
}) {
  const t = useT();
  return (
    <>
      {reanchoring !== undefined && (
        <div className="fixed top-[60px] left-1/2 z-40 -translate-x-1/2">
          <GlassPill className="px-3.5 py-1.5">
            <div role="status" className="flex items-center gap-3 text-[13px] text-ink">
              <span>{t("patch.reanchorPrompt")}</span>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 rounded-full px-2.5 text-[12px]"
                onClick={onCancelReanchor}
              >
                {t("patch.cancelReanchor")}
              </Button>
            </div>
          </GlassPill>
        </div>
      )}
      {deleted !== undefined && (
        <div
          className={cn(
            "fixed left-1/2 z-40 -translate-x-1/2",
            abovePageFoot ? "bottom-16" : "bottom-4",
          )}
        >
          <GlassPill className="px-3.5 py-1.5">
            <div role="status" className="flex items-center gap-2.5 text-[13px] text-ink">
              <span>{t("patch.deleted")}</span>
              <Button
                size="sm"
                variant="prominent"
                className="h-7 rounded-full px-3 text-[12px]"
                onClick={onUndoDelete}
              >
                {t("patch.undoDelete")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 rounded-full px-2.5 text-[12px]"
                onClick={onDismissDeleted}
              >
                {t("action.dismiss")}
              </Button>
            </div>
          </GlassPill>
        </div>
      )}
    </>
  );
}

export function PatchContent({
  patch,
  context,
  onLink,
  onBlocked,
}: {
  patch: Patch;
  context: RenderContext;
  onLink: (link: HTMLAnchorElement) => void;
  onBlocked?: (blocked: BlockedChip) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const t = useT();
  useEffect(() => {
    const blocks =
      patch.operation === "marginNote"
        ? patch.note
        : patch.operation === "popover"
          ? patch.body
          : patch.operation === "insertBlocks"
            ? patch.blocks
            : [];
    if (patch.operation === "exercise") {
      if (ref.current) ref.current.textContent = patch.question + " " + patch.answer;
    } else if ("points" in patch) {
      ref.current?.replaceChildren(
        ...renderChapter({ id: "", title: "", blocks: [arrangementBlock(patch)] }, context).element
          .childNodes,
      );
      if (ref.current && (patch.operation === "trace" || patch.operation === "argument"))
        markAnalysis(ref.current, patch, t);
      const references = patch.points.flatMap(pointReferences);
      for (const [index, link] of Array.from(
        ref.current?.querySelectorAll<HTMLAnchorElement>("a[data-location]") ?? [],
      ).entries()) {
        const reference = references[index];
        if (reference) citeSource(link, reference);
      }
    } else if (patch.operation === "layout") {
      if (ref.current)
        ref.current.textContent = [
          patch.name,
          ...patch.groups.map((group) => group.name),
          ...patch.moves.map((move) => move.section.quote + " → " + move.destination.quote),
        ]
          .filter(Boolean)
          .join(" · ");
    } else if (patch.operation === "reorder") {
      if (ref.current)
        ref.current.textContent = [patch.anchor, ...patch.following]
          .map(({ quote, figureAsset }) => (figureAsset ? t("reading.illustration") : quote))
          .join(" → ");
    } else if (patch.operation === "rewrite") {
      if (ref.current !== null) ref.current.textContent = inlineText(patch.replacement);
    } else
      ref.current?.replaceChildren(
        ...renderChapter({ id: "", title: "", blocks }, context).element.childNodes,
      );
  }, [patch, context, t]);
  return (
    // Links in patch content are rendered as in the document and followed by the reader, not by
    // the browser, which would replace the application's route with the link's fragment.
    <div
      ref={ref}
      className="patch-content"
      data-author={patch.author}
      data-patch={patch.id}
      onClick={(event) => {
        if (!(event.target instanceof Element)) return;
        const blocked = readBlockedChip(event.target);
        if (blocked !== undefined) {
          event.preventDefault();
          onBlocked?.(blocked);
          return;
        }
        const link = event.target.closest("a");
        if (link === null) return;
        event.preventDefault();
        onLink(link);
      }}
    />
  );
}

/**
 * The passage a detached patch referred to: the block of the version its anchor was written on,
 * with the quotation marked, the date of that version, and a link that opens it there.
 */
function FormerPassage({
  sourceId,
  anchor,
  onOpen,
}: {
  sourceId: string;
  anchor: Anchor;
  onOpen: () => void;
}) {
  const t = useT();
  const offline = useOffline();
  const [passage, setPassage] = useState<
    { versionId: string; date?: number; text: string; current: boolean } | null | undefined
  >();
  useEffect(() => {
    if (offline) return;
    const request = { cancelled: false };
    void (async () => {
      try {
        const located = await call("locate", { sourceId, blockId: anchor.blockId }, null);
        if (located === null) throw new Error("not found");
        const [chapter, versions] = await Promise.all([
          call(
            "versionChapter",
            { sourceId, versionId: located.versionId, chapterId: located.chapterId },
            null,
          ),
          call("versions", { sourceId }, null),
        ]);
        const block =
          chapter === null ? undefined : findLeaf(chapter.chapter.blocks, anchor.blockId);
        if (block === undefined) throw new Error("not found");
        const version = versions?.versions.find((entry) => entry.id === located.versionId);
        if (!request.cancelled)
          setPassage({
            versionId: located.versionId,
            ...(version === undefined ? {} : { date: version.importedAt }),
            text: blockText(block),
            current: version?.current ?? false,
          });
      } catch {
        if (!request.cancelled) setPassage(null);
      }
    })();
    return () => {
      request.cancelled = true;
    };
  }, [sourceId, anchor.blockId, offline]);
  if (passage === undefined) return null;
  if (passage === null) return <p className="former-passage">{t("patch.formerUnavailable")}</p>;
  const start = passage.text.indexOf(anchor.quote);
  return (
    <figure className="former-passage" data-former-passage>
      <figcaption>
        {passage.date === undefined ? "" : t("patch.formerPassage", { date: t.date(passage.date) })}
      </figcaption>
      <p>
        {start < 0 ? (
          passage.text
        ) : (
          <>
            {passage.text.slice(0, start)}
            <mark>{anchor.quote}</mark>
            {passage.text.slice(start + anchor.quote.length)}
          </>
        )}
      </p>
      {!passage.current && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1 rounded-full"
          disabled={offline}
          onClick={() => {
            onOpen();
            navigate({
              screen: "reader",
              sourceId,
              versionId: passage.versionId,
              blockId: anchor.blockId,
            });
          }}
        >
          {t("patch.openVersion")}
        </Button>
      )}
    </figure>
  );
}

function findLeaf(blocks: readonly Block[], id: string): LeafBlock | undefined {
  for (const block of blocks) {
    if (isLeafBlock(block)) {
      if (block.id === id) return block;
    } else {
      const found = findLeaf(childBlocks(block), id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}
