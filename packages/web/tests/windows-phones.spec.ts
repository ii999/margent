import type { MobileHostStatus } from "@margent/protocol";
import { expect, test, type Page } from "@playwright/test";
import type { PhoneRequest, PhoneSettingsReply } from "../src/shell.js";
import { library } from "./library.js";

declare global {
  interface Window {
    testPhoneSettings?: (request: PhoneRequest) => Promise<PhoneSettingsReply | null>;
  }
}

async function openSettings(page: Page) {
  await library(page.context());
  await page.setViewportSize({ width: 680, height: 720 });
  const status: MobileHostStatus = {
    enabled: false,
    online: false,
    endpoint: null,
    addresses: ["192.0.2.7", "2001:db8::1"],
    pairingCodeActive: false,
    devices: [],
  };
  const calls: PhoneRequest[] = [];
  const service = { available: true, clipboardAvailable: true };
  let codeId = 0;
  await page.exposeFunction(
    "testPhoneSettings",
    (request: PhoneRequest): PhoneSettingsReply | null => {
      calls.push(request);
      if (!service.available) return null;
      switch (request.action) {
        case "configure":
          status.enabled = request.endpoint !== null;
          status.endpoint = request.endpoint ?? status.endpoint;
          status.online = status.enabled && status.endpoint?.port !== 8443;
          status.pairingCodeActive = false;
          if (status.enabled && !status.online) status.problem = "Selected port is already in use.";
          else delete status.problem;
          break;
        case "pair":
          codeId++;
          status.pairingCodeActive = true;
          break;
        case "revoke":
          status.devices = status.devices.filter((device) => device.id !== request.deviceId);
          break;
      }
      return {
        status,
        suggested:
          request.action === "status" &&
          request.suggestPort &&
          !status.endpoint &&
          status.addresses.length
            ? { address: "192.0.2.7", port: 18620 }
            : null,
        code: request.action === "pair" ? { id: codeId, size: 10, path: "M4 4h2v2H4Z" } : null,
        copied:
          request.action === "copy" &&
          request.codeId === codeId &&
          status.pairingCodeActive &&
          service.clipboardAvailable,
      };
    },
  );
  await page.addInitScript(() => {
    window.__margentWindows = {
      postMessage(message) {
        if (message.command === "updateWindowsChrome") window.testWindowsChrome = message.state;
        if (message.command === "phoneSettings" && window.testPhoneSettings)
          return window.testPhoneSettings(message);
        return Promise.resolve(null);
      },
    };
  });
  await page.goto("/#/");
  await page.waitForFunction(() => window.testWindowsChrome?.screen === "library");
  await page.evaluate(() => window.margent?.dispatchAction({ type: "openLibrarySettings" }));
  const settings = page.getByRole("dialog", { name: "Settings" });
  const phones = settings.getByRole("tab", { name: "Mobile" });
  await expect(settings.getByRole("tab", { name: "General" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(calls).toHaveLength(0);
  await phones.click();
  await expect(phones).toHaveAttribute("aria-selected", "true");
  const access = settings.getByRole("switch", { name: "Allow mobile access" });
  await expect(access).toBeVisible();
  return {
    status,
    service,
    calls,
    settings,
    phones,
    access,
    code: settings.getByRole("img", { name: "Pairing QR code" }),
  };
}

test("Windows can switch between a local HTTPS domain and direct IP pairing", async ({ page }) => {
  const { status, settings, access, code } = await openSettings(page);
  await settings.getByText("Network settings").click();
  const useDomain = settings.getByRole("switch", { name: "Use an HTTPS domain" });
  await useDomain.click();
  const address = settings.getByRole("textbox", { name: "HTTPS address" });
  await address.fill("https://books.home.arpa/path");
  await expect(access).toBeDisabled();
  await expect(settings.getByRole("alert")).toContainText("without a port or path");
  await address.fill("https://Books.home.arpa/");
  await expect(settings.getByText(/http:\/\/127\.0\.0\.1:18620/u)).toBeVisible();
  await settings.getByRole("button", { name: "Turn on access and show code" }).click();
  await expect(code).toBeVisible();
  expect(status.endpoint).toEqual({
    address: "auto",
    port: 18620,
    publicOrigin: "https://books.home.arpa",
  });
  await expect(settings.getByText("Local listener ready")).toBeVisible();
  await address.fill("https://other.home.arpa");
  await expect(code).toHaveCount(0);
  await settings.getByRole("button", { name: "Discard changes" }).click();
  await expect(address).toHaveValue("https://books.home.arpa");
  expect(status.endpoint?.publicOrigin).toBe("https://books.home.arpa");
  await settings.getByRole("switch", { name: "Automatic LAN discovery" }).click();
  await settings.getByRole("button", { name: "Apply", exact: true }).click();
  expect(status.endpoint).toEqual({
    address: "127.0.0.1",
    port: 18620,
    publicOrigin: "https://books.home.arpa",
  });
  await useDomain.click();
  await settings.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(code).toHaveCount(0);
  expect(status.endpoint).toEqual({ address: "192.0.2.7", port: 18620 });
});

test("Windows pairs and removes a phone without leaving Settings", async ({ page }) => {
  await page.clock.install();
  const { status, settings, phones, access, code, calls } = await openSettings(page);
  await expect(access).not.toBeChecked();
  await settings.getByRole("button", { name: "Turn on access and show code" }).click();
  await expect(access).toBeChecked();
  await expect(code).toBeVisible();
  await expect(settings.getByRole("timer")).toContainText("Expires in");
  expect(status.endpoint).toEqual({ address: "auto", port: 18620 });
  await expect(page.getByRole("dialog")).toHaveCount(1);

  status.pairingCodeActive = false;
  status.devices.push({ id: "1".repeat(32), name: "Test phone" });
  await expect(code).toHaveCount(0);
  await expect(settings.getByText("Paired with Test phone")).toBeVisible();
  await settings.getByRole("button", { name: "Pair another device" }).click();
  await expect(code).toBeVisible();
  await settings.getByRole("tab", { name: "General" }).click();
  await expect(code).toHaveCount(0);
  const count = calls.length;
  await page.clock.fastForward(3000);
  expect(calls).toHaveLength(count);
  await phones.click();
  await expect(access).toBeChecked();
  await expect(code).toHaveCount(0);

  const remove = settings.getByRole("button", { name: "Remove Test phone" });
  await remove.click();
  const cancel = settings.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(remove).toBeFocused();
  expect(status.devices).toHaveLength(1);
  await remove.click();
  await remove.click();
  await expect(settings.getByText("No devices paired yet")).toBeVisible();
  expect(status.devices).toHaveLength(0);
  await access.click();
  await expect(access).not.toBeChecked();
  expect(status.enabled).toBe(false);
});

test("Windows copies the displayed code, supports retries and stops offering used codes", async ({
  page,
}) => {
  await page.clock.install();
  const { settings, calls, code, service, status } = await openSettings(page);
  const copy = settings.getByRole("button", { name: "Copy pairing code" });
  await expect(copy).toHaveCount(0);
  await settings.getByRole("button", { name: "Turn on access and show code" }).click();
  await copy.click();
  await expect(settings.getByRole("button", { name: "Code copied" })).toBeVisible();
  await expect(code).toBeVisible();
  await page.clock.fastForward(3000);
  service.clipboardAvailable = false;
  await copy.click();
  await expect(settings.getByRole("alert")).toContainText("Couldn’t copy");
  await expect(code).toBeVisible();
  service.clipboardAvailable = true;
  await copy.click();
  await expect(settings.getByRole("alert")).toHaveCount(0);
  await settings.getByRole("button", { name: "New code" }).click();
  await copy.click();
  await expect(settings.getByRole("button", { name: "Code copied" })).toBeVisible();
  expect(calls.filter((call) => call.action === "pair")).toHaveLength(2);
  expect(calls.filter((call) => call.action === "copy").map((call) => call.codeId)).toEqual([
    1, 1, 1, 2,
  ]);
  status.pairingCodeActive = false;
  status.devices.push({ id: "2".repeat(32), name: "Tablet" });
  await expect(settings.getByText("Paired with Tablet")).toBeVisible();
  await expect(settings.getByRole("button", { name: /cop(y|ied)/iu })).toHaveCount(0);
});

test("Windows validates the draft, recovers from a bind conflict and expires the code", async ({
  page,
}) => {
  await page.clock.install();
  const { status, settings, access, code } = await openSettings(page);
  await page.setViewportSize({ width: 600, height: 430 });
  const tabs = settings.getByRole("tablist");
  expect(await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const network = settings.getByText("Network settings");
  await network.click();
  const port = settings.getByRole("textbox", { name: "Local port" });
  await expect(port).toHaveValue("18620");
  await port.scrollIntoViewIfNeeded();
  await expect(port).toBeInViewport({ ratio: 1 });
  const devices = settings.getByRole("heading", { name: "Paired devices" });
  const portBottom = await port.evaluate((el) => el.getBoundingClientRect().bottom);
  expect(await devices.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThan(
    portBottom,
  );
  await port.fill("65536");
  await expect(settings.getByRole("alert")).toContainText("1024");
  await expect(access).toBeDisabled();
  await port.fill("8443");
  await page.clock.fastForward(1500);
  await expect(port).toHaveValue("8443");
  await network.click();
  await access.click();
  await expect(settings.getByRole("alert")).toContainText("reserved by Windows");
  await expect(port).toBeVisible();
  await settings.getByRole("switch", { name: "Automatic LAN discovery" }).click();
  await settings.getByRole("combobox", { name: "Listen address" }).click();
  await page.getByRole("option", { name: "2001:db8::1" }).click();
  await port.fill("48621");
  await settings.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(settings.getByText("https://[2001:db8::1]:48621")).toBeVisible();
  await expect(settings.getByRole("alert")).toHaveCount(0);
  await settings.getByRole("button", { name: "Show pairing code" }).click();
  await expect(code).toBeVisible();
  await expect(code).toBeInViewport({ ratio: 0.98 });
  await page.clock.fastForward(121000);
  await expect(code).toHaveCount(0);
  await settings.getByRole("button", { name: "New code" }).click();
  await expect(code).toBeVisible();
  status.online = false;
  await expect(code).toHaveCount(0);
});

test("Windows responds to network changes and hides a code when status is lost", async ({
  page,
}) => {
  const { status, service, settings, access, code } = await openSettings(page);
  status.addresses = [];
  await expect(settings.getByRole("alert")).toContainText("No network addresses");
  await expect(access).toBeDisabled();
  status.addresses = ["192.0.2.7"];
  await settings.getByRole("button", { name: "Turn on access and show code" }).click();
  await expect(code).toBeVisible();
  service.available = false;
  await expect(settings.getByRole("status")).toContainText("Retrying");
  await expect(code).toHaveCount(0);
  await expect(access).toBeDisabled();
  service.available = true;
  await expect(access).toBeEnabled();
  await expect(code).toHaveCount(0);
});

test("Windows keeps a fixed address selected while it is unavailable", async ({ page }) => {
  const { status, settings, access } = await openSettings(page);
  await settings.getByText("Network settings").click();
  await settings.getByRole("switch", { name: "Automatic LAN discovery" }).click();
  await access.click();
  await expect(access).toBeChecked();
  const address = settings.getByRole("combobox", { name: "Listen address" });
  await expect(address).toHaveText("192.0.2.7");
  status.addresses = ["2001:db8::1"];
  status.online = false;
  status.problem = "Selected address is unavailable.";
  await expect(settings.getByRole("alert")).toContainText("Choose another address");
  await expect(address).toHaveText("192.0.2.7");
  await expect(settings.getByRole("button", { name: "Discard changes" })).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "Retry and show code" })).toBeDisabled();
  status.addresses.push("192.0.2.7");
  status.online = true;
  delete status.problem;
  await expect(settings.getByRole("button", { name: "Show pairing code" })).toBeEnabled();
  await expect(address).toHaveText("192.0.2.7");
});

test("Windows keeps a valid LAN code when the domain listener recovers", async ({ page }) => {
  const { status, settings, code } = await openSettings(page);
  await settings.getByText("Network settings").click();
  await settings.getByRole("switch", { name: "Use an HTTPS domain" }).click();
  await settings.getByRole("textbox", { name: "HTTPS address" }).fill("https://books.home.arpa");
  status.domainOnline = false;
  status.localEndpoint = { address: "192.0.2.7", port: 18620 };
  await settings.getByRole("button", { name: "Turn on access and show code" }).click();
  await expect(code).toBeVisible();
  status.domainOnline = true;
  await expect(settings.getByText("Local listener ready")).toBeVisible();
  await expect(code).toBeVisible();
});
