import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export type ActiveStatus =
  | "sending"
  | "waiting"
  | "send_unknown"
  | "needs_input"
  | "replied"
  | "mixed";
export type ExchangeStatus = ActiveStatus | "done" | "failed" | "cancelled" | "orphaned";

export interface Exchange {
  readonly id: string;
  readonly account_key: string;
  readonly generation: number;
  readonly room_delivery_id: string | null;
  readonly thread_id: string;
  readonly base_n: number | null;
  readonly sent_n: number | null;
  readonly status: ExchangeStatus;
  readonly last_reply_n: number;
  readonly delivered_n: number;
  readonly woken_n: number;
  readonly wake_reply_n: number;
  readonly error: string | null;
  readonly wake_attempt: number;
  readonly wake_message_id: string | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly has_reply: number;
  readonly quiet: number;
  readonly open_cards: string;
}

export const isActive = (status: ExchangeStatus): status is ActiveStatus =>
  status !== "done" && status !== "failed" && status !== "cancelled" && status !== "orphaned";

export const makeRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const loadActiveExchanges = sql<Exchange>`
    SELECT * FROM assistant_exchange
    WHERE status IN ('sending', 'waiting', 'send_unknown', 'needs_input', 'replied', 'mixed')
  `;
  const loadActive = (accountKey: string) =>
    sql<Exchange>`
      SELECT * FROM assistant_exchange
      WHERE account_key = ${accountKey}
        AND status IN ('sending', 'waiting', 'send_unknown', 'needs_input', 'replied', 'mixed')
    `.pipe(Effect.map((rows) => rows[0]));
  const resetLedger = (accountKey: string) =>
    sql.withTransaction(
      Effect.andThen(
        sql`DELETE FROM assistant_account_cursor WHERE account_key = ${accountKey}`,
        sql`DELETE FROM assistant_own_send WHERE account_key = ${accountKey}`,
      ),
    );
  const load = (id: string) =>
    sql<Exchange>`SELECT * FROM assistant_exchange WHERE id = ${id}`.pipe(
      Effect.map((rows) => rows[0]),
    );
  const reserve = Effect.fnUntraced(function* (input: {
    id: string;
    accountKey: string;
    generation: number;
    threadId: string;
    roomDeliveryId?: string;
  }) {
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* sql<Exchange>`
      INSERT INTO assistant_exchange (id, account_key, generation, thread_id, room_delivery_id, status, created_at, updated_at)
      VALUES (${input.id}, ${input.accountKey}, ${input.generation}, ${input.threadId}, ${input.roomDeliveryId ?? null}, 'sending', ${now}, ${now})
      ON CONFLICT DO NOTHING
      RETURNING *
    `;
    return rows[0];
  });
  const update = Effect.fnUntraced(function* (exchange: Exchange) {
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* sql<Exchange>`
      UPDATE assistant_exchange SET base_n = ${exchange.base_n}, sent_n = ${exchange.sent_n},
        status = ${exchange.status}, last_reply_n = ${exchange.last_reply_n},
        delivered_n = ${exchange.delivered_n}, error = ${exchange.error}, updated_at = ${now},
        has_reply = ${exchange.has_reply}, quiet = ${exchange.quiet}, open_cards = ${exchange.open_cards}
      WHERE id = ${exchange.id}
        AND status IN ('sending', 'waiting', 'send_unknown', 'needs_input', 'replied', 'mixed')
      RETURNING *
    `;
    return rows[0];
  });
  const recoverSending = Effect.fnUntraced(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* sql`
      UPDATE assistant_exchange SET status = 'send_unknown', updated_at = ${now}
      WHERE status = 'sending'
    `;
  });
  const cursor = (accountKey: string) =>
    sql<{ generation: number; consumed_n: number }>`
      SELECT generation, consumed_n FROM assistant_account_cursor WHERE account_key = ${accountKey}
    `.pipe(Effect.map((rows) => rows[0]));
  const advance = (accountKey: string, generation: number, consumedN: number) =>
    sql`
    INSERT INTO assistant_account_cursor (account_key, generation, consumed_n)
    VALUES (${accountKey}, ${generation}, ${consumedN})
    ON CONFLICT (account_key) DO UPDATE SET generation = excluded.generation, consumed_n = excluded.consumed_n
  `.pipe(Effect.asVoid);
  const recordOwnSend = (exchange: Exchange, sentN: number) =>
    sql`
    INSERT INTO assistant_own_send (account_key, sent_n, exchange_id)
    VALUES (${exchange.account_key}, ${sentN}, ${exchange.id})
    ON CONFLICT DO NOTHING
  `.pipe(Effect.asVoid);
  const ownSends = (id: string) =>
    sql<{ sent_n: number }>`SELECT sent_n FROM assistant_own_send WHERE exchange_id = ${id}`.pipe(
      Effect.map((rows) => new Set(rows.map(({ sent_n }) => sent_n))),
    );
  const recordWakeAttempt = Effect.fnUntraced(function* (
    id: string,
    attempt: number,
    messageId: string,
    replyN: number,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* sql<Exchange>`
      UPDATE assistant_exchange SET wake_attempt = ${attempt}, wake_message_id = ${messageId}, wake_reply_n = ${replyN}, updated_at = ${now}
      WHERE id = ${id} AND status IN ('replied', 'needs_input')
        AND last_reply_n = ${replyN} AND last_reply_n > max(delivered_n, woken_n)
        AND wake_attempt = ${attempt - 1}
      RETURNING *
    `;
    return rows[0];
  });
  const markWoken = (id: string, messageId: string) =>
    sql`
      UPDATE assistant_exchange SET woken_n = max(woken_n, wake_reply_n)
      WHERE id = ${id} AND wake_message_id = ${messageId}
    `.pipe(Effect.asVoid);
  /**
   * A wake-up for replies up to this one is settled: a person declined it, or approved it and the
   * turn started. Nothing else reads `woken_n` as anything but that, so the reactor and the card
   * both leave the replies alone; they stay in the inbox, and a later reply is a new question.
   * Keyed by reply number, not by wake message id, so it holds even if the attempt was cleared.
   */
  const settleWake = (id: string, replyN: number) =>
    sql`
      UPDATE assistant_exchange SET woken_n = max(woken_n, ${replyN})
      WHERE id = ${id}
    `.pipe(Effect.asVoid);
  const clearBusyWakeAttempt = (id: string, messageId: string) =>
    sql`
      UPDATE assistant_exchange SET wake_message_id = NULL
      WHERE id = ${id} AND wake_message_id = ${messageId}
    `.pipe(Effect.asVoid);
  const wakeWasAccepted = (threadId: string, commandId: string) =>
    sql<{ accepted: number }>`
      SELECT 1 AS accepted FROM orchestration_events
      WHERE command_id = ${commandId} AND stream_id = ${threadId}
        AND aggregate_kind = 'thread' AND event_type = 'thread.turn-start-requested'
      LIMIT 1
    `.pipe(Effect.map((rows) => rows.length > 0));
  const wakeLifecycle = (exchange: Exchange) =>
    sql<{ event_type: string }>`
      SELECT DISTINCT event_type FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = ${exchange.thread_id}
        AND occurred_at >= ${DateTime.formatIso(DateTime.makeUnsafe(exchange.created_at))}
        AND (
          event_type IN ('thread.archived', 'thread.deleted', 'thread.turn-interrupt-requested')
          OR (
            event_type = 'thread.session-stop-requested'
            AND coalesce(command_id, '') NOT LIKE 'session-stop-for-%'
            AND coalesce(command_id, '') NOT LIKE 'server:auto-archive-stop:%'
          )
        )
    `.pipe(Effect.map((rows) => new Set(rows.map(({ event_type }) => event_type))));
  const finish = Effect.fnUntraced(function* (id: string, status: "done" | "orphaned") {
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* sql<Exchange>`
      UPDATE assistant_exchange SET status = ${status}, updated_at = ${now}
      WHERE id = ${id}
        AND status IN ('sending', 'waiting', 'send_unknown', 'needs_input', 'replied', 'mixed')
        AND (${status} = 'orphaned' OR status = 'replied')
      RETURNING *
    `;
    return rows[0];
  });
  return {
    loadActiveExchanges,
    loadActive,
    resetLedger,
    load,
    reserve,
    update,
    recoverSending,
    cursor,
    advance,
    recordOwnSend,
    ownSends,
    recordWakeAttempt,
    markWoken,
    settleWake,
    clearBusyWakeAttempt,
    wakeWasAccepted,
    wakeLifecycle,
    finish,
    transaction: sql.withTransaction,
  };
});
