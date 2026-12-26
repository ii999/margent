import { expect, test, type Page, type BrowserContext } from "@playwright/test";
import type { AgentStatus, VoiceEvent, VoiceCommand } from "@margent/protocol";
import { library, showReaderTools, sourceId, versionId } from "./library.js";

const agent: AgentStatus = {
  providers: [{ id: "openai", name: "OpenAI", hasCredential: true, agreed: true }],
  model: { provider: "openai", id: "reading-model" },
  chosen: null,
  models: [],
  refusedEndpoints: [],
};
const google = { id: "google", name: "Google", hasCredential: true, agreed: true };
const conversationId = "11111111-0000-4000-8000-111111111111";
const pcm = "AQACAA==";

async function voiceSettings(page: Page) {
  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "openLibrarySettings", section: "models" }),
  );
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByRole("combobox", { name: "Voice model" })).toBeVisible();
  return settings;
}

async function chooseVoice(page: Page, name: string) {
  const picker = page.getByRole("combobox", { name: "Voice model" });
  await picker.click();
  await page.getByRole("option", { name, exact: true }).click();
  await expect(picker).toHaveText(name);
}

async function askAboutSelection(page: Page) {
  await page.locator('[data-block="p0"]').evaluate((p) => {
    const text = p.firstChild;
    if (!text) throw new Error("Missing selection");
    const range = document.createRange();
    range.setStart(text, 3);
    range.setEnd(text, 13);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await page.getByRole("button", { name: "Ask about selection by voice" }).click();
}

async function voiceReader(
  page: Page,
  context: BrowserContext,
  access:
    "native" | "denied" | "deviceBusy" | "noInput" | "web" | "pending" | "connecting" = "native",
  providers: AgentStatus["providers"] = agent.providers,
) {
  let deliver: ((event: VoiceEvent) => void) | undefined;
  const frames: VoiceCommand[] = [];
  const peer = await library(context, [], {
    kind: "epub",
    agent: { ...agent, providers },
    onVoice: ({ event }, reply) => {
      frames.push(event);
      if (event.type === "start") {
        deliver = reply;
        if (access !== "connecting") reply({ type: "ready" });
      }
      if (event.type === "interrupt") reply({ type: "interrupted" });
      if (event.type === "cancelWork") {
        reply({ type: "work", active: false, queued: 0 });
        reply({ type: "notice", reason: "cancelled" });
      }
    },
  });
  await page.addInitScript((kind) => {
    if (kind === "web" || kind === "pending") {
      // Exercise the real worklet, conversion, stream shutdown and playback without a microphone.
      const feed = async () => {
        const context = new AudioContext();
        const source = context.createOscillator();
        const destination = context.createMediaStreamDestination();
        source.connect(destination);
        source.start();
        await context.resume();
        const track = destination.stream.getAudioTracks()[0];
        if (!track) throw new Error("Missing test track");
        const stop = track.stop.bind(track);
        track.stop = () => {
          stop();
          void context.close();
          document.documentElement.dataset["stopped"] = "yes";
        };
        if (kind === "pending") {
          document.documentElement.dataset["permission"] = "pending";
          await new Promise<void>((resolve) => {
            window.addEventListener(
              "grant-test-permission",
              () => {
                resolve();
              },
              { once: true },
            );
          });
        }
        return destination.stream;
      };
      Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: feed } });
      return;
    }
    const commands: string[] = [];
    const bridge: NonNullable<
      NonNullable<NonNullable<typeof window.webkit>["messageHandlers"]>["margentVoice"]
    > = {
      postMessage(msg) {
        commands.push(msg.command);
        const root = document.documentElement.dataset;
        root["voiceCommands"] = commands.join(",");
        if (msg.command === "start") {
          root["voiceId"] = msg.id;
          if (kind === "noInput" && commands.length === 1) return Promise.resolve("noInput");
          if (kind === "deviceBusy" && commands.length === 1) {
            return Promise.reject(new Error("Could not start the audio device."));
          }
          return Promise.resolve(kind === "denied" ? "denied" : "ready");
        }
        return Promise.resolve(msg.command === "cut" ? 125 : true);
      },
    };
    Object.defineProperty(window, "webkit", {
      configurable: true,
      value: { messageHandlers: { margentVoice: bridge } },
    });
  }, access);
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
  const root = page.locator("html");
  const dialog = page.getByRole("dialog", { name: "Live voice (Beta)" });
  const indicator = page.getByRole("button", { name: "Voice controls" });
  const control = async (name: string) => {
    await indicator.click();
    await page.getByRole("menuitem", { name, exact: true }).click();
    await expect(page.getByRole("menu")).toHaveCount(0);
  };
  return {
    peer,
    root,
    dialog,
    indicator,
    control,
    frames,
    speak: (event: VoiceEvent) => {
      if (!deliver) throw new Error("No active session");
      deliver(event);
    },
    start: async () => {
      await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
      await dialog.getByRole("button", { name: "Start voice" }).click();
      await expect(indicator).toHaveAccessibleDescription("Listening");
    },
  };
}

test("usage reminders leave focus and the call alone and offer one-click hangup", async ({
  page,
  context,
}) => {
  await page.clock.install();
  const { start, speak, frames, root, indicator } = await voiceReader(page, context);
  await start();
  const token = "11111111-0000-4000-8000-111111111111";
  speak({ type: "heartbeat", token, seconds: 895, cost: 0.81 });
  await expect.poll(() => frames.at(-1)).toEqual({ type: "heartbeat", token });
  await indicator.focus();
  speak({ type: "reminder", seconds: 900, cost: 0.82 });
  const reminder = page.locator(".voice-reminder");
  await expect(reminder).toContainText("15:00");
  await expect(reminder).toContainText("$0.820");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(indicator).toBeFocused();
  await expect(reminder.getByRole("button")).toHaveCount(1);
  const stop = reminder.getByRole("button", { name: "End voice" });
  await expect(stop).toHaveText("");
  await expect(stop.locator("svg")).toBeVisible();
  await page.clock.fastForward(4000);
  await expect(reminder).toBeVisible();
  await page.clock.fastForward(1000);
  await expect(reminder).toBeHidden({ timeout: 500 });
  await expect(indicator).toHaveAccessibleDescription("Listening");
  await expect(root).toHaveAttribute("data-voice-commands", "start");
  expect(frames.map((event) => event.type)).toEqual(["start", "heartbeat"]);

  await page.setViewportSize({ width: 320, height: 568 });
  speak({ type: "reminder", seconds: 955, cost: 1.03 });
  speak({ type: "reminder", seconds: 956, cost: 2.25 });
  await expect(reminder).toContainText("$2.250");
  await expect(stop).toBeInViewport({ ratio: 1 });
  await stop.click();
  await expect(root).toHaveAttribute("data-voice-commands", "start,stop");
  await expect(indicator).toBeHidden();
  await expect(reminder).toBeHidden();
  await expect
    .poll(() => frames.map((event) => event.type))
    .toEqual(["start", "heartbeat", "stop"]);
});

test("the reader stops capture if the service silently disappears", async ({ page, context }) => {
  await page.clock.install();
  const { start, root, frames } = await voiceReader(page, context);
  await start();
  await page.clock.fastForward(21_000);
  await expect(root).toHaveAttribute("data-voice-commands", "start,stop");
  await expect.poll(() => frames.map((e) => e.type)).toEqual(["start", "stop"]);
});

test("voice confirms the first connection and folds into the margin once per call", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.clock.install();
  await page.addInitScript(() => {
    window.__margentInitialPreferences = { voiceAuthorized: true, voiceModel: "gpt-live-1.2" };
  });
  const { indicator, dialog, speak, frames } = await voiceReader(page, context, "connecting");
  const cue = indicator.locator(".voice-startup-pill");
  const mark = indicator.locator(".voice-mark");
  const toggle = () => page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
  await toggle();
  await expect(cue).toHaveText("Connecting to live voice");
  await expect(dialog).toHaveCount(0);
  await page.clock.fastForward(3000);
  await expect(cue).toBeInViewport({ ratio: 1 });
  await expect(cue).toHaveText("Connecting to live voice");
  speak({ type: "ready" });
  await expect(cue).toHaveText("Live voice is on");
  await expect(indicator.locator(".voice-startup")).toHaveCSS("opacity", "1");
  await expect(mark).toHaveCSS("opacity", "0");
  await expect(cue).toHaveCount(0);
  await expect(mark).toHaveCSS("opacity", "1");
  await expect(indicator).toHaveAccessibleDescription("Listening");
  speak({ type: "resuming" });
  await expect(indicator).toHaveAccessibleDescription("Resuming voice");
  speak({ type: "ready" });
  await expect(indicator).toHaveAccessibleDescription("Listening");
  await expect(cue).toHaveCount(0);
  await toggle();
  await toggle();
  await expect(cue).toHaveText("Connecting to live voice");
  await expect.poll(() => frames.filter((event) => event.type === "start")).toHaveLength(2);
  speak({ type: "error", reason: "connection" });
  await expect(page.getByRole("dialog", { name: "Couldn’t start voice" })).toBeVisible();
  await expect(cue).toHaveCount(0);
});

test("the startup confirmation opens the voice controls immediately and disappears on stop", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { start, indicator, frames } = await voiceReader(page, context);
  await start();
  const cue = indicator.getByText("Live voice is on");
  await cue.click();
  await expect(cue).toHaveCount(0);
  await page.getByRole("menuitem", { name: "End voice" }).click();
  await expect(indicator).toHaveCount(0);
  await expect.poll(() => frames.map((event) => event.type)).toEqual(["start", "stop"]);
});

test("one voice indicator stays in the margin without repaginating or displaying conversation text", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 960, height: 650 });
  await page.addInitScript(() => {
    window.__margentInitialPreferences = { twoPage: true };
  });
  const { indicator, root, start, speak, control, frames } = await voiceReader(page, context);
  const surface = page.locator(".reader-scroll");
  const article = surface.locator(".doc");
  await expect(article).toHaveAttribute("data-spread", "");
  const before = await surface.boundingBox();
  const foot = page.locator(".page-foot p");
  await expect(foot).toHaveText(/Pages 1–2 of about/u);
  const pages = await foot.textContent();
  await start();
  const mark = indicator.locator(".voice-mark");
  const menu = page.getByRole("menu");
  const checkMargin = async () => {
    const glyph = await mark.boundingBox();
    const button = await indicator.boundingBox();
    const text = await article.boundingBox();
    if (!glyph || !button || !text) throw new Error("Missing reading or voice controls");
    expect(glyph.x).toBeGreaterThanOrEqual(text.x + text.width);
    expect(glyph.width).toBeLessThanOrEqual(18);
    expect(button.width).toBeGreaterThanOrEqual(44);
    expect(button.height).toBeGreaterThanOrEqual(44);
  };
  await checkMargin();
  speak({ type: "caption", speaker: "reader", text: "Highlight this line." });
  speak({ type: "agent", focus: "document" });
  speak({ type: "activity", activity: "highlight" });
  await expect(indicator).toHaveAccessibleDescription("Highlighting text");
  await expect(indicator).toHaveText("");
  await expect(root).not.toContainText(/Highlight this line|Cancel reading task/u);
  await expect(menu).toHaveCount(0);
  expect(await surface.boundingBox()).toEqual(before);
  expect(await foot.textContent()).toBe(pages);
  await indicator.press("Enter");
  await expect(menu.getByRole("menuitem", { name: "Cancel reading task" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(indicator).toBeFocused();
  await expect(menu).toHaveCount(0);
  await control("Silence replies");
  speak({ type: "result", conversationId, text: "This line is marked." });
  speak({ type: "work", active: false, queued: 0 });
  await expect(indicator).toHaveAccessibleDescription("Answer saved in chat");
  await expect(root).not.toContainText("This line is marked.");
  expect(await surface.boundingBox()).toEqual(before);
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(article).not.toHaveAttribute("data-spread");
  await checkMargin();
  await control("Speak replies");
  await control("End voice");
  expect(frames.filter((e) => e.type === "speaker")).toEqual([
    { type: "speaker", enabled: false },
    { type: "speaker", enabled: true },
  ]);
});

test("voice needs consent, delivers only unmuted input and interrupts a live reply", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 820, height: 820 });
  await page.addInitScript(() => {
    window.__margentInitialPreferences = { twoPage: true };
  });
  const { indicator, control, root, dialog, frames, speak } = await voiceReader(
    page,
    context,
    "native",
    [...agent.providers, google],
  );
  await showReaderTools(page);
  await page.getByRole("button", { name: "Live voice (Beta)", exact: true }).click();
  await expect(dialog).toContainText("GPT-Live 1.2");
  await expect(dialog).toContainText("may cost more than you expect");
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
  await expect(dialog.getByRole("switch")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Voice settings" }).click();
  await chooseVoice(page, "Gemini Live 1");
  await page.keyboard.press("Escape");
  await showReaderTools(page);
  await page.getByRole("button", { name: "Live voice (Beta)", exact: true }).click();
  await expect(dialog).toContainText("Gemini Live 1 from Google");
  await expect(root).not.toHaveAttribute("data-voice-commands");
  expect(frames).toEqual([]);
  await dialog.getByRole("button", { name: "Start voice" }).click();
  await expect(indicator).toHaveAccessibleDescription("Listening");
  expect(frames[0]).toMatchObject({
    type: "start",
    consent: "google",
    model: "gemini-live-1",
    versionId,
    context: { pages: true },
  });
  await expect(page.locator(".reader-page .doc")).not.toHaveAttribute("data-spread");
  const input = () =>
    page.evaluate((data) => {
      const id = document.documentElement.dataset["voiceId"];
      if (!id) throw new Error("No capture");
      window.margentVoiceInput?.(id, "audio", data);
    }, pcm);
  await input();
  await control("Mute microphone");
  await expect(indicator).toHaveAccessibleDescription("Mic off");
  await input();
  await control("Unmute microphone");
  await input();
  await expect.poll(() => frames.filter((event) => event.type === "audio").length).toBe(2);
  speak({ type: "caption", speaker: "reader", text: "Which element?" });
  speak({ type: "agent", focus: "document" });
  await expect(indicator).toHaveAccessibleDescription("Asking the reading agent");
  await expect(root).not.toContainText("Which element?");
  speak({ type: "activity", activity: "search" });
  await expect(indicator).toHaveAccessibleDescription("Searching the book");
  speak({ type: "activity", activity: "highlight" });
  await expect(indicator).toHaveAccessibleDescription("Highlighting text");
  speak({ type: "result", conversationId, text: "Mercury is a metal." });
  speak({ type: "work", active: false, queued: 0 });
  speak({ type: "audio", itemId: "live", data: Buffer.alloc(1920, 29).toString("base64") });
  speak({ type: "caption", speaker: "voice", text: "Mercury." });
  await expect(root).toHaveAttribute("data-voice-commands", /play/);
  await expect(indicator).toHaveAccessibleDescription("Speaking");
  await expect(root).not.toContainText("Mercury");
  await control("Interrupt");
  await expect.poll(() => frames).toContainEqual({ type: "interrupt" });
  await expect(indicator).toHaveAccessibleDescription("Listening");
  await control("End voice");
  await expect(indicator).toBeHidden();
  await expect.poll(() => frames.at(-1)?.type).toBe("stop");
  await expect(root).toHaveAttribute("data-voice-commands", /stop$/);
  expect(await page.evaluate(() => window.margentVoiceInput)).toBeUndefined();
});

test("voice can attach a selection and acknowledges real page movement and the book boundary", async ({
  page,
  context,
}) => {
  const { dialog, indicator, control, frames, speak } = await voiceReader(page, context);
  const settings = await voiceSettings(page);
  await settings.getByRole("switch", { name: "Speak replies" }).click();
  await page.keyboard.press("Escape");
  await askAboutSelection(page);
  await expect(dialog).toContainText("The reader");
  await dialog.getByRole("button", { name: "Start voice" }).click();
  await expect(indicator).toHaveAccessibleDescription("Listening");
  expect(frames[0]).toMatchObject({
    type: "start",
    speaker: false,
    context: { anchor: { blockId: "p0", quote: "The reader" } },
  });
  const token1 = crypto.randomUUID();
  speak({ type: "turn", token: token1, direction: -1 });
  await expect.poll(() => frames).toContainEqual({ type: "turned", token: token1, moved: false });
  const token2 = crypto.randomUUID();
  speak({ type: "turn", token: token2, direction: 1 });
  await expect.poll(() => frames).toContainEqual({ type: "turned", token: token2, moved: true });
  await expect(page.locator(".page-foot p")).toHaveText(/Page 2 of about/);
  speak({ type: "audio", itemId: "silent", data: pcm });
  speak({ type: "done" });
  await expect(indicator).toHaveAccessibleDescription("Page turned");
  await control("Remove selection from voice");
  await expect
    .poll(() => {
      const last = frames.filter((event) => event.type === "context").at(-1);
      return last && !last.context.anchor;
    })
    .toBe(true);
  await expect(page.locator("html")).not.toHaveAttribute("data-voice-commands", /play/);
  await control("End voice");
});

test("leaving the native reader releases the microphone without starting a new session", async ({
  page,
  context,
}) => {
  const { root, indicator, frames, start, dialog } = await voiceReader(page, context);
  await start();
  const background = () =>
    page.evaluate(() => window.margent?.dispatchAction({ type: "stopVoice" }));
  await background();
  await expect(indicator).toBeHidden();
  await expect(root).toHaveAttribute("data-voice-commands", "start,stop");
  await background();
  await expect(dialog).toBeHidden();
  expect(frames.map((event) => event.type)).toEqual(["start", "stop"]);
});

test("permission denial leaves the microphone closed and never opens the provider", async ({
  page,
  context,
}) => {
  const { dialog, frames, root } = await voiceReader(page, context, "denied");
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
  await dialog.getByRole("button", { name: "Start voice" }).click();
  const stopped = page.getByRole("dialog", { name: "Couldn’t start voice" });
  await expect(stopped).toContainText("Allow microphone access");
  await expect(root).toHaveAttribute("data-voice-commands", "start,stop");
  expect(frames).toEqual([]);
  await stopped.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("button", { name: "Start voice" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(frames).toEqual([]);
});

test("audio startup failure stays local and a retry starts one call with the saved settings", async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    window.__margentInitialPreferences = {
      voiceAuthorized: true,
      voiceModel: "gpt-live-1.2",
      voiceSpeaker: false,
    };
  });
  const { root, indicator, frames, control } = await voiceReader(page, context, "deviceBusy");
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
  const failure = page.getByRole("dialog", { name: "Couldn’t start voice" });
  await expect(failure).toContainText("audio input and output devices");
  await expect(root).toHaveAttribute("data-voice-commands", "start,stop");
  expect(frames).toEqual([]);
  await failure.getByRole("button", { name: "Try again" }).click();
  await expect(indicator).toHaveAccessibleDescription("Listening");
  await expect(failure).toBeHidden();
  expect(frames).toMatchObject([{ type: "start", model: "gpt-live-1.2", speaker: false }]);
  await control("End voice");
  await expect(root).toHaveAttribute("data-voice-commands", "start,stop,start,stop");
});

test("missing audio devices identify the affected connection and keep capture closed", async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    window.__margentInitialPreferences = { voiceAuthorized: true, voiceModel: "gpt-live-1.2" };
  });
  const { root, frames, indicator } = await voiceReader(page, context, "noInput");
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
  const failure = page.getByRole("dialog", { name: "Couldn’t start voice" });
  await expect(failure).toContainText("Connect a microphone or headset");
  await expect(root).toHaveAttribute("data-voice-commands", "start,stop");
  expect(frames).toHaveLength(0);
  await failure.getByRole("button", { name: "Try again" }).click();
  await expect(indicator).toHaveAccessibleDescription("Listening");
  await page.evaluate(() => {
    window.margentVoiceInput?.(
      document.documentElement.dataset["voiceId"] ?? "",
      "failed",
      "noOutput",
    );
  });
  await expect(root).toHaveAttribute("data-voice-commands", "start,stop,start,stop");
  await page.getByRole("button", { name: "Voice ended" }).click();
  await expect(page.getByRole("dialog")).toContainText("Connect headphones or speakers");
  await expect.poll(() => frames.map((event) => event.type)).toEqual(["start", "stop"]);
});

test("switching audio devices preserves mute and the same agent call", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { start, frames, control, root, indicator, speak } = await voiceReader(page, context);
  await start();
  const device = async (route: string) =>
    page.evaluate((route) => {
      window.margentVoiceInput?.(document.documentElement.dataset["voiceId"] ?? "", "route", route);
    }, route);
  await control("Mute microphone");
  await device("switching");
  await expect(indicator).toHaveAccessibleDescription("Switching audio devices");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await device("direct");
  await expect(indicator).toHaveAccessibleDescription("Mic off");
  await expect(indicator).toHaveAttribute("title", /echo cancellation/);
  await expect(page.getByText(/Use headphones if you hear an echo/)).toHaveCount(0);
  await indicator.click();
  await expect(page.getByRole("menu")).toContainText("Use headphones if you hear an echo");
  await page.getByRole("menuitem", { name: "Unmute microphone" }).click();
  speak({ type: "work", active: true, queued: 0 });
  await expect(indicator).toHaveAccessibleDescription("Asking the reading agent");
  await device("switching");
  await expect(indicator).toHaveAccessibleDescription("Switching audio devices");
  await device("processed");
  await expect(indicator).toHaveAccessibleDescription("Asking the reading agent");
  await expect(indicator).not.toHaveAttribute("title", /echo cancellation/);
  await control("End voice");
  await expect(root).toHaveAttribute("data-voice-commands", "start,mute,mute,stop");
  await expect.poll(() => frames.map((e) => e.type)).toEqual(["start", "mute", "mute", "stop"]);
});

test("the native page controls never cover the voice indicator and reconnecting stays silent", async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    window.__margentWindows = {
      postMessage(message) {
        if (message.command === "updateWindowsChrome" && message.state.screen === "reader") {
          document.documentElement.dataset["nativeVoice"] = String(message.state.voiceActive);
        }
        return Promise.resolve({});
      },
    };
  });
  const { root, indicator, peer, start, frames } = await voiceReader(page, context);
  await expect(root).toHaveAttribute("data-native-voice", "false");
  await start();
  await expect(root).toHaveAttribute("data-native-voice", "true");
  const space = () =>
    indicator.evaluate((el) => window.innerHeight - el.getBoundingClientRect().bottom);
  const resting = await space();
  await page.keyboard.press("F6");
  await expect.poll(space).toBeGreaterThanOrEqual(56);
  await page.keyboard.press("F6");
  await expect.poll(space).toBe(resting);
  await peer.disconnect();
  await expect(root).toHaveAttribute("data-native-voice", "false");
  await expect(root).toHaveAttribute("data-voice-commands", /stop$/);
  await expect(indicator).toBeHidden();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const ended = page.getByRole("button", { name: "Voice ended" });
  await expect(ended).toBeVisible();
  await ended.click();
  await expect(page.getByRole("dialog")).toContainText("voice connection was lost");
  expect(frames.filter((message) => message.type === "start")).toHaveLength(1);
  await expect(root).toHaveAttribute("data-voice-commands", "start,stop");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(indicator).toHaveAccessibleDescription("Listening");
  await expect(root).toHaveAttribute("data-voice-commands", "start,stop,start");
  await page.evaluate(() => window.margent?.dispatchAction({ type: "stopVoice" }));
  await expect(root).toHaveAttribute("data-native-voice", "false");
});

test("a stalled microphone request can be retried and a late stream is released", async ({
  page,
  context,
}) => {
  await page.clock.install();
  const { root, dialog, indicator, frames } = await voiceReader(page, context, "pending");
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
  await dialog.getByRole("button", { name: "Start voice" }).click();
  await expect(indicator).toHaveAccessibleDescription("Opening microphone");
  await expect(indicator.locator(".voice-startup-pill")).toHaveText("Opening microphone");
  await expect(root).toHaveAttribute("data-permission", "pending");
  await page.clock.fastForward(46_000);
  const stopped = page.getByRole("dialog", { name: "Couldn’t start voice" });
  await expect(stopped).toContainText("The microphone did not start in time");
  await stopped.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("button", { name: "Start voice" })).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event("grant-test-permission")));
  await expect(root).toHaveAttribute("data-stopped", "yes");
  expect(frames).toEqual([]);
});

test("web audio sends 40 ms PCM16 frames and releases the real media track on exit", async ({
  page,
  context,
}) => {
  const { root, indicator, frames, start, speak } = await voiceReader(page, context, "web");
  await start();
  const received = () =>
    frames.find(
      (frame) =>
        frame.type === "audio" && Buffer.from(frame.data, "base64").some((value) => value !== 0),
    );
  await expect.poll(() => !!received()).toBe(true);
  const frame = received();
  if (frame?.type !== "audio") throw new Error("Missing input");
  const samples = Buffer.from(frame.data, "base64");
  expect(samples).toHaveLength(1920);
  speak({ type: "audio", data: Buffer.alloc(1920 * 8, 8).toString("base64"), itemId: "live" });
  // A duplex model can keep sending near-silent frames even when it has finished talking.
  const quiet = Buffer.alloc(1920, Buffer.from([1, 0])).toString("base64");
  const stream = setInterval(() => {
    speak({ type: "audio", data: quiet, itemId: "live" });
  }, 40);
  try {
    await expect(indicator).toHaveAccessibleDescription("Speaking");
    await expect(indicator).toHaveAccessibleDescription("Listening", { timeout: 3000 });
  } finally {
    clearInterval(stream);
  }
  await page.keyboard.press("F6");
  await page.getByRole("button", { name: "Library", exact: true }).first().click();
  await expect(root).toHaveAttribute("data-stopped", "yes");
  await expect(indicator).toBeHidden();
});

for (const [saved, label, model, consent] of [
  ["gpt-realtime-2.1", "GPT-Live 1.2", "gpt-live-1.2", "openai"],
  ["gemini-live-duplex-1", "Gemini Live 1", "gemini-live-1", "google"],
] as const) {
  test(`restoring ${saved} keeps its provider and offers only the two Live models`, async ({
    page,
    context,
  }) => {
    await page.addInitScript((voiceModel) => {
      window.__margentInitialPreferences = {
        voiceModel,
        voiceSpeaker: false,
        voiceAuthorized: true,
      };
    }, saved);
    const { frames, indicator, control } = await voiceReader(page, context, "native", [
      ...agent.providers,
      google,
    ]);
    const settings = await voiceSettings(page);
    const picker = settings.getByRole("combobox", { name: "Voice model" });
    await expect(picker).toHaveText(label);
    await expect(settings.getByRole("switch", { name: "Speak replies" })).not.toBeChecked();
    await picker.click();
    await expect(page.getByRole("option")).toHaveText(["GPT-Live 1.2", "Gemini Live 1"]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    expect(frames).toEqual([]);
    await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
    await expect(indicator).toHaveAccessibleDescription("Listening");
    expect(frames).toMatchObject([{ type: "start", model, consent, speaker: false }]);
    await control("End voice");
  });
}

test("voice preferences survive reloads and both reader actions start directly after permission", async ({
  page,
  context,
}) => {
  const { root, dialog, indicator, frames, start, control } = await voiceReader(
    page,
    context,
    "native",
    [...agent.providers, google],
  );
  const settings = await voiceSettings(page);
  const speaker = settings.getByRole("switch", { name: "Speak replies" });
  await chooseVoice(page, "Gemini Live 1");
  await speaker.click();
  await expect(speaker).not.toBeChecked();
  await page.keyboard.press("Escape");
  await start();
  await control("End voice");

  const reopen = async () => {
    await page.reload();
    await expect(page.locator('[data-block="p0"]')).toBeVisible();
    await expect(root).not.toHaveAttribute("data-voice-commands");
  };
  await reopen();
  await voiceSettings(page);
  await expect(settings.getByRole("combobox", { name: "Voice model" })).toHaveText("Gemini Live 1");
  await expect(speaker).not.toBeChecked();
  await page.keyboard.press("Escape");
  await showReaderTools(page);
  await page.getByRole("button", { name: "Live voice (Beta)", exact: true }).click();
  await expect(indicator).toHaveAccessibleDescription("Listening");
  await expect(dialog).toHaveCount(0);
  const starts = () => frames.filter((e) => e.type === "start");
  const choice = { model: "gemini-live-1", consent: "google", speaker: false };
  expect(starts()).toMatchObject([choice, choice]);
  await control("Speak replies");
  await control("Mute microphone");
  await control("End voice");

  await reopen();
  await askAboutSelection(page);
  await expect(indicator).toHaveAccessibleDescription("Listening");
  await expect(dialog).toHaveCount(0);
  expect(starts()).toMatchObject([
    choice,
    choice,
    { ...choice, speaker: true, context: { anchor: { blockId: "p0", quote: "The reader" } } },
  ]);
  await control("End voice");
});

test("native settings apply speech immediately and use the selected model on the next call", async ({
  page,
  context,
}) => {
  const { indicator, frames, start, control } = await voiceReader(page, context, "native", [
    ...agent.providers,
    google,
  ]);
  await start();
  await page.evaluate(() =>
    window.margent?.preferencesChanged({ voiceModel: "gemini-live-1", voiceSpeaker: false }),
  );
  await expect.poll(() => frames.at(-1)).toEqual({ type: "speaker", enabled: false });
  await expect(indicator).toHaveAccessibleDescription("Listening");
  expect(frames.filter((e) => e.type === "start")).toHaveLength(1);
  await control("End voice");
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
  await expect(indicator).toHaveAccessibleDescription("Listening");
  expect(frames.filter((e) => e.type === "start")).toMatchObject([
    { model: "gpt-live-1.2", speaker: true },
    { model: "gemini-live-1", consent: "google", speaker: false },
  ]);
  await control("End voice");
});

test("losing the first provider after permission cannot silently switch providers", async ({
  page,
  context,
}) => {
  const providers = [...agent.providers, google];
  const { root, dialog, start, control, frames } = await voiceReader(
    page,
    context,
    "native",
    providers,
  );
  await start();
  await control("End voice");
  providers.shift();
  await page.reload();
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
  await expect(dialog).toContainText("OpenAI API key");
  await expect(root).not.toHaveAttribute("data-voice-commands");
  await dialog.getByRole("button", { name: "Voice settings" }).click();
  await chooseVoice(page, "Gemini Live 1");
  await page.keyboard.press("Escape");
  await expect(root).not.toHaveAttribute("data-voice-commands");
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
  await expect
    .poll(() => frames.filter((e) => e.type === "start"))
    .toMatchObject([{ model: "gpt-live-1.2" }, { model: "gemini-live-1", consent: "google" }]);
  await control("End voice");
});

for (const [label, model, consent] of [
  ["GPT-Live 1.2", "gpt-live-1.2", "openai"],
  ["Gemini Live 1", "gemini-live-1", "google"],
] as const) {
  test(`${label} keeps the microphone and agent independent during overlapping speech`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 350, height: 700 });
    const { dialog, indicator, control, frames, speak, root } = await voiceReader(
      page,
      context,
      "native",
      [...agent.providers, google],
    );
    await voiceSettings(page);
    await chooseVoice(page, label);
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
    await expect(dialog).toContainText(
      label + " from " + (consent === "openai" ? "OpenAI" : "Google"),
    );
    expect(frames).toEqual([]);
    await dialog.getByRole("button", { name: "Start voice" }).click();
    await expect(indicator).toHaveAccessibleDescription("Listening");
    expect(frames.at(0)).toMatchObject({ type: "start", model, consent });
    speak({ type: "caption", speaker: "reader", text: "Find Mercury" });
    speak({ type: "agent", focus: "document" });
    speak({ type: "work", active: true, queued: 0 });
    speak({ type: "activity", activity: "search" });
    await expect(indicator).toHaveAccessibleDescription("Searching the book");
    speak({ type: "caption", speaker: "voice", text: "I’ll take a look." });
    const audio = Buffer.alloc(1920 * 18, 29).toString("base64");
    speak({ type: "audio", data: audio, itemId: "live" });
    await expect(root).toHaveAttribute("data-voice-commands", /play/);
    await expect(indicator).toHaveAccessibleDescription("Speaking");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(root).not.toContainText(/Find Mercury|I’ll take a look|Cancel reading task/u);
    await page.evaluate((data) => {
      window.margentVoiceInput?.(document.documentElement.dataset["voiceId"] ?? "", "audio", data);
    }, pcm);
    await expect.poll(() => frames.some((e) => e.type === "audio")).toBe(true);
    speak({ type: "caption", speaker: "reader", text: "Also check the next paragraph." });
    speak({ type: "work", active: true, queued: 1 });
    await indicator.click();
    await expect(page.getByRole("menuitem", { name: "Cancel reading task" })).toBeVisible();
    await expect(root).not.toContainText(/Also check|Find Mercury|I’ll take a look/u);
    await page.getByRole("menuitem", { name: "Interrupt" }).click();
    await expect.poll(() => frames.some((e) => e.type === "interrupt")).toBe(true);
    expect(frames.some((e) => e.type === "cancelWork" || e.type === "stop")).toBe(false);
    await expect(root).toHaveAttribute("data-voice-commands", /cut$/);
    await expect(indicator).toHaveAccessibleDescription("Searching the book");
    await control("Cancel reading task");
    await expect.poll(() => frames.some((e) => e.type === "cancelWork")).toBe(true);
    await expect(indicator).toHaveAccessibleDescription("Pending work stopped");
    speak({ type: "caption", speaker: "reader", text: "Continue" });
    await expect(indicator).toHaveAccessibleDescription("Listening");
    speak({ type: "resuming" });
    await expect(indicator).toHaveAccessibleDescription("Resuming voice");
    speak({ type: "ready" });
    await expect(indicator).toHaveAccessibleDescription("Listening");
    await control("End voice");
    await expect.poll(() => frames.at(-1)?.type).toBe("stop");
    expect(frames.filter((e) => e.type === "start")).toHaveLength(1);
    expect(frames.some((e) => e.type === "played")).toBe(false);
    await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
    await expect(indicator).toHaveAccessibleDescription("Listening");
    await expect(dialog).toHaveCount(0);
    expect(frames.filter((e) => e.type === "start")).toMatchObject([
      { model, consent },
      { model, consent },
    ]);
    await control("End voice");
    await expect(root).toHaveAttribute("data-voice-commands", /stop$/);
  });
}

test("a Google-only reader defaults to Gemini and an unavailable explicit choice never starts the microphone", async ({
  page,
  context,
}) => {
  const { dialog, frames, root } = await voiceReader(page, context, "native", [google]);
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
  await expect(dialog).toContainText("Gemini Live 1 from Google");
  await expect(dialog.getByRole("button", { name: "Start voice" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Voice settings" }).click();
  await chooseVoice(page, "GPT-Live 1.2");
  await expect(page.getByRole("dialog")).toContainText("OpenAI API key");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
  await expect(dialog).toContainText("OpenAI API key");
  await expect(dialog.getByRole("button", { name: "Start voice" })).toHaveCount(0);
  await expect(root).not.toHaveAttribute("data-voice-commands");
  expect(frames).toEqual([]);
});
