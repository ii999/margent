// Runs several pi agent sessions at once in one process and checks that their
// turns overlap and that events, tool calls, and system prompts stay with the
// session they belong to.
//
// Run: node prototypes/pi-runtime/src/concurrency.ts [sessionCount]

import { tmpdir } from "node:os";
import { SessionManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import {
  createReadBlockTool,
  createReadingSession,
  createServiceModelRuntime,
  type BookBlock,
  type ReadBlockCall,
} from "./reading-session.ts";
import { createScriptedModel } from "./scripted-model.ts";

const sessionCount = Number(process.argv[2] ?? "4");
// Slow enough that one session's answer takes about half a second to stream.
const tokensPerSecond = 120;
const toolDelayMs = 200;

interface SessionTrace {
  index: number;
  session: AgentSession;
  blockId: string;
  agentStart: number;
  agentEnd: number;
  firstTextDelta: number;
  textDeltas: number;
  toolBlockIds: string[];
  foreignEvents: string[];
  finalText: string;
}

const blocks = new Map<string, BookBlock>();
for (let index = 0; index < sessionCount; index++) {
  const id = `b${String(index)}`;
  blocks.set(id, {
    id,
    text: `Paragraph ${String(index)}: a sentence that only block ${id} contains, repeated so that streaming it takes several deltas.`,
  });
}

const scripted = createScriptedModel({ tokensPerSecond });
// One model runtime for the process, shared by every session, as in the service.
const modelRuntime = await createServiceModelRuntime({
  providers: [scripted.provider],
  apiKeys: { [scripted.model.provider]: scripted.apiKey },
});
const toolCalls: ReadBlockCall[] = [];
const readBlock = createReadBlockTool(blocks, toolCalls, toolDelayMs);

// Global, ordered record of text deltas across sessions, to see interleaving.
const deltaOrder: number[] = [];
const origin = performance.now();
const now = (): number => performance.now() - origin;

const traces: SessionTrace[] = [];
for (let index = 0; index < sessionCount; index++) {
  const session = await createReadingSession({
    modelRuntime,
    model: scripted.model,
    systemPrompt: `You help a reader understand a book. Session marker: S${String(index)}`,
    sessionManager: SessionManager.inMemory(tmpdir()),
    tools: [readBlock],
    cwd: tmpdir(),
  });
  const trace: SessionTrace = {
    index,
    session,
    blockId: `b${String(index)}`,
    agentStart: Number.NaN,
    agentEnd: Number.NaN,
    firstTextDelta: Number.NaN,
    textDeltas: 0,
    toolBlockIds: [],
    foreignEvents: [],
    finalText: "",
  };
  session.subscribe((event) => {
    switch (event.type) {
      case "agent_start":
        trace.agentStart = now();
        break;
      case "agent_end":
        trace.agentEnd = now();
        break;
      case "tool_execution_start": {
        const args = event.args as { blockId?: unknown };
        const blockId = typeof args.blockId === "string" ? args.blockId : "";
        trace.toolBlockIds.push(blockId);
        if (blockId !== trace.blockId) {
          trace.foreignEvents.push(`tool call for ${blockId}`);
        }
        break;
      }
      case "message_update":
        if (event.assistantMessageEvent.type === "text_delta") {
          if (trace.textDeltas === 0) {
            trace.firstTextDelta = now();
          }
          trace.textDeltas++;
          deltaOrder.push(index);
        }
        break;
      case "message_end":
        if (event.message.role === "assistant") {
          const text = event.message.content
            .map((part) => (part.type === "text" ? part.text : ""))
            .join("");
          if (text.length > 0) {
            trace.finalText = text;
          }
        }
        break;
      default:
        break;
    }
  });
  traces.push(trace);
}

console.log(
  `pi sessions: ${String(sessionCount)}, model: ${scripted.model.provider}/${scripted.model.id} (faux provider)`,
);
console.log(
  `active tools of session 0: ${JSON.stringify(traces[0]?.session.getActiveToolNames())}`,
);
console.log(
  `tools sent to the model:   ${JSON.stringify(traces[0]?.session.agent.state.tools.map((tool) => tool.name))}`,
);

const wallStart = now();
await Promise.all(traces.map((trace) => trace.session.prompt(`Explain block ${trace.blockId}.`)));
const wall = now() - wallStart;

let ok = true;
console.log(
  "\nsession  agent_start  first_text  agent_end  deltas  tool_calls  answer_ok  foreign_events",
);
for (const trace of traces) {
  const expectedPrefix = `[S${String(trace.index)}]`;
  const ownText = blocks.get(trace.blockId)?.text ?? "";
  const answerOk = trace.finalText.startsWith(expectedPrefix) && trace.finalText.includes(ownText);
  const messagesOk = trace.session.messages.every((message) => {
    const serialized = JSON.stringify(message);
    return [...blocks.keys()].every(
      (id) => id === trace.blockId || !serialized.includes(`only block ${id} `),
    );
  });
  ok &&= answerOk && messagesOk && trace.foreignEvents.length === 0;
  console.log(
    [
      `S${String(trace.index)}`.padEnd(7),
      trace.agentStart.toFixed(0).padStart(11),
      trace.firstTextDelta.toFixed(0).padStart(10),
      trace.agentEnd.toFixed(0).padStart(10),
      String(trace.textDeltas).padStart(7),
      JSON.stringify(trace.toolBlockIds).padStart(11),
      String(answerOk && messagesOk).padStart(10),
      String(trace.foreignEvents.length).padStart(15),
    ].join("  "),
  );
}

const durations = traces.map((trace) => trace.agentEnd - trace.agentStart);
const sumOfDurations = durations.reduce((sum, duration) => sum + duration, 0);

// Largest number of sessions whose [agent_start, agent_end] intervals overlap.
const edges = traces
  .flatMap((trace) => [
    { at: trace.agentStart, delta: 1 },
    { at: trace.agentEnd, delta: -1 },
  ])
  .sort((a, b) => a.at - b.at || a.delta - b.delta);
let active = 0;
let maxActive = 0;
for (const edge of edges) {
  active += edge.delta;
  maxActive = Math.max(maxActive, active);
}

const toolOverlap = toolCalls.filter((call) =>
  toolCalls.some(
    (other) => other !== call && other.startedAt < call.endedAt && call.startedAt < other.endedAt,
  ),
).length;
let switches = 0;
for (let position = 1; position < deltaOrder.length; position++) {
  if (deltaOrder[position] !== deltaOrder[position - 1]) {
    switches++;
  }
}

console.log(`\nwall time for all sessions:      ${wall.toFixed(0)} ms`);
console.log(`sum of per-session run times:     ${sumOfDurations.toFixed(0)} ms`);
console.log(`most sessions running at once:    ${String(maxActive)} of ${String(sessionCount)}`);
console.log(
  `tool executions overlapping another: ${String(toolOverlap)} of ${String(toolCalls.length)}`,
);
console.log(
  `session switches in the text-delta stream: ${String(switches)} (${String(deltaOrder.length)} deltas)`,
);
console.log(`model requests served: ${String(scripted.requests.length)}`);

const concurrent = maxActive === sessionCount && wall < sumOfDurations / 2 && switches > 0;
console.log(
  `\nresult: sessions ran concurrently: ${String(concurrent)}; events and state stayed per session: ${String(ok)}`,
);

for (const trace of traces) {
  trace.session.dispose();
}
process.exitCode = concurrent && ok ? 0 : 1;
