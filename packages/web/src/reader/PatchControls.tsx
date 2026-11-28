import {
  blockText,
  childBlocks,
  inlineText,
  isLeafBlock,
  type Anchor,
  type Block,
  type LeafBlock,
  type Patch,
  type PatchLayer,
  type PatchOperation,
  type Transaction,
} from "@interleaf/document";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog.js";
import { call } from "../api.js";
import { navigate } from "../App.js";
import { useT } from "../i18n/i18n.js";
import {
  readBlockedChip,
  renderChapter,
  type BlockedChip,
  type RenderContext,
} from "../surface/render.js";

export function PatchControls({
  sourceId,
  readOnly = false,
  showDetached = 0,
  layer,
  detached,
  selected,
  inspected,
  onInspect,
  onClearSelection,
  submit,
  context,
  onLink,
  onBlocked,
  selectionActions,
  firstSelectionAction,
}: {
  sourceId: string;
  /** An earlier version: the patches are shown and none can be changed. */
  readOnly?: boolean;
  /** Opens the list of detached patches each time it grows. */
  showDetached?: number;
  layer: PatchLayer;
  detached: ReadonlySet<string>;
  selected: Anchor | undefined;
  inspected: string | undefined;
  onInspect: (id: string | undefined) => void;
  onClearSelection: () => void;
  submit: (transaction: Transaction) => Promise<boolean>;
  context: RenderContext;
  /** Follows a link in patch content; dialogs close first when it leads into the document. */
  onLink: (link: HTMLAnchorElement) => void;
  onBlocked?: (blocked: BlockedChip) => void;
  /** The agent's actions for the selection, shown after the reader's own. */
  selectionActions?: ReactNode;
  firstSelectionAction?: ReactNode;
}) {
  const t = useT();
  const followLink = (link: HTMLAnchorElement): void => {
    if (link.dataset["external"] === undefined) {
      setList(undefined);
      onInspect(undefined);
    }
    onLink(link);
  };
  const [list, setList] = useState<"all" | "detached" | undefined>();
  const [editor, setEditor] = useState<
    { anchor: Anchor; expected?: Patch; text: string } | undefined
  >();
  const [saving, setSaving] = useState(false);
  /** The detached patch the reader is choosing a passage for. */
  const [reanchoring, setReanchoring] = useState<Patch>();
  /** The patch the reader deleted from the detached list, which Undo adds again. */
  const [deleted, setDeleted] = useState<Patch>();
  useEffect(() => {
    if (showDetached > 0) setList("detached");
  }, [showDetached]);
  const reanchor = async (patch: Patch, anchor: Anchor): Promise<void> => {
    const current = layer.patches.find((entry) => entry.id === patch.id) ?? patch;
    const operations: PatchOperation[] = [
      { type: "replace", expected: current, patch: { ...current, anchor } },
    ];
    // Moving a detached transform to another block also moves the patches that depend on it,
    // keeping their transform chain and quotations intact in the same undoable transaction.
    if (current.kind === "transform" && current.anchor.blockId !== anchor.blockId) {
      const moved = new Set<string>([current.id]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const entry of layer.patches) {
          if (moved.has(entry.id)) continue;
          if (entry.anchor.transformId !== undefined && moved.has(entry.anchor.transformId)) {
            moved.add(entry.id);
            grew = true;
            operations.push({
              type: "replace",
              expected: entry,
              patch: { ...entry, anchor: { ...entry.anchor, blockId: anchor.blockId } },
            });
          }
        }
      }
    }
    const success = await submit({ operations });
    if (success) {
      setReanchoring(undefined);
      onClearSelection();
    }
  };
  const patch = layer.patches.find((entry) => entry.id === inspected);
  const add = async (anchor: Anchor, note?: string): Promise<boolean> => {
    const header = {
      id: crypto.randomUUID(),
      anchor,
      author: "reader" as const,
      trigger: { kind: "readerAction" as const },
      enabled: true,
      pinned: false,
      createdAt: Date.now(),
      kind: "annotation" as const,
    };
    return submit({
      operations: [
        {
          type: "add",
          patch:
            note === undefined
              ? { ...header, operation: "highlight" }
              : { ...header, operation: "marginNote", note: paragraphs(note) },
        },
      ],
    });
  };
  const save = async (): Promise<void> => {
    if (editor === undefined || editor.text.trim() === "") return;
    setSaving(true);
    const expected = editor.expected;
    const success =
      expected?.operation === "marginNote"
        ? await submit({
            operations: [
              { type: "replace", expected, patch: { ...expected, note: paragraphs(editor.text) } },
            ],
          })
        : await add(editor.anchor, editor.text);
    setSaving(false);
    if (success) {
      setEditor(undefined);
      onClearSelection();
    }
  };
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          setList("all");
        }}
      >
        {t("patch.layer")}
      </Button>
      {detached.size > 0 && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setList("detached");
          }}
        >
          {t("patch.detached", { count: detached.size })}
        </Button>
      )}
      {reanchoring !== undefined && (
        <div
          role="status"
          className="fixed top-14 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-line bg-surface px-4 py-2 text-[13px] shadow-md"
        >
          <span>{t("patch.reanchorPrompt")}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setReanchoring(undefined);
            }}
          >
            {t("patch.cancelReanchor")}
          </Button>
        </div>
      )}
      {deleted !== undefined && !layer.patches.some((entry) => entry.id === deleted.id) && (
        <div
          role="status"
          className="fixed bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-line bg-surface px-4 py-2 text-[13px] shadow-md"
        >
          <span>{t("patch.deleted")}</span>
          <Button
            size="sm"
            onClick={() => {
              const patch = deleted;
              setDeleted(undefined);
              void submit({ operations: [{ type: "add", patch }] });
            }}
          >
            {t("patch.undoDelete")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setDeleted(undefined);
            }}
          >
            {t("action.dismiss")}
          </Button>
        </div>
      )}
      {reanchoring !== undefined && selected !== undefined && (
        <div
          className="selection-actions"
          role="toolbar"
          aria-label={t("patch.selection")}
          onPointerDown={(event) => {
            event.preventDefault();
          }}
        >
          <Button
            onClick={() => {
              void reanchor(reanchoring, selected);
            }}
          >
            {t("patch.anchorHere")}
          </Button>
        </div>
      )}
      {reanchoring === undefined &&
        !readOnly &&
        (selected !== undefined || firstSelectionAction) && (
          <div
            className="selection-actions"
            role="toolbar"
            aria-label={t("patch.selection")}
            onBlur={(event) => {
              if (
                !event.currentTarget.contains(event.relatedTarget) &&
                !event.relatedTarget?.closest(".explanation-card") &&
                window.getSelection()?.isCollapsed
              ) {
                onClearSelection();
              }
            }}
            onPointerDown={(event) => {
              event.preventDefault();
            }}
          >
            {firstSelectionAction}
            {selected !== undefined && (
              <>
                <Button
                  onClick={() => {
                    void add(selected).then((success) => {
                      if (success) onClearSelection();
                    });
                  }}
                >
                  {t("patch.highlight")}
                </Button>
                <Button
                  onClick={() => {
                    setEditor({ anchor: selected, text: "" });
                  }}
                >
                  {t("patch.addNote")}
                </Button>
                {selectionActions}
              </>
            )}
          </div>
        )}
      <Dialog
        open={list !== undefined}
        onOpenChange={(open) => {
          if (!open) setList(undefined);
        }}
      >
        <DialogContent closeLabel={t("action.close")}>
          <DialogTitle>
            {list === "detached" ? t("patch.detached", { count: detached.size }) : t("patch.layer")}
          </DialogTitle>
          <DialogDescription>{t("patch.layerDescription")}</DialogDescription>
          {layer.patches
            .filter((entry) => list !== "detached" || detached.has(entry.id))
            .map((entry) => (
              <section key={entry.id} className="patch-list-entry" data-author={entry.author}>
                <h3>
                  {t(`patch.author.${entry.author}`)} · {t(`patch.${entry.operation}`)}
                </h3>
                <blockquote>{entry.anchor.quote}</blockquote>
                {detached.has(entry.id) && (
                  <FormerPassage
                    sourceId={sourceId}
                    anchor={entry.anchor}
                    onOpen={() => {
                      setList(undefined);
                    }}
                  />
                )}
                <PatchContent
                  patch={entry}
                  context={context}
                  onLink={followLink}
                  onBlocked={(blocked) => {
                    setList(undefined);
                    onInspect(undefined);
                    onBlocked?.(blocked);
                  }}
                />
                <div className="flex flex-wrap gap-2">
                  {!readOnly && detached.has(entry.id) && (
                    <>
                      <Button
                        onClick={() => {
                          setReanchoring(entry);
                          setList(undefined);
                          onClearSelection();
                        }}
                      >
                        {t("patch.reanchor")}
                      </Button>
                      {entry.operation !== "conversation" && (
                        <Button
                          variant="outline"
                          onClick={() => {
                            void submit({
                              operations: [{ type: "remove", patchId: entry.id, expected: entry }],
                            }).then((success) => {
                              if (!success) return;
                              setDeleted(entry);
                              setList(undefined);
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
                      variant="outline"
                      onClick={() => {
                        onInspect(entry.id);
                        setList(undefined);
                      }}
                    >
                      {t("patch.editDetails")}
                    </Button>
                  )}
                  {!readOnly && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        void submit({
                          operations: [
                            { type: "setEnabled", patchId: entry.id, enabled: !entry.enabled },
                          ],
                        });
                      }}
                    >
                      {t(entry.enabled ? "patch.disable" : "patch.enable")}
                    </Button>
                  )}
                </div>
              </section>
            ))}
          {layer.patches.length === 0 && <p>{t("patch.empty")}</p>}
        </DialogContent>
      </Dialog>
      <Dialog
        open={patch !== undefined && editor === undefined}
        onOpenChange={(open) => {
          if (!open) onInspect(undefined);
        }}
      >
        <DialogContent closeLabel={t("action.close")}>
          <DialogTitle>{patch === undefined ? "" : t(`patch.${patch.operation}`)}</DialogTitle>
          <DialogDescription>{patch?.anchor.quote}</DialogDescription>
          {patch !== undefined && (
            <div data-author={patch.author}>
              <p>{t(`patch.author.${patch.author}`)}</p>
              <PatchContent
                patch={patch}
                context={context}
                onLink={followLink}
                onBlocked={(blocked) => {
                  onInspect(undefined);
                  onBlocked?.(blocked);
                }}
              />
              {!readOnly && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() => {
                      void submit({
                        operations: [
                          { type: "setEnabled", patchId: patch.id, enabled: !patch.enabled },
                        ],
                      });
                    }}
                  >
                    {t(patch.enabled ? "patch.disable" : "patch.enable")}
                  </Button>
                  {patch.author === "agent" && (
                    <Button
                      variant="outline"
                      disabled={!patch.enabled}
                      onClick={() => {
                        void submit({
                          operations: [{ type: "setEnabled", patchId: patch.id, enabled: false }],
                        });
                      }}
                    >
                      {t("patch.revert")}
                    </Button>
                  )}
                  {patch.author === "agent" && (
                    <Button
                      variant="outline"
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
                      variant="outline"
                      onClick={() => {
                        setEditor({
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
                      variant="outline"
                      onClick={() => {
                        void submit({
                          operations: [{ type: "remove", patchId: patch.id, expected: patch }],
                        }).then((success) => {
                          if (success) onInspect(undefined);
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
      <Dialog
        open={editor !== undefined}
        onOpenChange={(open) => {
          if (!open) setEditor(undefined);
        }}
      >
        <DialogContent closeLabel={t("action.close")}>
          <DialogTitle>
            {t(editor?.expected === undefined ? "patch.addNote" : "patch.edit")}
          </DialogTitle>
          <DialogDescription>{editor?.anchor.quote}</DialogDescription>
          <label htmlFor="note-text">{t("patch.marginNote")}</label>
          <textarea
            id="note-text"
            className="note-editor"
            value={editor?.text ?? ""}
            onChange={(event) => {
              setEditor((current) =>
                current === undefined ? undefined : { ...current, text: event.target.value },
              );
            }}
          />
          <Button
            disabled={saving || editor?.text.trim() === ""}
            onClick={() => {
              void save();
            }}
          >
            {t("patch.save")}
          </Button>
        </DialogContent>
      </Dialog>
    </>
  );
}

function paragraphs(text: string): Block[] {
  return text.split(/\n\s*\n/u).map((paragraph) => ({
    type: "paragraph",
    id: crypto.randomUUID(),
    content: [{ type: "text", text: paragraph }],
  }));
}
function plainText(blocks: readonly Block[]): string {
  return blocks
    .map((block) => (isLeafBlock(block) ? blockText(block) : plainText(childBlocks(block))))
    .join("\n\n");
}
function PatchContent({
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
  useEffect(() => {
    const blocks =
      patch.operation === "marginNote"
        ? patch.note
        : patch.operation === "popover"
          ? patch.body
          : patch.operation === "insertBlocks"
            ? patch.blocks
            : [];
    if (patch.operation === "rewrite") {
      if (ref.current !== null) ref.current.textContent = inlineText(patch.replacement);
    } else
      ref.current?.replaceChildren(
        ...renderChapter({ id: "", title: "", blocks }, context).element.childNodes,
      );
  }, [patch, context]);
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
  const [passage, setPassage] = useState<
    { versionId: string; date?: number; text: string; current: boolean } | null | undefined
  >();
  useEffect(() => {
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
  }, [sourceId, anchor.blockId]);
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
