/** The outside link or image that the gate blocked and whose details card is open. */

import { useCallback, useState } from "react";
import { call } from "../api.js";
import type { Translator } from "../i18n/i18n.js";
import type { LayerSession } from "../layer-session.js";
import type { BlockedChip } from "../surface/render.js";
import { describeAllowError, type ActiveBlockedItem } from "./AgentControls.js";
import type { OperationTracker } from "./operations.js";

export function useBlockedItem({
  sourceId,
  versionId,
  session,
  tracker,
  t,
}: {
  sourceId: string;
  versionId: string | undefined;
  session: LayerSession;
  tracker: OperationTracker;
  t: Translator;
}) {
  const [item, setItem] = useState<ActiveBlockedItem>();
  const [error, setError] = useState<string>();
  const [allowing, setAllowing] = useState(false);

  const open = useCallback((chip: BlockedChip, target: ActiveBlockedItem["target"]) => {
    const { left, top, bottom } = chip.element.getBoundingClientRect();
    setError(undefined);
    setItem({
      kind: chip.kind,
      itemId: chip.itemId,
      address: chip.address,
      reason: chip.reason,
      target,
      rect: { left, top, bottom },
    });
  }, []);
  /** Opens the card of an item in a patch, or in the popover of `operationId`. */
  const openInDocument = useCallback(
    (chip: BlockedChip, operationId?: string) => {
      const { patchId } = chip;
      if (operationId === undefined && patchId === undefined) return;
      open(
        chip,
        operationId !== undefined
          ? { kind: "popover", operationId }
          : { kind: "patch", patchId: patchId ?? "" },
      );
      // A popover in the top layer would cover the card, which is an ordinary fixed element.
      chip.element.closest<HTMLElement>("[popover]")?.hidePopover();
    },
    [open],
  );
  const openInConversation = useCallback(
    (chip: BlockedChip, conversationId: string, messageId: string) => {
      open(chip, { kind: "conversation", conversationId, messageId });
    },
    [open],
  );
  const close = useCallback(() => {
    setItem(undefined);
    setError(undefined);
  }, []);
  /** Closes the card when its item belongs to a conversation that was deleted. */
  const forgetConversation = useCallback((id: string) => {
    setItem((current) =>
      current?.target.kind === "conversation" && current.target.conversationId === id
        ? undefined
        : current,
    );
  }, []);

  const allow = async (): Promise<void> => {
    if (item === undefined) return;
    const { target, itemId } = item;
    setAllowing(true);
    setError(undefined);
    try {
      if (target.kind === "patch") {
        const version = session.versionId ?? versionId;
        if (version === undefined) return;
        const transactionId = crypto.randomUUID();
        session.expect(transactionId);
        await call(
          "allowPatchItem",
          { sourceId, patchId: target.patchId },
          { versionId: version, transactionId, itemId },
        );
      } else if (target.kind === "conversation") {
        const { conversationId, messageId } = target;
        await call("allowConversationItem", { sourceId, conversationId, messageId }, { itemId });
      } else {
        const { operationId } = target;
        const response = await call("allowPopoverItem", { operationId }, { itemId });
        if (response !== null) tracker.setPopoverBody(operationId, response.body);
      }
      setItem(undefined);
    } catch (cause) {
      setError(describeAllowError(t, cause));
    } finally {
      setAllowing(false);
    }
  };

  return {
    item,
    error,
    allowing,
    openInDocument,
    openInConversation,
    close,
    forgetConversation,
    allow,
  };
}
