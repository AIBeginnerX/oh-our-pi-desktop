import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * A proposal can also come from the personal assistant: its reply reached a thread that may not be
 * woken automatically, and an operating session decides whether the agent reads it.
 *
 * `source` separates the two kinds, and every earlier row is a device proposal. An assistant row
 * never holds the assistant's text (`text` stays empty): `exchange_id`, `account_key` and
 * `reply_n` only say which reply the card is about, and the reply itself is read from the inbox.
 * `submitted_by_session_id` of an assistant row is `assistant:<exchangeId>`, which no session id
 * can equal. The partial unique index keeps one open card per exchange.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const columns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(thread_proposals)
  `;
  if (!columns.some((column) => column.name === "source")) {
    yield* sql`
      ALTER TABLE thread_proposals
      ADD COLUMN source TEXT NOT NULL DEFAULT 'device' CHECK (source IN ('device', 'assistant'))
    `;
  }
  if (!columns.some((column) => column.name === "exchange_id")) {
    yield* sql`ALTER TABLE thread_proposals ADD COLUMN exchange_id TEXT`;
  }
  if (!columns.some((column) => column.name === "account_key")) {
    yield* sql`ALTER TABLE thread_proposals ADD COLUMN account_key TEXT`;
  }
  if (!columns.some((column) => column.name === "reply_n")) {
    yield* sql`ALTER TABLE thread_proposals ADD COLUMN reply_n INTEGER`;
  }

  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_thread_proposals_open_assistant_exchange
    ON thread_proposals(exchange_id)
    WHERE source = 'assistant' AND status IN ('pending', 'accepting')
  `;
});
