// A scripted model built on pi-ai's faux provider. It streams through pi's
// normal provider path (model runtime, event stream, token deltas) without a
// network call, which is enough to exercise pi's runtime.
//
// Script: when the last message is from the user, the model calls
// read_block with the block id named in the prompt ("block <id>"). When the
// last message is a tool result, it answers with the session marker found in
// its system prompt followed by the block text it was given.

import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  getCurrentSystemPrompt,
  getCurrentTools,
  type Api,
  type Model,
  type Provider,
  type TranscriptContext,
} from "@earendil-works/pi-ai";

export interface ObservedRequest {
  systemPrompt: string;
  toolNames: string[];
  messageCount: number;
}

export interface ScriptedModel {
  /** The provider to register in a model runtime. */
  provider: Provider;
  model: Model<Api>;
  /** Every request the model received, in arrival order. */
  requests: ObservedRequest[];
  /** A key the service sets as it would for a real provider; the faux provider ignores it. */
  apiKey: string;
}

function textOf(content: TranscriptContext["messages"][number]["content"]): string {
  if (typeof content === "string") {
    return content;
  }
  return content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

export function createScriptedModel(options: {
  tokensPerSecond?: number;
  maxCalls?: number;
}): ScriptedModel {
  const requests: ObservedRequest[] = [];
  const faux = fauxProvider({
    provider: "scripted",
    models: [{ id: "scripted-reader", contextWindow: 200_000, maxTokens: 4096 }],
    ...(options.tokensPerSecond === undefined ? {} : { tokensPerSecond: options.tokensPerSecond }),
  });

  const respond = (context: TranscriptContext) => {
    const systemPrompt = getCurrentSystemPrompt(context.messages);
    const conversation = context.messages.filter((message) => message.role !== "system");
    requests.push({
      systemPrompt,
      toolNames: getCurrentTools(context.messages).map((tool) => tool.name),
      messageCount: conversation.length,
    });
    const last = conversation.at(-1);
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

  faux.setResponses(Array.from({ length: options.maxCalls ?? 64 }, () => respond));
  return {
    provider: faux.provider,
    model: faux.getModel(),
    requests,
    apiKey: "scripted-model-key",
  };
}
