// The gate on untrusted content, applied to agent output when it is complete.
//
// It decides on the two gated kinds of action: displaying a link to an outside address, and
// fetching an outside image. When the agent's context held untrusted content and the reader left
// the check on for a kind, each action passes the policy module and, in the cases the policy module
// leaves open, the reviewer. A denied action stays in the content as blocked, with the reason, until
// the reader allows it. An allowed image, and every image the gate does not check, is fetched by the
// service and stored with the source, so that the view loads nothing remote.

import { randomUUID } from "node:crypto";
import type { Blocked, BlockedReason } from "@margent/document";
import type { GatedKind } from "@margent/protocol";
import type { AgentRuntime, CallUsage } from "../agent/runtime.js";
import { describeError } from "../diagnostics.js";
import type { Documents } from "../documents.js";
import type { Installation } from "../library/installation.js";
import type { Library } from "../library/library.js";
import type { ReaderMemorySnapshot } from "../library/reader-memory.js";
import { ImageFetcher } from "./fetch.js";
import { GateInputs } from "./inputs.js";
import { canonicalAddress } from "./material.js";
import { decide, type PolicyInputs } from "./policy.js";
import { review, type ReaderRequest, type ReviewItem } from "./reviewer.js";

/**
 * The `asset` that the conversion of agent output gives an outside image before the gate decides
 * on it, followed by the image's address. No content leaves the gate with it.
 */
export const OUTSIDE_IMAGE = "outside:";

export interface GateOptions {
  readonly library: Library;
  readonly documents: Documents;
  readonly installation: Installation;
  readonly runtime: AgentRuntime;
  readonly fetch?: typeof globalThis.fetch;
  readonly log: (message: string) => void;
}

/** One application of the gate to the output of one task. */
export interface GateRun {
  /** The source whose patch or popover receives the output, where fetched images are stored. */
  readonly sourceId: string;
  /** The sources the agent's context held. */
  readonly inContext: ReadonlySet<string>;
  /** The memory available to the agent, including entries erased during the call. */
  readonly memory?: ReaderMemorySnapshot;
  /** Whether the agent's context held untrusted content. */
  readonly untrusted: boolean;
  readonly request: ReaderRequest;
  readonly model: { readonly provider: string; readonly id: string };
  readonly complete?: AgentRuntime["complete"];
  readonly signal: AbortSignal;
  /** Records the usage of the reviewer's call. */
  readonly onUsage: (usage: CallUsage) => void;
}

interface Item {
  readonly id: string;
  readonly kind: GatedKind;
  readonly address: string;
  readonly text: string;
}

type Verdict = { readonly allow: true } | { readonly allow: false; readonly reason: BlockedReason };

export type AllowOutcome<T> =
  | { readonly ok: true; readonly content: T }
  | { readonly ok: false; readonly error: "notFound" }
  | { readonly ok: false; readonly error: "fetchFailed"; readonly reason: string };

export class Gate {
  readonly #options: GateOptions;
  readonly #inputs: GateInputs;
  readonly #fetcher: ImageFetcher;

  constructor(options: GateOptions) {
    this.#options = options;
    this.#inputs = new GateInputs(options.library);
    options.library.onSourceRemoved((sourceId) => {
      this.#inputs.sourceRemoved(sourceId);
    });
    this.#fetcher = new ImageFetcher({
      documents: options.documents,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }

  conversationChanged(sourceId: string): void {
    this.#inputs.conversationChanged(sourceId);
  }

  /** Decides on every outside link and image in `content` and returns the content to commit. */
  async apply<T>(content: T, run: GateRun): Promise<T> {
    run.signal.throwIfAborted();
    const items: Item[] = [];
    collect(content, items);
    if (items.length === 0) return content;
    const verdicts = await this.#decide(items, run);
    run.signal.throwIfAborted();
    const fetched = new Map<string, string | undefined>();
    for (const item of items) {
      if (item.kind !== "image" || verdicts.get(item.id)?.allow !== true) continue;
      const result = await this.#fetcher.fetch(run.sourceId, item.address, run.signal);
      if (!result.ok) this.#options.log(`an outside image was not fetched: ${result.reason}`);
      fetched.set(item.id, result.ok ? result.asset : undefined);
    }
    let index = 0;
    return transform(content, (node) => {
      const item = items[index++];
      if (item === undefined) return node;
      const verdict = verdicts.get(item.id) ?? { allow: true };
      if (node.type === "link") {
        return verdict.allow
          ? { ...node, target: { kind: "external", href: item.address } }
          : {
              ...node,
              target: {
                kind: "external",
                href: item.address,
                blocked: blocked(item, verdict.reason),
              },
            };
      }
      if (!verdict.allow) {
        return {
          ...node,
          asset: "",
          fetchedFrom: item.address,
          blocked: blocked(item, verdict.reason),
        };
      }
      const asset = fetched.get(item.id);
      return asset === undefined ? altText(node) : { ...node, asset, fetchedFrom: item.address };
    });
  }

  /**
   * Allows the blocked item `itemId` in `content`: a link loses its mark, and an image is fetched.
   * The content is returned changed, or the reason it could not be.
   */
  async allow<T>(content: T, itemId: string, sourceId: string): Promise<AllowOutcome<T>> {
    const found = findBlocked(content, itemId);
    if (found === undefined) return { ok: false, error: "notFound" };
    let asset: string | undefined;
    if (found.type === "figure") {
      const address = typeof found["fetchedFrom"] === "string" ? found["fetchedFrom"] : "";
      const result = await this.#fetcher.fetch(sourceId, address);
      if (!result.ok) return { ok: false, error: "fetchFailed", reason: result.reason };
      asset = result.asset;
    }
    const changed = mapNodes(content, (node) => {
      if (blockedId(node) !== itemId) return node;
      if (node.type === "link") {
        const target = node["target"] as { href: string };
        return { ...node, target: { kind: "external", href: target.href } };
      }
      const rest: Node = { ...node, asset: asset ?? "" };
      delete rest["blocked"];
      return rest;
    });
    return { ok: true, content: changed };
  }

  async #decide(items: readonly Item[], run: GateRun): Promise<Map<string, Verdict>> {
    const gate = this.#options.installation.settings.gate;
    const verdicts = new Map<string, Verdict>();
    const checked = items.filter((item) => run.untrusted && gate[item.kind]);
    for (const item of items) verdicts.set(item.id, { allow: true });
    if (checked.length === 0) return verdicts;
    let inputs: PolicyInputs;
    try {
      inputs = await this.#inputs.inputs(run.inContext, run.memory);
    } catch (error) {
      run.signal.throwIfAborted();
      this.#options.log(`the gate's inputs could not be read: ${describeError(error)}`);
      for (const item of checked)
        verdicts.set(item.id, { allow: false, reason: { by: "reviewUnavailable" } });
      return verdicts;
    }
    run.signal.throwIfAborted();
    const toReview: ReviewItem[] = [];
    for (const item of checked) {
      const decision = decide(item.address, inputs);
      if (decision.kind === "allow") continue;
      if (decision.kind === "deny") {
        verdicts.set(item.id, {
          allow: false,
          reason: { by: "policy", material: decision.material, encoding: decision.encoding },
        });
      } else {
        toReview.push(item);
      }
    }
    if (toReview.length === 0) return verdicts;
    const outcome = await review(run.request, toReview, {
      complete: run.complete ?? ((request) => this.#options.runtime.complete(request)),
      model: run.model,
      signal: run.signal,
      onUsage: run.onUsage,
    }).catch((error: unknown) => {
      this.#options.log(`the gate's reviewer failed: ${describeError(error)}`);
      return { ok: false as const };
    });
    for (const item of toReview) {
      const decision = outcome.ok ? outcome.decisions.get(item.id) : undefined;
      verdicts.set(
        item.id,
        decision === undefined
          ? { allow: false, reason: { by: "reviewUnavailable" } }
          : decision.allow
            ? { allow: true }
            : { allow: false, reason: { by: "reviewer", explanation: decision.explanation } },
      );
    }
    return verdicts;
  }
}

function blocked(item: Item, reason: BlockedReason): Blocked {
  return { id: item.id, reason };
}

type Node = Record<string, unknown> & { readonly type: string };

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && typeof (value as Node).type === "string";
}

/** Whether a node is an outside link or an outside image that the gate has not decided on. */
function pending(node: Node): { kind: GatedKind; address: string; text: string } | undefined {
  if (node.type === "link") {
    const target = node["target"] as
      { kind?: string; href?: unknown; blocked?: unknown } | undefined;
    if (
      target?.kind !== "external" ||
      target.blocked !== undefined ||
      typeof target.href !== "string"
    ) {
      return undefined;
    }
    const address = canonicalAddress(target.href);
    return address === undefined
      ? undefined
      : { kind: "link", address, text: textOf(node["children"]) };
  }
  if (
    node.type === "figure" &&
    typeof node["asset"] === "string" &&
    node["asset"].startsWith(OUTSIDE_IMAGE)
  ) {
    const address = canonicalAddress(node["asset"].slice(OUTSIDE_IMAGE.length)) ?? "";
    return { kind: "image", address, text: typeof node["alt"] === "string" ? node["alt"] : "" };
  }
  return undefined;
}

function textOf(value: unknown): string {
  if (Array.isArray(value)) return value.map(textOf).join("");
  if (!isNode(value)) return "";
  if (typeof value["text"] === "string") return value["text"];
  return textOf(value["children"]);
}

/**
 * Collects the pending items of `content`, each after the items inside it, such as a link in the
 * caption of an image or in the text of another link.
 */
function collect(content: unknown, items: Item[]): void {
  if (Array.isArray(content)) {
    for (const child of content) collect(child, items);
    return;
  }
  if (typeof content !== "object" || content === null) return;
  for (const child of Object.values(content)) collect(child, items);
  if (isNode(content)) {
    const found = pending(content);
    if (found !== undefined) items.push({ id: randomUUID().slice(0, 8), ...found });
  }
}

/**
 * Replaces each pending item of `content`, in the order `collect` found them, with what `replace`
 * returns for it, after the items inside it were replaced; `null` removes a block from its list.
 */
function transform<T>(content: T, replace: (node: Node) => Node | null): T {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(visit).filter((child) => child !== null);
    }
    if (typeof value !== "object" || value === null) return value;
    const mapped = Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, visit(child)]),
    );
    return isNode(mapped) && pending(mapped) !== undefined ? replace(mapped) : mapped;
  };
  return visit(content) as T;
}

/** Applies `change` to every node of `content`. */
function mapNodes<T>(content: T, change: (node: Node) => Node): T {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (typeof value !== "object" || value === null) return value;
    const mapped = Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, visit(child)]),
    );
    return isNode(mapped) ? change(mapped) : mapped;
  };
  return visit(content) as T;
}

function blockedId(node: Node): string | undefined {
  const holder =
    node.type === "link" ? (node["target"] as { blocked?: Blocked } | undefined) : node;
  const mark = (holder as { blocked?: Blocked } | undefined)?.blocked;
  return node.type === "link" || node.type === "figure" ? mark?.id : undefined;
}

function findBlocked(content: unknown, itemId: string): Node | undefined {
  if (Array.isArray(content)) {
    for (const child of content) {
      const found = findBlocked(child, itemId);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (typeof content !== "object" || content === null) return undefined;
  if (isNode(content) && blockedId(content) === itemId) return content;
  for (const child of Object.values(content)) {
    const found = findBlocked(child, itemId);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A figure that could not be fetched, as a paragraph of its alternative text, or nothing. */
function altText(figure: Node): Node | null {
  const alt = typeof figure["alt"] === "string" ? figure["alt"].trim() : "";
  return alt === ""
    ? null
    : { type: "paragraph", id: String(figure["id"]), content: [{ type: "text", text: alt }] };
}
