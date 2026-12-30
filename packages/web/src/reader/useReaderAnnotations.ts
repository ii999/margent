/** The reader's own highlights and notes, and moving a detached annotation to another passage. */

import type { Anchor, Patch, PatchLayer, PatchOperation } from "@margent/document";
import { useState } from "react";
import type { LayerSession } from "../layer-session.js";
import { paragraphs, type NoteEditorState } from "./PatchControls.js";

/**
 * Moves `patch` to `anchor`. Moving a detached transform to another block also moves the patches
 * that depend on it, keeping their transform chain and quotations intact in the same undoable
 * transaction.
 */
function reanchorOperations(layer: PatchLayer, patch: Patch, anchor: Anchor): PatchOperation[] {
  const current = layer.patches.find((entry) => entry.id === patch.id) ?? patch;
  const operations: PatchOperation[] = [
    { type: "replace", expected: current, patch: { ...current, anchor } },
  ];
  if (current.kind !== "transform" || current.anchor.blockId === anchor.blockId) return operations;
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
  return operations;
}

export function useReaderAnnotations(session: LayerSession, clearSelection: () => void) {
  const [editor, setEditor] = useState<NoteEditorState>();
  const [saving, setSaving] = useState(false);
  const [reanchoring, setReanchoring] = useState<Patch>();
  const [deleted, setDeleted] = useState<Patch>();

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
    return session.change({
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

  const highlight = async (anchor: Anchor): Promise<void> => {
    if (await add(anchor)) clearSelection();
  };

  const saveNote = async (): Promise<void> => {
    if (editor === undefined || editor.text.trim() === "") return;
    setSaving(true);
    const { expected } = editor;
    const success =
      expected?.operation === "marginNote"
        ? await session.change({
            operations: [
              {
                type: "replace",
                expected,
                patch: { ...expected, note: paragraphs(editor.text) },
              },
            ],
          })
        : await add(editor.anchor, editor.text);
    setSaving(false);
    if (success) {
      setEditor(undefined);
      clearSelection();
    }
  };

  /** Moves the annotation being reanchored to the passage the reader selected. */
  const reanchorTo = async (anchor: Anchor): Promise<void> => {
    if (reanchoring === undefined) return;
    const operations = reanchorOperations(session.layer, reanchoring, anchor);
    if (await session.change({ operations })) {
      setReanchoring(undefined);
      clearSelection();
    }
  };

  const undoDelete = (): void => {
    if (deleted === undefined) return;
    setDeleted(undefined);
    void session.change({ operations: [{ type: "add", patch: deleted }] });
  };

  return {
    editor,
    setEditor,
    saving,
    saveNote,
    highlight,
    reanchoring,
    setReanchoring,
    reanchorTo,
    deleted,
    setDeleted,
    undoDelete,
  };
}
