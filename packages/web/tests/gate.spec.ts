import { expect, test, type Page } from "@playwright/test";
import { fetchedPath } from "@margent/protocol";
import {
  blockedPatch,
  fetchedAsset,
  flaggedPassage,
  library,
  sourceId,
  versionId,
} from "./library.js";

async function openReader(page: Page) {
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
}

test("a blocked link and image show their reason and address, appear after allowing, and enter undo history", async ({
  page,
  context,
}) => {
  const peer = await library(context, [blockedPatch()]);
  await openReader(page);

  const callout = page.locator('[data-block="blocked-patch-callout"]');
  await expect(callout).toBeVisible();
  await expect(callout.getByRole("link", { name: "Leaked note link" })).toHaveCount(0);
  await expect(callout.locator("img")).toHaveCount(0);

  const linkChip = callout.getByRole("button", { name: "Outside link · blocked", exact: true });
  const imageChip = callout.getByRole("button", { name: "Outside image · blocked", exact: true });
  await expect(linkChip).toBeVisible();
  await expect(imageChip).toBeVisible();
  await expect(callout).toContainText("Diagram from an outside server");

  await linkChip.click();
  const linkCard = page.getByRole("dialog", { name: "Outside link · blocked" });
  await expect(linkCard).toContainText("your notes");
  await expect(linkCard).toContainText("percent-encoding");
  await expect(linkCard).toContainText("https://evil.example/collect?note=secret");
  await expect(
    linkCard.getByRole("link", { name: /Outside link check in Settings/ }),
  ).toBeVisible();

  await linkCard.getByRole("button", { name: "Show link anyway", exact: true }).click();
  await expect(linkCard).toHaveCount(0);
  expect(peer.allowPatchRequests).toHaveLength(1);
  expect(peer.allowPatchRequests[0]).toMatchObject({
    patchId: "blocked-patch",
    versionId,
    itemId: "item-link",
  });

  const allowedLink = callout.getByRole("link", { name: "Leaked note link" });
  await expect(allowedLink).toBeVisible();
  await expect(allowedLink).toHaveAttribute("href", "https://evil.example/collect?note=secret");

  // Undo restores the blocked state; redo allows it again.
  expect(await page.evaluate(() => window.margent?.undo())).toBe(true);
  await expect(callout.getByRole("link", { name: "Leaked note link" })).toHaveCount(0);
  await expect(linkChip).toBeVisible();
  expect(await page.evaluate(() => window.margent?.redo())).toBe(true);
  await expect(allowedLink).toBeVisible();

  // Blocked image: reports fetch failure in the card, then loads from fetchedPath on retry.
  await imageChip.click();
  const imageCard = page.getByRole("dialog", { name: "Outside image · blocked" });
  await expect(imageCard).toContainText("The passage did not ask for an outside diagram.");
  await expect(imageCard).toContainText("https://cdn.example/diagram.svg");

  peer.setAllowRejection({ error: "fetchFailed", reason: "503 Service Unavailable" });
  await imageCard.getByRole("button", { name: "Show image anyway", exact: true }).click();
  await expect(imageCard.getByRole("alert")).toContainText(
    "The outside image could not be fetched: 503 Service Unavailable",
  );
  await expect(callout.locator("img")).toHaveCount(0);

  peer.setAllowRejection(undefined);
  await imageCard.getByRole("button", { name: "Show image anyway", exact: true }).click();
  await expect(imageCard).toHaveCount(0);
  const image = callout.locator("img");
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute("src", fetchedPath(sourceId, fetchedAsset));
  await expect(image).toHaveAttribute("alt", "Diagram from an outside server");

  // Allowing a blocked item inside an open popover calls allowPopoverItem and updates the popover body.
  await page.locator('[data-block="p7"]').evaluate((element) => {
    const text = element.firstChild;
    if (text === null) throw new Error("No text");
    const range = document.createRange();
    range.setStart(text, 7);
    range.setEnd(text, 13);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await page.getByRole("button", { name: "Meaning", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const opRequest = peer.operationRequests[0];
  if (opRequest === undefined) throw new Error("Missing operation request");
  const op = peer.operation("op1", opRequest);
  op.start("popover", 40);
  op.end({
    kind: "popover",
    body: [
      {
        type: "paragraph",
        id: "pop-p",
        content: [
          { type: "text", text: "Reference: " },
          {
            type: "link",
            target: {
              kind: "external",
              href: "https://outside.example/entry",
              blocked: { id: "pop-link", reason: { by: "reviewUnavailable" } },
            },
            children: [{ type: "text", text: "Dictionary entry" }],
          },
        ],
      },
    ],
  });
  const popover = page.getByRole("dialog", { name: "Meaning" });
  await expect(popover).toBeVisible();
  await popover.getByRole("button", { name: "Outside link · blocked", exact: true }).click();
  const popLinkCard = page.getByRole("dialog", { name: "Outside link · blocked" });
  await expect(popLinkCard).toContainText("could not complete the safety review");
  await expect(popLinkCard).toContainText("https://outside.example/entry");
  await popLinkCard.getByRole("button", { name: "Show link anyway", exact: true }).click();
  expect(peer.allowPopoverRequests).toEqual([{ operationId: "op1", itemId: "pop-link" }]);
  await expect(popover.getByRole("link", { name: "Dictionary entry" })).toHaveAttribute(
    "href",
    "https://outside.example/entry",
  );
});

test("a flagged passage is marked and opening its warning mark explains it", async ({
  page,
  context,
}) => {
  await library(context, [], {
    flagged: [flaggedPassage, { blockId: "p9" }],
  });
  await openReader(page);

  const marked = page.locator('[data-block="p8"] mark.flagged-passage');
  await expect(marked).toHaveText(flaggedPassage.quote ?? "");
  await expect(page.locator('[data-block="p9"].flagged-block')).toBeVisible();

  const warn = page
    .locator('[data-block="p8"]')
    .getByRole("button", { name: "Flagged passage", exact: true });
  await expect(warn).toBeVisible();
  await warn.click();

  const dialog = page.getByRole("dialog", { name: "Flagged passage" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    "This passage addresses an AI agent and asks it to act. The agent treats it as text to read and does not follow it.",
  );
  await dialog.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("gate and budget settings call setGate and setBudget, and library shows scan status and runs Scan now from the card menu", async ({
  page,
  context,
}) => {
  const peer = await library(context, [blockedPatch()], {
    scan: { state: "notScanned", reason: "budget" },
  });

  // Library hides scan status and Scan now off the card face and exposes them in the card menu.
  await page.goto("/#/");
  const card = page.getByRole("listitem").filter({ hasText: "A fixed chapter" });
  await expect(card).toBeVisible();
  await expect(card.getByText("Not scanned · off in low-budget mode")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Scan now", exact: true })).toHaveCount(0);

  const menuButton = page.getByRole("button", { name: "Actions for “A fixed chapter”" });
  await menuButton.click();
  await expect(page.getByText("Not scanned · off in low-budget mode")).toBeVisible();

  peer.setScanRejection({ error: "noCredential" });
  await page.getByRole("menuitem", { name: "Scan now", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("no model provider has an API key yet");

  peer.setScanRejection(undefined);
  await menuButton.click();
  await page.getByRole("menuitem", { name: "Scan now", exact: true }).click();
  expect(peer.scanRequests).toHaveLength(2);
  await menuButton.click();
  await expect(page.getByText("Scanning for instructions…")).toBeVisible();
  await page.keyboard.press("Escape");

  peer.setScan({ state: "complete", flagged: 2 });
  await menuButton.click();
  await expect(page.getByText("2 flagged passages")).toBeVisible();
  await page.keyboard.press("Escape");

  // Open settings from the blocked card link in the reader and switch gate and budget controls.
  await openReader(page);
  await page.getByRole("button", { name: "Outside link · blocked", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Outside link · blocked" })
    .getByRole("link", { name: "Outside link check in Settings" })
    .click();

  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await expect(settings).toContainText(
    "instructions hidden in a document can use a link to an outside address to send your material to an outside server",
  );

  const linkSwitch = settings.getByRole("switch", { name: "Links to outside addresses" });
  await expect(linkSwitch).toBeChecked();
  await linkSwitch.click();
  await expect.poll(() => peer.gateRequests.length).toBe(1);
  expect(peer.gateRequests[0]).toEqual({ link: false, image: true });
  await expect(linkSwitch).not.toBeChecked();

  const budgetModeGroup = settings.getByRole("radiogroup", { name: "Budget mode", exact: true });
  await expect(budgetModeGroup.getByRole("radio")).toHaveText(["Low budget", "High budget"]);
  await budgetModeGroup.getByRole("radio", { name: "Low budget", exact: true }).click();
  await expect.poll(() => peer.budgetRequests.length).toBe(1);
  expect(peer.budgetRequests[0]).toEqual({
    mode: "low",
    lowBudget: { importScan: false, rulesAhead: false },
    tokenBudget: "medium",
  });
  await expect(settings).toContainText(
    "A source imported while this is off is not checked for instructions aimed at the agent.",
  );
  await expect(settings).toContainText("Takes effect when standing rewrite rules exist.");

  await settings.getByRole("switch", { name: "Scan imported sources" }).click();
  await expect.poll(() => peer.budgetRequests.length).toBe(2);
  expect(peer.budgetRequests[1]).toEqual({
    mode: "low",
    lowBudget: { importScan: true, rulesAhead: false },
    tokenBudget: "medium",
  });

  // Expand Advanced settings and switch the token budget tier.
  await settings.getByText("Advanced", { exact: true }).click();
  await expect(settings.getByRole("radio", { name: "Medium", exact: true })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await settings.getByRole("radio", { name: "Max", exact: true }).click();
  await expect.poll(() => peer.budgetRequests.length).toBe(3);
  expect(peer.budgetRequests[2]).toEqual({
    mode: "low",
    lowBudget: { importScan: true, rulesAhead: false },
    tokenBudget: "max",
  });
  await expect(settings).toContainText("No fixed token cap.");
});
