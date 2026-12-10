import {
  MessageId,
  THREAD_PROPOSAL_HOURLY_LIMIT_PER_SESSION,
  THREAD_PROPOSAL_PENDING_LIMIT_PER_SESSION,
  ThreadId,
  ThreadProposalId,
  type ThreadProposalStatus,
} from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as SqlError from "effect/unstable/sql/SqlError";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { PersistenceSqlError } from "./Errors.ts";

/**
 * ThreadProposals - message text proposed by "view and suggest" devices, kept outside every
 * orchestration table. Approving one dispatches an ordinary turn-start command; nothing in this
 * module writes an event, activity, message or projection row, so the text reaches no agent
 * context before then.
 *
 * `claim` is the single guard that makes a proposal start at most one turn: only one caller can
 * move a row from `pending` to `accepting`.
 *
 * A row's `source` is `device` (text from a paired device) or `assistant` (the personal assistant
 * replied to a thread that is not woken automatically). An assistant row stores none of the
 * assistant's text; it names the inbox exchange and reply the card is about. Everything keyed by
 * a session (`withdraw`, `withdrawForSession`) only ever touches `device` rows.
 *
 * @module ThreadProposals
 */

export type ThreadProposalSource = "device" | "assistant";

/** The most assistant proposals one exchange may ever raise, whatever became of the earlier ones. */
export const ASSISTANT_PROPOSAL_LIMIT_PER_EXCHANGE = 5;

/** Stands in for the submitting session of an assistant row; no real session id has this form. */
export const assistantSubmitter = (exchangeId: string) => `assistant:${exchangeId}`;

export interface ThreadProposalRecord {
  readonly proposalId: ThreadProposalId;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly submittedBySessionId: string;
  readonly submittedByLabel: string;
  readonly submittedByPairedAt: string;
  readonly submittedAt: string;
  readonly status: ThreadProposalStatus;
  readonly resolvedBySessionId: string | null;
  readonly resolvedAt: string | null;
  readonly messageId: MessageId | null;
  readonly source: ThreadProposalSource;
  readonly exchangeId: string | null;
  readonly accountKey: string | null;
  readonly replyN: number | null;
}

export type ThreadProposalOfferResult =
  | { readonly _tag: "created"; readonly proposal: ThreadProposalRecord }
  | { readonly _tag: "updated"; readonly proposal: ThreadProposalRecord }
  | { readonly _tag: "unchanged" }
  | { readonly _tag: "limit" };

export type ThreadProposalSubmitResult =
  | { readonly _tag: "created"; readonly proposal: ThreadProposalRecord }
  | { readonly _tag: "limit"; readonly limit: "pending" | "rate" };

export type ThreadProposalWithdrawResult =
  | { readonly _tag: "withdrawn"; readonly proposal: ThreadProposalRecord }
  | { readonly _tag: "not-found" }
  | { readonly _tag: "not-yours" }
  | { readonly _tag: "not-pending" };

export interface ThreadProposalSubscription {
  readonly snapshot: ReadonlyArray<ThreadProposalRecord>;
  /** Every proposal changed after `snapshot` was read, whatever its new status. */
  readonly changes: Stream.Stream<ThreadProposalRecord>;
}

export class ThreadProposals extends Context.Service<
  ThreadProposals,
  {
    /**
     * Stores a new pending proposal unless the session already has the maximum waiting or has
     * proposed the maximum number of times in the last hour. The check and the insert share one
     * transaction, so concurrent submissions cannot pass together.
     */
    readonly submit: (input: {
      readonly proposalId: ThreadProposalId;
      readonly threadId: ThreadId;
      readonly text: string;
      readonly sessionId: string;
      readonly label: string;
      readonly pairedAt: string;
    }) => Effect.Effect<ThreadProposalSubmitResult, PersistenceSqlError>;
    /**
     * Raises the card for an assistant reply, or moves the open card of that exchange to the newer
     * reply number. An exchange never has two open cards, and raises at most
     * `ASSISTANT_PROPOSAL_LIMIT_PER_EXCHANGE` over its lifetime. The label names the account.
     */
    readonly offerAssistant: (input: {
      readonly threadId: ThreadId;
      readonly exchangeId: string;
      readonly accountKey: string;
      readonly replyN: number;
      readonly accountLabel: string;
    }) => Effect.Effect<ThreadProposalOfferResult, PersistenceSqlError>;
    /** Withdraws the pending card of an exchange. A card being approved is left to finish. */
    readonly withdrawAssistant: (
      exchangeId: string,
    ) => Effect.Effect<Option.Option<ThreadProposalRecord>, PersistenceSqlError>;
    /** The pending or accepting card of an exchange, if any. */
    readonly openAssistant: (
      exchangeId: string,
    ) => Effect.Effect<Option.Option<ThreadProposalRecord>, PersistenceSqlError>;
    /** Every assistant card still pending or accepting. */
    readonly listOpenAssistant: Effect.Effect<
      ReadonlyArray<ThreadProposalRecord>,
      PersistenceSqlError
    >;
    /** Withdraws a pending device proposal, only for the session that proposed it. */
    readonly withdraw: (input: {
      readonly proposalId: ThreadProposalId;
      readonly sessionId: string;
    }) => Effect.Effect<ThreadProposalWithdrawResult, PersistenceSqlError>;
    /**
     * Withdraws every pending proposal of a session that can no longer propose, because it was
     * revoked or expired. Proposals being approved are left to finish. Returns how many.
     */
    readonly withdrawForSession: (sessionId: string) => Effect.Effect<number, PersistenceSqlError>;
    readonly get: (
      proposalId: ThreadProposalId,
    ) => Effect.Effect<Option.Option<ThreadProposalRecord>, PersistenceSqlError>;
    /**
     * Moves a proposal from `pending` to `accepting` for this thread. True for exactly one
     * caller; every other caller, concurrent or later, gets false.
     */
    readonly claim: (input: {
      readonly proposalId: ThreadProposalId;
      readonly threadId: ThreadId;
    }) => Effect.Effect<boolean, PersistenceSqlError>;
    readonly finishAccept: (input: {
      readonly proposalId: ThreadProposalId;
      readonly resolvedBySessionId: string | null;
      readonly messageId: MessageId;
    }) => Effect.Effect<void, PersistenceSqlError>;
    readonly revertClaim: (
      proposalId: ThreadProposalId,
    ) => Effect.Effect<void, PersistenceSqlError>;
    /** Rejects a pending proposal of this thread. False when it was not pending. */
    readonly reject: (input: {
      readonly proposalId: ThreadProposalId;
      readonly threadId: ThreadId;
      readonly resolvedBySessionId: string;
    }) => Effect.Effect<Option.Option<ThreadProposalRecord>, PersistenceSqlError>;
    readonly listPending: Effect.Effect<ReadonlyArray<ThreadProposalRecord>, PersistenceSqlError>;
    readonly listByThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<ThreadProposalRecord>, PersistenceSqlError>;
    readonly listAccepting: Effect.Effect<ReadonlyArray<ThreadProposalRecord>, PersistenceSqlError>;
    /** Subscribes before reading, so no change between the read and the stream is lost. */
    readonly subscribe: Effect.Effect<ThreadProposalSubscription, PersistenceSqlError, Scope.Scope>;
  }
>()("t3/persistence/ThreadProposals") {}

interface ThreadProposalRow {
  readonly proposal_id: string;
  readonly thread_id: string;
  readonly text: string;
  readonly submitted_by_session_id: string;
  readonly submitted_by_label: string;
  readonly submitted_by_paired_at: string;
  readonly submitted_at: string;
  readonly status: ThreadProposalStatus;
  readonly resolved_by_session_id: string | null;
  readonly resolved_at: string | null;
  readonly message_id: string | null;
  readonly source: ThreadProposalSource;
  readonly exchange_id: string | null;
  readonly account_key: string | null;
  readonly reply_n: number | null;
}

const toRecord = (row: ThreadProposalRow): ThreadProposalRecord => ({
  proposalId: ThreadProposalId.make(row.proposal_id),
  threadId: ThreadId.make(row.thread_id),
  text: row.text,
  submittedBySessionId: row.submitted_by_session_id,
  submittedByLabel: row.submitted_by_label,
  submittedByPairedAt: row.submitted_by_paired_at,
  submittedAt: row.submitted_at,
  status: row.status,
  resolvedBySessionId: row.resolved_by_session_id,
  resolvedAt: row.resolved_at,
  messageId: row.message_id === null ? null : MessageId.make(row.message_id),
  source: row.source,
  exchangeId: row.exchange_id,
  accountKey: row.account_key,
  replyN: row.reply_n,
});

const sqlError = (operation: string) => (cause: unknown) =>
  new PersistenceSqlError({ operation: `ThreadProposals.${operation}`, cause });

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.unbounded<ThreadProposalRecord>();

  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const publish = (record: ThreadProposalRecord) => PubSub.publish(changes, record);

  const readById = (proposalId: ThreadProposalId) =>
    sql<ThreadProposalRow>`
      SELECT * FROM thread_proposals WHERE proposal_id = ${proposalId}
    `;

  const submit: ThreadProposals["Service"]["submit"] = (input) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const submittedAt = DateTime.formatIso(now);
      const windowStart = DateTime.formatIso(DateTime.subtract(now, { hours: 1 }));
      const result = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const [pending] = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM thread_proposals
              WHERE submitted_by_session_id = ${input.sessionId}
                AND status IN ('pending', 'accepting')
            `;
            if ((pending?.count ?? 0) >= THREAD_PROPOSAL_PENDING_LIMIT_PER_SESSION) {
              return { _tag: "limit", limit: "pending" } as const;
            }
            const [recent] = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM thread_proposals
              WHERE submitted_by_session_id = ${input.sessionId}
                AND submitted_at > ${windowStart}
            `;
            if ((recent?.count ?? 0) >= THREAD_PROPOSAL_HOURLY_LIMIT_PER_SESSION) {
              return { _tag: "limit", limit: "rate" } as const;
            }
            const [row] = yield* sql<ThreadProposalRow>`
              INSERT INTO thread_proposals (
                proposal_id, thread_id, text, submitted_by_session_id, submitted_by_label,
                submitted_by_paired_at, submitted_at, status
              )
              VALUES (
                ${input.proposalId}, ${input.threadId}, ${input.text}, ${input.sessionId},
                ${input.label}, ${input.pairedAt}, ${submittedAt}, 'pending'
              )
              RETURNING *
            `;
            if (row === undefined) return yield* Effect.die("Missing inserted thread proposal");
            return { _tag: "created", proposal: toRecord(row) } as const;
          }),
        )
        .pipe(Effect.mapError(sqlError("submit")));
      if (result._tag === "created") yield* publish(result.proposal);
      return result satisfies ThreadProposalSubmitResult;
    });

  const withdraw: ThreadProposals["Service"]["withdraw"] = (input) =>
    Effect.gen(function* () {
      const resolvedAt = yield* nowIso;
      const existing = yield* readById(input.proposalId).pipe(
        Effect.mapError(sqlError("withdraw")),
      );
      const row = existing[0];
      // An assistant card is not the proposing session's to withdraw, and is not disclosed to it.
      if (row === undefined || row.source !== "device") return { _tag: "not-found" } as const;
      if (row.submitted_by_session_id !== input.sessionId) return { _tag: "not-yours" } as const;
      const updated = yield* sql<ThreadProposalRow>`
        UPDATE thread_proposals
        SET status = 'withdrawn', resolved_by_session_id = ${input.sessionId},
            resolved_at = ${resolvedAt}
        WHERE proposal_id = ${input.proposalId}
          AND submitted_by_session_id = ${input.sessionId}
          AND status = 'pending'
        RETURNING *
      `.pipe(Effect.mapError(sqlError("withdraw")));
      const withdrawn = updated[0];
      if (withdrawn === undefined) return { _tag: "not-pending" } as const;
      const proposal = toRecord(withdrawn);
      yield* publish(proposal);
      return { _tag: "withdrawn", proposal } as const;
    });

  const withdrawForSession: ThreadProposals["Service"]["withdrawForSession"] = (sessionId) =>
    Effect.gen(function* () {
      const resolvedAt = yield* nowIso;
      const rows = yield* sql<ThreadProposalRow>`
        UPDATE thread_proposals
        SET status = 'withdrawn', resolved_by_session_id = NULL, resolved_at = ${resolvedAt}
        WHERE submitted_by_session_id = ${sessionId} AND status = 'pending'
          AND source = 'device'
        RETURNING *
      `.pipe(Effect.mapError(sqlError("withdrawForSession")));
      yield* Effect.forEach(rows, (row) => publish(toRecord(row)), { discard: true });
      return rows.length;
    });

  const get: ThreadProposals["Service"]["get"] = (proposalId) =>
    readById(proposalId).pipe(
      Effect.map((rows) => Option.fromNullishOr(rows[0]).pipe(Option.map(toRecord))),
      Effect.mapError(sqlError("get")),
    );

  const claim: ThreadProposals["Service"]["claim"] = (input) =>
    sql<ThreadProposalRow>`
      UPDATE thread_proposals
      SET status = 'accepting'
      WHERE proposal_id = ${input.proposalId}
        AND thread_id = ${input.threadId}
        AND status = 'pending'
      RETURNING *
    `.pipe(
      Effect.mapError(sqlError("claim")),
      Effect.flatMap((rows) => {
        const claimed = rows[0];
        return claimed === undefined
          ? Effect.succeed(false)
          : publish(toRecord(claimed)).pipe(Effect.as(true));
      }),
    );

  const finishAccept: ThreadProposals["Service"]["finishAccept"] = (input) =>
    Effect.gen(function* () {
      const resolvedAt = yield* nowIso;
      const rows = yield* sql<ThreadProposalRow>`
        UPDATE thread_proposals
        SET status = 'accepted', resolved_by_session_id = ${input.resolvedBySessionId},
            resolved_at = ${resolvedAt}, message_id = ${input.messageId}
        WHERE proposal_id = ${input.proposalId} AND status = 'accepting'
        RETURNING *
      `.pipe(Effect.mapError(sqlError("finishAccept")));
      if (rows[0] !== undefined) yield* publish(toRecord(rows[0]));
    });

  const revertClaim: ThreadProposals["Service"]["revertClaim"] = (proposalId) =>
    sql<ThreadProposalRow>`
      UPDATE thread_proposals
      SET status = 'pending'
      WHERE proposal_id = ${proposalId} AND status = 'accepting'
      RETURNING *
    `.pipe(
      Effect.mapError(sqlError("revertClaim")),
      Effect.flatMap((rows) => (rows[0] === undefined ? Effect.void : publish(toRecord(rows[0])))),
    );

  const reject: ThreadProposals["Service"]["reject"] = (input) =>
    Effect.gen(function* () {
      const resolvedAt = yield* nowIso;
      const rows = yield* sql<ThreadProposalRow>`
        UPDATE thread_proposals
        SET status = 'rejected', resolved_by_session_id = ${input.resolvedBySessionId},
            resolved_at = ${resolvedAt}
        WHERE proposal_id = ${input.proposalId}
          AND thread_id = ${input.threadId}
          AND status = 'pending'
        RETURNING *
      `.pipe(Effect.mapError(sqlError("reject")));
      const row = rows[0];
      if (row === undefined) return Option.none<ThreadProposalRecord>();
      const proposal = toRecord(row);
      yield* publish(proposal);
      return Option.some(proposal);
    });

  const listWhere = (
    operation: string,
    rows: Effect.Effect<ReadonlyArray<ThreadProposalRow>, SqlError.SqlError>,
  ) =>
    rows.pipe(
      Effect.map((found) => found.map(toRecord)),
      Effect.mapError(sqlError(operation)),
    );

  const listPending = listWhere(
    "listPending",
    sql<ThreadProposalRow>`
      SELECT * FROM thread_proposals WHERE status = 'pending'
      ORDER BY submitted_at, proposal_id
    `,
  );
  const listAccepting = listWhere(
    "listAccepting",
    sql<ThreadProposalRow>`
      SELECT * FROM thread_proposals WHERE status = 'accepting'
      ORDER BY submitted_at, proposal_id
    `,
  );
  const listByThread: ThreadProposals["Service"]["listByThread"] = (threadId) =>
    listWhere(
      "listByThread",
      sql<ThreadProposalRow>`
        SELECT * FROM thread_proposals WHERE thread_id = ${threadId}
        ORDER BY submitted_at, proposal_id
      `,
    );

  const openAssistantRow = (exchangeId: string) =>
    sql<ThreadProposalRow>`
      SELECT * FROM thread_proposals
      WHERE source = 'assistant' AND exchange_id = ${exchangeId}
        AND status IN ('pending', 'accepting')
    `;

  const offerAssistant: ThreadProposals["Service"]["offerAssistant"] = (input) =>
    Effect.gen(function* () {
      const submittedAt = yield* nowIso;
      const result = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const [open] = yield* openAssistantRow(input.exchangeId);
            if (open !== undefined) {
              if (open.status !== "pending" || (open.reply_n ?? 0) >= input.replyN) {
                return { _tag: "unchanged" } as const;
              }
              const [row] = yield* sql<ThreadProposalRow>`
                UPDATE thread_proposals SET reply_n = ${input.replyN}
                WHERE proposal_id = ${open.proposal_id} AND status = 'pending'
                RETURNING *
              `;
              return row === undefined
                ? ({ _tag: "unchanged" } as const)
                : ({ _tag: "updated", proposal: toRecord(row) } as const);
            }
            const [raised] = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM thread_proposals
              WHERE source = 'assistant' AND exchange_id = ${input.exchangeId}
            `;
            if ((raised?.count ?? 0) >= ASSISTANT_PROPOSAL_LIMIT_PER_EXCHANGE) {
              return { _tag: "limit" } as const;
            }
            const [row] = yield* sql<ThreadProposalRow>`
              INSERT INTO thread_proposals (
                proposal_id, thread_id, text, submitted_by_session_id, submitted_by_label,
                submitted_by_paired_at, submitted_at, status, source, exchange_id, account_key,
                reply_n
              )
              VALUES (
                ${NodeCrypto.randomUUID()}, ${input.threadId}, '', ${assistantSubmitter(input.exchangeId)},
                ${input.accountLabel}, ${submittedAt}, ${submittedAt}, 'pending', 'assistant',
                ${input.exchangeId}, ${input.accountKey}, ${input.replyN}
              )
              RETURNING *
            `;
            if (row === undefined) return yield* Effect.die("Missing inserted assistant proposal");
            return { _tag: "created", proposal: toRecord(row) } as const;
          }),
        )
        .pipe(Effect.mapError(sqlError("offerAssistant")));
      if (result._tag === "created" || result._tag === "updated") {
        yield* publish(result.proposal);
      }
      return result satisfies ThreadProposalOfferResult;
    });

  const withdrawAssistant: ThreadProposals["Service"]["withdrawAssistant"] = (exchangeId) =>
    Effect.gen(function* () {
      const resolvedAt = yield* nowIso;
      const rows = yield* sql<ThreadProposalRow>`
        UPDATE thread_proposals
        SET status = 'withdrawn', resolved_by_session_id = NULL, resolved_at = ${resolvedAt}
        WHERE source = 'assistant' AND exchange_id = ${exchangeId} AND status = 'pending'
        RETURNING *
      `.pipe(Effect.mapError(sqlError("withdrawAssistant")));
      if (rows[0] === undefined) return Option.none<ThreadProposalRecord>();
      const proposal = toRecord(rows[0]);
      yield* publish(proposal);
      return Option.some(proposal);
    });

  const openAssistant: ThreadProposals["Service"]["openAssistant"] = (exchangeId) =>
    openAssistantRow(exchangeId).pipe(
      Effect.map((rows) => Option.fromNullishOr(rows[0]).pipe(Option.map(toRecord))),
      Effect.mapError(sqlError("openAssistant")),
    );

  const listOpenAssistant = listWhere(
    "listOpenAssistant",
    sql<ThreadProposalRow>`
      SELECT * FROM thread_proposals
      WHERE source = 'assistant' AND status IN ('pending', 'accepting')
      ORDER BY submitted_at, proposal_id
    `,
  );

  const subscribe: ThreadProposals["Service"]["subscribe"] = Effect.gen(function* () {
    const subscription = yield* PubSub.subscribe(changes);
    const snapshot = yield* listPending;
    return { snapshot, changes: Stream.fromSubscription(subscription) };
  });

  return {
    submit,
    offerAssistant,
    withdrawAssistant,
    openAssistant,
    listOpenAssistant,
    withdraw,
    withdrawForSession,
    get,
    claim,
    finishAccept,
    revertClaim,
    reject,
    listPending,
    listByThread,
    listAccepting,
    subscribe,
  } satisfies ThreadProposals["Service"];
});

export const layer = Layer.effect(ThreadProposals, make);
