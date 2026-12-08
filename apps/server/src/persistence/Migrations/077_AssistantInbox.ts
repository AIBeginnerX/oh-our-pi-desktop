import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE assistant_account_cursor (
      account_key TEXT PRIMARY KEY,
      generation INTEGER NOT NULL,
      consumed_n INTEGER NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE assistant_exchange (
      id TEXT PRIMARY KEY,
      account_key TEXT NOT NULL,
      generation INTEGER NOT NULL,
      thread_id TEXT NOT NULL,
      base_n INTEGER,
      sent_n INTEGER,
      status TEXT NOT NULL,
      last_reply_n INTEGER NOT NULL DEFAULT 0,
      delivered_n INTEGER NOT NULL DEFAULT 0,
      woken_n INTEGER NOT NULL DEFAULT 0,
      wake_reply_n INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      wake_attempt INTEGER NOT NULL DEFAULT 0,
      wake_message_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      has_reply INTEGER NOT NULL DEFAULT 0,
      quiet INTEGER NOT NULL DEFAULT 0,
      open_cards TEXT NOT NULL DEFAULT '[]'
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX assistant_exchange_active_account
    ON assistant_exchange (account_key)
    WHERE status IN ('sending', 'waiting', 'send_unknown', 'needs_input', 'replied', 'mixed')
  `;
  yield* sql`
    CREATE TABLE assistant_own_send (
      account_key TEXT NOT NULL,
      sent_n INTEGER NOT NULL,
      exchange_id TEXT NOT NULL REFERENCES assistant_exchange (id),
      PRIMARY KEY (account_key, sent_n)
    )
  `;
});
