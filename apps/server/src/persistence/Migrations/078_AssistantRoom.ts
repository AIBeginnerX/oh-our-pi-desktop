import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE assistant_exchange ADD COLUMN room_delivery_id TEXT`;
  yield* sql`
    CREATE TABLE assistant_room_root (
      id TEXT PRIMARY KEY,
      anchor_thread_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      input_hash TEXT NOT NULL,
      auto_review INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      remaining_calls INTEGER NOT NULL DEFAULT 6,
      remaining_bytes INTEGER NOT NULL DEFAULT 49152,
      phase TEXT NOT NULL DEFAULT 'initial',
      status TEXT NOT NULL DEFAULT 'active',
      reason TEXT,
      UNIQUE (anchor_thread_id, request_id)
    )
  `;
  yield* sql`
    CREATE TABLE assistant_room_delivery (
      id TEXT PRIMARY KEY,
      root_id TEXT NOT NULL REFERENCES assistant_room_root(id),
      phase TEXT NOT NULL,
      target_kind TEXT NOT NULL CHECK (target_kind IN ('thread', 'assistant')),
      target_key TEXT NOT NULL,
      message_id TEXT NOT NULL UNIQUE,
      command_id TEXT NOT NULL UNIQUE,
      payload TEXT NOT NULL,
      source_answers TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      reason TEXT,
      review_skipped_reason TEXT,
      answer_message_id TEXT,
      answer_text TEXT,
      UNIQUE (root_id, phase, target_kind, target_key)
    )
  `;
  yield* sql`CREATE INDEX assistant_room_active ON assistant_room_root(expires_at) WHERE status = 'active'`;
  yield* sql`CREATE INDEX assistant_room_target ON assistant_room_delivery(target_kind, target_key, status)`;
});
