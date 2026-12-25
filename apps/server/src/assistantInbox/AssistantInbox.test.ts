import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationThread,
  type OrchestrationThreadShell,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { decideOrchestrationCommand } from "../orchestration/decider.ts";
import { createEmptyReadModel } from "../orchestration/projector.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ASSISTANT_WAKE_MESSAGE_PREFIX } from "./wakeIdentity.ts";
import { OrchestrationEventStoreLive } from "../persistence/Layers/OrchestrationEventStore.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../persistence/Layers/OrchestrationCommandReceipts.ts";
import eventsMigration from "../persistence/Migrations/001_OrchestrationEvents.ts";
import receiptsMigration from "../persistence/Migrations/002_OrchestrationCommandReceipts.ts";
import { OrchestrationCommandReceiptRepository } from "../persistence/Services/OrchestrationCommandReceipts.ts";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import { ProjectionTurnRepository } from "../persistence/Services/ProjectionTurns.ts";
import type { ProviderInstance } from "../provider/ProviderDriver.ts";
import { ProviderInstanceRegistry } from "../provider/Services/ProviderInstanceRegistry.ts";
import inboxMigration from "../persistence/Migrations/077_AssistantInbox.ts";
import roomMigration from "../persistence/Migrations/078_AssistantRoom.ts";
import proposalsMigration from "../persistence/Migrations/080_ThreadProposals.ts";
import proposalSourcesMigration from "../persistence/Migrations/081_ThreadProposalSources.ts";
import { make as makeThreadProposals, ThreadProposals } from "../persistence/ThreadProposals.ts";
const migration = inboxMigration.pipe(
  Effect.andThen(roomMigration),
  Effect.andThen(proposalsMigration),
  Effect.andThen(proposalSourcesMigration),
);
import { AssistantInbox, make } from "./AssistantInbox.ts";
import { type Connector, inboxError, type Runner } from "./Connector.ts";
import type { LedgerEntry } from "./Ledger.ts";
import { makeRepository } from "./Repository.ts";
import { make as makeWakeReactor } from "./WakeReactor.ts";

const connector: Connector = {
  id: "test",
  label: "Test",
  command: ["/unused"],
  cwd: "/",
  autoWake: true,
};
const account = { id: "account", label: "Account", generation: 1, loggedIn: true };
const accountKey = "test:account";
const threadId = "thread";
const tick = TestClock.adjust("4 seconds");

function fakeConnector() {
  const entries: LedgerEntry[] = [];
  const fake = {
    entries,
    sends: 0,
    answers: 0,
    polls: 0,
    describes: 0,
    views: 0,
    onDisconnect: Effect.void,
    rejectSecret: false,
    loginSucceeds: false,
    outcome: "accepted" as "accepted" | "rejected" | "unknown",
    pollError: undefined as ReturnType<typeof inboxError> | undefined,
    sendError: undefined as ReturnType<typeof inboxError> | undefined,
    add(row: Omit<LedgerEntry, "n" | "generation"> & { generation?: number }) {
      const n = entries.length + 1;
      entries.push({ generation: 1, ...row, n });
      return n;
    },
  };
  const run: Runner = (_connector, request) =>
    Effect.suspend((): ReturnType<Runner> => {
      switch (request.command) {
        case "describe":
          fake.describes++;
          return Effect.succeed({ protocol: 1 });
        case "accounts":
          return Effect.succeed({ accounts: [account], defaultAccount: null });
        case "status":
          return Effect.succeed({ loggedIn: true, pending: null, head: entries.length });
        case "view":
          fake.views++;
          return Effect.succeed({
            head: entries.length,
            cards: entries.filter(({ kind }) => kind === "card"),
          });
        case "logout":
          return fake.onDisconnect.pipe(Effect.as({ loggedIn: false }));
        case "account-remove":
          return fake.onDisconnect.pipe(
            Effect.as({ removed: request.account, purged: request.purge }),
          );
        case "login-finish":
          return fake.loginSucceeds
            ? Effect.succeed({ loggedIn: true, generation: account.generation })
            : Effect.fail(inboxError(request.code));
        case "poll":
          fake.polls++;
          return fake.pollError
            ? Effect.fail(fake.pollError)
            : Effect.succeed({ head: entries.length });
        case "read": {
          const page = entries.slice(request.after, request.after + request.limit);
          return Effect.succeed({
            head: entries.length,
            entries: page,
            more: request.after + page.length < entries.length,
          });
        }
        case "send":
        case "answer": {
          if (fake.sendError) return Effect.fail(fake.sendError);
          if (request.command === "send") fake.sends++;
          else {
            fake.answers++;
            if (fake.rejectSecret && "text" in request) return Effect.die(new Error(request.text));
          }
          const sentN = fake.add({
            kind: "sent",
            ...(request.command === "answer" && "text" in request
              ? { answerTo: request.cardN, text: request.text }
              : {}),
          });
          fake.add({ kind: "send_result", sentN, result: fake.outcome });
          return Effect.succeed({ result: fake.outcome, sentN });
        }
        default:
          return Effect.fail(inboxError("unexpected_test_command"));
      }
    });
  return { fake, run };
}

const setup = Effect.gen(function* () {
  yield* migration;
  const { fake, run } = fakeConnector();
  return { fake, inbox: yield* make([connector], run), repo: yield* makeRepository };
});

it.effect(
  "preflights old ledger history, waits for quiet, delivers replies and releases the slot",
  () =>
    Effect.gen(function* () {
      const { fake, inbox, repo } = yield* setup;
      fake.add({ kind: "reply", text: "previous exchange" });
      const sent = yield* inbox.send({ threadId, text: "request" });
      assert.equal(sent.status, "waiting");
      assert.equal((yield* repo.cursor(accountKey))?.consumed_n, 1);
      const input = { threadId, exchangeId: sent.exchangeId };
      const wait = yield* inbox.check({ ...input, waitSeconds: 45 }).pipe(Effect.forkScoped);
      fake.add({ kind: "progress", text: "working" });
      const replyN = fake.add({ kind: "reply", text: "new reply" });
      fake.add({ kind: "phase", state: "quiet" });
      yield* tick;
      const result = yield* Fiber.join(wait);
      assert.equal(result.status, "replied");
      assert.deepEqual(
        result.replies.map(({ text }) => text),
        ["working", "new reply"],
      );
      assert.equal((yield* repo.load(sent.exchangeId))?.delivered_n, replyN);
      assert.equal((yield* inbox.check(input)).status, "done");
      assert.equal((yield* inbox.send({ threadId, text: "next" })).status, "waiting");
      assert.equal(fake.describes, 1);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("frees rejected sends and holds unknown sends until the matching confirmation", () =>
  Effect.gen(function* () {
    const { fake, inbox, repo } = yield* setup;
    fake.outcome = "rejected";
    assert.equal((yield* inbox.send({ threadId, text: "reject" })).status, "failed");
    fake.outcome = "unknown";
    const sent = yield* inbox.send({ threadId, text: "unknown" });
    assert.equal(sent.status, "send_unknown");
    assert.propertyVal(
      yield* Effect.flip(inbox.send({ threadId, text: "busy" })),
      "code",
      "account_busy",
    );
    yield* tick;
    const row = yield* repo.load(sent.exchangeId);
    assert.equal(row?.status, "send_unknown");
    assert.isNumber(row?.sent_n);
    fake.add({ kind: "send_result", sentN: row!.sent_n!, result: "accepted", confirmed: true });
    yield* tick;
    assert.equal((yield* inbox.check({ threadId, exchangeId: sent.exchangeId })).status, "waiting");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "authorizes check and cancel by thread, and the agent-facing inbox never answers a card",
  () =>
    Effect.gen(function* () {
      const { fake, inbox, repo } = yield* setup;
      const { exchangeId } = yield* inbox.send({ threadId, text: "request" });
      const input = { threadId, exchangeId };
      const choice = fake.add({
        kind: "card",
        card_kind: "choice",
        options: ["one", "two"],
        state: null,
      });
      const confirmation = fake.add({
        kind: "card",
        card_kind: "confirmation",
        options: ["yes"],
        state: "pending",
      });
      const otp = fake.add({ kind: "card", card_kind: "otp", options: ["yes"], state: "pending" });
      const login = fake.add({
        kind: "card",
        card_kind: "login",
        options: ["yes"],
        state: "pending",
      });
      yield* tick;
      const wrong = { ...input, threadId: "elsewhere" };
      assert.propertyVal(yield* Effect.flip(inbox.check(wrong)), "code", "exchange_not_found");
      assert.propertyVal(yield* Effect.flip(inbox.cancel(wrong)), "code", "exchange_not_found");
      const result = yield* inbox.check(input);
      assert.equal(result.status, "needs_input");
      assert.deepEqual(
        result.cards.map(({ n }) => n),
        [choice, confirmation, otp, login],
      );
      assert.notProperty(inbox, "answer");
      assert.equal(fake.answers, 0);
      const answer = yield* inbox.panelAnswer({ accountKey, cardN: choice, choice: 2 });
      assert.equal(answer.result, "accepted");
      assert.equal(fake.answers, 1);
      assert.isTrue((yield* repo.ownSends(exchangeId)).has(answer.sentN!));
      for (const cardN of [choice, confirmation, otp, login])
        fake.add({ kind: "card_state", cardN, state: "closed" });
      yield* tick;
      assert.equal((yield* inbox.check(input)).status, "waiting");
      assert.deepEqual(yield* inbox.cancel(input), {
        status: "cancelled",
        message: "The assistant may already be working.",
      });
      const polls = fake.polls;
      yield* tick;
      assert.equal(fake.polls, polls);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("ignores other generations and releases a quiet mixed exchange after delivery", () =>
  Effect.gen(function* () {
    const { fake, inbox, repo } = yield* setup;
    const { exchangeId } = yield* inbox.send({ threadId, text: "request" });
    const input = { threadId, exchangeId };
    fake.add({ generation: 2, kind: "sent" });
    fake.add({ generation: 2, kind: "reply", text: "unrelated" });
    fake.add({ generation: 2, kind: "phase", state: "quiet" });
    yield* tick;
    assert.deepEqual(yield* inbox.check(input), {
      status: "waiting",
      cards: [],
      replies: [],
      more: false,
    });
    fake.add({ kind: "sent" });
    fake.add({ kind: "reply", text: "tracked" });
    fake.add({ kind: "phase", state: "quiet" });
    yield* tick;
    const result = yield* inbox.check(input);
    assert.equal(result.status, "mixed");
    assert.equal((yield* repo.load(exchangeId))?.status, "done");
    assert.deepEqual(
      result.replies.map(({ text }) => text),
      ["tracked"],
    );
    assert.equal((yield* repo.cursor(accountKey))?.consumed_n, fake.entries.length);
    assert.equal((yield* inbox.send({ threadId, text: "next request" })).status, "waiting");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("allows only one concurrent reservation and sends only once", () =>
  Effect.gen(function* () {
    const { fake, inbox, repo } = yield* setup;
    const results = yield* Effect.forEach(
      ["one", "two"],
      (threadId) => Effect.result(inbox.send({ threadId, text: threadId })),
      { concurrency: "unbounded" },
    );
    assert.equal(results.filter((result) => result._tag === "Success").length, 1);
    assert.equal(fake.sends, 1);
    const reservations = yield* Effect.forEach(
      ["one", "two"],
      (id) => repo.reserve({ id, accountKey: "test:other", generation: 1, threadId: id }),
      { concurrency: "unbounded" },
    );
    assert.equal(reservations.filter(Boolean).length, 1);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("resumes waiting from the committed cursor on restart", () =>
  Effect.gen(function* () {
    yield* migration;
    const { fake, run } = fakeConnector();
    const repo = yield* makeRepository;
    const exchangeId = yield* Effect.scoped(
      Effect.gen(function* () {
        const inbox = yield* make([connector], run);
        const result = yield* inbox.send({ threadId, text: "request" });
        fake.add({ kind: "reply", text: "before restart" });
        yield* tick;
        assert.equal((yield* repo.cursor(accountKey))?.consumed_n, 3);
        return result.exchangeId;
      }),
    );
    fake.add({ kind: "phase", state: "quiet" });
    const restarted = yield* make([connector], run);
    yield* tick;
    const result = yield* restarted.check({ threadId, exchangeId });
    assert.equal(result.status, "replied");
    assert.deepEqual(
      result.replies.map(({ text }) => text),
      ["before restart"],
    );
    assert.equal((yield* repo.cursor(accountKey))?.consumed_n, 4);
    assert.equal(fake.sends, 1);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

for (const interrupted of ["before preflight", "without a sent row", "with a sent row"] as const) {
  it.effect(`releases an interrupted send ${interrupted} without resending`, () =>
    Effect.gen(function* () {
      yield* migration;
      const { fake, run } = fakeConnector();
      const repo = yield* makeRepository;
      const exchangeId = "interrupted";
      const reserved = yield* repo.reserve({ id: exchangeId, accountKey, generation: 1, threadId });
      const base = fake.add({ kind: "sent" });
      if (interrupted !== "before preflight") {
        yield* repo.update({ ...reserved!, base_n: base });
        yield* repo.advance(accountKey, 1, base);
      }
      if (interrupted === "with a sent row") fake.add({ kind: "sent" });

      const inbox = yield* make([connector], run);
      yield* tick;
      if (interrupted === "with a sent row") {
        assert.equal((yield* repo.load(exchangeId))?.status, "mixed");
        fake.add({ kind: "reply", text: "recovered reply" });
        fake.add({ kind: "phase", state: "quiet" });
        yield* tick;
      }

      assert.isUndefined(yield* repo.loadActive(accountKey));
      const result = yield* inbox.check({ threadId, exchangeId });
      if (interrupted === "with a sent row") {
        assert.equal(result.status, "done");
        assert.deepEqual(
          result.replies.map(({ text }) => text),
          ["recovered reply"],
        );
      } else {
        assert.equal(result.status, "failed");
        assert.equal(result.accountError, "send_interrupted");
      }
      assert.equal(fake.sends, 0);
      assert.equal((yield* inbox.send({ threadId, text: "next request" })).status, "waiting");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
}

it.effect("backs off retryable errors and pauses on a non-retryable error until check", () =>
  Effect.gen(function* () {
    const { fake, inbox, repo } = yield* setup;
    const { exchangeId } = yield* inbox.send({ threadId, text: "request" });
    fake.pollError = inboxError("rate_limited", true);
    yield* tick;
    assert.equal((yield* repo.load(exchangeId))?.error, "rate_limited");
    const polls = fake.polls;
    yield* tick;
    assert.equal(fake.polls, polls);
    fake.pollError = inboxError("login_required");
    yield* tick;
    assert.equal((yield* repo.load(exchangeId))?.error, "login_required");
    yield* TestClock.adjust("1 minute");
    assert.equal(fake.polls, polls + 1);
    fake.pollError = undefined;
    fake.add({ kind: "reply", text: "resumed" });
    const result = yield* inbox.check({ threadId, exchangeId });
    assert.isUndefined(result.accountError);
    assert.equal(result.replies[0]?.text, "resumed");
    yield* tick;
    assert.equal(fake.polls, polls + 3);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("backs off and resumes polling after a database error", () =>
  Effect.gen(function* () {
    const { fake, inbox, repo } = yield* setup;
    const { exchangeId } = yield* inbox.send({ threadId, text: "request" });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TRIGGER fail_exchange_update BEFORE UPDATE ON assistant_exchange
      BEGIN SELECT RAISE(ABORT, 'test write failure'); END
    `;
    const replyN = fake.add({ kind: "reply", text: "persisted on retry" });
    fake.add({ kind: "phase", state: "quiet" });
    yield* tick;
    assert.equal((yield* repo.load(exchangeId))?.status, "waiting");
    assert.equal((yield* repo.cursor(accountKey))?.consumed_n, 0);
    const polls = fake.polls;

    yield* sql`DROP TRIGGER fail_exchange_update`;
    yield* tick;
    assert.equal(fake.polls, polls);
    yield* tick;
    assert.equal(fake.polls, polls + 1);
    assert.equal((yield* repo.load(exchangeId))?.last_reply_n, replyN);
    assert.equal((yield* repo.load(exchangeId))?.status, "replied");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("delivers a bounded reply page and releases the slot only after the continuation", () =>
  Effect.gen(function* () {
    const { fake, inbox, repo } = yield* setup;
    const { exchangeId } = yield* inbox.send({ threadId, text: "request" });
    const text = "x".repeat(180_000);
    const firstN = fake.add({ kind: "reply", text });
    const secondN = fake.add({ kind: "reply", text });
    fake.add({ kind: "phase", state: "quiet" });
    yield* tick;
    const first = yield* inbox.check({ threadId, exchangeId });
    assert.equal(first.status, "replied");
    assert.isTrue(first.more);
    assert.equal(first.nextAfter, firstN);
    assert.equal((yield* repo.load(exchangeId))?.delivered_n, firstN);
    assert.equal((yield* repo.load(exchangeId))?.status, "replied");
    const next = yield* inbox.check({ threadId, exchangeId, afterN: firstN });
    assert.equal(next.replies[0]?.n, secondN);
    assert.isFalse(next.more);
    assert.equal((yield* repo.load(exchangeId))?.status, "done");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

const wakeThreadId = ThreadId.make(threadId);
const wakeTurnId = TurnId.make("existing-turn");
const now = "2026-10-29T00:00:00.000Z";
const idleSession = {
  threadId: wakeThreadId,
  status: "idle",
  activeTurnId: null,
  providerName: "codex",
  runtimeMode: "approval-required",
  lastError: null,
  updatedAt: now,
} as const satisfies OrchestrationThread["session"];
const idleEvent = {
  sequence: 1,
  eventId: EventId.make("idle"),
  aggregateId: wakeThreadId,
  aggregateKind: "thread",
  commandId: null,
  causationEventId: null,
  correlationId: null,
  occurredAt: now,
  metadata: {},
  type: "thread.session-set",
  payload: { threadId: wakeThreadId, session: idleSession },
} as const satisfies OrchestrationEvent;
const runningSession = { ...idleSession, status: "running", activeTurnId: wakeTurnId } as const;
// Instance ids are the user's own; only the driver kind says which agent runs the thread.
const wakeDriverKinds: Readonly<Record<string, string>> = {
  codex: "codex",
  "claude-personal": "claudeAgent",
  "glm-personal": "zcode",
  "mm-personal": "minimax",
};
const wakeTestLayer = Layer.mergeAll(
  NodeServices.layer,
  OrchestrationEventStoreLive,
  OrchestrationCommandReceiptRepositoryLive,
).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })));
const wakeSetup = Effect.fnUntraced(function* (autoWake = true, baseN = 0) {
  yield* TestClock.setTime(Date.parse(now));
  yield* migration;
  yield* eventsMigration;
  yield* receiptsMigration;
  const store = yield* OrchestrationEventStore;
  const receipts = yield* OrchestrationCommandReceiptRepository;
  const { fake, run } = fakeConnector();
  for (let n = 0; n < baseN; n++) fake.add({ kind: "remote_seen" });
  const inbox = yield* make([{ ...connector, autoWake }], run);
  const repo = yield* makeRepository;
  const proposals = yield* makeThreadProposals;
  const { exchangeId } = yield* inbox.send({ threadId, text: "request" });
  let thread: OrchestrationThread = {
    id: wakeThreadId,
    projectId: ProjectId.make("project"),
    title: "Personal",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    runtimeMode: "approval-required",
    interactionMode: "plan",
    branch: null,
    worktreePath: null,
    pullRequests: [],
    latestTurn: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    session: idleSession,
    activities: [],
    messages: [],
    proposedPlans: [],
    checkpoints: [],
  };
  let race = false;
  const commands: Extract<OrchestrationCommand, { type: "thread.turn.start" }>[] = [];
  const dispatch = Effect.fnUntraced(function* (command: OrchestrationCommand) {
    assert(command.type === "thread.turn.start");
    commands.push(command);
    assert.equal(
      (yield* repo.load(exchangeId).pipe(Effect.orDie))?.wake_message_id,
      command.message.messageId,
    );
    const decision = yield* decideOrchestrationCommand({
      command,
      readModel: {
        ...createEmptyReadModel(now),
        threads: [race ? { ...thread, session: runningSession } : thread],
      },
    }).pipe(
      Effect.catchTag(["PlatformError", "OrchestrationThreadSettleBlockedError"], Effect.die),
      Effect.provide(NodeServices.layer),
    );
    let sequence = 0;
    for (const event of Array.isArray(decision) ? decision : [decision]) {
      const persisted = yield* store.append(event).pipe(Effect.orDie);
      sequence = persisted.sequence;
    }
    return { sequence };
  });
  const makeReactor = makeWakeReactor.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(AssistantInbox, inbox),
        Layer.succeed(ThreadProposals, proposals),
        Layer.succeed(OrchestrationCommandReceiptRepository, receipts),
        Layer.mock(ProjectionSnapshotQuery)({
          getThreadShellById: () =>
            Effect.sync(() =>
              thread.deletedAt !== null
                ? Option.none()
                : Option.some({
                    ...thread,
                    latestUserMessageAt: null,
                    hasPendingApprovals: false,
                    hasPendingUserInput: false,
                    hasActionableProposedPlan: false,
                  } satisfies OrchestrationThreadShell),
            ),
          getThreadDetailSnapshot: () =>
            Effect.sync(() =>
              Option.some({
                thread,
                snapshotSequence: 0,
                page: { beforeCursor: null, hasMore: false, snapshotSequence: 0 },
              }),
            ),
        }),
        Layer.mock(ProjectionTurnRepository)({
          getPendingTurnStartByThreadId: () => Effect.succeedNone,
        }),
        Layer.mock(ProviderInstanceRegistry)({
          getInstance: (id) =>
            Effect.sync(() => {
              const kind = wakeDriverKinds[id];
              return kind === undefined
                ? undefined
                : ({ driverKind: ProviderDriverKind.make(kind) } as ProviderInstance);
            }),
        }),
        Layer.mock(OrchestrationEngineService)({ dispatch }),
      ),
    ),
  );
  const reactor = yield* makeReactor;
  const load = repo.load(exchangeId).pipe(
    Effect.map((value) => {
      assert.isDefined(value);
      return value;
    }),
  );
  const reply = Effect.fnUntraced(function* () {
    const position = fake.add({ kind: "reply", text: "untrusted external reply" });
    fake.add({ kind: "phase", state: "quiet" });
    yield* tick;
    return position;
  });
  return {
    exchangeId,
    inbox,
    repo,
    proposals,
    cards: proposals
      .listByThread(wakeThreadId)
      .pipe(Effect.map((rows) => rows.filter((row) => row.source === "assistant"))),
    reactor,
    makeReactor,
    dispatch,
    commands,
    load,
    reply,
    fake,
    transition: (patch: Partial<OrchestrationThread>) => {
      thread = { ...thread, ...patch };
    },
    race: (value: boolean) => {
      race = value;
    },
    sweep: reactor.sweep.pipe(Effect.andThen(reactor.drain)),
    change: load.pipe(Effect.flatMap(reactor.processChange), Effect.andThen(reactor.drain)),
    idle: reactor.processEvent(idleEvent).pipe(Effect.andThen(reactor.drain)),
  };
});

it.effect("wakes once per reply position with fixed text and check closes the exchange", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    const first = yield* h.reply();
    yield* h.change;
    yield* h.change;
    assert.equal((yield* h.load).woken_n, first);
    assert.equal(h.commands.length, 1);
    const second = yield* h.reply();
    yield* h.change;
    yield* h.idle;
    assert.equal((yield* h.load).woken_n, second);
    assert.equal(h.commands.length, 2);
    for (const command of h.commands) {
      assert.include(command.message.text, h.exchangeId);
      assert.include(command.message.text, "assistant_check");
      assert.notInclude(command.message.text, "untrusted external reply");
      assert.equal(command.interactionMode, "plan");
      assert.equal(command.runtimeMode, "approval-required");
    }
    assert.equal((yield* h.inbox.check({ threadId, exchangeId: h.exchangeId })).status, "replied");
    assert.equal((yield* h.load).status, "done");
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("closes a woken exchange after checking from the last reply read while waiting", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup(true, 71);
    const input = { threadId, exchangeId: h.exchangeId };
    assert.include(yield* h.load, { base_n: 71, sent_n: 72 });

    h.fake.add({ kind: "progress", text: "working" });
    h.fake.add({ kind: "reply", text: "first reply" });
    yield* tick;
    const first = yield* h.inbox.check(input);
    assert.equal(first.status, "waiting");
    assert.deepEqual(
      first.replies.map(({ n }) => n),
      [74, 75],
    );
    for (let i = 0; i < 3; i++) {
      const check = yield* h.inbox.check({ ...input, afterN: 75 });
      assert.equal(check.status, "waiting");
      assert.isEmpty(check.replies);
    }

    assert.equal(yield* h.reply(), 76);
    yield* h.change;
    assert.equal(h.commands.length, 1);
    assert.include(yield* h.load, { status: "replied", woken_n: 76 });
    const last = yield* h.inbox.check({ ...input, afterN: 75 });
    assert.deepEqual(
      last.replies.map(({ n }) => n),
      [76],
    );
    assert.include(yield* h.load, { status: "done", delivered_n: 76 });
    assert.equal((yield* h.inbox.send({ threadId, text: "next request" })).status, "waiting");
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("publishes done without waking when quiet follows replies read while waiting", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    const replyN = h.fake.add({ kind: "reply", text: "already read" });
    yield* tick;
    const result = yield* h.inbox.check({ threadId, exchangeId: h.exchangeId });
    assert.equal(result.status, "waiting");
    assert.deepEqual(
      result.replies.map(({ n }) => n),
      [replyN],
    );

    const changes = yield* h.inbox.subscribeChanges;
    h.fake.add({ kind: "phase", state: "quiet" });
    yield* tick;
    assert.include(yield* h.load, { status: "done", delivered_n: replyN });
    const event = yield* Stream.runHead(changes);
    assert.equal(Option.getOrUndefined(event)?.status, "done");
    yield* h.change;
    yield* h.sweep;
    assert.isEmpty(h.commands);
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("defers while running and wakes on the completion session event", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.transition({ session: runningSession });
    yield* h.reply();
    yield* h.change;
    assert.equal(h.commands.length, 0);
    h.transition({ session: idleSession });
    yield* h.idle;
    assert.equal(h.commands.length, 1);
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("retries serialized busy rejection with a new attempt only on an idle event", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.race(true);
    const position = yield* h.reply();
    yield* h.change;
    assert.equal((yield* h.load).woken_n, 0);
    assert.equal((yield* h.load).wake_attempt, 1);
    assert.isNull((yield* h.load).wake_message_id);
    h.race(false);
    yield* h.change;
    assert.equal(h.commands.length, 1);
    yield* h.idle;
    assert.deepEqual(
      h.commands.map(({ message }) => message.messageId),
      [`server:assistant:wake:${h.exchangeId}:1`, `server:assistant:wake:${h.exchangeId}:2`],
    );
    assert.equal((yield* h.load).woken_n, position);
  }).pipe(Effect.provide(wakeTestLayer)),
);

for (const key of ["archivedAt", "deletedAt"] as const) {
  it.effect(`orphans the exchange when ${key} is set`, () =>
    Effect.gen(function* () {
      const h = yield* wakeSetup();
      yield* h.reply();
      h.transition({ [key]: now });
      yield* h.sweep;
      h.transition({ [key]: null });
      yield* h.idle;
      assert.equal((yield* h.load).status, "orphaned");
      assert.equal(h.commands.length, 0);
    }).pipe(Effect.provide(wakeTestLayer)),
  );
}

it.effect("does not wake connectors with autoWake disabled", () =>
  Effect.gen(function* () {
    const disabled = yield* wakeSetup(false);
    yield* disabled.reply();
    yield* disabled.sweep;
    assert.equal(disabled.commands.length, 0);
    assert.equal((yield* disabled.load).status, "replied");
  }).pipe(Effect.provide(wakeTestLayer)),
);
for (const runtimeMode of ["auto-accept-edits", "auto", "full-access"] as const) {
  it.effect(`does not wake a ${runtimeMode} thread and keeps the reply visible`, () =>
    Effect.gen(function* () {
      const h = yield* wakeSetup();
      h.transition({ runtimeMode });
      yield* h.reply();
      yield* h.change;
      yield* h.idle;
      yield* h.sweep;
      assert.equal(h.commands.length, 0);
      const row = yield* h.load;
      assert.equal(row.status, "replied");
      assert.equal(row.wake_attempt, 0);
      assert.equal(row.woken_n, 0);
      assert.isNull(row.wake_message_id);
      // Back in approval-required mode, the unwoken reply is still woken once.
      h.transition({ runtimeMode: "approval-required" });
      yield* h.sweep;
      assert.equal(h.commands.length, 1);
    }).pipe(Effect.provide(wakeTestLayer)),
  );
}

it.effect("refuses a wake command that is not for an approval-required thread", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    const position = yield* h.reply();
    h.transition({ runtimeMode: "full-access" });
    const messageId = MessageId.make(`server:assistant:wake:${h.exchangeId}:1`);
    yield* h.repo.recordWakeAttempt(h.exchangeId, 1, messageId, position);
    const failure = yield* Effect.flip(
      h.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make(`server:assistant:wake-command:${messageId}`),
        threadId: wakeThreadId,
        message: { messageId, role: "user", text: "wake", attachments: [] },
        runtimeMode: "full-access",
        interactionMode: "plan",
        createdAt: now,
      }),
    );
    assert.equal(failure._tag, "OrchestrationCommandInvariantError");
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("does not wake mixed exchanges", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.fake.add({ kind: "sent" });
    yield* h.reply();
    yield* h.change;
    assert.equal((yield* h.load).status, "mixed");
    assert.equal(h.commands.length, 0);
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("reconciles a committed start after restart with a recorded attempt and no receipt", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    const position = yield* h.reply();
    const messageId = MessageId.make(`server:assistant:wake:${h.exchangeId}:1`);
    const commandId = CommandId.make(`server:assistant:wake-command:${messageId}`);
    yield* h.repo.recordWakeAttempt(h.exchangeId, 1, messageId, position);
    yield* h.dispatch({
      type: "thread.turn.start",
      commandId,
      threadId: wakeThreadId,
      message: { messageId, role: "user", text: "Assistant wake notice", attachments: [] },
      runtimeMode: "approval-required",
      interactionMode: "plan",
      createdAt: now,
    });
    assert.equal((yield* h.load).woken_n, 0);
    const restarted = yield* h.makeReactor;
    yield* restarted.sweep;
    yield* restarted.drain;
    assert.equal(h.commands.length, 1);
    assert.equal((yield* h.load).woken_n, position);
  }).pipe(Effect.provide(wakeTestLayer)),
);

const encodeTestData = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const panelTestLayer = NodeSqliteClient.layer({ filename: ":memory:" });

it.effect("preserves connector timestamps in the inbox timeline", () =>
  Effect.gen(function* () {
    const { fake, inbox } = yield* setup;
    const observedAt = 1_795_000_100;
    const reply = { kind: "reply" as const, text: "hello", observedAt };
    fake.add(reply);
    const snapshot = yield* inbox.subscribe({ accountKey }).pipe(Stream.take(1), Stream.runCollect);
    assert.deepInclude(snapshot[0]?.entries[0], { observedAt });
  }).pipe(Effect.provide(panelTestLayer)),
);

it.effect("streams the latest page, ordered deltas, and no empty ticks", () =>
  Effect.gen(function* () {
    const { fake, inbox } = yield* setup;
    for (let n = 1; n <= 130; n++) fake.add({ kind: "reply", text: String(n) });
    const output = yield* Queue.unbounded<import("@t3tools/contracts").AssistantInboxUpdate>();
    const subscriber = yield* inbox.subscribe({ accountKey }).pipe(
      Stream.runForEach((update) => Queue.offer(output, update)),
      Effect.forkScoped,
    );
    const snapshot = yield* Queue.take(output);
    assert.equal(snapshot.type, "snapshot");
    assert.lengthOf(snapshot.entries, 120);
    assert.equal(snapshot.olderBefore, 11);
    assert.equal(snapshot.nextAfter, 130);
    const older = yield* Stream.runCollect(inbox.subscribe({ accountKey, beforeN: 11 }));
    assert.deepEqual(
      older[0]?.entries.map(({ n }) => n),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    );
    const views = fake.views;
    yield* tick;
    assert.equal(fake.views, views + 1);
    assert.equal(yield* Queue.size(output), 0);
    fake.add({ kind: "progress", text: "next" });
    const cardN = fake.add({ kind: "card", card_kind: "verification", text: "Enter code" });
    yield* tick;
    const delta = yield* Queue.take(output);
    assert.equal(delta.type, "delta");
    assert.deepEqual(
      delta.entries.map(({ n }) => n),
      [131, 132],
    );
    assert.deepEqual(
      delta.cards.map(({ n }) => n),
      [cardN],
    );
    yield* Fiber.interrupt(subscriber);
    yield* tick;
    assert.equal(fake.views, views + 2);
  }).pipe(Effect.provide(panelTestLayer)),
);

it.effect("records panel sends on the active exchange without reserving one", () =>
  Effect.gen(function* () {
    const { inbox, repo, fake } = yield* setup;
    yield* inbox.panelSend({ accountKey, text: "from the panel" });
    assert.isUndefined(yield* repo.loadActive(accountKey));
    const { exchangeId } = yield* inbox.send({ threadId, text: "delegate" });
    const result = yield* inbox.panelSend({ accountKey, text: "follow up" });
    assert.isTrue((yield* repo.ownSends(exchangeId)).has(result.sentN!));
    fake.add({ kind: "reply", text: "done" });
    fake.add({ kind: "phase", state: "quiet" });
    yield* tick;
    assert.equal((yield* repo.load(exchangeId))?.status, "replied");
  }).pipe(Effect.provide(panelTestLayer)),
);

it.effect("reports a panel send as unknown once the connector has run", () =>
  Effect.gen(function* () {
    const { inbox, fake } = yield* setup;
    fake.sendError = inboxError("connector_timeout", true, true);
    assert.equal((yield* inbox.panelSend({ accountKey, text: "book it" })).result, "unknown");
    fake.sendError = inboxError("login_required");
    const refused = yield* Effect.flip(inbox.panelSend({ accountKey, text: "book it" }));
    assert.equal(refused._tag === "AssistantInboxError" && refused.code, "login_required");
  }).pipe(Effect.provide(panelTestLayer)),
);

it.effect("permits human text answers and strips secret-bearing failures, logs and storage", () => {
  const marker = NodeCrypto.randomUUID();
  const logs: string[] = [];
  return Effect.gen(function* () {
    const { inbox, fake } = yield* setup;
    const cardN = fake.add({ kind: "card", card_kind: "verification" });
    const text = Redacted.make(marker);
    assert.equal((yield* inbox.panelAnswer({ accountKey, cardN, text })).result, "accepted");
    assert.equal(fake.answers, 1);
    const snapshot = yield* Stream.runHead(inbox.subscribe({ accountKey }));
    fake.rejectSecret = true;
    const answerFailure = yield* Effect.flip(inbox.panelAnswer({ accountKey, cardN, text }));
    const loginFailure = yield* Effect.flip(
      inbox.accountLoginFinish({ accountKey, method: "phone", code: text }),
    );
    assert.propertyVal(answerFailure, "code", "answer_failed");
    assert.propertyVal(loginFailure, "code", "login_finish_failed");
    const sql = yield* SqlClient.SqlClient;
    const stored = [
      yield* sql`SELECT * FROM assistant_exchange`,
      yield* sql`SELECT * FROM assistant_own_send`,
      yield* sql`SELECT * FROM assistant_account_cursor`,
    ];
    const encoded = yield* encodeTestData({
      answerFailure,
      loginFailure,
      snapshot,
      stored,
      logs,
    });
    assert.notInclude(encoded, marker);
  }).pipe(
    Effect.provide([
      panelTestLayer,
      Logger.layer([
        Logger.make(({ message }) => {
          logs.push(String(message));
        }),
      ]),
    ]),
  );
});

it.effect("cancels the active exchange only after login succeeds", () =>
  Effect.gen(function* () {
    const { fake, inbox, repo } = yield* setup;
    const { exchangeId } = yield* inbox.send({ threadId, text: "delegate" });
    const input = { accountKey, method: "phone" as const, code: Redacted.make("test-code") };
    const before = yield* repo.load(exchangeId);
    const failure = yield* Effect.flip(inbox.accountLoginFinish(input));
    assert.propertyVal(failure, "code", "login_finish_failed");
    assert.deepEqual(yield* repo.loadActive(accountKey), before);

    fake.loginSucceeds = true;
    yield* inbox.accountLoginFinish(input);
    assert.equal((yield* repo.load(exchangeId))?.status, "cancelled");
  }).pipe(Effect.provide(panelTestLayer)),
);

it.effect("cancels the active exchange before invoking logout or remove", () =>
  Effect.gen(function* () {
    const { fake, inbox, repo } = yield* setup;
    for (const disconnect of [
      () => inbox.accountLogout(accountKey),
      () => inbox.accountRemove({ accountKey, purge: true }),
    ]) {
      const { exchangeId } = yield* inbox.send({ threadId, text: "delegate" });
      fake.onDisconnect = repo.load(exchangeId).pipe(
        Effect.tap((row) => Effect.sync(() => assert.equal(row?.status, "cancelled"))),
        Effect.asVoid,
        Effect.orDie,
      );
      yield* disconnect();
      assert.isUndefined(yield* repo.loadActive(accountKey));
    }
    assert.isUndefined(yield* repo.cursor(accountKey));
  }).pipe(Effect.provide(panelTestLayer)),
);

// A final reply for a thread that cannot be woken automatically waits as a card on that thread.
for (const runtimeMode of ["auto", "full-access"] as const) {
  it.effect(`raises one card, and no turn, for a final reply to a ${runtimeMode} thread`, () =>
    Effect.gen(function* () {
      const h = yield* wakeSetup();
      h.transition({ runtimeMode });
      const replyN = yield* h.reply();
      yield* h.change;
      yield* h.change;
      yield* h.idle;
      assert.equal(h.commands.length, 0);
      const cards = yield* h.cards;
      assert.equal(cards.length, 1);
      assert.include(cards[0], {
        status: "pending",
        source: "assistant",
        threadId: wakeThreadId,
        exchangeId: h.exchangeId,
        accountKey,
        replyN,
        // The assistant's words are never stored on the card.
        text: "",
        submittedByLabel: "Account",
      });
      // Nothing was settled: the reply is still unread and not woken.
      assert.include(yield* h.load, { status: "replied", woken_n: 0, wake_attempt: 0 });
    }).pipe(Effect.provide(wakeTestLayer)),
  );
}

it.effect("wakes an approval-required thread on its own and raises no card", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    yield* h.reply();
    yield* h.change;
    assert.equal(h.commands.length, 1);
    assert.equal((yield* h.cards).length, 0);
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("wakes an approval-required Claude thread on its own", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.transition({
      modelSelection: { instanceId: ProviderInstanceId.make("claude-personal"), model: "test" },
    });
    yield* h.reply();
    yield* h.change;
    assert.equal(h.commands.length, 1);
    assert.equal((yield* h.cards).length, 0);
  }).pipe(Effect.provide(wakeTestLayer)),
);

// These agents run tools without asking even in approval-required mode; "removed" has no instance.
for (const instanceId of ["glm-personal", "mm-personal", "removed"]) {
  it.effect(`raises a card instead of waking an approval-required ${instanceId} thread`, () =>
    Effect.gen(function* () {
      const h = yield* wakeSetup();
      h.transition({
        modelSelection: { instanceId: ProviderInstanceId.make(instanceId), model: "test" },
      });
      yield* h.reply();
      yield* h.change;
      yield* h.idle;
      yield* h.sweep;
      assert.equal(h.commands.length, 0);
      assert.equal((yield* h.cards).length, 1);
      assert.include(yield* h.load, { status: "replied", woken_n: 0, wake_attempt: 0 });
    }).pipe(Effect.provide(wakeTestLayer)),
  );
}

it.effect("raises a card for an approval-required thread when the account does not auto-wake", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup(false);
    yield* h.reply();
    yield* h.change;
    assert.equal(h.commands.length, 0);
    assert.equal((yield* h.cards).length, 1);
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("raises no card for progress or a question to the person", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.transition({ runtimeMode: "full-access" });
    h.fake.add({ kind: "progress", text: "working" });
    yield* tick;
    yield* h.change;
    assert.equal((yield* h.load).status, "waiting");
    assert.equal((yield* h.cards).length, 0);

    h.fake.add({ kind: "card", card_kind: "choice", options: ["one", "two"], state: null });
    h.fake.add({ kind: "reply", text: "pick one" });
    yield* tick;
    yield* h.change;
    assert.equal((yield* h.load).status, "needs_input");
    assert.equal((yield* h.cards).length, 0);
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("raises no card for a crew member's thread", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.transition({ runtimeMode: "full-access", parentThreadId: ThreadId.make("lead") });
    yield* h.reply();
    yield* h.change;
    assert.equal((yield* h.cards).length, 0);
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("moves the open card to a newer reply instead of raising a second one", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.transition({ runtimeMode: "full-access" });
    const first = yield* h.reply();
    yield* h.change;
    const second = yield* h.reply();
    yield* h.change;
    const cards = yield* h.cards;
    assert.equal(cards.length, 1);
    assert.equal(cards[0]?.replyN, second);
    assert.notEqual(first, second);
  }).pipe(Effect.provide(wakeTestLayer)),
);

const cardStatuses = <E>(h: {
  readonly cards: Effect.Effect<ReadonlyArray<{ status: string }>, E>;
}) => h.cards.pipe(Effect.map((rows) => rows.map((row) => row.status)));

it.effect("withdraws the card once the agent has read the reply", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.transition({ runtimeMode: "full-access" });
    yield* h.reply();
    yield* h.change;
    assert.deepEqual(yield* cardStatuses(h), ["pending"]);
    yield* h.inbox.check({ threadId, exchangeId: h.exchangeId });
    yield* h.change;
    assert.deepEqual(yield* cardStatuses(h), ["withdrawn"]);
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("withdraws the card when the exchange is cancelled", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.transition({ runtimeMode: "full-access" });
    yield* h.reply();
    yield* h.change;
    yield* h.inbox.cancel({ threadId, exchangeId: h.exchangeId });
    yield* h.change;
    assert.deepEqual(yield* cardStatuses(h), ["withdrawn"]);
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("withdraws the card when the thread is archived", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.transition({ runtimeMode: "full-access" });
    yield* h.reply();
    yield* h.change;
    h.transition({ archivedAt: now });
    yield* h.sweep;
    assert.equal((yield* h.load).status, "orphaned");
    assert.deepEqual(yield* cardStatuses(h), ["withdrawn"]);
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("withdraws a card whose exchange ended while the server was down", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.transition({ runtimeMode: "full-access" });
    yield* h.reply();
    yield* h.change;
    yield* h.inbox.cancel({ threadId, exchangeId: h.exchangeId });
    // No reactor saw the change.
    assert.deepEqual(
      (yield* h.cards).map((row) => row.status),
      ["pending"],
    );
    yield* h.reactor.reconcileCards;
    assert.deepEqual(
      (yield* h.cards).map((row) => row.status),
      ["withdrawn"],
    );
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("withdraws the card before the automatic wake-up, which then runs once", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.transition({ runtimeMode: "full-access" });
    const replyN = yield* h.reply();
    yield* h.change;
    assert.equal((yield* h.cards).length, 1);
    h.transition({ runtimeMode: "approval-required" });
    yield* h.change;
    yield* h.idle;
    assert.equal(h.commands.length, 1);
    assert.deepEqual(
      (yield* h.cards).map((row) => row.status),
      ["withdrawn"],
    );
    assert.equal((yield* h.load).woken_n, replyN);
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("raises at most five cards for one exchange, even as each is declined", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.transition({ runtimeMode: "full-access" });
    for (let i = 0; i < 7; i++) {
      const replyN = yield* h.reply();
      yield* h.change;
      const open = yield* h.proposals.openAssistant(h.exchangeId);
      if (Option.isSome(open)) {
        yield* h.proposals.reject({
          proposalId: open.value.proposalId,
          threadId: wakeThreadId,
          resolvedBySessionId: "session",
        });
        yield* h.repo.settleWake(h.exchangeId, replyN);
      }
    }
    assert.equal((yield* h.cards).length, 5);
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect("does not raise a card again for a reply that was declined, but does for a new one", () =>
  Effect.gen(function* () {
    const h = yield* wakeSetup();
    h.transition({ runtimeMode: "full-access" });
    const replyN = yield* h.reply();
    yield* h.change;
    const [card] = yield* h.cards;
    yield* h.proposals.reject({
      proposalId: card!.proposalId,
      threadId: wakeThreadId,
      resolvedBySessionId: "session",
    });
    yield* h.repo.settleWake(h.exchangeId, replyN);
    yield* h.change;
    yield* h.sweep;
    assert.equal((yield* h.cards).length, 1);
    yield* h.reply();
    yield* h.change;
    assert.deepEqual(
      (yield* h.cards).map((row) => row.status),
      ["rejected", "pending"],
    );
  }).pipe(Effect.provide(wakeTestLayer)),
);

it.effect(
  "reads a wake turn only up to the approved reply, leaving later replies to a new card",
  () =>
    Effect.gen(function* () {
      const h = yield* wakeSetup();
      h.transition({ runtimeMode: "full-access" });
      const first = yield* h.reply();
      yield* h.change;
      // A person approved the card for the first reply: its wake attempt is recorded and settled.
      const messageId = `${ASSISTANT_WAKE_MESSAGE_PREFIX}${h.exchangeId}:1`;
      yield* h.repo.recordWakeAttempt(h.exchangeId, 1, messageId, first);
      yield* h.repo.settleWake(h.exchangeId, first);
      // A second reply arrives before the woken agent calls assistant_check.
      const second = yield* h.reply();
      const result = yield* h.inbox.check({
        threadId,
        exchangeId: h.exchangeId,
        waitSeconds: 0,
        replyCap: first,
      });
      assert.deepEqual(
        result.replies.map((row) => row.n),
        [first],
      );
      assert.isTrue(result.more);
      const row = yield* h.load;
      assert.include(row, { delivered_n: first, status: "replied", last_reply_n: second });
      yield* h.change;
      const open = yield* h.proposals.openAssistant(h.exchangeId);
      assert.isTrue(Option.isSome(open));
      assert.equal(Option.isSome(open) ? open.value.replyN : undefined, second);
      // An uncapped check still reads everything.
      const all = yield* h.inbox.check({ threadId, exchangeId: h.exchangeId });
      assert.deepEqual(
        all.replies.map((reply) => reply.n),
        [first, second],
      );
    }).pipe(Effect.provide(wakeTestLayer)),
);
