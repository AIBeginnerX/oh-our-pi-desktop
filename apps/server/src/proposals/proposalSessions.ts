import { AuthSessionId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as SessionStore from "../auth/SessionStore.ts";
import * as ThreadProposals from "../persistence/ThreadProposals.ts";

/**
 * A "view and suggest" device that is revoked or expires takes its waiting suggestions with it:
 * they become `withdrawn`, so no owner approves a suggestion from a device they cut off.
 * Approval and the proposal snapshot also ask whether the session is live, so these two sweeps
 * only make the withdrawal visible and durable.
 */

/** Withdraws the waiting suggestions of every session that is no longer live. */
export const withdrawProposalsOfDeadSessions = Effect.gen(function* () {
  const proposals = yield* Effect.serviceOption(ThreadProposals.ThreadProposals);
  const sessions = yield* Effect.serviceOption(SessionStore.SessionStore);
  if (Option.isNone(proposals) || Option.isNone(sessions)) return;
  // An assistant card names no session; its stand-in id would read as a dead one.
  const waiting = (yield* proposals.value.listPending).filter(
    (record) => record.source === "device",
  );
  for (const sessionId of new Set(waiting.map((record) => record.submittedBySessionId))) {
    const live = yield* sessions.value
      .isLive(AuthSessionId.make(sessionId))
      .pipe(Effect.orElseSucceed(() => false));
    if (!live) yield* proposals.value.withdrawForSession(sessionId);
  }
});

/** Runs until interrupted: withdraws a session's waiting suggestions the moment it is revoked. */
export const watchRevokedSessions = Effect.gen(function* () {
  const proposals = yield* Effect.serviceOption(ThreadProposals.ThreadProposals);
  const sessions = yield* Effect.serviceOption(SessionStore.SessionStore);
  if (Option.isNone(proposals) || Option.isNone(sessions)) return;
  yield* sessions.value.streamChanges.pipe(
    Stream.runForEach((change) =>
      change.type === "clientRemoved"
        ? proposals.value.withdrawForSession(change.sessionId).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("failed to withdraw suggestions of a revoked session", {
                sessionId: change.sessionId,
                cause,
              }),
            ),
          )
        : Effect.void,
    ),
  );
});
