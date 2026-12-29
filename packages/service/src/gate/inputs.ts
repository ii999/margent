// The inputs of the policy module, gathered from the library: the addresses the reader wrote or a
// trusted source contains, and the indexes of the protected material.

import type { Library } from "../library/library.js";
import type { ReaderMemorySnapshot } from "../library/reader-memory.js";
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
  /** The text of each block, its inline runs joined, so that formatting divides no run of it. */
  readonly texts: string[];
  readonly addresses: string[];
}

/**
 * The text and the addresses of any part of the block model or of a patch. An anchor's quotation
 * is source text and not the author's own, so anchors are left out.
 */
export function contentOf(value: unknown): Content {
  const blocks: string[][] = [];
  const addresses: string[] = [];
  const visit = (node: unknown, key: string | undefined, block: string[]): void => {
    if (key === "anchor") return;
    if (typeof node === "string") {
      if (key === "text" || key === "code" || key === "tex" || key === "alt" || key === "title") {
        block.push(node);
        addresses.push(...addressesIn(node));
      } else if (key === "href" || key === "fetchedFrom") {
        addresses.push(node);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, key, block);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    // A block or a patch begins a text of its own; an inline node continues the enclosing one.
    let own = block;
    if (isBlockOrPatch(node)) {
      own = [];
      blocks.push(own);
    }
    for (const [childKey, child] of Object.entries(node)) visit(child, childKey, own);
  };
  const top: string[] = [];
  blocks.push(top);
  visit(value, undefined, top);
  return {
    texts: blocks.filter((block) => block.length > 0).map((block) => block.join("")),
    addresses,
  };
}

function isBlockOrPatch(node: object): boolean {
  const record = node as Record<string, unknown>;
  return (
    typeof record["id"] === "string" &&
    (typeof record["type"] === "string" || typeof record["kind"] === "string")
  );
}

interface VersionInputs {
  readonly addresses: readonly string[];
  readonly index: WinnowIndex;
}

interface ConversationInputs {
  readonly messageIds: readonly string[];
  readonly addresses: readonly string[];
  readonly reader: ExactIndex;
  readonly agent: WinnowIndex;
}

interface MemoryInputs {
  readonly addresses: readonly string[];
  readonly material: readonly PolicyMaterial[];
}

export class GateInputs {
  readonly #library: Library;
  /** The derived inputs of each source version, which never changes, by `source/version`. */
  readonly #versions = new Map<string, VersionInputs>();
  readonly #conversations = new Map<string, ConversationInputs>();
  readonly #memory = new WeakMap<ReaderMemorySnapshot, MemoryInputs>();

  constructor(library: Library) {
    this.#library = library;
  }

  conversationChanged(sourceId: string): void {
    this.#conversations.delete(sourceId);
  }

  /** Drops the indexes of a removed source's text and conversations. */
  sourceRemoved(sourceId: string): void {
    for (const key of this.#versions.keys()) {
      if (key.startsWith(`${sourceId}/`)) this.#versions.delete(key);
    }
    this.#conversations.delete(sourceId);
  }

  /**
   * The policy inputs for agent output whose context held the sources `inContext`. Their text is
   * not protected material, because the agent read it; every other source's text is.
   */
  async inputs(
    inContext: ReadonlySet<string>,
    memoryInContext?: ReaderMemorySnapshot,
  ): Promise<PolicyInputs> {
    const allowed = new Set<string>();
    const allow = (address: string) => {
      const canonical = canonicalAddress(address);
      if (canonical !== undefined) allowed.add(canonical);
    };
    const notes: string[] = [];
    const documents: WinnowIndex[] = [];
    const conversations: PolicyMaterial[] = [];
    const sources = new Set<string>();
    const current = new Set<string>();
    // The listing leaves out a source that cannot be read. Reading its summary fails, so nothing
    // is allowed while private material that the context may hold cannot be compared.
    for (const sourceId of inContext) await this.#library.summary(sourceId);
    for (const { sourceId, versionId } of await this.#library.versions()) {
      current.add(`${sourceId}/${versionId}`);
      const summary = await this.#library.summary(sourceId);
      if (summary === undefined) continue;
      const version = await this.#version(sourceId, versionId);
      const patches = await this.#library.readerPatches(sourceId);
      const { rules } = await this.#library.ruleSet(sourceId);
      const conversation = await this.#conversation(sourceId);
      // A source removed while its inputs were read contributes nothing.
      if (version === undefined || conversation === undefined) continue;
      if (this.#library.isSourceRemoved(sourceId)) continue;
      sources.add(sourceId);
      if (summary.trust === "ownWriting") version.addresses.forEach(allow);
      if (!inContext.has(sourceId)) documents.push(version.index);
      for (const patch of patches) {
        const content = contentOf(patch);
        content.addresses.forEach(allow);
        notes.push(...content.texts.map(withoutAddresses));
      }
      // The wording of a standing rewrite rule is the reader's own text, as a note is.
      for (const { wording } of rules) {
        if (wording.trim() === "") continue;
        addressesIn(wording).forEach(allow);
        notes.push(withoutAddresses(wording));
      }
      conversation.addresses.forEach(allow);
      conversations.push(
        { kind: "conversation", index: conversation.reader },
        { kind: "conversation", index: conversation.agent },
      );
    }
    for (const key of this.#versions.keys()) {
      if (!current.has(key)) this.#versions.delete(key);
    }
    for (const sourceId of this.#conversations.keys()) {
      if (!sources.has(sourceId)) this.#conversations.delete(sourceId);
    }
    // A snapshot taken before a removal may still hold the removed source's history.
    const currentMemory = this.#library.liveMemory(await this.#library.readerMemory.snapshot());
    const contextMemory =
      memoryInContext === undefined ? undefined : this.#library.liveMemory(memoryInContext);
    const memory = this.#readerMemory(currentMemory);
    memory.addresses.forEach(allow);
    const material: PolicyMaterial[] = [
      { kind: "notes", index: new ExactIndex(notes, PRIVATE_RUN) },
      ...memory.material,
      ...(contextMemory === undefined || contextMemory === currentMemory
        ? []
        : this.#readerMemory(contextMemory).material),
      ...conversations,
      ...documents.map((index) => ({ kind: "otherDocument" as const, index })),
    ];
    return { allowed, material };
  }

  #readerMemory(snapshot: ReaderMemorySnapshot): MemoryInputs {
    const cached = this.#memory.get(snapshot);
    if (cached !== undefined) return cached;
    const { profile, history } = snapshot;
    const explanations = history.filter((event) => event.kind === "explained");
    const exact = [...profile.map(({ text }) => text), ...explanations.map(({ term }) => term)];
    const inputs: MemoryInputs = {
      addresses: profile
        .filter(({ origin }) => origin === "stated")
        .flatMap(({ text }) => addressesIn(text)),
      material: [
        { kind: "memory", index: new ExactIndex(exact, PRIVATE_RUN) },
        {
          kind: "memory",
          index: new WinnowIndex(
            explanations.map(({ text }) => text),
            WINDOW,
            DOCUMENT_RUN - WINDOW + 1,
          ),
        },
      ],
    };
    this.#memory.set(snapshot, inputs);
    return inputs;
  }

  /** The conversation inputs of a source, or undefined when it was removed during the read. */
  async #conversation(sourceId: string): Promise<ConversationInputs | undefined> {
    const messages = (await this.#library.conversations(sourceId)).flatMap(
      ({ messages }) => messages,
    );
    if (this.#library.isSourceRemoved(sourceId)) return undefined;
    const messageIds = messages.map(({ id }) => id);
    const cached = this.#conversations.get(sourceId);
    if (
      cached?.messageIds.length === messageIds.length &&
      cached.messageIds.every((id, index) => id === messageIds[index])
    )
      return cached;
    const reader = messages.filter(({ role }) => role === "reader").map(({ text }) => text);
    const agent = messages.filter(({ role }) => role === "agent").map(({ text }) => text);
    const inputs = {
      messageIds,
      addresses: reader.flatMap(addressesIn),
      reader: new ExactIndex(reader.map(withoutAddresses), PRIVATE_RUN),
      agent: new WinnowIndex(agent.map(withoutAddresses), WINDOW, DOCUMENT_RUN - WINDOW + 1),
    };
    this.#conversations.set(sourceId, inputs);
    return inputs;
  }

  /** The version inputs of a source, or undefined when it was removed during the read. */
  async #version(sourceId: string, versionId: string): Promise<VersionInputs | undefined> {
    const key = `${sourceId}/${versionId}`;
    const cached = this.#versions.get(key);
    if (cached !== undefined) return cached;
    if (this.#library.isSourceRemoved(sourceId)) return undefined;
    let source;
    try {
      source = await this.#library.source(sourceId, versionId);
    } catch (error) {
      if (this.#library.isSourceRemoved(sourceId)) return undefined;
      throw error;
    }
    const content = contentOf(source.chapters);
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
