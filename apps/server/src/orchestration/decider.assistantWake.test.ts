import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import {
  ASSISTANT_WAKE_APPROVED_COMMAND_PREFIX,
  ASSISTANT_WAKE_COMMAND_PREFIX,
  ASSISTANT_WAKE_MESSAGE_PREFIX,
} from "../assistantInbox/wakeIdentity.ts";
import { decideOrchestrationCommand, THREAD_MESSAGE_BUSY_DETAIL } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const longAgo = "2026-01-01T00:00:00.000Z";
const commandAt = "2026-06-01T00:00:00.000Z";
const projectId = ProjectId.make("project-proposal");
const threadId = ThreadId.make("thread-proposal");

const readModelWithThread = (
  options: {
    readonly runtimeMode?: "approval-required" | "full-access";
    readonly crew?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const withProject = yield* projectEvent(createEmptyReadModel(longAgo), {
      sequence: 1,
      eventId: EventId.make("event-project-created"),
      aggregateKind: "project",
      aggregateId: projectId,
      type: "project.created",
      occurredAt: longAgo,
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
        createdAt: longAgo,
        updatedAt: longAgo,
      },
    });
    return yield* projectEvent(withProject, {
      sequence: 2,
      eventId: EventId.make("event-thread-created"),
      aggregateKind: "thread",
      aggregateId: threadId,
      type: "thread.created",
      occurredAt: longAgo,
      commandId: CommandId.make("command-thread-created"),
      causationEventId: null,
      correlationId: CommandId.make("command-thread-created"),
      metadata: {},
      payload: {
        threadId,
        projectId,
        title: "Proposal thread",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        runtimeMode: options.runtimeMode ?? "approval-required",
        interactionMode: "default",
        ...(options.crew === true ? { parentThreadId: ThreadId.make("lead-thread") } : {}),
        branch: null,
        worktreePath: null,
        createdAt: longAgo,
        updatedAt: longAgo,
      },
    });
  });

const messageId = MessageId.make(`${ASSISTANT_WAKE_MESSAGE_PREFIX}exchange-1:1`);
const wake = (
  kind: "automatic" | "approved",
  runtimeMode: "approval-required" | "full-access" = "approval-required",
) => ({
  type: "thread.turn.start" as const,
  commandId: CommandId.make(
    `${kind === "approved" ? ASSISTANT_WAKE_APPROVED_COMMAND_PREFIX : ASSISTANT_WAKE_COMMAND_PREFIX}${messageId}`,
  ),
  threadId,
  message: { messageId, role: "user" as const, text: "wake", attachments: [] },
  runtimeMode,
  interactionMode: "default" as const,
  createdAt: commandAt,
});
const detailOf = (error: unknown) => (error as { readonly detail?: string }).detail;

it.layer(NodeServices.layer)("an assistant wake-up's turn start", (it) => {
  it.effect("an automatic wake-up still needs an approval-required thread", () =>
    Effect.gen(function* () {
      const open = yield* readModelWithThread({ runtimeMode: "full-access" });
      const error = yield* Effect.flip(
        decideOrchestrationCommand({ command: wake("automatic", "full-access"), readModel: open }),
      );
      expect(detailOf(error)).toBe(THREAD_MESSAGE_BUSY_DETAIL);
      const events = yield* decideOrchestrationCommand({
        command: wake("automatic"),
        readModel: yield* readModelWithThread(),
      });
      expect([events].flat()).toHaveLength(2);
    }),
  );

  it.effect("an approved wake-up starts on a thread in any mode, in that mode", () =>
    Effect.gen(function* () {
      for (const runtimeMode of ["approval-required", "full-access"] as const) {
        const events = yield* decideOrchestrationCommand({
          command: wake("approved", runtimeMode),
          readModel: yield* readModelWithThread({ runtimeMode }),
        });
        expect([events].flat().map((event) => event.type)).toEqual([
          "thread.message-sent",
          "thread.turn-start-requested",
        ]);
      }
    }),
  );

  it.effect("an approved wake-up is refused when its mode is not the thread's", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        decideOrchestrationCommand({
          command: wake("approved", "approval-required"),
          readModel: yield* readModelWithThread({ runtimeMode: "full-access" }),
        }),
      );
      expect(detailOf(error)).toBe(THREAD_MESSAGE_BUSY_DETAIL);
    }),
  );

  it.effect("an approved wake-up is refused for a crew member's thread", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        decideOrchestrationCommand({
          command: wake("approved"),
          readModel: yield* readModelWithThread({ crew: true }),
        }),
      );
      expect(detailOf(error)).toBe(THREAD_MESSAGE_BUSY_DETAIL);
    }),
  );

  it.effect("an approved wake-up is refused while the thread is busy", () =>
    Effect.gen(function* () {
      const idle = yield* readModelWithThread({ runtimeMode: "full-access" });
      const busy = yield* projectEvent(idle, {
        sequence: 3,
        eventId: EventId.make("event-running"),
        aggregateKind: "thread",
        aggregateId: threadId,
        type: "thread.session-set",
        occurredAt: longAgo,
        commandId: CommandId.make("command-running"),
        causationEventId: null,
        correlationId: CommandId.make("command-running"),
        metadata: {},
        payload: {
          threadId,
          session: {
            threadId,
            status: "running",
            providerName: "codex",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: longAgo,
          },
        },
      });
      const error = yield* Effect.flip(
        decideOrchestrationCommand({ command: wake("approved", "full-access"), readModel: busy }),
      );
      expect(detailOf(error)).toBe(THREAD_MESSAGE_BUSY_DETAIL);
    }),
  );

  it.effect("a command id that is neither wake namespace id gets no wake treatment", () =>
    Effect.gen(function* () {
      // Same message id, other command id: an ordinary turn start, not exempt from anything.
      const events = yield* decideOrchestrationCommand({
        command: { ...wake("automatic", "full-access"), commandId: CommandId.make("ordinary") },
        readModel: yield* readModelWithThread({ runtimeMode: "full-access" }),
      });
      expect([events].flat()).toHaveLength(2);
    }),
  );
});
