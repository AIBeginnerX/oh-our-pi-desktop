import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  ThreadProposalId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  PROPOSAL_ALREADY_STARTED_DETAIL,
  PROPOSAL_MODE_CHANGED_DETAIL,
  proposalCommandId,
  proposalMessageId,
} from "../proposals/proposalIdentity.ts";
import { decideOrchestrationCommand, THREAD_MESSAGE_BUSY_DETAIL } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const longAgo = "2026-01-01T00:00:00.000Z";
const commandAt = "2026-06-01T00:00:00.000Z";
const projectId = ProjectId.make("project-proposal");
const threadId = ThreadId.make("thread-proposal");
const proposalId = ThreadProposalId.make("proposal-1");

const readModelWithThread = Effect.gen(function* () {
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
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt: longAgo,
      updatedAt: longAgo,
    },
  });
});

const withUserMessage = (
  readModel: Effect.Success<typeof readModelWithThread>,
  messageId: MessageId,
  createdAt: string,
) =>
  projectEvent(readModel, {
    sequence: 3,
    eventId: EventId.make(`event-message-${messageId}`),
    aggregateKind: "thread",
    aggregateId: threadId,
    type: "thread.message-sent",
    occurredAt: createdAt,
    commandId: CommandId.make(`command-message-${messageId}`),
    causationEventId: null,
    correlationId: CommandId.make(`command-message-${messageId}`),
    metadata: {},
    payload: {
      threadId,
      messageId,
      role: "user",
      text: "earlier",
      attachments: [],
      turnId: null,
      streaming: false,
      createdAt,
      updatedAt: createdAt,
    },
  });

const approval = (
  attempt: string,
  overrides?: {
    readonly runtimeMode?: "approval-required" | "full-access";
    readonly interactionMode?: "default" | "plan";
  },
) => ({
  type: "thread.turn.start" as const,
  commandId: proposalCommandId(proposalId, attempt),
  threadId,
  message: {
    messageId: proposalMessageId(proposalId),
    role: "user" as const,
    text: "please look",
    attachments: [],
  },
  runtimeMode: overrides?.runtimeMode ?? ("approval-required" as const),
  interactionMode: overrides?.interactionMode ?? ("default" as const),
  createdAt: commandAt,
});

const detailOf = (error: unknown) => (error as { readonly detail?: string }).detail;

it.layer(NodeServices.layer)("an approved proposal's turn start", (it) => {
  it.effect("starts on an idle thread in the modes the owner approved", () =>
    Effect.gen(function* () {
      const readModel = yield* readModelWithThread;
      const events = yield* decideOrchestrationCommand({ command: approval("a1"), readModel });
      expect([events].flat().map((event) => event.type)).toEqual([
        "thread.message-sent",
        "thread.turn-start-requested",
      ]);
    }),
  );

  it.effect("refuses a second start once the proposal's message is in the thread", () =>
    Effect.gen(function* () {
      const readModel = yield* withUserMessage(
        yield* readModelWithThread,
        proposalMessageId(proposalId),
        longAgo,
      );
      // Another command id, as a retry would carry: the message id is what repeats.
      const error = yield* Effect.flip(
        decideOrchestrationCommand({ command: approval("a2"), readModel }),
      );
      expect(error._tag).toBe("OrchestrationCommandInvariantError");
      expect(detailOf(error)).toBe(PROPOSAL_ALREADY_STARTED_DETAIL);
    }),
  );

  // A queued turn start is judged against the (test) clock's current time.
  it.effect("refuses to start while a turn is queued, and starts again once it is not", () =>
    Effect.gen(function* () {
      const idle = yield* readModelWithThread;
      const busy = yield* withUserMessage(
        idle,
        MessageId.make("message-typed-by-owner"),
        DateTime.formatIso(yield* DateTime.now),
      );
      const error = yield* Effect.flip(
        decideOrchestrationCommand({ command: approval("a3"), readModel: busy }),
      );
      expect(detailOf(error)).toBe(THREAD_MESSAGE_BUSY_DETAIL);
      // The refusal left nothing behind: the same proposal starts on a thread that is idle.
      const events = yield* decideOrchestrationCommand({
        command: approval("a4"),
        readModel: idle,
      });
      expect([events].flat()).toHaveLength(2);
    }),
  );

  it.effect("refuses to start when the thread's modes are not the ones approved", () =>
    Effect.gen(function* () {
      const readModel = yield* readModelWithThread;
      for (const overrides of [
        { runtimeMode: "full-access" as const },
        { interactionMode: "plan" as const },
      ]) {
        const error = yield* Effect.flip(
          decideOrchestrationCommand({ command: approval("a5", overrides), readModel }),
        );
        expect(detailOf(error)).toBe(PROPOSAL_MODE_CHANGED_DETAIL);
      }
    }),
  );

  it.effect("leaves an ordinary turn start, with a different message id, unchanged", () =>
    Effect.gen(function* () {
      const readModel = yield* readModelWithThread;
      const ordinary = {
        ...approval("ordinary", { runtimeMode: "full-access" }),
        commandId: CommandId.make("ordinary-command"),
        message: {
          messageId: MessageId.make("ordinary-message"),
          role: "user" as const,
          text: "hi",
          attachments: [],
        },
      };
      const events = yield* decideOrchestrationCommand({ command: ordinary, readModel });
      expect([events].flat()).toHaveLength(2);
    }),
  );
});
