import { CommandId, MessageId, type ThreadProposalId } from "@t3tools/contracts";

/**
 * Identity of the turn start that approving a "view and suggest" proposal dispatches. The message
 * id is fixed per proposal, so a second start for the same proposal finds its message already in
 * the thread; the command id carries a fresh attempt id, because the engine refuses a command id
 * it once rejected for good and a proposal that met a busy thread must be approvable later.
 *
 * The namespace is reserved: only the server's approval path may use it, and the decider holds
 * every command in it to the checks below.
 */
export const PROPOSAL_ID_PREFIX = "proposal:";

export const proposalMessageId = (proposalId: ThreadProposalId): MessageId =>
  MessageId.make(`${PROPOSAL_ID_PREFIX}${proposalId}`);

export const proposalCommandId = (proposalId: ThreadProposalId, attemptId: string): CommandId =>
  CommandId.make(`${PROPOSAL_ID_PREFIX}${proposalId}:${attemptId}`);

/** Shown when the thread already holds this proposal's message. */
export const PROPOSAL_ALREADY_STARTED_DETAIL = "This suggestion already started a turn.";
/** Shown when the thread's access or interaction mode is not the one the owner approved. */
export const PROPOSAL_MODE_CHANGED_DETAIL =
  "The thread's access or interaction mode changed before the suggestion started.";

/** True when a client-supplied command carries a command or message id in the reserved namespace. */
export const usesProposalNamespace = (command: object): boolean => {
  const fields = command as {
    readonly commandId?: unknown;
    readonly messageId?: unknown;
    readonly message?: { readonly messageId?: unknown } | null;
  };
  return [fields.commandId, fields.messageId, fields.message?.messageId].some(
    (id) => typeof id === "string" && id.startsWith(PROPOSAL_ID_PREFIX),
  );
};
