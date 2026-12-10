import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentSessionAtoms } from "@t3tools/client-runtime/state/session";
import type { AuthSessionState, EnvironmentId, RuntimeMode } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/unstable/reactivity";
import { useMemo } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import {
  accessTierForSession,
  terminalUnavailableReason,
  tierMayRequestOperateOnlyData,
  type AccessTier,
} from "../components/chat/runtimeModeCeiling.logic";
import { appAtomRegistry } from "../rpc/atomRegistry";

export const environmentSession = createEnvironmentSessionAtoms(connectionAtomRuntime);

const EMPTY_PREPARED_CONNECTION_ATOM = Atom.make(Option.none()).pipe(
  Atom.withLabel("web-prepared-connection:empty"),
);

export function usePreparedConnection(environmentId: EnvironmentId | null) {
  return useAtomValue(
    environmentId === null
      ? EMPTY_PREPARED_CONNECTION_ATOM
      : environmentSession.preparedConnectionValueAtom(environmentId),
  );
}

export function readPreparedConnection(environmentId: EnvironmentId) {
  return Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );
}

/**
 * This client's authenticated session on one environment, as reported by that
 * environment's `/api/auth/session` endpoint. `data` stays populated across
 * SWR revalidations; `isPending` is only meaningful before the first resolve.
 */
export function useEnvironmentSessionState(environmentId: EnvironmentId) {
  const result = useAtomValue(environmentSession.sessionStateAtom(environmentId));
  return {
    data: Option.getOrNull(AsyncResult.value(result)),
    hasError: result._tag === "Failure",
    isPending: result.waiting,
  };
}

const NO_SESSION_STATE_ATOM = Atom.make<AuthSessionState | null>(null).pipe(
  Atom.withLabel("web-session-state:empty"),
);

/**
 * The runtime mode this client's session on an environment is limited to, or null when it has no
 * ceiling (this computer's own app, a device paired with full access) or the session is not known
 * yet. The server enforces the ceiling either way; this only keeps what the screen offers true.
 */
export function useEnvironmentRuntimeModeCeiling(
  environmentId: EnvironmentId | null,
): RuntimeMode | null {
  const session = useAtomValue(
    environmentId === null
      ? NO_SESSION_STATE_ATOM
      : environmentSession.sessionStateValueAtom(environmentId),
  );
  return session?.runtimeModeCeiling ?? null;
}

/**
 * Why this client's session on an environment may not operate terminals, or null when it may or
 * the session is not known yet. The server enforces the scope either way.
 */
export function useEnvironmentTerminalUnavailableReason(
  environmentId: EnvironmentId | null,
): string | null {
  const session = useAtomValue(
    environmentId === null
      ? NO_SESSION_STATE_ATOM
      : environmentSession.sessionStateValueAtom(environmentId),
  );
  return terminalUnavailableReason(session?.scopes);
}

/** The scopes of this client's session on an environment, or null while it is not known. */
export function useEnvironmentSessionScopes(
  environmentId: EnvironmentId | null,
): AuthSessionState["scopes"] | null {
  const session = useAtomValue(
    environmentId === null
      ? NO_SESSION_STATE_ATOM
      : environmentSession.sessionStateValueAtom(environmentId),
  );
  return session?.scopes ?? null;
}

/**
 * What this client's session on an environment may do: `view`, `suggest`, `limited` or `full`. An unknown
 * session counts as operating, so the screen does not flash read-only while it loads. The server
 * enforces the scopes either way.
 */
export function useEnvironmentAccessTier(environmentId: EnvironmentId | null): AccessTier {
  const session = useAtomValue(
    environmentId === null
      ? NO_SESSION_STATE_ATOM
      : environmentSession.sessionStateValueAtom(environmentId),
  );
  return accessTierForSession(session?.scopes, session?.runtimeModeCeiling);
}

/**
 * Whether queries and subscriptions that the server answers only to an operating session may
 * start on this environment. False while the session is loading, so a read-only device never
 * sends a request the server refuses.
 */
export function useEnvironmentMayRequestOperateOnlyData(
  environmentId: EnvironmentId | null,
): boolean {
  const tiers = useEnvironmentAccessTiers(environmentId === null ? [] : [environmentId]);
  return environmentId !== null && tierMayRequestOperateOnlyData(tiers[environmentId]);
}

/** The same tier for code outside React, such as send paths. */
export function readEnvironmentAccessTier(environmentId: EnvironmentId): AccessTier {
  const session = appAtomRegistry.get(environmentSession.sessionStateValueAtom(environmentId));
  return accessTierForSession(session?.scopes, session?.runtimeModeCeiling);
}

/**
 * The tier of each listed environment, `null` while that environment's session is still loading
 * (a failed load counts as known, so an unreachable environment never blocks the caller).
 */
export function useEnvironmentAccessTiers(
  environmentIds: ReadonlyArray<EnvironmentId>,
): Record<string, AccessTier | null> {
  const key = environmentIds.join("\n");
  const atom = useMemo(
    () =>
      Atom.make((get) => {
        const tiers: Record<string, AccessTier | null> = {};
        for (const environmentId of key === "" ? [] : (key.split("\n") as EnvironmentId[])) {
          const result = get(environmentSession.sessionStateAtom(environmentId));
          const session = Option.getOrNull(AsyncResult.value(result));
          tiers[environmentId] =
            session === null && result._tag !== "Failure"
              ? null
              : accessTierForSession(session?.scopes, session?.runtimeModeCeiling);
        }
        return tiers;
      }),
    [key],
  );
  return useAtomValue(atom);
}
