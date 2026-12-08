import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { decideOrchestrationCommand } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const createdAt = "2026-08-24T10:00:00.000Z";
const projectId = ProjectId.make("project-1");
const threadId = ThreadId.make("thread-bootstrap");
const messageId = MessageId.make("message-bootstrap");

const readModelWithThread = Effect.gen(function* () {
  const withProject = yield* projectEvent(createEmptyReadModel(createdAt), {
    sequence: 1,
    eventId: EventId.make("event-project-created"),
    aggregateKind: "project",
    aggregateId: projectId,
    type: "project.created",
    occurredAt: createdAt,
    commandId: CommandId.make("command-project-created"),
    causationEventId: null,
    correlationId: CommandId.make("command-project-created"),
    metadata: {},
    payload: {
      projectId,
      title: "Project",
      workspaceRoot: "/tmp/project",
      defaultModelSelection: null,
      scripts: [],
      createdAt,
      updatedAt: createdAt,
    },
  });
  return yield* projectEvent(withProject, {
    sequence: 2,
    eventId: EventId.make("event-thread-created"),
    aggregateKind: "thread",
    aggregateId: threadId,
    type: "thread.created",
    occurredAt: createdAt,
    commandId: CommandId.make("command-thread-created"),
    causationEventId: null,
    correlationId: CommandId.make("command-thread-created"),
    metadata: {},
    payload: {
      threadId,
      projectId,
      title: "Bootstrap thread",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt,
      updatedAt: createdAt,
    },
  });
});

const turnStartCommand = {
  type: "thread.turn.start" as const,
  commandId: CommandId.make("command-turn-start"),
  threadId,
  message: { messageId, role: "user" as const, text: "Build it", attachments: [] },
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  limitResume: { turnId: TurnId.make("limited"), resetsAt: createdAt },
  createdAt,
};

it.layer(NodeServices.layer)("limit resume", (it) => {
  it.effect("rejects a resume when the limited turn is no longer latest", () =>
    Effect.gen(function* () {
      const readModel = yield* readModelWithThread;
      const error = yield* Effect.flip(
        decideOrchestrationCommand({ command: turnStartCommand, readModel }),
      );
      expect(error._tag).toBe("OrchestrationCommandInvariantError");
    }),
  );
  it.effect(
    "commits the activity with the turn and rejects a racing user message or open request",
    () =>
      Effect.gen(function* () {
        const readModel = yield* readModelWithThread;
        const latestTurn = {
          turnId: turnStartCommand.limitResume.turnId,
          state: "error" as const,
          requestedAt: createdAt,
          startedAt: createdAt,
          completedAt: createdAt,
          assistantMessageId: null,
        };
        const thread = { ...readModel.threads[0]!, latestTurn };
        const decide = (target: (typeof readModel.threads)[number]) =>
          decideOrchestrationCommand({
            command: turnStartCommand,
            readModel: { ...readModel, threads: [target] },
          });
        const events = yield* decide(thread);
        expect(events).toMatchObject([
          {
            type: "thread.activity-appended",
            payload: {
              activity: {
                kind: "usage-limit.resumed",
                payload: { messageId, turnId: latestTurn.turnId, resetsAt: createdAt },
              },
            },
          },
          { type: "thread.message-sent" },
          { type: "thread.turn-start-requested" },
        ]);
        const message = {
          id: MessageId.make("race"),
          role: "user" as const,
          text: "my next turn",
          streaming: false,
          turnId: null,
          createdAt: "2026-08-24T10:00:01.000Z",
          updatedAt: createdAt,
        };
        const request = {
          id: EventId.make("request"),
          kind: "approval.requested",
          turnId: latestTurn.turnId,
          createdAt,
          tone: "info" as const,
          summary: "Review",
          payload: { requestId: "r" },
        };
        for (const busy of [
          { ...thread, messages: [message] },
          { ...thread, activities: [request] },
          {
            ...thread,
            session: {
              threadId,
              status: "starting" as const,
              providerName: null,
              runtimeMode: thread.runtimeMode,
              activeTurnId: null,
              lastError: null,
              updatedAt: createdAt,
            },
          },
        ]) {
          expect((yield* Effect.flip(decide(busy)))._tag).toBe(
            "OrchestrationCommandInvariantError",
          );
        }
      }),
  );
  it.effect(
    "commits the account switch and continuation together and rejects a second resume",
    () =>
      Effect.gen(function* () {
        const readModel = yield* readModelWithThread;
        const fromInstanceId = ProviderInstanceId.make("claudeAgent");
        const toInstanceId = ProviderInstanceId.make("claude-work");
        const turnId = turnStartCommand.limitResume.turnId;
        const thread = {
          ...readModel.threads[0]!,
          modelSelection: { instanceId: fromInstanceId, model: "claude-sonnet" },
          latestTurn: {
            turnId,
            state: "error" as const,
            requestedAt: createdAt,
            startedAt: createdAt,
            completedAt: createdAt,
            assistantMessageId: null,
          },
        };
        const events = yield* decideOrchestrationCommand({
          command: {
            ...turnStartCommand,
            modelSelection: { ...thread.modelSelection, instanceId: toInstanceId },
            limitResume: {
              turnId,
              switchAccount: { fromInstanceId, toInstanceId, displayName: "Work" },
            },
          },
          readModel: { ...readModel, threads: [thread] },
        });
        expect(events).toMatchObject([
          {
            type: "thread.activity-appended",
            payload: {
              activity: {
                kind: "usage-limit.switched",
                summary: "Switched to Work after the usage limit",
                payload: { turnId, messageId, fromInstanceId, toInstanceId },
              },
            },
          },
          { type: "thread.message-sent" },
          {
            type: "thread.turn-start-requested",
            payload: { modelSelection: { instanceId: toInstanceId } },
          },
        ]);
        const switchEvent = "type" in events ? events : events[0];
        if (
          switchEvent?.type !== "thread.activity-appended" ||
          !("activity" in switchEvent.payload)
        )
          throw new Error("Expected switch activity");
        const failure = yield* decideOrchestrationCommand({
          command: turnStartCommand,
          readModel: {
            ...readModel,
            threads: [{ ...thread, activities: [switchEvent.payload.activity] }],
          },
        }).pipe(Effect.flip);
        expect(failure._tag).toBe("OrchestrationCommandInvariantError");
      }),
  );
});
