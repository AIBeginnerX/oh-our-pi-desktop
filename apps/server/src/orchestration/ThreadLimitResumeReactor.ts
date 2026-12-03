import {
  CommandId,
  EventId,
  MessageId,
  type OrchestrationEvent,
  ThreadId,
} from "@t3tools/contracts";
import { isCrewThreadTitle } from "@t3tools/shared/crew";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import {
  LIMIT_RESUME_ACTIVITY,
  LIMIT_RESUME_PROMPT,
  LIMIT_RESUME_MAX_LATE_MS,
  decideLimitResume,
} from "@t3tools/shared/limitResume";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ProviderRegistry from "../provider/Services/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { forkParked } from "../serverActivation.ts";
import { LIMIT_RESUME_STALE_DETAIL } from "./decider.ts";
import * as OrchestrationEngine from "./Services/OrchestrationEngine.ts";
import * as ProjectionSnapshotQuery from "./Services/ProjectionSnapshotQuery.ts";

/**
 * Opt-in per thread (`limitResumeThreads`). When a turn ended on the provider's usage limit and
 * the limit has reset, sends one plain "continue" turn, then never another for that turn. What
 * is due is decided by `decideLimitResume` from persisted facts alone, so a restart neither
 * loses nor repeats a resume: the activity and turn are persisted in one command.
 *
 * It looks again when a session leaves `running`, when a limit error lands, when the setting
 * changes, once at start, and every minute for the time to pass.
 */
export class ThreadLimitResumeReactor extends Context.Service<
  ThreadLimitResumeReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/orchestration/ThreadLimitResumeReactor") {}

const ACTIVITY_KINDS = [
  "runtime.error",
  LIMIT_RESUME_ACTIVITY.resumed,
  LIMIT_RESUME_ACTIVITY.expired,
];

const make = Effect.gen(function* () {
  const engine = yield* OrchestrationEngine.OrchestrationEngineService;
  const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const crypto = yield* Crypto.Crypto;
  const uuid = crypto.randomUUIDv4.pipe(Effect.orDie);

  const handled = new Map<ThreadId, string>();

  const review = Effect.fn("ThreadLimitResumeReactor.review")(function* (threadId: ThreadId) {
    // Off by default: nothing below this line runs for a thread that has not opted in.
    const settings = yield* settingsService.getSettings;
    if (!settings.limitResumeThreads.includes(threadId)) return;

    const shell = yield* snapshots.getThreadShellById(threadId);
    if (Option.isNone(shell)) return;
    const turn = shell.value.latestTurn;
    // Only a turn that ended failed can have ended on a limit.
    if (turn === null || turn.state !== "error") return;
    const { archivedAt, title, session, hasPendingApprovals, hasPendingUserInput } = shell.value;
    if (
      handled.get(threadId) === turn.turnId ||
      archivedAt !== null ||
      isCrewThreadTitle(title) ||
      session?.status === "running" ||
      session?.status === "starting" ||
      hasPendingApprovals ||
      hasPendingUserInput ||
      (session?.providerInstanceId != null &&
        session.providerInstanceId !== shell.value.modelSelection.instanceId)
    )
      return;

    const instanceId = shell.value.modelSelection.instanceId;
    const provider = (yield* providerRegistry.getProviders).find(
      (entry) => entry.instanceId === instanceId,
    );
    const driver = provider?.driver ?? instanceId;
    if (driver !== "codex" && driver !== "claudeAgent") return;
    const detail = yield* snapshots.getThreadDetailById(threadId, {
      activityKinds: ACTIVITY_KINDS,
    });
    if (Option.isNone(detail)) return;

    const now = yield* Clock.currentTimeMillis;
    const decision = decideLimitResume(
      {
        threadId,
        enabled: true,
        archived: shell.value.archivedAt !== null,
        crewMember: isCrewThreadTitle(shell.value.title),
        sessionStatus: shell.value.session?.status ?? null,
        pendingRequest: shell.value.hasPendingApprovals || shell.value.hasPendingUserInput,
        modelInstanceId: instanceId,
        model: shell.value.modelSelection.model,
        sessionInstanceId: shell.value.session?.providerInstanceId ?? null,
        latestTurn: turn,
        activities: detail.value.activities,
        messages: detail.value.messages,
        windows: provider?.usageLimits?.windows ?? [],
      },
      now,
    );
    if (decision.kind === "done") handled.set(threadId, turn.turnId);
    if (decision.kind !== "fire" && decision.kind !== "expired") return;

    const turnId = turn.turnId;
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    if (decision.kind === "expired") {
      const kind = LIMIT_RESUME_ACTIVITY.expired;
      yield* engine.dispatch({
        type: "thread.activity.append",
        commandId: CommandId.make(`server:limit-resume:${kind}:${threadId}:${turnId}`),
        threadId,
        activity: {
          id: EventId.make(yield* uuid),
          tone: "info",
          kind,
          summary: `Not continued: the usage limit did not clear within ${LIMIT_RESUME_MAX_LATE_MS / 3_600_000} hours of its reset`,
          payload: { turnId, resetsAt: decision.resetsAt },
          turnId,
          createdAt,
        },
        createdAt,
      });
      handled.set(threadId, turnId);
      return;
    }
    const messageId = decision.messageId ?? (yield* uuid);
    yield* engine
      .dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make(`server:limit-resume-turn:${threadId}:${turnId}`),
        threadId,
        limitResume: {
          turnId,
          ...(decision.messageId === undefined ? { resetsAt: decision.resetsAt } : {}),
        },
        message: {
          messageId: MessageId.make(messageId),
          role: "user",
          text: LIMIT_RESUME_PROMPT,
          attachments: [],
        },
        runtimeMode: shell.value.runtimeMode,
        interactionMode: shell.value.interactionMode,
        createdAt,
      })
      .pipe(
        Effect.catchIf(
          (error) =>
            (error._tag === "OrchestrationCommandInvariantError" &&
              error.detail === LIMIT_RESUME_STALE_DETAIL) ||
            (error._tag === "OrchestrationCommandPreviouslyRejectedError" &&
              error.detail.endsWith(LIMIT_RESUME_STALE_DETAIL)),
          () => Effect.void,
        ),
      );
    handled.set(threadId, turnId);
  });

  const worker = yield* makeDrainableWorker((threadId: ThreadId) =>
    review(threadId).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("thread limit resume review failed", {
            threadId,
            cause: Cause.pretty(cause),
          }),
      ),
    ),
  );

  const reviewAll = settingsService.getSettings.pipe(
    Effect.flatMap((settings) =>
      Effect.forEach(settings.limitResumeThreads, (threadId) => worker.enqueue(threadId), {
        discard: true,
      }),
    ),
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) =>
        Effect.logWarning("thread limit resume sweep failed", { cause: Cause.pretty(cause) }),
    ),
  );

  // Leaving the running session status is the turn-end signal (see the projector). The limit's
  // error can land after it, so it triggers a look of its own.
  const processEvent = (event: OrchestrationEvent) => {
    switch (event.type) {
      case "thread.session-set":
        return event.payload.session.status !== "running" &&
          event.payload.session.status !== "starting"
          ? worker.enqueue(event.payload.threadId)
          : Effect.void;
      case "thread.activity-appended":
        return event.payload.activity.kind === "runtime.error"
          ? worker.enqueue(event.payload.threadId)
          : Effect.void;
      default:
        return Effect.void;
    }
  };

  const start: ThreadLimitResumeReactor["Service"]["start"] = Effect.fn(
    "ThreadLimitResumeReactor.start",
  )(function* () {
    const events = yield* engine.subscribeDomainEvents;
    const settingsChanges = yield* settingsService.subscribeChanges;
    yield* forkParked(Stream.runForEach(events, processEvent));
    yield* forkParked(Stream.runForEach(settingsChanges, () => reviewAll));
    // The first pass looks at every opted-in thread once the server is live, which catches a
    // reset that passed while it was down; the rest wait for the clock.
    yield* forkParked(reviewAll.pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.asVoid));
  });

  return { start, drain: worker.drain } satisfies ThreadLimitResumeReactor["Service"];
});

export const layer = Layer.effect(ThreadLimitResumeReactor, make);
