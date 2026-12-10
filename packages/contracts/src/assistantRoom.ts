import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const ASSISTANT_ROOM_TEXT_LIMIT = 4000;
export const ASSISTANT_ROOM_QUOTE_LABEL_LIMIT = 120;
export const ASSISTANT_ROOM_QUOTE_TEXT_LIMIT = 8000;

export const AssistantRoomQuoteReference = Schema.Struct({
  accountKey: TrimmedNonEmptyString,
  entry: PositiveInt.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
});
export type AssistantRoomQuoteReference = typeof AssistantRoomQuoteReference.Type;

export const AssistantRoomTimelineInput = Schema.Struct({ anchorThreadId: ThreadId });

export const AssistantRoomForwardInput = Schema.Struct({
  ...AssistantRoomTimelineInput.fields,
  targetThreadId: ThreadId,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(ASSISTANT_ROOM_TEXT_LIMIT)),
  quote: Schema.optional(AssistantRoomQuoteReference),
});
export type AssistantRoomForwardInput = typeof AssistantRoomForwardInput.Type;

export const AssistantRoomForwardResult = Schema.Struct({
  result: Schema.Literals(["accepted", "busy", "rejected"]),
  messageId: Schema.optional(MessageId),
  reason: Schema.optional(Schema.String),
});
export type AssistantRoomForwardResult = typeof AssistantRoomForwardResult.Type;

export const AssistantRoomItem = Schema.Struct({
  threadId: ThreadId,
  threadTitle: Schema.String,
  messageId: MessageId,
  text: Schema.String,
  createdAt: IsoDateTime,
  reply: Schema.NullOr(Schema.Struct({ text: Schema.String, createdAt: IsoDateTime })),
  running: Schema.Boolean,
});
export type AssistantRoomItem = typeof AssistantRoomItem.Type;

export const AssistantRoomTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("thread"), threadId: ThreadId }),
  Schema.Struct({ kind: Schema.Literal("assistant"), accountKey: TrimmedNonEmptyString }),
]);
export const AssistantRoomStartInput = Schema.Struct({
  ...AssistantRoomTimelineInput.fields,
  clientRequestId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  targets: Schema.Array(AssistantRoomTarget).check(Schema.isMinLength(1), Schema.isMaxLength(3)),
  text: AssistantRoomForwardInput.fields.text,
  quote: AssistantRoomForwardInput.fields.quote,
  autoReview: Schema.Boolean,
});
export type AssistantRoomStartInput = typeof AssistantRoomStartInput.Type;

export const AssistantRoomDelivery = Schema.Struct({
  id: Schema.String,
  target: AssistantRoomTarget,
  messageId: MessageId,
  phase: Schema.Literals(["initial", "review"]),
  status: Schema.Literals(["pending", "reserved", "sent", "answered", "stopped"]),
  reason: Schema.NullOr(Schema.String),
  reviewSkippedReason: Schema.NullOr(Schema.String),
  answerMessageId: Schema.NullOr(MessageId),
  answerText: Schema.NullOr(Schema.String),
});
export const AssistantRoomRoot = Schema.Struct({
  rootId: Schema.String,
  status: Schema.Literals(["active", "ended", "stopped"]),
  reason: Schema.NullOr(Schema.String),
  deliveries: Schema.Array(AssistantRoomDelivery),
});
export const AssistantRoomStartResult = Schema.Union([
  Schema.Struct({ result: Schema.Literal("started"), ...AssistantRoomRoot.fields }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: Schema.String }),
]);

export const AssistantRoomStopInput = Schema.Struct({
  ...AssistantRoomTimelineInput.fields,
  rootId: TrimmedNonEmptyString,
});

export const AssistantRoomTimelineResult = Schema.Struct({
  items: Schema.Array(AssistantRoomItem),
  more: Schema.Boolean,
  roots: Schema.optional(Schema.Array(AssistantRoomRoot)),
});
