import {
  chartFromTable,
  plotFunction,
  validParameters,
  type Activity,
  type DiagramView,
  type Panel,
  type StudyReference,
  type Block,
  type ComparisonView,
  type ReadingView,
  type ReadingViewBlock,
} from "@margent/document";
import { ReadingViewRequest, type ActivityRequest, type PreviewView } from "@margent/protocol";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toString } from "mdast-util-to-string";
import { gfm } from "micromark-extension-gfm";
import { Compile } from "typebox/compile";
import { sourceExcerpt, type AnswerEvidence } from "./evidence.js";

const request = Compile(ReadingViewRequest);
type Failure = "format" | "source" | "range" | "expression" | "columns" | "values" | "size";

const messages: Record<Failure, readonly [string, string]> = {
  range: [
    "Use unique ASCII parameter names. Each starting value and the plot’s initialX must fall within the corresponding limits.",
    "参数名应以英文字母开头且互不重复。请检查参数初始值和横坐标起点是否在各自范围内。",
  ],
  expression: [
    "The formula could not be plotted. Ask for a simpler expression.",
    "无法绘制这个公式，请使用更简单的表达式。",
  ],
  format: [
    "The interactive view is missing data or contains unsupported fields. Ask for this view again.",
    "交互内容缺少数据或含有不支持的字段，请重新生成这一项。",
  ],
  source: [
    "The view needs a matching passage, table or listing from the readable text.",
    "无法核对这项内容引用的原文、表格或代码。请重新选择对应段落。",
  ],
  columns: ["The selected columns do not match the source table.", "所选列与原表不匹配。"],
  values: [
    "The selected columns need numeric values in consistent units.",
    "所选列需要使用单位一致的数值。",
  ],
  size: [
    "This view is too large. Ask for fewer columns or a shorter passage.",
    "内容过大，请减少列数或缩短引文。",
  ],
};

/** Return the exact Markdown ranges, including links that use reference definitions. */
export function sourceLinks(text: string) {
  if (!text.includes("[")) return [];
  const tree = fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const definitions = new Map<string, string>();
  const links: Extract<Nodes, { type: "link" | "linkReference" }>[] = [];
  function collect(node: Nodes) {
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node.url);
    if (node.type === "link" || node.type === "linkReference") links.push(node);
    if ("children" in node) node.children.forEach(collect);
  }
  collect(tree);
  return links.flatMap((link) => {
    const href = link.type === "link" ? link.url : definitions.get(link.identifier);
    const at = link.position?.start.offset;
    const end = link.position?.end.offset;
    if (!href?.startsWith("#") || at === undefined || end === undefined) return [];
    const quoted = href.startsWith("#quote:");
    const from = link.children[0]?.position?.start.offset;
    const to = link.children.at(-1)?.position?.end.offset;
    return [
      {
        at,
        end,
        quoted,
        blockId: href.slice(quoted ? "#quote:".length : 1),
        label: toString(link),
        literal: from !== undefined && to !== undefined ? text.slice(from, to) : "",
      },
    ];
  });
}

/** Resolve only source links. External links in study Markdown remain inert on the client. */
function studyReferences(text: string, evidence: AnswerEvidence): StudyReference[] | "source" {
  const references: StudyReference[] = [];
  for (const { at, quoted, blockId, label } of sourceLinks(text)) {
    const excerpt = sourceExcerpt(evidence, blockId, quoted ? label : undefined);
    if (!excerpt) return "source";
    references.push({
      at,
      blockId,
      ...(quoted && { quote: { text: excerpt.text, offset: excerpt.offset } }),
    });
  }
  return references;
}

function hasQuotation(view: ReadingView): boolean {
  if (view.type === "diagram") return view.nodes.some((node) => node.source !== undefined);
  if (view.type === "compare") return true;
  if (view.type === "quiz") return Boolean(view.references?.some((ref) => ref.quote));
  return (
    "panels" in view &&
    view.panels.some((panel) => {
      if (panel.references?.some((ref) => ref.quote)) return true;
      return panel.view && hasQuotation(panel.view);
    })
  );
}

function resolveView(
  spec: ReadingViewRequest,
  evidence: AnswerEvidence,
  remaining: number,
): ReadingView | Failure {
  if (!("panels" in spec)) return resolveActivity(spec, evidence, remaining);
  const panels: Panel[] = [];
  for (const { label, text, formula, view } of spec.panels) {
    if (!text && !formula && !view) return "format";
    const references = studyReferences(text ?? "", evidence);
    if (references === "source") return references;
    const child = view ? resolveActivity(view, evidence, remaining) : undefined;
    if (typeof child === "string") return child;
    // Stop expansion before a short list of references can replicate a large source many times.
    if (child) {
      remaining -= Buffer.byteLength(JSON.stringify(child));
      if (remaining < 0) return "size";
    }
    panels.push({
      label,
      ...(text && { text }),
      ...(references.length > 0 && { references }),
      ...(formula && { formula }),
      ...(child && { view: child }),
    });
  }
  return { type: spec.type, title: spec.title, panels };
}

function resolveActivity(
  spec: ActivityRequest,
  evidence: AnswerEvidence,
  remaining: number,
): Activity | Failure {
  if (spec.type === "javascript") {
    const parameters = spec.parameters ?? [];
    if (!validParameters(parameters)) return "range";
    const common = { type: spec.type, title: spec.title, parameters };
    if ("code" in spec) return { ...common, code: spec.code };
    const listing = evidence.sourceBlock(spec.blockId);
    if (
      listing?.type !== "codeListing" ||
      !listing.code ||
      (listing.language &&
        !/^(?:js|javascript|mjs|ecmascript|node(?:js)?)$/iu.test(listing.language))
    )
      return "source";
    if (listing.code.length > remaining) return "size";
    return { ...common, blockId: listing.id, code: listing.code };
  }
  if (spec.type === "diagram") {
    const ids = new Set(spec.nodes.map(({ id }) => id));
    if (
      ids.size !== spec.nodes.length ||
      spec.edges.some(({ from, to }) => !ids.has(from) || !ids.has(to))
    )
      return "format";
    const nodes: DiagramView["nodes"][number][] = [];
    for (const { id, label, note, blockId, quote } of spec.nodes) {
      const source = blockId && sourceExcerpt(evidence, blockId, quote);
      if ((quote || blockId) && !source) return "source";
      if (source) remaining -= Buffer.byteLength(source.text);
      if (remaining < 0) return "size";
      nodes.push({ id, label, ...(note && { note }), ...(source && { source }) });
    }
    return { type: "diagram", title: spec.title, nodes, edges: spec.edges };
  }
  if (spec.type === "checklist") return spec;
  if (spec.type === "quiz") {
    if (spec.answer >= spec.choices.length) return "format";
    const references = studyReferences(spec.explanation, evidence);
    if (references === "source") return references;
    return references.length ? { ...spec, references } : spec;
  }
  if (spec.type === "plot") {
    const parsed = plotFunction(spec);
    return parsed.ok ? spec : parsed.error;
  }
  if (spec.type === "compare") {
    const passages: ComparisonView["passages"][number][] = [];
    for (const { blockId, label, quote, note } of spec.passages) {
      const excerpt = sourceExcerpt(evidence, blockId, quote);
      if (!excerpt) return "source";
      remaining -= Buffer.byteLength(excerpt.text);
      if (remaining < 0) return "size";
      passages.push({ ...excerpt, label, ...(note && { note }) });
    }
    return { type: spec.type, title: spec.title, passages };
  }
  const block = evidence.sourceBlock(spec.blockId);
  if (spec.type === "diff") {
    if (block?.type !== "codeListing") return "source";
    if (block.code.length > remaining) return "size";
    const base = { type: spec.type, title: spec.title, blockId: block.id, original: block.code };
    if ("revised" in spec) return { ...base, revised: spec.revised };
    const other = evidence.sourceBlock(spec.otherBlockId);
    if (other?.type !== "codeListing") return "source";
    if (block.code.length + other.code.length > remaining) return "size";
    return { ...base, otherBlockId: other.id, revised: other.code };
  }
  if (block?.type !== "table") return "source";
  // Even the smallest valid row contains a label and one cell.
  const minimumRowBytes = '{"label":"","cells":[{"text":"","value":0,"offset":0}]}'.length;
  if ((block.rows.length - block.headerRows) * minimumRowBytes > remaining) return "size";
  const result = chartFromTable(block, spec);
  return result.ok ? result.value : result.error;
}

export interface ViewFence {
  readonly value: string;
  readonly input?: unknown;
  readonly spec?: ReadingViewRequest;
  readonly detail?: string;
  readonly offset: number;
  readonly end: number;
  readonly result: ReadingViewBlock | Failure;
}

// Bound expanded source data separately from the model's text and the transaction envelope.
const SNAPSHOT_BYTES = 768 * 1024;

const FENCE = /(?:`{3,}|~{3,})[ \t]*margent\b/iu;

/** Parse only top-level Markdown fences in agent answers. An imported code example stays code. */
export function viewFences(
  text: string,
  prefix: string,
  evidence: AnswerEvidence,
  stream?: { start: number; remaining: number },
): ViewFence[] {
  if (!FENCE.test(text)) return [];
  const entries: ViewFence[] = [];
  let remaining = stream?.remaining ?? SNAPSHOT_BYTES;
  let ordinal = 0;
  for (const node of fromMarkdown(text).children) {
    if (node.type !== "code" || node.lang?.toLowerCase() !== "margent") continue;
    const offset = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (offset === undefined || end === undefined) continue;
    const index = ordinal++;
    if (stream) {
      // A newline makes the closing delimiter immutable, even across split CRLF chunks.
      const newline = text[end] === "\r" ? end + 1 : end;
      if (newline < stream.start || text[newline] !== "\n") continue;
    }
    const fence = text.slice(offset, end);
    const opener = /^(`{3,}|~{3,})/u.exec(fence)?.[1];
    const closed =
      opener &&
      fence
        .slice(fence.lastIndexOf("\n") + 1)
        .trim()
        .startsWith(opener) &&
      /\n {0,3}(?:`+|~+)[ \t]*$/u.test(fence);
    let result: ReadingViewBlock | Failure = "format";
    let spec: ReadingViewRequest | undefined;
    let detail = closed ? undefined : "Close the margent fence on its own line.";
    let input: unknown;
    if (closed) {
      try {
        input = JSON.parse(node.value);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        const position = /position (\d+)/u.exec(error.message)?.[1];
        detail =
          "Invalid JSON" + (position ? " at character " + position : "") + ". Supply one object.";
      }
      if (request.Check(input)) {
        spec = input;
        const view = resolveView(input, evidence, remaining);
        if (typeof view === "string") {
          result = view;
          if (input.type === "quiz" && input.answer >= input.choices.length) {
            detail =
              "The answer index must be between 0 and " + String(input.choices.length - 1) + ".";
          }
        } else {
          const bytes = Buffer.byteLength(JSON.stringify(view));
          if (bytes > remaining) result = "size";
          else {
            remaining -= bytes;
            result = { type: "readingView", id: `${prefix}.view-${String(index)}`, view };
          }
        }
      } else if (input && typeof input === "object" && "layout" in input) {
        detail =
          "Remove layout. Set type to steps, tabs, stack, columns or disclosure and use panels.";
      }
    }
    entries.push({
      offset,
      end,
      result,
      value: node.value,
      input,
      ...(spec && { spec }),
      ...(detail && { detail }),
    });
  }
  if (stream) stream.remaining = remaining;
  return entries;
}

/** Resolve each completed view once per stream. Only reconnects need the full set of previews. */
export function createViewPreview(prefix: string, evidence: AnswerEvidence) {
  const stream = { start: 0, remaining: SNAPSHOT_BYTES };
  return (text: string, delta: string): PreviewView[] | undefined => {
    if (!delta.includes("\n")) return undefined;
    stream.start = text.length - delta.length;
    const from = text.lastIndexOf("\n", stream.start - 1) + 1;
    if (!/^ {0,3}(?:`{3,}|~{3,})[ \t]*\r?\n/mu.test(text.slice(from))) return undefined;
    const views = viewFences(text, prefix, evidence, stream).flatMap(({ offset, result }) =>
      typeof result === "string" ? [] : [{ offset, block: result }],
    );
    return views.length ? views : undefined;
  };
}

function hasNestedFence(text: string): boolean {
  if (!FENCE.test(text)) return false;
  const within = (node: Nodes): boolean =>
    "children" in node &&
    node.children.some(
      (child) =>
        (child.type === "code" && child.lang?.toLowerCase() === "margent") || within(child),
    );
  return fromMarkdown(text).children.some(within);
}

/** Keep the Markdown converter's link definitions and source checks across the whole answer.
 * Empty or malformed fences still occupy their own position and cannot displace a later view.
 */
export function prepareReadingViews(text: string, prefix: string, evidence: AnswerEvidence) {
  const entries = viewFences(text, prefix, evidence);
  const nested = hasNestedFence(text);
  if (!entries.length && !nested) return undefined;
  const chinese = /^zh(?:-|$)/iu.test(evidence.language ?? "");
  const replacements = new Map<string, Block>();
  const parts: string[] = [];
  let cursor = 0;
  let quoted = false;
  let issue = nested
    ? "Put each margent fence at the top level, outside lists and quotations."
    : undefined;
  for (const [index, { offset, end, result }] of entries.entries()) {
    const id = `${prefix}.view-${String(index)}`;
    if (typeof result === "string") {
      issue ??= `View ${String(index + 1)}: ${messages[result][0]}`;
    }
    const block: Block =
      typeof result === "string"
        ? {
            type: "paragraph",
            id,
            content: [{ type: "text", text: messages[result][chinese ? 1 : 0] }],
          }
        : result;
    if (block.type === "readingView" && hasQuotation(block.view)) quoted = true;
    replacements.set(id, block);
    parts.push(text.slice(cursor, offset), `\`\`\`margent\n${id}\n\`\`\``);
    cursor = end;
  }
  parts.push(text.slice(cursor));
  // The full Markdown converter can wrap a fence in a callout, e.g. :::outside-context.
  const bind = (block: Block): Block => {
    if (block.type === "list") {
      return { ...block, items: block.items.map((item) => ({ blocks: item.blocks.map(bind) })) };
    }
    if ("blocks" in block) return { ...block, blocks: block.blocks.map(bind) };
    if (block.type !== "codeListing" || block.language !== "margent") return block;
    const resolved = replacements.get(block.code);
    replacements.delete(block.code);
    // A fence inside a list or a quotation is never resolved. Its JSON means nothing to a reader.
    return (
      resolved ?? {
        type: "paragraph",
        id: block.id,
        content: [{ type: "text", text: messages.format[chinese ? 1 : 0] }],
      }
    );
  };
  return { markdown: parts.join(""), quoted, issue, bind };
}
