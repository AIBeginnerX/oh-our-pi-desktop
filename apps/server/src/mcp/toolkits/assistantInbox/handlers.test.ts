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
import { inboxError } from "../../../assistantInbox/Connector.ts";
import { ASSISTANT_WAKE_MESSAGE_PREFIX } from "../../../assistantInbox/wakeIdentity.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectionTurnRepository } from "../../../persistence/Services/ProjectionTurns.ts";
import { AssistantInboxToolkitRegistrationLive } from "../../McpHttpServer.ts";
import { McpInvocationContext, type McpCapability } from "../../McpInvocationContext.ts";
import { AssistantInboxToolkitHandlersLive } from "./handlers.ts";
import { AssistantInboxToolkit } from "./tools.ts";

const threadId = ThreadId.make("caller");
const turnId = TurnId.make("turn");
const wakeMessageId = ASSISTANT_WAKE_MESSAGE_PREFIX + "exchange:1";
const setup = (
  options: {
    crew?: boolean;
    wake?: boolean;
    sendErrorCode?: string;
    /** The exchange the repository holds; none by default. */
    exchange?:
      | { thread_id: string; wake_message_id: string | null; wake_reply_n: number }
      | undefined;
  } = {},
) =>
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
                repository: {
                  ...inbox.repository,
                  load: () => Effect.succeed(options.exchange as never),
                },
                send: (input) =>
                  options.sendErrorCode === undefined
                    ? Effect.sync(() => {
                        calls.push(input);
                        return { exchangeId: "exchange", status: "waiting" };
                      })
                    : Effect.fail(inboxError(options.sendErrorCode)),
                check: (input) =>
                  Effect.sync(() => {
                    calls.push(input);
                    return { status: "waiting", cards: [], replies: [], more: false };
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
                    pendingMessageId: MessageId.make(options.wake ? wakeMessageId : "human"),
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
    yield* call("assistant_cancel", { exchangeId });
    expect(calls).toEqual([
      { threadId, text: "errand" },
      { threadId, exchangeId, waitSeconds: 45, afterN: 2 },
      { threadId, exchangeId },
    ]);
  }),
);

it.effect("limits a wake turn's check to the reply that was approved and never waits", () =>
  Effect.gen(function* () {
    const { call, calls } = yield* setup({
      wake: true,
      exchange: { thread_id: threadId, wake_message_id: wakeMessageId, wake_reply_n: 3 },
    });
    yield* call("assistant_check", { exchangeId: "exchange", waitSeconds: 30 });
    expect(calls).toEqual([{ threadId, exchangeId: "exchange", waitSeconds: 0, replyCap: 3 }]);
  }),
);

it.effect("refuses a wake turn's check of an exchange its wake message does not name", () =>
  Effect.gen(function* () {
    for (const exchange of [
      undefined,
      {
        thread_id: threadId,
        wake_message_id: ASSISTANT_WAKE_MESSAGE_PREFIX + "other:1",
        wake_reply_n: 1,
      },
      { thread_id: "elsewhere", wake_message_id: wakeMessageId, wake_reply_n: 1 },
    ]) {
      const { call, calls } = yield* setup({ wake: true, exchange });
      const error = yield* call("assistant_check", { exchangeId: "other" }).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "AssistantInboxToolRejected" });
      expect(calls).toEqual([]);
    }
  }),
);

it("gives agents no tool that answers a card", () => {
  expect(Object.keys(AssistantInboxToolkit.tools)).toEqual([
    "assistant_accounts",
    "assistant_send",
    "assistant_check",
    "assistant_cancel",
  ]);
});

it.effect("reports actionable safe send errors and hides unsafe connector codes", () =>
  Effect.gen(function* () {
    for (const [sendErrorCode, message] of [
      [
        "account_busy",
        "Assistant inbox operation failed: account_busy. Another errand on this account is still open. Check or cancel it first. Use assistant_accounts to find your open errand.",
      ],
      ["login_required", "Assistant inbox operation failed: login_required."],
      ["account_busy\n", "Assistant inbox operation failed."],
    ] as const) {
      const { call } = yield* setup({ sendErrorCode });
      const error = yield* call("assistant_send", { text: "errand" }).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "AssistantInboxToolRejected", message });
    }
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
      ? "registers the four assistant tools, none of which answers cards with a registry"
      : "omits all assistant tools with an empty registry",
    () =>
      Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        expect(server.tools.map(({ tool }) => tool.name)).toEqual(
          enabled
            ? ["assistant_accounts", "assistant_send", "assistant_check", "assistant_cancel"]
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
