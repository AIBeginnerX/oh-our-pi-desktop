import type {
  EnvironmentId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
  ThreadProposal,
} from "@t3tools/contracts";
import { memo, useState } from "react";

import { useT } from "../../i18n";
import { useEnvironmentAccessTier } from "../../state/session";
import {
  threadProposalEnvironment,
  useEnvironmentThreadProposals,
} from "../../state/threadProposals";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { runtimeModeConfig } from "./runtimeModeConfig";
import { tierCanOperate } from "./runtimeModeCeiling.logic";
import {
  mixedAlphabetWords,
  proposalBusyNote,
  proposalCardCopy,
  proposalFailureMessage,
  proposalResolveInput,
  waitingProposalsForThread,
} from "./threadProposals.logic";

interface ThreadProposalCardsProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The thread's own modes as this screen shows them; sent with a decision. */
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly isWorking: boolean;
  readonly pendingApprovalCount: number;
  readonly pendingUserInputCount: number;
  /** Puts the suggestion's text in the composer for "Edit and send"; false if it could not. */
  readonly onEditAndSend: (text: string) => boolean;
  /** Opens the assistant inbox panel, where an assistant reply is read; absent when it is off. */
  readonly onOpenInbox?: (() => void) | undefined;
}

const formatTime = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
};

const formatDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString();
};

/**
 * Suggestions that other devices made for this thread, for a session that can approve them.
 *
 * They sit above the timeline, apart from the agent's own tool approvals in the composer, in a
 * different look, with different words ("Approve suggestion") and no keyboard shortcut: pressing
 * the one must never be able to answer the other. The text is shown whole and as plain text.
 *
 * A card for the assistant's reply carries no text: the reply stays in the inbox, so the card
 * points there and never renders what the assistant wrote.
 */
export const ThreadProposalCards = memo(function ThreadProposalCards(
  props: ThreadProposalCardsProps,
) {
  const tier = useEnvironmentAccessTier(props.environmentId);
  const proposals = useEnvironmentThreadProposals(props.environmentId);
  if (!tierCanOperate(tier)) return null;
  const waiting = waitingProposalsForThread(proposals, props.threadId);
  if (waiting.length === 0) return null;
  return <WaitingProposals {...props} waiting={waiting} />;
});

function WaitingProposals({
  environmentId,
  runtimeMode,
  interactionMode,
  isWorking,
  pendingApprovalCount,
  pendingUserInputCount,
  onEditAndSend,
  onOpenInbox,
  waiting,
}: ThreadProposalCardsProps & { readonly waiting: ReadonlyArray<ThreadProposal> }) {
  const t = useT();
  const resolve = useAtomCommand(threadProposalEnvironment.resolve, {
    reportFailure: false,
    reportDefect: false,
  });
  // One decision at a time, across every card: while one is on its way the others wait.
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  // Cards decided from this screen leave at once, before the server's update arrives.
  const [decided, setDecided] = useState<ReadonlySet<string>>(() => new Set());
  const busyNote = proposalBusyNote({ isWorking, pendingApprovalCount, pendingUserInputCount });
  const visible = waiting.filter((proposal) => !decided.has(proposal.proposalId));
  if (visible.length === 0) return null;

  async function decide(proposal: ThreadProposal, decision: "accept" | "reject") {
    setBusyProposalId(proposal.proposalId);
    const result = await resolve({
      environmentId,
      input: proposalResolveInput(proposal, { runtimeMode, interactionMode }, decision),
    });
    setBusyProposalId(null);
    if (result._tag === "Success") {
      setDecided((current) => new Set(current).add(proposal.proposalId));
      return true;
    }
    toastManager.add({
      type: "error",
      title: t(
        decision === "accept"
          ? "Could not approve the suggestion"
          : "Could not reject the suggestion",
      ),
      description: t(proposalFailureMessage(result.cause, "The request failed.")),
    });
    return false;
  }

  return (
    <section
      aria-label={t("Suggestions from other devices")}
      className="flex max-h-[45vh] shrink-0 flex-col gap-2 overflow-y-auto border-b border-border bg-background px-(--workspace-gutter-start) py-2 pe-(--workspace-gutter-end)"
    >
      {visible.map((proposal) => {
        const copy = proposalCardCopy(proposal);
        const mixedWords = copy.showsText ? mixedAlphabetWords(proposal.text) : [];
        const starting = proposal.status === "accepting";
        const disabled = busyProposalId !== null || starting;
        return (
          <article
            key={proposal.proposalId}
            className="mx-auto w-full max-w-(--chat-max-width) shrink-0 rounded-xl border-2 border-dashed border-info/50 bg-info/4 p-3"
          >
            <header className="space-y-0.5">
              <h2 className="text-sm font-semibold text-foreground">
                {t(copy.title, copy.values)}
              </h2>
              <p className="text-xs text-muted-foreground">{t(copy.description)}</p>
              <p className="text-xs text-foreground">
                {copy.showsText
                  ? t("{device}, paired on {pairedAt}. Sent {sentAt}.", {
                      device: proposal.submittedByLabel,
                      pairedAt: formatDate(proposal.submittedByPairedAt),
                      sentAt: formatTime(proposal.submittedAt),
                    })
                  : t("Waiting since {sentAt}.", { sentAt: formatTime(proposal.submittedAt) })}
              </p>
            </header>
            {copy.showsText ? (
              <div
                // Plain text, never markdown, shown in full: this is exactly what the agent receives.
                tabIndex={0}
                role="region"
                aria-label={t("Text of the suggestion")}
                className="mt-2 max-h-40 overflow-y-auto rounded-md border border-border bg-card p-2 text-sm break-words whitespace-pre-wrap text-foreground"
              >
                {proposal.text}
              </div>
            ) : null}
            {mixedWords.length > 0 ? (
              <Alert variant="warning" className="mt-2">
                <AlertTitle>{t("Mixed alphabets in one word")}</AlertTitle>
                <AlertDescription>
                  {t(
                    "These words mix letters from different alphabets, which can make a word look like another one:",
                  )}{" "}
                  {mixedWords.join(", ")}
                </AlertDescription>
              </Alert>
            ) : null}
            {busyNote !== null ? (
              <p className="mt-2 text-xs text-muted-foreground">{t(busyNote)}</p>
            ) : null}
            <footer className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="default"
                disabled={disabled}
                onClick={() => void decide(proposal, "accept")}
              >
                {t(copy.approveLabel)}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => void decide(proposal, "reject")}
              >
                {t("Reject")}
              </Button>
              {copy.pointsToInbox && onOpenInbox !== undefined ? (
                <Button size="xs" variant="outline" onClick={onOpenInbox}>
                  {t("View in inbox")}
                </Button>
              ) : null}
              {copy.allowsEditAndSend ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => {
                    // The text goes to the composer first, so a failed rejection loses nothing, and
                    // a composer that cannot take it leaves the suggestion where it is.
                    if (onEditAndSend(proposal.text)) void decide(proposal, "reject");
                    else
                      toastManager.add({
                        type: "error",
                        title: t("Could not copy the suggestion to the composer"),
                      });
                  }}
                >
                  {t("Edit and send")}
                </Button>
              ) : null}
              <span
                className={
                  runtimeMode === "full-access"
                    ? "text-xs font-medium text-warning-foreground"
                    : "text-xs text-muted-foreground"
                }
              >
                {starting
                  ? t("Starting…")
                  : t("Runs in this thread's mode: {mode}", {
                      mode: t(runtimeModeConfig[runtimeMode].label),
                    })}
              </span>
            </footer>
          </article>
        );
      })}
    </section>
  );
}
