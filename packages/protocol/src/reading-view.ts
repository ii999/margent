import type { ReadingViewBlock } from "@margent/document";
import { Type, type TSchema, type Static } from "typebox";

function object<Properties extends Record<string, TSchema>>(properties: Properties) {
  return Type.Object(properties, { additionalProperties: false });
}

const id = Type.String({ minLength: 1, maxLength: 200 });
const title = Type.String({ minLength: 1, maxLength: 300 });
const index = Type.Integer({ minimum: 0 });
const style = Type.Union([Type.Literal("bar"), Type.Literal("line")]);

const chart = object({
  type: Type.Literal("chart"),
  title,
  blockId: id,
  style,
  columns: Type.Array(object({ name: Type.String(), unit: Type.String() }), { minItems: 1 }),
  rows: Type.Array(
    object({
      label: Type.String(),
      cells: Type.Array(
        object({
          text: Type.String(),
          value: Type.Union([Type.Number(), Type.Null()]),
          offset: index,
        }),
        { minItems: 1 },
      ),
    }),
    { minItems: 1 },
  ),
});

const parameters = Type.Array(
  object({
    name: Type.String({ minLength: 1, maxLength: 64 }),
    label: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    min: Type.Number(),
    max: Type.Number(),
    value: Type.Number(),
    step: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  }),
  { maxItems: 24 },
);
const plot = object({
  type: Type.Literal("plot"),
  title,
  expression: Type.String({ minLength: 1, maxLength: 512 }),
  initialX: Type.Optional(Type.Number()),
  min: Type.Number(),
  max: Type.Number(),
  parameters,
});

const content = Type.String({ minLength: 1 });
const passage = { blockId: id, label: title, note: Type.Optional(content) };
const compare = { type: Type.Literal("compare"), title };
const diff = { type: Type.Literal("diff"), title, blockId: id };
const comparison = object({
  ...compare,
  passages: Type.Array(object({ ...passage, text: content, offset: index }), { minItems: 2 }),
});
const difference = object({
  ...diff,
  original: Type.String(),
  revised: Type.String(),
  otherBlockId: Type.Optional(id),
});
const comparisonRequest = object({
  ...compare,
  passages: Type.Array(object({ ...passage, quote: Type.Optional(content) }), { minItems: 2 }),
});
const differenceRequest = Type.Union([
  object({ ...diff, otherBlockId: id }),
  object({ ...diff, revised: Type.String() }),
]);

const resolvedLinks = {
  references: Type.Optional(
    Type.Array(
      object({
        at: index,
        blockId: id,
        quote: Type.Optional(object({ text: content, offset: index })),
      }),
    ),
  ),
};

const quiz = {
  type: Type.Literal("quiz"),
  title,
  choices: Type.Array(content, { minItems: 2, uniqueItems: true }),
  answer: index,
  explanation: content,
};
const checklist = object({
  type: Type.Literal("checklist"),
  title,
  items: Type.Array(content, { minItems: 1 }),
});

function layout<Activity extends TSchema, Links extends Record<string, TSchema>>(
  activity: Activity,
  links: Links,
) {
  return object({
    type: Type.Union([
      Type.Literal("steps"),
      Type.Literal("tabs"),
      Type.Literal("columns"),
      Type.Literal("stack"),
      Type.Literal("disclosure"),
    ]),
    title,
    panels: Type.Array(
      object({
        label: title,
        text: Type.Optional(content),
        formula: Type.Optional(content),
        view: Type.Optional(activity),
        ...links,
      }),
      { minItems: 1 },
    ),
  });
}

const diagram = {
  type: Type.Literal("diagram"),
  title,
  edges: Type.Array(object({ from: id, to: id, label: Type.Optional(title) }), { minItems: 1 }),
};
const node = { id, label: title, note: Type.Optional(content) };
const diagramRequest = object({
  ...diagram,
  nodes: Type.Array(
    object({
      ...node,
      blockId: Type.Optional(id),
      quote: Type.Optional(content),
    }),
    { minItems: 2 },
  ),
});
const diagramView = object({
  ...diagram,
  nodes: Type.Array(
    object({
      ...node,
      source: Type.Optional(object({ blockId: id, text: content, offset: index })),
    }),
    { minItems: 2 },
  ),
});

const script = { type: Type.Literal("javascript"), title };
const scriptRequest = Type.Union([
  object({ ...script, blockId: id, parameters: Type.Optional(parameters) }),
  object({ ...script, code: content, parameters: Type.Optional(parameters) }),
]);
const javascript = object({ ...script, code: content, blockId: Type.Optional(id), parameters });
const activity = Type.Union([
  diagramView,
  chart,
  comparison,
  difference,
  plot,
  object({ ...quiz, ...resolvedLinks }),
  checklist,
  javascript,
]);

export const ReadingViewBlockSchema = Type.Unsafe<ReadingViewBlock>(
  object({
    type: Type.Literal("readingView"),
    id,
    view: Type.Union([activity, layout(activity, resolvedLinks)]),
  }),
);

/** The input vocabulary names source blocks. Only the service can populate their contents. */
const chartRequest = object({
  type: Type.Literal("chart"),
  title,
  blockId: id,
  style: Type.Optional(style),
  labelColumn: Type.Optional(index),
  valueColumns: Type.Optional(Type.Array(index, { minItems: 1, uniqueItems: true })),
});
const activityRequest = Type.Union([
  diagramRequest,
  chartRequest,
  comparisonRequest,
  differenceRequest,
  scriptRequest,
  plot,
  object(quiz),
  checklist,
]);
export type ActivityRequest = Static<typeof activityRequest>;
export const ReadingViewRequest = Type.Union([activityRequest, layout(activityRequest, {})]);
export type ReadingViewRequest = Static<typeof ReadingViewRequest>;

/** Position of a complete interactive fence in the streamed Markdown, in UTF-16 code units. */
export const PreviewView = object({ offset: index, block: ReadingViewBlockSchema });
export type PreviewView = Static<typeof PreviewView>;

/** Each delta carries newly completed views. Offset zero replaces the stream on replay. */
export function mergeViewPreviews(
  current: PreviewView[] | undefined,
  delta: { readonly offset: number; readonly views?: PreviewView[] | undefined },
): PreviewView[] | undefined {
  if (!current || delta.offset === 0) return delta.views;
  return delta.views ? [...current, ...delta.views] : current;
}
