import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * Message text proposed by a "view and suggest" device, held until a session that may operate
 * approves it.
 *
 * Deliberately a table of its own: a proposal is not an orchestration event, activity, message
 * or projection row, so nothing that builds an agent's context reads it. Approving it dispatches
 * one ordinary turn-start command; that command is the only point where the text enters the
 * thread. The rows are never deleted, so the hourly submission limit also counts withdrawn and
 * decided proposals.
 *
 * `submitted_by_paired_at` is the proposing session's issue time, copied at submission so the
 * approval card can say when the device was paired even after that session is gone.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_proposals (
      proposal_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      text TEXT NOT NULL,
      submitted_by_session_id TEXT NOT NULL,
      submitted_by_label TEXT NOT NULL,
      submitted_by_paired_at TEXT NOT NULL,
      submitted_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'accepting', 'accepted', 'rejected', 'withdrawn')),
      resolved_by_session_id TEXT,
      resolved_at TEXT,
      message_id TEXT
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_thread_proposals_session_submitted
    ON thread_proposals(submitted_by_session_id, submitted_at)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_thread_proposals_status_thread
    ON thread_proposals(status, thread_id, submitted_at)
  `;
});
