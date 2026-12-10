import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import { CREW_ROLE_LABEL } from "@t3tools/shared/crew";
import {
  LIMIT_RESUME_ACTIVITY,
  LIMIT_RESUME_GRACE_MS,
  LIMIT_RESUME_MAX_LATE_MS,
  limitResumeOffsetMs,
} from "@t3tools/shared/limitResume";
import { expect } from "vite-plus/test";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import { AccountSwitchProbe } from "../provider/Services/AccountSwitchProbe.ts";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./Services/ProjectionSnapshotQuery.ts";
import { ProjectionTurnRepository } from "../persistence/Services/ProjectionTurns.ts";
import { ASSISTANT_WAKE_MESSAGE_PREFIX } from "../assistantInbox/wakeIdentity.ts";
import { LIMIT_RESUME_STALE_DETAIL } from "./decider.ts";
import { OrchestrationCommandInvariantError } from "./Errors.ts";
import { ThreadLimitResumeReactor, layer } from "./ThreadLimitResumeReactor.ts";

const THREAD_ID = ThreadId.make("thread-1");
const TURN_ID = "turn-1";
const STOPPED_AT = "2026-11-30T09:00:00.000Z";
const RESET = "2026-11-30T12:00:00.000Z";
const RESET_MS = Date.parse(RESET);
const OFFSET_MS = limitResumeOffsetMs(THREAD_ID);
const FIRE_AT = RESET_MS + LIMIT_RESUME_GRACE_MS + OFFSET_MS;

interface FakeActivity {
  readonly kind: string;
  readonly turnId: string | null;
  readonly payload: unknown;
  readonly createdAt: string;
}
interface FakeMessage {
  readonly id: string;
  readonly role: string;
  readonly createdAt: string;
}

const limitError = (turnId = TURN_ID, payload: Record<string, unknown> = { resetsAt: RESET }) => ({
  kind: "runtime.error",
  turnId,
  payload: { message: "Claude usage limit reached.", code: "usage_limit", ...payload },
  createdAt: STOPPED_AT,
});

const baseShell = {
  title: "Fix the login flow",
  modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet-5" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  archivedAt: null as string | null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  session: { status: "error", providerInstanceId: "claudeAgent", lastError: "limit" },
  latestTurn: {
    turnId: TURN_ID,
    state: "error",
    requestedAt: "2026-11-30T08:59:00.000Z",
    startedAt: "2026-11-30T08:59:00.000Z",
    completedAt: STOPPED_AT,
    assistantMessageId: null,
  },
};
type FakeShell = typeof baseShell;

const userMessage = (id: string, createdAt = "2026-11-30T08:59:00.000Z"): FakeMessage => ({
  id,
  role: "user",
  createdAt,
});

const provider = (windows: ReadonlyArray<{ usedPercent: number; resetsAt: string }>) =>
  ({
    instanceId: "claudeAgent",
    usageLimits: {
      checkedAt: STOPPED_AT,
      windows: windows.map((window, index) => ({
        id: `w${index}`,
        kind: "session",
        label: `w${index}`,
        ...window,
      })),
    },
  }) as unknown as ServerProvider;

const makeWorld = Effect.fn("makeLimitResumeWorld")(function* (input?: {
  readonly rejectResume?: boolean;
  readonly optedIn?: boolean;
  readonly settings?: Partial<ServerSettings>;
  readonly shell?: Partial<FakeShell> | null;
  readonly activities?: ReadonlyArray<FakeActivity>;
  readonly messages?: ReadonlyArray<FakeMessage>;
  readonly providers?: ReadonlyArray<ServerProvider>;
  /** The message that started the limited turn; a person's by default. */
  readonly pendingMessageId?: string;
}) {
  const settings = yield* Ref.make<ServerSettings>({
    ...DEFAULT_SERVER_SETTINGS,
    limitResumeThreads: input?.optedIn === false ? [] : [THREAD_ID],
    ...input?.settings,
  });
  const shell = yield* Ref.make<FakeShell | null>(
    input?.shell === null ? null : { ...baseShell, ...input?.shell },
  );
  const activities = yield* Ref.make<ReadonlyArray<FakeActivity>>(
    input?.activities ?? [limitError()],
  );
  const messages = yield* Ref.make<ReadonlyArray<FakeMessage>>(
    input?.messages ?? [userMessage("m1")],
  );
  const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>(input?.providers ?? []);
  const commands = yield* Ref.make<ReadonlyArray<OrchestrationCommand>>([]);
  const shellReads = yield* Ref.make(0);
  const settingsReads = yield* Queue.unbounded<ServerSettings>();
  const events = yield* PubSub.unbounded<OrchestrationEvent>();
  const changes = yield* PubSub.unbounded<ServerSettings>();
  return {
    settings,
    shell,
    activities,
    messages,
    providers,
    commands,
    rejectResume: input?.rejectResume,
    pendingMessageId: input?.pendingMessageId ?? "m1",
    detailReads: yield* Ref.make(0),
    shellReads,
    settingsReads,
    events,
    changes,
  };
});
type World = Effect.Success<ReturnType<typeof makeWorld>>;

/** A fresh reactor over the same persisted facts, the way a restarted server would see them. */
const layerFor = (world: World) =>
  layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(OrchestrationEngineService)({
          dispatch: (command) =>
            Effect.gen(function* () {
              yield* Ref.update(world.commands, (recorded) => [...recorded, command]);
              if (command.type === "thread.activity.append") {
                yield* Ref.update(world.activities, (recorded) => [
                  ...recorded,
                  {
                    kind: command.activity.kind,
                    turnId: command.activity.turnId,
                    payload: command.activity.payload,
                    createdAt: command.createdAt,
                  },
                ]);
              }
              if (command.type === "thread.turn.start") {
                if (world.rejectResume) {
                  return yield* new OrchestrationCommandInvariantError({
                    commandType: command.type,
                    detail: LIMIT_RESUME_STALE_DETAIL,
                  });
                }
                if (command.limitResume?.resetsAt || command.limitResume?.switchAccount) {
                  yield* Ref.update(world.activities, (rows) => [
                    ...rows,
                    {
                      kind: command.limitResume?.switchAccount
                        ? LIMIT_RESUME_ACTIVITY.switched
                        : LIMIT_RESUME_ACTIVITY.resumed,
                      turnId: command.limitResume!.turnId,
                      payload: { messageId: command.message.messageId },
                      createdAt: command.createdAt,
                    },
                  ]);
                }
                yield* Ref.update(world.messages, (recorded) => [
                  ...recorded,
                  userMessage(command.message.messageId, command.createdAt),
                ]);
              }
              return { sequence: 1 };
            }),
          subscribeDomainEvents: PubSub.subscribe(world.events).pipe(
            Effect.map((subscription) => Stream.fromSubscription(subscription)),
          ),
        }),
        Layer.mock(ProjectionSnapshotQuery)({
          getThreadShellById: () =>
            Ref.update(world.shellReads, (count) => count + 1).pipe(
              Effect.andThen(Ref.get(world.shell)),
              Effect.map((shell) => (shell === null ? Option.none() : Option.some(shell as never))),
            ),
          getThreadDetailById: () =>
            Effect.gen(function* () {
              yield* Ref.update(world.detailReads, (reads) => reads + 1);
              return Option.some({
                activities: yield* Ref.get(world.activities),
                messages: yield* Ref.get(world.messages),
              } as never);
            }),
        }),
        Layer.mock(ProjectionTurnRepository)({
          getByTurnId: () =>
            Effect.succeedSome({ pendingMessageId: world.pendingMessageId } as never),
        }),
        Layer.mock(ProviderRegistry)({ getProviders: Ref.get(world.providers) }),
        Layer.succeed(
          ServerSettingsService,
          ServerSettingsService.of({
            start: Effect.void,
            ready: Effect.void,
            getSettings: Ref.get(world.settings).pipe(
              Effect.tap((value) => Queue.offer(world.settingsReads, value)),
            ),
            updateSettings: () => Ref.get(world.settings),
            streamChanges: Stream.empty,
            subscribeChanges: PubSub.subscribe(world.changes).pipe(
              Effect.map((subscription) => Stream.fromSubscription(subscription)),
            ),
          }),
        ),
        Layer.succeed(
          Crypto.Crypto,
          Crypto.make({
            randomBytes: (size) => new Uint8Array(size).fill(1),
            digest: (_algorithm, data) => Effect.succeed(data),
          }),
        ),
      ),
    ),
  );

/** Starts a reactor and waits for its first look at every opted-in thread. */
const startReactor = (world: World) =>
  Effect.gen(function* () {
    const reactor = yield* ThreadLimitResumeReactor;
    yield* reactor.start();
    const optedIn = (yield* Ref.get(world.settings)).limitResumeThreads.length;
    for (let read = 0; read <= optedIn; read++) yield* Queue.take(world.settingsReads);
    yield* reactor.drain;
    return reactor;
  });

/** A session leaving `running` is what the reactor looks again on; waits for that look. */
const sessionEnds = (world: World, reactor: ThreadLimitResumeReactor["Service"]) =>
  Effect.gen(function* () {
    yield* PubSub.publish(world.events, {
      type: "thread.session-set",
      payload: { threadId: THREAD_ID, session: { status: "error" } },
    } as unknown as OrchestrationEvent);
    yield* Queue.take(world.settingsReads);
    yield* reactor.drain;
  });

/** Lets a minute pass and waits for the sweep that follows. */
const minutePasses = (world: World, reactor: ThreadLimitResumeReactor["Service"]) =>
  Effect.gen(function* () {
    const optedIn = (yield* Ref.get(world.settings)).limitResumeThreads.length;
    yield* TestClock.adjust("1 minute");
    for (let read = 0; read <= optedIn; read++) yield* Queue.take(world.settingsReads);
    yield* reactor.drain;
  });

const kinds = (world: World) =>
  Ref.get(world.commands).pipe(
    Effect.map((commands) =>
      commands.map((command) =>
        command.type === "thread.activity.append"
          ? `activity:${command.activity.kind}`
          : command.type,
      ),
    ),
  );

/** Runs `body` against a started reactor with the clock at `at`. */
const withReactor = <A>(
  world: World,
  at: number,
  body: (
    reactor: ThreadLimitResumeReactor["Service"],
  ) => Effect.Effect<A, never, ThreadLimitResumeReactor>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* TestClock.setTime(at);
      const reactor = yield* startReactor(world);
      return yield* body(reactor);
    }).pipe(Effect.provide(layerFor(world))),
  );

describe("ThreadLimitResumeReactor", () => {
  it.effect("sends one continue after the reset, naming the turn first, and never a second", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      yield* withReactor(world, RESET_MS - 60_000, (reactor) =>
        Effect.gen(function* () {
          // Armed, not due: the reset has not passed.
          expect(yield* kinds(world)).toEqual([]);
          yield* TestClock.setTime(FIRE_AT - 1);
          yield* sessionEnds(world, reactor);
          expect(yield* kinds(world)).toEqual([]);

          yield* TestClock.setTime(FIRE_AT);
          yield* sessionEnds(world, reactor);
          expect(yield* kinds(world)).toEqual(["thread.turn.start"]);
          const [turn] = yield* Ref.get(world.commands);
          assert.strictEqual(turn?.type, "thread.turn.start");
          if (turn?.type === "thread.turn.start") {
            assert.strictEqual(turn.commandId, `server:limit-resume-turn:${THREAD_ID}:${TURN_ID}`);
            expect(turn.limitResume).toEqual({ turnId: TURN_ID, resetsAt: RESET });
            assert.strictEqual(turn.message.text, "continue");
            assert.strictEqual(turn.message.role, "user");
            assert.strictEqual(turn.runtimeMode, "approval-required");
            assert.strictEqual(turn.interactionMode, "default");
            assert.isFalse("modelSelection" in turn);
          }

          // The thread still reads as the limited turn: further looks and ticks send nothing.
          yield* sessionEnds(world, reactor);
          yield* minutePasses(world, reactor);
          expect(yield* kinds(world)).toHaveLength(1);
        }),
      );
    }),
  );

  it.effect("does not resume or switch a turn that began from an assistant reply", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld({
        pendingMessageId: `${ASSISTANT_WAKE_MESSAGE_PREFIX}exchange:1`,
        settings: { switchAccountOnLimit: true },
      });
      yield* withReactor(world, FIRE_AT, (reactor) =>
        Effect.gen(function* () {
          yield* sessionEnds(world, reactor);
          yield* minutePasses(world, reactor);
          expect(yield* kinds(world)).toEqual([]);
        }),
      );
    }),
  );

  const otherClaudeAccount = {
    ...provider([{ usedPercent: 25, resetsAt: RESET }]),
    instanceId: "claude-work",
    displayName: "Claude Work",
    driver: "claudeAgent",
    enabled: true,
    status: "ready",
    auth: { status: "authenticated" },
  } as ServerProvider;

  it.effect("probes only eligible Claude threads with an available backup", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld({
        optedIn: false,
        settings: { switchAccountOnLimit: true },
        shell: { session: { ...baseShell.session, status: "running" } },
        activities: [],
        providers: [otherClaudeAccount],
      });
      yield* Effect.gen(function* () {
        const probe = yield* AccountSwitchProbe;
        const input = {
          threadId: THREAD_ID,
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: baseShell.modelSelection.model,
        };
        expect(yield* probe.canSwitch(input)).toBe(false);
        yield* startReactor(world);
        expect(yield* probe.canSwitch(input)).toBe(true);
        expect(
          yield* probe.canSwitch({ ...input, instanceId: otherClaudeAccount.instanceId }),
        ).toBe(false);

        yield* Ref.set(world.providers, [
          {
            ...otherClaudeAccount,
            usageLimits: {
              checkedAt: STOPPED_AT,
              windows: [
                {
                  id: "sonnet",
                  label: "Sonnet",
                  kind: "weekly",
                  usedPercent: 100,
                  modelFamilies: ["Sonnet"],
                },
              ],
            },
          },
        ]);
        expect(yield* probe.canSwitch(input)).toBe(false);
        yield* Ref.set(world.providers, [otherClaudeAccount]);

        yield* Ref.update(world.settings, (settings) => ({
          ...settings,
          switchAccountOnLimit: false,
        }));
        expect(yield* probe.canSwitch(input)).toBe(false);
        yield* Ref.update(world.settings, (settings) => ({
          ...settings,
          switchAccountOnLimit: true,
        }));

        yield* Ref.set(world.shell, {
          ...baseShell,
          title: `Crew ${Object.values(CREW_ROLE_LABEL)[0]} · task`,
        });
        expect(yield* probe.canSwitch(input)).toBe(false);
        yield* Ref.set(world.shell, { ...baseShell, archivedAt: STOPPED_AT });
        expect(yield* probe.canSwitch(input)).toBe(false);
        yield* Ref.set(world.shell, null);
        expect(yield* probe.canSwitch(input)).toBe(false);

        yield* Ref.set(world.shell, baseShell);
        yield* Ref.set(world.activities, [
          {
            kind: LIMIT_RESUME_ACTIVITY.switched,
            turnId: "previous-turn",
            payload: { messageId: "m1" },
            createdAt: STOPPED_AT,
          },
        ]);
        expect(yield* probe.canSwitch(input)).toBe(false);
      }).pipe(
        Effect.scoped,
        Effect.provide(layerFor(world).pipe(Layer.provideMerge(AccountSwitchProbe.layer))),
      );
    }),
  );

  it.effect("switches a non-opted-in Claude thread once across events and a restart", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld({
        optedIn: false,
        settings: { switchAccountOnLimit: true },
        providers: [otherClaudeAccount],
      });
      // While the limit still holds, before its reset.
      yield* withReactor(world, RESET_MS - 60_000, (reactor) =>
        Effect.gen(function* () {
          expect(yield* kinds(world)).toEqual([]);
          yield* PubSub.publish(world.events, {
            type: "thread.activity-appended",
            payload: { threadId: THREAD_ID, activity: limitError() },
          } as unknown as OrchestrationEvent);
          yield* Queue.take(world.settingsReads);
          yield* reactor.drain;
          const [command] = yield* Ref.get(world.commands);
          expect(command).toMatchObject({
            type: "thread.turn.start",
            modelSelection: { ...baseShell.modelSelection, instanceId: "claude-work" },
            message: { text: "continue" },
            limitResume: {
              turnId: TURN_ID,
              switchAccount: {
                fromInstanceId: "claudeAgent",
                toInstanceId: "claude-work",
                displayName: "Claude Work",
              },
            },
          });
          yield* sessionEnds(world, reactor);
          expect(yield* kinds(world)).toEqual(["thread.turn.start"]);
        }),
      );
      yield* Ref.update(world.settings, (settings) => ({
        ...settings,
        limitResumeThreads: [THREAD_ID],
      }));
      yield* withReactor(world, FIRE_AT + 60_000, (reactor) => sessionEnds(world, reactor));
      expect(yield* kinds(world)).toEqual(["thread.turn.start"]);
    }),
  );

  it.effect("leaves no resume activity or message when the decider rejects the race", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld({ rejectResume: true });
      yield* withReactor(world, FIRE_AT, (reactor) =>
        Effect.gen(function* () {
          yield* minutePasses(world, reactor);
          expect(yield* kinds(world)).toEqual(["thread.turn.start"]);
          expect(yield* Ref.get(world.activities)).toEqual([limitError()]);
          expect(yield* Ref.get(world.messages)).toEqual([userMessage("m1")]);
        }),
      );
    }),
  );

  it.effect("skips detail for ineligible shells and reads a handled turn only once", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld({ shell: { hasPendingUserInput: true } });
      yield* withReactor(world, FIRE_AT, (reactor) =>
        Effect.gen(function* () {
          yield* minutePasses(world, reactor);
          expect(yield* Ref.get(world.detailReads)).toBe(0);
          yield* Ref.set(world.shell, baseShell);
          yield* minutePasses(world, reactor);
          yield* minutePasses(world, reactor);
          expect(yield* Ref.get(world.detailReads)).toBe(1);
          expect(yield* kinds(world)).toEqual(["thread.turn.start"]);
        }),
      );
    }),
  );

  it.effect("fires from the one-minute sweep, with no event", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      yield* withReactor(world, RESET_MS - 60_000, (reactor) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(FIRE_AT - 30_000);
          yield* minutePasses(world, reactor);
          expect(yield* kinds(world)).toHaveLength(1);
        }),
      );
    }),
  );

  it.effect("looks again when the setting is switched on after the limit", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld({ optedIn: false });
      yield* withReactor(world, FIRE_AT + 1_000, () =>
        Effect.gen(function* () {
          expect(yield* kinds(world)).toEqual([]);
          const next = { ...DEFAULT_SERVER_SETTINGS, limitResumeThreads: [THREAD_ID] };
          yield* Ref.set(world.settings, next);
          yield* PubSub.publish(world.changes, next);
          // The sweep reads the setting once, then the thread's review reads it again.
          yield* Queue.take(world.settingsReads);
          yield* Queue.take(world.settingsReads);
          const reactor = yield* ThreadLimitResumeReactor;
          yield* reactor.drain;
          expect(yield* kinds(world)).toHaveLength(1);
        }),
      );
    }),
  );

  it.effect("sends nothing, and reads no thread, while the thread has not opted in", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld({ optedIn: false });
      yield* withReactor(world, FIRE_AT + 1_000, (reactor) =>
        Effect.gen(function* () {
          yield* sessionEnds(world, reactor);
          yield* minutePasses(world, reactor);
          expect(yield* kinds(world)).toEqual([]);
          expect(yield* Ref.get(world.shellReads)).toBe(0);
        }),
      );
    }),
  );

  const cancelled: ReadonlyArray<readonly [string, Parameters<typeof makeWorld>[0]]> = [
    ["the thread is archived", { shell: { archivedAt: "2026-11-30T10:00:00.000Z" } }],
    ["the thread is deleted", { shell: null }],
    [
      "the thread is a crew member",
      { shell: { title: `Crew ${Object.values(CREW_ROLE_LABEL)[0]} · task` } },
    ],
    ["the session is running", { shell: { session: { ...baseShell.session, status: "running" } } }],
    [
      "the session is starting",
      { shell: { session: { ...baseShell.session, status: "starting" } } },
    ],
    ["an approval is pending", { shell: { hasPendingApprovals: true } }],
    ["a user-input request is pending", { shell: { hasPendingUserInput: true } }],
    [
      "the provider instance changed",
      { shell: { modelSelection: { instanceId: "codex", model: "gpt-5" } } },
    ],
    [
      "the latest turn is no longer the limited one",
      { shell: { latestTurn: { ...baseShell.latestTurn, turnId: "turn-2", state: "completed" } } },
    ],
    [
      "a user message arrived after the limited turn",
      { messages: [userMessage("m1"), userMessage("m2", "2026-11-30T09:30:00.000Z")] },
    ],
    ["the limit named no reset", { activities: [limitError(TURN_ID, {})] }],
    [
      "the turn failed without the usage-limit code",
      {
        activities: [
          {
            kind: "runtime.error",
            turnId: TURN_ID,
            payload: { message: "Claude usage limit reached." },
            createdAt: STOPPED_AT,
          },
        ],
      },
    ],
  ];
  for (const [name, overrides] of cancelled) {
    it.effect(`sends nothing when ${name}`, () =>
      Effect.gen(function* () {
        const world = yield* makeWorld(overrides);
        yield* withReactor(world, FIRE_AT + 1_000, (reactor) =>
          Effect.gen(function* () {
            yield* sessionEnds(world, reactor);
            yield* minutePasses(world, reactor);
            expect(yield* kinds(world)).toEqual([]);
          }),
        );
      }),
    );
  }

  it.effect("is not held back by an active goal on the thread", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld({
        settings: {
          threadGoals: {
            [THREAD_ID]: {
              id: "goal-1",
              text: "ship it",
              maxContinues: 5,
              active: true,
              setAt: "2026-11-29T00:00:00.000Z",
            },
          },
        },
      });
      yield* withReactor(world, FIRE_AT, () =>
        Effect.gen(function* () {
          expect(yield* kinds(world)).toHaveLength(1);
        }),
      );
    }),
  );

  it.effect("allows one resume per user message, even when the resume hit the limit again", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      yield* withReactor(world, FIRE_AT, (reactor) =>
        Effect.gen(function* () {
          expect(yield* kinds(world)).toHaveLength(1);
          const resumed = (yield* Ref.get(world.commands))[0];
          // The continue hit the limit as well: a new limited turn, newer than our message.
          yield* Ref.set(world.shell, {
            ...baseShell,
            latestTurn: {
              ...baseShell.latestTurn,
              turnId: "turn-2",
              requestedAt: "2026-11-30T12:01:00.000Z",
              completedAt: "2026-11-30T12:02:00.000Z",
            },
          });
          yield* Ref.update(world.activities, (recorded) => [
            ...recorded,
            limitError("turn-2", { resetsAt: "2026-11-30T17:00:00.000Z" }),
          ]);
          yield* TestClock.setTime(Date.parse("2026-11-30T18:00:00.000Z"));
          yield* sessionEnds(world, reactor);
          yield* minutePasses(world, reactor);
          expect(yield* kinds(world)).toHaveLength(1);
          assert.strictEqual(resumed?.type, "thread.turn.start");

          // A new message from the user earns a new resume.
          yield* Ref.update(world.messages, (recorded) => [
            ...recorded,
            userMessage("m3", "2026-11-30T12:01:30.000Z"),
          ]);
          yield* Ref.set(world.shell, {
            ...baseShell,
            latestTurn: {
              ...baseShell.latestTurn,
              turnId: "turn-3",
              requestedAt: "2026-11-30T12:01:30.000Z",
              completedAt: "2026-11-30T12:03:00.000Z",
            },
          });
          yield* Ref.update(world.activities, (recorded) => [
            ...recorded,
            limitError("turn-3", { resetsAt: "2026-11-30T19:00:00.000Z" }),
          ]);
          yield* TestClock.setTime(Date.parse("2026-11-30T19:05:00.000Z"));
          yield* sessionEnds(world, reactor);
          expect(yield* kinds(world)).toHaveLength(2);
        }),
      );
    }),
  );

  it.effect("waits for the later of two full windows", () =>
    Effect.gen(function* () {
      const later = "2026-11-30T20:00:00.000Z";
      const world = yield* makeWorld({
        providers: [
          provider([
            { usedPercent: 100, resetsAt: RESET },
            { usedPercent: 100, resetsAt: later },
          ]),
        ],
      });
      const laterFireAt = Date.parse(later) + LIMIT_RESUME_GRACE_MS + OFFSET_MS;
      yield* withReactor(world, FIRE_AT + 1_000, (reactor) =>
        Effect.gen(function* () {
          expect(yield* kinds(world)).toEqual([]);
          yield* TestClock.setTime(laterFireAt - 1);
          yield* sessionEnds(world, reactor);
          expect(yield* kinds(world)).toEqual([]);
          yield* TestClock.setTime(laterFireAt);
          yield* Ref.set(world.providers, []);
          yield* sessionEnds(world, reactor);
          expect(yield* kinds(world)).toHaveLength(1);
        }),
      );
    }),
  );

  it.effect("does not send twice across a restart, however the first run ended", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      yield* withReactor(world, FIRE_AT, () => Effect.void);
      expect(yield* kinds(world)).toHaveLength(1);
      // A new reactor over the same persisted facts, started later still.
      yield* withReactor(world, FIRE_AT + 60_000, () => Effect.void);
      expect(yield* kinds(world)).toHaveLength(1);
    }),
  );

  describe("a restart after the resume was recorded", () => {
    const recorded = {
      kind: LIMIT_RESUME_ACTIVITY.resumed,
      turnId: TURN_ID,
      payload: { turnId: TURN_ID, resetsAt: RESET, messageId: "own" },
      createdAt: RESET,
    };

    it.effect("before the turn went out sends it once, as the recorded message", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld({ activities: [limitError(), recorded] });
        yield* withReactor(world, FIRE_AT + 60_000, () => Effect.void);
        expect(yield* kinds(world)).toEqual(["thread.turn.start"]);
        const [turn] = yield* Ref.get(world.commands);
        assert.strictEqual(turn?.type, "thread.turn.start");
        if (turn?.type === "thread.turn.start") {
          assert.strictEqual(turn.message.messageId, "own");
          assert.strictEqual(turn.commandId, `server:limit-resume-turn:${THREAD_ID}:${TURN_ID}`);
        }
        yield* withReactor(world, FIRE_AT + 120_000, () => Effect.void);
        expect(yield* kinds(world)).toEqual(["thread.turn.start"]);
      }),
    );

    it.effect("after the turn landed sends nothing", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld({
          activities: [limitError(), recorded],
          messages: [userMessage("m1"), userMessage("own", RESET)],
        });
        yield* withReactor(world, FIRE_AT + 60_000, () => Effect.void);
        expect(yield* kinds(world)).toEqual([]);
      }),
    );

    it.effect("stays quiet when the user replied in between", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld({
          activities: [limitError(), recorded],
          messages: [userMessage("m1"), userMessage("m2", "2026-11-30T09:30:00.000Z")],
        });
        yield* withReactor(world, FIRE_AT + 60_000, () => Effect.void);
        expect(yield* kinds(world)).toEqual([]);
      }),
    );

    it.effect("past the deadline records that it did not continue, and sends nothing", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld({ activities: [limitError(), recorded] });
        yield* withReactor(world, RESET_MS + LIMIT_RESUME_MAX_LATE_MS + 1, () => Effect.void);
        expect(yield* kinds(world)).toEqual([`activity:${LIMIT_RESUME_ACTIVITY.expired}`]);
        yield* withReactor(world, RESET_MS + 2 * LIMIT_RESUME_MAX_LATE_MS, () => Effect.void);
        expect(yield* kinds(world)).toEqual([`activity:${LIMIT_RESUME_ACTIVITY.expired}`]);
      }),
    );
  });

  it.effect("does not switch accounts for a turn whose resume deadline has passed", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld({
        settings: { switchAccountOnLimit: true },
        providers: [otherClaudeAccount],
      });
      yield* withReactor(world, RESET_MS + LIMIT_RESUME_MAX_LATE_MS + 1, (reactor) =>
        Effect.gen(function* () {
          yield* sessionEnds(world, reactor);
          expect(yield* kinds(world)).toEqual([`activity:${LIMIT_RESUME_ACTIVITY.expired}`]);
        }),
      );
    }),
  );

  it.effect("records once that a server up a day late did not continue, and sends nothing", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      yield* withReactor(world, RESET_MS + LIMIT_RESUME_MAX_LATE_MS + 1, (reactor) =>
        Effect.gen(function* () {
          expect(yield* kinds(world)).toEqual([`activity:${LIMIT_RESUME_ACTIVITY.expired}`]);
          yield* sessionEnds(world, reactor);
          yield* minutePasses(world, reactor);
          expect(yield* kinds(world)).toEqual([`activity:${LIMIT_RESUME_ACTIVITY.expired}`]);
        }),
      );
      yield* withReactor(world, RESET_MS + 2 * LIMIT_RESUME_MAX_LATE_MS, () => Effect.void);
      expect(yield* kinds(world)).toEqual([`activity:${LIMIT_RESUME_ACTIVITY.expired}`]);
    }),
  );
});
