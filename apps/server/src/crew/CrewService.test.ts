import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EventId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type CrewThreadOverride,
  OrchestrationEvent,
  type OrchestrationCommand,
  type OrchestrationThreadActivity,
  ComposerContextId,
  type OrchestrationSession,
  type OrchestrationThread,
  type OrchestrationThreadShell,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as TestClock from "effect/testing/TestClock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { CheckpointDiffQuery } from "../checkpointing/CheckpointDiffQuery.ts";
import { layerTest as serverConfigLayerTest } from "../config.ts";
import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";
import { ProcessRunner } from "../processRunner.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import * as CrewRuntimeStateLive from "../persistence/Layers/CrewRuntimeState.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../persistence/Layers/OrchestrationCommandReceipts.ts";
import {
  ProjectionTurnRepository,
  type ProjectionTurn,
} from "../persistence/Services/ProjectionTurns.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { CrewRuntimeState } from "../persistence/Services/CrewRuntimeState.ts";
import { OrchestrationCommandReceiptRepository } from "../persistence/Services/OrchestrationCommandReceipts.ts";
import { ProjectMemorySendGate } from "../memory/ProjectMemorySendGate.ts";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import * as CrewService from "./CrewService.ts";
import {
  CrewFollowUpRecoveryJson,
  CrewTaskRecoveryJson,
  CrewTaskRecoveryState,
} from "./crewRecoveryState.ts";
import {
  INTERRUPTED_WORK_ERROR,
  ORPHANED_PROVIDER_SESSION_ERROR,
} from "../orphanedProviderSession.ts";
import { STOPPED_ON_REQUEST, RESULT_TEXT_LIMIT } from "./crewTaskRecord.ts";
import { auditVerdict, clipCrewReport } from "./crewLogic.ts";

const NOW = IsoDateTime.make("2026-10-24T00:00:00.000Z");
const LEAD = ThreadId.make("lead-1");
const OTHER_LEAD = ThreadId.make("lead-2");
const model = { instanceId: ProviderInstanceId.make("provider-1"), model: "worker-model" };
const lead: OrchestrationThreadShell = {
  id: LEAD,
  projectId: ProjectId.make("project-1"),
  title: "Lead",
  modelSelection: model,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  pullRequests: [],
  latestTurn: {
    turnId: TurnId.make("lead-turn"),
    state: "completed",
    requestedAt: NOW,
    startedAt: NOW,
    completedAt: NOW,
    assistantMessageId: null,
  },
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  session: null,
  latestUserMessageAt: NOW,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
};
const detail: OrchestrationThread = {
  ...lead,
  modelSelection: model,
  deletedAt: null,
  messages: [
    {
      id: MessageId.make("user-message"),
      role: "user",
      text: "Implement the requested change.",
      turnId: TurnId.make("lead-turn"),
      streaming: false,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ],
  proposedPlans: [],
  activities: [],
  checkpoints: [],
};
const finishedTask: typeof CrewTaskRecoveryState.Type = {
  version: 1,
  taskId: "task-1",
  leadThreadId: LEAD,
  leadTurnId: TurnId.make("lead-turn"),
  role: "worker",
  subject: "worker task",
  attempts: [],
  report: { taskId: "task-1", role: "worker", status: "completed", result: "worker result" },
  collected: false,
  ended: true,
  auditState: "none",
};

const usageActivity = (turnId: TurnId): OrchestrationThreadActivity => ({
  id: EventId.make("proof-usage"),
  tone: "info",
  kind: "owned-usage",
  summary: "usage",
  turnId,
  createdAt: NOW,
  payload: {
    v: 1,
    scope: "main-turn",
    source: {
      driver: "claudeAgent",
      instanceId: "claudeAgent",
      turnId,
      runtimeEventId: "usage-event",
      nativeConversationId: null,
    },
    terminal: "completed",
    usage: {
      usageScope: "main_agent",
      hasSubagents: false,
      usageStatus: "complete",
      inputTokens: 1,
      outputTokens: 1,
    },
  },
});

const decodeTaskRecovery = Schema.decodeEffect(CrewTaskRecoveryJson);

const makeHarness = Effect.gen(function* () {
  const realStore = yield* CrewRuntimeStateLive.make;
  // How many times the service asked for one lead's pending deliveries.
  const pendingReads: string[] = [];
  const store: typeof realStore = {
    ...realStore,
    readPendingFollowUps: (leadId) => {
      pendingReads.push(leadId);
      return realStore.readPendingFollowUps(leadId);
    },
  };
  const receipts = yield* OrchestrationCommandReceiptRepository;
  const shouldFail = yield* Ref.make(false);
  // Set to an error string, every member turn started after that ends failed, carrying it.
  const memberTurnError = yield* Ref.make<string | null>(null);
  const failedMemberTurns = new Map<ThreadId, string>();
  const recordRejection = yield* Ref.make(false);
  const busy = yield* Ref.make(false);
  const crewOn = yield* Ref.make(false);
  const leadCrew = yield* Ref.make<CrewThreadOverride | null>(null);
  const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([]);
  // Drivers the memory gate admits, and the lead's latest user message when a test needs memory on it.
  const memoryDrivers: { current: ReadonlySet<string> } = { current: new Set() };
  // What the ledger says the lead's message really sent; null means everything it referenced.
  const memorySent: {
    current: ReadonlyArray<{ memoryId: string; version: number }> | null;
  } = { current: null };
  const leadMessage = yield* Ref.make<OrchestrationThread["messages"][number] | null>(null);
  const leadMemoryHold = yield* Ref.make(false);
  const dispatched = yield* Queue.unbounded<OrchestrationCommand>();
  // Domain events a test feeds the service, such as a lead turn's finished diff.
  const domainEvents = yield* Queue.unbounded<OrchestrationEvent>();
  const workerTurns = yield* Ref.make<ReadonlyArray<ProjectionTurn>>([]);
  const keepRunning = { current: false };
  /** The workspace the lead thread reports; null leaves audits without a directory. */
  const leadWorktree = { current: null as string | null };
  const slowCollection = yield* Ref.make(false);
  const commands = yield* Ref.make<ReadonlyArray<OrchestrationCommand>>([]);
  // Snapshots of crew member threads by id, for tests that need what a member's thread showed.
  const workerDetails = new Map<ThreadId, OrchestrationThread>();
  // Member thread sessions by id, for tests that need what reconcile settled a member to.
  const workerSessions = new Map<ThreadId, OrchestrationSession>();
  const dependencies = Layer.mergeAll(
    Layer.succeed(CrewRuntimeState, store),
    OrchestrationCommandReceiptRepositoryLive,
    Layer.mock(ProjectionTurnRepository)({
      listByThreadId: ({ threadId }) =>
        Ref.get(workerTurns).pipe(
          Effect.map((rows) => rows.filter((row) => row.threadId === threadId)),
        ),
    }),
    Layer.mock(ProviderRegistry)({ getProviders: Ref.get(providers) }),
    Layer.mock(ProjectMemorySendGate)({
      driverAllowed: (driverKind) => memoryDrivers.current.has(driverKind),
      sentForMessage: () =>
        Ref.get(leadMessage).pipe(
          Effect.map(
            (message) =>
              memorySent.current ??
              (message?.context?.records ?? []).map((record) => {
                const { memoryId, selectedVersion } = (record as { payload: unknown }).payload as {
                  memoryId: string;
                  selectedVersion: number;
                };
                return { memoryId, version: selectedVersion };
              }),
          ),
        ),
      threadHold: () =>
        Ref.get(leadMemoryHold).pipe(
          Effect.map((held) => (held ? Option.some("affected" as const) : Option.none())),
        ),
    }),
    Layer.mock(ServerSettingsService)({
      getSettings: Ref.get(crewOn).pipe(
        Effect.map((enabled) => ({
          ...DEFAULT_SERVER_SETTINGS,
          crew: { ...DEFAULT_SERVER_SETTINGS.crew, enabled },
        })),
      ),
    }),
    Layer.mock(CheckpointDiffQuery)({}),
    Layer.mock(GitVcsDriver)({}),
    Layer.mock(ProcessRunner)({}),
    serverConfigLayerTest(process.cwd(), { prefix: "t3-crew-service-test-" }),
    Layer.mock(ProjectionSnapshotQuery)({
      getProjectShellById: () => Effect.succeed(Option.none()),
      getThreadShellById: (threadId) =>
        Effect.all([Ref.get(busy), Ref.get(leadCrew)]).pipe(
          Effect.tap(() =>
            threadId !== LEAD
              ? Ref.get(slowCollection).pipe(
                  Effect.flatMap((slow) => (slow ? Effect.sleep("60 seconds") : Effect.void)),
                )
              : Effect.void,
          ),
          Effect.map(([running, crew]) =>
            threadId === OTHER_LEAD
              ? Option.some({ ...lead, id: OTHER_LEAD })
              : threadId !== LEAD
                ? failedMemberTurns.has(threadId)
                  ? Option.some({
                      ...lead,
                      id: threadId,
                      latestTurn: { ...lead.latestTurn!, state: "error" as const },
                      session: {
                        threadId,
                        status: "interrupted",
                        providerName: null,
                        runtimeMode: "full-access",
                        activeTurnId: null,
                        lastError: failedMemberTurns.get(threadId)!,
                        updatedAt: NOW,
                      },
                    })
                  : keepRunning.current
                    ? Option.some({
                        ...lead,
                        id: threadId,
                        latestTurn: { ...lead.latestTurn!, state: "running" as const },
                      })
                    : workerSessions.has(threadId)
                      ? Option.some({
                          ...lead,
                          id: threadId,
                          session: workerSessions.get(threadId)!,
                        })
                      : Option.none()
                : Option.some(
                    running
                      ? {
                          ...lead,
                          crew,
                          latestTurn: {
                            turnId: TurnId.make("follow-up-turn"),
                            state: "running" as const,
                            requestedAt: NOW,
                            startedAt: NOW,
                            completedAt: null,
                            assistantMessageId: null,
                          },
                        }
                      : { ...lead, crew, worktreePath: leadWorktree.current },
                  ),
          ),
        ),
      getThreadDetailById: (threadId) =>
        threadId !== LEAD
          ? Effect.succeed(Option.fromNullishOr(workerDetails.get(threadId)))
          : Ref.get(leadMessage).pipe(
              Effect.map((message) =>
                Option.some(
                  message === null
                    ? detail
                    : { ...detail, messages: [...detail.messages, message] },
                ),
              ),
            ),
    }),
    Layer.mock(OrchestrationEngineService)({
      subscribeDomainEvents: Effect.succeed(Stream.fromQueue(domainEvents)),
      dispatch: (command) =>
        Effect.gen(function* () {
          yield* Ref.update(commands, (previous) => [...previous, command]);
          yield* Queue.offer(dispatched, command);
          if (command.type === "thread.turn.start") {
            const memberError = yield* Ref.get(memberTurnError);
            if (
              memberError !== null &&
              command.threadId !== LEAD &&
              command.threadId !== OTHER_LEAD
            ) {
              failedMemberTurns.set(command.threadId, memberError);
            }
            const rejected = yield* Ref.get(shouldFail);
            if (!rejected || (yield* Ref.get(recordRejection))) {
              yield* receipts.upsert({
                commandId: command.commandId,
                aggregateKind: "thread",
                aggregateId: command.threadId,
                acceptedAt: NOW,
                resultSequence: NonNegativeInt.make(1),
                status: rejected ? "rejected" : "accepted",
                error: rejected ? "fixture rejection" : null,
              });
            }
            if (rejected) {
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: "fixture rejection",
              });
            }
            yield* Ref.set(busy, true);
          }
          return { sequence: 1 };
        }),
    }),
  );
  const start = Effect.gen(function* () {
    const scope = yield* Scope.make("sequential");
    yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
    const context = yield* Layer.buildWithScope(
      Layer.effect(CrewService.CrewService, CrewService.make).pipe(Layer.provide(dependencies)),
      scope,
    );
    return {
      crew: Context.get(context, CrewService.CrewService),
      close: Scope.close(scope, Exit.void),
    };
  });
  const seedTask = (task: typeof CrewTaskRecoveryState.Type) =>
    Effect.gen(function* () {
      yield* store.saveTask({
        task_id: task.taskId,
        lead_thread_id: task.leadThreadId,
        record_json: yield* Schema.encodeEffect(CrewTaskRecoveryJson)(task),
        updated_at: NOW,
      });
    });
  const seed = (task: typeof CrewTaskRecoveryState.Type = finishedTask) =>
    Effect.gen(function* () {
      yield* seedTask(task);
      const delivery: typeof CrewFollowUpRecoveryJson.Type = {
        version: 1,
        taskIds: task.role === "auditor" ? [] : [task.taskId],
        auditTaskIds: task.role === "auditor" ? [task.taskId] : [],
        command: {
          type: "thread.turn.start",
          commandId: CommandId.make("server:crew-follow-up:delivery-1"),
          threadId: LEAD,
          message: {
            messageId: MessageId.make("follow-up-message"),
            role: "user",
            text: "Follow up on the completed crew work.",
            attachments: [],
          },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdAt: NOW,
        },
      };
      yield* store.prepareFollowUp({
        delivery_id: "delivery-1",
        lead_thread_id: LEAD,
        command_id: delivery.command.commandId,
        message_id: delivery.command.message.messageId,
        record_json: yield* Schema.encodeEffect(CrewFollowUpRecoveryJson)(delivery),
        created_at: NOW,
      });
      return delivery;
    });
  return {
    keepRunning,
    leadWorktree,
    slowCollection,
    store,
    pendingReads,
    receipts,
    shouldFail,
    memberTurnError,
    recordRejection,
    busy,
    crewOn,
    leadCrew,
    providers,
    memoryDrivers,
    memorySent,
    leadMessage,
    leadMemoryHold,
    dispatched,
    domainEvents,
    workerTurns,
    workerDetails,
    workerSessions,
    commands,
    start,
    seed,
    seedTask,
  };
});

const testLayers = Layer.mergeAll(
  Layer.provideMerge(OrchestrationCommandReceiptRepositoryLive, SqlitePersistenceMemory),
  NodeServices.layer,
);

describe("Crew service restart delivery", () => {
  it.effect("looks for pending deliveries once per lead at startup, not once per task", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      for (const id of ["task-1", "task-2", "task-3"]) {
        yield* harness.seedTask({
          ...finishedTask,
          taskId: id,
          collected: true,
          report: { taskId: id, role: "worker", status: "completed", result: "done" },
        });
      }
      const service = yield* harness.start;
      assert.deepEqual(harness.pendingReads, [LEAD]);
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect(
    "recovers an accepted command before its acknowledgement without starting another turn",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        const pending = yield* harness.seed();
        yield* harness.receipts.upsert({
          commandId: pending.command.commandId,
          aggregateKind: "thread",
          aggregateId: LEAD,
          acceptedAt: NOW,
          resultSequence: NonNegativeInt.make(1),
          status: "accepted",
          error: null,
        });
        yield* Ref.set(harness.busy, true);
        const service = yield* harness.start;
        const tasks = yield* harness.store.readTasks;
        const restored = yield* Schema.decodeEffect(CrewTaskRecoveryJson)(tasks[0]!.record_json);
        assert.isTrue(restored.collected);
        assert.deepEqual(yield* harness.store.readSettledFollowUps, []);
        assert.equal(
          (yield* Ref.get(harness.commands)).filter(
            (command) => command.type === "thread.turn.start",
          ).length,
          0,
        );
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("retains a rejected request and gives its next attempt fresh identities", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      const original = yield* harness.seed();
      yield* Ref.set(harness.shouldFail, true);
      yield* Ref.set(harness.recordRejection, true);
      const first = yield* harness.start;
      assert.equal((yield* harness.store.readPendingFollowUps(LEAD)).length, 1);
      const before = yield* Schema.decodeEffect(CrewTaskRecoveryJson)(
        (yield* harness.store.readTasks)[0]!.record_json,
      );
      assert.isFalse(before.collected);
      yield* first.close;
      yield* Ref.set(harness.shouldFail, false);
      const second = yield* harness.start;
      const starts = (yield* Ref.get(harness.commands)).filter(
        (command) => command.type === "thread.turn.start",
      );
      assert.equal(starts.length, 2);
      assert.equal(starts[0]!.commandId, original.command.commandId);
      assert.notEqual(starts[1]!.commandId, original.command.commandId);
      assert.notEqual(starts[1]!.message.messageId, original.command.message.messageId);
      // Both the rejected and the delivered request are finished, so neither row is kept.
      assert.deepEqual(yield* harness.store.readSettledFollowUps, []);
      assert.deepEqual(yield* harness.store.readPendingFollowUps(LEAD), []);
      yield* second.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("acknowledges only audits captured in the persisted delivery", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* Ref.set(harness.crewOn, true);
      const audit: typeof CrewTaskRecoveryState.Type = {
        ...finishedTask,
        taskId: "audit-1",
        role: "auditor",
        auditState: "pending",
        report: {
          taskId: "audit-1",
          role: "auditor",
          status: "completed",
          result: "- missing test\n**Verdict:** needs changes",
        },
      };
      yield* harness.seed(audit);
      yield* harness.seedTask({
        ...audit,
        taskId: "audit-2",
        report: { ...audit.report!, taskId: "audit-2" },
      });
      const first = yield* harness.start;
      const states = yield* Effect.forEach(yield* harness.store.readTasks, (row) =>
        Schema.decodeEffect(CrewTaskRecoveryJson)(row.record_json),
      );
      assert.equal(states.find((state) => state.taskId === "audit-1")?.auditState, "delivered");
      assert.equal(states.find((state) => state.taskId === "audit-2")?.auditState, "pending");
      yield* first.close;
      yield* Ref.set(harness.busy, false);
      const second = yield* harness.start;
      const delivered = yield* Effect.forEach(yield* harness.store.readTasks, (row) =>
        Schema.decodeEffect(CrewTaskRecoveryJson)(row.record_json),
      );
      assert.isTrue(delivered.every((state) => state.auditState === "delivered"));
      yield* second.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect(
    "queues an audit fix only for a proven P1, not for an unproven lead or deferred work",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* Ref.set(harness.crewOn, true);
        const finding = (extra: object) => ({
          severity: "P1",
          confidence: 0.9,
          title: "Breaks login",
          ...extra,
        });
        const audit = (taskId: string, review: object): typeof CrewTaskRecoveryState.Type => ({
          ...finishedTask,
          taskId,
          role: "auditor",
          ended: false,
          auditState: "none",
          report: {
            taskId,
            role: "auditor",
            status: "completed",
            result: `Verdict: needs changes\n\`\`\`json\n${JSON.stringify({
              verdict: "needs changes",
              summary: "x",
              ...review,
            })}\n\`\`\``,
          },
        });
        yield* harness.seedTask(
          audit("audit-unproven", { findings: [finding({ proven: false, level: "line" })] }),
        );
        yield* harness.seedTask(
          audit("audit-proven", {
            findings: [finding({ proven: true, level: "ran", evidence: "login.test.ts fails" })],
          }),
        );
        yield* harness.seedTask(
          audit("audit-deferred", { findings: [], deferred: ["User publishes the release"] }),
        );
        const service = yield* harness.start;
        yield* service.crew.wait({
          threadId: LEAD,
          taskIds: ["audit-unproven", "audit-proven", "audit-deferred"],
        });
        const states = yield* Effect.forEach(yield* harness.store.readTasks, (row) =>
          Schema.decodeEffect(CrewTaskRecoveryJson)(row.record_json),
        );
        for (const taskId of ["audit-unproven", "audit-deferred"]) {
          assert.equal(states.find((state) => state.taskId === taskId)?.auditState, "skipped");
        }
        assert.notEqual(
          states.find((state) => state.taskId === "audit-proven")?.auditState,
          "skipped",
        );
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  describe("a review loop that ends on a limit", () => {
    const followUpText = (round: number, fixes: number) =>
      `<oop_crew_follow_up round="${round}" fixes="${fixes}">follow-up</oop_crew_follow_up>`;
    const review = (blocking: boolean) =>
      `Verdict: ${blocking ? "needs changes" : "approve"}\n\`\`\`json\n${JSON.stringify({
        verdict: blocking ? "needs changes" : "approve",
        summary: "x",
        findings: blocking
          ? [
              {
                severity: "P1",
                confidence: 0.9,
                title: "Breaks login",
                proven: true,
                level: "ran",
                evidence: "login.test.ts fails",
              },
            ]
          : [],
      })}\n\`\`\``;
    const cappedNotes = (commands: ReadonlyArray<OrchestrationCommand>) =>
      commands.flatMap((command) =>
        command.type === "thread.activity.append" && command.activity.kind === "crew.audit-capped"
          ? [command.activity]
          : [],
      );

    it.effect.each([
      { name: "fix rounds", round: 2, fixes: 2, limit: "fix-rounds", count: 2, max: 2 },
      { name: "follow-up turns", round: 4, fixes: 0, limit: "follow-ups", count: 4, max: 4 },
    ])("is recorded once for the $name limit, and not again after a restart", (hit) =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* Ref.set(harness.crewOn, true);
        yield* Ref.set(harness.leadMessage, {
          id: MessageId.make("lead-follow-up"),
          role: "user",
          text: followUpText(hit.round, hit.fixes),
          turnId: TurnId.make("lead-turn"),
          streaming: false,
          createdAt: NOW,
          updatedAt: NOW,
        });
        yield* harness.seedTask({
          ...finishedTask,
          taskId: "audit-1",
          role: "auditor",
          ended: false,
          auditState: "none",
          report: { taskId: "audit-1", role: "auditor", status: "completed", result: review(true) },
        });
        const first = yield* harness.start;
        yield* first.crew.wait({ threadId: LEAD, taskIds: ["audit-1"] });
        const notes = cappedNotes(yield* Ref.get(harness.commands));
        assert.equal(notes.length, 1);
        assert.include(notes[0]!.summary, "stopped at its limit");
        assert.include(notes[0]!.summary, `${hit.count} of ${hit.max}`);
        assert.deepEqual(notes[0]!.payload, {
          crewRole: "auditor",
          limit: hit.limit,
          count: hit.count,
          max: hit.max,
        });
        const states = yield* Effect.forEach(yield* harness.store.readTasks, (row) =>
          decodeTaskRecovery(row.record_json),
        );
        assert.equal(states.find((state) => state.taskId === "audit-1")?.auditState, "skipped");
        yield* first.close;
        const second = yield* harness.start;
        assert.equal(cappedNotes(yield* Ref.get(harness.commands)).length, 1);
        yield* second.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );

    it.effect.each([
      { name: "an approval at the limit", result: review(false), round: 2, fixes: 2 },
      {
        name: "a needs-changes review that still has a fix round",
        result: review(true),
        round: 1,
        fixes: 1,
      },
    ])("is not recorded for $name", (input) =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* Ref.set(harness.crewOn, true);
        yield* Ref.set(harness.leadMessage, {
          id: MessageId.make("lead-follow-up"),
          role: "user",
          text: followUpText(input.round, input.fixes),
          turnId: TurnId.make("lead-turn"),
          streaming: false,
          createdAt: NOW,
          updatedAt: NOW,
        });
        yield* harness.seedTask({
          ...finishedTask,
          taskId: "audit-1",
          role: "auditor",
          ended: false,
          auditState: "none",
          report: { taskId: "audit-1", role: "auditor", status: "completed", result: input.result },
        });
        const service = yield* harness.start;
        yield* service.crew.wait({ threadId: LEAD, taskIds: ["audit-1"] });
        assert.equal(cappedNotes(yield* Ref.get(harness.commands)).length, 0);
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );
  });

  it.effect("hands a result that finished after the crew went off on as plain information", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      // The harness crew is off: this report arrived after the user switched it off.
      yield* harness.seedTask(finishedTask);
      const service = yield* harness.start;
      const starts = (yield* Ref.get(harness.commands)).filter(
        (command) => command.type === "thread.turn.start",
      );
      assert.equal(starts.length, 1);
      const text = starts[0]!.type === "thread.turn.start" ? starts[0]!.message.text : "";
      assert.include(text, "worker result");
      assert.include(text, "OOP Crew is off: use these results if they help");
      assert.include(text, "do not start new crew tasks");
      assert.notInclude(text, "crew_wait");
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("drops a pending audit fix request once the crew is off, and says why", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* harness.seedTask({
        ...finishedTask,
        taskId: "audit-1",
        role: "auditor",
        auditState: "pending",
        report: {
          taskId: "audit-1",
          role: "auditor",
          status: "completed",
          result: "- missing test\n**Verdict:** needs changes",
        },
      });
      const service = yield* harness.start;
      const states = yield* Effect.forEach(yield* harness.store.readTasks, (row) =>
        decodeTaskRecovery(row.record_json),
      );
      assert.equal(states[0]!.auditState, "skipped");
      assert.equal(
        (yield* Ref.get(harness.commands)).filter((command) => command.type === "thread.turn.start")
          .length,
        0,
      );
      const activities = (yield* Ref.get(harness.commands)).filter(
        (command) => command.type === "thread.activity.append",
      );
      assert.isTrue(
        activities.some(
          (command) =>
            command.type === "thread.activity.append" &&
            command.activity.summary.includes("OOP Crew is off"),
        ),
      );
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("says once when the follow-up cap drops unfinished results", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      // The lead already burned its follow-up budget, so these late reports can only be dropped.
      yield* Ref.set(harness.crewOn, true);
      yield* Ref.set(harness.leadMessage, {
        id: MessageId.make("lead-follow-up"),
        role: "user",
        text: '<oop_crew_follow_up round="4" fixes="0">last follow-up</oop_crew_follow_up>',
        turnId: TurnId.make("lead-turn"),
        streaming: false,
        createdAt: NOW,
        updatedAt: NOW,
      });
      yield* harness.seedTask({
        ...finishedTask,
        report: { taskId: "task-1", role: "worker", status: "partial", result: "half done" },
      });
      yield* harness.seedTask({
        ...finishedTask,
        taskId: "task-2",
        subject: "expert task",
        role: "expert",
        report: { taskId: "task-2", role: "expert", status: "blocked", result: "needs a decision" },
      });
      const service = yield* harness.start;
      assert.equal(
        (yield* Ref.get(harness.commands)).filter((command) => command.type === "thread.turn.start")
          .length,
        0,
      );
      const dropped = (yield* Ref.get(harness.commands)).find(
        (command) =>
          command.type === "thread.activity.append" &&
          command.activity.kind === "crew.results-dropped",
      );
      if (dropped?.type !== "thread.activity.append") {
        assert.fail("expected a crew.results-dropped activity");
      }
      assert.include(
        dropped.activity.summary,
        "Crew left work unfinished: worker task, expert task",
      );
      assert.equal(dropped.activity.turnId, TurnId.make("lead-turn"));
      const payload = dropped.activity.payload as {
        tasks?: ReadonlyArray<{ crewRole?: string; subject?: string; status?: string }>;
      };
      assert.deepEqual(
        payload.tasks?.map((task) => [task.crewRole, task.subject, task.status]),
        [
          ["worker", "worker task", "partial"],
          ["expert", "expert task", "blocked"],
        ],
      );
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("does not say a cap-dropped report reached the lead", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* Ref.set(harness.crewOn, true);
      yield* Ref.set(harness.leadMessage, {
        id: MessageId.make("lead-follow-up"),
        role: "user",
        text: '<oop_crew_follow_up round="4" fixes="0">last follow-up</oop_crew_follow_up>',
        turnId: TurnId.make("lead-turn"),
        streaming: false,
        createdAt: NOW,
        updatedAt: NOW,
      });
      yield* harness.seedTask({
        ...finishedTask,
        report: { taskId: "task-1", role: "worker", status: "partial", result: "half done" },
      });
      const service = yield* harness.start;
      const collected = (yield* Ref.get(harness.commands)).filter(
        (command) =>
          command.type === "thread.activity.append" && command.activity.kind === "task.collected",
      );
      assert.equal(collected.length, 1);
      const only = collected[0];
      if (only?.type !== "thread.activity.append") {
        assert.fail("expected a task.collected activity");
      }
      assert.notInclude(only.activity.summary, "reached the lead");
      assert.include(only.activity.summary, "not delivered to the lead");
      assert.equal((only.activity.payload as { dropped?: boolean }).dropped, true);
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("stays quiet about cap-dropped results once the crew is off", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* Ref.set(harness.leadMessage, {
        id: MessageId.make("lead-follow-up"),
        role: "user",
        text: '<oop_crew_follow_up round="4" fixes="0">last follow-up</oop_crew_follow_up>',
        turnId: TurnId.make("lead-turn"),
        streaming: false,
        createdAt: NOW,
        updatedAt: NOW,
      });
      yield* harness.seedTask({
        ...finishedTask,
        report: { taskId: "task-1", role: "worker", status: "partial", result: "half done" },
      });
      const service = yield* harness.start;
      const dropped = (yield* Ref.get(harness.commands)).filter(
        (command) =>
          command.type === "thread.activity.append" &&
          command.activity.kind === "crew.results-dropped",
      );
      assert.equal(dropped.length, 0);
      const states = yield* Effect.forEach(yield* harness.store.readTasks, (row) =>
        decodeTaskRecovery(row.record_json),
      );
      assert.isTrue(states.every((state) => state.collected));
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("does not queue a fix when an audit finishes with the crew off", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* harness.seedTask({
        ...finishedTask,
        taskId: "audit-1",
        role: "auditor",
        ended: false,
        auditState: "none",
        report: {
          taskId: "audit-1",
          role: "auditor",
          status: "completed",
          result: "- missing test\n**Verdict:** needs changes",
        },
      });
      const service = yield* harness.start;
      yield* service.crew.wait({ threadId: LEAD, taskIds: ["audit-1"] });
      const states = yield* Effect.forEach(yield* harness.store.readTasks, (row) =>
        decodeTaskRecovery(row.record_json),
      );
      assert.equal(states[0]!.auditState, "skipped");
      assert.equal(
        (yield* Ref.get(harness.commands)).filter((command) => command.type === "thread.turn.start")
          .length,
        0,
      );
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("recovers the original worker turn without replaying or settling later work", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      const workerId = ThreadId.make("worker-1");
      yield* harness.seedTask({
        ...finishedTask,
        report: null,
        ended: false,
        attempts: [
          {
            model: "worker-model",
            threadId: workerId,
            messageId: MessageId.make("worker-request"),
          },
        ],
      });
      const original: ProjectionTurn = {
        threadId: workerId,
        turnId: TurnId.make("worker-turn"),
        pendingMessageId: MessageId.make("worker-request"),
        sourceProposedPlanThreadId: null,
        sourceProposedPlanId: null,
        assistantMessageId: null,
        state: "completed",
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: NOW,
        checkpointTurnCount: null,
        checkpointRef: null,
        checkpointStatus: null,
        checkpointFiles: [],
      };
      yield* Ref.set(harness.workerTurns, [
        original,
        {
          ...original,
          turnId: TurnId.make("later-user-turn"),
          pendingMessageId: MessageId.make("later-user-message"),
          state: "running",
          completedAt: null,
        },
      ]);
      const service = yield* harness.start;
      const result = yield* service.crew.wait({ threadId: LEAD, taskIds: ["task-1"] });
      // The recovered thread detail has no readable reply, so nothing says the task finished.
      assert.equal(result[0]!.status, "partial");
      // A recovered report still names the model its last attempt ran on.
      assert.equal(result[0]!.model, "worker-model");
      assert.isFalse(
        (yield* Ref.get(harness.commands)).some(
          (command) =>
            command.type === "thread.create" ||
            (command.type === "thread.settle" && command.threadId === workerId) ||
            (command.type === "thread.turn.start" && command.threadId === workerId),
        ),
      );
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  for (const scenario of [
    {
      name: "an orphaned session",
      sameTurn: true,
      reason: ORPHANED_PROVIDER_SESSION_ERROR,
      turnState: "interrupted",
      outcome: "failed",
      board: "failed",
    },
    {
      name: "a tool interrupted by a restart",
      sameTurn: true,
      reason: INTERRUPTED_WORK_ERROR,
      turnState: "error",
      outcome: "interrupted",
      board: "stopped",
    },
    {
      name: "a failed turn followed by a later restart",
      sameTurn: false,
      reason: INTERRUPTED_WORK_ERROR,
      turnState: "error",
      outcome: "failed",
      board: "failed",
    },
  ] as const) {
    it.effect(`recovers ${scenario.name} as ${scenario.outcome}`, () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        const workerId = ThreadId.make("worker-orphan");
        const turnId = scenario.sameTurn ? lead.latestTurn!.turnId : TurnId.make("older-turn");
        yield* harness.seedTask({
          ...finishedTask,
          report: null,
          ended: false,
          attempts: [
            {
              model: "worker-model",
              threadId: workerId,
              messageId: MessageId.make("orphan-request"),
            },
          ],
        });
        yield* Ref.set(harness.workerTurns, [
          {
            threadId: workerId,
            turnId,
            pendingMessageId: MessageId.make("orphan-request"),
            sourceProposedPlanThreadId: null,
            sourceProposedPlanId: null,
            assistantMessageId: null,
            state: scenario.turnState,
            requestedAt: NOW,
            startedAt: NOW,
            completedAt: null,
            checkpointTurnCount: null,
            checkpointRef: null,
            checkpointStatus: null,
            checkpointFiles: [],
          },
        ]);
        // Startup reconciliation recorded the reason on the member session.
        harness.workerSessions.set(workerId, {
          threadId: workerId,
          status: scenario.turnState,
          providerName: null,
          runtimeMode: "full-access",
          activeTurnId: null,
          lastError: scenario.reason,
          updatedAt: NOW,
        });
        // Usage is already persisted for the recovered turn.
        harness.workerDetails.set(workerId, {
          ...detail,
          id: workerId,
          latestTurn: null,
          messages: [],
          activities: [usageActivity(turnId)],
        });
        const service = yield* harness.start;
        const result = yield* service.crew.wait({ threadId: LEAD, taskIds: ["task-1"] });
        assert.equal(result[0]!.status, scenario.outcome);
        if (scenario.outcome === "interrupted")
          assert.include(result[0]!.result ?? "", scenario.reason);
        const [row] = yield* harness.store.readTasks;
        const stored = yield* decodeTaskRecovery(row!.record_json);
        if (scenario.sameTurn)
          assert.include(stored.attempts.at(-1), {
            error: "The server restarted while the attempt was running.",
            kind: "restart",
          });
        else assert.isUndefined(stored.attempts.at(-1)?.kind);
        const completed = yield* Stream.fromQueue(harness.dispatched).pipe(
          Stream.filter((command) => command.type === "thread.activity.append"),
          Stream.filter(
            (command) => command.threadId === LEAD && command.activity.kind === "task.completed",
          ),
          Stream.runHead,
        );
        const payload = Option.getOrThrow(completed).activity.payload as { status?: string };
        assert.equal(payload.status, scenario.board);
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );
  }

  it.effect("still ends a member the user stopped as stopped", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      const workerId = ThreadId.make("worker-stopped");
      yield* harness.seedTask({
        ...finishedTask,
        report: null,
        ended: false,
        stopped: STOPPED_ON_REQUEST,
        attempts: [
          {
            model: "worker-model",
            threadId: workerId,
            messageId: MessageId.make("stopped-request"),
          },
        ],
      });
      yield* Ref.set(harness.workerTurns, [
        {
          threadId: workerId,
          turnId: TurnId.make("stopped-turn"),
          pendingMessageId: MessageId.make("stopped-request"),
          sourceProposedPlanThreadId: null,
          sourceProposedPlanId: null,
          assistantMessageId: null,
          state: "interrupted",
          requestedAt: NOW,
          startedAt: NOW,
          completedAt: null,
          checkpointTurnCount: null,
          checkpointRef: null,
          checkpointStatus: null,
          checkpointFiles: [],
        },
      ]);
      harness.workerSessions.set(workerId, {
        threadId: workerId,
        status: "interrupted",
        providerName: null,
        runtimeMode: "full-access",
        activeTurnId: null,
        lastError: ORPHANED_PROVIDER_SESSION_ERROR,
        updatedAt: NOW,
      });
      const service = yield* harness.start;
      const result = yield* service.crew.wait({ threadId: LEAD, taskIds: ["task-1"] });
      assert.equal(result[0]!.status, "interrupted");
      let completed;
      // completionEvidence waits on a 1-second stream timeout the recovery needs clock for.
      for (let i = 0; i < 60 && completed === undefined; i += 1) {
        yield* TestClock.adjust("50 millis");
        completed = (yield* Ref.get(harness.commands)).find(
          (command) =>
            command.type === "thread.activity.append" && command.activity.kind === "task.completed",
        );
      }
      assert.exists(completed);
      if (completed?.type === "thread.activity.append") {
        const payload = completed.activity.payload as { status?: string };
        assert.equal(payload.status, "stopped");
      }
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("keeps a finished report when post-wait collection times out", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      // Collected before the restart: the lead's late-report follow-up already skips this
      // task, so a collection timeout must not lose its report behind a "running" row.
      yield* harness.seedTask({
        ...finishedTask,
        taskId: "task-a",
        collected: true,
        report: {
          taskId: "task-a",
          role: "worker",
          status: "completed",
          result: "a finished result that must not be lost",
        },
      });
      const workerId = ThreadId.make("worker-collect-slow");
      yield* harness.seedTask({
        ...finishedTask,
        taskId: "task-b",
        report: null,
        ended: false,
        attempts: [
          { model: "worker-model", threadId: workerId, messageId: MessageId.make("b-request") },
        ],
      });
      yield* Ref.set(harness.workerTurns, [
        {
          threadId: workerId,
          turnId: TurnId.make("b-turn"),
          pendingMessageId: MessageId.make("b-request"),
          sourceProposedPlanThreadId: null,
          sourceProposedPlanId: null,
          assistantMessageId: null,
          state: "running",
          requestedAt: NOW,
          startedAt: NOW,
          completedAt: null,
          checkpointTurnCount: null,
          checkpointRef: null,
          checkpointStatus: null,
          checkpointFiles: [],
        },
      ]);
      const service = yield* harness.start;
      yield* Ref.set(harness.slowCollection, true);
      const reports = yield* Deferred.make<ReadonlyArray<CrewService.CrewTaskReport>>();
      yield* service.crew
        .wait({ threadId: LEAD, taskIds: ["task-a", "task-b"], timeoutSeconds: 1 })
        .pipe(
          Effect.flatMap((value) => Deferred.succeed(reports, value)),
          Effect.forkChild,
        );
      // One second for the still-running member, then the five-second collect budget.
      yield* TestClock.adjust("6 seconds");
      const result = yield* Deferred.await(reports);
      assert.deepEqual(
        result.find((report) => report.taskId === "task-a"),
        {
          taskId: "task-a",
          role: "worker",
          status: "completed",
          result: "a finished result that must not be lost",
        },
      );
      assert.equal(result.find((report) => report.taskId === "task-b")?.status, "running");
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect(
    "restores a pending audit whose report the current rules would no longer block on",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        // Saved by an older server: an unproven P1 then blocked, now it does not.
        const oldAudit: typeof CrewTaskRecoveryState.Type = {
          ...finishedTask,
          taskId: "audit-old",
          role: "auditor",
          ended: true,
          auditState: "pending",
          report: {
            taskId: "audit-old",
            role: "auditor",
            status: "completed",
            result:
              'Verdict: needs changes\n```json\n{"verdict":"needs changes","summary":"x","findings":[{"severity":"P1","confidence":0.9,"title":"bug"}]}\n```',
          },
        };
        yield* harness.seedTask(oldAudit);
        yield* harness.seedTask(finishedTask);
        const service = yield* harness.start;
        const result = yield* service.crew.wait({
          threadId: LEAD,
          taskIds: ["audit-old", "task-1"],
        });
        assert.deepEqual(
          result.map((report) => report.status),
          ["completed", "completed"],
        );
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("clips a long report for crew_wait but keeps the full text stored", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      const full = `${"finding detail. ".repeat(300)}\nStatus: partial\n\`\`\`json\n${"x".repeat(3_000)}\n\`\`\``;
      yield* harness.seedTask({
        ...finishedTask,
        report: { taskId: "task-1", role: "worker", status: "completed", result: full },
      });
      const service = yield* harness.start;
      const [report] = yield* service.crew.wait({ threadId: LEAD, taskIds: ["task-1"] });
      assert.isAtMost(report!.result!.length, 2_500);
      assert.include(report!.result!, "…[truncated]…");
      assert.include(report!.result!, "Status: partial");
      const states = yield* Effect.forEach(yield* harness.store.readTasks, (row) =>
        decodeTaskRecovery(row.record_json),
      );
      assert.equal(states[0]!.report?.result, full);
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("skips one corrupt checkpoint and still restores the others", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* harness.store.saveTask({
        task_id: "task-bad",
        lead_thread_id: LEAD,
        record_json: '{"version":99}',
        updated_at: NOW,
      });
      yield* harness.seedTask({
        ...finishedTask,
        taskId: "task-second",
        report: { taskId: "task-second", role: "worker", status: "completed", result: "second" },
      });
      yield* harness.store.saveTask({
        task_id: "task-liar",
        lead_thread_id: LEAD,
        record_json: yield* Schema.encodeEffect(CrewTaskRecoveryJson)({
          ...finishedTask,
          taskId: "other-id",
        }),
        updated_at: NOW,
      });
      yield* harness.seedTask(finishedTask);
      const service = yield* harness.start;
      const result = yield* service.crew.wait({
        threadId: LEAD,
        taskIds: ["task-1", "task-second"],
      });
      assert.deepEqual(
        result.map((report) => report.status),
        ["completed", "completed"],
      );
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  for (const observed of [true, false]) {
    it.effect(
      `publishes ${observed ? "observed tests" : "a test claim"} for a recovered task`,
      () =>
        Effect.gen(function* () {
          const harness = yield* makeHarness;
          const workerId = ThreadId.make("worker-proof");
          const turnId = TurnId.make("worker-proof-turn");
          yield* harness.seedTask({
            ...finishedTask,
            report: null,
            ended: false,
            attempts: [
              {
                model: "worker-model",
                threadId: workerId,
                messageId: MessageId.make("proof-request"),
              },
            ],
          });
          yield* Ref.set(harness.workerTurns, [
            {
              threadId: workerId,
              turnId,
              pendingMessageId: MessageId.make("proof-request"),
              sourceProposedPlanThreadId: null,
              sourceProposedPlanId: null,
              assistantMessageId: MessageId.make("proof-reply"),
              state: "completed",
              requestedAt: NOW,
              startedAt: NOW,
              completedAt: NOW,
              checkpointTurnCount: null,
              checkpointRef: null,
              checkpointStatus: null,
              checkpointFiles: [],
            },
          ]);
          harness.workerDetails.set(workerId, {
            ...detail,
            id: workerId,
            latestTurn: { ...lead.latestTurn!, turnId },
            messages: [
              ...detail.messages,
              {
                id: MessageId.make("proof-reply"),
                role: "assistant",
                text: observed
                  ? "Fixed it.\nStatus: done"
                  : 'Fixed it.\nStatus: done\n```json\n{"status":"done","summary":"Fixed it.","verification":{"command":"vp test","passed":true}}\n```',
                turnId,
                streaming: false,
                createdAt: NOW,
                updatedAt: NOW,
              },
            ],
            activities: [
              ...(observed
                ? [
                    {
                      id: EventId.make("proof-activity"),
                      tone: "tool",
                      kind: "tool.completed",
                      summary: "ran tests",
                      turnId,
                      createdAt: NOW,
                      payload: {
                        itemType: "command_execution",
                        status: "completed",
                        data: { command: "vp test run src/a.test.ts" },
                      },
                    },
                  ]
                : []),
              usageActivity(turnId),
            ],
          } as OrchestrationThread);
          const service = yield* harness.start;
          const result = yield* service.crew.wait({ threadId: LEAD, taskIds: ["task-1"] });
          assert.equal(result[0]!.proof?.verdict, observed ? "verified" : "inconclusive");
          const activity = yield* Stream.fromQueue(harness.dispatched).pipe(
            Stream.filter((command) => command.type === "thread.activity.append"),
            Stream.filter((command) => command.activity.kind === "task.completed"),
            Stream.runHead,
          );
          const payload = Option.getOrThrow(activity).activity.payload as {
            tested?: boolean;
            testsReported?: boolean;
          };
          assert.equal(payload.tested, observed);
          assert.equal(payload.testsReported, observed ? undefined : true);
          yield* service.close;
        }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );
  }

  it.effect("retains failed delivery and reuses its identities after service recreation", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      const pending = yield* harness.seed();
      yield* Ref.set(harness.shouldFail, true);
      const first = yield* harness.start;
      const before = yield* harness.store.readTasks;
      const uncollected = yield* Schema.decodeEffect(CrewTaskRecoveryJson)(before[0]!.record_json);
      assert.isFalse(uncollected.collected);
      assert.equal((yield* harness.store.readPendingFollowUps(LEAD)).length, 1);
      yield* first.close;
      yield* Ref.set(harness.shouldFail, false);
      const second = yield* harness.start;
      const starts = (yield* Ref.get(harness.commands)).filter(
        (command) => command.type === "thread.turn.start",
      );
      assert.equal(starts.length, 2);
      for (const start of starts) {
        assert.equal(start.commandId, pending.command.commandId);
        assert.equal(start.message.messageId, pending.command.message.messageId);
      }
      assert.deepEqual(yield* harness.store.readPendingFollowUps(LEAD), []);
      assert.deepEqual(yield* harness.store.readSettledFollowUps, []);
      yield* second.close;
      const third = yield* harness.start;
      assert.equal(
        (yield* Ref.get(harness.commands)).filter((command) => command.type === "thread.turn.start")
          .length,
        2,
      );
      yield* third.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );
});

describe("Crew service task retry", () => {
  const failedTask: typeof CrewTaskRecoveryState.Type = {
    ...finishedTask,
    taskId: "task-2",
    report: { taskId: "task-2", role: "worker", status: "failed", result: null },
  };
  const refusal = (
    input: { readonly threadId?: ThreadId; readonly taskId: string },
    options: { readonly crewOn: boolean },
  ) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* harness.seedTask(finishedTask);
      yield* harness.seedTask(failedTask);
      yield* Ref.set(harness.crewOn, options.crewOn);
      const service = yield* harness.start;
      const error = yield* service.crew
        .retryTask({ threadId: input.threadId ?? LEAD, taskId: input.taskId })
        .pipe(Effect.flip);
      yield* service.close;
      return error.reason;
    }).pipe(Effect.scoped);

  it.effect("refuses while crew is off", () =>
    Effect.gen(function* () {
      assert.include(yield* refusal({ taskId: "task-2" }, { crewOn: false }), "off");
    }).pipe(Effect.provide(testLayers)),
  );

  it.effect("refuses an unknown lead, an unknown task, and a task that finished", () =>
    Effect.gen(function* () {
      const on = { crewOn: true };
      assert.include(
        yield* refusal({ threadId: ThreadId.make("other"), taskId: "task-2" }, on),
        "not available",
      );
      assert.include(yield* refusal({ taskId: "missing" }, on), "not available to retry");
      assert.include(yield* refusal({ taskId: "task-1" }, on), "without finishing");
    }).pipe(Effect.provide(testLayers)),
  );

  it.effect("refuses a failed task whose brief is gone", () =>
    Effect.gen(function* () {
      assert.include(
        yield* refusal({ taskId: "task-2" }, { crewOn: true }),
        "original brief is no longer available",
      );
    }).pipe(Effect.provide(testLayers)),
  );
});

describe("Crew service per-thread crew", () => {
  const provider = (instanceId: string, driver: string, slugs: ReadonlyArray<string>) =>
    ({
      instanceId,
      driver,
      displayName: instanceId,
      enabled: true,
      installed: true,
      availability: "available",
      status: "ready",
      auth: { status: "authenticated" },
      models: slugs.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
    }) as unknown as ServerProvider;
  const team = [
    provider("provider-1", "claudeAgent", ["worker-model", "claude-haiku-5", "claude-opus-5"]),
    provider("codex", "codex", ["gpt-5.4", "gpt-5.4-mini"]),
  ];
  const pin = (modelSlug: string) => ({
    instanceId: ProviderInstanceId.make("codex"),
    model: modelSlug,
  });

  const started = Effect.gen(function* () {
    const harness = yield* makeHarness;
    yield* Ref.set(harness.providers, team);
    yield* Ref.set(harness.crewOn, true);
    const service = yield* harness.start;
    return { harness, service };
  });
  const workerOf = (roster: {
    readonly roles: ReadonlyArray<{ role: string; model: string | null }>;
  }) => roster.roles.find((entry) => entry.role === "worker")?.model;

  it.effect("bounds slow post-wait collection so the call ends before the tool timeout", () =>
    Effect.gen(function* () {
      const { harness, service } = yield* started;
      harness.keepRunning.current = true;
      const task = yield* service.crew.delegate({ threadId: LEAD, role: "worker", task: "work" });
      for (;;) {
        if ((yield* Queue.take(harness.dispatched)).type === "thread.turn.start") break;
      }
      yield* Ref.set(harness.slowCollection, true);
      const completed = yield* Ref.make(false);
      yield* service.crew.wait({ threadId: LEAD, taskIds: [task.taskId], timeoutSeconds: 50 }).pipe(
        Effect.tap(() => Ref.set(completed, true)),
        Effect.forkChild,
      );
      yield* TestClock.adjust("54 seconds");
      assert.isFalse(yield* Ref.get(completed));
      yield* TestClock.adjust("1 second");
      assert.isTrue(yield* Ref.get(completed));
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("waits up to 300 seconds for a lead whose client tool-call timeout OOP sets", () =>
    Effect.gen(function* () {
      const { harness, service } = yield* started;
      harness.keepRunning.current = true;
      const task = yield* service.crew.delegate({ threadId: LEAD, role: "worker", task: "work" });
      for (;;) {
        if ((yield* Queue.take(harness.dispatched)).type === "thread.turn.start") break;
      }
      const completed = yield* Ref.make(false);
      yield* service.crew
        .wait({
          threadId: LEAD,
          taskIds: [task.taskId],
          timeoutSeconds: 300,
          providerInstanceId: ProviderInstanceId.make("provider-1"),
        })
        .pipe(
          Effect.tap(() => Ref.set(completed, true)),
          Effect.forkChild,
        );
      // provider-1 is the claudeAgent instance whose SDK tool-call timeout OOP writes itself,
      // so the call must not clamp to the 50 second unknown-client cap.
      yield* TestClock.adjust("51 seconds");
      assert.isFalse(yield* Ref.get(completed));
      yield* TestClock.adjust("249 seconds");
      assert.isTrue(yield* Ref.get(completed));
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("defaults the wait to the cap for a lead whose client tool-call timeout OOP sets", () =>
    Effect.gen(function* () {
      const { harness, service } = yield* started;
      harness.keepRunning.current = true;
      const task = yield* service.crew.delegate({ threadId: LEAD, role: "worker", task: "work" });
      for (;;) {
        if ((yield* Queue.take(harness.dispatched)).type === "thread.turn.start") break;
      }
      const completed = yield* Ref.make(false);
      yield* service.crew
        .wait({
          threadId: LEAD,
          taskIds: [task.taskId],
          providerInstanceId: ProviderInstanceId.make("provider-1"),
        })
        .pipe(
          Effect.tap(() => Ref.set(completed, true)),
          Effect.forkChild,
        );
      // The 40 second unknown-client default would have ended the call here.
      yield* TestClock.adjust("41 seconds");
      assert.isFalse(yield* Ref.get(completed));
      yield* TestClock.adjust("259 seconds");
      assert.isTrue(yield* Ref.get(completed));
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("keeps the 50 second wait when the calling client's timeout is unknown", () =>
    Effect.gen(function* () {
      const { harness, service } = yield* started;
      harness.keepRunning.current = true;
      const task = yield* service.crew.delegate({ threadId: LEAD, role: "worker", task: "work" });
      for (;;) {
        if ((yield* Queue.take(harness.dispatched)).type === "thread.turn.start") break;
      }
      const completed = yield* Ref.make(false);
      yield* service.crew
        .wait({
          threadId: LEAD,
          taskIds: [task.taskId],
          timeoutSeconds: 300,
          providerInstanceId: ProviderInstanceId.make("codex"),
        })
        .pipe(
          Effect.tap(() => Ref.set(completed, true)),
          Effect.forkChild,
        );
      // Codex's MCP tool-call timeout cannot be proven from this repo, so the old cap holds.
      yield* TestClock.adjust("50 seconds");
      assert.isTrue(yield* Ref.get(completed));
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("rejects unavailable worktree isolation before creating a member", () =>
    Effect.gen(function* () {
      const { harness, service } = yield* started;
      const result = yield* service.crew
        .delegate({
          threadId: LEAD,
          role: "worker",
          task: "isolated",
          isolation: "worktree",
        })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(result));
      assert.isFalse(
        (yield* Ref.get(harness.commands)).some((command) => command.type === "thread.create"),
      );
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("warns when delegated todos have no verification check", () =>
    Effect.gen(function* () {
      const { service } = yield* started;
      for (const todos of [undefined, [{ id: "t1", text: "change it" }]]) {
        const result = yield* service.crew.delegate({
          threadId: LEAD,
          role: "worker",
          task: "change it",
          todos,
        });
        assert.include(result.warning ?? "", "OOP will not be able to verify");
      }
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("warns a repeated delegation and hands the earlier outcome to the member", () =>
    Effect.gen(function* () {
      const { harness, service } = yield* started;
      const input = {
        threadId: LEAD,
        role: "worker" as const,
        task: "Port the parser",
        title: "Port the parser",
      };
      const first = yield* service.crew.delegate(input);
      // The harness holds no member thread, so the task ends interrupted; its usage wait needs clock.
      let status: string | null = null;
      for (let i = 0; i < 30 && status === null; i += 1) {
        yield* TestClock.adjust("1 second");
        const row = (yield* harness.store.readTasks).find(
          (entry) => entry.task_id === first.taskId,
        );
        if (row === undefined) continue;
        const state = yield* decodeTaskRecovery(row.record_json);
        if (state.report !== null) status = state.report.status;
      }
      assert.equal(status, "interrupted");
      const second = yield* service.crew.delegate(input);
      assert.notEqual(second.taskId, first.taskId);
      assert.include(
        second.warning ?? "",
        `This repeats task ${first.taskId} (interrupted); its outcome was passed to the member.`,
      );
      // The second member's prompt carries the previous attempt; the first member's does not.
      // delegate returns before its member fiber dispatches the turn, so poll for it on the clock.
      let memberPrompts: ReadonlyArray<string> = [];
      for (let i = 0; i < 40 && memberPrompts.length < 2; i += 1) {
        yield* TestClock.adjust("100 millis");
        memberPrompts = (yield* Ref.get(harness.commands))
          .filter(
            (command) =>
              command.type === "thread.turn.start" &&
              command.message.text.startsWith("You are the worker"),
          )
          .map((command) => (command.type === "thread.turn.start" ? command.message.text : ""));
      }
      assert.equal(memberPrompts.length, 2);
      assert.isFalse(memberPrompts[0]!.includes("PREVIOUS ATTEMPT"));
      assert.include(memberPrompts[1]!, `PREVIOUS ATTEMPT (task ${first.taskId}, interrupted):`);
      assert.include(memberPrompts[1]!, "Start from what it left; do not redo finished parts.");
      // A task meant to judge independently is neither warned nor told the earlier result.
      const independent = yield* service.crew.delegate({ ...input, differentFrom: [first.taskId] });
      assert.notInclude(independent.warning ?? "", "repeats");
      assert.notInclude(independent.warning ?? "", "same title");
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("resolves the crew from the thread first, then the default", () =>
    Effect.gen(function* () {
      const { harness, service } = yield* started;
      const defaultWorker = workerOf(yield* service.crew.roster(LEAD));

      yield* Ref.set(harness.leadCrew, { pinned: { worker: pin("gpt-5.4-mini") } });
      assert.equal(workerOf(yield* service.crew.roster(LEAD)), "gpt-5.4-mini");

      // a thread's off wins over a default that is on
      yield* Ref.set(harness.leadCrew, { enabled: false });
      assert.isFalse((yield* service.crew.roster(LEAD)).enabled);

      // reset: no crew of its own, so the default applies again
      yield* Ref.set(harness.leadCrew, null);
      const reset = yield* service.crew.roster(LEAD);
      assert.isTrue(reset.enabled);
      assert.equal(workerOf(reset), defaultWorker);
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("lists a role's fallback models in the order they are tried", () =>
    Effect.gen(function* () {
      const { harness, service } = yield* started;
      assert.isUndefined((yield* service.crew.roster(LEAD)).roles[0]!.fallbacks);
      yield* Ref.set(harness.leadCrew, {
        fallbacks: { worker: [pin("gpt-5.4-mini"), pin("gpt-5.4")] },
      });
      const roles = (yield* service.crew.roster(LEAD)).roles;
      assert.deepEqual(
        roles.find((entry) => entry.role === "worker")?.fallbacks?.map((entry) => entry.model),
        ["gpt-5.4-mini", "gpt-5.4"],
      );
      assert.isUndefined(roles.find((entry) => entry.role === "expert")?.fallbacks);
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("keeps another thread on the default while one thread has its own crew", () =>
    Effect.gen(function* () {
      const { harness, service } = yield* started;
      yield* Ref.set(harness.leadCrew, {
        enabled: false,
        pinned: { worker: pin("gpt-5.4-mini") },
      });
      const own = yield* service.crew.roster(LEAD);
      const other = yield* service.crew.roster(OTHER_LEAD);
      assert.isFalse(own.enabled);
      assert.equal(workerOf(own), "gpt-5.4-mini");
      assert.isTrue(other.enabled);
      assert.notEqual(workerOf(other), "gpt-5.4-mini");
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("sends a small task to the fast model, unless the user pinned the role's model", () =>
    Effect.gen(function* () {
      const { harness, service } = yield* started;
      const modelOfNextCreate = Effect.gen(function* () {
        for (;;) {
          const command = yield* Queue.take(harness.dispatched);
          if (command.type === "thread.create") return command.modelSelection.model;
        }
      });
      yield* service.crew.delegate({ threadId: LEAD, role: "expert", task: "normal" });
      const normal = yield* modelOfNextCreate;
      yield* service.crew.delegate({
        threadId: LEAD,
        role: "expert",
        task: "rename",
        size: "small",
      });
      const small = yield* modelOfNextCreate;
      assert.notEqual(small, normal);
      assert.include(["claude-haiku-5", "gpt-5.4-mini"], small);

      yield* Ref.set(harness.leadCrew, { pinned: { expert: pin("gpt-5.4") } });
      yield* service.crew.delegate({
        threadId: LEAD,
        role: "expert",
        task: "pinned",
        size: "small",
      });
      assert.equal(yield* modelOfNextCreate, "gpt-5.4");
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("keeps the model a running task started with when the thread's crew changes", () =>
    Effect.gen(function* () {
      const { harness, service } = yield* started;
      yield* Ref.set(harness.leadCrew, { pinned: { worker: pin("gpt-5.4-mini") } });
      yield* service.crew.delegate({ threadId: LEAD, role: "worker", task: "first task" });
      const modelOfNextCreate = Effect.gen(function* () {
        for (;;) {
          const command = yield* Queue.take(harness.dispatched);
          if (command.type === "thread.create") return command.modelSelection.model;
        }
      });
      assert.equal(yield* modelOfNextCreate, "gpt-5.4-mini");

      yield* Ref.set(harness.leadCrew, { pinned: { worker: pin("gpt-5.4") } });
      yield* service.crew.delegate({ threadId: LEAD, role: "worker", task: "second task" });
      assert.equal(yield* modelOfNextCreate, "gpt-5.4");

      // the first task's thread was created once, on the model it started with
      const creates = (yield* Ref.get(harness.commands)).filter(
        (command) => command.type === "thread.create",
      );
      assert.deepEqual(
        creates.map((command) => command.modelSelection.model),
        ["gpt-5.4-mini", "gpt-5.4"],
      );
      yield* service.close;
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );
});

describe("Crew service project memory", () => {
  const provider = (instanceId: string, driver: string, slugs: ReadonlyArray<string>) =>
    ({
      instanceId,
      driver,
      displayName: instanceId,
      enabled: true,
      installed: true,
      availability: "available",
      status: "ready",
      auth: { status: "authenticated" },
      models: slugs.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
    }) as unknown as ServerProvider;
  const team = [
    provider("provider-1", "claudeAgent", ["worker-model", "claude-haiku-5", "claude-opus-5"]),
    provider("codex", "codex", ["gpt-5.4", "gpt-5.4-mini"]),
  ];
  const SECRET_BODY = "CREW-MEMORY-BODY-91c4e0";
  const leadWithMemory: OrchestrationThread["messages"][number] = {
    id: MessageId.make("lead-memory-message"),
    role: "user",
    text: "Ship it. [Project memory](t3-context://v1/memory/mem-1) [Project memory](t3-context://v1/memory/mem-2)",
    context: {
      version: 1,
      records: [
        {
          version: 1,
          contextId: ComposerContextId.make("mem-1"),
          kind: "memory",
          label: "Project memory",
          payload: { memoryId: "mem-1", selectedVersion: 2 },
        },
        {
          version: 1,
          contextId: ComposerContextId.make("mem-2"),
          kind: "memory",
          label: "Project memory",
          payload: { memoryId: "mem-2", selectedVersion: 1 },
        },
      ],
    },
    turnId: TurnId.make("lead-turn"),
    streaming: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const pinCodex = {
    pinned: { worker: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" } },
  };
  const pinClaude = {
    pinned: {
      worker: { instanceId: ProviderInstanceId.make("provider-1"), model: "worker-model" },
    },
  };

  const delegated = (input: {
    readonly crew: CrewThreadOverride;
    readonly memoryDrivers: ReadonlyArray<string>;
    readonly message: OrchestrationThread["messages"][number] | null;
    readonly held?: boolean;
    /** What the ledger shows the lead's message sent; absent means all it referenced. */
    readonly sent?: ReadonlyArray<{ memoryId: string; version: number }>;
  }) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      harness.memorySent.current = input.sent ?? null;
      yield* Ref.set(harness.providers, team);
      yield* Ref.set(harness.crewOn, true);
      yield* Ref.set(harness.leadCrew, input.crew);
      harness.memoryDrivers.current = new Set(input.memoryDrivers);
      yield* Ref.set(harness.leadMessage, input.message);
      yield* Ref.set(harness.leadMemoryHold, input.held === true);
      const service = yield* harness.start;
      const result = yield* service.crew.delegate({
        threadId: LEAD,
        role: "worker",
        task: "change the thing",
      });
      // The member's task runs on its own fiber; wait for its first turn.
      const turn = yield* Effect.gen(function* () {
        for (;;) {
          const command = yield* Queue.take(harness.dispatched);
          if (command.type === "thread.turn.start") return command;
        }
      });
      yield* service.close;
      return { result, message: turn.message };
    });
  const memoryOf = (message: {
    readonly context?: { readonly records: ReadonlyArray<unknown> } | undefined;
  }) => (message.context?.records ?? []).map((record) => (record as { payload: unknown }).payload);

  it.effect("hands an allowed member the lead's memories by id and version, never as text", () =>
    Effect.gen(function* () {
      const { result, message } = yield* delegated({
        crew: pinCodex,
        memoryDrivers: ["codex"],
        message: leadWithMemory,
      });
      assert.deepEqual(memoryOf(message), [
        { memoryId: "mem-1", selectedVersion: 2 },
        { memoryId: "mem-2", selectedVersion: 1 },
      ]);
      // Fresh context ids for the member's own message; one inline reference per memory.
      assert.include(message.text, "t3-context://v1/memory/crew_memory_1");
      assert.include(message.text, "t3-context://v1/memory/crew_memory_2");
      assert.notInclude(message.text, SECRET_BODY);
      assert.isTrue(message.text.startsWith("You are the worker"));
      assert.include(
        (result as { warning?: string }).warning ?? "",
        "OOP will not be able to verify",
      );
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("sends nothing to a member whose provider does not receive memory, and says so", () =>
    Effect.gen(function* () {
      const { result, message } = yield* delegated({
        crew: pinClaude,
        memoryDrivers: ["codex"],
        message: leadWithMemory,
      });
      assert.isUndefined(message.context);
      assert.notInclude(message.text, "t3-context://");
      const warning = (result as { warning?: string }).warning ?? "";
      assert.include(warning, "was not sent");
      // The lead must not route around the gate by pasting memory into the task.
      assert.include(warning, "Do not copy project memory content into the task");
      assert.notInclude(warning, "Put what it needs");
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("forwards only the memories the ledger shows the lead's own send delivered", () =>
    Effect.gen(function* () {
      const { message } = yield* delegated({
        crew: pinCodex,
        memoryDrivers: ["codex"],
        message: leadWithMemory,
        sent: [{ memoryId: "mem-1", version: 2 }],
      });
      assert.deepEqual(memoryOf(message), [{ memoryId: "mem-1", selectedVersion: 2 }]);
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("forwards nothing when the ledger shows another version than the one referenced", () =>
    Effect.gen(function* () {
      const { message } = yield* delegated({
        crew: pinCodex,
        memoryDrivers: ["codex"],
        message: leadWithMemory,
        sent: [{ memoryId: "mem-1", version: 1 }],
      });
      assert.isUndefined(message.context);
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("passes nothing on while the lead is held for a changed memory", () =>
    Effect.gen(function* () {
      const { result, message } = yield* delegated({
        crew: pinCodex,
        memoryDrivers: ["codex"],
        message: leadWithMemory,
        held: true,
      });
      assert.isUndefined(message.context);
      assert.include((result as { warning?: string }).warning ?? "", "changed");
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect("starts a member the plain way when the lead selected no memory", () =>
    Effect.gen(function* () {
      const { result, message } = yield* delegated({
        crew: pinCodex,
        memoryDrivers: ["codex"],
        message: null,
      });
      assert.isUndefined(message.context);
      assert.include(
        (result as { warning?: string }).warning ?? "",
        "OOP will not be able to verify",
      );
    }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );
});

describe("Crew fallback switch", () => {
  const provider = (instanceId: string, driver: string, slugs: ReadonlyArray<string>) =>
    ({
      instanceId,
      driver,
      displayName: instanceId,
      enabled: true,
      installed: true,
      availability: "available",
      status: "ready",
      auth: { status: "authenticated" },
      models: slugs.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
    }) as unknown as ServerProvider;
  const team = [
    // The lead's brain runs worker-model on provider-1, which the chain never lists again.
    provider("provider-1", "claudeAgent", ["worker-model", "claude-opus-5"]),
    provider("codex", "codex", ["gpt-5.4-mini"]),
  ];
  // The raw provider error a real switch carried, stack trace and all.
  const LIMIT_ERROR =
    "Error: ZCode turn failed: 1310 [1310][Weekly/Monthly Limit Exhausted ...] (Turn execution failed) at decodeJsonError (file:///srv/index.ts:12:9)";

  it.effect(
    "a model switch says it fell back, with no failed and no raw error, and the last failure keeps its error",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* Ref.set(harness.providers, team);
        yield* Ref.set(harness.crewOn, true);
        yield* Ref.set(harness.leadCrew, {
          pinned: {
            worker: {
              instanceId: ProviderInstanceId.make("provider-1"),
              model: "claude-opus-5",
            },
          },
          fallbacks: {
            worker: [{ instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" }],
          },
        });
        yield* Ref.set(harness.memberTurnError, LIMIT_ERROR);
        const service = yield* harness.start;
        const task = yield* service.crew.delegate({
          threadId: LEAD,
          role: "worker",
          task: "change the thing",
        });
        let switched: OrchestrationThreadActivity | undefined;
        let completed: { summary: string; payload: Record<string, unknown> } | undefined;
        for (let i = 0; i < 120 && completed === undefined; i += 1) {
          yield* TestClock.adjust("50 millis");
          const appends = (yield* Ref.get(harness.commands)).flatMap((command) =>
            command.type === "thread.activity.append" && command.threadId === LEAD
              ? [command.activity]
              : [],
          );
          switched = appends.find(
            (activity) =>
              activity.kind === "task.progress" && activity.summary.includes(" switched to "),
          );
          const done = appends.find((activity) => activity.kind === "task.completed");
          if (done !== undefined) {
            completed = { summary: done.summary, payload: done.payload as Record<string, unknown> };
          }
        }
        const seen = (yield* Ref.get(harness.commands))
          .flatMap((command) =>
            command.type === "thread.activity.append" && command.threadId === LEAD
              ? [`${command.activity.kind}: ${command.activity.summary}`]
              : [],
          )
          .join(" | ");
        assert.exists(switched, `switch missing; activities: ${seen}`);
        if (switched !== undefined) {
          // The decision log spots a switch by this phrase; it must survive.
          assert.include(switched.summary, " switched to ");
          const note = (switched.payload as { summary?: string }).summary ?? "";
          assert.equal(
            note,
            "Fell back from claude-opus-5 (provider-1) to gpt-5.4-mini (usage limit reached).",
          );
          assert.notInclude(note.toLowerCase(), "failed");
          assert.notInclude(note, "Exhausted");
          assert.notInclude(note, "decodeJsonError");
        }
        assert.exists(completed, "the task ended");
        const [row] = yield* harness.store.readTasks;
        const stored = yield* decodeTaskRecovery(row!.record_json);
        assert.include(stored.attempts[0], { error: LIMIT_ERROR, kind: "limit" });
        if (completed !== undefined) {
          // Every model failed: this one really failed, and says so with the errors.
          assert.include(completed.summary, "failed on every crew model");
          const note = (completed.payload as { summary?: string }).summary ?? "";
          assert.include(note, "failed");
          assert.include(note, "Exhausted");
        }
        // The report names the model that finished the task: the fallback, not the role's own.
        const [report] = yield* service.crew.wait({ threadId: LEAD, taskIds: [task.taskId] });
        assert.equal(report!.status, "failed");
        assert.equal(report!.model, "gpt-5.4-mini (codex)");
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );

  it.effect(
    "a cooling skip reads as after an error in the switch note, while the roster keeps failed",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* Ref.set(harness.providers, [
          provider("provider-1", "claudeAgent", ["worker-model", "claude-opus-5"]),
          provider("codex", "codex", ["gpt-5.4-mini", "gpt-5.4-mini-alt"]),
          provider("gemini", "gemini", ["gemini-flash"]),
        ]);
        yield* Ref.set(harness.crewOn, true);
        // A plain provider failure: no limit, no refused model, just an error.
        yield* Ref.set(
          harness.memberTurnError,
          "Error: ZCode turn failed: 500 (Turn execution failed)",
        );
        // Two models on codex: once its first model's failure cools the provider, its second
        // model is skipped with a note, and a fresh provider takes the task.
        yield* Ref.set(harness.leadCrew, {
          pinned: {
            worker: {
              instanceId: ProviderInstanceId.make("provider-1"),
              model: "claude-opus-5",
            },
          },
          fallbacks: {
            worker: [
              { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" },
              { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini-alt" },
              { instanceId: ProviderInstanceId.make("gemini"), model: "gemini-flash" },
            ],
          },
        });
        const service = yield* harness.start;
        yield* service.crew.delegate({ threadId: LEAD, role: "worker", task: "try it" });
        const appends = yield* Effect.gen(function* () {
          let activities: OrchestrationThreadActivity[] = [];
          for (let i = 0; i < 200; i += 1) {
            activities = (yield* Ref.get(harness.commands)).flatMap((command) =>
              command.type === "thread.activity.append" && command.threadId === LEAD
                ? [command.activity]
                : [],
            );
            if (activities.some((activity) => activity.kind === "task.completed")) {
              return activities;
            }
            yield* TestClock.adjust("50 millis");
          }
          return activities;
        });
        const note = appends
          .filter((activity) => activity.kind === "task.progress")
          .map((activity) => (activity.payload as { summary?: string }).summary ?? "")
          .find((summary) => summary.includes("cooling codex"));
        assert.exists(note, "no cooling skip note in the switch messages");
        if (note !== undefined) {
          assert.include(note, "cooling codex until");
          assert.include(note, "(after an error)");
          assert.notInclude(note.toLowerCase(), "failed");
        }
        // crew_roster stays literal: the crew reasons over the real reason.
        const cooling = (yield* service.crew.roster(LEAD)).cooling;
        assert.include(
          cooling.map((entry) => `${entry.provider}: ${entry.reason}`),
          "codex: failed",
        );
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
  );
});

describe("Crew review loop and independence", () => {
  const provider = (instanceId: string, driver: string, slugs: ReadonlyArray<string>) =>
    ({
      instanceId,
      driver,
      displayName: instanceId,
      enabled: true,
      installed: true,
      availability: "available",
      status: "ready",
      auth: { status: "authenticated" },
      models: slugs.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
    }) as unknown as ServerProvider;
  // The lead runs worker-model on provider-1; its family is the provider's driver (codex), since
  // the slug names none. other-model on the same instance is therefore the lead's own family, and
  // claude-opus-5 on provider-2 is another one.
  const team = [
    provider("provider-1", "codex", ["worker-model", "other-model"]),
    provider("provider-2", "claudeAgent", ["claude-opus-5"]),
  ];
  const pinAuditor = (instanceId: string, slug: string) => ({
    pinned: {
      auditor: { instanceId: ProviderInstanceId.make(instanceId), model: slug },
    },
  });
  const followUpText = (round: number, fixes: number, body = "follow-up") =>
    `<oop_crew_follow_up round="${round}" fixes="${fixes}">${body}</oop_crew_follow_up>`;
  const userMessage = (text: string): OrchestrationThread["messages"][number] => ({
    id: MessageId.make("lead-follow-up"),
    role: "user",
    text,
    turnId: TurnId.make("lead-turn"),
    streaming: false,
    createdAt: NOW,
    updatedAt: NOW,
  });
  const review = (title: string, blocking = true) =>
    `Verdict: ${blocking ? "needs changes" : "approve"}\n\`\`\`json\n${JSON.stringify({
      verdict: blocking ? "needs changes" : "approve",
      summary: "x",
      findings: blocking
        ? [
            {
              severity: "P1",
              confidence: 0.9,
              title,
              proven: true,
              level: "ran",
              evidence: `${title} fails`,
            },
          ]
        : [],
    })}\n\`\`\``;
  const audit = (
    taskId: string,
    result: string,
    auditState: "none" | "pending" | "delivered" | "skipped",
  ): typeof CrewTaskRecoveryState.Type => ({
    ...finishedTask,
    taskId,
    role: "auditor",
    ended: auditState === "delivered" || auditState === "skipped",
    collected: true,
    auditState,
    report: { taskId, role: "auditor", status: "completed", result },
  });
  // A needs-changes review longer than the stored clip, whose verdict lives only in its JSON block:
  // the clip cuts the block, so the stored text no longer shows the verdict.
  const clippedReview = () => {
    const full = `Breaks login: the login test fails after this change.\n\`\`\`json\n${JSON.stringify(
      {
        verdict: "needs changes",
        summary: "x".repeat(RESULT_TEXT_LIMIT),
        findings: [
          {
            severity: "P1",
            confidence: 0.9,
            title: "Breaks login",
            proven: true,
            level: "ran",
            evidence: "login.test.ts fails",
          },
        ],
      },
    )}\n\`\`\``;
    const stored = clipCrewReport(full, RESULT_TEXT_LIMIT);
    assert.equal(auditVerdict(full), "needs-changes");
    assert.isNull(auditVerdict(stored));
    return stored;
  };
  const cappedNotes = (commands: ReadonlyArray<OrchestrationCommand>) =>
    commands.flatMap((command) =>
      command.type === "thread.activity.append" && command.activity.kind === "crew.audit-capped"
        ? [command.activity]
        : [],
    );

  describe("a fix request the follow-up cap drops", () => {
    it.effect.each([
      { name: "the follow-up limit", round: 4, fixes: 0, limit: "follow-ups", count: 4, max: 4 },
      { name: "the fix limit", round: 2, fixes: 2, limit: "fix-rounds", count: 2, max: 2 },
    ])("is recorded once for $name, and not again after a restart", (hit) =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* Ref.set(harness.crewOn, true);
        yield* Ref.set(harness.leadMessage, userMessage(followUpText(hit.round, hit.fixes)));
        yield* harness.seedTask(audit("audit-1", review("Breaks login"), "pending"));
        const first = yield* harness.start;
        const notes = cappedNotes(yield* Ref.get(harness.commands));
        assert.equal(notes.length, 1);
        assert.deepEqual(notes[0]!.payload, {
          crewRole: "auditor",
          limit: hit.limit,
          count: hit.count,
          max: hit.max,
        });
        const states = yield* Effect.forEach(yield* harness.store.readTasks, (row) =>
          decodeTaskRecovery(row.record_json),
        );
        assert.equal(states[0]!.auditState, "skipped");
        yield* first.close;
        const second = yield* harness.start;
        assert.equal(cappedNotes(yield* Ref.get(harness.commands)).length, 1);
        yield* second.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );

    it.effect(
      "is recorded when the fix cap removes it from a follow-up that still carries another result",
      () =>
        Effect.gen(function* () {
          const harness = yield* makeHarness;
          yield* Ref.set(harness.crewOn, true);
          yield* Ref.set(harness.leadMessage, userMessage(followUpText(2, 2)));
          const report = review("Breaks login");
          yield* harness.seedTask(audit("audit-1", report, "pending"));
          yield* harness.seedTask(finishedTask);
          const leadStarts = (commands: ReadonlyArray<OrchestrationCommand>) =>
            commands.flatMap((command) =>
              command.type === "thread.turn.start" && command.threadId === LEAD
                ? [command.message.text]
                : [],
            );
          const first = yield* harness.start;
          const starts = leadStarts(yield* Ref.get(harness.commands));
          assert.equal(starts.length, 1);
          assert.include(starts[0]!, "worker result");
          assert.notInclude(starts[0]!, "Auditor report");
          assert.notInclude(starts[0]!, "Breaks login");
          assert.equal(cappedNotes(yield* Ref.get(harness.commands)).length, 1);
          const states = yield* Effect.forEach(yield* harness.store.readTasks, (row) =>
            decodeTaskRecovery(row.record_json),
          );
          assert.equal(states.find((state) => state.taskId === "audit-1")?.auditState, "skipped");
          yield* first.close;
          yield* Ref.set(harness.busy, false);
          const second = yield* harness.start;
          const commands = yield* Ref.get(harness.commands);
          assert.equal(cappedNotes(commands).length, 1);
          assert.equal(leadStarts(commands).length, 1);
          yield* second.close;
        }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );

    it.effect("is recorded for a report the stored clip cut the verdict out of", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* Ref.set(harness.crewOn, true);
        yield* Ref.set(harness.leadMessage, userMessage(followUpText(2, 2)));
        yield* harness.seedTask(audit("audit-1", clippedReview(), "pending"));
        yield* harness.seedTask(finishedTask);
        const service = yield* harness.start;
        assert.equal(cappedNotes(yield* Ref.get(harness.commands)).length, 1);
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );

    it.effect("is not recorded once the crew is off", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* Ref.set(harness.leadMessage, userMessage(followUpText(4, 0)));
        yield* harness.seedTask(audit("audit-off", review("Breaks login"), "pending"));
        const service = yield* harness.start;
        assert.equal(cappedNotes(yield* Ref.get(harness.commands)).length, 0);
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );
  });

  describe("the findings an audit is started with", () => {
    const diffCompleted = (turnId: string) =>
      Schema.decodeUnknownSync(OrchestrationEvent)({
        sequence: 1,
        eventId: `event-${turnId}`,
        aggregateKind: "thread",
        aggregateId: LEAD,
        type: "thread.turn-diff-completed",
        occurredAt: NOW,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          threadId: LEAD,
          turnId,
          checkpointTurnCount: 2,
          checkpointRef: "refs/oop/checkpoints/test",
          status: "ready",
          // A diff too long for the prompt keeps the test off the checkpoint diff query.
          files: [{ path: "a.ts", kind: "modified", additions: 25_000, deletions: 0 }],
          assistantMessageId: null,
          completedAt: NOW,
        },
      });
    const auditPromptFor = (harness: Effect.Success<typeof makeHarness>) =>
      Stream.fromQueue(harness.dispatched).pipe(
        Stream.filter(
          (command) => command.type === "thread.turn.start" && command.threadId !== LEAD,
        ),
        Stream.runHead,
        Effect.map((command) =>
          Option.isSome(command) && command.value.type === "thread.turn.start"
            ? command.value.message.text
            : "",
        ),
      );
    const setup = (harness: Effect.Success<typeof makeHarness>, auditor: string) =>
      Effect.gen(function* () {
        yield* Ref.set(harness.providers, team);
        yield* Ref.set(harness.crewOn, true);
        yield* Ref.set(harness.leadCrew, pinAuditor("provider-1", auditor));
      });

    it.effect(
      "carry the earlier findings into a fix turn's audit, whatever order tasks restore in",
      () =>
        Effect.gen(function* () {
          const harness = yield* makeHarness;
          yield* setup(harness, "other-model");
          const answered = review("Breaks login");
          // Restored sorted by id: the older audit sorts after the one the lead's fix answers.
          yield* harness.seedTask(audit("z-older", review("Stale finding"), "delivered"));
          yield* harness.seedTask(audit("a-newest", answered, "delivered"));
          yield* Ref.set(
            harness.leadMessage,
            userMessage(followUpText(1, 1, `Auditor report:\n${answered}`)),
          );
          const service = yield* harness.start;
          yield* Queue.offer(harness.domainEvents, diffCompleted("fix-turn"));
          const prompt = yield* auditPromptFor(harness);
          assert.include(prompt, "This is a re-review.");
          assert.include(prompt, "Breaks login");
          assert.notInclude(prompt, "Stale finding");
          yield* service.close;
        }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );

    it.effect("come from the prose of a clipped report, bounded, in a fix turn's audit", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* setup(harness, "other-model");
        const stored = clippedReview();
        yield* harness.seedTask(audit("audit-1", stored, "delivered"));
        yield* Ref.set(
          harness.leadMessage,
          userMessage(followUpText(1, 1, `Auditor report:\n${stored}`)),
        );
        const service = yield* harness.start;
        yield* Queue.offer(harness.domainEvents, diffCompleted("fix-turn"));
        const prompt = yield* auditPromptFor(harness);
        assert.include(prompt, "This is a re-review.");
        assert.include(prompt, "Breaks login: the login test fails");
        assert.notInclude(prompt, "x".repeat(200));
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );

    describe("review checks", () => {
      const withWorkspace = (files: Record<string, string>) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "crew-checks-" });
          for (const [name, text] of Object.entries(files)) {
            yield* fs.makeDirectory(path.dirname(path.join(dir, name)), { recursive: true });
            yield* fs.writeFileString(path.join(dir, name), text);
          }
          return dir;
        });

      it.effect("reach the audit prompt from the lead's workspace", () =>
        Effect.gen(function* () {
          const harness = yield* makeHarness;
          yield* setup(harness, "other-model");
          harness.leadWorktree.current = yield* withWorkspace({
            ".agents/checks/changelog.md": "Public API changes need a changelog entry.",
            ".agents/checks/_off.md": "A switched-off check.",
          });
          const service = yield* harness.start;
          yield* Queue.offer(harness.domainEvents, diffCompleted("checks-turn"));
          const prompt = yield* auditPromptFor(harness);
          assert.include(prompt, 'Check "changelog":');
          assert.include(prompt, "Public API changes need a changelog entry.");
          assert.notInclude(prompt, "switched-off");
          yield* service.close;
        }).pipe(Effect.scoped, Effect.provide(testLayers)),
      );

      it.effect("leave the prompt as it was when the workspace has no checks folder", () =>
        Effect.gen(function* () {
          const harness = yield* makeHarness;
          yield* setup(harness, "other-model");
          harness.leadWorktree.current = yield* withWorkspace({ "a.ts": "export {};" });
          const service = yield* harness.start;
          yield* Queue.offer(harness.domainEvents, diffCompleted("no-checks-turn"));
          const prompt = yield* auditPromptFor(harness);
          assert.include(prompt, "You are the auditor on an OOP crew");
          assert.notInclude(prompt, "review checks");
          yield* service.close;
        }).pipe(Effect.scoped, Effect.provide(testLayers)),
      );
    });

    it.effect("are left out of the audit of a turn the user asked for", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* setup(harness, "other-model");
        yield* harness.seedTask(audit("audit-1", review("Breaks login"), "delivered"));
        yield* Ref.set(harness.leadMessage, userMessage("Now also add a logout button."));
        const service = yield* harness.start;
        yield* Queue.offer(harness.domainEvents, diffCompleted("user-turn"));
        const prompt = yield* auditPromptFor(harness);
        assert.include(prompt, "You are the auditor on an OOP crew");
        assert.notInclude(prompt, "re-review");
        assert.notInclude(prompt, "Breaks login");
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );
  });

  describe("an auditor of the lead's own model family", () => {
    it.effect("is flagged in crew_roster, and an auditor of another family is not", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* Ref.set(harness.providers, team);
        yield* Ref.set(harness.crewOn, true);
        const service = yield* harness.start;
        yield* Ref.set(harness.leadCrew, pinAuditor("provider-1", "other-model"));
        const same = yield* service.crew.roster(LEAD);
        assert.include(same.warning ?? "", "same model family as you");
        assert.include(same.warning ?? "", "other-model");
        yield* Ref.set(harness.leadCrew, pinAuditor("provider-2", "claude-opus-5"));
        assert.isUndefined((yield* service.crew.roster(LEAD)).warning);
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );
  });

  describe("doNot on a delegation", () => {
    it.effect("is bounded, written into the member's brief, and kept for the fallback model", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* Ref.set(harness.providers, [
          provider("provider-1", "claudeAgent", ["worker-model", "claude-opus-5"]),
          provider("codex", "codex", ["gpt-5.4-mini"]),
        ]);
        yield* Ref.set(harness.crewOn, true);
        yield* Ref.set(harness.leadCrew, {
          pinned: {
            worker: {
              instanceId: ProviderInstanceId.make("provider-1"),
              model: "claude-opus-5",
            },
          },
          fallbacks: {
            worker: [{ instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" }],
          },
        });
        yield* Ref.set(harness.memberTurnError, "Error: limit reached");
        const service = yield* harness.start;
        yield* service.crew.delegate({
          threadId: LEAD,
          role: "worker",
          task: "change the thing",
          doNot: [
            "do not change the public API",
            "  ",
            ...Array.from({ length: 9 }, (_, index) => `rule ${index} ${"x".repeat(300)}`),
          ],
        });
        // Wait for the first model to fail and the fallback to get its own brief.
        const starts = yield* Stream.fromQueue(harness.dispatched).pipe(
          Stream.filter(
            (command) => command.type === "thread.turn.start" && command.threadId !== LEAD,
          ),
          Stream.take(2),
          Stream.runCollect,
        );
        for (const start of starts) {
          const text = start.type === "thread.turn.start" ? start.message.text : "";
          assert.include(text, "DO NOT");
          assert.include(text, "- do not change the public API");
          // 8 items at most: the blank one is dropped, then seven of the long ones fit.
          assert.include(text, "- rule 6 ");
          assert.notInclude(text, "- rule 7 ");
          assert.notInclude(text, "x".repeat(201));
        }
        yield* service.close;
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
    );
  });
});
