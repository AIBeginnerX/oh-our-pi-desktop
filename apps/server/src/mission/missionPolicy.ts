/**
 * The rules a mission runs by, as plain functions over its record: which task may start, which
 * change is refused, and when the mission stops itself. The scheduler asks; it never decides.
 *
 * @module missionPolicy
 */
import { forbiddenChanges } from "../../scripts/loopPolicy.ts";
import { overlappingWriteScopes } from "../crew/crewLogic.ts";
import { pathInScope } from "../crew/crewScope.ts";
import type { Mission, MissionTask } from "./missionRecord.ts";

export const MISSION_MAX_TASKS = 200;
const MISSION_MAX_AGENTS = 3;
/**
 * With this many finished tasks waiting for their checks, nothing new starts: more would only pile
 * up worktrees, and each would be further behind the branch once its turn comes.
 */
const MAX_UNCHECKED = 3;
export const MISSION_ATTEMPTS = 2;
export const MISSION_RESTARTS = 2;
export const MISSION_REPLANS = 2;
export const MISSION_DEFAULT_HOURS = 8;
/** The same failure in this many different tasks stops the mission. */
const SAME_FAILURE_TASKS = 3;
/** Once this many verdicts are in, at least half of the latest ones must have passed. */
export const MISSION_VERDICT_WINDOW = 20;

/**
 * Files two tasks cannot change side by side even when their scopes differ: a merge of two
 * lockfiles, contracts or migration numbers can be clean text and still wrong.
 */
const ONE_AT_A_TIME = [
  "pnpm-lock.yaml",
  "packages/contracts/",
  "apps/server/src/persistence/Migrations.ts",
  "apps/server/src/persistence/Migrations/",
];

const overlaps = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  overlappingWriteScopes(a, [{ taskId: "", subject: "", writeScope: b }]).length > 0;

/** Holds its write scope: from the start of an attempt until it landed or was given up. */
const holdsScope = (task: MissionTask) =>
  task.status === "running" || task.status === "checking" || task.status === "merging";

/**
 * The next waiting task that shares no file with one in progress or one that waits before it,
 * while there is room for it.
 */
export function nextTask(tasks: ReadonlyArray<MissionTask>): MissionTask | undefined {
  const held = tasks.filter(holdsScope);
  const running = held.filter((task) => task.status === "running").length;
  if (running >= MISSION_MAX_AGENTS || held.length - running >= MAX_UNCHECKED) return undefined;
  const serialHeld = held.some((task) => overlaps(task.writeScope, ONE_AT_A_TIME));
  const before = [...held];
  for (const task of tasks) {
    if (task.status !== "waiting") continue;
    if (
      !before.some((other) => overlaps(task.writeScope, other.writeScope)) &&
      !(serialHeld && overlaps(task.writeScope, ONE_AT_A_TIME))
    )
      return task;
    before.push(task);
  }
  return undefined;
}

/**
 * What a finished task changed outside its write scope, and whether that is refused: a file another
 * task in progress has reserved, or one the task was not allowed to touch unasked.
 */
export function judgeScope(
  task: MissionTask,
  changed: ReadonlyArray<string>,
  tasks: ReadonlyArray<MissionTask>,
): { readonly outside: ReadonlyArray<string>; readonly refused: string | null } {
  const outside = changed.filter((file) => !pathInScope(file, task.writeScope));
  const guarded = [
    ...forbiddenChanges(outside),
    ...outside.filter((file) => pathInScope(file, ONE_AT_A_TIME)),
  ];
  if (guarded.length > 0) {
    return {
      outside,
      refused: `It changed protected files outside its write scope: ${[...new Set(guarded)].join(", ")}.`,
    };
  }
  for (const other of tasks) {
    if (other.taskId === task.taskId || !holdsScope(other)) continue;
    const taken = outside.filter((file) => pathInScope(file, other.writeScope));
    if (taken.length > 0) {
      return {
        outside,
        refused: `It changed files outside its write scope that "${other.title}" is working on: ${taken.join(", ")}.`,
      };
    }
  }
  return { outside, refused: null };
}

/** Why the mission has to stop by itself, read from its latest verdicts; null when it may go on. */
export function haltReason(verdicts: Mission["verdicts"]): string | null {
  const failedTasks = new Map<string, Set<string>>();
  for (const { taskId, failure } of verdicts) {
    if (failure === null) continue;
    const tasks = failedTasks.get(failure) ?? new Set();
    tasks.add(taskId);
    failedTasks.set(failure, tasks);
    if (tasks.size >= SAME_FAILURE_TASKS)
      return `${tasks.size} different tasks failed the same way: ${failure}.`;
  }
  const passed = verdicts.filter((verdict) => verdict.failure === null).length;
  if (verdicts.length >= MISSION_VERDICT_WINDOW && passed * 2 < verdicts.length)
    return `Only ${passed} of the latest ${verdicts.length} results passed their checks.`;
  return null;
}
