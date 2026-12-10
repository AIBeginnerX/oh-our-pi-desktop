import type {
  EnvironmentId,
  ScopedThreadRef,
  ThreadId,
  ThreadProposalId,
} from "@t3tools/contracts";
import { normalizeProposalText } from "@t3tools/shared/proposalText";
import { useMemo, useState } from "react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useT } from "../../i18n";
import {
  threadProposalEnvironment,
  useEnvironmentThreadProposals,
} from "../../state/threadProposals";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { SUGGEST_NEW_THREAD_MESSAGE } from "./runtimeModeCeiling.logic";
import {
  checkProposalDraft,
  ownProposalsForThread,
  proposalFailureMessage,
} from "./threadProposals.logic";

interface ProposalComposerProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  /** A suggestion needs a thread the server already has; a local draft cannot take one. */
  readonly isServerThread: boolean;
}

const STATUS_LABELS = {
  pending: "Waiting for approval on the computer",
  accepting: "Approved, the agent is starting",
  accepted: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
} as const;

/**
 * The input of a device that can only suggest. It is a plain text box on purpose: no attachments,
 * models, modes, mentions or commands, because the server takes text only and what the person
 * types is exactly what the computer's owner will read and approve.
 */
export function ProposalComposer({
  environmentId,
  threadId,
  composerDraftTarget,
  isServerThread,
}: ProposalComposerProps) {
  const t = useT();
  const text = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.prompt ?? "",
  );
  const setPrompt = useComposerDraftStore((store) => store.setPrompt);
  const proposals = useEnvironmentThreadProposals(environmentId);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = useAtomCommand(threadProposalEnvironment.submit, {
    reportFailure: false,
    reportDefect: false,
  });
  const withdraw = useAtomCommand(threadProposalEnvironment.withdraw, {
    reportFailure: false,
    reportDefect: false,
  });
  const own = useMemo(
    () => ownProposalsForThread(proposals, threadId, dismissed),
    [dismissed, proposals, threadId],
  );
  const check = checkProposalDraft(text);
  const canSend = isServerThread && check.canSend && !sending;
  const shownError = isServerThread ? (error ?? check.message) : SUGGEST_NEW_THREAD_MESSAGE;

  async function send() {
    if (!canSend) return;
    setSending(true);
    setError(null);
    // The server stores, and validation judges, the text without its trailing blanks.
    const result = await submit({
      environmentId,
      input: { threadId, text: normalizeProposalText(text) },
    });
    setSending(false);
    if (result._tag === "Success") {
      setPrompt(composerDraftTarget, "");
    } else {
      setError(proposalFailureMessage(result.cause, "Could not send the suggestion."));
    }
  }

  async function withdrawProposal(proposalId: ThreadProposalId) {
    const result = await withdraw({ environmentId, input: { proposalId } });
    if (result._tag !== "Success") {
      toastManager.add({
        type: "error",
        title: t("Could not withdraw the suggestion"),
        description: t(proposalFailureMessage(result.cause, "The request failed.")),
      });
    }
  }

  return (
    <div className="rounded-2xl border border-border bg-card p-2 shadow-xs/5">
      {own.length > 0 ? (
        <ul className="mb-2 space-y-1.5" aria-label={t("Your suggestions")}>
          {own.map((proposal) => {
            const waiting = proposal.status === "pending";
            return (
              <li
                key={proposal.proposalId}
                className="flex items-start gap-2 rounded-lg bg-muted/40 px-2 py-1.5 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <p role="status" className="font-medium text-foreground">
                    {t(STATUS_LABELS[proposal.status])}
                  </p>
                  <p className="line-clamp-3 break-words whitespace-pre-wrap text-muted-foreground">
                    {proposal.text}
                  </p>
                </div>
                {waiting ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void withdrawProposal(proposal.proposalId)}
                  >
                    {t("Withdraw")}
                  </Button>
                ) : proposal.status === "accepting" ? null : (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() =>
                      setDismissed((current) => new Set(current).add(proposal.proposalId))
                    }
                  >
                    {t("Dismiss")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      <Textarea
        value={text}
        disabled={!isServerThread}
        aria-label={t("Suggest a message")}
        aria-invalid={shownError !== null}
        placeholder={t("Suggest a message. It runs only after it is approved on the computer.")}
        onChange={(event) => {
          setError(null);
          setPrompt(composerDraftTarget, event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void send();
          }
        }}
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <p
          role={shownError === null ? undefined : "alert"}
          className={
            shownError === null
              ? "text-xs text-muted-foreground"
              : "text-xs text-destructive-foreground"
          }
        >
          {t(
            shownError ??
              "The suggestion waits on the computer. Nothing runs until someone there approves it.",
          )}
        </p>
        {/* The default variant only fades to 64% when disabled, which is still clearly blue. */}
        <Button
          size="sm"
          variant={canSend ? "default" : "secondary"}
          disabled={!canSend}
          onClick={() => void send()}
        >
          {t("Send suggestion")}
        </Button>
      </div>
    </div>
  );
}
