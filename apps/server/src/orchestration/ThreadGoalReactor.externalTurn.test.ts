import {
  DEFAULT_SERVER_SETTINGS,
  ThreadId,
  type OrchestrationCommand,
  type ThreadGoal,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ASSISTANT_WAKE_MESSAGE_PREFIX } from "../assistantInbox/wakeIdentity.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import { ProjectionTurnRepository } from "../persistence/Services/ProjectionTurns.ts";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { ProviderService } from "../provider/Services/ProviderService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./Services/ProjectionSnapshotQuery.ts";
import { ThreadGoalReactor, layer } from "./ThreadGoalReactor.ts";

const THREAD = ThreadId.make("thread-1");
const goal: ThreadGoal = {
  id: "goal-1",
  text: "Make the login tests pass",
  maxContinues: 2,
  active: true,
  setAt: "2026-10-15T00:00:00.000Z",
};
const thread = {
  id: THREAD,
  title: "Login",
  modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  latestTurn: {
    turnId: "turn-2",
    state: "completed",
    requestedAt: "2026-10-15T00:01:00.000Z",
    startedAt: "2026-10-15T00:01:00.000Z",
    completedAt: "2026-10-15T00:02:00.000Z",
    assistantMessageId: "reply-2",
  },
  session: { status: "ready" },
  messages: [{ id: "reply-2", role: "assistant", text: "Fixed one test.", turnId: "turn-2" }],
  activities: [],
  checkpoints: [],
};

/** Starts the reactor over an open goal whose last turn began from `pendingMessageId`. */
const startedDispatches = (pendingMessageId: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const commands: OrchestrationCommand[] = [];
      const dependencies = Layer.mergeAll(
        Layer.mock(OrchestrationEngineService)({
          dispatch: (command) =>
            Effect.sync(() => {
              commands.push(command);
              return { sequence: commands.length };
            }),
          subscribeDomainEvents: Effect.succeed(Stream.empty),
        }),
        Layer.mock(ProjectionSnapshotQuery)({
          getThreadDetailById: () => Effect.succeedSome(thread as never),
        }),
        Layer.mock(ProjectionTurnRepository)({
          getByTurnId: () => Effect.succeedSome({ pendingMessageId } as never),
        }),
        Layer.mock(ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            threadGoals: { [THREAD]: goal },
          }),
        }),
        Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(CheckpointStore.CheckpointStore)({}),
        Layer.mock(ProviderService)({ listSessions: () => Effect.succeed([]) }),
        Layer.succeed(
          Crypto.Crypto,
          Crypto.make({
            randomBytes: (size) => new Uint8Array(size).fill(1),
            digest: (_algorithm, data) => Effect.succeed(data),
          }),
        ),
      );
      const services = yield* Layer.build(layer.pipe(Layer.provide(dependencies)));
      const reactor = yield* ThreadGoalReactor.pipe(Effect.provide(services));
      yield* reactor.start();
      yield* Effect.yieldNow;
      yield* reactor.drain;
      return commands;
    }),
  );

it.effect("continues an open goal after a person's turn", () =>
  Effect.gen(function* () {
    const commands = yield* startedDispatches("human-message");
    assert.deepEqual(
      commands.map((command) => command.type),
      ["thread.activity.append", "thread.turn.start"],
    );
  }),
);

it.effect("does not continue an open goal after a turn that began from an assistant reply", () =>
  Effect.gen(function* () {
    const commands = yield* startedDispatches(`${ASSISTANT_WAKE_MESSAGE_PREFIX}exchange:1`);
    assert.deepEqual(commands, []);
  }),
);
