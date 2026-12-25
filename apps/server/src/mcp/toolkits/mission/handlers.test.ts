import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationThreadShell,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { ASSISTANT_WAKE_MESSAGE_PREFIX } from "../../../assistantInbox/wakeIdentity.ts";
import * as ServerConfig from "../../../config.ts";
import { MISSIONS_DIR, missionsEnabled, MissionService } from "../../../mission/MissionService.ts";
import type { MissionState } from "../../../mission/missionStore.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectionTurnRepository } from "../../../persistence/Services/ProjectionTurns.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import { MissionToolkitHandlersLive } from "./handlers.ts";
import { MissionToolkit } from "./tools.ts";

const threadId = ThreadId.make("caller");
const task = {
  taskId: "t1",
  title: "One",
  role: "worker",
  small: false,
  task: "Do it.",
  writeScope: ["one.txt"],
  status: "merged",
  attempts: 1,
  attemptsAllowed: 2,
  restarts: 0,
} as const;
const state: MissionState = {
  mission: {
    missionId: "m1",
    title: "Test",
    leadThreadId: threadId,
    repoRoot: "/repo",
    branch: "mission/m1",
    base: "abc",
    tip: "abc",
    baseChecked: true,
    checks: ["true"],
    status: "finished",
    deadline: "2026-01-01T00:00:00.000Z",
    replans: 1,
    verdicts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  tasks: [
    task,
    { ...task, taskId: "t2", status: "failed", attempts: 2, problem: "x".repeat(5000) },
    { ...task, taskId: "t3" },
  ],
};

const setup = (options: { readonly member?: boolean; readonly wake?: boolean } = {}) =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const did = (name: string) =>
      Effect.sync(() => {
        calls.push(name);
        return state.mission;
      });
    const toolkit = yield* MissionToolkit.pipe(
      Effect.provide(
        MissionToolkitHandlersLive.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(MissionService)({
                start: () => did("start"),
                stop: () => did("stop"),
                resume: () => did("resume"),
                replan: () => did("replan"),
                openPullRequest: () => did("pr").pipe(Effect.as("https://example.test/pr/1")),
                status: () => Effect.succeed(state),
              }),
              Layer.mock(ProjectionSnapshotQuery)({
                getThreadShellById: (id) =>
                  Effect.succeedSome({
                    id,
                    title: "Caller",
                    parentThreadId: options.member ? ThreadId.make("lead") : null,
                    latestTurn: { turnId: TurnId.make("turn"), state: "running" },
                  } as OrchestrationThreadShell),
              }),
              Layer.mock(ProjectionTurnRepository)({
                getByTurnId: () =>
                  Effect.succeedSome({
                    pendingMessageId: MessageId.make(
                      options.wake ? `${ASSISTANT_WAKE_MESSAGE_PREFIX}exchange:1` : "human",
                    ),
                  } as never),
              }),
            ),
          ),
        ),
      ),
    );
    const call = <Name extends keyof typeof MissionToolkit.tools>(
      name: Name,
      input: Parameters<typeof toolkit.handle<Name>>[1],
    ) =>
      toolkit.handle(name, input).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((results) => [...results].at(-1)!.result as never),
        Effect.provideService(McpInvocationContext, {
          environmentId: EnvironmentId.make("environment"),
          threadId,
          providerSessionId: "session",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["crew"] as const),
          issuedAt: 0,
        }),
      );
    const plan = {
      tasks: [{ title: "One", task: "Do it.", role: "worker" as const, writeScope: ["one.txt"] }],
    };
    const changing = Effect.all(
      [
        call("mission_start", { ...plan, title: "Test", checks: ["true"] }),
        call("mission_stop", {}),
        call("mission_resume", {}),
        call("mission_replan", plan),
        call("mission_open_pr", {}),
      ].map((attempt) =>
        attempt.pipe(
          Effect.as("done"),
          Effect.catchTag("MissionError", (error) => Effect.succeed(error.reason)),
        ),
      ),
    );
    return { calls, call, changing };
  });

it.effect("lets a person's turn lead a mission", () =>
  Effect.gen(function* () {
    const { calls, changing } = yield* setup();
    assert.deepStrictEqual(yield* changing, ["done", "done", "done", "done", "done"]);
    assert.deepStrictEqual(calls, ["start", "stop", "resume", "replan", "pr"]);
  }),
);

it.effect("refuses every change from a crew member and from outside text, but not a look", () =>
  Effect.gen(function* () {
    for (const [options, why] of [
      [{ member: true }, "Only the chat that leads"],
      [{ wake: true }, "cannot change a mission"],
    ] as const) {
      const { calls, call, changing } = yield* setup(options);
      for (const reason of yield* changing) assert.include(reason, why);
      assert.deepStrictEqual(calls, []);
      const { mission } = (yield* call("mission_status", {})) as {
        mission: { status: string };
      };
      assert.strictEqual(mission.status, "finished");
    }
  }),
);

it.effect("reports counts and the end of what went wrong, short enough for a turn", () =>
  Effect.gen(function* () {
    const { call } = yield* setup();
    const { mission } = (yield* call("mission_status", {})) as {
      mission: {
        counts: Record<string, number>;
        replansLeft: number;
        tasks: Array<{ taskId: string; problem?: string }>;
      };
    };
    assert.deepStrictEqual(mission.counts, { merged: 2, failed: 1 });
    assert.strictEqual(mission.replansLeft, 1);
    assert.isBelow(mission.tasks[1]!.problem!.length, 1000);
  }),
);

it.effect("is on once the missions folder is there, even as a link to a disk that is away", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    assert.isFalse(yield* missionsEnabled);
    yield* fs.makeDirectory(stateDir, { recursive: true });
    yield* fs.symlink("/nowhere/disk", path.join(stateDir, MISSIONS_DIR));
    assert.isTrue(yield* missionsEnabled);
  }).pipe(
    Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-missions-" })),
    Effect.scoped,
    Effect.provide(NodeServices.layer),
  ),
);
