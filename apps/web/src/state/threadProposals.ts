import { useAtomValue } from "@effect/atom-react";
import { createThreadProposalEnvironmentAtoms } from "@t3tools/client-runtime/state/threadProposals";
import type { EnvironmentId, ThreadProposal } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/unstable/reactivity";

import { canSubscribeToProposals } from "../components/chat/threadProposals.logic";
import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentSessionScopes } from "./session";

export const threadProposalEnvironment =
  createThreadProposalEnvironmentAtoms(connectionAtomRuntime);

const NO_PROPOSALS_ATOM = Atom.make(AsyncResult.initial<null, never>(false)).pipe(
  Atom.withLabel("web-thread-proposals:empty"),
);

/**
 * The proposals of one environment as the server last reported them, or null while the list has
 * not loaded (or this session cannot read it). Waiting proposals arrive for every session that
 * can read; whether to act on them is the caller's tier decision.
 */
export function useEnvironmentThreadProposals(
  environmentId: EnvironmentId | null,
): ReadonlyArray<ThreadProposal> | null {
  const scopes = useEnvironmentSessionScopes(environmentId);
  const result = useAtomValue(
    environmentId !== null && canSubscribeToProposals(scopes)
      ? threadProposalEnvironment.live({ environmentId, input: {} })
      : NO_PROPOSALS_ATOM,
  );
  return Option.getOrNull(AsyncResult.value(result));
}
