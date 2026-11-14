/**
 * Settings of the service installation.
 */

import { Type, type Static } from "typebox";

export const Settings = Type.Object({
  /** The library folder. */
  library: Type.String(),
  /** Absolute paths of the folders and files that the reader has marked as their own writing. */
  ownWriting: Type.Array(Type.String()),
});
export type Settings = Static<typeof Settings>;

/** Replaces the list of folders and files marked as the reader's own writing. */
export const OwnWritingRequest = Type.Object({
  ownWriting: Type.Array(Type.String({ minLength: 1 }), { maxItems: 1000 }),
});
export type OwnWritingRequest = Static<typeof OwnWritingRequest>;
