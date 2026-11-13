// A scripted model built on pi-ai's faux provider. It streams through pi's
// normal provider path (api registry, event stream, token deltas) without a
// network call, which is enough to exercise pi's runtime.
//
// Script: when the last message is from the user, the model calls
// read_block with the block id named in the prompt ("block <id>"). When the
// last message is a tool result, it answers with the session marker found in
// its system prompt followed by the block text it was given.

import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
  registerFauxProvider,
  type Api,
  type Context,
  type Model,
} from "@mariozechner/pi-ai";

export interface ObservedRequest {
  systemPrompt: string;
  toolNames: string[];
  messageCount: number;
}

export interface ScriptedModel {
  model: Model<Api>;
  /** Every request the model received, in arrival order. */
  requests: ObservedRequest[];
  /** pi requires a key for every provider; the faux provider ignores it. */
  apiKey: string;
  unregister(): void;
}

function textOf(content: Context["messages"][number]["content"]): string {
  if (typeof content === "string") {
    return content;
  }
  return content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

export function registerScriptedModel(options: {
  tokensPerSecond?: number;
  maxCalls?: number;
}): ScriptedModel {
  const requests: ObservedRequest[] = [];
  const provider = registerFauxProvider({
    provider: "scripted",
    models: [{ id: "scripted-reader", contextWindow: 200_000, maxTokens: 4096 }],
    ...(options.tokensPerSecond === undefined ? {} : { tokensPerSecond: options.tokensPerSecond }),
  });

  const respond = (context: Context) => {
    const systemPrompt = context.systemPrompt ?? "";
    requests.push({
      systemPrompt,
      toolNames: (context.tools ?? []).map((tool) => tool.name),
      messageCount: context.messages.length,
    });
    const last = context.messages.at(-1);
    if (last === undefined) {
      throw new Error("Scripted model received an empty context");
    }
    if (last.role === "user") {
      const blockId = /block (\S+?)\.?$/m.exec(textOf(last.content))?.[1];
      if (blockId === undefined) {
        return fauxAssistantMessage(fauxText("No block was named."));
      }
      return fauxAssistantMessage(fauxToolCall("read_block", { blockId }), {
        stopReason: "toolUse",
      });
    }
    if (last.role === "toolResult") {
      const marker = /Session marker: (\S+)/.exec(systemPrompt)?.[1] ?? "none";
      return fauxAssistantMessage(fauxText(`[${marker}] The block reads: ${textOf(last.content)}`));
    }
    throw new Error(`Scripted model cannot answer a ${last.role} message`);
  };

  provider.setResponses(Array.from({ length: options.maxCalls ?? 64 }, () => respond));
  return {
    model: provider.getModel(),
    requests,
    apiKey: "scripted-model-key",
    unregister: provider.unregister,
  };
}
