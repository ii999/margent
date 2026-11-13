// Measures the time to the first streamed token of a short operation
// ("explain this sentence") over a whole book placed as a cached prompt
// prefix, using pi's model interface (one model call per operation, no agent
// session). The first call is cold; the following calls reuse the prefix and
// ask about different sentences.
//
// Run with credentials injected by agentenv, for example:
//   agentenv run --with openai -- node prototypes/pi-runtime/src/latency.ts <book.txt>
//   agentenv run --with llm -- node prototypes/pi-runtime/src/latency.ts <book.txt> --route llm
//
// Options: --route openai|llm (default openai), --model <id> (default
// gpt-4.1-mini on the openai route, $OPENAI_MODEL on the llm route),
// --chars <n> book characters to keep (default 600000), --warm <n> warm calls
// (default 4), --dry-run to print the selected sentences without calling the
// model.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { createServiceModelRuntime } from "./reading-session.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    route: { type: "string", default: "openai" },
    model: { type: "string" },
    chars: { type: "string", default: "600000" },
    warm: { type: "string", default: "4" },
    "dry-run": { type: "boolean", default: false },
  },
});

const bookPath = positionals[0];
if (bookPath === undefined) {
  throw new Error(
    "Usage: latency.ts <book.txt> [--route openai|llm] [--model id] [--chars n] [--warm n]",
  );
}

/**
 * Picks `count` sentences spread evenly through the kept text, so every
 * selected sentence lies inside the cached prefix.
 */
function pickSentences(text: string, count: number): string[] {
  const sentences: string[] = [];
  for (let index = 0; index < count; index++) {
    let position = Math.floor((text.length * (index + 1)) / (count + 1));
    for (let attempt = 0; attempt < 50; attempt++) {
      const begin = text.indexOf(". ", position) + 2;
      const finish = text.indexOf(".", begin);
      if (begin < 2 || finish < 0) {
        break;
      }
      const sentence = text
        .slice(begin, finish + 1)
        .replace(/\s+/g, " ")
        .trim();
      if (sentence.length >= 60 && sentence.length <= 240 && /^[A-Z]/.test(sentence)) {
        sentences.push(sentence);
        break;
      }
      position = finish;
    }
  }
  return sentences;
}

function loadBook(path: string, maxChars: number): string {
  const raw = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  const start = raw.indexOf("\n", raw.indexOf("*** START OF"));
  const end = raw.indexOf("*** END OF");
  const body = (start > 0 && end > start ? raw.slice(start, end) : raw).trim();
  if (body.length <= maxChars) {
    return body;
  }
  const cut = body.lastIndexOf("\n\n", maxChars);
  return body.slice(0, cut > 0 ? cut : maxChars);
}

// The service's model runtime, with the OpenAI key set explicitly. In a dry
// run no key is needed.
const apiKey = process.env["OPENAI_API_KEY"];
if (apiKey === undefined && !values["dry-run"]) {
  throw new Error("OPENAI_API_KEY is not set");
}
const modelRuntime = await createServiceModelRuntime({
  apiKeys: apiKey === undefined ? {} : { openai: apiKey },
});

function resolveModel(route: string, modelId: string | undefined): Model<Api> {
  if (route === "openai") {
    const id = modelId ?? "gpt-4.1-mini";
    const model = modelRuntime.getModel("openai", id);
    if (model === undefined) {
      throw new Error(`pi has no OpenAI model ${id}`);
    }
    return model;
  }
  if (route === "llm") {
    const baseUrl = process.env["OPENAI_BASE_URL"];
    const id = modelId ?? process.env["OPENAI_MODEL"];
    if (baseUrl === undefined || id === undefined) {
      throw new Error("The llm route needs OPENAI_BASE_URL and OPENAI_MODEL in the environment");
    }
    return {
      id,
      name: id,
      api: "openai-completions",
      provider: "openai",
      baseUrl: baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl.replace(/\/$/, "")}/v1`,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 400_000,
      maxTokens: 16_384,
    };
  }
  throw new Error(`Unknown route ${route}; use openai or llm`);
}

interface CallResult {
  label: string;
  responseMs: number;
  firstTokenMs: number;
  totalMs: number;
  message: AssistantMessage;
}

const book = loadBook(bookPath, Number(values.chars));
const model = resolveModel(values.route, values.model);
const systemPrompt = [
  "You are the reading assistant of a book reader. The reader selects a sentence of the book below and asks about it.",
  "Answer in two or three plain sentences, using what the book says around the sentence.",
  "",
  "<book>",
  book,
  "</book>",
].join("\n");
// The cache key routes calls with the same prefix to the same cache.
const cacheKey = `book-${createHash("sha256").update(systemPrompt).digest("hex").slice(0, 16)}`;

async function explain(label: string, sentence: string): Promise<CallResult> {
  const started = performance.now();
  let responseMs = Number.NaN;
  let firstTokenMs = Number.NaN;
  const stream = modelRuntime.streamSimple(
    model,
    {
      systemPrompt,
      messages: [
        {
          role: "user",
          content: `Selected sentence: "${sentence}"\n\nExplain this sentence.`,
          timestamp: Date.now(),
        },
      ],
    },
    {
      maxTokens: 200,
      // One request per measured call: no client retries, and a bounded wait.
      maxRetries: 0,
      timeoutMs: 120_000,
      sessionId: cacheKey,
      onResponse: () => {
        responseMs = performance.now() - started;
      },
    },
  );
  for await (const event of stream) {
    if (event.type === "text_delta" && Number.isNaN(firstTokenMs)) {
      firstTokenMs = performance.now() - started;
    }
  }
  const message = await stream.result();
  return { label, responseMs, firstTokenMs, totalMs: performance.now() - started, message };
}

const warmCount = Number(values.warm);
const questions = pickSentences(book, warmCount + 1);
console.log(
  `pi-ai model call: route ${values.route}, provider ${model.provider}, api ${model.api}, model ${model.id}`,
);
console.log(`book: ${String(book.length)} characters kept from ${bookPath}`);
console.log(`calls: 1 cold + ${String(warmCount)} warm, sequential, max 200 output tokens\n`);
console.log(
  "call     prompt_tokens  cached_tokens  output  http_response_ms  first_token_ms  total_ms  stop",
);

const results: CallResult[] = [];
for (let index = 0; index <= warmCount; index++) {
  const sentence = questions[index];
  if (sentence === undefined) {
    break;
  }
  if (values["dry-run"]) {
    console.log(`  selected: "${sentence}"`);
    continue;
  }
  const result = await explain(index === 0 ? "cold" : `warm ${String(index)}`, sentence);
  results.push(result);
  console.log(`  selected: "${sentence}"`);
  const usage = result.message.usage;
  console.log(
    [
      result.label.padEnd(7),
      String(usage.input + usage.cacheRead).padStart(13),
      String(usage.cacheRead).padStart(13),
      String(usage.output).padStart(6),
      result.responseMs.toFixed(0).padStart(16),
      result.firstTokenMs.toFixed(0).padStart(14),
      result.totalMs.toFixed(0).padStart(8),
      ` ${result.message.stopReason}`,
    ].join("  "),
  );
  if (result.message.stopReason === "error") {
    console.log(`  error: ${result.message.errorMessage ?? "(no message)"}`);
    process.exitCode = 1;
    break;
  }
}

const first = results[0];
if (first !== undefined && first.message.stopReason !== "error") {
  const firstText = first.message.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
  console.log(`\ncold answer: ${firstText}`);
  const warm = results.slice(1).filter((result) => result.message.stopReason !== "error");
  if (warm.length > 0) {
    const median = (numbers: number[]): number => {
      const sorted = [...numbers].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 1
        ? (sorted[middle] ?? 0)
        : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
    };
    console.log(`cold first token: ${first.firstTokenMs.toFixed(0)} ms`);
    console.log(
      `warm first token: median ${median(warm.map((result) => result.firstTokenMs)).toFixed(0)} ms`,
    );
    const cost = results.reduce((sum, result) => sum + result.message.usage.cost.total, 0);
    console.log(`cost reported by pi for all calls: $${cost.toFixed(4)}`);
  }
}
