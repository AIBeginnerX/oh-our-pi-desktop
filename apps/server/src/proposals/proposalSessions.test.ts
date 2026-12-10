import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId, ThreadProposalId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as ThreadProposals from "../persistence/ThreadProposals.ts";
import { watchRevokedSessions, withdrawProposalsOfDeadSessions } from "./proposalSessions.ts";

const sessionStoreLayer = SessionStore.layer.pipe(
  Layer.provide(SqlitePersistenceMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("proposal-sessions-test")),
    }),
  ),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-proposal-sessions-test-" })),
);

const testLayer = Layer.mergeAll(
  sessionStoreLayer,
  ThreadProposals.layer.pipe(Layer.provide(SqlitePersistenceMemory)),
  TestClock.layer(),
).pipe(Layer.provideMerge(NodeServices.layer));

const threadId = ThreadId.make("proposal-sessions-thread");
let counter = 0;
const propose = (proposals: ThreadProposals.ThreadProposals["Service"], sessionId: string) =>
  proposals
    .submit({
      proposalId: ThreadProposalId.make(`proposal-sessions-${(counter += 1)}`),
      threadId,
      text: "please look",
      sessionId,
      label: "Kitchen iPad",
      pairedAt: "2026-01-01T00:00:00.000Z",
    })
    .pipe(
      Effect.flatMap((result) =>
        result._tag === "created" ? Effect.succeed(result.proposal) : Effect.die("not created"),
      ),
    );
const statusOf = (proposals: ThreadProposals.ThreadProposals["Service"], id: ThreadProposalId) =>
  proposals
    .get(id)
    .pipe(Effect.map((row) => Option.getOrUndefined(Option.map(row, (r) => r.status))));

it.effect("withdraws a revoked session's waiting proposals the moment it is revoked", () =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const proposals = yield* ThreadProposals.ThreadProposals;
    const device = yield* sessions.issue({ method: "bearer-access-token", subject: "device-a" });
    const other = yield* sessions.issue({ method: "bearer-access-token", subject: "device-b" });
    const mine = yield* propose(proposals, device.sessionId);
    const theirs = yield* propose(proposals, other.sessionId);

    const watcher = yield* Effect.forkChild(watchRevokedSessions);
    // Let the watcher subscribe before the revocation is announced.
    yield* Effect.yieldNow;
    yield* Effect.yieldNow;
    const subscription = yield* proposals.subscribe;
    assert.isTrue(yield* sessions.revoke(device.sessionId));
    const changed = yield* subscription.changes.pipe(Stream.take(1), Stream.runCollect);
    assert.deepStrictEqual(
      Array.from(changed).map((row) => [row.proposalId, row.status]),
      [[mine.proposalId, "withdrawn"]],
    );
    assert.strictEqual(yield* statusOf(proposals, theirs.proposalId), "pending");
    yield* Fiber.interrupt(watcher);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("withdraws the proposals of revoked and expired sessions found at startup", () =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const proposals = yield* ThreadProposals.ThreadProposals;
    const revoked = yield* sessions.issue({ method: "bearer-access-token", subject: "a" });
    const expiring = yield* sessions.issue({
      method: "bearer-access-token",
      subject: "b",
      ttl: Duration.seconds(5),
    });
    const alive = yield* sessions.issue({ method: "bearer-access-token", subject: "c" });
    const ghost = "session-the-store-never-heard-of";
    const proposalsBy = yield* Effect.forEach(
      [revoked.sessionId, expiring.sessionId, alive.sessionId, ghost],
      (sessionId) => propose(proposals, sessionId),
    );
    yield* sessions.revoke(revoked.sessionId);
    yield* TestClock.adjust(Duration.seconds(6));

    yield* withdrawProposalsOfDeadSessions;

    assert.deepStrictEqual(
      yield* Effect.forEach(proposalsBy, (proposal) => statusOf(proposals, proposal.proposalId)),
      ["withdrawn", "withdrawn", "pending", "withdrawn"],
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("leaves an assistant card alone: its stand-in session id is not a dead session", () =>
  Effect.gen(function* () {
    const proposals = yield* ThreadProposals.ThreadProposals;
    yield* proposals.offerAssistant({
      threadId,
      exchangeId: "exchange-sessions",
      accountKey: "connector:account",
      replyN: 3,
      accountLabel: "Home assistant",
    });
    const device = yield* propose(proposals, "session-the-store-never-heard-of");

    yield* withdrawProposalsOfDeadSessions;

    assert.strictEqual(yield* statusOf(proposals, device.proposalId), "withdrawn");
    const card = Option.getOrThrow(yield* proposals.openAssistant("exchange-sessions"));
    assert.strictEqual(card.status, "pending");
  }).pipe(Effect.provide(testLayer)),
);
