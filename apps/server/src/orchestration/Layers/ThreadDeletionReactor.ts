import type { OrchestrationEvent, ThreadId } from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import * as CheckpointStore from "../../checkpointing/CheckpointStore.ts";
import { ProjectionStateRepositoryLive } from "../../persistence/Layers/ProjectionState.ts";
import { ProjectionStateRepository } from "../../persistence/Services/ProjectionState.ts";
import { ProviderService } from "../../provider/Services/ProviderService.ts";
import * as TerminalManager from "../../terminal/Manager.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import {
  ThreadDeletionReactor,
  type ThreadDeletionReactorShape,
} from "../Services/ThreadDeletionReactor.ts";
import { forkParked } from "../../serverActivation.ts";

type ThreadDeletedEvent = Extract<OrchestrationEvent, { type: "thread.deleted" }>;

/**
 * `projection_state` row holding the sequence through which deletions are known
 * to be cleaned. Like the attachment cleanup cursor it moves only during startup
 * recovery, so each start repeats the deletions of the previous run.
 */
const RECOVERY_CURSOR = "reactor.thread-deletion";
/** Sequences scanned per query: node:sqlite blocks the server while one runs. */
const RECOVERY_WINDOW = 5_000;

export const logCleanupCauseUnlessInterrupted = <R, E>({
  effect,
  message,
  threadId,
}: {
  readonly effect: Effect.Effect<void, E, R>;
  readonly message: string;
  readonly threadId: ThreadDeletedEvent["payload"]["threadId"];
}): Effect.Effect<void, E, R> =>
  effect.pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) =>
        Effect.logDebug(message, {
          threadId,
          cause: Cause.pretty(cause),
        }),
    ),
  );

const make = Effect.gen(function* () {
  const orchestrationEngine = yield* OrchestrationEngineService;
  const providerService = yield* ProviderService;
  const terminalManager = yield* TerminalManager.TerminalManager;
  const checkpointStore = yield* CheckpointStore.CheckpointStore;
  const snapshotQuery = yield* ProjectionSnapshotQuery;
  const projectionState = yield* ProjectionStateRepository;
  const sql = yield* SqlClient.SqlClient;

  const stopProviderSession = (threadId: ThreadDeletedEvent["payload"]["threadId"]) =>
    logCleanupCauseUnlessInterrupted({
      effect: providerService.stopSession({ threadId }),
      message: "thread deletion cleanup skipped provider session stop",
      threadId,
    });

  const closeThreadTerminals = (threadId: ThreadDeletedEvent["payload"]["threadId"]) =>
    logCleanupCauseUnlessInterrupted({
      effect: terminalManager.close({ threadId, deleteHistory: true }),
      message: "thread deletion cleanup skipped terminal close",
      threadId,
    });

  // Checkpoint refs live in the workspace repository, so a deleted thread would
  // pin its snapshot commits there forever. A removed worktree shares its refs
  // with the project repository, which is tried next.
  const deleteCheckpointRefsIn = Effect.fn("deleteCheckpointRefsIn")(function* (
    threadId: ThreadId,
    cwds: ReadonlyArray<string | null | undefined>,
  ) {
    const candidates = cwds.filter(
      (cwd, index, all): cwd is string => cwd != null && all.indexOf(cwd) === index,
    );
    for (const cwd of candidates) {
      const deleted = yield* checkpointStore.deleteThreadCheckpointRefs({ cwd, threadId }).pipe(
        Effect.as(true),
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logDebug("thread deletion cleanup could not delete checkpoint refs", {
              threadId,
              cwd,
              cause: Cause.pretty(cause),
            }).pipe(Effect.as(false)),
        ),
      );
      if (deleted) return;
    }
  });

  // A thread id re-created after the delete (a draft retry) owns the same ref
  // namespace again and is left alone.
  const deleteCheckpointRefs = (threadId: ThreadDeletedEvent["payload"]["threadId"]) =>
    logCleanupCauseUnlessInterrupted({
      effect: Effect.gen(function* () {
        const { threads, projects } = yield* snapshotQuery.getCommandReadModel();
        const thread = threads.find((entry) => entry.id === threadId);
        if (thread === undefined || thread.deletedAt === null) return;
        const workspaceRoot = projects.find(
          (entry) => entry.id === thread.projectId,
        )?.workspaceRoot;
        yield* deleteCheckpointRefsIn(threadId, [thread.worktreePath, workspaceRoot]);
      }),
      message: "thread deletion cleanup skipped checkpoint ref deletion",
      threadId,
    });

  const processThreadDeleted = Effect.fn("processThreadDeleted")(function* (
    event: ThreadDeletedEvent,
  ) {
    const { threadId } = event.payload;
    yield* stopProviderSession(threadId);
    yield* closeThreadTerminals(threadId);
    yield* deleteCheckpointRefs(threadId);
  });

  const processThreadDeletedSafely = (event: ThreadDeletedEvent) =>
    processThreadDeleted(event).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("thread deletion reactor failed to process event", {
            eventType: event.type,
            threadId: event.payload.threadId,
            cause: Cause.pretty(cause),
          }),
      ),
    );

  const worker = yield* makeDrainableWorker(processThreadDeletedSafely);

  // The one recovery cleanup in progress. It is set before the tombstone is
  // read, so a thread created again is either seen as live by that read or its
  // creator waits here for the cleanup to end.
  let recovering: Deferred.Deferred<void> | null = null;

  // Reads one row instead of the whole read model: a first run may visit every
  // thread ever deleted.
  const recoverThread = Effect.fn("recoverThread")(function* (threadId: ThreadId) {
    const done = yield* Deferred.make<void>();
    recovering = done;
    yield* Effect.gen(function* () {
      const [tombstone] = yield* sql<{
        readonly worktreePath: string | null;
        readonly workspaceRoot: string | null;
      }>`
        SELECT
          threads.worktree_path AS "worktreePath",
          projects.workspace_root AS "workspaceRoot"
        FROM projection_threads AS threads
        LEFT JOIN projection_projects AS projects ON projects.project_id = threads.project_id
        WHERE threads.thread_id = ${threadId} AND threads.deleted_at IS NOT NULL
      `;
      if (tombstone === undefined) return;
      yield* stopProviderSession(threadId);
      yield* closeThreadTerminals(threadId);
      yield* deleteCheckpointRefsIn(threadId, [tombstone.worktreePath, tombstone.workspaceRoot]);
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          recovering = null;
          return Deferred.succeed(done, undefined);
        }),
      ),
    );
  });

  // Finishes deletions an earlier process committed but did not clean up, one
  // at a time. The cursor moves after a window is done, so a stop in between
  // repeats that window on the next start.
  const recoverDeletions = Effect.gen(function* () {
    const head = yield* orchestrationEngine.latestSequence;
    const saved = yield* projectionState.getByProjector({ projector: RECOVERY_CURSOR });
    let cursor = Option.isSome(saved) ? saved.value.lastAppliedSequence : 0;
    while (cursor < head) {
      const through = Math.min(cursor + RECOVERY_WINDOW, head);
      const deletions = yield* sql<{ readonly threadId: ThreadId }>`
        SELECT stream_id AS "threadId"
        FROM orchestration_events
        WHERE sequence > ${cursor}
          AND sequence <= ${through}
          AND event_type = 'thread.deleted'
        GROUP BY stream_id
        ORDER BY MAX(sequence)
      `;
      for (const { threadId } of deletions) {
        yield* recoverThread(threadId);
        yield* Effect.yieldNow;
      }
      yield* projectionState.upsert({
        projector: RECOVERY_CURSOR,
        lastAppliedSequence: through,
        updatedAt: DateTime.formatIso(yield* DateTime.now),
      });
      cursor = through;
      yield* Effect.yieldNow;
    }
  }).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) =>
        Effect.logWarning("thread deletion recovery stopped; the next start resumes it", {
          cause: Cause.pretty(cause),
        }),
    ),
  );

  // Highest event sequence the subscriber has handed to the worker. Waiting
  // through a successful thread.created sequence covers every deletion that
  // was ahead of that create in the engine queue; the worker drain then covers
  // the in-flight cleanup.
  const seenSequence = yield* SubscriptionRef.make(0);
  const noteSeen = (sequence: number) =>
    SubscriptionRef.update(seenSequence, (seen) => Math.max(seen, sequence));

  const start: ThreadDeletionReactorShape["start"] = Effect.fn("start")(function* () {
    yield* forkParked(
      Stream.runForEach(
        orchestrationEngine.streamDomainEvents.pipe(
          // Events that landed before the subscription are not replayed, so
          // start the watermark at the current head instead of zero.
          Stream.onStart(orchestrationEngine.latestSequence.pipe(Effect.flatMap(noteSeen))),
        ),
        (event) =>
          (event.type === "thread.deleted" ? worker.enqueue(event) : Effect.void).pipe(
            Effect.andThen(noteSeen(event.sequence)),
          ),
      ),
    );
    yield* forkParked(recoverDeletions);
  });

  const drainThrough: ThreadDeletionReactorShape["drainThrough"] = Effect.fn(
    "ThreadDeletionReactor.drainThrough",
  )(function* (target) {
    yield* SubscriptionRef.changes(seenSequence).pipe(
      Stream.filter((seen) => seen >= target),
      Stream.runHead,
    );
    yield* worker.drain;
    if (recovering !== null) yield* Deferred.await(recovering);
  });

  return {
    start,
    drainThrough,
  } satisfies ThreadDeletionReactorShape;
});

export const ThreadDeletionReactorLive = Layer.effect(ThreadDeletionReactor, make).pipe(
  Layer.provide(ProjectionStateRepositoryLive),
);
