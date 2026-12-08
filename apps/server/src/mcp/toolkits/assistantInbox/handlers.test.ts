import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationThreadShell,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { McpServer } from "effect/unstable/ai";

import { AssistantInbox, make as makeInbox } from "../../../assistantInbox/AssistantInbox.ts";
import { ASSISTANT_WAKE_MESSAGE_PREFIX } from "../../../assistantInbox/wakeIdentity.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectionTurnRepository } from "../../../persistence/Services/ProjectionTurns.ts";
import { AssistantInboxToolkitRegistrationLive } from "../../McpHttpServer.ts";
import { McpInvocationContext, type McpCapability } from "../../McpInvocationContext.ts";
import { AssistantInboxToolkitHandlersLive } from "./handlers.ts";
import { AssistantInboxToolkit } from "./tools.ts";

const threadId = ThreadId.make("caller");
const turnId = TurnId.make("turn");
const setup = (options: { crew?: boolean; wake?: boolean } = {}) =>
  Effect.gen(function* () {
    const calls: unknown[] = [];
    const inbox = yield* makeInbox([], () => Effect.die("unexpected connector")).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
    );
    const toolkit = yield* AssistantInboxToolkit.pipe(
      Effect.provide(
        AssistantInboxToolkitHandlersLive.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(AssistantInbox, {
                ...inbox,
                send: (input) =>
                  Effect.sync(() => {
                    calls.push(input);
                    return { exchangeId: "exchange", status: "waiting" };
                  }),
                check: (input) =>
                  Effect.sync(() => {
                    calls.push(input);
                    return { status: "waiting", cards: [], replies: [], more: false };
                  }),
                answer: (input) =>
                  Effect.sync(() => {
                    calls.push(input);
                    return { result: "accepted" };
                  }),
                cancel: (input) =>
                  Effect.sync(() => {
                    calls.push(input);
                    return { status: "cancelled", message: "Cancelled." };
                  }),
              }),
              Layer.mock(ProjectionSnapshotQuery)({
                getThreadShellById: (id) =>
                  Effect.succeedSome({
                    id,
                    title: "Caller",
                    archivedAt: null,
                    parentThreadId: options.crew ? ThreadId.make("lead") : null,
                    latestTurn: { turnId, state: "running" },
                  } as OrchestrationThreadShell),
              }),
              Layer.mock(ProjectionTurnRepository)({
                getByTurnId: (input) =>
                  Effect.succeedSome({
                    ...input,
                    state: "running",
                    requestedAt: "",
                    startedAt: null,
                    completedAt: null,
                    assistantMessageId: null,
                    checkpointTurnCount: null,
                    checkpointRef: null,
                    checkpointStatus: null,
                    checkpointFiles: [],
                    sourceProposedPlanThreadId: null,
                    sourceProposedPlanId: null,
                    pendingMessageId: MessageId.make(
                      options.wake ? ASSISTANT_WAKE_MESSAGE_PREFIX + "exchange:1" : "human",
                    ),
                  }),
              }),
            ),
          ),
        ),
      ),
    );
    const call = <Name extends keyof typeof AssistantInboxToolkit.tools>(
      name: Name,
      input: Parameters<typeof toolkit.handle<Name>>[1],
    ) =>
      toolkit.handle(name, input).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.provideService(McpInvocationContext, {
          threadId,
          environmentId: EnvironmentId.make("env"),
          providerSessionId: "session",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set<McpCapability>(["threads"]),
          issuedAt: 0,
        }),
      );
    return { call, calls };
  });

it.effect("uses the authenticated thread for every exchange operation and clamps check wait", () =>
  Effect.gen(function* () {
    const { call, calls } = yield* setup();
    const exchangeId = "exchange";
    yield* call("assistant_send", { text: "errand" });
    yield* call("assistant_check", { exchangeId, waitSeconds: 500, afterN: 2 });
    yield* call("assistant_answer", { exchangeId, cardN: 3, choice: 1 });
    yield* call("assistant_cancel", { exchangeId });
    expect(calls).toEqual([
      { threadId, text: "errand" },
      { threadId, exchangeId, waitSeconds: 45, afterN: 2 },
      { threadId, exchangeId, cardN: 3, choice: 1 },
      { threadId, exchangeId },
    ]);
  }),
);

it.effect("refuses sends from crew tasks and assistant wake turns", () =>
  Effect.gen(function* () {
    for (const flags of [{ crew: true }, { wake: true }]) {
      const { call, calls } = yield* setup(flags);
      const error = yield* call("assistant_send", { text: "errand" }).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "AssistantInboxToolRejected" });
      expect(calls).toEqual([]);
    }
  }),
);

for (const enabled of [false, true]) {
  it.effect(
    enabled
      ? "registers all five assistant tools with a registry"
      : "omits all assistant tools with an empty registry",
    () =>
      Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        expect(server.tools.map(({ tool }) => tool.name)).toEqual(
          enabled
            ? [
                "assistant_accounts",
                "assistant_send",
                "assistant_check",
                "assistant_answer",
                "assistant_cancel",
              ]
            : [],
        );
      }).pipe(
        Effect.provide(
          AssistantInboxToolkitRegistrationLive.pipe(
            Layer.provideMerge(McpServer.McpServer.layer),
            Layer.provide(
              Layer.effect(
                AssistantInbox,
                makeInbox([], () => Effect.die("unexpected connector")).pipe(
                  Effect.orDie,
                  Effect.map((inbox) => ({ ...inbox, enabled })),
                ),
              ),
            ),
            Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
            Layer.provide(Layer.mock(ProjectionSnapshotQuery)({})),
          ),
        ),
      ),
  );
}
