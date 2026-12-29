import { Compile } from "typebox/compile";
import { describe, expect, it } from "vitest";
import {
  BLOCK_MODEL,
  ConversationRecord,
  ConversationResponse,
  ErrorResponse,
  ListConversationsResponse,
  PatchSchema,
  ServerMessage,
  routes,
} from "./index.js";

const sourceId = "abcdefghij";
const versionId = "jihgfedcba";
const conversationId = "89f3fb49-365e-4c2d-8309-93b1cefe4b63";
const anchor = { blockId: "p1", quote: "alpha" };
const reader = { id: "reader-1", role: "reader", text: "What does alpha mean?" };
const agent = {
  id: "agent-1",
  role: "agent",
  text: "[Alpha](#p1)",
  body: [
    {
      type: "paragraph",
      id: "a1",
      content: [
        {
          type: "link",
          target: { kind: "location", blockId: "p1" },
          children: [{ type: "text", text: "Alpha" }],
        },
      ],
    },
  ],
};

describe("conversation protocol", () => {
  it("validates the passage annotation and excludes messages from the patch", () => {
    const schema = Compile(BLOCK_MODEL, PatchSchema);
    const patch = {
      id: "patch-1",
      kind: "annotation",
      operation: "conversation",
      author: "reader",
      trigger: { kind: "conversation" },
      anchor,
      pinned: false,
      enabled: true,
      createdAt: 1,
      conversationId,
    };
    expect(schema.Check(patch)).toBe(true);
    expect(schema.Check({ ...patch, conversationId: undefined })).toBe(false);
    expect(schema.Check({ ...patch, author: "agent" })).toBe(false);
    expect(schema.Check({ ...patch, trigger: { kind: "readerAction" } })).toBe(false);
    expect(schema.Check({ ...patch, messages: [reader] })).toBe(false);
  });

  it("validates conversation scopes, seeds, reading positions, and message length", () => {
    const start = Compile(routes.startConversation.body);
    const send = Compile(routes.sendConversationMessage.body);
    const request = { versionId, message: "a".repeat(8000) };
    const position = { chapterId: "c1", blockId: "p1", offset: 0 };
    const passage = { kind: "passage", anchor };
    expect(start.Check({ ...request, scope: { kind: "global" }, position })).toBe(true);
    expect(
      start.Check({ ...request, scope: passage, seed: { kind: "operation", operationId: "o1" } }),
    ).toBe(true);
    expect(
      start.Check({ ...request, scope: passage, seed: { kind: "patch", patchId: "patch-1" } }),
    ).toBe(true);
    expect(start.Check({ ...request, scope: { kind: "passage" } })).toBe(false);
    expect(start.Check({ ...request, scope: { kind: "global", anchor } })).toBe(false);
    expect(start.Check({ ...request, scope: passage, seed: { kind: "patch" } })).toBe(false);
    expect(send.Check({ ...request, position })).toBe(true);
    for (const message of ["", "a".repeat(8001)]) {
      expect(start.Check({ ...request, scope: passage, message })).toBe(false);
      expect(send.Check({ ...request, message })).toBe(false);
    }
    expect(send.Check({ ...request, position: { ...position, offset: -1 } })).toBe(false);
  });

  it("exposes the conversation routes with their methods and address parameters", () => {
    const collection = "/api/sources/:sourceId/conversations";
    const item = `${collection}/:conversationId`;
    expect(routes.listConversations).toMatchObject({ method: "GET", path: collection });
    expect(routes.startConversation).toMatchObject({ method: "POST", path: collection });
    expect(routes.getConversation).toMatchObject({ method: "GET", path: item });
    expect(routes.sendConversationMessage).toMatchObject({
      method: "POST",
      path: `${item}/messages`,
    });
    expect(routes.cancelConversation).toMatchObject({
      method: "POST",
      path: "/api/conversations/:conversationId/cancel",
    });
    expect(routes.deleteConversation).toMatchObject({ method: "DELETE", path: item });
    expect(routes.allowConversationItem).toMatchObject({
      method: "POST",
      path: `${item}/messages/:messageId/allow`,
    });
    const allowParams = Compile(routes.allowConversationItem.params);
    expect(allowParams.Check({ sourceId, conversationId, messageId: agent.id })).toBe(true);
    expect(allowParams.Check({ sourceId, conversationId })).toBe(false);
    expect(Compile(routes.allowConversationItem.body).Check({ itemId: "image-1" })).toBe(true);
  });

  it("accepts only the generated lowercase UUID spelling as a route's conversation ID", () => {
    for (const route of [
      routes.getConversation,
      routes.sendConversationMessage,
      routes.cancelConversation,
      routes.deleteConversation,
      routes.allowConversationItem,
    ]) {
      const params = Object.fromEntries(
        Object.keys(route.params.properties).map((key) => [
          key,
          { sourceId, conversationId, messageId: agent.id }[
            key as "sourceId" | "conversationId" | "messageId"
          ],
        ]),
      );
      const schema = Compile(route.params);
      expect(schema.Check(params)).toBe(true);
      for (const invalid of [conversationId.toUpperCase(), "chat-1", `${conversationId}\n`])
        expect(schema.Check({ ...params, conversationId: invalid })).toBe(false);
    }
  });

  it("validates message shapes in conversations and their logs", () => {
    const response = Compile(BLOCK_MODEL, ConversationResponse);
    const storage = Compile(BLOCK_MODEL, ConversationRecord);
    const header = { id: conversationId, scope: "passage", patchId: "patch-1" };
    const reply = { ...agent, createdAt: 2 };
    expect(
      response.Check({
        ...header,
        messages: [{ ...reader, createdAt: 1, compacted: true }, reply],
        running: { messageId: "answer-2", text: "" },
      }),
    ).toBe(true);
    expect(response.Check({ ...header, messages: [{ ...reply, body: undefined }] })).toBe(false);
    expect(response.Check({ ...header, messages: [{ ...reply, compacted: false }] })).toBe(false);
    expect(response.Check({ ...header, messages: [{ ...reply, body: [{}] }] })).toBe(false);
    for (const record of [
      { kind: "started", scope: "passage", patchId: "patch-1" },
      { kind: "started", scope: "passage", patchId: "patch-1", pending: true },
      { kind: "anchored" },
      { kind: "message", ...reader },
      { kind: "message", ...agent },
      { kind: "messageChanged", id: agent.id, body: agent.body },
      { kind: "compacted", summary: "Discussed alpha.", keptFrom: agent.id },
      { kind: "deleted" },
    ]) {
      expect(storage.Check(record)).toBe(true);
    }
    expect(storage.Check({ kind: "message", ...reader, body: [] })).toBe(false);
    expect(storage.Check({ kind: "compacted", summary: "Discussed alpha." })).toBe(false);
  });

  it("validates list metadata and rejections", () => {
    const list = Compile(ListConversationsResponse);
    const summary = {
      id: conversationId,
      scope: "global",
      title: reader.text,
      createdAt: 1,
      updatedAt: 2,
      messageCount: 2,
    };
    expect(list.Check({ conversations: [summary] })).toBe(true);
    const passage = { ...summary, scope: "passage", patchId: "patch-1" };
    expect(list.Check({ conversations: [{ ...passage, passagePending: true }] })).toBe(true);
    expect(list.Check({ conversations: [{ ...summary, title: "a".repeat(81) }] })).toBe(false);
    expect(list.Check({ conversations: [{ ...summary, messageCount: -1 }] })).toBe(false);
    const error = Compile(ErrorResponse);
    expect(error.Check({ error: "busy" })).toBe(true);
    expect(
      error.Check({
        error: "transactionRejected",
        operationIndex: 0,
        reason: { kind: "conversationPatch", patchId: "patch-1" },
      }),
    ).toBe(true);
  });

  it("accepts conversation events on the server connection", () => {
    const schema = Compile(BLOCK_MODEL, ServerMessage);
    const answer = { conversationId, messageId: agent.id };
    expect(schema.Check({ type: "conversationChanged", sourceId, conversationId })).toBe(true);
    const output = { type: "conversationOutput", ...answer, offset: 0, text: "Alpha" };
    expect(schema.Check(output)).toBe(true);
    expect(schema.Check({ ...output, offset: -1 })).toBe(false);
    for (const outcome of [
      { kind: "answered", message: { ...agent, createdAt: 2 } },
      { kind: "failed", reason: "noCredential" },
      { kind: "failed", reason: "provider", message: "The request timed out." },
      { kind: "failed", reason: "internal" },
      { kind: "cancelled" },
    ]) {
      expect(schema.Check({ type: "conversationEnded", ...answer, outcome })).toBe(true);
    }
    const target = { blockId: "p1" };
    expect(schema.Check({ type: "navigate", ...answer, sourceId, kind: "preview", target })).toBe(
      true,
    );
    expect(schema.Check({ type: "navigate", ...answer, sourceId, kind: "jump", target })).toBe(
      true,
    );
    expect(schema.Check({ type: "navigate", ...answer, kind: "jump", target })).toBe(false);
    expect(schema.Check({ type: "navigate", ...answer, sourceId, kind: "jump", target: {} })).toBe(
      false,
    );
    expect(
      schema.Check({
        type: "conversationPopover",
        sourceId,
        versionId,
        operationId: "popover-1",
        anchor: { blockId: "p1", quote: "The passage" },
        body: [],
      }),
    ).toBe(true);
  });
});
