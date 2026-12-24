// Built reader + service, the Windows bridge and a loopback-only model fixture. The reader
// selects real prose and chooses an intent. Only the fixture determines the presentation.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium, expect } from "@playwright/test";

const runtime = process.env.MARGENT_TEST_RUNTIME;
const webRoot = runtime ? resolve(runtime, "web") : resolve(import.meta.dirname, "dist");
const service = runtime
    ? resolve(runtime, "service.mjs")
    : resolve(import.meta.dirname, "../service/dist/service.mjs");
const node = runtime ? resolve(runtime, "node.exe") : process.execPath;
const source = resolve(import.meta.dirname, "../service/corpus/markdown/rust-rfc-2094-nll.md");
await Promise.all([
    access(node),
    access(service),
    access(join(webRoot, "index.html")),
    access(source),
]);
const zh = process.argv.includes("--zh-Hans");
const evidence = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
if (evidence) await mkdir(evidence, { recursive: true });

const passage = "these are lifetimes that are based on the control-flow graph";
const actions = zh ? ["解释", "背景"] : ["Explain", "Background"];
const explanation = zh
    ? "变量还在作用域内，借用也可以提前结束。关键在于后续路径上是否还会用到这个引用。"
    : "A borrow can end after its last use, even when the variable is still in scope.";
const background = zh
    ? "词法作用域是一段由源码结构确定的范围，比如一个函数体。这份提案还会考虑程序执行时可能经过的路径。"
    : "A lexical scope is a region of source code, such as the body of a function. The RFC instead follows the paths execution can take.";
const firstChoice = zh ? "引用最后一次使用之后" : "The last use of the reference";
const reason = zh
    ? "编译器会查看之后仍可能执行的代码路径。"
    : "The compiler considers which uses can still be reached.";
const model = "gemini-4-carbon";
const provider = "endpoint-0123456789ab";
const calls = [];
const server = createServer(async (request, response) => {
    let body = "";
    request.setEncoding("utf8");
    for await (const chunk of request) body += chunk;
    const data = JSON.parse(body);
    const prompt = JSON.stringify(data.messages);
    const block = /Target block: \[([^\]]+)\]/u.exec(prompt)?.[1];
    if (block) calls.push({ url: request.url, model: data.model, prompt, block });
    const quote = "[control-flow graph](#quote:" + block + ")";
    // Opening a fresh document also runs the shared document scan.
    const text = !block
        ? JSON.stringify({ flagged: [] })
        : !prompt.includes("Identify the specific prior idea")
          ? [
                explanation + " " + quote,
                "```margent",
                JSON.stringify({
                    type: "quiz",
                    title: zh
                        ? "这次借用何时可以结束？"
                        : "What determines the end of this borrow?",
                    choices: [
                        firstChoice,
                        zh ? "整个文件的最后一个右括号处" : "The final brace in the file",
                    ],
                    answer: 0,
                    explanation: reason + " [rather than lexical scopes](#quote:" + block + ")",
                }),
                "```",
            ].join("\n")
          : background + " " + quote;
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const choice of [
        { delta: { role: "assistant", content: text }, finish_reason: null },
        { delta: {}, finish_reason: "stop" },
    ]) {
        response.write(
            "data: " +
                JSON.stringify({
                    id: "local",
                    object: "chat.completion.chunk",
                    choices: [{ index: 0, ...choice }],
                }) +
                "\n\n",
        );
    }
    response.end("data: [DONE]\n\n");
});

async function selectPassage(page) {
    const paragraph = page.locator("article p").filter({ hasText: passage }).first();
    await expect(paragraph).toBeVisible();
    // After undo, minimal scrolling can put the first line against the viewport edge.
    // A slow selection there triggers Chromium's drag autoscroll under the pointer.
    await paragraph.evaluate(async (element) => {
        await element.ownerDocument.fonts.ready;
        element.scrollIntoView({ block: "center", behavior: "instant" });
        await new Promise((resolve) => globalThis.requestAnimationFrame(resolve));
    });
    // Measure the real glyphs, then use a mouse drag so selection, popup positioning and
    // selectionchange all take the same path as in the WebView.
    const [start, end] = await paragraph.evaluate((element, text) => {
        const walker = element.ownerDocument.createTreeWalker(
            element,
            globalThis.NodeFilter.SHOW_TEXT,
        );
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const offset = node.textContent.indexOf(text);
            if (offset < 0) continue;
            const range = element.ownerDocument.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + text.length);
            const rects = Array.from(range.getClientRects());
            return [rects[0], rects.at(-1)].map((rect, index) => [
                index ? rect.right - 1 : rect.left + 1,
                rect.top + rect.height / 2,
            ]);
        }
        throw new Error("The original passage has no rendered text node.");
    }, passage);
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(...end, { steps: 52 });
    await page.mouse.up();
    await expect
        .poll(() => page.evaluate(() => globalThis.getSelection().toString()))
        .toBe(passage);
    for (const name of actions)
        await expect(page.getByRole("button", { name, exact: true })).toBeInViewport();
}

async function read(page, origin, id) {
    const requests = [];
    page.on("request", (request) => {
        if (request.url().endsWith("/operations") && request.method() === "POST")
            requests.push(request.postDataJSON());
    });
    page.on("pageerror", (error) => console.error(error.message));
    await page.addInitScript(
        (preferences) => {
            globalThis.__margentWindows = {
                async postMessage(message) {
                    if (message.command === "getPreferences") return preferences;
                    if (message.command === "updateWindowsChrome")
                        globalThis.lastChrome = message.state;
                    return null;
                },
            };
        },
        zh
            ? {
                  view: "scroll",
                  language: "zh-Hans",
                  theme: "dark",
                  accent: "forest",
                  insertedBlockStyle: "sheet",
              }
            : { view: "scroll", language: "en" },
    );
    await page.goto(origin + "/#/read/" + id);
    await expect.poll(() => page.evaluate(() => globalThis.lastChrome?.ready)).toBe(true);
    const capture = async (file) => {
        if (evidence)
            await page.screenshot({ path: join(evidence, file + ".png"), animations: "disabled" });
    };
    const note = page.locator(".inserted-block:not(.streaming)");
    for (const [index, label] of actions.entries()) {
        const intent = index === 0 ? "explain" : "background";
        await selectPassage(page);
        if (index === 0) await capture("selection");
        await page.getByRole("button", { name: label, exact: true }).click();
        await expect(note).toContainText(index === 0 ? explanation : background, {
            timeout: 15000,
        });
        const operation = requests[index];
        assert.equal(operation.action, intent);
        assert.equal(operation.selection.anchor.quote, passage);
        assert.equal(calls[index].model, model);
        assert.equal(calls[index].url, "/v1/chat/completions");
        assert.equal(calls[index].block, operation.selection.anchor.blockId);
        assert.ok(
            calls[index].prompt.includes(passage) && calls[index].prompt.includes("borrow checker"),
        );
        assert.equal(await page.evaluate(() => globalThis.lastChrome.chatOpen), false);
        await expect(page.locator("article p").filter({ hasText: passage }).first()).toBeVisible();
        if (index === 0) {
            const option = note.getByText(firstChoice, { exact: true });
            await option.click();
            await expect(note).toContainText(reason);
        }
        await expect
            .poll(() =>
                note.evaluate((element) => {
                    const rect = element.getBoundingClientRect();
                    const actions = element
                        .querySelector(".inserted-block-actions")
                        .getBoundingClientRect();
                    return (
                        actions.bottom <= rect.bottom + 1 &&
                        rect.bottom < element.nextElementSibling.getBoundingClientRect().top
                    );
                }),
            )
            .toBe(true);
        await note.evaluate((element) => element.scrollIntoView({ block: "center" }));
        await capture(intent);
        await page.keyboard.press("Control+z");
        await expect(note).toHaveCount(0);
        await page.keyboard.press("Control+y");
        await expect(note).toHaveCount(1);
        if (index === 0) {
            await page.keyboard.press("Control+z");
            await expect(note).toHaveCount(0);
        }
    }
    await page.reload();
    await expect(note).toContainText(background);
    assert.equal(calls.length, 2);
    assert.equal(requests.length, 2);
}

async function verify() {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = "http://127.0.0.1:" + server.address().port + "/v1";
    const root = await mkdtemp(join(tmpdir(), "margent-windows-reader-"));
    const secret = randomBytes(32).toString("hex");
    const child = spawn(node, [service], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "inherit"],
        env: { ...process.env, TMP: root, TEMP: root, TMPDIR: root },
    });
    const closed = once(child, "close");
    const watchdog = setTimeout(() => child.kill(), 90000);
    const lines = createInterface({ input: child.stdout });
    try {
        child.stdin.write(
            JSON.stringify({ secret, webRoot, dataFolder: join(root, "data") }) + "\n",
        );
        child.stdin.write(
            JSON.stringify({
                type: "credentials",
                credentials: { [provider]: "local-test-only" },
                agreed: [provider],
                endpoints: [
                    {
                        id: provider,
                        name: "Loopback",
                        baseUrl,
                        models: [{ id: model, contextWindow: 128000, maxTokens: 8192 }],
                    },
                ],
            }) + "\n",
        );
        for await (const line of lines) {
            const event = JSON.parse(line);
            if (event.event !== "listening") continue;
            const origin = "http://127.0.0.1:" + event.port;
            const browser = await chromium.launch();
            try {
                const context = await browser.newContext({
                    viewport: zh ? { width: 710, height: 760 } : { width: 1152, height: 840 },
                });
                await context.addCookies([
                    { url: origin, name: "margent_secret", value: secret, httpOnly: true },
                ]);
                const result = await context.request.post(origin + "/api/library/import", {
                    data: { input: { kind: "path", path: source } },
                });
                const imported = await result.json();
                assert.ok(imported.ok, JSON.stringify(imported));
                await read(await context.newPage(), origin, imported.source.id);
                return;
            } finally {
                await browser.close();
            }
        }
        throw new Error("The reading service did not start");
    } finally {
        child.stdin.end();
        await closed;
        clearTimeout(watchdog);
        await rm(root, { recursive: true, force: true });
    }
}

try {
    await verify();
    console.log(
        "Windows selection, source context, interactive note, background, undo, redo and reload passed.",
    );
} finally {
    server.close();
}
