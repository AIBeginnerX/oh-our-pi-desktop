import type { ThreadId, TurnId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { ProjectionTurnRepository } from "../persistence/Services/ProjectionTurns.ts";
import { ASSISTANT_ROOM_MESSAGE_PREFIX } from "../assistantRoom/identity.ts";
import { ASSISTANT_WAKE_MESSAGE_PREFIX } from "./wakeIdentity.ts";

/**
 * Whether a turn began from text an external assistant produced (an assistant
 * room turn or an automatic wake-up) rather than from a person. Agent tools that
 * could relay that text onward (new errands, messages to other threads, crew
 * tasks) refuse such turns; this is the single place that decides it.
 */
export const startedByExternalText = (pendingMessageId: string | null | undefined) =>
  pendingMessageId != null &&
  (pendingMessageId.startsWith(ASSISTANT_ROOM_MESSAGE_PREFIX) ||
    pendingMessageId.startsWith(ASSISTANT_WAKE_MESSAGE_PREFIX));

/** The same for the turn a tool is called from. False when it cannot be told: ordinary turns pass. */
export const callingTurnStartedByExternalText = (
  snapshots: Pick<ProjectionSnapshotQuery["Service"], "getThreadShellById">,
  turns: Pick<ProjectionTurnRepository["Service"], "getByTurnId">,
  threadId: ThreadId,
) =>
  Effect.gen(function* () {
    const shell = yield* snapshots.getThreadShellById(threadId);
    if (Option.isNone(shell)) return false;
    const turnId = shell.value.session?.activeTurnId ?? shell.value.latestTurn?.turnId;
    return turnId == null ? false : yield* turnStartedByExternalText(turns, threadId, turnId);
  });

/**
 * Whether this turn began from external assistant text. An automatic follow-up turn (usage-limit
 * resume, goal or plan continuation, PR auto-fix) is not itself such a turn, so each asks this of
 * the turn it would follow and stays out of the way: a person continues that work.
 */
export const turnStartedByExternalText = (
  turns: Pick<ProjectionTurnRepository["Service"], "getByTurnId">,
  threadId: ThreadId,
  turnId: TurnId,
) =>
  turns
    .getByTurnId({ threadId, turnId })
    .pipe(
      Effect.map(
        (turn) => Option.isSome(turn) && startedByExternalText(turn.value.pendingMessageId),
      ),
    );
