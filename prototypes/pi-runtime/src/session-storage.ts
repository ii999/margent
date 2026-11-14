// Shows where pi writes session files and whether the service can direct
// them into a folder of its own. Each case runs in a child process whose
// home directory is a fresh temporary directory, so pi's defaults resolve
// there instead of in the real home directory.
//
// Run: node prototypes/pi-runtime/src/session-storage.ts

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { added, childEnv, listTree } from "./fs-snapshot.ts";
import {
  createReadBlockTool,
  createReadingSession,
  createServiceModelRuntime,
  type BookBlock,
} from "./reading-session.ts";
import { createScriptedModel } from "./scripted-model.ts";

type Case = "default" | "library" | "memory";

const blocks = new Map<string, BookBlock>([
  ["b1", { id: "b1", text: "It is a truth universally acknowledged." }],
  ["b2", { id: "b2", text: "However little known the feelings or views of such a man may be." }],
]);

async function runCase(kind: Case, bookDir: string, libraryDir: string): Promise<unknown> {
  const scripted = createScriptedModel({});
  const modelRuntime = await createServiceModelRuntime({
    providers: [scripted.provider],
    apiKeys: { [scripted.model.provider]: scripted.apiKey },
  });
  const tools = [createReadBlockTool(blocks, [])];
  const base = {
    modelRuntime,
    model: scripted.model,
    systemPrompt: "You help a reader. Session marker: storage",
    tools,
    cwd: bookDir,
  };

  if (kind === "default") {
    // The default pi applies when no session manager is passed:
    // SessionManager.create(cwd) with pi's default session directory.
    const sessionManager = SessionManager.create(bookDir);
    const session = await createReadingSession({ ...base, sessionManager });
    const fileBeforePrompt = session.sessionFile;
    await session.prompt("Explain block b1.");
    return {
      sessionDir: sessionManager.getSessionDir(),
      sessionFile: session.sessionFile,
      fileBeforePrompt,
    };
  }

  if (kind === "library") {
    const sessionManager = SessionManager.create(bookDir, libraryDir);
    const session = await createReadingSession({ ...base, sessionManager });
    const file = session.sessionFile;
    if (file === undefined) {
      throw new Error("A persistent session manager reported no session file");
    }
    await session.prompt("Explain block b1.");
    const afterFirst = readFileSync(file, "utf8");
    session.dispose();

    // Resume the conversation from the file, as the service would after a restart.
    const reopened = await createReadingSession({
      ...base,
      sessionManager: SessionManager.open(file, libraryDir),
    });
    const restoredMessages = reopened.messages.length;
    await reopened.prompt("Explain block b2.");
    const afterSecond = readFileSync(file, "utf8");
    const entryTypes = afterSecond
      .trim()
      .split("\n")
      .map((line) => {
        const entry = JSON.parse(line) as { type: string; message?: { role: string } };
        return entry.message === undefined ? entry.type : `${entry.type}:${entry.message.role}`;
      });
    return {
      sessionFile: file,
      sameFileAfterReopen: reopened.sessionFile === file,
      restoredMessages,
      linesAfterFirstPrompt: afterFirst.trim().split("\n").length,
      linesAfterSecondPrompt: afterSecond.trim().split("\n").length,
      appendOnly: afterSecond.startsWith(afterFirst),
      entryTypes,
    };
  }

  // In memory: pi writes nothing; the service keeps the messages itself and
  // rebuilds a session from them.
  const stored: AgentMessage[] = [];
  const sessionManager = SessionManager.inMemory(bookDir);
  const session = await createReadingSession({ ...base, sessionManager });
  session.subscribe((event) => {
    if (event.type === "message_end") {
      stored.push(event.message);
    }
  });
  await session.prompt("Explain block b1.");
  const entries: SessionEntry[] = sessionManager.getEntries();

  const rebuilt = SessionManager.inMemory(bookDir);
  for (const message of stored) {
    if (message.role === "user" || message.role === "assistant" || message.role === "toolResult") {
      rebuilt.appendMessage(message);
    }
  }
  const resumed = await createReadingSession({ ...base, sessionManager: rebuilt });
  const restoredMessages = resumed.messages.length;
  await resumed.prompt("Explain block b2.");
  return {
    sessionFile: session.sessionFile ?? null,
    entriesHeldInMemory: entries.map((entry) => entry.type),
    messagesStoredByService: stored.length,
    restoredMessages,
    messagesAfterResumedPrompt: resumed.messages.length,
    lastAnswer: JSON.stringify(resumed.messages.at(-1)).includes("However little known"),
  };
}

const [caseArg, bookDirArg, libraryDirArg] = process.argv.slice(2);
if (caseArg !== undefined && bookDirArg !== undefined && libraryDirArg !== undefined) {
  const result = await runCase(caseArg as Case, bookDirArg, libraryDirArg);
  process.stdout.write(JSON.stringify(result));
} else {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-session-storage-")));
  const home = join(root, "home");
  const bookDir = join(root, "book");
  const libraryDir = join(root, "library", "conversations");
  mkdirSync(home);
  mkdirSync(bookDir);
  console.log(`temporary root: ${root} (HOME for each case: ${home})`);

  for (const kind of ["default", "library", "memory"] as const) {
    const homeBefore = listTree(home);
    const rootBefore = listTree(root);
    const output = execFileSync(
      process.execPath,
      [fileURLToPath(import.meta.url), kind, bookDir, libraryDir],
      {
        cwd: bookDir,
        env: childEnv(home),
        encoding: "utf8",
      },
    );
    console.log(`\n== ${kind} ==`);
    console.log(JSON.stringify(JSON.parse(output), null, 2).replaceAll(root, "<root>"));
    const homeAdded = added(homeBefore, listTree(home));
    const elsewhere = added(rootBefore, listTree(root)).filter((path) => !path.startsWith("home/"));
    console.log(`written under HOME: ${homeAdded.length === 0 ? "nothing" : homeAdded.join(", ")}`);
    console.log(
      `written elsewhere under <root>: ${elsewhere.length === 0 ? "nothing" : elsewhere.join(", ")}`,
    );
  }
}
