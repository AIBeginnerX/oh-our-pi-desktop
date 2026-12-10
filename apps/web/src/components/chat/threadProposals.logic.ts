import {
  AuthOrchestrationReadScope,
  THREAD_PROPOSAL_HOURLY_LIMIT_PER_SESSION,
  THREAD_PROPOSAL_PENDING_LIMIT_PER_SESSION,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadId,
  type ThreadProposal,
  type ThreadProposalError,
  type ThreadProposalResolveInput,
} from "@t3tools/contracts";
import {
  PROPOSAL_TEXT_MAX_LENGTH,
  validateProposalText,
  type ProposalTextRejection,
} from "@t3tools/shared/proposalText";

import {
  runtimeModeCeilingCauseMessage,
  tierCanOperate,
  type AccessTier,
} from "./runtimeModeCeiling.logic";

/*
 * Every message here is English source text; screens pass it through `t()` (the interface
 * catalog is keyed by it), so this file stays pure and testable.
 */

/** The session may subscribe to proposals: reading is the only scope that takes. */
export function canSubscribeToProposals(scopes: ReadonlyArray<string> | null | undefined): boolean {
  return Boolean(scopes?.includes(AuthOrchestrationReadScope));
}

const MAX_LENGTH_LABEL = PROPOSAL_TEXT_MAX_LENGTH.toLocaleString("en-US");

const TEXT_REJECTION_MESSAGES: Record<ProposalTextRejection, string> = {
  empty: "Write a message to suggest.",
  "too-long": `A suggestion can be at most ${MAX_LENGTH_LABEL} characters.`,
  "control-character": "The text contains a control character.",
  "format-character": "The text contains an invisible character.",
  "private-use-character": "The text contains a character that has no visible form.",
  "unpaired-surrogate": "The text contains a broken character.",
  "variation-selector":
    "The text contains an emoji variation selector, so some emoji can't be used.",
  "line-separator": "The text contains a line separator other than a normal line break.",
  "unusual-space": "The text contains a special space. Use a normal space.",
  "invisible-character": "The text contains an invisible character.",
  "combining-stack": "The text stacks too many combining marks on one character.",
  "command-prefix":
    "No line can start with / or !, and the text can't start with a currency symbol such as $.",
  "unassigned-character": "The text contains a character that can't be shown.",
  "default-ignorable-character": "The text contains a character that is not drawn.",
  "excess-newlines": "The text has more than one blank line in a row.",
  "excess-whitespace": "The text has a long run of spaces or tabs.",
  "skill-mention": "A suggestion can't contain a skill mention such as $name.",
  "file-mention": "A suggestion can't contain a file mention such as @path.",
  "context-reference":
    "A suggestion can't contain an attached-context reference such as t3-context:// or <t3_context>.",
};

/** What the person should be told about a rejection, as English source text. */
export function proposalTextRejectionMessage(reason: ProposalTextRejection): string {
  return TEXT_REJECTION_MESSAGES[reason];
}

export interface ProposalDraftCheck {
  readonly canSend: boolean;
  /** Why the draft cannot be sent, or null: an empty draft is not an error, just not sendable. */
  readonly message: string | null;
}

/** Checks a draft with the same function the server uses, so a refusal is explained before it. */
export function checkProposalDraft(text: string): ProposalDraftCheck {
  const result = validateProposalText(text);
  if (result.ok) return { canSend: true, message: null };
  return {
    canSend: false,
    message: result.reason === "empty" ? null : proposalTextRejectionMessage(result.reason),
  };
}

const isTextRejection = (value: unknown): value is ProposalTextRejection =>
  typeof value === "string" && Object.hasOwn(TEXT_REJECTION_MESSAGES, value);

/** What a refusal from the server means for the person, as English source text. */
export function proposalErrorMessage(
  error: Pick<ThreadProposalError, "reason" | "message" | "detail">,
): string {
  switch (error.reason) {
    case "invalid_text":
      return isTextRejection(error.detail)
        ? proposalTextRejectionMessage(error.detail)
        : "The server does not accept this text.";
    case "thread_unavailable":
      return "This thread can't take suggestions. It may be archived or deleted.";
    case "pending_limit":
      return `${THREAD_PROPOSAL_PENDING_LIMIT_PER_SESSION} suggestions from this device are already waiting. Wait for a decision or withdraw one.`;
    case "rate_limit":
      return `This device has already made ${THREAD_PROPOSAL_HOURLY_LIMIT_PER_SESSION} suggestions in the last hour. Try again later.`;
    case "not_found":
      return "This suggestion no longer exists.";
    case "not_yours":
      return "Only the device that made a suggestion can withdraw it.";
    case "already_resolved":
      return "This suggestion was already handled.";
    case "thread_mismatch":
      return "This suggestion belongs to another thread.";
    case "thread_busy":
      return "The agent is working. Try again once it has finished.";
    case "mode_changed":
      return "The thread's mode changed since you looked. Read the suggestion again before approving.";
    case "ceiling":
      return "This session is limited and can't approve a suggestion for a thread in this mode.";
    case "dispatch_failed":
      return "The agent could not start from this suggestion. Check the thread and try again.";
    case "submitter_revoked":
      return "The device that made this suggestion was revoked, so the suggestion was withdrawn.";
    case "assistant_unavailable":
      return "The assistant's reply is no longer waiting. It may already have been read, or the errand ended.";
    case "reply_changed":
      return "A newer reply arrived. Check the assistant inbox again, then approve.";
    case "unavailable":
      return "Suggestions are unavailable right now. Try again in a moment.";
  }
}

const isThreadProposalError = (
  error: unknown,
): error is Pick<ThreadProposalError, "reason" | "message" | "detail"> =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  error._tag === "ThreadProposalError" &&
  "reason" in error;

/**
 * The message for a failed proposal request: the server's refusal in plain words, else a limited
 * device's own message, else `fallback`.
 */
export function proposalFailureMessage(
  cause: { readonly reasons: ReadonlyArray<unknown> },
  fallback: string,
): string {
  for (const reason of cause.reasons) {
    const error = (reason as { readonly error?: unknown }).error;
    if (isThreadProposalError(error)) return proposalErrorMessage(error);
  }
  return runtimeModeCeilingCauseMessage(cause) ?? fallback;
}

/* Mixed alphabets ------------------------------------------------------------------------- */

// Alphabets whose letters look alike across scripts (a Cyrillic "а" for a Latin "a"). Han, kana
// and Hangul are left out: they mix with Latin letters in ordinary text ("GPT로", "iPhone을").
const LOOKALIKE_ALPHABETS: ReadonlyArray<RegExp> = [
  /\p{Script=Latin}/u,
  /\p{Script=Cyrillic}/u,
  /\p{Script=Greek}/u,
  /\p{Script=Armenian}/u,
  /\p{Script=Georgian}/u,
  /\p{Script=Cherokee}/u,
  /\p{Script=Coptic}/u,
];

const MIXED_WORD_DISPLAY_LENGTH = 40;
const MIXED_WORDS_REPORTED = 5;

/**
 * The words (space-separated tokens) that mix letters of two lookalike alphabets, such as a word
 * written with a Latin and a Cyrillic letter. Digits, punctuation and Korean, Chinese and
 * Japanese text do not count, so an ordinary sentence in any of them is not reported.
 */
export function mixedAlphabetWords(text: string): string[] {
  const words: string[] = [];
  for (const token of text.split(/\s+/u)) {
    if (token === "" || words.includes(token)) continue;
    let alphabets = 0;
    for (const alphabet of LOOKALIKE_ALPHABETS) {
      if (alphabet.test(token)) alphabets += 1;
      if (alphabets > 1) break;
    }
    if (alphabets > 1) words.push(token);
  }
  return words
    .slice(0, MIXED_WORDS_REPORTED)
    .map((word) =>
      word.length > MIXED_WORD_DISPLAY_LENGTH
        ? `${word.slice(0, MIXED_WORD_DISPLAY_LENGTH)}…`
        : word,
    );
}

/* What a card says ------------------------------------------------------------------------ */

/** A card for the assistant's reply, as opposed to text a remote device wrote. */
export const isAssistantProposal = (proposal: Pick<ThreadProposal, "source">): boolean =>
  proposal.source === "assistant";

export interface ProposalCardCopy {
  /** English source text for `t()`, with `{account}` or `{device}` filled from `values`. */
  readonly title: string;
  readonly description: string;
  readonly approveLabel: string;
  readonly values: { readonly account: string };
  /** The suggestion's own text is shown, whole and as plain text. */
  readonly showsText: boolean;
  /** "Edit and send" copies the text to the composer; an assistant card has no text to copy. */
  readonly allowsEditAndSend: boolean;
  /** The reply is read in the inbox panel, not on the card. */
  readonly pointsToInbox: boolean;
}

/**
 * The words and actions of a card by where it came from. An assistant card never shows the
 * assistant's text: that lives in the inbox, and is shown there as plain text.
 */
export function proposalCardCopy(
  proposal: Pick<ThreadProposal, "source" | "submittedByLabel">,
): ProposalCardCopy {
  const values = { account: proposal.submittedByLabel };
  if (isAssistantProposal(proposal)) {
    return {
      title: "Assistant reply: {account}",
      description:
        "If you approve, the agent reads this reply and continues the work with this thread's permissions. The agent reads only the replies that have arrived so far; a later reply needs your approval again. The reply is not shown here.",
      approveLabel: "Approve reply",
      values,
      showsText: false,
      allowsEditAndSend: false,
      pointsToInbox: true,
    };
  }
  return {
    title: "Suggestion from another device",
    description:
      "This text was written on a remote device, not by you. If you approve it, the agent will act on it as if you had typed it here.",
    approveLabel: "Approve suggestion",
    values,
    showsText: true,
    allowsEditAndSend: true,
    pointsToInbox: false,
  };
}

/* Which proposals a screen shows --------------------------------------------------------- */

const isWaiting = (proposal: ThreadProposal) =>
  proposal.status === "pending" || proposal.status === "accepting";

const bySubmittedAt = (left: ThreadProposal, right: ThreadProposal) =>
  left.submittedAt.localeCompare(right.submittedAt);

/** The proposals of one thread that still wait for a decision, oldest first. */
export function waitingProposalsForThread(
  proposals: ReadonlyArray<ThreadProposal> | null,
  threadId: ThreadId,
): ThreadProposal[] {
  return (proposals ?? [])
    .filter((proposal) => proposal.threadId === threadId && isWaiting(proposal))
    .toSorted(bySubmittedAt);
}

/** Resolved proposals of this device that stay in view until dismissed. */
const OWN_RESOLVED_SHOWN = 3;

/**
 * This device's own proposals for a thread: those still waiting, and the newest few that were
 * decided (a withdrawn one is gone, the person did that). Other devices' proposals are never
 * shown here, whatever the server sent.
 */
export function ownProposalsForThread(
  proposals: ReadonlyArray<ThreadProposal> | null,
  threadId: ThreadId,
  dismissed: ReadonlySet<string>,
): ThreadProposal[] {
  const own = (proposals ?? [])
    .filter(
      (proposal) =>
        proposal.mine &&
        proposal.threadId === threadId &&
        proposal.status !== "withdrawn" &&
        !dismissed.has(proposal.proposalId),
    )
    .toSorted(bySubmittedAt);
  const waiting = own.filter(isWaiting);
  const decided = own.filter((proposal) => !isWaiting(proposal)).slice(-OWN_RESOLVED_SHOWN);
  return [...decided, ...waiting];
}

/** Threads with a proposal waiting for a decision: only a session that can approve counts them. */
export function threadHasWaitingProposal(
  proposals: ReadonlyArray<ThreadProposal> | null,
  threadId: ThreadId,
  tier: AccessTier,
): boolean {
  return (
    tierCanOperate(tier) &&
    (proposals ?? []).some((proposal) => proposal.threadId === threadId && isWaiting(proposal))
  );
}

/* Owner's decisions ----------------------------------------------------------------------- */

/**
 * The resolve request for the card on screen. The modes sent are the thread's own as this screen
 * shows them, so the server refuses (`mode_changed`) if the thread moved to another meanwhile.
 */
export function proposalResolveInput(
  proposal: Pick<ThreadProposal, "proposalId" | "threadId" | "assistant">,
  thread: {
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
  },
  decision: ThreadProposalResolveInput["decision"],
): ThreadProposalResolveInput {
  return {
    threadId: proposal.threadId,
    proposalId: proposal.proposalId,
    decision,
    expectedRuntimeMode: thread.runtimeMode,
    expectedInteractionMode: thread.interactionMode,
    // An assistant card is approved for the reply it showed, not for whatever arrives later.
    ...(proposal.assistant === undefined ? {} : { expectedReplyN: proposal.assistant.replyN }),
  };
}

/** A note for the card while the agent cannot take the suggestion yet, else null. */
export function proposalBusyNote(thread: {
  readonly isWorking: boolean;
  readonly pendingApprovalCount: number;
  readonly pendingUserInputCount: number;
}): string | null {
  return thread.isWorking || thread.pendingApprovalCount > 0 || thread.pendingUserInputCount > 0
    ? "The agent is working or waiting on you. Approve this once it is idle."
    : null;
}

/* Alerts ---------------------------------------------------------------------------------- */

/**
 * Which waiting proposals are new since `seen`, and the ids seen now. `proposals` null means the
 * list has not loaded: nothing is alerted and nothing is remembered, so the proposals already
 * waiting when it loads count as seen rather than new. A session that cannot approve gets no alerts.
 */
export function newProposalAlerts(
  seen: ReadonlySet<string> | null,
  proposals: ReadonlyArray<ThreadProposal> | null,
  tier: AccessTier,
): { readonly alerts: ThreadProposal[]; readonly seen: ReadonlySet<string> | null } {
  if (!tierCanOperate(tier)) return { alerts: [], seen: null };
  if (proposals === null) return { alerts: [], seen };
  const waiting = proposals.filter((proposal) => proposal.status === "pending");
  const nextSeen = new Set(waiting.map((proposal) => proposal.proposalId));
  if (seen === null) return { alerts: [], seen: nextSeen };
  return { alerts: waiting.filter((proposal) => !seen.has(proposal.proposalId)), seen: nextSeen };
}

/**
 * What an alert says. The proposal's text is never part of it: a notification is read over a
 * shoulder or on a lock screen, and the text is what a stranger's device wrote.
 */
export function proposalAlertCopy(proposal: Pick<ThreadProposal, "submittedByLabel" | "source">): {
  readonly title: string;
  readonly description: string;
  readonly values: { readonly device: string };
} {
  return {
    title: isAssistantProposal(proposal) ? "Assistant reply waiting" : "Suggestion received",
    description: "From {device}",
    values: { device: proposal.submittedByLabel },
  };
}
