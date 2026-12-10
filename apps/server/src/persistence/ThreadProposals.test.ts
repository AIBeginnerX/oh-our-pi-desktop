import {
  MessageId,
  THREAD_PROPOSAL_HOURLY_LIMIT_PER_SESSION,
  THREAD_PROPOSAL_PENDING_LIMIT_PER_SESSION,
  ThreadId,
  ThreadProposalId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { SqlitePersistenceMemory } from "./Layers/Sqlite.ts";
import { ThreadProposals, layer as proposalsLayer } from "./ThreadProposals.ts";

const threadId = ThreadId.make("proposal-thread");
const otherThreadId = ThreadId.make("other-thread");
const phone = "session-phone";
const tablet = "session-tablet";

const withProposals = <A, E>(effect: Effect.Effect<A, E, ThreadProposals | SqlClient.SqlClient>) =>
  effect.pipe(Effect.provide(proposalsLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory))));

let counter = 0;
const submit = (
  proposals: ThreadProposals["Service"],
  input?: { readonly sessionId?: string; readonly threadId?: ThreadId; readonly text?: string },
) =>
  proposals.submit({
    proposalId: ThreadProposalId.make(`proposal-${(counter += 1)}`),
    threadId: input?.threadId ?? threadId,
    text: input?.text ?? "please look at the failing test",
    sessionId: input?.sessionId ?? phone,
    label: "Kim's phone",
    pairedAt: "2026-01-01T00:00:00.000Z",
  });

const created = (result: Effect.Success<ReturnType<typeof submit>>) => {
  assert.strictEqual(result._tag, "created");
  if (result._tag !== "created") throw new Error("not created");
  return result.proposal;
};

it.effect("stores a pending proposal with the proposer's label, pairing time and text", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      const proposal = created(yield* submit(proposals, { text: "더 자세히 설명해줘" }));
      assert.strictEqual(proposal.status, "pending");
      assert.strictEqual(proposal.submittedByLabel, "Kim's phone");
      assert.strictEqual(proposal.submittedByPairedAt, "2026-01-01T00:00:00.000Z");
      assert.strictEqual(proposal.text, "더 자세히 설명해줘");
      const pending = yield* proposals.listPending;
      assert.deepStrictEqual(
        pending.map((entry) => entry.proposalId),
        [proposal.proposalId],
      );
    }),
  ),
);

it.effect("refuses a sixth waiting proposal for a session, but not for another session", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      for (let index = 0; index < THREAD_PROPOSAL_PENDING_LIMIT_PER_SESSION; index += 1) {
        created(yield* submit(proposals));
      }
      const refused = yield* submit(proposals);
      assert.deepStrictEqual(refused, { _tag: "limit", limit: "pending" });
      created(yield* submit(proposals, { sessionId: tablet }));
      assert.strictEqual((yield* proposals.listPending).length, 6);
    }),
  ),
);

it.effect("never lets concurrent submissions pass the waiting limit together", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      const results = yield* Effect.all(
        Array.from({ length: 12 }, () => submit(proposals)),
        { concurrency: "unbounded" },
      );
      assert.strictEqual(
        results.filter((result) => result._tag === "created").length,
        THREAD_PROPOSAL_PENDING_LIMIT_PER_SESSION,
      );
      assert.strictEqual(
        (yield* proposals.listPending).length,
        THREAD_PROPOSAL_PENDING_LIMIT_PER_SESSION,
      );
    }),
  ),
);

it.effect("counts withdrawn proposals toward the hourly limit and forgets them after an hour", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      for (let index = 0; index < THREAD_PROPOSAL_HOURLY_LIMIT_PER_SESSION; index += 1) {
        const proposal = created(yield* submit(proposals));
        const withdrawn = yield* proposals.withdraw({
          proposalId: proposal.proposalId,
          sessionId: phone,
        });
        assert.strictEqual(withdrawn._tag, "withdrawn");
      }
      assert.strictEqual((yield* proposals.listPending).length, 0);
      assert.deepStrictEqual(yield* submit(proposals), { _tag: "limit", limit: "rate" });
      // Another session is not affected.
      created(yield* submit(proposals, { sessionId: tablet }));

      yield* TestClock.adjust("61 minutes");
      created(yield* submit(proposals));
    }),
  ),
);

it.effect("lets only the proposing session withdraw, and only while pending", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      const proposal = created(yield* submit(proposals));
      assert.deepStrictEqual(
        yield* proposals.withdraw({ proposalId: proposal.proposalId, sessionId: tablet }),
        { _tag: "not-yours" },
      );
      assert.deepStrictEqual(
        yield* proposals.withdraw({
          proposalId: ThreadProposalId.make("missing"),
          sessionId: phone,
        }),
        { _tag: "not-found" },
      );
      assert.strictEqual(
        (yield* proposals.get(proposal.proposalId))
          .pipe(Option.map((row) => row.status))
          .pipe(Option.getOrUndefined),
        "pending",
      );
      const withdrawn = yield* proposals.withdraw({
        proposalId: proposal.proposalId,
        sessionId: phone,
      });
      assert.strictEqual(withdrawn._tag, "withdrawn");
      assert.deepStrictEqual(
        yield* proposals.withdraw({ proposalId: proposal.proposalId, sessionId: phone }),
        { _tag: "not-pending" },
      );
      // A claimed proposal can no longer be withdrawn.
      const claimed = created(yield* submit(proposals));
      assert.isTrue(yield* proposals.claim({ proposalId: claimed.proposalId, threadId }));
      assert.deepStrictEqual(
        yield* proposals.withdraw({ proposalId: claimed.proposalId, sessionId: phone }),
        { _tag: "not-pending" },
      );
    }),
  ),
);

it.effect("withdraws a session's waiting proposals and no one else's, announcing each", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      const mine = created(yield* submit(proposals));
      const mineToo = created(yield* submit(proposals));
      const accepting = created(yield* submit(proposals));
      const theirs = created(yield* submit(proposals, { sessionId: tablet }));
      assert.isTrue(yield* proposals.claim({ proposalId: accepting.proposalId, threadId }));
      const subscription = yield* proposals.subscribe;

      assert.strictEqual(yield* proposals.withdrawForSession(phone), 2);
      assert.strictEqual(yield* proposals.withdrawForSession(phone), 0);

      const statusOf = (id: ThreadProposalId) =>
        proposals.get(id).pipe(Effect.map((row) => Option.map(row, (r) => r.status)));
      assert.deepStrictEqual(yield* statusOf(mine.proposalId), Option.some("withdrawn"));
      assert.deepStrictEqual(yield* statusOf(mineToo.proposalId), Option.some("withdrawn"));
      // A proposal already being approved is left to finish, and another session's is untouched.
      assert.deepStrictEqual(yield* statusOf(accepting.proposalId), Option.some("accepting"));
      assert.deepStrictEqual(yield* statusOf(theirs.proposalId), Option.some("pending"));
      const announced = Array.from(
        yield* subscription.changes.pipe(Stream.take(2), Stream.runCollect),
      ).map((row) => [row.proposalId, row.status]);
      assert.deepStrictEqual(announced, [
        [mine.proposalId, "withdrawn"],
        [mineToo.proposalId, "withdrawn"],
      ]);
    }).pipe(Effect.scoped),
  ),
);

it.effect("refuses to withdraw or reject a proposal that is being approved", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      const proposal = created(yield* submit(proposals));
      assert.isTrue(yield* proposals.claim({ proposalId: proposal.proposalId, threadId }));
      assert.deepStrictEqual(
        yield* proposals.withdraw({ proposalId: proposal.proposalId, sessionId: phone }),
        { _tag: "not-pending" },
      );
      assert.isTrue(
        Option.isNone(
          yield* proposals.reject({
            proposalId: proposal.proposalId,
            threadId,
            resolvedBySessionId: "operator",
          }),
        ),
      );
      assert.strictEqual(
        Option.getOrUndefined(yield* proposals.get(proposal.proposalId))?.status,
        "accepting",
      );
    }),
  ),
);

it.effect("claims a proposal for exactly one of many concurrent callers", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      const proposal = created(yield* submit(proposals));
      const outcomes = yield* Effect.all(
        Array.from({ length: 16 }, () =>
          proposals.claim({ proposalId: proposal.proposalId, threadId }),
        ),
        { concurrency: "unbounded" },
      );
      assert.strictEqual(outcomes.filter(Boolean).length, 1);
      assert.strictEqual(
        Option.getOrUndefined(yield* proposals.get(proposal.proposalId))?.status,
        "accepting",
      );
      assert.isFalse(yield* proposals.claim({ proposalId: proposal.proposalId, threadId }));
    }),
  ),
);

it.effect("does not claim a proposal through another thread's id", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      const proposal = created(yield* submit(proposals));
      assert.isFalse(
        yield* proposals.claim({ proposalId: proposal.proposalId, threadId: otherThreadId }),
      );
      assert.isTrue(yield* proposals.claim({ proposalId: proposal.proposalId, threadId }));
    }),
  ),
);

it.effect("returns a reverted claim to pending and records the finished accept", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      const proposal = created(yield* submit(proposals));
      assert.isTrue(yield* proposals.claim({ proposalId: proposal.proposalId, threadId }));
      yield* proposals.revertClaim(proposal.proposalId);
      assert.strictEqual(
        Option.getOrUndefined(yield* proposals.get(proposal.proposalId))?.status,
        "pending",
      );

      assert.isTrue(yield* proposals.claim({ proposalId: proposal.proposalId, threadId }));
      yield* proposals.finishAccept({
        proposalId: proposal.proposalId,
        resolvedBySessionId: "session-owner",
        messageId: MessageId.make("proposal:message"),
      });
      const accepted = Option.getOrUndefined(yield* proposals.get(proposal.proposalId));
      assert.strictEqual(accepted?.status, "accepted");
      assert.strictEqual(accepted?.resolvedBySessionId, "session-owner");
      assert.strictEqual(accepted?.messageId, "proposal:message");
      assert.isString(accepted?.resolvedAt);
      // A finished proposal cannot be claimed, reverted or rejected again.
      assert.isFalse(yield* proposals.claim({ proposalId: proposal.proposalId, threadId }));
      yield* proposals.revertClaim(proposal.proposalId);
      assert.strictEqual(
        Option.getOrUndefined(yield* proposals.get(proposal.proposalId))?.status,
        "accepted",
      );
      assert.isTrue(
        Option.isNone(
          yield* proposals.reject({
            proposalId: proposal.proposalId,
            threadId,
            resolvedBySessionId: "session-owner",
          }),
        ),
      );
    }),
  ),
);

it.effect("rejects only a pending proposal of the named thread", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      const proposal = created(yield* submit(proposals));
      assert.isTrue(
        Option.isNone(
          yield* proposals.reject({
            proposalId: proposal.proposalId,
            threadId: otherThreadId,
            resolvedBySessionId: "session-owner",
          }),
        ),
      );
      const rejected = yield* proposals.reject({
        proposalId: proposal.proposalId,
        threadId,
        resolvedBySessionId: "session-owner",
      });
      assert.strictEqual(Option.getOrUndefined(rejected)?.status, "rejected");
      assert.strictEqual((yield* proposals.listPending).length, 0);
      assert.strictEqual((yield* proposals.listByThread(threadId)).length, 1);
      assert.strictEqual((yield* proposals.listByThread(otherThreadId)).length, 0);
    }),
  ),
);

it.effect("subscribes with the pending snapshot, then every change whatever its status", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      const first = created(yield* submit(proposals));
      const second = created(yield* submit(proposals));
      yield* proposals.withdraw({ proposalId: second.proposalId, sessionId: phone });

      const seen = yield* Effect.scoped(
        Effect.gen(function* () {
          const { snapshot, changes } = yield* proposals.subscribe;
          assert.deepStrictEqual(
            snapshot.map((entry) => entry.proposalId),
            [first.proposalId],
          );
          yield* proposals.claim({ proposalId: first.proposalId, threadId });
          yield* proposals.revertClaim(first.proposalId);
          return yield* changes.pipe(
            Stream.take(2),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk).map((entry) => entry.status)),
          );
        }),
      );
      assert.deepStrictEqual(seen, ["accepting", "pending"]);
    }),
  ),
);

it.effect(
  "creates the table only through the migration and never touches orchestration tables",
  () =>
    withProposals(
      Effect.gen(function* () {
        const proposals = yield* ThreadProposals;
        const sql = yield* SqlClient.SqlClient;
        const before = yield* sql<{ readonly count: number }>`
        SELECT (SELECT COUNT(*) FROM orchestration_events) AS count
      `;
        created(yield* submit(proposals, { text: "isolation-marker-7731" }));
        const after = yield* sql<{ readonly count: number }>`
        SELECT (SELECT COUNT(*) FROM orchestration_events) AS count
      `;
        assert.strictEqual(after[0]?.count, before[0]?.count);
        const marker = yield* sql<{ readonly count: number }>`
        SELECT (SELECT COUNT(*) FROM projection_thread_messages WHERE text LIKE '%isolation-marker-7731%')
             + (SELECT COUNT(*) FROM projection_thread_activities WHERE payload_json LIKE '%isolation-marker-7731%')
             + (SELECT COUNT(*) FROM orchestration_events WHERE payload_json LIKE '%isolation-marker-7731%') AS count
      `;
        assert.strictEqual(marker[0]?.count, 0);
      }),
    ),
);

const offer = (
  proposals: ThreadProposals["Service"],
  input?: { readonly exchangeId?: string; readonly replyN?: number },
) =>
  proposals.offerAssistant({
    threadId,
    exchangeId: input?.exchangeId ?? "exchange-1",
    accountKey: "connector:account",
    replyN: input?.replyN ?? 4,
    accountLabel: "Home assistant",
  });

it.effect(
  "migration 081 leaves earlier rows as device proposals and keeps one open card per exchange",
  () =>
    withProposals(
      Effect.gen(function* () {
        const proposals = yield* ThreadProposals;
        const sql = yield* SqlClient.SqlClient;
        const device = created(yield* submit(proposals));
        assert.strictEqual(device.source, "device");
        assert.isNull(device.exchangeId);
        const stored = yield* sql<{ readonly source: string }>`
        SELECT source FROM thread_proposals WHERE proposal_id = ${device.proposalId}
      `;
        assert.strictEqual(stored[0]?.source, "device");

        yield* offer(proposals);
        const insert = (id: string) => sql`
        INSERT INTO thread_proposals (
          proposal_id, thread_id, text, submitted_by_session_id, submitted_by_label,
          submitted_by_paired_at, submitted_at, status, source, exchange_id
        ) VALUES (
          ${id}, 'thread', '', ${`assistant:${id}`}, 'x', 'x', 'x', 'pending', 'assistant',
          'exchange-1'
        )
      `;
        assert.isTrue(Exit.isFailure(yield* Effect.exit(insert("second-open"))));
        const refused = yield* Effect.exit(sql`
        INSERT INTO thread_proposals (
          proposal_id, thread_id, text, submitted_by_session_id, submitted_by_label,
          submitted_by_paired_at, submitted_at, status, source
        ) VALUES ('bad', 'thread', '', 's', 'x', 'x', 'x', 'pending', 'other')
      `);
        assert.isTrue(Exit.isFailure(refused));
      }),
    ),
);

it.effect("keeps one card per exchange and moves it to the newer reply", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      const first = yield* offer(proposals, { replyN: 4 });
      assert.strictEqual(first._tag, "created");
      assert.strictEqual((yield* offer(proposals, { replyN: 4 }))._tag, "unchanged");
      const moved = yield* offer(proposals, { replyN: 6 });
      assert.strictEqual(moved._tag, "updated");
      const open = yield* proposals.openAssistant("exchange-1");
      assert.strictEqual(Option.getOrThrow(open).replyN, 6);
      assert.strictEqual(Option.getOrThrow(open).text, "");
      assert.strictEqual(Option.getOrThrow(open).submittedByLabel, "Home assistant");
      assert.strictEqual((yield* proposals.listPending).length, 1);
      // Another exchange has a card of its own.
      assert.strictEqual((yield* offer(proposals, { exchangeId: "exchange-2" }))._tag, "created");
    }),
  ),
);

it.effect("notifies subscribers of a card raised, moved and withdrawn", () =>
  withProposals(
    Effect.scoped(
      Effect.gen(function* () {
        const proposals = yield* ThreadProposals;
        const subscription = yield* proposals.subscribe;
        yield* offer(proposals, { replyN: 4 });
        yield* offer(proposals, { replyN: 5 });
        yield* proposals.withdrawAssistant("exchange-1");
        const seen = yield* subscription.changes.pipe(
          Stream.take(3),
          Stream.runCollect,
          Effect.map((rows) => rows.map((row) => `${row.status}:${row.replyN}`)),
        );
        assert.deepStrictEqual(seen, ["pending:4", "pending:5", "withdrawn:5"]);
      }),
    ),
  ),
);

it.effect("raises at most five cards for an exchange over its lifetime", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      for (let n = 1; n <= 5; n++) {
        assert.strictEqual((yield* offer(proposals, { replyN: n }))._tag, "created");
        const open = Option.getOrThrow(yield* proposals.openAssistant("exchange-1"));
        yield* proposals.reject({
          proposalId: open.proposalId,
          threadId,
          resolvedBySessionId: "operator",
        });
      }
      assert.strictEqual((yield* offer(proposals, { replyN: 6 }))._tag, "limit");
      assert.isTrue(Option.isNone(yield* proposals.openAssistant("exchange-1")));
    }),
  ),
);

it.effect("leaves an assistant card alone for every session-keyed operation", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      const device = created(yield* submit(proposals));
      yield* offer(proposals);
      const card = Option.getOrThrow(yield* proposals.openAssistant("exchange-1"));
      assert.strictEqual(card.submittedBySessionId, "assistant:exchange-1");

      // A session cannot withdraw it, even a session that would match the stand-in id.
      for (const sessionId of [phone, card.submittedBySessionId]) {
        const result = yield* proposals.withdraw({ proposalId: card.proposalId, sessionId });
        assert.strictEqual(result._tag, "not-found");
      }
      // Withdrawing a session's proposals never reaches it either.
      assert.strictEqual(yield* proposals.withdrawForSession(card.submittedBySessionId), 0);
      assert.strictEqual(yield* proposals.withdrawForSession(phone), 1);
      assert.strictEqual(
        Option.getOrThrow(yield* proposals.get(device.proposalId)).status,
        "withdrawn",
      );
      assert.strictEqual(
        Option.getOrThrow(yield* proposals.get(card.proposalId)).status,
        "pending",
      );
      assert.strictEqual((yield* proposals.listOpenAssistant).length, 1);
      // The exchange-keyed withdrawal does.
      assert.isTrue(Option.isSome(yield* proposals.withdrawAssistant("exchange-1")));
      assert.isTrue(Option.isNone(yield* proposals.withdrawAssistant("exchange-1")));
    }),
  ),
);

it.effect("does not withdraw a card that is being approved, and does not move it", () =>
  withProposals(
    Effect.gen(function* () {
      const proposals = yield* ThreadProposals;
      yield* offer(proposals);
      const card = Option.getOrThrow(yield* proposals.openAssistant("exchange-1"));
      assert.isTrue(yield* proposals.claim({ proposalId: card.proposalId, threadId }));
      assert.isTrue(Option.isNone(yield* proposals.withdrawAssistant("exchange-1")));
      assert.strictEqual((yield* offer(proposals, { replyN: 9 }))._tag, "unchanged");
      assert.strictEqual(Option.getOrThrow(yield* proposals.openAssistant("exchange-1")).replyN, 4);
    }),
  ),
);
