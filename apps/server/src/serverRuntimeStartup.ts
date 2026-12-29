import {
  CommandId,
  EventId,
  MessageId,
  DEFAULT_MODEL,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings as ServerSettingsValue,
  type ModelSelection,
  type OrchestrationProjectShell,
  type OrchestrationSession,
  type OrchestrationThreadActivity,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RESTART_CONTINUATION_COMMAND_PREFIX,
  ThreadId,
  TurnId,
  WORKTREE_SETUP_ACTIVITY_KIND,
  WorktreeSetupSnapshot,
  worktreeSetupActivityId,
} from "@t3tools/contracts";
import { isCrewMemberThread } from "@t3tools/shared/crew";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AssistantInbox } from "./assistantInbox/AssistantInbox.ts";
import { approvedWakeCommandId } from "./assistantInbox/wakeIdentity.ts";
import * as ThreadProposals from "./persistence/ThreadProposals.ts";
import { proposalMessageId } from "./proposals/proposalIdentity.ts";
import {
  watchRevokedSessions,
  withdrawProposalsOfDeadSessions,
} from "./proposals/proposalSessions.ts";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import { flushCompileCache } from "./compileCache.ts";
import * as Keybindings from "./keybindings.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import * as ProjectMemorySendGate from "./memory/ProjectMemorySendGate.ts";
import * as OrchestrationEngine from "./orchestration/Services/OrchestrationEngine.ts";
import * as ProjectionSnapshotQuery from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import * as OrchestrationReactor from "./orchestration/Services/OrchestrationReactor.ts";
import { OrchestrationEventStore } from "./persistence/Services/OrchestrationEventStore.ts";
import * as ProviderSafetyObservations from "./persistence/ProviderSafetyObservations.ts";
import * as ProjectMemorySendLedger from "./persistence/ProjectMemorySendLedger.ts";
import * as ProjectionTurnRepository from "./persistence/Services/ProjectionTurns.ts";
import * as ServerLifecycleEvents from "./serverLifecycleEvents.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as AnalyticsService from "./telemetry/AnalyticsService.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as SelectedChecks from "./selectedChecks/SelectedChecks.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import { ProviderContinuationRevokedError } from "./provider/Errors.ts";
import * as ProviderService from "./provider/Services/ProviderService.ts";
import * as ProviderSessionDirectory from "./provider/Services/ProviderSessionDirectory.ts";
import * as ProviderSessionReaper from "./provider/Services/ProviderSessionReaper.ts";
import * as ReleaseVerification from "./releaseVerification/ReleaseVerification.ts";
import * as RestartContinuations from "./restartContinuations.ts";
import { forkParked } from "./serverActivation.ts";
import * as ServiceLauncherClient from "./cloud/serviceLauncherClient.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import {
  formatHeadlessServeOutput,
  formatHostForUrl,
  isWildcardHost,
  issueHeadlessServeAccessInfo,
} from "./startupAccess.ts";
import {
  INTERRUPTED_WORK_ERROR,
  ORPHANED_PROVIDER_SESSION_ERROR,
} from "./orphanedProviderSession.ts";

export class ServerRuntimeStartupError extends Schema.TaggedError<ServerRuntimeStartupError>()(
  "ServerRuntimeStartupError",
  {
    mode: ServerConfig.RuntimeMode,
    host: Schema.NullOr(Schema.String),
    port: Schema.Number,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Server runtime startup failed before command readiness.";
  }
}

export class ServerRuntimeStartup extends Context.Service<
  ServerRuntimeStartup,
  {
    readonly awaitCommandReady: Effect.Effect<void, ServerRuntimeStartupError>;
    readonly markHttpListening: Effect.Effect<void>;
    readonly markRunningProviderSessionsForContinuation: Effect.Effect<
      ReadonlyArray<ThreadId>,
      ServerUpdateThreadContinuationError
    >;
    readonly clearProviderSessionContinuationMarkers: (
      threadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<void, ServerUpdateThreadContinuationError>;
    readonly enqueueCommand: <A, E>(
      effect: Effect.Effect<A, E>,
    ) => Effect.Effect<A, E | ServerRuntimeStartupError>;
  }
>()("t3/serverRuntimeStartup") {}

interface QueuedCommand {
  readonly run: Effect.Effect<void, never>;
}

type CommandReadinessState = "pending" | "ready" | ServerRuntimeStartupError;

interface CommandGate {
  readonly awaitCommandReady: Effect.Effect<void, ServerRuntimeStartupError>;
  readonly signalCommandReady: Effect.Effect<void>;
  readonly failCommandReady: (error: ServerRuntimeStartupError) => Effect.Effect<void>;
  readonly enqueueCommand: <A, E>(
    effect: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | ServerRuntimeStartupError>;
}

const settleQueuedCommand = <A, E>(deferred: Deferred.Deferred<A, E>, exit: Exit.Exit<A, E>) =>
  Exit.isSuccess(exit)
    ? Deferred.succeed(deferred, exit.value)
    : Deferred.failCause(deferred, exit.cause);

export const makeCommandGate = Effect.gen(function* () {
  const commandReady = yield* Deferred.make<void, ServerRuntimeStartupError>();
  const commandQueue = yield* Queue.unbounded<QueuedCommand>();
  const commandReadinessState = yield* Ref.make<CommandReadinessState>("pending");

  const commandWorker = Effect.forever(
    Queue.take(commandQueue).pipe(Effect.flatMap((command) => command.run)),
  );
  yield* Effect.forkScoped(commandWorker);

  return {
    awaitCommandReady: Deferred.await(commandReady),
    signalCommandReady: Effect.gen(function* () {
      yield* Ref.set(commandReadinessState, "ready");
      yield* Deferred.succeed(commandReady, undefined).pipe(Effect.orDie);
    }),
    failCommandReady: (error) =>
      Effect.gen(function* () {
        yield* Ref.set(commandReadinessState, error);
        yield* Deferred.fail(commandReady, error).pipe(Effect.orDie);
      }),
    enqueueCommand: <A, E>(effect: Effect.Effect<A, E>) =>
      Effect.gen(function* () {
        const readinessState = yield* Ref.get(commandReadinessState);
        if (readinessState === "ready") {
          return yield* effect;
        }
        if (readinessState !== "pending") {
          return yield* readinessState;
        }

        const result = yield* Deferred.make<A, E | ServerRuntimeStartupError>();
        yield* Queue.offer(commandQueue, {
          run: Deferred.await(commandReady).pipe(
            Effect.flatMap(() => effect),
            Effect.exit,
            Effect.flatMap((exit) => settleQueuedCommand(result, exit)),
          ),
        });
        return yield* Deferred.await(result);
      }),
  } satisfies CommandGate;
});

const recordStartupHeartbeat = Effect.gen(function* () {
  const analytics = yield* AnalyticsService.AnalyticsService;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;

  const { threadCount, projectCount } = yield* projectionSnapshotQuery.getCounts().pipe(
    Effect.catch((cause) =>
      Effect.logWarning("failed to gather startup projection counts for telemetry", {
        cause,
      }).pipe(
        Effect.as({
          threadCount: 0,
          projectCount: 0,
        }),
      ),
    ),
  );

  yield* analytics.record("server.boot.heartbeat", {
    threadCount,
    projectCount,
  });
});

const getAutoBootstrapThreadModelSelection = (): ModelSelection => ({
  instanceId: ProviderInstanceId.make("codex"),
  model: DEFAULT_MODEL,
});

export const resolveWelcomeBase = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const segments = serverConfig.cwd.split(/[/\\]/).filter(Boolean);
  const projectName = segments[segments.length - 1] ?? "project";

  return {
    cwd: serverConfig.cwd,
    projectName,
  } as const;
});

export const resolveAutoBootstrapWelcomeTargets = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto;
  const randomUUID = crypto.randomUUIDv4;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const projectionReadModelQuery = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const orchestrationEngine = yield* OrchestrationEngine.OrchestrationEngineService;
  const path = yield* Path.Path;

  let bootstrapProjectId: ProjectId | undefined;
  let bootstrapThreadId: ThreadId | undefined;
  let bootstrapProjectCreated = false;
  let bootstrapThreadCreated = false;

  if (serverConfig.autoBootstrapProjectFromCwd) {
    const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
    const defaultModelSelection =
      settings.defaultModelSelection ?? getAutoBootstrapThreadModelSelection();
    yield* Effect.gen(function* () {
      const existingProject = yield* projectionReadModelQuery.getActiveProjectByWorkspaceRoot(
        serverConfig.cwd,
      );
      let nextProjectId: ProjectId;
      let nextThreadModelSelection: ModelSelection;

      if (Option.isNone(existingProject)) {
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        nextProjectId = ProjectId.make(yield* randomUUID);
        const bootstrapProjectTitle = path.basename(serverConfig.cwd) || "project";
        nextThreadModelSelection = defaultModelSelection;
        yield* orchestrationEngine.dispatch({
          type: "project.create",
          commandId: CommandId.make(yield* randomUUID),
          projectId: nextProjectId,
          title: bootstrapProjectTitle,
          workspaceRoot: serverConfig.cwd,
          createdAt,
        });
        bootstrapProjectId = nextProjectId;
        bootstrapProjectCreated = true;
      } else {
        nextProjectId = existingProject.value.id;
        bootstrapProjectId = nextProjectId;
        nextThreadModelSelection =
          resolveProjectSettings(settings, nextProjectId, existingProject.value).settings
            .defaultModelSelection ?? defaultModelSelection;
      }

      yield* Effect.gen(function* () {
        const existingThreadId =
          yield* projectionReadModelQuery.getFirstActiveThreadIdByProjectId(nextProjectId);
        if (Option.isNone(existingThreadId)) {
          const createdAt = DateTime.formatIso(yield* DateTime.now);
          const createdThreadId = ThreadId.make(yield* randomUUID);
          yield* orchestrationEngine.dispatch({
            type: "thread.create",
            commandId: CommandId.make(yield* randomUUID),
            threadId: createdThreadId,
            projectId: nextProjectId,
            title: "New thread",
            modelSelection: nextThreadModelSelection,
            interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
            runtimeMode: resolveProjectSettings(settings, nextProjectId).settings
              .defaultRuntimeMode,
            branch: null,
            worktreePath: null,
            createdAt,
          });
          bootstrapThreadId = createdThreadId;
          bootstrapThreadCreated = true;
        } else {
          bootstrapThreadId = existingThreadId.value;
        }
      }).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterrupts(cause),
          (cause) =>
            Effect.logWarning("startup thread auto-bootstrap failed", {
              bootstrapProjectId: nextProjectId,
              cause,
            }),
        ),
      );
    });
  }

  return {
    ...(bootstrapProjectId ? { bootstrapProjectId } : {}),
    ...(bootstrapThreadId ? { bootstrapThreadId } : {}),
    ...(bootstrapProjectId ? { bootstrapProjectCreated } : {}),
    ...(bootstrapThreadId ? { bootstrapThreadCreated } : {}),
  } as const;
});

export const completeAutoBootstrapWelcome = <A extends object, E, R>(
  bootstrap: Effect.Effect<A, E, R>,
) =>
  bootstrap.pipe(
    Effect.matchCauseEffect({
      onFailure: (cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("startup auto-bootstrap failed", { cause }).pipe(
              Effect.as({ bootstrapStatus: "complete" as const }),
            ),
      onSuccess: (targets) =>
        Effect.succeed({
          ...targets,
          bootstrapStatus: "complete" as const,
        }),
    }),
  );

const resolveStartupBrowserTarget = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const localUrl = `http://localhost:${serverConfig.port}`;
  const bindUrl =
    serverConfig.host && !isWildcardHost(serverConfig.host)
      ? `http://${formatHostForUrl(serverConfig.host)}:${serverConfig.port}`
      : localUrl;
  const baseTarget = serverConfig.devUrl?.toString() ?? bindUrl;
  return serverConfig.mode === "desktop"
    ? baseTarget
    : yield* serverAuth.issueStartupPairingUrl(baseTarget);
});

const maybeOpenBrowser = (target: string) =>
  Effect.gen(function* () {
    const serverConfig = yield* ServerConfig.ServerConfig;
    if (serverConfig.noBrowser) {
      return;
    }
    const externalLauncher = yield* ExternalLauncher.ExternalLauncher;

    yield* externalLauncher.launchBrowser(target).pipe(
      Effect.catch(() =>
        Effect.logInfo("browser auto-open unavailable", {
          hint: `Open ${target} in your browser.`,
        }),
      ),
    );
  });

const runStartupPhase = <A, E, R>(phase: string, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.annotateSpans({ "startup.phase": phase }),
    Effect.withSpan(`server.startup.${phase}`),
  );

const SERVER_UPDATE_CONTINUATION_KEY = "continueAfterServerUpdate";
const SERVER_UPDATE_CONTINUATION_PROMPT = "Continue where you left off.";
// Only these never change anything, so leaving one unfinished is harmless.
const READ_ONLY_TOOL_ITEM_TYPES: ReadonlySet<unknown> = new Set(["web_search", "image_view"]);
// Must equal THREAD_DETAIL_ACTIVITY_LIMIT in orchestration/Layers/ProjectionSnapshotQuery.ts,
// which is not exported: a thread read returns at most that many activities and drops
// the oldest. A read that long may have lost the interrupted turn's first tool start,
// so it cannot show that nothing was left open. If that limit is lowered, lower this too.
const TOOL_ACTIVITY_READ_LIMIT = 500;

export class ServerUpdateThreadContinuationError extends Schema.TaggedError<ServerUpdateThreadContinuationError>()(
  "ServerUpdateThreadContinuationError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Could not prepare running threads to continue after the update.";
  }
}

export class ProviderSessionRecoveryError extends Schema.TaggedError<ProviderSessionRecoveryError>()(
  "ProviderSessionRecoveryError",
  {
    threadIds: Schema.Array(ThreadId),
  },
) {
  override get message(): string {
    return "Could not establish recovery state for interrupted provider sessions after a restart.";
  }
}

function hasServerUpdateContinuationMarker(
  runtimePayload: unknown,
): runtimePayload is Record<string, unknown> {
  return (
    runtimePayload !== null &&
    typeof runtimePayload === "object" &&
    !Array.isArray(runtimePayload) &&
    SERVER_UPDATE_CONTINUATION_KEY in runtimePayload
  );
}

function readRuntimePayload(runtimePayload: unknown): Record<string, unknown> {
  return runtimePayload !== null &&
    typeof runtimePayload === "object" &&
    !Array.isArray(runtimePayload)
    ? (runtimePayload as Record<string, unknown>)
    : {};
}

const isServerUpdateThreadContinuationError = Schema.is(ServerUpdateThreadContinuationError);

function readServerUpdateContinuationTurnId(runtimePayload: unknown): TurnId | null {
  if (!hasServerUpdateContinuationMarker(runtimePayload)) {
    return null;
  }
  const value = runtimePayload[SERVER_UPDATE_CONTINUATION_KEY];
  return typeof value === "string" && value.length > 0 ? TurnId.make(value) : null;
}

const toServerUpdateThreadContinuationError = (cause: unknown) =>
  isServerUpdateThreadContinuationError(cause)
    ? cause
    : new ServerUpdateThreadContinuationError({ cause });

const isProviderContinuationRevokedError = Schema.is(ProviderContinuationRevokedError);
const hasProviderContinuationRevokedFailure = (cause: Cause.Cause<unknown>): boolean =>
  cause.reasons.some(
    (reason) => Cause.isFailReason(reason) && isProviderContinuationRevokedError(reason.error),
  );

export const markRunningProviderSessionsForContinuation = Effect.gen(function* () {
  const directory = yield* ProviderSessionDirectory.ProviderSessionDirectory;
  const query = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const { threads } = yield* query.getCommandReadModel();
  const running = threads.filter(
    (thread) =>
      thread.archivedAt === null &&
      thread.deletedAt === null &&
      thread.session?.status === "running" &&
      thread.session.activeTurnId !== null,
  );

  const marked: ThreadId[] = [];
  return yield* Effect.gen(function* () {
    for (const thread of running) {
      const activeTurnId = thread.session?.activeTurnId;
      if (activeTurnId === null || activeTurnId === undefined) {
        continue;
      }
      const binding = yield* directory.getBinding(thread.id);
      if (Option.isNone(binding)) {
        continue;
      }
      if (binding.value.resumeCursor === null || binding.value.resumeCursor === undefined) {
        continue;
      }
      yield* directory.upsert({
        ...binding.value,
        runtimePayload: {
          ...readRuntimePayload(binding.value.runtimePayload),
          [SERVER_UPDATE_CONTINUATION_KEY]: activeTurnId,
          continueAfterServerUpdatePrepared: null,
        },
      });
      marked.push(thread.id);
    }
    return marked;
  }).pipe(
    Effect.catchCause((cause) =>
      clearProviderSessionContinuationMarkers(marked).pipe(Effect.andThen(Effect.failCause(cause))),
    ),
  );
}).pipe(Effect.mapError(toServerUpdateThreadContinuationError));

const clearContinuationMarkers = (
  directory: ProviderSessionDirectory.ProviderSessionDirectory["Service"],
  threadIds: ReadonlyArray<ThreadId>,
) =>
  Effect.forEach(
    threadIds,
    (threadId) =>
      directory.getBinding(threadId).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (binding) =>
              directory.upsert({
                ...binding,
                runtimePayload: {
                  ...readRuntimePayload(binding.runtimePayload),
                  [SERVER_UPDATE_CONTINUATION_KEY]: null,
                  continueAfterServerUpdatePrepared: null,
                },
              }),
          }),
        ),
      ),
    { concurrency: "unbounded", discard: true },
  );

const clearProviderSessionContinuationMarkers = (threadIds: ReadonlyArray<ThreadId>) =>
  Effect.gen(function* () {
    const directory = yield* ProviderSessionDirectory.ProviderSessionDirectory;
    yield* clearContinuationMarkers(directory, threadIds);
  }).pipe(Effect.mapError(toServerUpdateThreadContinuationError));

/**
 * Tool rows carry no sequence, so the projection returns them ordered by timestamp
 * and then activity id; rows from the same millisecond can swap, and event order is
 * not relied on. A call is keyed by its turn and id. A completion only closes a
 * start with the same key, one without a turn cannot be tied to a start that has
 * one, and a completion that sorts before its start leaves it open. A key started
 * more than once is uncertain: a reused id cannot be told from a repeated start.
 * A start without an id cannot be matched to a completion, whatever its type.
 * Rows without a turn may belong to the interrupted one and are kept; rows of
 * other turns are not.
 */
const hasUnfinishedToolCall = (
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  turnId: TurnId,
) => {
  const started = new Set<string>();
  const open = new Set<string>();
  for (const activity of activities) {
    if (activity.turnId !== null && activity.turnId !== turnId) {
      continue;
    }
    const payload = readRuntimePayload(activity.payload);
    const toolCallId =
      typeof payload.toolCallId === "string" && payload.toolCallId.length > 0
        ? payload.toolCallId
        : null;
    if (activity.kind === "tool.started" && toolCallId === null) {
      return true;
    }
    const call = JSON.stringify([activity.turnId, toolCallId]);
    if (activity.kind === "tool.completed") {
      open.delete(call);
    } else if (activity.kind === "tool.started") {
      if (started.has(call)) {
        return true;
      }
      started.add(call);
      if (!READ_ONLY_TOOL_ITEM_TYPES.has(payload.itemType)) {
        open.add(call);
      }
    }
  }
  return open.size > 0;
};

/**
 * Decides whether an interrupted turn may be continued by prompting again.
 * `uncertain`: a tool outcome is unknown or the turn was waiting for the user.
 * `unverified`: the projection could not show either way, so nothing is assumed.
 * `crew member`: never continued here. Its crew reads the settled session to learn of the
 * restart, and a continued turn would run on with nobody collecting it.
 * For Claude, a safety event the provider reported but the projection never recorded is also
 * `uncertain`. Other providers record no observations and are never asked.
 */
const checkInterruptedTurn = Effect.fnUntraced(function* (
  query: ProjectionSnapshotQuery.ProjectionSnapshotQuery["Service"],
  observations: ProviderSafetyObservations.ProviderSafetyObservations["Service"],
  threadId: ThreadId,
  turnId: TurnId | null,
  claude: boolean,
) {
  // A committed turn start that never reached provider admission survives in
  // the pending row. Continuing on top of it would strand that user message,
  // so the thread takes the synchronous uncertain settle instead. A failed
  // read propagates and lands on the same unverified path.
  const pendingTurnStart =
    yield* (yield* ProjectionTurnRepository.ProjectionTurnRepository).getPendingTurnStartByThreadId(
      { threadId },
    );
  if (Option.isSome(pendingTurnStart)) {
    return "uncertain" as const;
  }
  if (turnId === null) {
    return "unverified" as const;
  }
  const shell = yield* query.getThreadShellById(threadId);
  if (Option.isNone(shell)) {
    return "unverified" as const;
  }
  if (shell.value.hasPendingApprovals || shell.value.hasPendingUserInput) {
    return "uncertain" as const;
  }
  const detail = yield* query.getThreadDetailById(threadId, {
    activityKinds: ["tool.started", "tool.completed"],
  });
  if (Option.isNone(detail)) {
    return "unverified" as const;
  }
  if (hasUnfinishedToolCall(detail.value.activities, turnId)) {
    return "uncertain" as const;
  }
  // Before the read-limit check: observations are queried directly, not through the capped read.
  if (claude && (yield* observations.hasUnprojected({ threadId, turnId }))) {
    return "uncertain" as const;
  }
  if (detail.value.activities.length >= TOOL_ACTIVITY_READ_LIMIT) {
    return "unverified" as const;
  }
  return isCrewMemberThread(detail.value) ? ("crew member" as const) : ("safe" as const);
});

const settleOrphanedProviderSessions = Effect.fnUntraced(function* (unresolved: ThreadId[]) {
  const crypto = yield* Crypto.Crypto;
  const continuations = yield* RestartContinuations.RestartContinuations;
  const directory = yield* ProviderSessionDirectory.ProviderSessionDirectory;
  const orchestrationEngine = yield* OrchestrationEngine.OrchestrationEngineService;
  const providerService = yield* ProviderService.ProviderService;
  const query = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const observations = yield* ProviderSafetyObservations.ProviderSafetyObservations;
  const memorySendGate = yield* ProjectMemorySendGate.ProjectMemorySendGate;
  const settings = yield* ServerSettings.ServerSettingsService;
  const restartSettings = yield* settings.getSettings.pipe(
    Effect.asSome,
    Effect.catch((cause) =>
      Effect.logWarning("could not read restart continuation preference", { cause }).pipe(
        Effect.as(Option.none()),
      ),
    ),
  );
  const continueAfterRestartFor = (projectId: ProjectId) =>
    Option.isSome(restartSettings)
      ? resolveProjectSettings(restartSettings.value, projectId).settings
          .continueThreadsAfterServerUpdate
      : false;

  const liveThreadIds = new Set(
    (yield* providerService.listSessions()).map((session) => session.threadId),
  );
  const { threads } = yield* query.getCommandReadModel();
  // Provider startup can report ready before the continuation is submitted.
  // Find those markers in one read rather than querying every idle thread.
  const preparedThreadIds = new Set(
    (yield* directory.listBindings().pipe(
      Effect.catch((cause) =>
        Effect.logWarning("failed to read prepared provider continuations", { cause }).pipe(
          Effect.andThen(
            Effect.forEach(
              threads.filter(
                (thread) => thread.session?.status === "ready" && !liveThreadIds.has(thread.id),
              ),
              (thread) =>
                directory.getBinding(thread.id).pipe(Effect.orElseSucceed(() => Option.none())),
            ),
          ),
          Effect.map((bindings) =>
            bindings.flatMap((binding) => (Option.isSome(binding) ? [binding.value] : [])),
          ),
        ),
      ),
    ))
      .filter(
        (binding) =>
          readServerUpdateContinuationTurnId(binding.runtimePayload) !== null &&
          readRuntimePayload(binding.runtimePayload).activeTurnId === null &&
          readRuntimePayload(binding.runtimePayload).continueAfterServerUpdatePrepared === true,
      )
      .map((binding) => binding.threadId),
  );
  const orphanedThreads = threads.filter(
    (thread) =>
      thread.session !== null &&
      (thread.session.status === "starting" ||
        thread.session.status === "running" ||
        thread.session.activeTurnId !== null ||
        (thread.session.status === "ready" && preparedThreadIds.has(thread.id))) &&
      !liveThreadIds.has(thread.id),
  );

  for (const thread of orphanedThreads) {
    const session = thread.session;
    if (session === null) {
      continue;
    }
    const binding = yield* directory.getBinding(thread.id).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterrupts(cause),
        (cause) =>
          Effect.logWarning("failed to read orphaned provider session directory binding", {
            threadId: thread.id,
            cause,
          }).pipe(Effect.as(Option.none())),
      ),
    );
    const continuationMarkerPresent =
      Option.isSome(binding) && hasServerUpdateContinuationMarker(binding.value.runtimePayload);
    const continuationTurnId = Option.isSome(binding)
      ? readServerUpdateContinuationTurnId(binding.value.runtimePayload)
      : null;
    const continuationMarked =
      continuationTurnId !== null &&
      (session.activeTurnId === null || continuationTurnId === session.activeTurnId) &&
      Option.isSome(binding) &&
      (session.activeTurnId !== null ||
        readRuntimePayload(binding.value.runtimePayload).activeTurnId == null ||
        readRuntimePayload(binding.value.runtimePayload).activeTurnId === continuationTurnId);
    const preparedWhileReady =
      session.status === "ready" &&
      session.activeTurnId === null &&
      continuationMarked &&
      Option.isSome(binding) &&
      readRuntimePayload(binding.value.runtimePayload).activeTurnId === null &&
      readRuntimePayload(binding.value.runtimePayload).continueAfterServerUpdatePrepared === true;
    // Runtime events advance the projection's turn, but not the directory's
    // last admitted turn. Use the projection to identify interrupted work.
    const interruptedByRestart =
      continueAfterRestartFor(thread.projectId) &&
      session.status === "running" &&
      session.activeTurnId !== null &&
      Option.isSome(binding) &&
      binding.value.status === "running" &&
      binding.value.resumeCursor != null;
    // The status is explicit: only the plain orphaned settle (the session
    // simply ended) is "interrupted"; uncertain or unverified settles keep
    // "error" so the user looks.
    const settle = (lastError: string, status: "interrupted" | "error") =>
      Effect.gen(function* () {
        yield* Effect.gen(function* () {
          if (Option.isSome(binding)) {
            yield* directory.upsert({
              ...binding.value,
              status: "stopped",
              runtimePayload: {
                ...readRuntimePayload(binding.value.runtimePayload),
                activeTurnId: null,
                ...(continuationMarkerPresent || interruptedByRestart
                  ? {
                      [SERVER_UPDATE_CONTINUATION_KEY]: null,
                      continueAfterServerUpdatePrepared: null,
                    }
                  : {}),
              },
            });
          }
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterrupts(cause),
            (cause) =>
              Effect.logWarning("failed to reconcile orphaned provider session directory binding", {
                threadId: thread.id,
                cause,
              }),
          ),
        );

        return yield* Effect.gen(function* () {
          const reconciledAt = DateTime.formatIso(yield* DateTime.now);
          yield* orchestrationEngine.dispatch({
            type: "thread.session.set",
            commandId: CommandId.make(yield* crypto.randomUUIDv4),
            threadId: thread.id,
            session: {
              ...session,
              status,
              activeTurnId: null,
              lastError,
              updatedAt: reconciledAt,
            },
            createdAt: reconciledAt,
          });
          return true;
        }).pipe(
          Effect.retry({ times: 1 }),
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterrupts(cause),
            (cause) =>
              Effect.logWarning("failed to settle orphaned provider session projection", {
                threadId: thread.id,
                cause,
              }).pipe(Effect.as(false)),
          ),
        );
      });

    if (
      Option.isSome(binding) &&
      (continuationMarked || interruptedByRestart) &&
      (session.status === "running" || session.status === "starting" || preparedWhileReady) &&
      binding.value.resumeCursor != null &&
      thread.archivedAt === null &&
      thread.deletedAt === null
    ) {
      const turnSafety = yield* checkInterruptedTurn(
        query,
        observations,
        thread.id,
        session.activeTurnId ?? continuationTurnId,
        binding.value.provider === ProviderDriverKind.make("claudeAgent"),
      ).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterrupts(cause),
          (cause) =>
            Effect.logWarning("failed to check interrupted provider turn before continuing", {
              threadId: thread.id,
              cause,
            }).pipe(Effect.as("unverified" as const)),
        ),
      );
      if (turnSafety !== "safe") {
        // Uncertain or unverified, the check could not prove no tool was
        // running, so the settle keeps "error". A crew member's session simply ended.
        if (
          !(yield* settle(
            turnSafety === "uncertain" ? INTERRUPTED_WORK_ERROR : ORPHANED_PROVIDER_SESSION_ERROR,
            turnSafety === "crew member" ? "interrupted" : "error",
          ))
        ) {
          unresolved.push(thread.id);
        }
        continue;
      }

      // A memory hold the ledger already recorded when reconciliation runs
      // settles the candidate before any provider admission: the session
      // reports the fixed hold detail and no token is ever reserved. A hold
      // committed only after this check fences the parked continuation at its
      // own late re-check, still before any provider admission.
      const memorySendHold = yield* memorySendGate.threadHold(thread.id);
      if (Option.isSome(memorySendHold)) {
        if (
          !(yield* settle(
            ProjectMemorySendGate.MEMORY_SEND_HOLD_DETAIL[memorySendHold.value],
            "error",
          ))
        ) {
          unresolved.push(thread.id);
        }
        continue;
      }

      // A continuation token can only be reserved against the real routed
      // instance. There is nothing honest to reserve when the binding lacks
      // one, so the thread takes the same synchronous settle other pre-send
      // failures take instead of a fabricated instance id.
      const providerInstanceId = binding.value.providerInstanceId;
      if (providerInstanceId === undefined) {
        if (!(yield* settle(ORPHANED_PROVIDER_SESSION_ERROR, "interrupted"))) {
          unresolved.push(thread.id);
        }
        continue;
      }

      // The preparation receipt and the captured starting session are what a
      // held cleanup later proves ownership with: the engine re-checks, at its
      // decision point, that this session-set is still the thread's last
      // relevant session or generation-changing event.
      const preparationResumeCursor = binding.value.resumeCursor;
      const prepared = yield* Effect.gen(function* () {
        const preparedMarker = session.activeTurnId ?? continuationTurnId;
        yield* directory.upsert({
          ...binding.value,
          status: "starting",
          runtimePayload: {
            ...readRuntimePayload(binding.value.runtimePayload),
            // Keep recovery durable if this process also exits before sending.
            [SERVER_UPDATE_CONTINUATION_KEY]: preparedMarker,
            continueAfterServerUpdatePrepared: true,
            activeTurnId: null,
          },
        });
        const resumedAt = DateTime.formatIso(yield* DateTime.now);
        const preparationCommandId = CommandId.make(
          `${RESTART_CONTINUATION_COMMAND_PREFIX}${yield* crypto.randomUUIDv4}`,
        );
        const preparedSession = {
          ...session,
          status: "starting",
          activeTurnId: null,
          lastError: null,
          updatedAt: resumedAt,
        } satisfies OrchestrationSession;
        const { sequence } = yield* orchestrationEngine.dispatch({
          type: "thread.session.set",
          // Record the interrupted pre-restart turn before every provider continuation.
          // The prefix preserves that outcome until a turn is explicitly reopened.
          commandId: preparationCommandId,
          threadId: thread.id,
          session: preparedSession,
          createdAt: resumedAt,
        });
        return { sequence, preparationCommandId, preparedSession, preparedMarker } as const;
      }).pipe(Effect.retry({ times: 1 }), Effect.exit);
      if (Exit.isFailure(prepared)) {
        if (Cause.hasInterrupts(prepared.cause)) {
          return yield* Effect.failCause(prepared.cause);
        }
        yield* Effect.logWarning("failed to prepare provider session continuation", {
          threadId: thread.id,
          cause: prepared.cause,
        });
        if (!(yield* settle(ORPHANED_PROVIDER_SESSION_ERROR, "interrupted"))) {
          unresolved.push(thread.id);
        }
        continue;
      }
      const {
        sequence: preparationSequence,
        preparationCommandId,
        preparedSession,
        preparedMarker,
      } = prepared.value;

      // Reserved before the parked send so every held command for this thread
      // is fenced from now until the engine judges release. The token never
      // survives this process; only the engine worker may retire it.
      const token = continuations.reserve(thread.id, providerInstanceId);
      yield* forkParked(
        Effect.gen(function* () {
          // Until the turn is handed to ProviderService.sendTurn, an
          // interruption goes terminal for this token alone — recorded
          // evidence stays, any successor stays untouched — and propagates.
          // The check sits here, where the interrupt is actually observed,
          // not outside the Effect.exit below.
          let handedOff = false;
          const attempt = Effect.gen(function* () {
            const capabilities = yield* providerService.getCapabilities(providerInstanceId);
            // A hold committed after the synchronous pre-check above fences
            // the parked continuation here, before any provider admission.
            const hold = yield* memorySendGate.threadHold(thread.id);
            if (Option.isSome(hold)) {
              // H1: bind the held evidence to the exact command id the cleanup
              // will use, and treat any mismatch as no registration.
              const cleanupCommandId = CommandId.make(yield* crypto.randomUUIDv4);
              continuations.record(token, { kind: "held", commandId: cleanupCommandId });
              const evidence = token.evidence;
              if (evidence?.kind !== "held" || evidence.commandId !== cleanupCommandId) {
                yield* Effect.logWarning("failed to register the held continuation cleanup", {
                  threadId: thread.id,
                });
                return { _tag: "Held", reason: hold.value } as const;
              }

              // H2: stop the binding only while this token still owns the row
              // the preparation wrote; the resume cursor and unrelated payload
              // keys survive the conditional patch.
              const cleared = yield* directory
                .upsertIfCurrent(
                  {
                    threadId: thread.id,
                    provider: binding.value.provider,
                    providerInstanceId: token.providerInstanceId,
                    status: "stopped",
                    runtimePayload: {
                      activeTurnId: null,
                      [SERVER_UPDATE_CONTINUATION_KEY]: null,
                      continueAfterServerUpdatePrepared: null,
                    },
                  },
                  (current) => {
                    if (Option.isNone(current) || !continuations.isLive(token)) {
                      return false;
                    }
                    const row = current.value;
                    const payload = readRuntimePayload(row.runtimePayload);
                    return (
                      row.providerInstanceId === token.providerInstanceId &&
                      row.status === "starting" &&
                      payload[SERVER_UPDATE_CONTINUATION_KEY] === preparedMarker &&
                      payload.continueAfterServerUpdatePrepared === true &&
                      payload.activeTurnId == null &&
                      JSON.stringify(row.resumeCursor) === JSON.stringify(preparationResumeCursor)
                    );
                  },
                )
                .pipe(Effect.retry({ times: 1 }), Effect.exit);
              if (Exit.isFailure(cleared)) {
                if (Cause.hasInterrupts(cleared.cause)) {
                  return yield* Effect.failCause(cleared.cause);
                }
                // Both writes errored, so the binding holds whatever the
                // directory last committed; the projection settle below still
                // runs because this continuation is not being sent either way.
              } else if (!cleared.value) {
                // Ownership left this token: the other writer owns the binding
                // and the projection, so this token only goes terminal.
                yield* Effect.logWarning(
                  "lost the continuation binding while clearing it. Continue in a new thread.",
                  { threadId: thread.id },
                );
                token.revoked = true;
                return { _tag: "Held", reason: hold.value } as const;
              }

              // H3: the engine re-proves at its decision point that the
              // preparation is still the thread's last relevant session or
              // generation-changing event, commits the fixed hold detail, and
              // retires exactly this token — never a successor.
              const settledAt = DateTime.formatIso(yield* DateTime.now);
              const settled = yield* orchestrationEngine
                .dispatch(
                  {
                    type: "thread.session.set",
                    commandId: cleanupCommandId,
                    threadId: thread.id,
                    session: {
                      ...preparedSession,
                      status: "error",
                      activeTurnId: null,
                      lastError: ProjectMemorySendGate.MEMORY_SEND_HOLD_DETAIL[hold.value],
                      updatedAt: settledAt,
                    },
                    createdAt: settledAt,
                  },
                  {
                    continuationSettlement: {
                      token,
                      preparationSequence,
                      preparationCommandId,
                    },
                  },
                )
                .pipe(Effect.retry({ times: 1 }), Effect.exit);
              if (Exit.isFailure(settled)) {
                if (Cause.hasInterrupts(settled.cause)) {
                  return yield* Effect.failCause(settled.cause);
                }
                yield* Effect.logWarning(
                  "could not settle the held continuation. Continue in a new thread. Restarting the server will re-check it.",
                  { threadId: thread.id },
                );
                token.revoked = true;
              }
              return { _tag: "Held", reason: hold.value } as const;
            }
            handedOff = true;
            const turn = yield* providerService.sendTurn(
              {
                threadId: thread.id,
                ...(capabilities.promptlessTurnContinuation === true
                  ? { continuation: true }
                  : { input: SERVER_UPDATE_CONTINUATION_PROMPT }),
                interactionMode: thread.interactionMode,
              },
              { continuation: token },
            );
            return { _tag: "Sent", turnId: turn.turnId } as const;
          });
          const sendExit = yield* Effect.exit(
            attempt.pipe(
              Effect.onExit((exit) =>
                handedOff || Exit.isSuccess(exit) || !Cause.hasInterrupts(exit.cause)
                  ? Effect.void
                  : Effect.sync(() => {
                      token.revoked = true;
                    }),
              ),
            ),
          );
          if (Exit.isSuccess(sendExit)) {
            if (sendExit.value._tag === "Sent") {
              // The provider's final binding write already cleared the
              // continuation markers; the returned turn id is the evidence the
              // engine must later see committed before it releases the hold.
              continuations.record(token, { kind: "returned", turnId: sendExit.value.turnId });
            }
            return;
          }
          // A pre-handoff interruption went terminal for this token in the
          // cleanup above and must stay interrupted, not become a quiet
          // success or a failure record.
          if (!handedOff && Cause.hasInterrupts(sendExit.cause)) {
            return yield* Effect.failCause(sendExit.cause);
          }
          if (Cause.hasInterruptsOnly(sendExit.cause)) {
            // Interrupted parked work records nothing: the hold simply stays.
            return;
          }
          yield* Effect.logWarning("failed to continue provider session after server restart", {
            threadId: thread.id,
            cause: sendExit.cause,
          });
          // A parked failure writes nothing to the session or the directory —
          // the failure proves nothing about what the provider saw, so the
          // hold stays and the evidence says only why it can no longer release
          // on its own.
          continuations.record(
            token,
            hasProviderContinuationRevokedFailure(sendExit.cause)
              ? { kind: "revoked" }
              : { kind: "unverified" },
          );
        }),
      );
      continue;
    }

    if (
      !(yield* settle(
        session.status === "error" && session.lastError !== null
          ? session.lastError
          : ORPHANED_PROVIDER_SESSION_ERROR,
        session.status === "error" && session.lastError !== null ? "error" : "interrupted",
      ))
    ) {
      unresolved.push(thread.id);
    }
  }
});

export const reconcileProviderSessions = Effect.gen(function* () {
  const unresolved: ThreadId[] = [];
  yield* settleOrphanedProviderSessions(unresolved).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterrupts(cause),
      (cause) =>
        Effect.logWarning("provider session startup reconciliation failed", { cause }).pipe(
          Effect.andThen(new ProviderSessionRecoveryError({ threadIds: unresolved })),
        ),
    ),
  );
  if (unresolved.length > 0) {
    return yield* new ProviderSessionRecoveryError({ threadIds: unresolved });
  }
});

/**
 * A proposal still `accepting` at startup lost its process between the claim and the dispatch
 * result. If its turn-start message reached the thread it was accepted; otherwise nothing ran,
 * so it returns to `pending` for an operating session to decide again. An assistant card is
 * judged by the event log for the wake-up attempt its exchange recorded for that reply.
 */
export const reconcileThreadProposals = Effect.gen(function* () {
  const proposals = yield* Effect.serviceOption(ThreadProposals.ThreadProposals);
  if (Option.isNone(proposals)) return;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const inboxOption = yield* Effect.serviceOption(AssistantInbox);
  const inboxRepository = Option.isSome(inboxOption) ? inboxOption.value.repository : undefined;
  for (const proposal of yield* proposals.value.listAccepting) {
    if (proposal.source === "assistant") {
      // The exchange's wake attempt is this card's only if it is for this reply and not yet
      // settled; otherwise its id belongs to an earlier wake-up, and says nothing about this card.
      const exchange =
        inboxRepository !== undefined && proposal.exchangeId !== null
          ? yield* inboxRepository.load(proposal.exchangeId)
          : undefined;
      const wakeId =
        exchange !== undefined &&
        exchange.wake_message_id !== null &&
        exchange.wake_reply_n === proposal.replyN &&
        exchange.wake_reply_n > exchange.woken_n
          ? exchange.wake_message_id
          : null;
      // Judged from the event log, as the wake reactor does, not from the projection.
      const started =
        inboxRepository !== undefined && wakeId !== null
          ? yield* inboxRepository.wakeWasAccepted(proposal.threadId, approvedWakeCommandId(wakeId))
          : false;
      if (inboxRepository !== undefined && exchange !== undefined && wakeId !== null && started) {
        yield* inboxRepository.settleWake(exchange.id, exchange.wake_reply_n);
        yield* proposals.value.finishAccept({
          proposalId: proposal.proposalId,
          resolvedBySessionId: null,
          messageId: MessageId.make(wakeId),
        });
      } else {
        if (inboxRepository !== undefined && exchange !== undefined && wakeId !== null) {
          yield* inboxRepository.clearBusyWakeAttempt(exchange.id, wakeId);
        }
        yield* proposals.value.revertClaim(proposal.proposalId);
      }
      continue;
    }
    const messageId = proposalMessageId(proposal.proposalId);
    const started = yield* projectionSnapshotQuery.getTurnStartMessage({
      threadId: proposal.threadId,
      messageId,
    });
    if (Option.isSome(started)) {
      yield* proposals.value.finishAccept({
        proposalId: proposal.proposalId,
        resolvedBySessionId: null,
        messageId,
      });
    } else {
      yield* proposals.value.revertClaim(proposal.proposalId);
    }
  }
});

const PENDING_TURN_START_LOST_DETAIL =
  "The server restarted before this message reached the provider. Send it again to continue.";

/**
 * A committed turn start only reaches a reactor through in-memory pub/sub, so
 * a process exit between that commit and the session reaching `starting` loses
 * it without a trace: the session is absent or ready, no orphan scan matches,
 * and the pending row keeps the thread looking engaged. Fail every such start
 * so the user sees it and can send again. Threads a live or engaged session
 * still owns are left alone, and nothing is resent.
 */
export const reconcilePendingTurnStarts = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto;
  const eventStore = yield* OrchestrationEventStore;
  const orchestrationEngine = yield* OrchestrationEngine.OrchestrationEngineService;
  const providerService = yield* ProviderService.ProviderService;
  const query = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const turnRepository = yield* ProjectionTurnRepository.ProjectionTurnRepository;

  const pendingStarts = yield* turnRepository.listPendingTurnStarts();
  if (pendingStarts.length === 0) return;
  const liveThreadIds = new Set(
    (yield* providerService.listSessions()).map((session) => session.threadId),
  );
  const { threads } = yield* query.getCommandReadModel();
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  const head = yield* orchestrationEngine.latestSequence;

  for (const pending of pendingStarts) {
    const thread = threadsById.get(pending.threadId);
    if (thread === undefined || thread.deletedAt !== null || liveThreadIds.has(thread.id)) continue;
    const session = thread.session;
    if (
      session !== null &&
      (session.status === "starting" ||
        session.status === "running" ||
        session.activeTurnId !== null)
    ) {
      continue;
    }
    yield* Effect.gen(function* () {
      const requestSequence = yield* Stream.runFold(
        eventStore.readAggregateRange({
          aggregateKind: "thread",
          aggregateId: thread.id,
          fromSequenceExclusive: 0,
          toSequenceInclusive: head,
        }),
        () => 0,
        (found, event) =>
          event.type === "thread.turn-start-requested" &&
          event.payload.messageId === pending.messageId
            ? event.sequence
            : found,
      );
      if (requestSequence === 0) return;
      const failedAt = DateTime.formatIso(yield* DateTime.now);
      yield* orchestrationEngine.dispatch({
        type: "thread.turn.start.fail",
        commandId: CommandId.make(yield* crypto.randomUUIDv4),
        threadId: thread.id,
        messageId: pending.messageId,
        requestSequence,
        sessionSequence: null,
        restoreStatus: "ready",
        activityId: EventId.make(yield* crypto.randomUUIDv4),
        summary: "Message not sent",
        detail: PENDING_TURN_START_LOST_DETAIL,
        createdAt: failedAt,
        failedAt,
      });
    }).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterrupts(cause),
        (cause) =>
          Effect.logWarning("failed to settle lost pending turn start", {
            threadId: thread.id,
            cause,
          }),
      ),
    );
  }
}).pipe(
  Effect.catchCauseIf(
    (cause) => !Cause.hasInterrupts(cause),
    (cause) => Effect.logWarning("pending turn start startup reconciliation failed", { cause }),
  ),
);

const decodeWorktreeSetupSnapshot = Schema.decodeUnknownOption(WorktreeSetupSnapshot);

/**
 * A worktree bootstrap records its setup snapshot on the thread while it runs
 * and settles it when it finishes. The bootstrap itself lives only in memory,
 * so a process exit mid-setup leaves a `running` record with nobody to finish
 * it. Before the turn started that also strands the persisted user message, so
 * the setup is marked failed and the user is told to send again. After the
 * handoff only an async setup script was still running; its stage is marked
 * failed and the setup settles as done, like any other script failure.
 */
export const reconcileWorktreeSetups = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto;
  const orchestrationEngine = yield* OrchestrationEngine.OrchestrationEngineService;
  const query = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  // The command read model carries no activity bodies; read the setup
  // records directly, live threads only.
  const recordedSetups = yield* query.listActivitiesByKind(WORKTREE_SETUP_ACTIVITY_KIND);
  const interruptedAt = DateTime.formatIso(yield* DateTime.now);

  for (const recorded of recordedSetups) {
    const snapshot = decodeWorktreeSetupSnapshot(recorded.payload);
    if (Option.isNone(snapshot) || snapshot.value.phase !== "running") continue;
    if (recorded.id !== worktreeSetupActivityId(snapshot.value.threadId)) continue;
    const threadId = snapshot.value.threadId;

    const turnStarted = snapshot.value.stages.some(
      (stage) => stage.id === "agent" && stage.status === "done",
    );
    const interrupted: WorktreeSetupSnapshot = {
      ...snapshot.value,
      phase: turnStarted ? "done" : "failed",
      endedAt: interruptedAt,
      error: turnStarted
        ? null
        : "The server restarted before the worktree setup finished. Send the message again.",
      stages: snapshot.value.stages.map((stage) =>
        stage.status === "running" || stage.status === "pending"
          ? {
              ...stage,
              status: "failed",
              endedAt: interruptedAt,
              detail: "interrupted by a server restart",
            }
          : stage,
      ),
      sequence: snapshot.value.sequence + 1,
    };
    yield* orchestrationEngine
      .dispatch({
        type: "thread.activity.append",
        commandId: CommandId.make(yield* crypto.randomUUIDv4),
        threadId,
        activity: {
          id: EventId.make(worktreeSetupActivityId(threadId)),
          tone: "error",
          kind: WORKTREE_SETUP_ACTIVITY_KIND,
          summary: turnStarted
            ? "Setup script interrupted by a server restart"
            : "Worktree setup interrupted by a server restart",
          payload: interrupted,
          turnId: null,
          createdAt: snapshot.value.startedAt,
        },
        createdAt: interruptedAt,
      })
      .pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterrupts(cause),
          (cause) =>
            Effect.logWarning("failed to settle interrupted worktree setup", {
              threadId,
              cause,
            }),
        ),
      );
  }
}).pipe(
  Effect.catchCauseIf(
    (cause) => !Cause.hasInterrupts(cause),
    (cause) => Effect.logWarning("worktree setup startup reconciliation failed", { cause }),
  ),
);

interface StartupOptions {
  readonly activate?: Effect.Effect<void>;
  readonly awaitAuxiliaryParked?: Effect.Effect<void>;
  readonly abort?: (error: ServerRuntimeStartupError) => Effect.Effect<void>;
}

export const autoPullProjects = Effect.fn("autoPullProjects")(function* (
  projects: ReadonlyArray<OrchestrationProjectShell>,
  settings: ServerSettingsValue = DEFAULT_SERVER_SETTINGS,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const workspaceRoots = [
    ...new Set(
      projects
        .filter((project) => resolveProjectSettings(settings, project.id).settings.defaultAutoPull)
        .map((project) => project.workspaceRoot),
    ),
  ];

  yield* Effect.forEach(
    workspaceRoots,
    (cwd) =>
      Effect.gen(function* () {
        const status = yield* git.statusDetails(cwd);
        if (
          !status.isRepo ||
          !status.isDefaultBranch ||
          !status.hasUpstream ||
          status.hasWorkingTreeChanges ||
          status.aheadCount > 0
        ) {
          yield* Effect.logDebug("Skipped automatic project pull", {
            cwd,
            reason: !status.isRepo
              ? "not-a-repository"
              : !status.isDefaultBranch
                ? "not-on-default-branch"
                : !status.hasUpstream
                  ? "no-upstream"
                  : status.hasWorkingTreeChanges
                    ? "working-tree-changes"
                    : "local-commits",
          });
          return;
        }

        if (status.behindCount <= 0) return;

        const result = yield* git.pullCurrentBranch(cwd);
        yield* Effect.logDebug("Automatic project pull completed", {
          cwd,
          status: result.status,
          refName: result.refName,
        });
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Automatic project pull failed", {
            cwd,
            cause,
          }),
        ),
      ),
    { concurrency: 4, discard: true },
  );
});

/** @public Service construction is part of the canonical Effect module API. */
export const make = (options?: StartupOptions) =>
  Effect.gen(function* () {
    const serverConfig = yield* ServerConfig.ServerConfig;
    const keybindings = yield* Keybindings.Keybindings;
    const orchestrationReactor = yield* OrchestrationReactor.OrchestrationReactor;
    const providerSessionReaper = yield* ProviderSessionReaper.ProviderSessionReaper;
    const lifecycleEvents = yield* ServerLifecycleEvents.ServerLifecycleEvents;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
    const projectionSnapshotQuery = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
    const providerSessionDirectory = yield* ProviderSessionDirectory.ProviderSessionDirectory;
    const releaseVerification = yield* ReleaseVerification.ReleaseVerification;
    const selectedChecks = yield* SelectedChecks.SelectedChecks;
    const projectMemorySendLedger = yield* ProjectMemorySendLedger.ProjectMemorySendLedger;
    const crypto = yield* Crypto.Crypto;
    const launcher = yield* ServiceLauncherClient.ServiceLauncherClient;

    const commandGate = yield* makeCommandGate;
    const httpListening = yield* Deferred.make<void>();
    const reactorScope = yield* Scope.make("sequential");

    const syncAutoPullProjects = projectionSnapshotQuery.getShellSnapshot().pipe(
      Effect.flatMap((snapshot) =>
        serverSettings.getSettings.pipe(
          Effect.flatMap((settings) => autoPullProjects(snapshot.projects, settings)),
        ),
      ),
      Effect.catch((cause) =>
        Effect.logWarning("Failed to load projects for automatic pull", { cause }),
      ),
    );

    yield* Effect.addFinalizer(() => Scope.close(reactorScope, Exit.void));

    const startup = Effect.gen(function* () {
      yield* Effect.logDebug("startup phase: starting keybindings runtime");
      yield* runStartupPhase(
        "keybindings.start",
        keybindings.start.pipe(
          Effect.catch((error) =>
            Effect.logWarning("failed to start keybindings runtime", {
              path: error.configPath,
              detail: error.detail,
              cause: error.cause,
            }),
          ),
        ),
      );

      yield* Effect.logDebug("startup phase: starting server settings runtime");
      yield* runStartupPhase(
        "settings.start",
        serverSettings.start.pipe(
          Effect.catch((error) =>
            Effect.logWarning("failed to start server settings runtime", {
              path: error.settingsPath,
              operation: error.operation,
              providerInstanceId: error.providerInstanceId,
              environmentVariable: error.environmentVariable,
              cause: error.cause,
            }),
          ),
        ),
      );

      yield* Effect.logDebug("startup phase: parking orchestration roots at activation");
      yield* runStartupPhase(
        "reactors.start",
        Effect.gen(function* () {
          yield* orchestrationReactor.start().pipe(Scope.provide(reactorScope));
          yield* providerSessionReaper.start().pipe(Scope.provide(reactorScope));
        }),
      );

      // Before any continuation or command can admit a memory send. This
      // converts every other owner's pending row; it is not proof that owner died.
      yield* runStartupPhase(
        "project-memory-sends.reconcile",
        DateTime.now.pipe(
          Effect.flatMap((now) => projectMemorySendLedger.reconcileOtherOwners({ now })),
        ),
      );

      yield* runStartupPhase("provider-sessions.reconcile", reconcileProviderSessions);
      yield* runStartupPhase("pending-turn-starts.reconcile", reconcilePendingTurnStarts);
      yield* runStartupPhase("thread-proposals.reconcile", reconcileThreadProposals);
      yield* runStartupPhase("thread-proposals.dead-sessions", withdrawProposalsOfDeadSessions);
      yield* forkParked(watchRevokedSessions.pipe(Effect.ignoreCause({ log: true })));
      yield* runStartupPhase("worktree-setups.reconcile", reconcileWorktreeSetups);
      // Before commands open, so a new run cannot meet a stale `running` record.
      yield* runStartupPhase("release-verifications.reconcile", releaseVerification.reconcile);
      yield* runStartupPhase("selected-checks.reconcile", selectedChecks.reconcile);

      yield* Effect.logDebug("startup phase: syncing clean projects");
      yield* runStartupPhase("projects.auto-pull", syncAutoPullProjects);

      const welcomeBase = yield* resolveWelcomeBase;
      const environment = yield* serverEnvironment.getDescriptor;
      yield* Effect.logDebug("startup phase: preparing welcome payload");

      if (serverConfig.autoBootstrapProjectFromCwd) {
        yield* forkParked(
          runStartupPhase(
            "welcome.autobootstrap",
            Effect.gen(function* () {
              const bootstrapCompletion = yield* completeAutoBootstrapWelcome(
                resolveAutoBootstrapWelcomeTargets.pipe(
                  Effect.provideService(Crypto.Crypto, crypto),
                ),
              );

              yield* Effect.logDebug(
                "startup phase: publishing completed bootstrap welcome event",
                {
                  environmentId: environment.environmentId,
                  cwd: welcomeBase.cwd,
                  projectName: welcomeBase.projectName,
                  ...bootstrapCompletion,
                },
              );
              yield* lifecycleEvents.publish({
                version: 1,
                type: "welcome",
                payload: {
                  environment,
                  ...welcomeBase,
                  ...bootstrapCompletion,
                },
              });
            }).pipe(Effect.ignoreCause({ log: true })),
          ),
        );
      }

      yield* forkParked(
        Effect.gen(function* () {
          yield* Effect.logDebug("startup phase: recording startup heartbeat");
          yield* recordStartupHeartbeat.pipe(
            Effect.annotateSpans({ "startup.phase": "heartbeat.record" }),
            Effect.withSpan("server.startup.heartbeat.record"),
            Effect.ignoreCause({ log: true }),
          );
          if (serverConfig.startupPresentation === "headless") {
            const accessInfo = yield* issueHeadlessServeAccessInfo();
            yield* runStartupPhase(
              "headless.output",
              Console.log(formatHeadlessServeOutput(accessInfo)),
            );
          } else {
            const startupBrowserTarget = yield* resolveStartupBrowserTarget;
            if (serverConfig.mode !== "desktop") {
              yield* Effect.logInfo(
                "Authentication required. Open OOP using the pairing URL.",
              ).pipe(Effect.annotateLogs({ pairingUrl: startupBrowserTarget }));
            }
            yield* runStartupPhase("browser.open", maybeOpenBrowser(startupBrowserTarget));
          }
        }),
      );

      yield* Effect.logDebug("startup phase: waiting for http listener");
      yield* runStartupPhase("http.wait", Deferred.await(httpListening));
      yield* runStartupPhase(
        "auxiliary-roots.parked",
        options?.awaitAuxiliaryParked ?? Effect.void,
      );

      // This is the prepared boundary. Every dependency has been acquired and
      // every runtime root has confirmed that it is parked before this request.
      const updateOutcome = yield* launcher.prepareTrial;
      yield* runStartupPhase(
        "welcome.publish",
        lifecycleEvents.publish({
          version: 1,
          type: "welcome",
          payload: {
            environment,
            ...welcomeBase,
            bootstrapStatus: serverConfig.autoBootstrapProjectFromCwd ? "pending" : "complete",
          },
        }),
      );
      yield* options?.activate ?? Effect.void;

      yield* Effect.logDebug("Accepting commands");
      yield* commandGate.signalCommandReady;
      yield* runStartupPhase(
        "ready.publish",
        lifecycleEvents.publish({
          version: 1,
          type: "ready",
          payload: {
            at: DateTime.formatIso(yield* DateTime.now),
            environment,
            ...(updateOutcome === undefined ? {} : { updateOutcome }),
          },
        }),
      );
      yield* Effect.logDebug("startup phase: complete");
      yield* flushCompileCache;
    }).pipe(
      Effect.annotateSpans({
        "server.mode": serverConfig.mode,
        "server.port": serverConfig.port,
        "server.host": serverConfig.host ?? "default",
      }),
      Effect.withSpan("server.startup", { kind: "server", root: true }),
    );

    yield* Effect.forkScoped(
      Effect.exit(startup).pipe(
        Effect.flatMap((startupExit) => {
          if (Exit.isSuccess(startupExit)) return Effect.void;
          const error = new ServerRuntimeStartupError({
            mode: serverConfig.mode,
            host: serverConfig.host ?? null,
            port: serverConfig.port,
            cause: startupExit.cause,
          });
          return Effect.logError("server runtime startup failed", {
            cause: startupExit.cause,
          }).pipe(
            Effect.andThen(commandGate.failCommandReady(error)),
            Effect.andThen(options?.abort?.(error) ?? Effect.void),
          );
        }),
      ),
    );

    return {
      awaitCommandReady: commandGate.awaitCommandReady,
      markHttpListening: Deferred.succeed(httpListening, undefined),
      markRunningProviderSessionsForContinuation: markRunningProviderSessionsForContinuation.pipe(
        Effect.provideService(
          ProjectionSnapshotQuery.ProjectionSnapshotQuery,
          projectionSnapshotQuery,
        ),
        Effect.provideService(
          ProviderSessionDirectory.ProviderSessionDirectory,
          providerSessionDirectory,
        ),
      ),
      clearProviderSessionContinuationMarkers: (threadIds) =>
        clearProviderSessionContinuationMarkers(threadIds).pipe(
          Effect.provideService(
            ProviderSessionDirectory.ProviderSessionDirectory,
            providerSessionDirectory,
          ),
        ),
      enqueueCommand: commandGate.enqueueCommand,
    } satisfies ServerRuntimeStartup["Service"];
  });

export const layerWithOptions = (options?: StartupOptions) =>
  Layer.effect(ServerRuntimeStartup, make(options));

export const layer = layerWithOptions();
