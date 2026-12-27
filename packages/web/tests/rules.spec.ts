import { expect, test, type Page } from "@playwright/test";
import type {
  Chapter,
  GlossPatch,
  InsertBlocksPatch,
  Patch,
  RewritePatch,
  Verification,
} from "@margent/document";
import type { AgentStatus, GlossReport, Rule, RuleParameters, RuleScope } from "@margent/protocol";
import { showReaderTools, library, passage, sourceId, versionId } from "./library.js";

/** The ID of a window's reading session, which rule requests name. */
const SESSION = expect.stringMatching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
);

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const RUST = "11111111-1111-4111-8111-111111111111";
const GLOSS = "22222222-2222-4222-8222-222222222222";
const SUBSTITUTION = "33333333-3333-4333-8333-333333333333";
const PARAPHRASE = "44444444-4444-4444-8444-444444444444";

const withModel: AgentStatus = {
  providers: [],
  model: { provider: "anthropic", id: "test-model" },
  chosen: null,
  models: [],
  refusedEndpoints: [],
};

function paragraph(id: string, text: string) {
  return { type: "paragraph" as const, id, content: [{ type: "text" as const, text }] };
}
function listing(id: string, code: string) {
  return { type: "codeListing" as const, id, language: "python", code };
}

const examples: Chapter = {
  id: "examples",
  title: "Examples",
  blocks: [
    paragraph("intro", "The examples in this chapter run on a small server."),
    listing("c1", "print('one')"),
    {
      type: "paragraph",
      id: "config",
      content: [
        { type: "text", text: "Set " },
        { type: "inlineCode", text: "port" },
        { type: "text", text: " in the project file." },
      ],
    },
    listing("c2", "print('two')"),
    listing("c3", "print('three')"),
    listing("c5", "print('five')"),
    paragraph("g1", "Lending at interest was once called usury in the town records."),
    paragraph("g2", "Adam Smith described the division of labour in a pin factory."),
    {
      type: "table",
      id: "t1",
      headerRows: 0,
      rows: [[{ content: [{ type: "text", text: "Plain cell" }] }]],
    },
    ...Array.from({ length: 40 }, (_, index) => [
      paragraph(`f${String(index)}`, `${String(index)}. ${passage.repeat(3)}`),
      // A gloss in the middle of the chapter, which the reader only scrolls past.
      ...(index === 10
        ? [paragraph("g3", "The ledger recorded every tithe that the parish collected.")]
        : []),
    ]).flat(),
  ],
};
const later: Chapter = {
  id: "later",
  title: "Later",
  blocks: [listing("c4", "print('four')"), paragraph("later-text", passage)],
};

function rule(
  id: string,
  parameters: RuleParameters,
  scope: RuleScope,
  extra: Partial<Rule> = {},
): Rule {
  return {
    id,
    versionId,
    parameters,
    wording: "",
    scope,
    state: "active",
    revision: "0".repeat(64),
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  };
}
const rustRule = rule(
  RUST,
  { kind: "codeTranslation", language: "rust" },
  { kind: "document" },
  { wording: "Keep the comments in English" },
);

function header(id: string, blockId: string, quote: string, ruleId: string) {
  return {
    id,
    anchor: { blockId, quote },
    author: "agent" as const,
    trigger: { kind: "rule" as const, ruleId },
    pinned: false,
    enabled: true,
    createdAt: 2,
  };
}
function codeRewrite(
  id: string,
  blockId: string,
  code: string,
  extra: Partial<RewritePatch> = {},
): RewritePatch {
  return {
    ...header(id, blockId, code, RUST),
    kind: "transform",
    operation: "rewrite",
    replacement: [{ type: "text", text: `fn main() { println!("${blockId}"); }` }],
    language: "rust",
    ...extra,
  };
}
function gloss(id: string, blockId: string, term: string, short: string, outside: boolean) {
  const patch: GlossPatch = {
    ...header(id, blockId, term, GLOSS),
    kind: "annotation",
    operation: "gloss",
    term,
    short,
    body: [paragraph(`${id}-body`, `An explanation of ${term}.`)],
    outside,
  };
  return patch;
}

async function open(page: Page) {
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="intro"]')).toBeVisible();
}

/** Selects characters `start` to `end` of the text of a block. */
async function select(page: Page, blockId: string, start: number, end: number) {
  await page.locator(`[data-block="${blockId}"]`).evaluate(
    (element, [from, to]) => {
      const text =
        element.querySelector("code")?.firstChild ??
        element.querySelector("td")?.firstChild ??
        element.firstChild;
      if (text === null) throw new Error("No text");
      const range = document.createRange();
      range.setStart(text, from ?? 0);
      range.setEnd(text, to ?? 0);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    },
    [start, end],
  );
}

/** Scrolls the view so that the block's top is `offset` pixels below the top of the view. */
async function scrollTo(page: Page, blockId: string, offset = 10) {
  await page.locator(`[data-block="${blockId}"]`).evaluate((element, inset) => {
    const container = element.closest(".reader-scroll");
    if (container === null) throw new Error("No scroll container");
    container.scrollTop +=
      element.getBoundingClientRect().top - container.getBoundingClientRect().top - inset;
  }, offset);
}

/** The preview control of a rule, without the fading copy of content that a change replaced. */
function previewOf(page: Page, ruleId: string) {
  return page.locator(`.rule-preview[data-rule="${ruleId}"]:not(.patch-ghost .rule-preview)`);
}

async function openRules(page: Page) {
  await showReaderTools(page);
  await page.getByRole("button", { name: /^Rules \(/u }).click();
  const list = page.getByRole("dialog", { name: "Rules of this document" });
  await expect(list).toBeVisible();
  return list;
}

test("the Windows rule picker shows parameters for the selected kind", async ({
  page,
  context,
}) => {
  await library(context, [], { chapter: examples, agent: withModel });
  await page.addInitScript(() => {
    window.__margentWindows = {
      postMessage: (message) =>
        Promise.resolve(message.command === "getPreferences" ? { view: "scroll" } : null),
    };
  });
  await open(page);
  await select(page, "c1", 0, 5);
  await page.getByRole("button", { name: "Make a rule" }).click();
  const panel = page.getByRole("dialog", { name: "Make a rule" });
  const kind = panel.getByRole("combobox", { name: "Kind" });
  const language = panel.getByRole("combobox", { name: "Language", exact: true });
  await expect(kind).toContainText("Code in another language");
  await language.click();
  await page.getByRole("listbox").getByRole("option", { name: "Rust", exact: true }).click();
  await kind.click();
  await page
    .getByRole("listbox")
    .getByRole("option", { name: "Your values in examples", exact: true })
    .click();
  await expect(language).toHaveCount(0);
  await kind.click();
  await page
    .getByRole("listbox")
    .getByRole("option", { name: "Code in another language", exact: true })
    .click();
  await expect(language).toContainText("Rust");
});

test("the rule list counts the blocks a rule's enabled patches modify in the current chapter", async ({
  page,
  context,
}) => {
  const glossRule = rule(
    GLOSS,
    { kind: "gloss", subjects: ["terms", "people"] },
    { kind: "document" },
  );
  await library(
    context,
    [
      codeRewrite("r1", "c1", "print('one')"),
      codeRewrite("r2", "c2", "print('two')"),
      codeRewrite("r3", "c3", "print('three')", { enabled: false }),
      codeRewrite("r4", "c4", "print('four')"),
      gloss("gloss-usury", "g1", "usury", "excessive interest", true),
    ],
    { chapter: examples, otherChapters: [later], rules: [rustRule, glossRule], agent: withModel },
  );
  await open(page);
  await showReaderTools(page);
  await expect(page.getByRole("button", { name: "Rules (2)" })).toBeVisible();
  const list = await openRules(page);
  const rust = list.getByRole("region", { name: "Code in Rust · “Keep the comments in English”" });
  await expect(rust).toContainText("Applies to the whole document");
  await expect(rust).toContainText("Modifies 2 blocks in this chapter");
  const glosses = list.getByRole("region", { name: "Glosses of terms and people" });
  await expect(glosses).toContainText("Modifies 1 block in this chapter");
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();

  await page.getByRole("button", { name: "Contents" }).click();
  await page
    .getByRole("navigation", { name: "Contents" })
    .getByRole("button", { name: "Later" })
    .click();
  await expect(page.locator('[data-block="c4"]')).toBeVisible();
  const again = await openRules(page);
  await expect(again.getByRole("region", { name: /^Code in Rust/u })).toContainText(
    "Modifies 1 block in this chapter",
  );
  await expect(again.getByRole("region", { name: "Glosses of terms and people" })).toContainText(
    "Modifies 0 blocks in this chapter",
  );
});

test("Make a rule previews a rule on the selected block, and its promotion control widens, rewords, or discards it", async ({
  page,
  context,
}) => {
  const substitution = rule(
    SUBSTITUTION,
    { kind: "substitution" },
    { kind: "block", blockId: "config" },
  );
  const paraphrase = rule(
    PARAPHRASE,
    { kind: "alongside", mode: "paraphrase" },
    { kind: "block", blockId: "intro" },
  );
  const insertion: InsertBlocksPatch = {
    ...header("paraphrase-1", "intro", "The examples", PARAPHRASE),
    kind: "annotation",
    operation: "insertBlocks",
    blocks: [
      {
        type: "callout",
        id: "paraphrase-1",
        blocks: [paragraph("paraphrase-1-text", "In short, the examples need a server.")],
      },
    ],
  };
  const replacement: Patch = {
    ...header("substitution-1", "config", "port", SUBSTITUTION),
    kind: "transform",
    operation: "rewrite",
    replacement: [{ type: "inlineCode", text: "5433" }],
  };
  const peer = await library(context, [insertion, replacement], {
    chapter: examples,
    rules: [substitution, paraphrase],
    agent: withModel,
  });
  await open(page);

  // A table without inline code is a candidate of no kind.
  await select(page, "t1", 0, 5);
  await expect(page.getByRole("button", { name: "Highlight" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Make a rule" })).toHaveCount(0);

  await select(page, "c1", 0, 5);
  await page.getByRole("button", { name: "Make a rule" }).click();
  const panel = page.getByRole("dialog", { name: "Make a rule" });
  await expect(panel.getByRole("radio", { name: "Code in another language" })).toBeChecked();
  await expect(panel.getByRole("radio", { name: "Your values in examples" })).toBeVisible();
  await expect(panel.getByRole("radio", { name: "Glosses" })).toHaveCount(0);
  const languages = panel.getByLabel("Language", { exact: true });
  await expect(languages.locator("option", { hasText: "Python" })).toHaveCount(0);
  await languages.selectOption("rust");
  await panel.getByLabel("Your wording (optional)").fill("Keep the comments");
  await panel.getByRole("button", { name: "Preview on this block" }).click();
  await expect
    .poll(() => peer.ruleRequests.created)
    .toEqual([
      {
        versionId,
        parameters: { kind: "codeTranslation", language: "rust" },
        wording: "Keep the comments",
        scope: { kind: "block", blockId: "c1" },
        readingSession: SESSION,
      },
    ]);
  await expect(panel).toBeHidden();
  const created = peer.rules.find(
    (entry) => entry.scope.kind === "block" && entry.scope.blockId === "c1",
  );
  if (created === undefined) throw new Error("No rule was created");
  const control = previewOf(page, created.id);
  await expect(control).toHaveAttribute("role", "status");
  await expect(control).toContainText("Previewing “Code in Rust”…");

  peer.addRulePatches([
    {
      ...codeRewrite("preview-1", "c1", "print('one')"),
      trigger: { kind: "rule", ruleId: created.id },
    },
  ]);
  peer.ruleEvent({
    type: "ruleApplied",
    sourceId,
    ruleId: created.id,
    blockIds: ["c1"],
    results: [{ blockId: "c1", outcome: "modified" }],
  });
  const promotion = page.getByRole("group", { name: "Preview of “Code in Rust”" });
  await expect(promotion).toBeVisible();
  await expect(page.locator('[data-block="c1"]')).toContainText('println!("c1")');
  await promotion.getByRole("button", { name: "Apply to chapter" }).click();
  await expect
    .poll(() => peer.ruleRequests.updated)
    .toEqual([{ ruleId: created.id, body: { scope: { kind: "chapter", chapterId: "examples" } } }]);
  await expect(promotion).toHaveCount(0);

  const substitutionControl = previewOf(page, SUBSTITUTION);
  await substitutionControl.getByRole("button", { name: "Apply to document" }).click();
  await expect
    .poll(() => peer.ruleRequests.updated.at(-1))
    .toEqual({
      ruleId: SUBSTITUTION,
      body: { scope: { kind: "document" } },
    });

  const paraphraseControl = previewOf(page, PARAPHRASE);
  await paraphraseControl.getByRole("button", { name: "Edit wording" }).click();
  const editor = page.getByRole("dialog", { name: "Edit wording" });
  await editor.getByLabel("Your wording (optional)").fill("Use plain words");
  await editor.getByRole("button", { name: "Save wording" }).click();
  await expect
    .poll(() => peer.ruleRequests.updated.at(-1))
    .toEqual({
      ruleId: PARAPHRASE,
      body: { wording: "Use plain words" },
    });
  await expect(editor).toBeHidden();
  // The preview is computed again under the new wording.
  await expect(paraphraseControl).toContainText("Previewing “Paraphrase alongside”…");
  await paraphraseControl.getByRole("button", { name: "Discard" }).click();
  await expect.poll(() => peer.ruleRequests.deleted).toEqual([PARAPHRASE]);
  await expect(paraphraseControl).toHaveCount(0);
  await expect(page.locator('[data-block="paraphrase-1-text"]')).toHaveCount(0);
});

test("a failed preview reports its message", async ({ page, context }) => {
  const peer = await library(context, [], { chapter: examples, agent: withModel });
  await open(page);
  await select(page, "g1", 0, 7);
  await page.getByRole("button", { name: "Make a rule" }).click();
  const panel = page.getByRole("dialog", { name: "Make a rule" });
  await panel.getByRole("radio", { name: "Glosses" }).check();
  await panel.getByRole("button", { name: "Preview on this block" }).click();
  await expect.poll(() => peer.ruleRequests.created.length).toBe(1);
  const created = peer.rules[0];
  if (created === undefined) throw new Error("No rule was created");
  expect(created.parameters).toEqual({ kind: "gloss", subjects: ["terms"], language: "en" });
  peer.ruleEvent({
    type: "ruleApplied",
    sourceId,
    ruleId: created.id,
    blockIds: ["g1"],
    results: [{ blockId: "g1", outcome: "failed", message: "The answer was not valid JSON." }],
  });
  const control = previewOf(page, created.id);
  await expect(control).toContainText(
    "“Glosses of terms” could not change this block: The answer was not valid JSON.",
  );
  await control.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => peer.ruleRequests.retried).toEqual([created.id]);
});

test("the rule list pauses, restricts, rewords, retries, and deletes a rule, and creates a new one", async ({
  page,
  context,
}) => {
  const peer = await library(
    context,
    [
      codeRewrite("r1", "c1", "print('one')"),
      codeRewrite("r2", "c2", "print('two')"),
      codeRewrite("r3", "c3", "print('three')", { enabled: false }),
      codeRewrite("r4", "c4", "print('four')"),
    ],
    { chapter: examples, otherChapters: [later], rules: [rustRule], agent: withModel },
  );
  await open(page);
  const list = await openRules(page);
  const entry = list.getByRole("region", { name: /^Code in Rust/u });

  await entry.getByRole("button", { name: "Pause" }).click();
  await expect
    .poll(() => peer.ruleRequests.updated)
    .toEqual([{ ruleId: RUST, body: { state: "paused" } }]);
  await expect(entry).toContainText("Paused");
  await entry.getByRole("button", { name: "Resume" }).click();
  // The resume names the reading session, in which the service counts the start.
  await expect
    .poll(() => peer.ruleRequests.updated.at(-1)?.body)
    .toEqual({ state: "active", readingSession: SESSION });

  const scope = entry.getByRole("group", { name: "Scope" });
  await expect(scope.getByRole("button", { name: "The document" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await scope.getByRole("button", { name: "This chapter" }).click();
  await expect
    .poll(() => peer.ruleRequests.updated.at(-1)?.body)
    .toEqual({
      scope: { kind: "chapter", chapterId: "examples" },
    });
  await expect(entry).toContainText("Applies to the chapter “Examples”");
  await scope.getByRole("button", { name: "This block" }).click();
  await expect
    .poll(() => peer.ruleRequests.updated.at(-1)?.body)
    .toEqual({
      scope: { kind: "block", blockId: "c1" },
    });

  await entry.getByRole("button", { name: "Edit wording" }).click();
  const editor = page.getByRole("dialog", { name: "Edit wording" });
  await expect(editor.getByLabel("Your wording (optional)")).toHaveValue(
    "Keep the comments in English",
  );
  await editor.getByLabel("Your wording (optional)").fill("Use idiomatic Rust");
  await editor.getByRole("button", { name: "Save wording" }).click();
  await expect
    .poll(() => peer.ruleRequests.updated.at(-1)?.body)
    .toEqual({
      wording: "Use idiomatic Rust",
    });
  await expect(editor).toBeHidden();

  peer.ruleEvent({
    type: "ruleApplied",
    sourceId,
    ruleId: RUST,
    blockIds: ["c5"],
    results: [
      { blockId: "c5", outcome: "failed", message: "The listing was missing from the answer." },
    ],
  });
  const failures = entry.getByRole("group", { name: "1 block could not be changed:" });
  await expect(failures).toContainText("The listing was missing from the answer.");
  await failures.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => peer.ruleRequests.retried).toEqual([RUST]);
  await expect(failures).toContainText("Trying again…");

  await entry.getByRole("button", { name: "Delete rule" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete “Code in Rust”?" });
  await expect(confirm).toContainText("This reverts the rule’s changes to 4 blocks at once.");
  await expect(confirm).toContainText("Your notes on them stay");
  await confirm.getByRole("button", { name: "Delete rule" }).click();
  await expect.poll(() => peer.ruleRequests.deleted).toEqual([RUST]);
  await expect(confirm).toBeHidden();
  await expect(entry).toHaveCount(0);
  expect(peer.layer.patches).toHaveLength(0);
  await expect(page.locator(".rewrite-block")).toHaveCount(0);

  await list.getByRole("button", { name: "New rule" }).click();
  const form = list.getByRole("region", { name: "New rule" });
  await form.getByRole("radio", { name: "Glosses" }).check();
  await form.getByRole("checkbox", { name: "People" }).check();
  await form.getByRole("radio", { name: "The document" }).check();
  await form.getByLabel("Your wording (optional)").fill("Only before the first chapter");
  await form.getByRole("button", { name: "Create rule" }).click();
  await expect
    .poll(() => peer.ruleRequests.created)
    .toEqual([
      {
        versionId,
        parameters: { kind: "gloss", subjects: ["terms", "people"], language: "en" },
        wording: "Only before the first chapter",
        scope: { kind: "document" },
        readingSession: SESSION,
      },
    ]);
  await expect(
    list.getByRole("region", {
      name: "Glosses of terms and people · “Only before the first chapter”",
    }),
  ).toContainText("Applies to the whole document");

  await list.getByRole("button", { name: "New rule" }).click();
  await form.getByRole("radio", { name: "Paraphrase or translation alongside" }).check();
  await expect(form.getByLabel("Translate into")).toHaveValue("en");
  await form.getByLabel("Translate into").selectOption("zh-Hans");
  await form.getByRole("button", { name: "Create rule" }).click();
  await expect
    .poll(() => peer.ruleRequests.created.at(-1))
    .toEqual({
      versionId,
      parameters: { kind: "alongside", mode: "translation", language: "zh-Hans" },
      wording: "",
      scope: { kind: "chapter", chapterId: "examples" },
      readingSession: SESSION,
    });
});

test("the rule list's footer shows the reading session's readiness and says when no model is available", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { chapter: examples, rules: [rustRule] });
  await open(page);
  const list = await openRules(page);
  await expect(list).toContainText(
    "No model is available, so rules are not applied. Set up a provider in Settings.",
  );
  await expect.poll(() => peer.readingWindows.length).toBeGreaterThan(0);
  peer.ruleEvent({ type: "ruleReadiness", sourceId, versionId, ready: 18, total: 20 });
  await expect(list.getByRole("status")).toHaveText("Ready on arrival: 18 of 20 blocks");
  // Counts about another version, such as a report sent before the window moved, are not shown.
  peer.ruleEvent({ type: "ruleReadiness", sourceId, versionId: "version000", ready: 3, total: 4 });
  await page.waitForTimeout(300);
  await expect(list.getByRole("status")).toHaveText("Ready on arrival: 18 of 20 blocks");
});

test("a block in view shows a faint progress mark while a rule applies to it", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], {
    chapter: examples,
    rules: [rustRule],
    agent: withModel,
  });
  await open(page);
  const block = page.locator('[data-block="c2"]');
  peer.ruleEvent({ type: "ruleApplying", sourceId, ruleId: RUST, blockIds: ["c2", "c3"] });
  await expect(block).toHaveClass(/rule-applying/u);
  await expect(block).toHaveAttribute("aria-busy", "true");
  peer.ruleEvent({
    type: "ruleApplied",
    sourceId,
    ruleId: RUST,
    blockIds: ["c2"],
    results: [{ blockId: "c2", outcome: "unchanged" }],
  });
  await expect(block).not.toHaveClass(/rule-applying/u);
  await expect(page.locator('[data-block="c3"]')).toHaveClass(/rule-applying/u);
  // A call that ends without a result, such as one cancelled or left behind by a change of its
  // rule, ends the mark of its blocks as well.
  peer.ruleEvent({ type: "ruleApplied", sourceId, ruleId: RUST, blockIds: ["c3"], results: [] });
  await expect(page.locator('[data-block="c3"]')).not.toHaveClass(/rule-applying/u);
});

test("only a verified listing shows a check mark; a failed one shows its diagnostic and the source on request", async ({
  page,
  context,
}) => {
  const outcomes: Record<string, Verification> = {
    c1: { state: "verified", level: "run", toolchain: "Node.js 22" },
    c2: {
      state: "failed",
      level: "compile",
      toolchain: "rustc 1.82",
      diagnostic: "error[E0425]: cannot find value `x` in this scope",
    },
    c3: { state: "unverified", reason: "noToolchain" },
    c5: { state: "pending" },
  };
  const codes: Record<string, string> = {
    c1: "print('one')",
    c2: "print('two')",
    c3: "print('three')",
    c5: "print('five')",
  };
  await library(
    context,
    Object.entries(outcomes).map(([blockId, verification]) =>
      codeRewrite(`r-${blockId}`, blockId, codes[blockId] ?? "", { verification }),
    ),
    { chapter: examples, rules: [rustRule], agent: withModel },
  );
  await open(page);
  const rewrite = (blockId: string) =>
    page.locator(".rewrite-block", { has: page.locator(`[data-block="${blockId}"]`) });
  await expect(page.locator(".verification-mark.verified")).toHaveCount(1);
  const check = rewrite("c1").locator(".verification-mark.verified");
  await expect(check).toHaveAttribute("title", "Verified: runs successfully with Node.js 22");
  await check.click();
  await expect(rewrite("c1")).toContainText("Verified: runs successfully with Node.js 22");

  const failed = page.locator(".patch-row", { has: page.locator('[data-block="c2"]') });
  await expect(failed.locator(".verification-mark.verified")).toHaveCount(0);
  await expect(page.locator('[data-block="c2"]')).toContainText('println!("c2")');
  await expect(failed).toContainText("Does not compile with rustc 1.82");
  const diagnostic = failed.getByRole("region", { name: "Diagnostic" });
  await expect(diagnostic).toContainText("error[E0425]: cannot find value `x` in this scope");
  const original = rewrite("c2").locator(".original-version");
  await expect(original).toBeHidden();
  await diagnostic.getByRole("button", { name: "Show source listing" }).click();
  await expect(original).toBeVisible();
  await expect(original).toContainText("print('two')");
  await expect(page.locator('[data-block="c2"]')).toBeHidden();
  await diagnostic.getByRole("button", { name: "Show rewrite" }).click();
  await expect(page.locator('[data-block="c2"]')).toBeVisible();

  await expect(rewrite("c3").locator(".verification-mark.verified")).toHaveCount(0);
  await expect(rewrite("c3").locator(".rewrite-header")).toContainText(
    "UnverifiedNo toolchain for this language is installed on this computer.",
  );
  await expect(rewrite("c5").locator(".rewrite-header > *")).toHaveCount(1);
});

test("a rule's result can be pinned and unpinned from its patch details", async ({
  page,
  context,
}) => {
  const peer = await library(context, [codeRewrite("r-c1", "c1", "print('one')")], {
    chapter: examples,
    rules: [rustRule],
    agent: withModel,
  });
  await open(page);
  await showReaderTools(page);
  await page.getByRole("button", { name: "Patches", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Inspect patch" }).click();
  const details = page.getByRole("dialog");
  await details.getByRole("button", { name: "Pin", exact: true }).click();
  await expect
    .poll(() => peer.layer.patches.find((patch) => patch.id === "r-c1")?.pinned)
    .toBe(true);
  await details.getByRole("button", { name: "Unpin" }).click();
  await expect
    .poll(() => peer.layer.patches.find((patch) => patch.id === "r-c1")?.pinned)
    .toBe(false);
});

test("glosses show their short text after the term, open a card, and are reported as opened or passed", async ({
  page,
  context,
}) => {
  const peer = await library(
    context,
    [
      gloss("gloss-usury", "g1", "usury", "excessive interest", true),
      gloss("gloss-smith", "g2", "Adam Smith", "Scottish economist", false),
      gloss("gloss-tithe", "g3", "tithe", "a tenth of produce", false),
    ],
    {
      chapter: examples,
      rules: [rule(GLOSS, { kind: "gloss", subjects: ["terms", "people"] }, { kind: "document" })],
      agent: withModel,
    },
  );
  await open(page);
  const short = page.getByRole("button", { name: "Gloss of “usury”" });
  await expect(short).toHaveText("excessive interest");
  expect(
    await short.evaluate((element) => ({
      after: element.previousElementSibling?.textContent,
      color: getComputedStyle(element).color,
    })),
  ).toEqual({ after: "usury", color: "rgb(28, 110, 119)" });
  await short.click();
  const card = page.getByRole("dialog", { name: "Gloss of “usury”" });
  await expect(card).toContainText("An explanation of usury.");
  await expect(card).toContainText("From outside the document");
  const opened: GlossReport = {
    id: expect.stringMatching(uuid) as unknown as string,
    versionId,
    patchId: "gloss-usury",
    outcome: "opened",
  };
  await expect.poll(() => peer.glossReports).toEqual([opened]);
  await card.getByRole("button", { name: "Close" }).click();
  await expect(page.locator('.gloss-card[data-patch="gloss-smith"] .gloss-outside')).toHaveCount(0);

  // The reader passes the second gloss after it was in view for more than two seconds, and the
  // third after less.
  await page.waitForTimeout(2300);
  await scrollTo(page, "g3", 200);
  await expect
    .poll(() => peer.glossReports)
    .toEqual([opened, { ...opened, patchId: "gloss-smith", outcome: "passed" }]);
  await page.waitForTimeout(400);
  await scrollTo(page, "f39");
  await page.waitForTimeout(400);
  expect(peer.glossReports).toHaveLength(2);
});

test("a gloss report keeps its ID when it is sent again after the connection returns", async ({
  page,
  context,
}) => {
  const peer = await library(
    context,
    [gloss("gloss-usury", "g1", "usury", "excessive interest", true)],
    {
      chapter: examples,
      rules: [rule(GLOSS, { kind: "gloss", subjects: ["terms"] }, { kind: "document" })],
      dropFirstGlossResponse: true,
    },
  );
  const attempts: GlossReport[] = [];
  await page.route("**/history/glosses", async (route) => {
    attempts.push(route.request().postDataJSON() as GlossReport);
    await route.fallback();
  });
  await open(page);
  const failure = page.waitForEvent("requestfailed", (request) =>
    request.url().endsWith("/history/glosses"),
  );
  await page.getByRole("button", { name: "Gloss of “usury”" }).click();
  await failure;
  const acknowledged = page.waitForResponse("**/history/glosses");
  await peer.disconnect();
  expect((await acknowledged).status()).toBe(204);
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(peer.glossReports).toHaveLength(1);
});

test("the reading window is reported when the document opens and when the view settles after scrolling", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { chapter: examples, agent: withModel });
  await open(page);
  await expect.poll(() => peer.readingWindows.length).toBeGreaterThan(0);
  expect(peer.readingWindows[0]).toMatchObject({
    type: "readingWindow",
    sourceId,
    versionId,
    view: { first: "intro" },
  });
  const opened = peer.readingWindows.length;

  // Scrolling without pause reports nothing until the view settles.
  for (let step = 1; step <= 12; step += 1) {
    await page.locator(".reader-scroll").evaluate((element) => {
      element.scrollTop += 60;
    });
    await page.waitForTimeout(40);
  }
  await scrollTo(page, "f20");
  await expect.poll(() => peer.readingWindows.at(-1)?.view.first, { timeout: 3000 }).toBe("f20");
  expect(peer.readingWindows.length - opened).toBeLessThanOrEqual(2);
  const report = peer.readingWindows.at(-1);
  if (report === undefined) throw new Error("No reading window");
  const placement = await page.evaluate(
    ({ last, ahead }) => {
      const container = document.querySelector(".reader-scroll");
      if (container === null) throw new Error("No scroll container");
      const bounds = container.getBoundingClientRect();
      const top = (id: string) =>
        document.querySelector(`[data-block="${id}"]`)?.getBoundingClientRect().top ?? NaN;
      const next = document.querySelector(`[data-block="${ahead}"]`)?.nextElementSibling;
      return {
        lastInView: top(last) < bounds.bottom,
        afterLastBelowView:
          (document
            .querySelector(`[data-block="${last}"]`)
            ?.nextElementSibling?.getBoundingClientRect().top ?? Infinity) >= bounds.bottom,
        aheadWithin: top(ahead) < bounds.bottom + 2 * bounds.height,
        nextBeyond:
          (next?.getBoundingClientRect().top ?? Infinity) >= bounds.bottom + 2 * bounds.height,
      };
    },
    { last: report.view.last, ahead: report.ahead },
  );
  expect(placement).toEqual({
    lastInView: true,
    afterLastBelowView: true,
    aheadWithin: true,
    nextBeyond: true,
  });
  expect(Number(report.ahead.slice(1))).toBeGreaterThan(Number(report.view.last.slice(1)));
});

test("new familiarity changes only the visible hints and pinned explanations stay complete", async ({
  page,
  context,
}) => {
  const rules = [
    rule(GLOSS, { kind: "gloss", subjects: ["terms", "people"] }, { kind: "document" }),
  ];
  const entries = [
    gloss("usury", "g1", "usury", "excessive interest", true),
    gloss("smith", "g2", "Adam Smith", "Scottish economist", false),
    { ...gloss("tithe", "g3", "tithe", "a tenth of produce", false), pinned: true },
  ];
  const peer = await library(context, entries, { chapter: examples, rules, agent: withModel });
  await page.route("**/api/sources/*/rules", async (route) => {
    await route.fulfill({
      json: {
        versionId,
        rules,
        failures: [],
        glosses: [
          { patchId: "usury", display: "compact" },
          { patchId: "smith", display: "hidden" },
          { patchId: "tithe", display: "hidden" },
        ],
      },
    });
  });
  await open(page);
  const hint = page.getByRole("button", { name: "Gloss of “usury”" });
  await expect(hint).toHaveText("·");
  await hint.click();
  await expect(page.getByRole("dialog", { name: "Gloss of “usury”" })).toContainText(
    "An explanation of usury.",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Gloss of “Adam Smith”" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Gloss of “tithe”" })).toHaveText(
    "a tenth of produce",
  );
  expect(peer.submissions).toHaveLength(0);
});
