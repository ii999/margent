import type { ActivityRequest, ReadingViewRequest } from "@margent/protocol";
import { sourceExcerpt, type AnswerEvidence } from "./evidence.js";
import { sourceLinks, viewFences, type ViewFence } from "./reading-views.js";

/** A model can propose a literal for a named block or a replacement for one bad view.
 * It cannot edit the surrounding answer, change an anchor, or repeat a tool call. */
export interface RepairIssue {
  readonly key: string;
  readonly field: string;
  readonly problem: string;
  readonly original: string;
  readonly blockIds: readonly string[];
}

export type Proposals = Readonly<Record<string, unknown>>;
interface Edit {
  readonly at: number;
  readonly end: number;
  readonly write: (values: Proposals, final: boolean) => string;
}

function apply(text: string, edits: Edit[], values: Proposals, final: boolean) {
  let cursor = 0;
  const parts: string[] = [];
  for (const change of edits.sort((a, b) => a.at - b.at)) {
    parts.push(text.slice(cursor, change.at), change.write(values, final));
    cursor = change.end;
  }
  parts.push(text.slice(cursor));
  return parts.join("");
}

function localLink(text: string, target: string) {
  const label = text.replaceAll(/\s+/gu, " ").replaceAll(/([\\[\]`*_<>~$|&])/gu, "\\$1");
  return `[${label}](#${target})`;
}

function fence(spec: unknown) {
  return "```margent\n" + JSON.stringify(spec) + "\n```";
}

function viewHelp(entry: ViewFence): string {
  if (entry.detail) return entry.detail;
  switch (entry.result) {
    case "source":
      return "Use an accessible block of the requested type. Copy comparison quotes exactly or omit quote for the entire passage.";
    case "columns":
      return "Use distinct zero-based indices from this table. The label column cannot also be a value column.";
    case "values":
      return "Choose numeric table columns with consistent units. Never send invented rows.";
    case "range":
      return "Use unique ASCII parameter names and optional translated labels. Require min < max, min <= value <= max and a positive step inside that range. Keep initialX inside the plot range or omit it.";
    case "expression":
      return "Use x, declared ASCII names, explicit multiplication and supported math functions only.";
    case "size":
      return "Request fewer columns, shorter excerpts or fewer panels.";
    default:
      return "Use the fields of exactly one view type. Supply all required fields, remove extra fields and check zero-based answer indices.";
  }
}

// A format correction may fix fields around a script, but must not create or replace
// executable content, including inside an otherwise valid set of panels.
function scripts(input: unknown): string[] {
  const candidates: unknown[] = [input];
  if (input && typeof input === "object" && "panels" in input && Array.isArray(input.panels)) {
    for (const panel of input.panels as unknown[]) {
      if (panel && typeof panel === "object" && "view" in panel) candidates.push(panel.view);
    }
  }
  return candidates.flatMap((view) => {
    if (!view || typeof view !== "object" || !("type" in view) || view.type !== "javascript")
      return [];
    if ("code" in view && typeof view.code === "string") return ["code:" + view.code];
    if ("blockId" in view && typeof view.blockId === "string") return ["block:" + view.blockId];
    return [];
  });
}

function idsFor(spec: ReadingViewRequest | undefined): string[] {
  if (!spec) return [];
  if ("panels" in spec) return spec.panels.flatMap((panel) => idsFor(panel.view));
  if (spec.type === "compare") return spec.passages.map((p) => p.blockId);
  if ("otherBlockId" in spec) return [spec.blockId, spec.otherBlockId];
  if ("blockId" in spec) return [spec.blockId];
  return [];
}

export function readingRepairPlan(markdown: string, evidence: AnswerEvidence) {
  const issues: RepairIssue[] = [];
  const edits: Edit[] = [];
  const failures = new Map<RepairIssue, string>();
  const warning = /^zh(?:-|$)/iu.test(evidence.language ?? "")
    ? "〔引文未能与原文匹配〕"
    : "[Quotation could not be matched to the source]";
  function issue(
    kind: "quote" | "view",
    field: string,
    problem: string,
    original: string,
    blockIds: string[],
  ) {
    const key = kind + String(issues.length + 1);
    const item = { key, field, problem, original, blockIds };
    issues.push(item);
    return item;
  }

  // Work on parsed links only. Inline code, link definitions and examples remain intact.
  function links(text: string, field: string, plain?: Edit["write"][]): Edit[] {
    if (!text.includes("#")) return [];
    const replacements: Edit[] = [];
    for (const { at, end, quoted, blockId, label, literal } of sourceLinks(text)) {
      const original = text.slice(at, end);
      if (!quoted) {
        if (blockId.startsWith("blockId:") && evidence.sourceText(blockId.slice(8)) !== undefined) {
          replacements.push({ at, end, write: () => localLink(label, blockId.slice(8)) });
        }
        continue;
      }
      const displayed = sourceExcerpt(evidence, blockId, label);
      if (displayed && !plain) continue;
      // Markdown may consume literal backticks, brackets or emphasis in the original text.
      // Escape them locally only when the untouched label matches that same block.
      const valid =
        displayed ??
        (literal && literal !== label ? sourceExcerpt(evidence, blockId, literal) : undefined);
      const problem = valid
        ? undefined
        : issue(
            "quote",
            field,
            evidence.sourceText(blockId)
              ? "This is not a unique exact match in the specified block. Copy a continuous passage in its original language. No translation or markup."
              : "This block is unavailable. Do not supply a substitute quotation.",
            label,
            [blockId],
          );
      const render: Edit["write"] = (values, final) => {
        const value = problem && values[problem.key];
        const excerpt =
          valid ??
          (typeof value === "string" ? sourceExcerpt(evidence, blockId, value) : undefined);
        if (excerpt) return localLink(excerpt.text, "quote:" + blockId);
        if (problem && value !== undefined)
          failures.set(
            problem,
            typeof value === "string"
              ? "The replacement did not identify a unique span in this block. Use a longer, exact substring."
              : "Supply a literal string or null if the source does not support the claim.",
          );
        return final && field !== "answer" ? warning : original;
      };
      if (plain) plain.push(render);
      replacements.push({ at, end, write: plain ? () => label : render });
    }
    return replacements;
  }
  edits.push(...links(markdown, "answer"));

  function editView(entry: ViewFence, index: number) {
    const field = "view[" + String(index) + "]";
    const original = markdown.slice(entry.offset, entry.end);
    const spec = entry.spec;
    const extras: Edit["write"][] = [];
    const fields: ((values: Proposals, final: boolean) => void)[] = [];
    const start = issues.length;

    function prepare(value: string, path: string, set: (text: string) => void, plain = false) {
      const changes = links(value, path, plain ? extras : undefined);
      if (changes.length)
        fields.push((values, final) => {
          set(apply(value, changes, values, final));
        });
    }
    function activity(view: ActivityRequest, path: string) {
      if (view.type === "quiz") {
        prepare(view.explanation, path + ".explanation", (t) => {
          view.explanation = t;
        });
      } else if (view.type === "checklist") {
        view.items.forEach((item, i) => {
          prepare(
            item,
            path + ".items[" + String(i) + "]",
            (t) => {
              view.items[i] = t;
            },
            true,
          );
        });
      } else if (view.type === "compare") {
        view.passages.forEach((p, i) => {
          if (p.note)
            prepare(
              p.note,
              path + ".passages[" + String(i) + "].note",
              (t) => {
                p.note = t;
              },
              true,
            );
        });
      }
    }
    if (spec && "panels" in spec) {
      spec.panels.forEach((p, i) => {
        const path = field + ".panels[" + String(i) + "]";
        if (p.text)
          prepare(p.text, path + ".text", (v) => {
            p.text = v;
          });
        if (p.view) activity(p.view, path + ".view");
      });
    } else if (spec) activity(spec, field);

    // An invalid embedded quotation must not make the model regenerate an entire lesson.
    if (spec && fields.length && (typeof entry.result !== "string" || entry.result === "source")) {
      edits.push({
        at: entry.offset,
        end: entry.end,
        write: (values, final) => {
          for (const change of fields) change(values, final);
          const citations = [...new Set(extras.map((render) => render(values, final)))];
          return fence(spec) + (citations.length ? "\n\n" + citations.join(" ") : "");
        },
      });
      return;
    }
    if (typeof entry.result !== "string") return;
    issues.length = start;
    const problem = issue("view", field, viewHelp(entry), entry.value, idsFor(spec));
    const existingScripts = scripts(entry.input);
    const reject = (reason: string) => {
      failures.set(problem, reason);
      return original;
    };
    edits.push({
      at: entry.offset,
      end: entry.end,
      write: (values) => {
        const value = values[problem.key];
        if (value === undefined) return original;
        if (!value || typeof value !== "object")
          return reject("Return the view as an object, not a string.");
        const candidate = fence(value);
        const checked = viewFences(candidate, "repair", evidence)[0];
        if (!checked) return reject("Return one valid view object.");
        if (typeof checked.result === "string") return reject(viewHelp(checked));
        // Only a schema-valid draft establishes the view type. A malformed wrapper can
        // otherwise prevent a valid underlying activity from replacing it.
        if (spec && checked.spec?.type !== spec.type) return reject("Keep type " + spec.type + ".");
        if (scripts(checked.spec).some((script) => !existingScripts.includes(script)))
          return reject("Do not add or change executable code or its source block.");
        return candidate;
      },
    });
  }
  viewFences(markdown, "draft", evidence).forEach(editView);
  return {
    issues,
    failures,
    apply: (values: Proposals, final = false) => {
      failures.clear();
      return apply(markdown, edits, values, final);
    },
  };
}
