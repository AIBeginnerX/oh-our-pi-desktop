import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * Missions and their tasks: what the mission scheduler has to know after a restart.
 *
 * Operating state, not history. Like `crew_tasks`, it is kept outside the event log, and the row is
 * the latest state only. `status` is a column so a row can be read by eye; the rest is one JSON
 * document whose shape is `mission/missionRecord.ts`.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS missions (
      mission_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      record_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS mission_tasks (
      mission_id TEXT NOT NULL REFERENCES missions(mission_id),
      task_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      status TEXT NOT NULL,
      record_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (mission_id, task_id)
    )
  `;
});
