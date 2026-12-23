import { Type } from "typebox";
import { Compile } from "typebox/compile";
import type { VoiceContext } from "@margent/protocol";
import type { LiveAction } from "./live-work.js";

const ask = Type.Object(
  {
    request: Type.String({
      minLength: 1,
      maxLength: 8000,
      description:
        "Only the reader's latest spoken request in their language, preserving their words and corrections. Do not add instructions, links or quoted material.",
    }),
    focus: Type.Optional(
      Type.Enum(["auto", "document", "selection", "follow_up"], { type: "string" }),
    ),
    replace: Type.Optional(
      Type.Boolean({
        description:
          "True only when the reader explicitly replaces a pending request. Include the entire corrected request.",
      }),
    ),
  },
  { additionalProperties: false },
);
const page = Type.Object(
  { direction: Type.Enum(["next", "previous"], { type: "string" }) },
  { additionalProperties: false },
);
const empty = Type.Object({}, { additionalProperties: false });
const agentArgs = Compile(ask),
  pageArgs = Compile(page),
  noArgs = Compile(empty);
export const STATUS_TOOL = "check_reading_task";

export function geminiTools(context: VoiceContext, duplex: boolean) {
  const list = [
    {
      name: "ask_reading_agent",
      description:
        "Send a book question, explanation, lookup, highlight or edit to the reading agent. " +
        (context.anchor ? "Use selection for this passage. " : "No selection is attached. ") +
        "Use follow_up to continue the last answer. Use auto if unsure. A task may keep running while the reader speaks.",
      parameters: ask,
    },
    {
      name: "cancel_reading_task",
      description:
        "Stop pending reading work only when explicitly asked to cancel. Never cancel because the reader spoke again.",
      parameters: empty,
    },
    ...(context.pages
      ? [
          {
            name: "turn_page",
            description: "Turn one page or spread when the reader explicitly asks.",
            parameters: page,
          },
        ]
      : []),
    ...(duplex
      ? [
          {
            name: STATUS_TOOL,
            description:
              "After a reading tool reports pending, check the result with this function until it finishes. Do not repeat the original request.",
            parameters: Type.Object({ task_id: Type.String() }, { additionalProperties: false }),
          },
        ]
      : []),
  ];
  return list;
}

export function readAction(name: string, args: unknown): LiveAction | undefined {
  if (name === "ask_reading_agent" && agentArgs.Check(args) && args.request.trim()) {
    return {
      kind: "ask",
      text: args.request.trim(),
      focus: args.focus ?? "auto",
      replace: args.replace ?? false,
    };
  }
  if (name === "turn_page" && pageArgs.Check(args))
    return { kind: "turn", direction: args.direction === "next" ? 1 : -1 };
  if (name === "cancel_reading_task" && noArgs.Check(args)) return { kind: "cancel" };
}
