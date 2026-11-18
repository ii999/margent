// The inputs of the policy module, gathered from the library: the addresses the reader wrote or a
// trusted source contains, and the indexes of the protected material.

import type { Library } from "../library/library.js";
import {
  addressesIn,
  canonicalAddress,
  ExactIndex,
  WinnowIndex,
  withoutAddresses,
} from "./material.js";
import type { PolicyInputs, PolicyMaterial } from "./policy.js";

/** The run of characters an address must share with the reader's own material to be denied. */
export const PRIVATE_RUN = 16;
/** The run of characters an address must share with another document to be denied. */
export const DOCUMENT_RUN = 32;
const WINDOW = 16;

/** The text and the addresses of a node of the block model or of a patch. */
export interface Content {
  readonly texts: string[];
  readonly addresses: string[];
}

/**
 * The text and the addresses of any part of the block model or of a patch. An anchor's quotation
 * is source text and not the author's own, so anchors are left out.
 */
export function contentOf(value: unknown): Content {
  const texts: string[] = [];
  const addresses: string[] = [];
  const visit = (node: unknown, key: string | undefined): void => {
    if (key === "anchor") return;
    if (typeof node === "string") {
      if (key === "text" || key === "code" || key === "tex" || key === "alt" || key === "title") {
        texts.push(node);
        addresses.push(...addressesIn(node));
      } else if (key === "href" || key === "fetchedFrom") {
        addresses.push(node);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, key);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    for (const [childKey, child] of Object.entries(node)) visit(child, childKey);
  };
  visit(value, undefined);
  return { texts, addresses };
}

interface VersionInputs {
  readonly addresses: readonly string[];
  readonly index: WinnowIndex;
}

export class GateInputs {
  readonly #library: Library;
  /** The derived inputs of each source version, which never changes, by `source/version`. */
  readonly #versions = new Map<string, VersionInputs>();

  constructor(library: Library) {
    this.#library = library;
  }

  /**
   * The policy inputs for agent output whose context held the sources `inContext`. Their text is
   * not protected material, because the agent read it; every other source's text is.
   */
  async inputs(inContext: ReadonlySet<string>): Promise<PolicyInputs> {
    const allowed = new Set<string>();
    const allow = (address: string) => {
      const canonical = canonicalAddress(address);
      if (canonical !== undefined) allowed.add(canonical);
    };
    const notes: string[] = [];
    const documents: WinnowIndex[] = [];
    const current = new Set<string>();
    for (const { sourceId, versionId } of await this.#library.versions()) {
      current.add(`${sourceId}/${versionId}`);
      const summary = await this.#library.summary(sourceId);
      if (summary === undefined) continue;
      const version = await this.#version(sourceId, versionId);
      if (summary.trust === "ownWriting") version.addresses.forEach(allow);
      if (!inContext.has(sourceId)) documents.push(version.index);
      for (const patch of await this.#library.readerPatches(sourceId)) {
        const content = contentOf(patch);
        content.addresses.forEach(allow);
        notes.push(...content.texts.map(withoutAddresses));
      }
    }
    for (const key of this.#versions.keys()) {
      if (!current.has(key)) this.#versions.delete(key);
    }
    const material: PolicyMaterial[] = [
      { kind: "notes", index: new ExactIndex(notes, PRIVATE_RUN) },
      ...documents.map((index) => ({ kind: "otherDocument" as const, index })),
    ];
    return { allowed, material };
  }

  async #version(sourceId: string, versionId: string): Promise<VersionInputs> {
    const key = `${sourceId}/${versionId}`;
    const cached = this.#versions.get(key);
    if (cached !== undefined) return cached;
    const content = contentOf((await this.#library.source(sourceId, versionId)).chapters);
    const inputs: VersionInputs = {
      addresses: content.addresses,
      index: new WinnowIndex(
        content.texts.map(withoutAddresses),
        WINDOW,
        DOCUMENT_RUN - WINDOW + 1,
      ),
    };
    this.#versions.set(key, inputs);
    return inputs;
  }
}
