import {
  blockText,
  childBlocks,
  inlineText,
  isLeafBlock,
  type Anchor,
  type Block,
  type Patch,
  type PatchLayer,
  type Transaction,
} from "@interleaf/document";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog.js";
import { useT } from "../i18n/i18n.js";
import {
  readBlockedChip,
  renderChapter,
  type BlockedChip,
  type RenderContext,
} from "../surface/render.js";

export function PatchControls({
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
      {(selected !== undefined || firstSelectionAction) && (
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
                {patch.operation === "popover" && (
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
