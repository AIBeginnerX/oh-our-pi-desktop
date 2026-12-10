import {
  CommandId,
  EventId,
  MessageId,
  type OrchestrationEvent,
  ThreadId,
} from "@t3tools/contracts";
import { isCrewMemberThread, isCrewThreadTitle } from "@t3tools/shared/crew";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import {
  LIMIT_RESUME_ACTIVITY,
  LIMIT_RESUME_PROMPT,
  LIMIT_RESUME_MAX_LATE_MS,
  decideLimitResume,
  decideAccountSwitch,
  pickAccountSwitchTarget,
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

import {
  AccountSwitchProbe,
  type AccountSwitchProbeInput,
} from "../provider/Services/AccountSwitchProbe.ts";
import * as ProviderRegistry from "../provider/Services/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { forkParked } from "../serverActivation.ts";
import { turnStartedByExternalText } from "../assistantInbox/externalTurn.ts";
import { ProjectionTurnRepository } from "../persistence/Services/ProjectionTurns.ts";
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
  LIMIT_RESUME_ACTIVITY.switched,
];

const make = Effect.gen(function* () {
  const engine = yield* OrchestrationEngine.OrchestrationEngineService;
  const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const turns = yield* ProjectionTurnRepository;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const switchProbe = yield* Effect.serviceOption(AccountSwitchProbe);
  const crypto = yield* Crypto.Crypto;
  const uuid = crypto.randomUUIDv4.pipe(Effect.orDie);

  const handled = new Map<ThreadId, string>();

  const canSwitch = ({ threadId, instanceId }: AccountSwitchProbeInput) =>
    Effect.gen(function* () {
      const settings = yield* settingsService.getSettings;
      if (!settings.switchAccountOnLimit) return false;
      const shell = yield* snapshots.getThreadShellById(threadId);
      if (Option.isNone(shell)) return false;
      const thread = shell.value;
      if (
        thread.archivedAt !== null ||
        isCrewThreadTitle(thread.title) ||
        isCrewMemberThread(thread) ||
        thread.modelSelection.instanceId !== instanceId ||
        (thread.session?.providerInstanceId != null &&
          thread.session.providerInstanceId !== instanceId) ||
        thread.hasPendingApprovals ||
        thread.hasPendingUserInput
      )
        return false;

      const providers = yield* providerRegistry.getProviders;
      const target = pickAccountSwitchTarget(providers, {
        currentInstanceId: instanceId,
        driver: "claudeAgent",
        model: thread.modelSelection.model,
      });
      if (!target) return false;

      // The reactor does not switch again if an automatic continuation also hits the limit.
      const detail = yield* snapshots.getThreadDetailById(threadId, {
        activityKinds: [LIMIT_RESUME_ACTIVITY.switched, LIMIT_RESUME_ACTIVITY.resumed],
      });
      if (Option.isNone(detail)) return false;
      const lastUserMessage = detail.value.messages.findLast((message) => message.role === "user");
      return (
        !lastUserMessage ||
        !detail.value.activities.some(
          ({ payload }) =>
            typeof payload === "object" &&
            payload !== null &&
            "messageId" in payload &&
            payload.messageId === lastUserMessage.id,
        )
      );
    }).pipe(Effect.orElseSucceed(() => false));

  const review = Effect.fn("ThreadLimitResumeReactor.review")(function* (threadId: ThreadId) {
    const settings = yield* settingsService.getSettings;
    const resumeEnabled = settings.limitResumeThreads.includes(threadId);
    if (!resumeEnabled && !settings.switchAccountOnLimit) return;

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

    // A turn that began from external assistant text is never continued on its own, whether on
    // the same account or another: its follow-up would carry the thread's authority without the
    // external-text limits. A person continues it.
    if (yield* turnStartedByExternalText(turns, threadId, turn.turnId)) {
      handled.set(threadId, turn.turnId);
      return;
    }

    const instanceId = shell.value.modelSelection.instanceId;
    const providers = yield* providerRegistry.getProviders;
    const provider = providers.find((entry) => entry.instanceId === instanceId);
    const driver = provider?.driver ?? instanceId;
    if (driver !== "claudeAgent" && (driver !== "codex" || !resumeEnabled)) return;
    const detail = yield* snapshots.getThreadDetailById(threadId, {
      activityKinds: ACTIVITY_KINDS,
    });
    if (Option.isNone(detail)) return;

    const facts = {
      threadId,
      enabled: resumeEnabled,
      archived: archivedAt !== null,
      crewMember: isCrewThreadTitle(title),
      sessionStatus: session?.status ?? null,
      pendingRequest: hasPendingApprovals || hasPendingUserInput,
      modelInstanceId: instanceId,
      model: shell.value.modelSelection.model,
      sessionInstanceId: session?.providerInstanceId ?? null,
      latestTurn: turn,
      activities: detail.value.activities,
      messages: detail.value.messages,
      windows: provider?.usageLimits?.windows ?? [],
    };
    const now = yield* Clock.currentTimeMillis;
    const target = decideAccountSwitch(
      facts,
      settings.switchAccountOnLimit && !isCrewMemberThread(shell.value),
      driver,
      providers,
      now,
    );
    const decision = target ? null : decideLimitResume(facts, now);
    if (decision?.kind === "done") handled.set(threadId, turn.turnId);
    if (!target && decision?.kind !== "fire" && decision?.kind !== "expired") return;

    const turnId = turn.turnId;
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    if (decision?.kind === "expired") {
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
    const resume = decision?.kind === "fire" ? decision : undefined;
    const messageId = resume?.messageId ?? (yield* uuid);
    yield* engine
      .dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make(`server:limit-resume-turn:${threadId}:${turnId}`),
        threadId,
        limitResume: {
          turnId,
          ...(target
            ? {
                switchAccount: {
                  fromInstanceId: instanceId,
                  toInstanceId: target.instanceId,
                  displayName: target.displayName ?? target.instanceId,
                },
              }
            : resume && resume.messageId === undefined
              ? { resetsAt: resume.resetsAt }
              : {}),
        },
        ...(target
          ? { modelSelection: { ...shell.value.modelSelection, instanceId: target.instanceId } }
          : {}),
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
    if (Option.isSome(switchProbe)) {
      const probe = switchProbe.value;
      yield* Effect.acquireRelease(probe.setChecker(canSwitch), () => probe.setChecker(undefined));
    }
    yield* forkParked(Stream.runForEach(events, processEvent));
    yield* forkParked(Stream.runForEach(settingsChanges, () => reviewAll));
    // The first pass looks at every opted-in thread once the server is live, which catches a
    // reset that passed while it was down; the rest wait for the clock.
    yield* forkParked(reviewAll.pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.asVoid));
  });

  return { start, drain: worker.drain } satisfies ThreadLimitResumeReactor["Service"];
});

export const layer = Layer.effect(ThreadLimitResumeReactor, make);
