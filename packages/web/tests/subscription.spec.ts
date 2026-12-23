import { expect, test } from "@playwright/test";
import type { AgentStatus, ModelChoice } from "@margent/protocol";
import { library } from "./library.js";

test("equal model names keep their provider in automatic and manual choices", async ({
  page,
  context,
}) => {
  const id = "model/with/slashes";
  const providers = [
    { id: "xai", name: "xAI", hasCredential: true, agreed: true },
    {
      id: "plan-xai",
      name: "SuperGrok / X Premium",
      subscription: true,
      hasCredential: true,
      agreed: true,
    },
  ];
  const agent: AgentStatus = {
    providers,
    model: { provider: "plan-xai", id },
    // A signed-out account can leave a saved preference for an unavailable route.
    chosen: { provider: "inactive-plan", id },
    refusedEndpoints: [],
    models: providers.map((p) => ({ provider: p.id, id, name: "Reader", contextWindow: 8192 })),
  };
  await library(context, [], { agent });
  const changes: ModelChoice[] = [];
  await page.route("**/api/settings/model", async (route) => {
    const request = route.request().postDataJSON() as { model: ModelChoice };
    changes.push(request.model);
    await route.fulfill({ json: { ...agent, chosen: request.model, model: request.model } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("tab", { name: "Models" }).click();
  const picker = settings.getByRole("combobox", { name: "Model", exact: true });
  await expect(picker.locator("option:checked")).toHaveText(
    "Default (SuperGrok / X Premium (subscription) · Reader)",
  );
  // Credential notices belong in the native sign-in or key-entry sheet.
  const warning = settings.getByText(/Usage risk|Grok command-line tool/);
  await expect(warning).toHaveCount(0);
  await picker.selectOption({ label: "xAI · Reader" });
  await expect(picker).toHaveValue("xai/" + id);
  await picker.selectOption({ label: "SuperGrok / X Premium (subscription) · Reader" });
  await expect(picker).toHaveValue("plan-xai/" + id);
  await expect(warning).toHaveCount(0);
  expect(changes).toEqual([
    { provider: "xai", id },
    { provider: "plan-xai", id },
  ]);
});
