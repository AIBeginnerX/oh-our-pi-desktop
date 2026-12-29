import {
  ApprovalRequestId,
  type GrokSettings,
  type RuntimeMode,
  EventId,
  type ProviderApprovalDecision,
  type ProviderRuntimeEvent,
  type ProviderSession,
  type ProviderUserInputAnswers,
  ProviderDriverKind,
  ProviderInstanceId,
  RuntimeRequestId,
  type ThreadId,
  TurnId,
} from "@t3tools/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Clock from "effect/Clock";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as ChildProcessSpawner from "effect/unstable/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import { buildRuntimeInstructions } from "../RuntimeInstructions.ts";
import * as McpProviderSession from "../../mcp/McpProviderSession.ts";
import { isServerShuttingDown } from "../../serverShutdown.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../Errors.ts";
import {
  acpSignedOutDetail,
  judgePublishAdmission,
  mapAcpToAdapterError,
} from "../acp/AcpAdapterSupport.ts";
import type * as AcpSessionRuntime from "../acp/AcpSessionRuntime.ts";
import { acpTurnTokenUsageFromPromptResponses } from "../acp/AcpTurnTokenUsage.ts";
import {
  makeAcpAssistantItemEvent,
  makeAcpContentDeltaEvent,
  makeAcpPlanUpdatedEvent,
  makeAcpRequestOpenedEvent,
  makeAcpRequestResolvedEvent,
  makeAcpToolCallEvent,
} from "../acp/AcpCoreRuntimeEvents.ts";
import { applyAcpReasoningOption } from "../acp/AcpReasoningOption.ts";
import { parsePermissionRequest } from "../acp/AcpRuntimeModel.ts";
import { makeAcpNativeLoggerFactory } from "../acp/AcpNativeLogging.ts";
import {
  applyAcpConfigOptionModelSelection,
  applyGrokAcpModelSelection,
  sessionSelectsModelByConfigOption,
  currentGrokModelIdFromSessionSetup,
  currentGrokReasoningEffortFromSessionSetup,
  makeGrokAcpRuntime,
  type AcpAgentLaunch,
  normalizeGrokReasoningEffort,
  resolveGrokAcpBaseModelId,
} from "../acp/GrokAcpSupport.ts";
import {
  buildGrokBackgroundTaskEvents,
  type GrokBackgroundTaskRecord,
} from "../acp/XAiBackgroundTasks.ts";
import {
  extractGrokPlanMarkdownFromToolCallData,
  extractXAiAskUserQuestions,
  extractXAiExitPlanMarkdown,
  makeXAiAskUserQuestionCancelledResponse,
  makeXAiAskUserQuestionResponse,
  makeXAiExitPlanModeCapturedResponse,
  promptResponseHasMissingXAiStopReason,
  XAiAskUserQuestionRequest,
  XAiExitPlanModeRequest,
} from "../acp/XAiAcpExtension.ts";
import { type GrokAdapterShape } from "../Services/GrokAdapter.ts";
import { type EventNdjsonLogger, makeEventNdjsonLogger } from "./EventNdjsonLogger.ts";
import { settlePendingApprovalsAsCancelled } from "./pendingApprovals.ts";

const encodeUnknownJsonStringExit = Schema.encodeUnknownExit(Schema.fromJsonString(Schema.Unknown));

const GROK_PROVIDER = ProviderDriverKind.make("grok");
const GROK_RESUME_VERSION = 1 as const;
const NANOS_PER_MILLI = 1_000_000n;
// ACP does not expose Grok's private `streaming_reasoning` phase. Once it has
// emitted standard ACP progress, ten silent minutes is long enough to avoid
// treating legitimate reasoning as a stalled stream.
const DEFAULT_GROK_TURN_INACTIVITY_TIMEOUT_MS = 10 * 60 * 1_000;
// A tool can legitimately run without emitting text for much longer than
// reasoning. It still needs a deadline so a lost tool update cannot leave the
// turn working forever.
const DEFAULT_GROK_ACTIVE_TOOL_INACTIVITY_TIMEOUT_MS = 30 * 60 * 1_000;

function encodeJsonStringForDiagnostics(input: unknown): string | undefined {
  const result = encodeUnknownJsonStringExit(input);
  return Exit.isSuccess(result) ? result.value : undefined;
}

export interface GrokAdapterLiveOptions {
  readonly environment?: NodeJS.ProcessEnv;
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: EventNdjsonLogger;
  readonly instanceId?: ProviderInstanceId;
  /** Override the conservative ACP turn liveness timeout in focused tests. */
  readonly turnInactivityTimeoutMs?: number;
  /** Override the longer active-tool liveness timeout in focused tests. */
  readonly activeToolInactivityTimeoutMs?: number;
  /**
   * Drive another ACP agent through this adapter (MiniMax Code, ZCode): its driver kind, how to
   * launch it for a runtime mode, the product slug that means "keep the session's current model",
   * and the harness name the model is told it runs in.
   */
  readonly driverKind?: ProviderDriverKind;
  /** The provider's name in user-facing messages; defaults to "Grok". */
  readonly providerLabel?: string;
  readonly launch?: (runtimeMode: RuntimeMode | undefined) => AcpAgentLaunch;
  readonly productModelSlug?: string;
  readonly harnessLabel?: string;
  /** The agent's sign-in command, named in the error when its session reports it is signed out. */
  readonly signInCommand?: string;
  /**
   * The user's standing instructions from settings, read per turn so a change
   * applies to the next turn. The driver supplies a fail-safe reader.
   */
  readonly agentInstructions?: Effect.Effect<string>;
  /** Defaults to the process-wide marker; tests inject their own. See `serverShutdown`. */
  readonly isShuttingDown?: () => boolean;
}

interface PendingApproval {
  readonly decision: Deferred.Deferred<ProviderApprovalDecision>;
}

type PendingUserInputResolution =
  | { readonly _tag: "answered"; readonly answers: ProviderUserInputAnswers }
  | { readonly _tag: "cancelled" };

interface PendingUserInput {
  readonly resolution: Deferred.Deferred<PendingUserInputResolution>;
}

interface GrokTurnLivenessSignal {
  readonly turnId: TurnId;
}

interface GrokSessionContext {
  readonly threadId: ThreadId;
  readonly acpSessionId: string;
  /** Monotonic identity of this context; every recreation consumes the next. */
  readonly generation: number;
  session: ProviderSession;
  readonly scope: Scope.Closeable;
  readonly acp: AcpSessionRuntime.AcpSessionRuntime["Service"];
  notificationFiber: Fiber.Fiber<void, never> | undefined;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  readonly pendingUserInputs: Map<ApprovalRequestId, PendingUserInput>;
  turns: Array<{ id: TurnId; items: Array<unknown> }>;
  lastPlanFingerprint: string | undefined;
  /** The runtime note already in this session's conversation; resent only when it changes. */
  sentRuntimeInstructions?: string;
  /**
   * Latest plan.md body + turn it was emitted for. Dedupe is turn-scoped so a
   * later turn re-proposing the same text still gets a new proposed-plan card.
   */
  lastKnownProposedPlanMarkdown: string | undefined;
  lastKnownProposedPlanTurnId: TurnId | undefined;
  /** True after enter_plan_mode until the turn ends or exit_plan_mode resolves. */
  planModeActive: boolean;
  activeTurnId: TurnId | undefined;
  /** Turns already interrupted; late prompt RPCs must not resurrect them. */
  interruptedTurnIds: Set<TurnId>;
  /** Number of sendTurn prompts currently in flight or being prepared.
   * >0 means a turn is actively running, so a new sendTurn is a steer that
   * cancels the in-flight prompt and continues the same turn. Only the last
   * remaining prompt settles the turn. */
  promptsInFlight: number;
  /** A completion withheld while another prompt was still counted; emitted
   * when the last prompt leaves without completing the turn itself (a refused
   * steer), dropped when it completes the turn. */
  pendingCompletion: Extract<ProviderRuntimeEvent, { type: "turn.completed" }> | undefined;
  /** The turn whose turn.started has been published. The send that first gets a
   * turn admitted announces it, whether it opened the turn or joined it as a
   * steer after the opening send was refused. */
  announcedTurnId: TurnId | undefined;
  /** Monotonic id assigned to each sendTurn. Steers discard older epochs. */
  promptEpoch: number;
  /** Prompt epochs below this value must not start an ACP session/prompt. */
  discardBeforeEpoch: number;
  /** Serializes cancel-then-prompt so a steer cannot miss or hit the wrong RPC. */
  readonly promptLifecycle: Semaphore.Semaphore;
  readonly livenessSignals: Queue.Queue<GrokTurnLivenessSignal>;
  livenessTurnId: TurnId | undefined;
  lastTurnActivityAtNanos: bigint | undefined;
  readonly activeToolCallIds: Set<string>;
  livenessUpdatesInFlight: number;
  /** Prompt RPCs that returned before their turn settlement acquired the lock. */
  promptResponsesReady: number;
  currentModelId: string | undefined;
  currentReasoningEffort: string | undefined;
  /** The agent selects models through its `model` config option, not `session/set_model`. */
  readonly configOptionModel: boolean;
  stopped: boolean;
  /** Live monitor/shell identities and their originating turns. */
  readonly backgroundTasks: Map<string, GrokBackgroundTaskRecord>;
}

function settlePendingUserInputsAsCancelled(
  pendingUserInputs: ReadonlyMap<ApprovalRequestId, PendingUserInput>,
): Effect.Effect<void> {
  return Effect.forEach(
    Array.from(pendingUserInputs.values()),
    (pending) => Deferred.succeed(pending.resolution, { _tag: "cancelled" }).pipe(Effect.ignore),
    { discard: true },
  );
}

function appendPromptResultToTurn(
  ctx: GrokSessionContext,
  turnId: TurnId,
  promptParts: ReadonlyArray<EffectAcpSchema.ContentBlock>,
  result: EffectAcpSchema.PromptResponse,
): void {
  const existingTurnRecord = ctx.turns.find((turn) => turn.id === turnId);
  ctx.turns = existingTurnRecord
    ? ctx.turns.map((turn) =>
        turn.id === turnId
          ? { ...turn, items: [...turn.items, { prompt: promptParts, result }] }
          : turn,
      )
    : [...ctx.turns, { id: turnId, items: [{ prompt: promptParts, result }] }];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const resolveNotificationTurnId = (ctx: GrokSessionContext): TurnId | undefined => ctx.activeTurnId;

const resolveCallbackTurnId = (ctx: GrokSessionContext): TurnId | undefined => ctx.activeTurnId;

function clearProposedPlanFallback(ctx: GrokSessionContext): void {
  ctx.lastKnownProposedPlanMarkdown = undefined;
  ctx.lastKnownProposedPlanTurnId = undefined;
  ctx.planModeActive = false;
}

/** Detect Grok's enter_plan_mode tool call from ACP tool state. */
export function isGrokEnterPlanModeToolCall(toolCall: {
  readonly title?: string;
  readonly data: Record<string, unknown>;
}): boolean {
  const title = toolCall.title?.trim().toLowerCase() ?? "";
  if (
    title === "enter_plan_mode" ||
    title === "plan: enter" ||
    title === "plan mode entered" ||
    title.includes("enter_plan_mode")
  ) {
    return true;
  }
  const rawInput = toolCall.data.rawInput;
  if (isRecord(rawInput) && rawInput.variant === "EnterPlanMode") {
    return true;
  }
  return false;
}

/** Failed enter_plan_mode must not leave planModeActive stuck on. */
export function nextGrokPlanModeActive(
  currentlyActive: boolean,
  toolCall: {
    readonly title?: string;
    readonly status?: "pending" | "inProgress" | "completed" | "failed";
    readonly data: Record<string, unknown>;
  },
): boolean {
  if (!isGrokEnterPlanModeToolCall(toolCall)) {
    return currentlyActive;
  }
  if (toolCall.status === "failed") {
    return false;
  }
  if (toolCall.status === "completed" || toolCall.status === "inProgress") {
    return true;
  }
  return currentlyActive;
}

const resolveSessionCallbackTurnId = (
  sessions: ReadonlyMap<ThreadId, GrokSessionContext>,
  threadId: ThreadId,
): TurnId | undefined => {
  const ctx = sessions.get(threadId);
  return ctx ? resolveCallbackTurnId(ctx) : undefined;
};

function parseGrokResume(raw: unknown): { sessionId: string } | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.schemaVersion !== GROK_RESUME_VERSION) return undefined;
  if (typeof raw.sessionId !== "string" || !raw.sessionId.trim()) return undefined;
  return { sessionId: raw.sessionId.trim() };
}

export function selectGrokPermissionOptionId(
  request: EffectAcpSchema.RequestPermissionRequest,
  decision: Exclude<ProviderApprovalDecision, "cancel">,
): string | undefined {
  const preferredKind =
    decision === "acceptForSession"
      ? "allow_always"
      : decision === "accept"
        ? "allow_once"
        : "reject_once";
  const preferred = request.options.find((entry) => entry.kind === preferredKind);
  const preferredId = preferred?.optionId.trim();
  if (preferredId) {
    return preferredId;
  }
  // Grok 4.6 often omits allow_always. T3 still offers "Always allow this session".
  if (decision === "acceptForSession") {
    const once = request.options.find((entry) => entry.kind === "allow_once");
    const onceId = once?.optionId.trim();
    if (onceId) {
      return onceId;
    }
  }
  return undefined;
}

function selectAutoApprovedPermissionOption(
  request: EffectAcpSchema.RequestPermissionRequest,
): string | undefined {
  return (
    selectGrokPermissionOptionId(request, "acceptForSession") ??
    selectGrokPermissionOptionId(request, "accept")
  );
}

function completedStopReasonFromPromptResponse(
  response: EffectAcpSchema.PromptResponse | undefined,
): EffectAcpSchema.StopReason | null {
  if (response === undefined || promptResponseHasMissingXAiStopReason(response)) {
    return null;
  }
  return response.stopReason;
}

export function grokPromptSettlementBelongsToContext(input: {
  readonly liveAcpSessionId: string;
  readonly expectedAcpSessionId: string;
  readonly liveActiveTurnId: TurnId | undefined;
  readonly liveSessionActiveTurnId: TurnId | undefined;
  readonly turnId: TurnId;
}): boolean {
  return (
    input.liveAcpSessionId === input.expectedAcpSessionId &&
    (input.liveActiveTurnId === input.turnId || input.liveSessionActiveTurnId === input.turnId)
  );
}

const FAILURE_REASON_LIMIT = 300;

/**
 * A one-line reason for a prompt that died outside the ACP error channel, such as a runtime
 * relaying an upstream HTML error page. Markup and entities are dropped and the text is capped.
 */
export function describeAcpPromptFailure(label: string, defect: unknown): string {
  const raw = defect instanceof Error ? defect.message : typeof defect === "string" ? defect : "";
  const reason = raw
    .replace(/<[^>]*>/g, " ")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&(amp|lt|gt|quot);/g, (_, name: string) =>
      name === "amp" ? "&" : name === "lt" ? "<" : name === "gt" ? ">" : '"',
    )
    .replace(/\s+/g, " ")
    .trim();
  if (/LLM request timed out: no response from the provider/i.test(reason)) {
    return `${label} got no response from the model provider in time. The provider may be busy; send the message again or pick another model.`;
  }
  if (reason.length === 0) return `${label} prompt request failed.`;
  const short =
    reason.length > FAILURE_REASON_LIMIT ? `${reason.slice(0, FAILURE_REASON_LIMIT - 1)}…` : reason;
  return `${label} request failed: ${short}`;
}

export function makeGrokAdapter(grokSettings: GrokSettings, options?: GrokAdapterLiveOptions) {
  const PROVIDER = options?.driverKind ?? GROK_PROVIDER;
  const LABEL = options?.providerLabel ?? "Grok";
  const productModelSlug = options?.productModelSlug;
  const harnessLabel = options?.harnessLabel ?? "Grok";
  const isShuttingDown = options?.isShuttingDown ?? isServerShuttingDown;
  const baseModelId = (model: string | null | undefined) =>
    resolveGrokAcpBaseModelId(
      productModelSlug !== undefined && model?.trim() === productModelSlug ? undefined : model,
    );
  return Effect.gen(function* () {
    const boundInstanceId = options?.instanceId ?? ProviderInstanceId.make("grok");
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const ownerScope = yield* Effect.scope;
    const serverConfig = yield* Effect.service(ServerConfig);
    const crypto = yield* Crypto.Crypto;
    const nativeEventLogger =
      options?.nativeEventLogger ??
      (options?.nativeEventLogPath !== undefined
        ? yield* makeEventNdjsonLogger(options.nativeEventLogPath, { stream: "native" })
        : undefined);
    const managedNativeEventLogger =
      options?.nativeEventLogger === undefined ? nativeEventLogger : undefined;
    const makeAcpNativeLoggers = yield* makeAcpNativeLoggerFactory();
    const hostPlatform = yield* HostProcessPlatform;
    const hostEnvironment = yield* HostProcessEnvironment;
    const grokPlanPathHost = {
      platform: hostPlatform,
      environment: options?.environment ?? hostEnvironment,
    };

    const sessions = new Map<ThreadId, GrokSessionContext>();
    // Every context recreation — a fresh start, a resume, or a replacement of
    // an open session — consumes the next generation; see
    // GrokSessionContext.generation. Resume reuses the provider's session id in
    // a new runtime, so the generation is the only identity that distinguishes
    // the context a memory observation was captured on.
    let nextSessionGeneration = 0;
    const threadLocksRef = yield* SynchronizedRef.make(new Map<string, Semaphore.Semaphore>());
    const runtimeEventPubSub = yield* PubSub.unbounded<ProviderRuntimeEvent>();
    const requestedTurnInactivityTimeoutMs = options?.turnInactivityTimeoutMs;
    const turnInactivityTimeoutMs =
      typeof requestedTurnInactivityTimeoutMs === "number" &&
      Number.isFinite(requestedTurnInactivityTimeoutMs)
        ? Math.max(1, Math.floor(requestedTurnInactivityTimeoutMs))
        : DEFAULT_GROK_TURN_INACTIVITY_TIMEOUT_MS;
    const turnInactivityTimeoutNanos = BigInt(turnInactivityTimeoutMs) * NANOS_PER_MILLI;
    const requestedActiveToolInactivityTimeoutMs = options?.activeToolInactivityTimeoutMs;
    const activeToolInactivityTimeoutMs =
      typeof requestedActiveToolInactivityTimeoutMs === "number" &&
      Number.isFinite(requestedActiveToolInactivityTimeoutMs)
        ? Math.max(1, Math.floor(requestedActiveToolInactivityTimeoutMs))
        : DEFAULT_GROK_ACTIVE_TOOL_INACTIVITY_TIMEOUT_MS;
    const activeToolInactivityTimeoutNanos =
      BigInt(activeToolInactivityTimeoutMs) * NANOS_PER_MILLI;

    const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
    const randomUUIDv4 = crypto.randomUUIDv4.pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "crypto/randomUUIDv4",
            detail: `Failed to generate ${LABEL} runtime identifier.`,
            cause,
          }),
      ),
    );
    const nextEventId = Effect.map(randomUUIDv4, (id) => EventId.make(id));
    const makeEventStamp = () => Effect.all({ eventId: nextEventId, createdAt: nowIso });
    const mapAcpCallbackFailure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new EffectAcpErrors.AcpTransportError({
              detail: `Failed to process ${LABEL} ACP callback.`,
              cause,
            }),
        ),
      );

    const offerRuntimeEvent = (event: ProviderRuntimeEvent) =>
      PubSub.publish(runtimeEventPubSub, event).pipe(Effect.asVoid);

    const getThreadSemaphore = (threadId: string) =>
      SynchronizedRef.modifyEffect(threadLocksRef, (current) => {
        const existing: Option.Option<Semaphore.Semaphore> = Option.fromNullishOr(
          current.get(threadId),
        );
        return Option.match(existing, {
          onNone: () =>
            Semaphore.make(1).pipe(
              Effect.map((semaphore) => {
                const next = new Map(current);
                next.set(threadId, semaphore);
                return [semaphore, next] as const;
              }),
            ),
          onSome: (semaphore) => Effect.succeed([semaphore, current] as const),
        });
      });

    const withThreadLock = <A, E, R>(threadId: string, effect: Effect.Effect<A, E, R>) =>
      Effect.flatMap(getThreadSemaphore(threadId), (semaphore) => semaphore.withPermit(effect));

    const signalTurnLiveness = (ctx: GrokSessionContext, turnId: TurnId) =>
      Queue.offer(ctx.livenessSignals, { turnId }).pipe(Effect.asVoid);

    const beginTurnLiveness = (ctx: GrokSessionContext, turnId: TurnId) =>
      Effect.sync(() => {
        ctx.livenessTurnId = turnId;
        // Do not start a deadline until ACP has made observable progress.
        // Grok's private reasoning phase is not present in the ACP stream.
        ctx.lastTurnActivityAtNanos = undefined;
        ctx.activeToolCallIds.clear();
      });

    const clearTurnLiveness = (ctx: GrokSessionContext) => {
      const turnId = ctx.livenessTurnId;
      ctx.livenessTurnId = undefined;
      ctx.lastTurnActivityAtNanos = undefined;
      ctx.activeToolCallIds.clear();
      ctx.livenessUpdatesInFlight = 0;
      ctx.promptResponsesReady = 0;
      return turnId === undefined ? Effect.void : signalTurnLiveness(ctx, turnId);
    };

    const recordTurnActivity = Effect.fn("GrokAdapter.recordTurnActivity")(function* (
      ctx: GrokSessionContext,
      turnId: TurnId,
      event: Extract<
        AcpSessionRuntime.AcpSessionRuntimeEvent,
        {
          _tag:
            | "AssistantItemStarted"
            | "AssistantItemCompleted"
            | "PlanUpdated"
            | "ToolCallUpdated"
            | "ContentDelta"
            | "ThoughtDelta";
        }
      >,
    ) {
      if (
        ctx.livenessTurnId !== turnId ||
        ((event._tag === "ContentDelta" || event._tag === "ThoughtDelta") &&
          event.text.length === 0)
      ) {
        return;
      }
      ctx.livenessUpdatesInFlight += 1;
      try {
        const activityAtNanos = yield* Clock.monotonicTimeNanos;
        if (ctx.livenessTurnId !== turnId || ctx.interruptedTurnIds.has(turnId)) {
          return;
        }
        if (event._tag === "ToolCallUpdated") {
          if (event.toolCall.status === "completed" || event.toolCall.status === "failed") {
            ctx.activeToolCallIds.delete(event.toolCall.toolCallId);
          } else {
            // A tool update without a terminal status receives a longer
            // deadline so a long-running tool is not mistaken for a stall.
            ctx.activeToolCallIds.add(event.toolCall.toolCallId);
          }
        }
        ctx.lastTurnActivityAtNanos = activityAtNanos;
      } finally {
        // Decrement before signaling. The watchdog treats in-flight updates as a
        // pause; if it consumed a signal while the counter was still > 0 it would
        // wait on the next take with no follow-up wake after this decrement.
        ctx.livenessUpdatesInFlight = Math.max(0, ctx.livenessUpdatesInFlight - 1);
        yield* signalTurnLiveness(ctx, turnId);
      }
    });

    const hasLivenessPause = (ctx: GrokSessionContext) =>
      ctx.pendingApprovals.size > 0 ||
      ctx.pendingUserInputs.size > 0 ||
      ctx.livenessUpdatesInFlight > 0;

    const livenessTimeoutFor = (ctx: GrokSessionContext) =>
      ctx.activeToolCallIds.size > 0
        ? {
            milliseconds: activeToolInactivityTimeoutMs,
            nanos: activeToolInactivityTimeoutNanos,
          }
        : { milliseconds: turnInactivityTimeoutMs, nanos: turnInactivityTimeoutNanos };

    const signalSessionTurnLiveness = (threadId: ThreadId, turnId: TurnId | undefined) => {
      const ctx = sessions.get(threadId);
      return ctx && turnId !== undefined ? signalTurnLiveness(ctx, turnId) : Effect.void;
    };

    const resumeSessionTurnLiveness = Effect.fn("GrokAdapter.resumeSessionTurnLiveness")(function* (
      threadId: ThreadId,
      turnId: TurnId | undefined,
    ) {
      const ctx = sessions.get(threadId);
      if (!ctx || turnId === undefined || ctx.livenessTurnId !== turnId) {
        return;
      }
      // An approval or user-input wait can last longer than the watchdog.
      // Its resolution gives the provider a fresh window to resume output.
      ctx.lastTurnActivityAtNanos = yield* Clock.monotonicTimeNanos;
      yield* signalTurnLiveness(ctx, turnId);
    });

    const refreshSessionTurnLiveness = Effect.fn("GrokAdapter.refreshSessionTurnLiveness")(
      function* (threadId: ThreadId, turnId: TurnId | undefined) {
        const ctx = sessions.get(threadId);
        if (
          !ctx ||
          turnId === undefined ||
          ctx.livenessTurnId !== turnId ||
          ctx.lastTurnActivityAtNanos === undefined
        ) {
          return;
        }
        ctx.lastTurnActivityAtNanos = yield* Clock.monotonicTimeNanos;
        yield* signalTurnLiveness(ctx, turnId);
      },
    );

    const markPromptResponseReady = Effect.fn("GrokAdapter.markPromptResponseReady")(function* (
      threadId: ThreadId,
      acpSessionId: string,
      turnId: TurnId,
    ) {
      const ctx = sessions.get(threadId);
      if (
        ctx &&
        ctx.acpSessionId === acpSessionId &&
        !ctx.stopped &&
        !ctx.interruptedTurnIds.has(turnId) &&
        ctx.livenessTurnId === turnId &&
        ctx.activeTurnId === turnId &&
        ctx.session.activeTurnId === turnId
      ) {
        ctx.promptResponsesReady += 1;
        yield* signalTurnLiveness(ctx, turnId);
      }
    });

    const consumePromptResponseReady = (ctx: GrokSessionContext) => {
      ctx.promptResponsesReady = Math.max(0, ctx.promptResponsesReady - 1);
    };

    /** The turn.completed a settling prompt stands for, if its outcome ends a turn. */
    const settledTurnCompletion = (
      ctx: GrokSessionContext,
      threadId: ThreadId,
      turnId: TurnId,
      options?: {
        readonly errorMessage?: string;
        readonly completedStopReason?: EffectAcpSchema.StopReason | null;
      },
    ) =>
      Effect.gen(function* () {
        if (options?.errorMessage !== undefined) {
          return {
            type: "turn.completed",
            ...(yield* makeEventStamp()),
            provider: PROVIDER,
            threadId,
            turnId,
            payload: { state: "failed", errorMessage: options.errorMessage },
          } satisfies ProviderRuntimeEvent;
        }
        if (options?.completedStopReason === undefined) {
          return undefined;
        }
        const tokenUsage = acpTurnTokenUsageFromPromptResponses(
          ctx.turns.find((turn) => turn.id === turnId)?.items ?? [],
          { hasSubagents: false, completed: options.completedStopReason !== "cancelled" },
        );
        return {
          type: "turn.completed",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId,
          turnId,
          payload: {
            state: options.completedStopReason === "cancelled" ? "cancelled" : "completed",
            stopReason: options.completedStopReason ?? null,
            ...(tokenUsage ? { tokenUsage } : {}),
          },
        } satisfies ProviderRuntimeEvent;
      });

    const settlePromptInFlight = (
      threadId: ThreadId,
      turnId: TurnId,
      expectedAcpSessionId: string,
      options?: {
        readonly errorMessage?: string;
        readonly completedStopReason?: EffectAcpSchema.StopReason | null;
        readonly emitTurnCompletion?: boolean;
        /** Interrupt/cancel: drop every outstanding prompt slot and settle once. */
        readonly settleAllPrompts?: boolean;
      },
    ) =>
      Effect.gen(function* () {
        const liveCtx = sessions.get(threadId);
        if (!liveCtx) {
          return;
        }
        const settlementBelongsToLiveContext = grokPromptSettlementBelongsToContext({
          liveAcpSessionId: liveCtx.acpSessionId,
          expectedAcpSessionId,
          liveActiveTurnId: liveCtx.activeTurnId,
          liveSessionActiveTurnId: liveCtx.session.activeTurnId,
          turnId,
        });
        if (!settlementBelongsToLiveContext) {
          // interruptTurn already consumed every prompt slot for this turn. A
          // late prompt result must neither emit a second terminal event nor
          // consume a slot belonging to a newer turn on the same ACP session.
          if (
            liveCtx.acpSessionId !== expectedAcpSessionId ||
            liveCtx.interruptedTurnIds.has(turnId)
          ) {
            return;
          }
          if (options?.emitTurnCompletion !== false) {
            if (options?.errorMessage !== undefined) {
              yield* offerRuntimeEvent({
                type: "turn.completed",
                ...(yield* makeEventStamp()),
                provider: PROVIDER,
                threadId,
                turnId,
                payload: {
                  state: "failed",
                  errorMessage: options.errorMessage,
                },
              });
            } else if (options?.completedStopReason !== undefined) {
              yield* offerRuntimeEvent({
                type: "turn.completed",
                ...(yield* makeEventStamp()),
                provider: PROVIDER,
                threadId,
                turnId,
                payload: {
                  state: options.completedStopReason === "cancelled" ? "cancelled" : "completed",
                  stopReason: options.completedStopReason ?? null,
                },
              });
            }
          }
          return;
        }
        let settleTurnId = turnId;
        if (options?.settleAllPrompts) {
          liveCtx.promptsInFlight = 0;
          if (liveCtx.activeTurnId !== turnId && liveCtx.session.activeTurnId !== turnId) {
            const fallbackTurnId = liveCtx.activeTurnId ?? liveCtx.session.activeTurnId;
            if (!fallbackTurnId) {
              if (liveCtx.session.status === "running" || liveCtx.session.status === "connecting") {
                const updatedAt = yield* nowIso;
                const { activeTurnId: _activeTurnId, ...readySession } = liveCtx.session;
                liveCtx.activeTurnId = undefined;
                liveCtx.session = {
                  ...readySession,
                  status: "ready",
                  updatedAt,
                };
              }
              yield* clearTurnLiveness(liveCtx);
              return;
            }
            settleTurnId = fallbackTurnId;
          }
        } else {
          const remainingPrompts = Math.max(0, liveCtx.promptsInFlight - 1);
          if (
            remainingPrompts > 0 ||
            liveCtx.activeTurnId !== settleTurnId ||
            liveCtx.session.activeTurnId !== settleTurnId
          ) {
            liveCtx.promptsInFlight = remainingPrompts;
            // A send that completes nothing (refused, skipped, failed to
            // prepare) must not replace what an earlier prompt left behind.
            if (
              remainingPrompts > 0 &&
              options?.emitTurnCompletion !== false &&
              liveCtx.activeTurnId === settleTurnId &&
              liveCtx.session.activeTurnId === settleTurnId
            ) {
              liveCtx.pendingCompletion = yield* settledTurnCompletion(
                liveCtx,
                threadId,
                settleTurnId,
                options,
              );
            }
            return;
          }
          liveCtx.promptsInFlight = remainingPrompts;
        }
        const pendingCompletion = liveCtx.pendingCompletion;
        liveCtx.pendingCompletion = undefined;
        yield* clearTurnLiveness(liveCtx);
        const updatedAt = yield* nowIso;
        const canEmitTurnCompletion =
          liveCtx.session.status === "running" || liveCtx.session.status === "connecting";
        const { activeTurnId: _activeTurnId, ...readySession } = liveCtx.session;
        liveCtx.activeTurnId = undefined;
        // Drop turn-scoped plan fallback so a later empty exit_plan cannot
        // resurrect this turn's markdown as a fresh proposal.
        clearProposedPlanFallback(liveCtx);
        liveCtx.session = {
          ...readySession,
          status: "ready",
          updatedAt,
        };
        if (!canEmitTurnCompletion) {
          return;
        }
        // A refused send completes nothing of its own, so the turn it
        // steered ends with the completion an earlier prompt left behind, or
        // as cancelled when its start went out and nothing was left behind.
        const completion =
          options?.emitTurnCompletion === false
            ? (pendingCompletion ??
              (liveCtx.announcedTurnId === settleTurnId
                ? yield* settledTurnCompletion(liveCtx, threadId, settleTurnId, {
                    completedStopReason: "cancelled",
                  })
                : undefined))
            : yield* settledTurnCompletion(liveCtx, threadId, settleTurnId, options);
        if (completion) {
          yield* offerRuntimeEvent(completion);
        }
      });

    /** Publishes a turn's turn.started once, however many sends carry it. */
    const announceTurnStarted = (
      ctx: GrokSessionContext,
      event: Extract<ProviderRuntimeEvent, { type: "turn.started" }>,
    ) =>
      ctx.announcedTurnId === event.turnId
        ? Effect.void
        : Effect.suspend(() => {
            ctx.announcedTurnId = event.turnId;
            return offerRuntimeEvent(event);
          });

    const isLiveTurn = (ctx: GrokSessionContext, turnId: TurnId) =>
      ctx.promptsInFlight > 0 &&
      ctx.promptsInFlight > ctx.promptResponsesReady &&
      ctx.activeTurnId === turnId &&
      ctx.session.activeTurnId === turnId &&
      (ctx.session.status === "running" || ctx.session.status === "connecting");

    const settleStalledTurn = Effect.fn("GrokAdapter.settleStalledTurn")(function* (
      ctx: GrokSessionContext,
      turnId: TurnId,
    ) {
      return yield* withThreadLock(
        ctx.threadId,
        Effect.gen(function* () {
          const liveCtx = sessions.get(ctx.threadId);
          if (
            liveCtx !== ctx ||
            ctx.stopped ||
            !isLiveTurn(ctx, turnId) ||
            ctx.interruptedTurnIds.has(turnId) ||
            hasLivenessPause(ctx)
          ) {
            return;
          }
          const lastActivityAtNanos = ctx.lastTurnActivityAtNanos;
          if (lastActivityAtNanos === undefined) {
            return;
          }
          const nowNanos = yield* Clock.monotonicTimeNanos;
          if (
            ctx.interruptedTurnIds.has(turnId) ||
            !isLiveTurn(ctx, turnId) ||
            hasLivenessPause(ctx) ||
            nowNanos - lastActivityAtNanos < livenessTimeoutFor(ctx).nanos
          ) {
            return;
          }

          // Mark before cancel/drain so notifications already in flight finish
          // before the terminal event, while late notifications are dropped.
          ctx.interruptedTurnIds.add(turnId);
          yield* Effect.ignore(
            ctx.acp.cancel.pipe(
              Effect.mapError((error) =>
                mapAcpToAdapterError(PROVIDER, ctx.threadId, "session/cancel", error),
              ),
            ),
          );
          yield* Effect.ignore(ctx.acp.drainEvents);
          yield* settlePromptInFlight(ctx.threadId, turnId, ctx.acpSessionId, {
            errorMessage: `${LABEL} ACP turn stalled without content or tool progress for ${livenessTimeoutFor(ctx).milliseconds}ms.`,
            settleAllPrompts: true,
          });
        }),
      );
    });

    const runTurnLivenessWatchdog = Effect.fn("GrokAdapter.runTurnLivenessWatchdog")(function* (
      ctx: GrokSessionContext,
    ) {
      while (true) {
        if (ctx.stopped) {
          return;
        }
        const turnId = ctx.livenessTurnId;
        if (
          turnId === undefined ||
          ctx.interruptedTurnIds.has(turnId) ||
          !isLiveTurn(ctx, turnId) ||
          hasLivenessPause(ctx)
        ) {
          yield* Queue.take(ctx.livenessSignals);
          continue;
        }

        const lastActivityAtNanos = ctx.lastTurnActivityAtNanos;
        if (lastActivityAtNanos === undefined) {
          yield* Queue.take(ctx.livenessSignals);
          continue;
        }
        const nowNanos = yield* Clock.monotonicTimeNanos;
        const remainingNanos = livenessTimeoutFor(ctx).nanos - (nowNanos - lastActivityAtNanos);
        if (remainingNanos <= 0n) {
          yield* settleStalledTurn(ctx, turnId);
          continue;
        }

        const wakeReason = yield* Effect.raceFirst(
          Effect.sleep(Duration.nanos(remainingNanos)).pipe(Effect.as("timeout" as const)),
          Queue.take(ctx.livenessSignals).pipe(Effect.as("activity" as const)),
        );
        if (wakeReason === "timeout") {
          yield* settleStalledTurn(ctx, turnId);
        }
      }
    }, Effect.ignore());

    const logNative = (threadId: ThreadId, method: string, payload: unknown) =>
      Effect.gen(function* () {
        if (!nativeEventLogger) return;
        const observedAt = yield* nowIso;
        yield* nativeEventLogger.write(
          {
            observedAt,
            event: {
              id: yield* randomUUIDv4,
              kind: "notification",
              provider: PROVIDER,
              createdAt: observedAt,
              method,
              threadId,
              payload,
            },
          },
          threadId,
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to write native Grok notification log.", {
            cause,
            threadId,
            method,
          }),
        ),
      );

    const emitPlanUpdate = (
      ctx: GrokSessionContext,
      turnId: TurnId | undefined,
      stamp: { readonly eventId: EventId; readonly createdAt: string },
      payload: {
        readonly explanation?: string | null;
        readonly plan: ReadonlyArray<{
          readonly step: string;
          readonly status: "pending" | "inProgress" | "completed";
        }>;
      },
      rawPayload: unknown,
      method: string,
    ) =>
      Effect.gen(function* () {
        const fingerprint = `${turnId ?? "no-turn"}:${encodeJsonStringForDiagnostics(payload) ?? "[unserializable payload]"}`;
        if (ctx.lastPlanFingerprint === fingerprint) {
          return;
        }
        ctx.lastPlanFingerprint = fingerprint;
        yield* offerRuntimeEvent(
          makeAcpPlanUpdatedEvent({
            stamp,
            provider: PROVIDER,
            threadId: ctx.threadId,
            turnId,
            payload,
            source: "acp.jsonrpc",
            method,
            rawPayload,
          }),
        );
      });

    /** Surface Grok plan.md as T3's proposed-plan card (while writing + on exit). */
    const emitProposedPlanCompleted = (
      ctx: GrokSessionContext,
      turnId: TurnId | undefined,
      stamp: { readonly eventId: EventId; readonly createdAt: string },
      planMarkdown: string,
      raw: { readonly method: string; readonly payload: unknown },
    ) =>
      Effect.gen(function* () {
        const trimmed = planMarkdown.trim();
        if (trimmed.length === 0) {
          ctx.lastKnownProposedPlanMarkdown = "";
          ctx.lastKnownProposedPlanTurnId = turnId;
          return;
        }
        // Turn-scoped dedupe: identical text on a later turn must still emit.
        if (
          ctx.lastKnownProposedPlanMarkdown === trimmed &&
          ctx.lastKnownProposedPlanTurnId === turnId
        ) {
          return;
        }
        ctx.lastKnownProposedPlanMarkdown = trimmed;
        ctx.lastKnownProposedPlanTurnId = turnId;
        yield* offerRuntimeEvent({
          type: "turn.proposed.completed",
          ...stamp,
          provider: PROVIDER,
          threadId: ctx.threadId,
          turnId,
          payload: { planMarkdown: trimmed },
          raw: {
            source: "acp.grok.extension",
            method: raw.method,
            payload: raw.payload,
          },
        });
      });

    const requireSession = (
      threadId: ThreadId,
    ): Effect.Effect<GrokSessionContext, ProviderAdapterSessionNotFoundError> => {
      const ctx = sessions.get(threadId);
      if (!ctx || ctx.stopped) {
        return Effect.fail(
          new ProviderAdapterSessionNotFoundError({ provider: PROVIDER, threadId }),
        );
      }
      return Effect.succeed(ctx);
    };

    const stopSessionInternal = (ctx: GrokSessionContext, disconnectReason?: string) =>
      Effect.gen(function* () {
        if (ctx.stopped) return;
        ctx.stopped = true;
        yield* settlePendingApprovalsAsCancelled(ctx.pendingApprovals);
        yield* settlePendingUserInputsAsCancelled(ctx.pendingUserInputs);
        if (ctx.notificationFiber) {
          yield* Fiber.interrupt(ctx.notificationFiber);
        }
        yield* Effect.ignore(Scope.close(ctx.scope, Exit.void));
        const stamp = yield* makeEventStamp();
        if (sessions.get(ctx.threadId) !== ctx) return;
        sessions.delete(ctx.threadId);
        yield* offerRuntimeEvent({
          type: "session.exited",
          ...stamp,
          provider: PROVIDER,
          threadId: ctx.threadId,
          payload: disconnectReason
            ? { exitKind: "error", reason: disconnectReason }
            : { exitKind: "graceful" },
        });
      });

    const startSession: GrokAdapterShape["startSession"] = (input) =>
      withThreadLock(
        input.threadId,
        Effect.gen(function* () {
          if (input.provider !== undefined && input.provider !== PROVIDER) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startSession",
              issue: `Expected provider '${PROVIDER}' but received '${input.provider}'.`,
            });
          }
          if (!input.cwd?.trim()) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startSession",
              issue: "cwd is required and must be non-empty.",
            });
          }

          const cwd = path.resolve(input.cwd.trim());
          const grokModelSelection =
            input.modelSelection?.instanceId === boundInstanceId ? input.modelSelection : undefined;
          const existing = sessions.get(input.threadId);
          if (existing && !existing.stopped) {
            yield* stopSessionInternal(existing);
          }

          const pendingApprovals = new Map<ApprovalRequestId, PendingApproval>();
          const pendingUserInputs = new Map<ApprovalRequestId, PendingUserInput>();
          const sessionApprovedOperations = new Set<string>();
          const sessionScope = yield* Scope.make("sequential");
          let sessionScopeTransferred = false;
          yield* Effect.addFinalizer(() =>
            sessionScopeTransferred ? Effect.void : Scope.close(sessionScope, Exit.void),
          );

          const resumeSessionId = parseGrokResume(input.resumeCursor)?.sessionId;
          const acpNativeLoggers = makeAcpNativeLoggers({
            nativeEventLogger,
            provider: PROVIDER,
            threadId: input.threadId,
          });

          const mcpSession = McpProviderSession.readMcpProviderSession(input.threadId);
          const acp = yield* makeGrokAcpRuntime({
            grokSettings,
            ...(options?.launch ? { launch: options.launch(input.runtimeMode) } : {}),
            ...(options?.environment || mcpSession?.agentDeviceEnvironment
              ? {
                  environment: McpProviderSession.withAgentDeviceEnvironment(
                    options?.environment ?? process.env,
                    mcpSession,
                  ),
                }
              : {}),
            childProcessSpawner,
            cwd,
            runtimeMode: input.runtimeMode,
            ...(resumeSessionId ? { resumeSessionId } : {}),
            clientInfo: { name: "t3-code", version: "0.0.0" },
            ...(mcpSession
              ? {
                  mcpServers: [
                    {
                      type: "http" as const,
                      name: "t3-code",
                      url: mcpSession.endpoint,
                      headers: [
                        {
                          name: "Authorization",
                          value: mcpSession.authorizationHeader,
                        },
                      ],
                    },
                  ],
                }
              : {}),
            ...acpNativeLoggers,
          }).pipe(
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.provideService(Scope.Scope, sessionScope),
            Effect.mapError(
              (cause) =>
                new ProviderAdapterProcessError({
                  provider: PROVIDER,
                  threadId: input.threadId,
                  detail: acpSignedOutDetail(cause.message, harnessLabel, options?.signInCommand),
                  cause,
                }),
            ),
          );
          const started = yield* Effect.gen(function* () {
            yield* Effect.forEach(
              ["x.ai/ask_user_question", "_x.ai/ask_user_question"] as const,
              (method) =>
                acp.handleExtRequest(method, XAiAskUserQuestionRequest, (params) =>
                  mapAcpCallbackFailure(
                    Effect.gen(function* () {
                      yield* logNative(input.threadId, method, params);
                      const requestId = ApprovalRequestId.make(yield* randomUUIDv4);
                      const runtimeRequestId = RuntimeRequestId.make(requestId);
                      const resolution = yield* Deferred.make<PendingUserInputResolution>();
                      const turnId = resolveSessionCallbackTurnId(sessions, input.threadId);
                      pendingUserInputs.set(requestId, { resolution });
                      yield* signalSessionTurnLiveness(input.threadId, turnId);
                      yield* offerRuntimeEvent({
                        type: "user-input.requested",
                        ...(yield* makeEventStamp()),
                        provider: PROVIDER,
                        threadId: input.threadId,
                        turnId,
                        requestId: runtimeRequestId,
                        payload: { questions: extractXAiAskUserQuestions(params) },
                        raw: {
                          source: "acp.grok.extension",
                          method,
                          payload: params,
                        },
                      });
                      const resolved = yield* Deferred.await(resolution);
                      pendingUserInputs.delete(requestId);
                      yield* resumeSessionTurnLiveness(input.threadId, turnId);
                      const resolvedAnswers = resolved._tag === "answered" ? resolved.answers : {};
                      yield* offerRuntimeEvent({
                        type: "user-input.resolved",
                        ...(yield* makeEventStamp()),
                        provider: PROVIDER,
                        threadId: input.threadId,
                        turnId,
                        requestId: runtimeRequestId,
                        payload: { answers: resolvedAnswers },
                        raw: {
                          source: "acp.grok.extension",
                          method,
                          payload: params,
                        },
                      });
                      switch (resolved._tag) {
                        case "answered":
                          return makeXAiAskUserQuestionResponse(params, resolved.answers);
                        case "cancelled":
                          return makeXAiAskUserQuestionCancelledResponse();
                      }
                    }),
                  ),
                ),
              { discard: true },
            );
            // Grok intercepts exit_plan_mode and reverse-requests client approval.
            // Capture plan into T3 proposed-plan UI and abandon the native gate so
            // the turn does not hang (Claude ExitPlanMode pattern).
            yield* Effect.forEach(
              ["x.ai/exit_plan_mode", "_x.ai/exit_plan_mode"] as const,
              (method) =>
                acp.handleExtRequest(method, XAiExitPlanModeRequest, (params) =>
                  mapAcpCallbackFailure(
                    Effect.gen(function* () {
                      yield* logNative(input.threadId, method, params);
                      const turnId = resolveSessionCallbackTurnId(sessions, input.threadId);
                      const ctx = sessions.get(input.threadId);
                      const planMarkdown = extractXAiExitPlanMarkdown(
                        params,
                        ctx?.lastKnownProposedPlanMarkdown,
                      );
                      if (ctx) {
                        yield* emitProposedPlanCompleted(
                          ctx,
                          turnId,
                          yield* makeEventStamp(),
                          planMarkdown,
                          { method, payload: params },
                        );
                        ctx.planModeActive = false;
                      } else {
                        yield* offerRuntimeEvent({
                          type: "turn.proposed.completed",
                          ...(yield* makeEventStamp()),
                          provider: PROVIDER,
                          threadId: input.threadId,
                          turnId,
                          payload: { planMarkdown },
                          raw: {
                            source: "acp.grok.extension",
                            method,
                            payload: params,
                          },
                        });
                      }
                      return makeXAiExitPlanModeCapturedResponse();
                    }),
                  ),
                ),
              { discard: true },
            );
            yield* acp.handleRequestPermission((params) =>
              mapAcpCallbackFailure(
                Effect.gen(function* () {
                  yield* logNative(input.threadId, "session/request_permission", params);
                  const permissionRequest = parsePermissionRequest(params);
                  const command = permissionRequest.toolCall?.command;
                  const { kind, title, rawInput, locations } = params.toolCall;
                  let operationInput = rawInput;
                  if (isRecord(rawInput) && rawInput.variant === "Bash") {
                    const { description: _description, ...shellInput } = rawInput;
                    operationInput = shellInput;
                  }
                  // Remember the operation, not the tool-call id or every future tool.
                  // Generic titles without input cannot identify an operation safely.
                  const approvalKey =
                    command || (isRecord(rawInput) && Object.keys(rawInput).length > 0)
                      ? stableStringify({ kind, title, command, input: operationInput, locations })
                      : undefined;
                  const alreadyApproved =
                    approvalKey !== undefined && sessionApprovedOperations.has(approvalKey);
                  if (input.runtimeMode === "full-access" || alreadyApproved) {
                    const autoApprovedOptionId =
                      input.runtimeMode === "full-access"
                        ? selectAutoApprovedPermissionOption(params)
                        : selectGrokPermissionOptionId(params, "accept");
                    if (autoApprovedOptionId !== undefined) {
                      return {
                        outcome: {
                          outcome: "selected" as const,
                          optionId: autoApprovedOptionId,
                        },
                      };
                    }
                  }
                  const requestId = ApprovalRequestId.make(yield* randomUUIDv4);
                  const runtimeRequestId = RuntimeRequestId.make(requestId);
                  const decision = yield* Deferred.make<ProviderApprovalDecision>();
                  const turnId = resolveSessionCallbackTurnId(sessions, input.threadId);
                  pendingApprovals.set(requestId, { decision });
                  yield* signalSessionTurnLiveness(input.threadId, turnId);
                  yield* offerRuntimeEvent(
                    makeAcpRequestOpenedEvent({
                      stamp: yield* makeEventStamp(),
                      provider: PROVIDER,
                      threadId: input.threadId,
                      turnId,
                      requestId: runtimeRequestId,
                      permissionRequest,
                      detail:
                        permissionRequest.detail ??
                        encodeJsonStringForDiagnostics(params)?.slice(0, 2000) ??
                        "[unserializable params]",
                      args: params,
                      source: "acp.jsonrpc",
                      method: "session/request_permission",
                      rawPayload: params,
                    }),
                  );
                  const resolved = yield* Deferred.await(decision);
                  pendingApprovals.delete(requestId);
                  yield* resumeSessionTurnLiveness(input.threadId, turnId);
                  yield* offerRuntimeEvent(
                    makeAcpRequestResolvedEvent({
                      stamp: yield* makeEventStamp(),
                      provider: PROVIDER,
                      threadId: input.threadId,
                      turnId,
                      requestId: runtimeRequestId,
                      permissionRequest,
                      decision: resolved,
                    }),
                  );
                  const selectedOptionId =
                    resolved === "cancel"
                      ? undefined
                      : selectGrokPermissionOptionId(params, resolved);
                  if (
                    resolved === "acceptForSession" &&
                    selectedOptionId &&
                    approvalKey !== undefined
                  ) {
                    sessionApprovedOperations.add(approvalKey);
                  }
                  return {
                    outcome: selectedOptionId
                      ? {
                          outcome: "selected" as const,
                          optionId: selectedOptionId,
                        }
                      : ({ outcome: "cancelled" } as const),
                  };
                }),
              ),
            );
            return yield* acp.start();
          }).pipe(
            Effect.mapError((error) =>
              mapAcpToAdapterError(PROVIDER, input.threadId, "session/start", error),
            ),
          );

          const requestedStartModelId = grokModelSelection?.model
            ? baseModelId(grokModelSelection.model)
            : undefined;
          const currentStartModelId = currentGrokModelIdFromSessionSetup(
            started.sessionSetupResult,
          );
          const currentStartReasoningEffort = currentGrokReasoningEffortFromSessionSetup(
            started.sessionSetupResult,
          );
          const requestedStartReasoningEffort = getModelSelectionStringOptionValue(
            grokModelSelection,
            "reasoningEffort",
          );
          const configOptionModel = sessionSelectsModelByConfigOption(started);
          const boundModelId = configOptionModel
            ? yield* applyAcpConfigOptionModelSelection({
                runtime: acp,
                requestedModelId: requestedStartModelId,
                mapError: (cause) =>
                  mapAcpToAdapterError(
                    PROVIDER,
                    input.threadId,
                    "session/set_config_option",
                    cause,
                  ),
              })
            : yield* applyGrokAcpModelSelection({
                runtime: acp,
                currentModelId: currentStartModelId,
                currentReasoningEffort: currentStartReasoningEffort,
                requestedModelId: requestedStartModelId,
                requestedReasoningEffort: requestedStartReasoningEffort,
                mapError: (cause) =>
                  mapAcpToAdapterError(PROVIDER, input.threadId, "session/set_model", cause),
              });

          if (configOptionModel) {
            yield* applyAcpReasoningOption({
              runtime: acp,
              requested: requestedStartReasoningEffort,
              mapError: (cause) =>
                mapAcpToAdapterError(PROVIDER, input.threadId, "session/set_config_option", cause),
            });
          }
          const now = yield* nowIso;
          const session: ProviderSession = {
            provider: PROVIDER,
            providerInstanceId: boundInstanceId,
            status: "ready",
            runtimeMode: input.runtimeMode,
            cwd,
            ...(boundModelId ? { model: baseModelId(boundModelId) } : {}),
            threadId: input.threadId,
            resumeCursor: {
              schemaVersion: GROK_RESUME_VERSION,
              sessionId: started.sessionId,
            },
            createdAt: now,
            updatedAt: now,
          };

          const ctx: GrokSessionContext = {
            threadId: input.threadId,
            acpSessionId: started.sessionId,
            generation: ++nextSessionGeneration,
            session,
            scope: sessionScope,
            acp,
            notificationFiber: undefined,
            pendingApprovals,
            pendingUserInputs,
            turns: [],
            lastPlanFingerprint: undefined,
            lastKnownProposedPlanMarkdown: undefined,
            lastKnownProposedPlanTurnId: undefined,
            planModeActive: false,
            activeTurnId: undefined,
            interruptedTurnIds: new Set(),
            promptsInFlight: 0,
            pendingCompletion: undefined,
            announcedTurnId: undefined,
            promptEpoch: 0,
            discardBeforeEpoch: 0,
            promptLifecycle: yield* Semaphore.make(1),
            livenessSignals: yield* Queue.sliding<GrokTurnLivenessSignal>(1),
            livenessTurnId: undefined,
            lastTurnActivityAtNanos: undefined,
            activeToolCallIds: new Set(),
            livenessUpdatesInFlight: 0,
            promptResponsesReady: 0,
            currentModelId: boundModelId,
            configOptionModel,
            currentReasoningEffort:
              requestedStartReasoningEffort !== undefined
                ? normalizeGrokReasoningEffort(requestedStartReasoningEffort)
                : currentStartReasoningEffort,
            stopped: false,
            backgroundTasks: new Map(),
          };

          let startupTermination: EffectAcpErrors.AcpError | undefined;
          const nf = yield* Stream.runDrain(
            Stream.mapEffect(acp.getEvents(), (event) =>
              Effect.gen(function* () {
                if (event._tag === "EventStreamBarrier") {
                  yield* Deferred.succeed(event.acknowledge, undefined);
                  return;
                }
                if (event._tag === "ConnectionTerminated") {
                  if (sessions.get(ctx.threadId) !== ctx) {
                    startupTermination = event.error;
                    return;
                  }
                  if (isShuttingDown()) return;
                  const reason =
                    event.error._tag === "AcpInputStreamEndedError" ||
                    event.error._tag === "AcpProcessExitedError"
                      ? event.error.message
                      : `${LABEL} process stopped.`;
                  yield* stopSessionInternal(ctx, reason).pipe(
                    Effect.uninterruptible,
                    Effect.forkIn(ownerScope, { startImmediately: true }),
                  );
                  return;
                }
                if (
                  event._tag === "PlanUpdated" ||
                  event._tag === "ToolCallUpdated" ||
                  event._tag === "ContentDelta"
                ) {
                  yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                }

                if (event._tag === "ModeChanged") {
                  return;
                }

                const notificationTurnId = resolveNotificationTurnId(ctx);
                if (event._tag === "ToolCallUpdated" && !ctx.stopped) {
                  for (const taskEvent of buildGrokBackgroundTaskEvents({
                    tasks: ctx.backgroundTasks,
                    toolCallId: event.toolCall.toolCallId,
                    rawInput: event.toolCall.data.rawInput,
                    rawOutput: event.toolCall.data.rawOutput,
                    toolCallStatus: event.toolCall.status,
                    turnId: notificationTurnId,
                  })) {
                    yield* offerRuntimeEvent({
                      ...taskEvent,
                      ...(yield* makeEventStamp()),
                      provider: PROVIDER,
                      threadId: ctx.threadId,
                    });
                  }
                }

                if (
                  notificationTurnId === undefined ||
                  ctx.interruptedTurnIds.has(notificationTurnId)
                ) {
                  return;
                }
                if (
                  event._tag === "AssistantItemStarted" ||
                  event._tag === "AssistantItemCompleted" ||
                  event._tag === "PlanUpdated" ||
                  event._tag === "ToolCallUpdated" ||
                  event._tag === "ContentDelta" ||
                  event._tag === "ThoughtDelta"
                ) {
                  yield* recordTurnActivity(ctx, notificationTurnId, event);
                }
                const stamp = yield* makeEventStamp();

                switch (event._tag) {
                  case "AssistantItemStarted":
                    yield* offerRuntimeEvent(
                      makeAcpAssistantItemEvent({
                        stamp,
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: notificationTurnId,
                        itemId: event.itemId,
                        lifecycle: "item.started",
                      }),
                    );
                    return;
                  case "AssistantItemCompleted":
                    yield* offerRuntimeEvent(
                      makeAcpAssistantItemEvent({
                        stamp,
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: notificationTurnId,
                        itemId: event.itemId,
                        lifecycle: "item.completed",
                      }),
                    );
                    return;
                  case "PlanUpdated":
                    yield* emitPlanUpdate(
                      ctx,
                      notificationTurnId,
                      stamp,
                      event.payload,
                      event.rawPayload,
                      "session/update",
                    );
                    return;
                  case "ToolCallUpdated": {
                    yield* offerRuntimeEvent(
                      makeAcpToolCallEvent({
                        stamp,
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: notificationTurnId,
                        toolCall: event.toolCall,
                        rawPayload: event.rawPayload,
                      }),
                    );
                    ctx.planModeActive = nextGrokPlanModeActive(ctx.planModeActive, event.toolCall);
                    // Only promote session plan.md writes while plan mode is
                    // active — avoids treating unrelated plan files as proposals.
                    // Fresh stamp: must not share eventId with the tool lifecycle event.
                    if (ctx.planModeActive) {
                      const planMarkdown = extractGrokPlanMarkdownFromToolCallData(
                        event.toolCall.data,
                        grokPlanPathHost,
                      );
                      if (planMarkdown !== undefined) {
                        yield* emitProposedPlanCompleted(
                          ctx,
                          notificationTurnId,
                          yield* makeEventStamp(),
                          planMarkdown,
                          {
                            method: "session/update",
                            payload: event.rawPayload,
                          },
                        );
                      }
                    }
                    return;
                  }
                  case "ThoughtDelta":
                    yield* offerRuntimeEvent(
                      makeAcpContentDeltaEvent({
                        stamp,
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: notificationTurnId,
                        streamKind: "reasoning_text",
                        text: event.text,
                        rawPayload: event.rawPayload,
                      }),
                    );
                    return;
                  case "ContentDelta":
                    yield* offerRuntimeEvent(
                      makeAcpContentDeltaEvent({
                        stamp,
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: notificationTurnId,
                        ...(event.itemId ? { itemId: event.itemId } : {}),
                        text: event.text,
                        rawPayload: event.rawPayload,
                      }),
                    );
                    return;
                }
              }),
            ),
          ).pipe(
            Effect.catch((cause) =>
              Effect.logError("Failed to process Grok runtime notification.", { cause }),
            ),
            // Fork into the session scope, not the calling fiber. `forkChild`
            // makes this a child of `startSession`, and Effect interrupts a
            // fiber's children when it completes, so the consumer died as soon
            // as `startSession` returned and every later notification was
            // dropped. The scope is created, stored on the context and closed
            // on teardown already; only the fork target was wrong.
            Effect.forkIn(ctx.scope, { startImmediately: true }),
          );

          ctx.notificationFiber = nf;
          // Recheck the connection after installing the consumer and before publishing the session.
          yield* acp
            .start()
            .pipe(
              Effect.mapError((error) =>
                mapAcpToAdapterError(PROVIDER, input.threadId, "session/start", error),
              ),
            );
          if (startupTermination !== undefined) {
            return yield* mapAcpToAdapterError(
              PROVIDER,
              input.threadId,
              "session/start",
              startupTermination,
            );
          }
          sessions.set(input.threadId, ctx);
          yield* runTurnLivenessWatchdog(ctx).pipe(Effect.forkIn(ctx.scope), Effect.asVoid);
          sessionScopeTransferred = true;

          yield* offerRuntimeEvent({
            type: "session.started",
            ...(yield* makeEventStamp()),
            provider: PROVIDER,
            threadId: input.threadId,
            payload: { resume: started.initializeResult },
          });
          yield* offerRuntimeEvent({
            type: "session.state.changed",
            ...(yield* makeEventStamp()),
            provider: PROVIDER,
            threadId: input.threadId,
            payload: { state: "ready", reason: `${LABEL} ACP session ready` },
          });
          yield* offerRuntimeEvent({
            type: "thread.started",
            ...(yield* makeEventStamp()),
            provider: PROVIDER,
            threadId: input.threadId,
            payload: { providerThreadId: started.sessionId },
          });

          return session;
        }).pipe(Effect.scoped),
      );

    const sendTurn: GrokAdapterShape["sendTurn"] = (input, admission) =>
      Effect.gen(function* () {
        if (/^\/always-approve(?:\s|$)/i.test(input.input?.trim() ?? "")) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session/prompt",
            detail: "Change permissions with OOP's permission selector instead of /always-approve.",
          });
        }
        const prepared = yield* withThreadLock(
          input.threadId,
          Effect.gen(function* () {
            const ctx = yield* requireSession(input.threadId);
            // A sendTurn while a prompt is in flight is a steer: reuse the
            // active turn and cancel the in-flight ACP prompt so Grok takes
            // the new instruction immediately, matching Claude/Codex, instead
            // of waiting behind serialized session/prompt.
            const steeringTurnId = ctx.promptsInFlight > 0 ? ctx.activeTurnId : undefined;
            const turnId = steeringTurnId ?? TurnId.make(yield* randomUUIDv4);
            // Count this prompt immediately so a superseded in-flight prompt
            // resolving from here on does not settle the turn; decremented on
            // preparation failure here, and after the prompt below otherwise.
            ctx.promptsInFlight += 1;
            ctx.promptEpoch += 1;
            const promptEpoch = ctx.promptEpoch;
            // Bind the turn id before cooperative yields so interruptTurn can
            // settle this prompt even if stop arrives during preparation.
            ctx.activeTurnId = turnId;
            // New turn: do not fall back to a previous turn's plan.md body when
            // exit_plan_mode omits planContent.
            if (steeringTurnId === undefined) {
              ctx.pendingCompletion = undefined;
              clearProposedPlanFallback(ctx);
            }
            ctx.session = {
              ...ctx.session,
              status: steeringTurnId === undefined ? "connecting" : "running",
              activeTurnId: turnId,
              updatedAt: yield* nowIso,
            };

            return yield* Effect.gen(function* () {
              const turnModelSelection =
                input.modelSelection?.instanceId === boundInstanceId
                  ? input.modelSelection
                  : undefined;
              const requestedTurnModelId = turnModelSelection?.model
                ? baseModelId(turnModelSelection.model)
                : undefined;
              const requestedTurnReasoningEffort = getModelSelectionStringOptionValue(
                turnModelSelection,
                "reasoningEffort",
              );

              const text = input.input?.trim();
              // Grok ingests images only. Generic files reach the agent
              // through the path line ProviderService puts in the prompt.
              const imagePromptParts = yield* Effect.forEach(
                (input.attachments ?? []).filter((attachment) => attachment.type === "image"),
                (attachment) =>
                  Effect.gen(function* () {
                    const attachmentPath = resolveAttachmentPath({
                      attachmentsDir: serverConfig.attachmentsDir,
                      attachment,
                    });
                    if (!attachmentPath) {
                      return yield* new ProviderAdapterRequestError({
                        provider: PROVIDER,
                        method: "session/prompt",
                        detail: `Invalid attachment id '${attachment.id}'.`,
                      });
                    }
                    const bytes = yield* fileSystem.readFile(attachmentPath).pipe(
                      Effect.mapError(
                        (cause) =>
                          new ProviderAdapterRequestError({
                            provider: PROVIDER,
                            method: "session/prompt",
                            detail: cause.message,
                            cause,
                          }),
                      ),
                    );
                    return {
                      type: "image",
                      data: Buffer.from(bytes).toString("base64"),
                      mimeType: attachment.mimeType,
                    } satisfies EffectAcpSchema.ContentBlock;
                  }),
              );
              const promptParts: Array<EffectAcpSchema.ContentBlock> = [
                ...(text ? [{ type: "text" as const, text }] : []),
                ...imagePromptParts,
              ];

              if (promptParts.length === 0) {
                return yield* new ProviderAdapterValidationError({
                  provider: PROVIDER,
                  operation: "sendTurn",
                  issue: "Turn requires non-empty text or attachments.",
                });
              }

              const currentModelId = ctx.configOptionModel
                ? yield* applyAcpConfigOptionModelSelection({
                    runtime: ctx.acp,
                    requestedModelId: requestedTurnModelId,
                    mapError: (cause) =>
                      mapAcpToAdapterError(
                        PROVIDER,
                        input.threadId,
                        "session/set_config_option",
                        cause,
                      ),
                  })
                : yield* applyGrokAcpModelSelection({
                    runtime: ctx.acp,
                    currentModelId: ctx.currentModelId,
                    currentReasoningEffort: ctx.currentReasoningEffort,
                    requestedModelId: requestedTurnModelId,
                    requestedReasoningEffort: requestedTurnReasoningEffort,
                    mapError: (cause) =>
                      mapAcpToAdapterError(PROVIDER, input.threadId, "session/set_model", cause),
                  });
              if (ctx.configOptionModel) {
                yield* applyAcpReasoningOption({
                  runtime: ctx.acp,
                  requested: requestedTurnReasoningEffort,
                  mapError: (cause) =>
                    mapAcpToAdapterError(
                      PROVIDER,
                      input.threadId,
                      "session/set_config_option",
                      cause,
                    ),
                });
              }
              ctx.currentModelId = currentModelId;
              if (requestedTurnReasoningEffort !== undefined) {
                ctx.currentReasoningEffort = normalizeGrokReasoningEffort(
                  requestedTurnReasoningEffort,
                );
              }
              const displayModel = currentModelId ? baseModelId(currentModelId) : undefined;
              // ACP slash commands must receive only their own arguments. The agent keeps every
              // prompt in the conversation, so the runtime note goes out only when it changes.
              const currentInstructions =
                text && /^\/[^\s/]+(?:\s|$)/.test(text)
                  ? undefined
                  : buildRuntimeInstructions({
                      harness: harnessLabel,
                      model: displayModel,
                      reasoningEffort: normalizeGrokReasoningEffort(requestedTurnReasoningEffort),
                      projectMemory: true,
                      agentInstructions: options?.agentInstructions
                        ? yield* options.agentInstructions
                        : undefined,
                    });
              const runtimeInstructions =
                currentInstructions === ctx.sentRuntimeInstructions
                  ? undefined
                  : currentInstructions;
              for (let yieldAttempt = 0; yieldAttempt < 8; yieldAttempt += 1) {
                yield* Effect.yieldNow;
              }
              if (ctx.interruptedTurnIds.has(turnId)) {
                yield* settlePromptInFlight(input.threadId, turnId, ctx.acpSessionId, {
                  completedStopReason: "cancelled",
                  emitTurnCompletion: false,
                  settleAllPrompts: true,
                });
                return yield* new ProviderAdapterRequestError({
                  provider: PROVIDER,
                  method: "session/prompt",
                  detail: `${LABEL} prompt was interrupted during preparation.`,
                });
              }
              if (steeringTurnId === undefined) {
                ctx.lastPlanFingerprint = undefined;
              }
              ctx.session = {
                ...ctx.session,
                status: "running",
                activeTurnId: turnId,
                updatedAt: yield* nowIso,
                ...(displayModel ? { model: displayModel } : {}),
              };
              if (steeringTurnId === undefined) {
                yield* beginTurnLiveness(ctx, turnId);
              } else {
                yield* refreshSessionTurnLiveness(input.threadId, turnId);
              }

              const turnStarted = {
                type: "turn.started" as const,
                ...(yield* makeEventStamp()),
                provider: PROVIDER,
                threadId: input.threadId,
                turnId,
                payload: displayModel ? { model: displayModel } : {},
              };
              // A memory-bearing send announces its turn only after admission,
              // so a refusal cannot leave clients with an unfinished turn.
              if (admission === undefined) {
                yield* announceTurnStarted(ctx, turnStarted);
              }
              if (steeringTurnId !== undefined) {
                // Discard the previous epoch only after this replacement is
                // ready. A failed steer must not skip the live prompt, which
                // settles without a terminal event when emitTurnCompletion is
                // false.
                yield* settlePendingApprovalsAsCancelled(ctx.pendingApprovals);
                yield* settlePendingUserInputsAsCancelled(ctx.pendingUserInputs);
                ctx.discardBeforeEpoch = promptEpoch;
              }

              return {
                acp: ctx.acp,
                acpSessionId: ctx.acpSessionId,
                generation: ctx.generation,
                displayModel,
                promptParts,
                runtimeInstructions,
                turnId,
                promptEpoch,
                promptLifecycle: ctx.promptLifecycle,
                steeringTurnId,
                turnStarted,
              };
            }).pipe(
              Effect.tapCause(() =>
                Effect.gen(function* () {
                  const liveCtx = sessions.get(input.threadId);
                  if (!liveCtx) {
                    return;
                  }
                  yield* settlePromptInFlight(input.threadId, turnId, liveCtx.acpSessionId, {
                    errorMessage: `${LABEL} prompt preparation failed.`,
                    emitTurnCompletion: false,
                  });
                }),
              ),
            );
          }),
        );
        const promptSettled = yield* Ref.make(false);
        const promptRpcSucceeded = yield* Ref.make(false);
        const promptResultRef = yield* Ref.make<EffectAcpSchema.PromptResponse | undefined>(
          undefined,
        );

        const promptFailureMessageRef = yield* Ref.make<string | undefined>(undefined);

        return yield* Effect.gen(function* () {
          // Set by the publish gate below when it refuses this send; the gate
          // runs inside the prompt fiber before any RPC leaves, so the verdict
          // is settled by the time promptStart returns.
          let publishRefused = false;
          const promptStart = yield* prepared.promptLifecycle.withPermit(
            Effect.gen(function* () {
              const liveCtx = sessions.get(input.threadId);
              // A memory-bearing send refuses here when the context it bound at
              // entry is no longer the one open for the thread — a stop or a
              // concurrent startSession replacement while this prompt was
              // preparing or queued. Publishing would put the memory on a
              // session the admission never judged, so this fails closed
              // instead of the quiet skip ordinary sends take.
              if (admission !== undefined && liveCtx?.generation !== prepared.generation) {
                return { _tag: "Skipped" as const, interrupted: false, refused: true };
              }
              const interrupted = liveCtx?.interruptedTurnIds.has(prepared.turnId) === true;
              if (
                !liveCtx ||
                liveCtx.acpSessionId !== prepared.acpSessionId ||
                prepared.promptEpoch < liveCtx.discardBeforeEpoch ||
                interrupted
              ) {
                return { _tag: "Skipped" as const, interrupted, refused: false };
              }
              if (prepared.steeringTurnId !== undefined) {
                yield* Effect.ignore(
                  liveCtx.acp.cancel.pipe(
                    Effect.mapError((error) =>
                      mapAcpToAdapterError(PROVIDER, input.threadId, "session/cancel", error),
                    ),
                  ),
                );
              }
              if (liveCtx.interruptedTurnIds.has(prepared.turnId)) {
                return { _tag: "Skipped" as const, interrupted: true, refused: false };
              }
              const dispatched = yield* Deferred.make<void>();
              const fiber = yield* liveCtx.acp
                .prompt(
                  {
                    prompt: [
                      ...prepared.promptParts,
                      ...(prepared.runtimeInstructions
                        ? [{ type: "text" as const, text: prepared.runtimeInstructions }]
                        : []),
                    ],
                  },
                  {
                    dispatched,
                    // The caller's last-word gate: the ACP runtime runs it
                    // synchronously at its publish point — after the lifecycle,
                    // serialization and dispatch semaphores a prompt waits on
                    // are held, before any state mutation or the RPC fork — so
                    // a send queued behind an in-flight turn is re-judged when
                    // it actually publishes and a hold placed while it waited is
                    // still seen. The context this send prepared on must still
                    // be the one open for the thread; a refusal (or a throwing
                    // gate) publishes and mutates nothing and fails the send the
                    // way a closed session does. Without a caller admission the
                    // gate still records the runtime note at the publish point
                    // and publishes as before.
                    admit: () => {
                      if (
                        !judgePublishAdmission(admission, {
                          stale:
                            liveCtx.stopped ||
                            sessions.get(input.threadId)?.generation !== prepared.generation,
                          sessionGeneration: prepared.generation,
                          nativeSessionId: prepared.acpSessionId,
                        })
                      ) {
                        publishRefused = true;
                        return false;
                      }
                      // The prompt publishes with the note attached, so only
                      // now does the session remember it; a refused send and a
                      // skipped one leave no trace and the next send carries it.
                      if (prepared.runtimeInstructions !== undefined) {
                        liveCtx.sentRuntimeInstructions = prepared.runtimeInstructions;
                      }
                      // An interrupt may have settled the turn meanwhile; an
                      // ended turn is not announced again.
                      if (
                        admission !== undefined &&
                        liveCtx.activeTurnId === prepared.turnId &&
                        liveCtx.announcedTurnId !== prepared.turnId
                      ) {
                        liveCtx.announcedTurnId = prepared.turnId;
                        PubSub.publishUnsafe(runtimeEventPubSub, prepared.turnStarted);
                      }
                      return true;
                    },
                  },
                )
                .pipe(Effect.forkChild({ startImmediately: true }));
              // Hold the lifecycle permit until the runtime has registered this
              // prompt's RPC fiber, so a later steer's session/cancel targets
              // this prompt. Fall through if the prompt fails before that point.
              yield* Effect.raceFirst(
                Deferred.await(dispatched),
                Fiber.await(fiber).pipe(Effect.asVoid),
              );
              return { _tag: "Started" as const, fiber };
            }),
          );
          if (promptStart._tag === "Skipped") {
            // Only a turn that is still active is announced; one an interrupt
            // already settled must not restart.
            const skippedCtx = sessions.get(input.threadId);
            if (
              !promptStart.refused &&
              admission !== undefined &&
              skippedCtx?.activeTurnId === prepared.turnId
            ) {
              yield* announceTurnStarted(skippedCtx, prepared.turnStarted);
            }
            // Settle after releasing promptLifecycle. Holding both locks
            // deadlocks the next sendTurn, which takes the thread lock first.
            yield* withThreadLock(
              input.threadId,
              settlePromptInFlight(
                input.threadId,
                prepared.turnId,
                prepared.acpSessionId,
                promptStart.interrupted
                  ? {
                      completedStopReason: "cancelled",
                      settleAllPrompts: true,
                    }
                  : { emitTurnCompletion: false },
              ),
            );
            yield* Ref.set(promptSettled, true);
            if (promptStart.refused) {
              return yield* new ProviderAdapterSessionClosedError({
                provider: PROVIDER,
                threadId: input.threadId,
              });
            }
            const liveCtx = sessions.get(input.threadId);
            return {
              threadId: input.threadId,
              turnId: prepared.turnId,
              resumeCursor: liveCtx?.session.resumeCursor,
            };
          }
          if (publishRefused) {
            // The publish gate refused before the RPC was registered. Restore
            // the turn the way a skipped prompt settles — no prompt, no turn
            // boundary — and fail the send the way a closed session does,
            // leaving steer, epoch and liveness state consistent.
            yield* withThreadLock(
              input.threadId,
              settlePromptInFlight(input.threadId, prepared.turnId, prepared.acpSessionId, {
                emitTurnCompletion: false,
              }),
            );
            yield* Ref.set(promptSettled, true);
            return yield* new ProviderAdapterSessionClosedError({
              provider: PROVIDER,
              threadId: input.threadId,
            });
          }

          const result = yield* Fiber.join(promptStart.fiber).pipe(
            Effect.tap((promptResult) =>
              Effect.all(
                [
                  Ref.set(promptRpcSucceeded, true),
                  Ref.set(promptResultRef, promptResult),
                  markPromptResponseReady(input.threadId, prepared.acpSessionId, prepared.turnId),
                ],
                { discard: true },
              ),
            ),
            // A runtime that answers with a JSON-RPC internal error can reach here as a
            // defect rather than a typed failure; keep its reason instead of a bare
            // "prompt request failed".
            Effect.tapCause((cause) =>
              Cause.hasFails(cause) || Cause.hasDies(cause)
                ? Ref.set(
                    promptFailureMessageRef,
                    Option.match(Cause.findErrorOption(cause), {
                      onSome: (error) =>
                        mapAcpToAdapterError(PROVIDER, input.threadId, "session/prompt", error)
                          .message,
                      onNone: () => describeAcpPromptFailure(LABEL, Cause.squash(cause)),
                    }),
                  ).pipe(Effect.andThen(prepared.acp.drainEvents))
                : Effect.void,
            ),
            Effect.mapError((error) =>
              mapAcpToAdapterError(PROVIDER, input.threadId, "session/prompt", error),
            ),
          );

          return yield* withThreadLock(
            input.threadId,
            Effect.gen(function* () {
              const ctx = yield* requireSession(input.threadId);
              if (ctx.acpSessionId !== prepared.acpSessionId) {
                yield* settlePromptInFlight(
                  input.threadId,
                  prepared.turnId,
                  prepared.acpSessionId,
                  {
                    errorMessage: `${LABEL} session changed before the turn completed.`,
                    settleAllPrompts: true,
                  },
                );
                yield* Ref.set(promptSettled, true);
                return yield* new ProviderAdapterRequestError({
                  provider: PROVIDER,
                  method: "session/prompt",
                  detail: `${LABEL} session changed before the turn completed.`,
                });
              }
              // Keep prompt settlement atomic with respect to Stop and steering.
              // interruptTurn marks its target before waiting for this lock, so
              // cancellation can still win while queued ACP events are drained.
              for (let yieldAttempt = 0; yieldAttempt < 8; yieldAttempt += 1) {
                yield* Effect.yieldNow;
              }
              yield* prepared.acp.drainEvents;
              consumePromptResponseReady(ctx);
              if (ctx.interruptedTurnIds.has(prepared.turnId)) {
                yield* Ref.set(promptSettled, true);
                return {
                  threadId: input.threadId,
                  turnId: prepared.turnId,
                  resumeCursor: ctx.session.resumeCursor,
                };
              }

              if (
                ctx.promptsInFlight <= 0 ||
                ctx.activeTurnId !== prepared.turnId ||
                ctx.session.activeTurnId !== prepared.turnId
              ) {
                yield* Ref.set(promptSettled, true);
                return {
                  threadId: input.threadId,
                  turnId: prepared.turnId,
                  resumeCursor: ctx.session.resumeCursor,
                };
              }

              appendPromptResultToTurn(ctx, prepared.turnId, prepared.promptParts, result);
              ctx.session = {
                ...ctx.session,
                status: "running",
                activeTurnId: prepared.turnId,
                updatedAt: yield* nowIso,
                ...(prepared.displayModel ? { model: prepared.displayModel } : {}),
              };
              const remainingPrompts = Math.max(0, ctx.promptsInFlight - 1);
              ctx.promptsInFlight = remainingPrompts;

              // Only the last remaining prompt settles the turn. A steer-
              // superseded prompt resolving while another is in flight or
              // pending must leave the merged turn running.
              if (
                remainingPrompts === 0 &&
                ctx.activeTurnId === prepared.turnId &&
                ctx.session.activeTurnId === prepared.turnId
              ) {
                if (ctx.interruptedTurnIds.has(prepared.turnId)) {
                  yield* Ref.set(promptSettled, true);
                  return {
                    threadId: input.threadId,
                    turnId: prepared.turnId,
                    resumeCursor: ctx.session.resumeCursor,
                  };
                }
                ctx.pendingCompletion = undefined;
                const completedAt = yield* nowIso;
                const { activeTurnId: _completedTurnId, ...readySession } = ctx.session;
                ctx.activeTurnId = undefined;
                ctx.session = {
                  ...readySession,
                  status: "ready",
                  updatedAt: completedAt,
                  ...(prepared.displayModel ? { model: prepared.displayModel } : {}),
                };
                yield* clearTurnLiveness(ctx);
                const completedStopReason = completedStopReasonFromPromptResponse(result);
                const tokenUsage = acpTurnTokenUsageFromPromptResponses(
                  ctx.turns.find((turn) => turn.id === prepared.turnId)?.items ?? [],
                  { hasSubagents: false, completed: result.stopReason !== "cancelled" },
                );
                yield* offerRuntimeEvent({
                  type: "turn.completed",
                  ...(yield* makeEventStamp()),
                  provider: PROVIDER,
                  threadId: input.threadId,
                  turnId: prepared.turnId,
                  payload: {
                    state: result.stopReason === "cancelled" ? "cancelled" : "completed",
                    stopReason: completedStopReason,
                    ...(tokenUsage ? { tokenUsage } : {}),
                  },
                });
                ctx.interruptedTurnIds.delete(prepared.turnId);
                yield* Ref.set(promptSettled, true);
              } else if (remainingPrompts > 0) {
                ctx.pendingCompletion = yield* settledTurnCompletion(
                  ctx,
                  input.threadId,
                  prepared.turnId,
                  { completedStopReason: completedStopReasonFromPromptResponse(result) },
                );
                yield* Ref.set(promptSettled, true);
              }

              return {
                threadId: input.threadId,
                turnId: prepared.turnId,
                resumeCursor: ctx.session.resumeCursor,
              };
            }),
          );
        }).pipe(
          // The shutdown signal kills the agent with the server, so a prompt
          // failing or interrupted then is not the turn's. End interrupted,
          // which the caller does not report, and leave the turn running for
          // `ProviderService.runStopAll` to record and stop.
          Effect.catchCause((cause) =>
            isShuttingDown() ? Effect.interrupt : Effect.failCause(cause),
          ),
          Effect.onExit((exit) =>
            Effect.gen(function* () {
              if ((yield* Ref.get(promptSettled)) || isShuttingDown()) {
                return;
              }

              if (yield* Ref.get(promptRpcSucceeded)) {
                const promptResult = yield* Ref.get(promptResultRef);
                if (promptResult === undefined) {
                  return;
                }
                yield* withThreadLock(
                  input.threadId,
                  Effect.gen(function* () {
                    const ctx = yield* requireSession(input.threadId);
                    if (ctx.acpSessionId !== prepared.acpSessionId) {
                      yield* settlePromptInFlight(
                        input.threadId,
                        prepared.turnId,
                        prepared.acpSessionId,
                        {
                          errorMessage: `${LABEL} session changed before the turn completed.`,
                          settleAllPrompts: true,
                        },
                      );
                      return;
                    }
                    if (ctx.interruptedTurnIds.has(prepared.turnId)) {
                      return;
                    }
                    consumePromptResponseReady(ctx);
                    if (
                      ctx.promptsInFlight <= 0 ||
                      ctx.activeTurnId !== prepared.turnId ||
                      ctx.session.activeTurnId !== prepared.turnId
                    ) {
                      return;
                    }
                    appendPromptResultToTurn(
                      ctx,
                      prepared.turnId,
                      prepared.promptParts,
                      promptResult,
                    );
                    yield* settlePromptInFlight(
                      input.threadId,
                      prepared.turnId,
                      prepared.acpSessionId,
                      {
                        completedStopReason: completedStopReasonFromPromptResponse(promptResult),
                      },
                    );
                  }),
                );
                return;
              }

              const errorMessage = yield* Ref.get(promptFailureMessageRef);
              // Stop interrupts the send before it calls `interruptTurn`; that
              // ends the turn as cancelled, not failed.
              const interrupted =
                errorMessage === undefined &&
                Exit.isFailure(exit) &&
                Cause.hasInterruptsOnly(exit.cause);
              yield* withThreadLock(
                input.threadId,
                settlePromptInFlight(
                  input.threadId,
                  prepared.turnId,
                  prepared.acpSessionId,
                  interrupted
                    ? { completedStopReason: "cancelled" }
                    : { errorMessage: errorMessage ?? `${LABEL} prompt request failed.` },
                ),
              );
            }).pipe(Effect.ignore),
          ),
        );
      });

    const interruptTurn: GrokAdapterShape["interruptTurn"] = (threadId, turnId) =>
      Effect.gen(function* () {
        const observed = yield* Effect.sync(() => {
          const ctx = sessions.get(threadId);
          if (!ctx || ctx.stopped) {
            return {
              _tag: "Proceed" as const,
              acpSessionId: undefined,
              interruptedTurnId: turnId,
            };
          }
          const activeTurnId = ctx.activeTurnId ?? ctx.session.activeTurnId;
          if (turnId !== undefined && activeTurnId !== undefined && activeTurnId !== turnId) {
            return { _tag: "Ignore" as const };
          }
          const interruptedTurnId = turnId ?? activeTurnId;
          if (interruptedTurnId !== undefined) {
            ctx.interruptedTurnIds.add(interruptedTurnId);
          }
          return {
            _tag: "Proceed" as const,
            acpSessionId: ctx.acpSessionId,
            interruptedTurnId,
          };
        });
        if (observed._tag === "Ignore") {
          return;
        }

        yield* withThreadLock(
          threadId,
          Effect.gen(function* () {
            const ctx = yield* requireSession(threadId);
            if (observed.acpSessionId !== undefined && ctx.acpSessionId !== observed.acpSessionId) {
              return;
            }
            const activeTurnId = ctx.activeTurnId ?? ctx.session.activeTurnId;
            if (turnId !== undefined && activeTurnId !== undefined && activeTurnId !== turnId) {
              return;
            }
            if (
              observed.interruptedTurnId !== undefined &&
              activeTurnId !== undefined &&
              activeTurnId !== observed.interruptedTurnId
            ) {
              return;
            }
            const interruptedTurnId =
              observed.interruptedTurnId ?? turnId ?? activeTurnId ?? ctx.session.activeTurnId;
            yield* settlePendingApprovalsAsCancelled(ctx.pendingApprovals);
            yield* settlePendingUserInputsAsCancelled(ctx.pendingUserInputs);
            yield* Effect.ignore(
              ctx.acp.cancel.pipe(
                Effect.mapError((error) =>
                  mapAcpToAdapterError(PROVIDER, threadId, "session/cancel", error),
                ),
              ),
            );
            if (interruptedTurnId) {
              ctx.interruptedTurnIds.add(interruptedTurnId);
              yield* settlePromptInFlight(threadId, interruptedTurnId, ctx.acpSessionId, {
                completedStopReason: "cancelled",
                settleAllPrompts: true,
              });
            } else if (
              ctx.promptsInFlight > 0 ||
              ctx.session.status === "running" ||
              ctx.session.status === "connecting"
            ) {
              const updatedAt = yield* nowIso;
              ctx.promptsInFlight = 0;
              ctx.activeTurnId = undefined;
              const { activeTurnId: _activeTurnId, ...readySession } = ctx.session;
              ctx.session = {
                ...readySession,
                status: "ready",
                updatedAt,
              };
              yield* clearTurnLiveness(ctx);
            }
          }),
        );
      });

    const respondToRequest: GrokAdapterShape["respondToRequest"] = (
      threadId,
      requestId,
      decision,
    ) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const pending = ctx.pendingApprovals.get(requestId);
        if (!pending) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session/request_permission",
            detail: `Unknown pending approval request: ${requestId}`,
          });
        }
        yield* Deferred.succeed(pending.decision, decision);
      });

    const respondToUserInput: GrokAdapterShape["respondToUserInput"] = (
      threadId,
      requestId,
      answers,
    ) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const pending = ctx.pendingUserInputs.get(requestId);
        if (!pending) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "_x.ai/ask_user_question",
            detail: `Unknown pending user-input request: ${requestId}`,
          });
        }
        yield* Deferred.succeed(pending.resolution, { _tag: "answered", answers });
      });

    const readThread: GrokAdapterShape["readThread"] = (threadId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        return { threadId, turns: ctx.turns };
      });

    const rollbackThread: GrokAdapterShape["rollbackThread"] = (threadId, numTurns) =>
      Effect.gen(function* () {
        yield* requireSession(threadId);
        if (!Number.isInteger(numTurns) || numTurns < 1) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "rollbackThread",
            issue: "numTurns must be an integer >= 1.",
          });
        }
        return yield* new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "thread/rollback",
          detail: `${LABEL} ACP sessions do not support provider-side rollback yet.`,
        });
      });

    const stopSession: GrokAdapterShape["stopSession"] = (threadId) =>
      withThreadLock(
        threadId,
        Effect.gen(function* () {
          const ctx = yield* requireSession(threadId);
          yield* stopSessionInternal(ctx);
        }),
      );

    const listSessions: GrokAdapterShape["listSessions"] = () =>
      Effect.sync(() => Array.from(sessions.values(), (c) => ({ ...c.session })));

    const hasSession: GrokAdapterShape["hasSession"] = (threadId) =>
      Effect.sync(() => {
        const c = sessions.get(threadId);
        return c !== undefined && !c.stopped;
      });

    const stopAll: GrokAdapterShape["stopAll"] = () =>
      Effect.forEach(Array.from(sessions.values()), (ctx) => stopSessionInternal(ctx), {
        discard: true,
      });

    yield* Effect.addFinalizer(() =>
      Effect.ignore(stopAll()).pipe(
        Effect.tap(() => PubSub.shutdown(runtimeEventPubSub)),
        Effect.tap(() => managedNativeEventLogger?.close() ?? Effect.void),
      ),
    );

    const streamEvents = Stream.fromPubSub(runtimeEventPubSub);

    return {
      provider: PROVIDER,
      capabilities: { sessionModelSwitch: "in-session", supportsConversationRollback: false },
      compaction: { type: "slash-command", command: "/compact" },
      startSession,
      sendTurn,
      memoryAdmission: {
        // Reports the identity of the context currently registered for the
        // thread; a send observes the same values on the context it publishes.
        sessionGeneration: (threadId) => {
          const context = sessions.get(threadId);
          return context !== undefined && !context.stopped ? context.generation : undefined;
        },
        nativeSessionId: (resumeCursor) => parseGrokResume(resumeCursor)?.sessionId,
      },
      interruptTurn,
      readThread,
      rollbackThread,
      respondToRequest,
      respondToUserInput,
      stopSession,
      listSessions,
      hasSession,
      stopAll,
      streamEvents,
    } satisfies GrokAdapterShape;
  });
}
