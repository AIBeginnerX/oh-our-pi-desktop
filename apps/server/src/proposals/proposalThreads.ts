import {
  ThreadProposalError,
  type OrchestrationThread,
  type OrchestrationThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import { isCrewThreadTitle } from "@t3tools/shared/crew";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  hasQueuedTurnStartForThread,
  isThreadRunning,
  openRequests,
} from "../orchestration/decider.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { ProjectionTurnRepositoryShape } from "../persistence/Services/ProjectionTurns.ts";

/**
 * Which threads may receive a proposal, and when one may be approved. Both reuse the rules the
 * MCP `oop_thread_send` tool already applies to a message from outside the app, so a suggestion
 * from a paired device reaches exactly the threads and moments an outside agent's message would.
 */

export interface ProposalThreadReaders {
  readonly projectionSnapshotQuery: Pick<
    ProjectionSnapshotQueryShape,
    "getThreadShellById" | "getThreadDetailSnapshot"
  >;
  readonly turns: Pick<ProjectionTurnRepositoryShape, "getPendingTurnStartByThreadId">;
  readonly sql: SqlClient.SqlClient;
}

export interface ProposalThread {
  readonly shell: OrchestrationThreadShell;
  readonly thread: OrchestrationThread;
}

const unavailable = (message: string) =>
  new ThreadProposalError({ reason: "thread_unavailable", message });
const readFailed = () =>
  new ThreadProposalError({ reason: "unavailable", message: "Thread data is unavailable." });

/**
 * A thread owned by the assistant: one with a live inbox exchange, or one a live assistant room
 * is anchored to or delivering into. Those flows start and read turns themselves.
 */
const usedByAssistant = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  options: { readonly ignoreExchanges: boolean },
) =>
  Effect.gen(function* () {
    if (!options.ignoreExchanges) {
      const exchanges = yield* sql<{ readonly found: number }>`
        SELECT 1 AS found FROM assistant_exchange
        WHERE thread_id = ${threadId}
          AND status IN ('sending', 'waiting', 'send_unknown', 'needs_input', 'replied', 'mixed')
        LIMIT 1
      `;
      if (exchanges.length > 0) return true;
    }
    const anchored = yield* sql<{ readonly found: number }>`
      SELECT 1 AS found FROM assistant_room_root
      WHERE anchor_thread_id = ${threadId} AND status = 'active'
      LIMIT 1
    `;
    if (anchored.length > 0) return true;
    const delivered = yield* sql<{ readonly found: number }>`
      SELECT 1 AS found
      FROM assistant_room_delivery AS delivery
      JOIN assistant_room_root AS root ON root.id = delivery.root_id
      WHERE delivery.target_kind = 'thread' AND delivery.target_key = ${threadId}
        AND root.status = 'active'
      LIMIT 1
    `;
    return delivered.length > 0;
  });

/**
 * Reads a thread a proposal may name: it exists and is not deleted or archived, is no crew
 * member's thread, and is not in use by the assistant. A read that fails refuses the proposal.
 *
 * An assistant card is about the thread's own live exchange, so approving one passes
 * `ignoreLiveExchange`; a live assistant room still refuses.
 */
export const loadProposalThread = (
  readers: ProposalThreadReaders,
  threadId: ThreadId,
  options: { readonly ignoreLiveExchange?: boolean } = {},
) =>
  Effect.gen(function* () {
    const shell = yield* readers.projectionSnapshotQuery
      .getThreadShellById(threadId)
      .pipe(Effect.mapError(readFailed));
    if (Option.isNone(shell)) return yield* unavailable("The thread does not exist.");
    if (shell.value.archivedAt !== null) return yield* unavailable("The thread is archived.");
    const detail = yield* readers.projectionSnapshotQuery
      .getThreadDetailSnapshot(threadId, { turnLimit: 1 })
      .pipe(Effect.mapError(readFailed));
    if (Option.isNone(detail) || detail.value.thread.deletedAt !== null) {
      return yield* unavailable("The thread does not exist.");
    }
    const thread = detail.value.thread;
    if (
      thread.archivedAt !== null ||
      thread.parentThreadId != null ||
      thread.createdAsCrewMember === true ||
      isCrewThreadTitle(thread.title)
    ) {
      return yield* unavailable("The thread cannot take suggestions.");
    }
    if (
      yield* usedByAssistant(readers.sql, threadId, {
        ignoreExchanges: options.ignoreLiveExchange === true,
      }).pipe(Effect.mapError(readFailed))
    ) {
      return yield* unavailable("The thread cannot take suggestions.");
    }
    return { shell: shell.value, thread } satisfies ProposalThread;
  });

/**
 * Whether a turn is running or about to start, or the thread waits on an approval or an answer.
 * Same test as `oop_thread_send`.
 */
export const isProposalThreadBusy = (
  readers: Pick<ProposalThreadReaders, "turns">,
  state: ProposalThread,
  now: string,
) =>
  readers.turns.getPendingTurnStartByThreadId({ threadId: state.thread.id }).pipe(
    Effect.mapError(readFailed),
    Effect.map(
      (pending) =>
        state.shell.hasPendingApprovals ||
        state.shell.hasPendingUserInput ||
        isThreadRunning(state.thread) ||
        openRequests(state.thread).size > 0 ||
        Option.isSome(pending) ||
        hasQueuedTurnStartForThread(state.thread, now),
    ),
  );
