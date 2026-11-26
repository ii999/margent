/**
 * The reader's decisions on actions that the gate on untrusted content denied, and the scan of a
 * source that was not scanned at import.
 */

import type { Block } from "@interleaf/document";
import { Type, type Static } from "typebox";
import { Id } from "./library.js";

const ItemId = Type.String({ minLength: 1, maxLength: 200 });

/**
 * Allows a blocked link or image in an agent patch. The service shows the link, or fetches the
 * image, and commits the changed patch under `transactionId`, so undo restores the blocked state.
 */
export const AllowPatchItemRequest = Type.Object({
  versionId: Id,
  transactionId: Type.String({ minLength: 1, maxLength: 200 }),
  itemId: ItemId,
});
export type AllowPatchItemRequest = Static<typeof AllowPatchItemRequest>;

/** Allows a blocked link or image in a popover that the reader has not pinned or dismissed. */
export const AllowPopoverItemRequest = Type.Object({ itemId: ItemId });
export type AllowPopoverItemRequest = Static<typeof AllowPopoverItemRequest>;

/** The popover's body after the item was allowed. */
export const AllowPopoverItemResponse = Type.Object({
  body: Type.Unsafe<Block[]>(Type.Array(Type.Object({}))),
});
export type AllowPopoverItemResponse = Static<typeof AllowPopoverItemResponse>;

/**
 * Why an item was not allowed: the patch, popover, or item does not exist, the version is not the
 * current one, the transaction no longer applies, or the image could not be fetched.
 */
export const AllowRejection = Type.Union([
  Type.Object({ error: Type.Literal("notFound") }),
  Type.Object({ error: Type.Literal("versionMismatch"), versionId: Id }),
  Type.Object({ error: Type.Literal("rejected") }),
  Type.Object({ error: Type.Literal("fetchFailed"), reason: Type.String() }),
]);
export type AllowRejection = Static<typeof AllowRejection>;

/** Why a scan could not start: no model has a credential, or the source needs no scan. */
export const ScanRejection = Type.Union([
  Type.Object({ error: Type.Literal("notFound") }),
  Type.Object({ error: Type.Literal("noCredential") }),
  Type.Object({ error: Type.Literal("notNeeded") }),
]);
export type ScanRejection = Static<typeof ScanRejection>;

/** The address of an image that the service fetched for agent output in a source. */
export const FETCHED_PATH = "/api/sources/:sourceId/fetched/:writer/:name";
export const FetchedName = Type.String({ pattern: "^[0-9a-f]{32}\\.(png|jpg|gif|webp|avif|svg)$" });

/** The address of a fetched image whose `asset` is `<writer>/<name>`. */
export function fetchedPath(sourceId: string, asset: string): string {
  return `/api/sources/${sourceId}/fetched/${asset}`;
}
