import { type ThreadProposal, type ThreadProposalEvent, WS_METHODS } from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import { Atom } from "effect/unstable/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/**
 * Proposals that are no longer waiting stay in the list so a screen can show how its own
 * proposal ended; only this many of the newest are kept, so a long session cannot grow it.
 */
export const RESOLVED_PROPOSALS_KEPT = 20;

export type ThreadProposalsState = ReadonlyArray<ThreadProposal>;

const isWaiting = (proposal: ThreadProposal) =>
  proposal.status === "pending" || proposal.status === "accepting";

function trimResolved(proposals: ReadonlyArray<ThreadProposal>): ThreadProposalsState {
  const resolved = proposals.filter((proposal) => !isWaiting(proposal));
  if (resolved.length <= RESOLVED_PROPOSALS_KEPT) return proposals;
  const keep = new Set(
    [...resolved]
      .sort((left, right) =>
        (right.resolvedAt ?? right.submittedAt).localeCompare(left.resolvedAt ?? left.submittedAt),
      )
      .slice(0, RESOLVED_PROPOSALS_KEPT)
      .map((proposal) => proposal.proposalId),
  );
  return proposals.filter((proposal) => isWaiting(proposal) || keep.has(proposal.proposalId));
}

/**
 * Folds the proposal stream into the current list: a snapshot replaces everything (it is every
 * waiting proposal), an upsert replaces or adds the one proposal with that id. An upsert before
 * any snapshot is kept; the snapshot that follows replaces it.
 */
export function applyThreadProposalEvent(
  current: ThreadProposalsState | null,
  event: ThreadProposalEvent,
): ThreadProposalsState {
  if (event.type === "snapshot") return event.proposals;
  const existing = current ?? [];
  const index = existing.findIndex((proposal) => proposal.proposalId === event.proposal.proposalId);
  const next =
    index === -1
      ? [...existing, event.proposal]
      : existing.map((proposal, position) => (position === index ? event.proposal : proposal));
  return trimResolved(next);
}

export function createThreadProposalEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** Every waiting proposal of one environment, then each change, folded into one list. */
    live: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:thread-proposals:live",
      tag: WS_METHODS.subscribeThreadProposals,
      idleTtlMs: 0,
      transform: (stream) =>
        stream.pipe(Stream.scan(null as ThreadProposalsState | null, applyThreadProposalEvent)),
    }),
    submit: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:thread-proposals:submit",
      tag: WS_METHODS.threadProposalSubmit,
    }),
    withdraw: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:thread-proposals:withdraw",
      tag: WS_METHODS.threadProposalWithdraw,
    }),
    resolve: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:thread-proposals:resolve",
      tag: WS_METHODS.threadProposalResolve,
    }),
  };
}
