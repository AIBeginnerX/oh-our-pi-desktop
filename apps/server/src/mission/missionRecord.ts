/**
 * What a mission and its tasks are, as stored. The scheduler (`MissionService`) is the only writer.
 *
 * @module missionRecord
 */
import { ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/**
 * `waiting → running → checking → merging → merged`. `checking` starts when the member is done, so
 * its work survives a stop from there on. The other four are ends: `failed` used up its attempts,
 * `needs_you` cannot go on without a person's decision.
 */
const MissionTaskStatus = Schema.Literals([
  "waiting",
  "running",
  "checking",
  "merging",
  "merged",
  "failed",
  "needs_you",
  "cancelled",
]);

export const MissionTask = Schema.Struct({
  taskId: Schema.String,
  title: Schema.String,
  role: Schema.Literals(["worker", "expert"]),
  small: Schema.Boolean,
  task: Schema.String,
  writeScope: Schema.Array(Schema.String),
  verify: Schema.optional(Schema.String),
  doneWhen: Schema.optional(Schema.String),
  status: MissionTaskStatus,
  /** Attempts started; one a restart or a stop cut short is given back. */
  attempts: Schema.Number,
  /** How many attempts it may use in all; a replan passes the used ones on and allows one more. */
  attemptsAllowed: Schema.Number,
  /** How often a restart cut an attempt short. */
  restarts: Schema.Number,
  /** The latest attempt: saved before anything is started, so a restart can find what it left. */
  run: Schema.optional(
    Schema.Struct({
      crewTaskId: Schema.String,
      base: Schema.String,
      worktree: Schema.String,
      model: Schema.optional(Schema.String),
    }),
  ),
  /** The commit whose checks passed; on the mission branch once the task is `merged`. */
  commit: Schema.optional(Schema.String),
  /** Changed files outside the write scope that were accepted. */
  outsideScope: Schema.optional(Schema.Array(Schema.String)),
  /** Why the latest attempt did not land; handed to the next one. */
  problem: Schema.optional(Schema.String),
  /** The task a replan put in its place. */
  replacedBy: Schema.optional(Schema.String),
});
export type MissionTask = typeof MissionTask.Type;

export const Mission = Schema.Struct({
  missionId: Schema.String,
  title: Schema.String,
  /** The chat that leads the mission. Stopping its turn does not stop the mission. */
  leadThreadId: ThreadId,
  repoRoot: Schema.String,
  branch: Schema.String,
  /** The commit the mission branch started from. */
  base: Schema.String,
  /** The last commit the mission put on its branch; anything else there got past the checks. */
  tip: Schema.String,
  /** Whether the checks passed on `base`; no task starts before that. */
  baseChecked: Schema.Boolean,
  /** Commands every combined result must pass, in order. */
  checks: Schema.Array(Schema.String),
  status: Schema.Literals(["running", "paused", "finished", "cancelled"]),
  /** Why it is paused, or why a running mission starts nothing right now. */
  reason: Schema.optional(Schema.String),
  /** No task starts after this. */
  deadline: Schema.String,
  replans: Schema.Number,
  /** The latest verdicts since the mission last started: null passed, else what failed. */
  verdicts: Schema.Array(
    Schema.Struct({ taskId: Schema.String, failure: Schema.NullOr(Schema.String) }),
  ),
  pullRequestUrl: Schema.optional(Schema.String),
  createdAt: Schema.String,
});
export type Mission = typeof Mission.Type;

/** A task that will not change any more unless a person steps in. */
export const isTaskOver = (task: MissionTask) =>
  task.status === "merged" ||
  task.status === "failed" ||
  task.status === "needs_you" ||
  task.status === "cancelled";
