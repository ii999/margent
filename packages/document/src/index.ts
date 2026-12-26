export {
  compilePlot,
  plotFunction,
  validParameters,
  type PlotTerm,
  type PlotView,
  type Parameter,
} from "./plot.js";
export type {
  ReadingViewBlock,
  ReadingView,
  SourceExcerpt,
  ComparisonView,
  DiffView,
  DiagramView,
  Activity,
  QuizView,
  StudyReference,
  ChecklistView,
  ScriptView,
  LayoutView,
  Panel,
  ChartView,
  ChartRow,
  ChartCell,
  ChartRequest,
  ChartError,
} from "./reading-view.js";
export { chartFromTable } from "./reading-view.js";

export type {
  Block,
  Blocked,
  BlockedReason,
  BlockQuote,
  Callout,
  Chapter,
  CodeListing,
  ContainerBlock,
  Emphasis,
  Figure,
  Footnote,
  FootnoteReference,
  Formula,
  Heading,
  HeadingLevel,
  IndexedBlock,
  Inline,
  InlineCode,
  InlineFormula,
  InsertedBlock,
  LeafBlock,
  LineBreak,
  Link,
  LinkTarget,
  List,
  ListItem,
  MaterialEncoding,
  Paragraph,
  ProtectedMaterial,
  SourceVersion,
  Strong,
  Table,
  TableCell,
  TextRun,
  ThematicBreak,
} from "./model.js";
export {
  blockText,
  childBlocks,
  indexLeafBlocks,
  inlineText,
  isLeafBlock,
  TABLE_CELL_SEPARATOR,
  TABLE_ROW_SEPARATOR,
} from "./model.js";

export type { Result } from "./result.js";
export type { QuoteSelector, TextRange } from "./quote.js";
export { CONTEXT_LENGTH, matchQuote, selectorFor, trimRange } from "./quote.js";

export { pointReferences } from "./patch.js";
export type {
  Anchor,
  AnnotationPatch,
  ArrangementPatch,
  DetailPatch,
  ExercisePatch,
  DetailScope,
  DetailLevel,
  ReadingPoint,
  GuidePatch,
  OrderTarget,
  ReorderPatch,
  Author,
  Composed,
  ConversationPatch,
  GlossPatch,
  HighlightPatch,
  InsertBlocksPatch,
  MarginNotePatch,
  Origin,
  Patch,
  PatchLayer,
  PopoverPatch,
  RewritePatch,
  TransformPatch,
  Trigger,
  Verification,
  VerificationLevel,
} from "./patch.js";
export { createLayer, emptyLayer } from "./patch.js";

export type { AnchorCandidate, AnchorError, DetachReason } from "./chain.js";
export type { RewriteError } from "./rewrite.js";
export type { CreatedAnchor, Selection, SelectionError } from "./anchor.js";
export { anchorText, createAnchor, resolveAnchor } from "./anchor.js";

export type {
  AppliedTransaction,
  PatchOperation,
  RejectReason,
  Transaction,
  TransactionError,
} from "./transaction.js";
export { applyClientTransaction, applyTransaction } from "./transaction.js";

export type {
  BlockMapping,
  ComposedChapter,
  ComposedDocument,
  ComposeOptions,
  Decoration,
  PatchState,
  TextEdit,
} from "./compose.js";
export { compose } from "./compose.js";
export {
  rateExercise,
  arrangementTime,
  overlappingGoals,
  guideProfile,
  detailsFor,
  chooseDetail,
  switchPatches,
  goalPatches,
  toggleReadingPatch,
  type DetailTarget,
} from "./reading-changes.js";
export {
  arrangementBlock,
  arrangementId,
  isGuideFold,
  visibleReadingOrder,
  type Arrangement,
} from "./arrangement.js";
export {
  blockAnchor,
  chapterAnchor,
  chapterOrderAnchor,
  chapterTitleLength,
  leavesOf,
  sectionsOf,
  unitBlocks,
  permute,
  reorderTargets,
  type Section,
  type ChapterStructure,
} from "./structure.js";

export type {
  DisplayPosition,
  PositionAnchor,
  PositionAnchorError,
  PositionError,
  SourcePosition,
} from "./position.js";
export {
  anchorPosition,
  resolvePosition,
  toDisplayPosition,
  toSourcePosition,
} from "./position.js";

export type { MovedLayer, ReanchoredDependents, ReanchorOutcome } from "./reanchor.js";
export { mapLeafBlocks, moveLayer, reanchorDependents, relocateAnchor } from "./reanchor.js";
