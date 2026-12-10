import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInteractionMode, RuntimeMode } from "./orchestration.ts";

/**
 * Message text a "view and suggest" device (a session with `orchestration:propose`) proposes for
 * a thread. A proposal is stored outside the thread's history and reaches no agent until a
 * session with `orchestration:operate` approves it; only then does the text become an ordinary
 * user message that starts a turn.
 */
export const ThreadProposalId = TrimmedNonEmptyString.pipe(Schema.brand("ThreadProposalId"));
export type ThreadProposalId = typeof ThreadProposalId.Type;

/**
 * Where a proposal came from. `device`: text a "view and suggest" device proposed. `assistant`:
 * the personal assistant answered an errand sent from a thread that is not woken automatically;
 * approving it starts the same fixed turn an automatic wake-up would, and the reply itself is
 * read by the agent through the inbox tool, never carried by the proposal.
 */
export const ThreadProposalSource = Schema.Literals(["device", "assistant"]);
export type ThreadProposalSource = typeof ThreadProposalSource.Type;

/** Names the inbox reply an assistant proposal is about; an assistant's own text is never here. */
export const ThreadProposalAssistantReference = Schema.Struct({
  accountKey: TrimmedNonEmptyString,
  exchangeId: TrimmedNonEmptyString,
  replyN: Schema.Number,
});
export type ThreadProposalAssistantReference = typeof ThreadProposalAssistantReference.Type;

/** `accepting` is the short claimed state while the approved turn is being started. */
export const ThreadProposalStatus = Schema.Literals([
  "pending",
  "accepting",
  "accepted",
  "rejected",
  "withdrawn",
]);
export type ThreadProposalStatus = typeof ThreadProposalStatus.Type;

export const ThreadProposal = Schema.Struct({
  proposalId: ThreadProposalId,
  threadId: ThreadId,
  text: Schema.String,
  /** Absent from a server that predates assistant proposals: read as `device`. */
  source: Schema.optional(ThreadProposalSource),
  /** Only on an `assistant` proposal, and only sent to a session that may operate. */
  assistant: Schema.optional(ThreadProposalAssistantReference),
  /**
   * The name written on the pairing link the proposing device joined with, or for an assistant
   * proposal the label of the assistant account.
   */
  submittedByLabel: TrimmedNonEmptyString,
  /** When the proposing device's session was issued, i.e. when it was paired. */
  submittedByPairedAt: IsoDateTime,
  submittedAt: IsoDateTime,
  status: ThreadProposalStatus,
  resolvedAt: Schema.NullOr(IsoDateTime),
  /** Whether the session reading this is the one that proposed it (shows the withdraw action). */
  mine: Schema.Boolean,
});
export type ThreadProposal = typeof ThreadProposal.Type;

export const ThreadProposalSubmitInput = Schema.Struct({
  threadId: ThreadId,
  text: Schema.String,
});
export type ThreadProposalSubmitInput = typeof ThreadProposalSubmitInput.Type;

export const ThreadProposalWithdrawInput = Schema.Struct({
  proposalId: ThreadProposalId,
});
export type ThreadProposalWithdrawInput = typeof ThreadProposalWithdrawInput.Type;

/**
 * The runtime and interaction mode are the ones the owner saw on the card. If the thread has
 * moved to another since, accepting is refused so the text never runs with other authority than
 * the one that was approved.
 */
export const ThreadProposalResolveInput = Schema.Struct({
  threadId: ThreadId,
  proposalId: ThreadProposalId,
  decision: Schema.Literals(["accept", "reject"]),
  expectedRuntimeMode: RuntimeMode,
  expectedInteractionMode: ProviderInteractionMode,
  /**
   * For an assistant card: the reply number the card showed. Approval holds only for that reply;
   * a card approved without it, or after a newer reply arrived, is refused.
   */
  expectedReplyN: Schema.optional(Schema.Number),
});
export type ThreadProposalResolveInput = typeof ThreadProposalResolveInput.Type;

export const ThreadProposalSubscribeInput = Schema.Struct({});
export type ThreadProposalSubscribeInput = typeof ThreadProposalSubscribeInput.Type;

/** First every pending proposal, then each proposal that changed, whatever its new status. */
export const ThreadProposalEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    proposals: Schema.Array(ThreadProposal),
  }),
  Schema.Struct({
    type: Schema.Literal("upserted"),
    proposal: ThreadProposal,
  }),
]);
export type ThreadProposalEvent = typeof ThreadProposalEvent.Type;

export const ThreadProposalErrorReason = Schema.Literals([
  /** The text failed `validateProposalText`; `detail` names which rule. */
  "invalid_text",
  /** The thread is missing, deleted, archived, a crew member, or in use by the assistant. */
  "thread_unavailable",
  /** This session already has the maximum number of pending proposals. */
  "pending_limit",
  /** This session has proposed too often in the last hour. */
  "rate_limit",
  "not_found",
  /** Only the session that proposed may withdraw it. */
  "not_yours",
  "already_resolved",
  "thread_mismatch",
  /** A turn is running, or the thread waits on an approval or an answer. */
  "thread_busy",
  /** The thread's runtime or interaction mode differs from what the owner saw. */
  "mode_changed",
  /** The approving session's runtime mode ceiling does not allow this thread. */
  "ceiling",
  "dispatch_failed",
  /** The device that suggested it was revoked or its session expired; the suggestion is withdrawn. */
  "submitter_revoked",
  /** The assistant's reply is gone, was already read, or its exchange ended; the card is withdrawn. */
  "assistant_unavailable",
  /** A newer assistant reply arrived than the one the approval was for; the card shows the new one. */
  "reply_changed",
  "unavailable",
]);
export type ThreadProposalErrorReason = typeof ThreadProposalErrorReason.Type;

export class ThreadProposalError extends Schema.TaggedError<ThreadProposalError>()(
  "ThreadProposalError",
  {
    reason: ThreadProposalErrorReason,
    message: TrimmedNonEmptyString,
    detail: Schema.optional(TrimmedNonEmptyString),
  },
) {}

/** The most proposals one session may have waiting, and the most it may make in an hour. */
export const THREAD_PROPOSAL_PENDING_LIMIT_PER_SESSION = 5;
export const THREAD_PROPOSAL_HOURLY_LIMIT_PER_SESSION = 20;
