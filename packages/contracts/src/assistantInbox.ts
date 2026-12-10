import * as Schema from "effect/Schema";

const Sequence = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
const Numbered = Sequence.check(Schema.isGreaterThan(0));
const LoginMethod = Schema.Literals(["phone", "kakao"]);
const Secret = Schema.RedactedFromValue(Schema.String);

export const AssistantInboxExchange = Schema.Struct({
  exchangeId: Schema.String,
  threadId: Schema.String,
  status: Schema.Literals([
    "sending",
    "waiting",
    "send_unknown",
    "needs_input",
    "replied",
    "mixed",
    "done",
    "failed",
    "cancelled",
    "orphaned",
  ]),
});

export const AssistantInboxAccount = Schema.Struct({
  accountKey: Schema.String,
  label: Schema.String,
  connectorLabel: Schema.String,
  loggedIn: Schema.Boolean,
  isDefault: Schema.Boolean,
  autoWake: Schema.Boolean,
  pendingLogin: Schema.optional(LoginMethod),
  error: Schema.optional(Schema.String),
  exchange: Schema.optional(AssistantInboxExchange),
});

export const AssistantInboxEntry = Schema.Struct({
  n: Numbered,
  kind: Schema.Literals([
    "sent",
    "send_result",
    "reply",
    "progress",
    "card",
    "card_state",
    "phase",
    "remote_seen",
  ]),
  observedAt: Schema.optional(Schema.Number),
  text: Schema.optional(Schema.String),
  state: Schema.optional(Schema.NullOr(Schema.String)),
  cardN: Schema.optional(Schema.NullOr(Numbered)),
});
export type AssistantInboxEntry = typeof AssistantInboxEntry.Type;

export const AssistantInboxCard = Schema.Struct({
  n: Numbered,
  kind: Schema.String,
  text: Schema.optional(Schema.String),
  options: Schema.Array(Schema.String),
  multiple: Schema.Boolean,
});
export type AssistantInboxCard = typeof AssistantInboxCard.Type;

export const AssistantInboxAccountInput = Schema.Struct({ accountKey: Schema.String });
export const AssistantInboxSubscribeInput = Schema.Struct({
  ...AssistantInboxAccountInput.fields,
  afterN: Schema.optional(Sequence),
  beforeN: Schema.optional(Numbered),
});
export type AssistantInboxSubscribeInput = typeof AssistantInboxSubscribeInput.Type;

export const AssistantInboxUpdate = Schema.Struct({
  type: Schema.Literals(["snapshot", "delta"]),
  entries: Schema.Array(AssistantInboxEntry),
  cards: Schema.Array(AssistantInboxCard),
  exchange: Schema.NullOr(AssistantInboxExchange),
  error: Schema.optional(Schema.String),
  more: Schema.Boolean,
  nextAfter: Sequence,
  olderBefore: Schema.optional(Numbered),
});
export type AssistantInboxUpdate = typeof AssistantInboxUpdate.Type;

export const AssistantInboxSendInput = Schema.Struct({
  ...AssistantInboxAccountInput.fields,
  text: Schema.String,
});
export const AssistantInboxAnswerInput = Schema.Union([
  Schema.Struct({
    ...AssistantInboxAccountInput.fields,
    cardN: Numbered,
    choice: Numbered,
    text: Schema.optional(Schema.Never),
  }),
  Schema.Struct({
    ...AssistantInboxAccountInput.fields,
    cardN: Numbered,
    choice: Schema.optional(Schema.Never),
    text: Secret,
  }),
]);
export type AssistantInboxAnswerInput = typeof AssistantInboxAnswerInput.Type;

export const AssistantInboxSendResult = Schema.Struct({
  result: Schema.Literals(["accepted", "rejected", "unknown"]),
  sentN: Schema.optional(Schema.NullOr(Numbered)),
});
export const AssistantInboxCancelInput = Schema.Struct({ exchangeId: Schema.String });
export const AssistantInboxAddInput = Schema.Struct({
  id: Schema.String,
  label: Schema.optional(Schema.String),
  connectorId: Schema.optional(Schema.String),
});
export const AssistantInboxRemoveInput = Schema.Struct({
  ...AssistantInboxAccountInput.fields,
  purge: Schema.Boolean,
});
export const AssistantInboxLoginStartInput = Schema.Struct({
  ...AssistantInboxAccountInput.fields,
  method: LoginMethod,
  phone: Schema.optional(Secret),
});
export type AssistantInboxLoginStartInput = typeof AssistantInboxLoginStartInput.Type;
export const AssistantInboxLoginFinishInput = Schema.Struct({
  ...AssistantInboxAccountInput.fields,
  method: LoginMethod,
  code: Secret,
});
export type AssistantInboxLoginFinishInput = typeof AssistantInboxLoginFinishInput.Type;
export const AssistantInboxLoginStartResult = Schema.Union([
  Schema.Struct({ pending: Schema.Literal(true) }),
  Schema.Struct({ url: Secret }),
]);

export class AssistantInboxRpcError extends Schema.TaggedError<AssistantInboxRpcError>()(
  "AssistantInboxRpcError",
  { code: Schema.String },
) {}
