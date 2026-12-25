/**
 * Keeps missions across restarts (migration 082).
 *
 * @module missionStore
 */
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { PersistenceSqlError } from "../persistence/Errors.ts";
import { Mission, MissionTask } from "./missionRecord.ts";

const encodeMission = Schema.encodeEffect(Schema.fromJsonString(Mission));
const decodeMission = Schema.decodeEffect(Schema.fromJsonString(Mission));
const encodeTask = Schema.encodeEffect(Schema.fromJsonString(MissionTask));
const decodeTask = Schema.decodeEffect(Schema.fromJsonString(MissionTask));

export interface MissionState {
  readonly mission: Mission;
  /** In the order they were given, which is the order they start in. */
  readonly tasks: ReadonlyArray<MissionTask>;
}

export const makeMissionStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const failed = (operation: string) =>
    Effect.mapError((cause: unknown) => new PersistenceSqlError({ operation, cause }));
  const now = Effect.map(DateTime.now, DateTime.formatIso);

  const saveMission = (mission: Mission) =>
    Effect.gen(function* () {
      const record = yield* encodeMission(mission);
      const at = yield* now;
      yield* sql`
        INSERT INTO missions (mission_id, status, record_json, created_at, updated_at)
        VALUES (${mission.missionId}, ${mission.status}, ${record}, ${mission.createdAt}, ${at})
        ON CONFLICT (mission_id) DO UPDATE SET
          status = excluded.status,
          record_json = excluded.record_json,
          updated_at = excluded.updated_at
      `;
    }).pipe(failed("MissionStore.saveMission"));

  const saveTask = (missionId: string, position: number, task: MissionTask) =>
    Effect.gen(function* () {
      const record = yield* encodeTask(task);
      const at = yield* now;
      yield* sql`
        INSERT INTO mission_tasks (mission_id, task_id, position, status, record_json, updated_at)
        VALUES (${missionId}, ${task.taskId}, ${position}, ${task.status}, ${record}, ${at})
        ON CONFLICT (mission_id, task_id) DO UPDATE SET
          status = excluded.status,
          record_json = excluded.record_json,
          updated_at = excluded.updated_at
      `;
    }).pipe(failed("MissionStore.saveTask"));

  /** The mission and all of its tasks at once, so a restart never finds half a plan. */
  const saveAll = ({ mission, tasks }: MissionState) =>
    sql
      .withTransaction(
        saveMission(mission).pipe(
          Effect.andThen(
            Effect.forEach(tasks, (task, index) => saveTask(mission.missionId, index, task), {
              discard: true,
            }),
          ),
        ),
      )
      .pipe(failed("MissionStore.saveAll"));

  /** The mission started last, whatever became of it; null before the first one. */
  const loadLatest = Effect.gen(function* () {
    const missions = yield* sql<{ readonly record_json: string }>`
      SELECT record_json FROM missions ORDER BY created_at DESC, rowid DESC LIMIT 1
    `;
    if (missions[0] === undefined) return null;
    const mission = yield* decodeMission(missions[0].record_json);
    const rows = yield* sql<{ readonly record_json: string }>`
      SELECT record_json FROM mission_tasks
      WHERE mission_id = ${mission.missionId}
      ORDER BY position
    `;
    const tasks = yield* Effect.forEach(rows, (row) => decodeTask(row.record_json));
    return { mission, tasks } satisfies MissionState;
  }).pipe(failed("MissionStore.loadLatest"));

  return { saveMission, saveTask, saveAll, loadLatest };
});
