/**
 * MissionService - works through a list of tasks, a few at a time, and keeps only what passes.
 *
 * The lead's model splits a goal into tasks; from there on this code decides. It starts tasks whose
 * files do not collide, hands each to the crew in a worktree of its own, and puts a finished one on
 * the mission branch only after the mission's checks passed on the combined result. What it does
 * next is always read from the stored state, so a restart goes on where the last save was.
 *
 * One mission runs at a time: the limits on agents and on the subscription are the machine's.
 *
 * It is on only while `<stateDir>/missions` exists. That is where the worktrees go, so it is meant
 * to be a link to a disk with room; with the disk away the link leads nowhere and nothing starts.
 *
 * @module MissionService
 */
import {
  CommandId,
  EventId,
  type OrchestrationThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { ServerConfig } from "../config.ts";
import * as CrewService from "../crew/CrewService.ts";
import * as GitManager from "../git/GitManager.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { forkParked } from "../serverActivation.ts";
import { makeMissionGit } from "./missionGit.ts";
import {
  haltReason,
  judgeScope,
  MISSION_ATTEMPTS,
  MISSION_DEFAULT_HOURS,
  MISSION_MAX_TASKS,
  MISSION_REPLANS,
  MISSION_RESTARTS,
  MISSION_VERDICT_WINDOW,
  nextTask,
} from "./missionPolicy.ts";
import { isTaskOver, type Mission, type MissionTask } from "./missionRecord.ts";
import { makeMissionStore, type MissionState } from "./missionStore.ts";

/** Under the state directory; see the module comment. */
export const MISSIONS_DIR = "missions";
/** How soon a mission that found no quota looks again; no event says when a window resets. */
const RECHECK_EVERY = "5 minutes";
const BASE_CHECK = "base-check";
const RECHECK = "recheck";
/** How soon it tries again to stop itself when that failed, for example with the disk full. */
const RETRY_STOP_EVERY = "30 seconds";
const RETRY_STOP = "retry-stop";

/** Whether missions are set up here. True for a link to a disk that is away: it may come back. */
export const missionsEnabled = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(stateDir, MISSIONS_DIR);
  return yield* fs.readLink(root).pipe(
    Effect.as(true),
    Effect.catch(() => fs.exists(root).pipe(Effect.orElseSucceed(() => false))),
  );
});

export class MissionError extends Schema.TaggedError<MissionError>()("MissionError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

/** One task as the lead plans it. */
export interface MissionTaskPlan {
  /** Becomes the subject of the task's commit. */
  readonly title: string;
  readonly task: string;
  readonly role: "worker" | "expert";
  readonly size?: "small" | "normal" | undefined;
  readonly writeScope: ReadonlyArray<string>;
  readonly verify?: string | undefined;
  readonly doneWhen?: string | undefined;
}

export class MissionService extends Context.Service<
  MissionService,
  {
    readonly start: (input: {
      readonly threadId: ThreadId;
      readonly title: string;
      readonly tasks: ReadonlyArray<MissionTaskPlan>;
      readonly checks: ReadonlyArray<string>;
      readonly hours?: number | undefined;
    }) => Effect.Effect<Mission, MissionError>;
    /** The latest mission of the repository the chat works in, or null. */
    readonly status: (threadId: ThreadId) => Effect.Effect<MissionState | null, MissionError>;
    /** Stops everything at once. Without `cancel` it can be resumed. */
    readonly stop: (input: {
      readonly threadId: ThreadId;
      readonly cancel?: boolean | undefined;
    }) => Effect.Effect<Mission, MissionError>;
    readonly resume: (input: {
      readonly threadId: ThreadId;
      readonly hours?: number | undefined;
    }) => Effect.Effect<Mission, MissionError>;
    /** Adds tasks; one with `replaces` takes the place of a task that did not make it. */
    readonly replan: (input: {
      readonly threadId: ThreadId;
      readonly tasks: ReadonlyArray<MissionTaskPlan & { readonly replaces?: string | undefined }>;
    }) => Effect.Effect<Mission, MissionError>;
    /** Pushes the mission branch and opens one pull request for it. */
    readonly openPullRequest: (threadId: ThreadId) => Effect.Effect<string, MissionError>;
    /** The present state, then every change of it. */
    readonly changes: Stream.Stream<MissionState | null>;
  }
>()("t3/mission/MissionService") {}

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const crew = yield* CrewService.CrewService;
  const engine = yield* OrchestrationEngineService;
  const snapshots = yield* ProjectionSnapshotQuery;
  const gitManager = yield* GitManager.GitManager;
  const crypto = yield* Crypto.Crypto;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* makeMissionGit;
  const store = yield* makeMissionStore;

  const root = path.join(config.stateDir, MISSIONS_DIR);
  const rootExists = fs.exists(root).pipe(Effect.orElseSucceed(() => false));
  const uuid = crypto.randomUUIDv4.pipe(Effect.orDie);
  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
  const fail = (reason: string) => Effect.fail(new MissionError({ reason }));
  const asMissionError = <A, E extends { readonly message: string }, R>(
    effect: Effect.Effect<A, E, R>,
  ) => effect.pipe(Effect.mapError((error) => new MissionError({ reason: error.message })));

  const ref = yield* SubscriptionRef.make<MissionState | null>(null);
  const loaded = yield* Deferred.make<void>();
  /** What a person or a tool asks for, and the scheduler's own next step, never at the same time. */
  const control = yield* Semaphore.make(1);
  const integrating = yield* Semaphore.make(1);
  const writing = yield* Semaphore.make(1);
  const wakeups = yield* Queue.sliding<void>(1);
  const wake = Queue.offer(wakeups, undefined).pipe(Effect.asVoid);
  /** One fiber per task in progress, plus the base check and the recheck timer. */
  const fibers = yield* FiberMap.make<string>();
  /** Why the mission must stop; stays until it has, so a stop that failed is tried again. */
  let trouble: string | null = null;

  const current = Effect.gen(function* () {
    const state = yield* SubscriptionRef.get(ref);
    return state ?? (yield* Effect.die("no mission"));
  });
  const taskOf = (taskId: string) =>
    current.pipe(Effect.map(({ tasks }) => tasks.find((task) => task.taskId === taskId)!));

  /** Saved first, then visible: nothing acts on a state a restart would not find. */
  const setMission = (change: (mission: Mission) => Partial<Mission>) =>
    writing.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* current;
        const mission = { ...state.mission, ...change(state.mission) };
        yield* store.saveMission(mission);
        yield* SubscriptionRef.set(ref, { ...state, mission });
        return mission;
      }).pipe(Effect.uninterruptible),
    );
  const setTask = (taskId: string, change: Partial<MissionTask>) =>
    writing.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* current;
        const position = state.tasks.findIndex((task) => task.taskId === taskId);
        const task = { ...state.tasks[position]!, ...change };
        yield* store.saveTask(state.mission.missionId, position, task);
        yield* SubscriptionRef.set(ref, { ...state, tasks: state.tasks.with(position, task) });
      }).pipe(Effect.uninterruptible),
    );
  const setAll = (state: MissionState) =>
    writing.withPermits(1)(
      store
        .saveAll(state)
        .pipe(Effect.andThen(SubscriptionRef.set(ref, state)), Effect.uninterruptible),
    );

  /** Tells the chat that leads the mission; it starts no turn there. */
  const announce = (summary: string) =>
    Effect.gen(function* () {
      const { mission } = yield* current;
      const createdAt = yield* nowIso;
      const id = yield* uuid;
      yield* engine.dispatch({
        type: "thread.activity.append",
        commandId: CommandId.make(`server:mission:${id}`),
        threadId: mission.leadThreadId,
        activity: {
          id: EventId.make(id),
          tone: "info",
          kind: "mission.update",
          summary,
          payload: { missionId: mission.missionId, status: mission.status },
          turnId: null,
          createdAt,
        },
        createdAt,
      });
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("mission activity append failed", { cause })),
    );

  const dropWorktree = (task: MissionTask) =>
    task.run === undefined
      ? Effect.void
      : current.pipe(
          Effect.flatMap(({ mission }) =>
            git.removeWorktree({ repoRoot: mission.repoRoot, path: task.run!.worktree }),
          ),
        );

  const verdict = (taskId: string, failure: string | null) =>
    setMission(({ verdicts }) => ({
      verdicts: [...verdicts, { taskId, failure }].slice(-MISSION_VERDICT_WINDOW),
    }));

  /** Back in line without having used up an attempt: something other than the task ended it. */
  const giveBack = Effect.fn("Mission.giveBack")(function* (
    task: MissionTask,
    change: Partial<MissionTask> = {},
  ) {
    yield* setTask(task.taskId, {
      status: "waiting",
      attempts: task.attempts - 1,
      run: undefined,
      ...change,
    });
    yield* dropWorktree(task);
  });

  /** A task a person has to decide about. Its worktree stays, since it shows what was done. */
  const needsYou = (task: MissionTask, problem: string) =>
    setTask(task.taskId, { status: "needs_you", problem });

  const cutShort = (task: MissionTask) =>
    task.restarts >= MISSION_RESTARTS
      ? needsYou(task, `The server restarted ${task.restarts + 1} times while this task ran.`)
      : giveBack(task, { restarts: task.restarts + 1 });

  /** An attempt that did not make it: try again with what went wrong, or give the task up. */
  const attemptFailed = Effect.fn("Mission.attemptFailed")(function* (
    task: MissionTask,
    failure: string,
    detail: string,
  ) {
    const problem = `${failure}\n${detail}`.trim();
    if (task.attempts >= task.attemptsAllowed) {
      yield* setTask(task.taskId, { status: "failed", problem });
    } else {
      yield* setTask(task.taskId, { status: "waiting", run: undefined, problem });
      yield* dropWorktree(task);
    }
    yield* verdict(task.taskId, failure);
  });

  /** Waits for the member. True when it left something to check. */
  const collect = Effect.fn("Mission.collect")(function* (task: MissionTask) {
    const outcome = yield* crew.missionTaskOutcome(task.run!.crewTaskId);
    if (outcome.kind === "unknown" || outcome.restarted) {
      yield* cutShort(task);
      return false;
    }
    if (outcome.model !== undefined)
      yield* setTask(task.taskId, { run: { ...task.run!, model: outcome.model } });
    const result = outcome.result ?? "It left no report.";
    switch (outcome.status) {
      case "completed":
        yield* setTask(task.taskId, { status: "checking" });
        return true;
      case "blocked":
        yield* needsYou(task, result);
        return false;
      case "interrupted":
        yield* needsYou(task, `It was stopped by hand. ${result}`);
        return false;
      default:
        yield* attemptFailed(task, `The member ended "${outcome.status}"`, result);
        return false;
    }
  });

  /** The commit work may build on; fails when something other than the mission moved the branch. */
  const acceptedTip = Effect.fn("Mission.acceptedTip")(function* () {
    const { mission, tasks } = yield* current;
    const actual = yield* git.branchTip(mission);
    const isOurs =
      actual === mission.tip ||
      // A restart came between the branch moving and that being saved.
      tasks.some((task) => task.status === "merging" && task.commit === actual);
    if (isOurs) return actual;
    return yield* fail(
      `Something other than the mission moved ${mission.branch} from ${mission.tip} to ${actual}, past the checks. Look at what is on it; "git update-ref refs/heads/${mission.branch} ${mission.tip}" puts it back.`,
    );
  });

  const landed = Effect.fn("Mission.landed")(function* (task: MissionTask) {
    yield* setMission(() => ({ tip: task.commit! }));
    yield* setTask(task.taskId, { status: "merged", problem: undefined });
    yield* verdict(task.taskId, null);
    yield* dropWorktree(task);
  });

  const checkPath = (mission: Mission) => path.join(root, mission.missionId, "checks");

  /** Combines a finished task with the branch, checks the result, and moves the branch to it. */
  const integrate = Effect.fn("Mission.integrate")(function* (taskId: string) {
    const { mission, tasks } = yield* current;
    const task = yield* taskOf(taskId);
    const { repoRoot, branch } = mission;
    const run = task.run!;
    if (
      task.status === "merging" &&
      task.commit !== undefined &&
      (yield* git.contains({ repoRoot, branch, sha: task.commit }))
    )
      return yield* landed(task);
    if (!(yield* fs.exists(run.worktree))) {
      if (!(yield* rootExists)) return yield* fail(`${root} is not reachable.`);
      return yield* cutShort(task);
    }
    const message = `${task.title}\n\nMission: ${mission.title}`;
    const taken = yield* Effect.result(
      git.commitTask({ worktree: run.worktree, base: run.base, message }),
    );
    if (taken._tag === "Failure") {
      if (!(yield* rootExists)) return yield* taken.failure;
      return yield* needsYou(task, `Git cannot take its files: ${taken.failure.message}`);
    }
    const commit = taken.success;
    if (commit === null) return yield* needsYou(task, "The member finished without a change.");
    const changed = yield* git.changedFiles({ repoRoot, from: run.base, to: commit });
    const scope = judgeScope(task, changed, tasks);
    if (scope.refused !== null) return yield* needsYou(task, scope.refused);

    const tip = yield* acceptedTip();
    const combined = yield* git.combine({ repoRoot, tip, base: run.base, commit, message });
    if (combined.kind === "conflict") {
      return yield* attemptFailed(
        task,
        "It conflicts with work accepted since it started",
        combined.files.join(", "),
      );
    }
    const checked = yield* git.check({
      repoRoot,
      path: checkPath(mission),
      from: tip,
      sha: combined.sha,
      commands: [...mission.checks, ...(task.verify === undefined ? [] : [task.verify])],
    });
    if (checked.kind === "failed") {
      return yield* attemptFailed(task, `Check failed: ${checked.command}`, checked.detail);
    }
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* setTask(taskId, {
          status: "merging",
          commit: combined.sha,
          ...(scope.outside.length === 0 ? {} : { outsideScope: scope.outside }),
        });
        yield* git.advance({ repoRoot, branch, from: tip, to: combined.sha });
        yield* landed(yield* taskOf(taskId));
      }),
    );
  });

  /** Runs `work` beside the scheduler, which looks again when it ends. A failure stops the mission. */
  const follow = <E, R>(key: string, work: Effect.Effect<unknown, E, R>) =>
    FiberMap.run(
      fibers,
      key,
      work.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning("mission step failed", { key, cause }).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    const error = Cause.squash(cause);
                    trouble ??= error instanceof Error ? error.message : String(error);
                  }),
                ),
              ),
        ),
        Effect.andThen(wake),
      ),
    );
  /** Takes a task in progress from wherever it is to its end. */
  const followTask = (taskId: string) =>
    follow(
      taskId,
      Effect.gen(function* () {
        const task = yield* taskOf(taskId);
        if (task.status === "running") {
          if (!(yield* collect(task))) return;
          // The member is done, so another may start while this one waits for its checks.
          yield* wake;
        }
        yield* integrating.withPermits(1)(integrate(taskId));
      }),
    );
  const inProgress = (task: MissionTask) =>
    task.status === "running" || task.status === "checking" || task.status === "merging";

  /** Ends every member and puts its task back; finished work that waits for its checks stays. */
  const clearMembers = Effect.gen(function* () {
    // The fibers first, or they would read their members' stop as an outcome.
    yield* FiberMap.clear(fibers);
    const { tasks } = yield* current;
    const running = tasks.filter((task) => task.status === "running");
    const stopping = yield* crew.stopMissionTasks(running.map((task) => task.run!.crewTaskId));
    if (stopping.length > 0)
      yield* announce(`${stopping.length} members of the mission have not ended yet`);
    yield* Effect.forEach(running, (task) => giveBack(task), { discard: true });
  });

  const halt = Effect.fn("Mission.halt")(
    function* (status: "paused" | "cancelled", reason: string) {
      trouble = reason;
      // Saved before anything is stopped: a restart in the middle must not go on.
      yield* setMission(() => ({ status, reason }));
      yield* settle;
      yield* announce(`Mission ${status}: ${reason}`);
    },
    Effect.tapCause(() => follow(RETRY_STOP, Effect.sleep(RETRY_STOP_EVERY))),
  );
  const cancelRest = Effect.gen(function* () {
    const { mission, tasks } = yield* current;
    for (const task of tasks) {
      if (isTaskOver(task)) continue;
      // A restart may have left a branch that already moved.
      const isIn =
        task.status === "merging" &&
        task.commit !== undefined &&
        (yield* git.contains({ ...mission, sha: task.commit }));
      if (isIn) yield* landed(task);
      else {
        yield* setTask(task.taskId, { status: "cancelled" });
        yield* dropWorktree(task);
      }
    }
  });

  /** What is left to do once a stop is saved. */
  const settle = Effect.gen(function* () {
    yield* clearMembers;
    if ((yield* current).mission.status === "cancelled") yield* cancelRest;
    trouble = null;
  });

  const checkBase = Effect.gen(function* () {
    const { mission } = yield* current;
    const checked = yield* integrating.withPermits(1)(
      git.check({
        repoRoot: mission.repoRoot,
        path: checkPath(mission),
        from: mission.base,
        sha: mission.base,
        commands: mission.checks,
      }),
    );
    if (checked.kind === "failed") {
      return yield* fail(
        `The checks fail before any task has run, so they cannot judge one. ${checked.command}: ${checked.detail}`,
      );
    }
    yield* setMission(() => ({ baseChecked: true }));
  });

  /** Starts one task. Null when it runs, else why nothing can start right now. */
  const launch = Effect.fn("Mission.launch")(function* (task: MissionTask) {
    const { mission } = yield* current;
    const { repoRoot } = mission;
    const crewTaskId = yield* uuid;
    const base = yield* acceptedTip();
    const worktree = path.join(root, mission.missionId, crewTaskId);
    yield* setTask(task.taskId, {
      status: "running",
      attempts: task.attempts + 1,
      run: { crewTaskId, base, worktree },
    });
    const undo = Effect.suspend(() => taskOf(task.taskId)).pipe(Effect.flatMap(giveBackOf));
    const started = yield* git.addWorktree({ repoRoot, path: worktree, sha: base }).pipe(
      Effect.andThen(
        crew.startMissionTask({
          threadId: mission.leadThreadId,
          taskId: crewTaskId,
          role: task.role,
          small: task.small,
          title: task.title,
          task:
            task.problem === undefined
              ? task.task
              : `${task.task}\n\nAn earlier attempt was not accepted, and none of its changes are here. Do not repeat what went wrong:\n${task.problem}`,
          writeScope: task.writeScope,
          verify: task.verify,
          doneWhen: task.doneWhen,
          worktree: { repoRoot, path: worktree, base, cwd: worktree },
        }),
      ),
      Effect.tapError(() => undo),
    );
    if (started.kind === "no-headroom") {
      yield* undo;
      return started.reason;
    }
    yield* setTask(task.taskId, { run: { crewTaskId, base, worktree, model: started.model } });
    yield* followTask(task.taskId);
    return null;
  });
  const giveBackOf = (task: MissionTask) => giveBack(task);

  /** Looks at the stored state and does what follows from it; called after every change. */
  const step = Effect.gen(function* () {
    const state = yield* SubscriptionRef.get(ref);
    if (state === null) return;
    if (state.mission.status !== "running") {
      if (trouble !== null) yield* settle;
      return;
    }
    const { mission, tasks } = state;
    const stopNow = trouble ?? haltReason(mission.verdicts);
    if (stopNow !== null) return yield* halt("paused", stopNow);
    if (!mission.baseChecked) {
      if (!(yield* FiberMap.has(fibers, BASE_CHECK))) yield* follow(BASE_CHECK, checkBase);
      return;
    }
    if (tasks.every(isTaskOver)) {
      yield* acceptedTip();
      const merged = tasks.filter((task) => task.status === "merged").length;
      yield* setMission(() => ({ status: "finished", reason: undefined }));
      yield* announce(`Mission finished: ${merged} of ${tasks.length} tasks merged`);
      return;
    }
    const closed =
      (yield* Clock.currentTimeMillis) >= Date.parse(mission.deadline)
        ? "The mission's time is up."
        : (yield* rootExists)
          ? null
          : `${root} is not reachable.`;
    if (closed !== null) {
      // What runs may finish; the mission stops once it has.
      if (!tasks.some(inProgress)) yield* halt("paused", closed);
      return;
    }
    let held: string | undefined;
    while (held === undefined) {
      const task = nextTask((yield* current).tasks);
      if (task === undefined) break;
      held = (yield* launch(task)) ?? undefined;
    }
    if (held !== mission.reason) yield* setMission(() => ({ reason: held }));
    if (held !== undefined) yield* follow(RECHECK, Effect.sleep(RECHECK_EVERY));
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.gen(function* () {
            yield* Effect.logWarning("mission step failed", { cause });
            const error = Cause.squash(cause);
            yield* halt("paused", error instanceof Error ? error.message : String(error));
          }),
    ),
    Effect.catchCause((cause) => Effect.logError("mission could not be paused", { cause })),
  );

  /** A restart between a task's end and the removal of its worktree left the worktree behind. */
  const removeLeftovers = Effect.gen(function* () {
    const { mission, tasks } = yield* current;
    const directory = path.join(root, mission.missionId);
    const kept = new Set([
      checkPath(mission),
      ...tasks.flatMap((task) =>
        task.run !== undefined && task.status !== "merged" && task.status !== "cancelled"
          ? [task.run.worktree]
          : [],
      ),
    ]);
    const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
    for (const name of names) {
      const worktree = path.join(directory, name);
      if (!kept.has(worktree))
        yield* git.removeWorktree({ repoRoot: mission.repoRoot, path: worktree });
    }
  });

  /** Goes on with what a restart or a stop left in progress. */
  const adopt = current.pipe(
    Effect.flatMap(({ tasks }) =>
      Effect.forEach(tasks.filter(inProgress), (task) => followTask(task.taskId), {
        discard: true,
      }),
    ),
    Effect.andThen(wake),
  );

  yield* forkParked(
    Effect.gen(function* () {
      yield* control.withPermits(1)(
        Effect.gen(function* () {
          const state = yield* store.loadLatest;
          yield* SubscriptionRef.set(ref, state);
          if (state === null) return;
          if (state.mission.status !== "running") {
            // A restart in the middle of a stop left members the crew has picked up again.
            yield* settle;
          }
          yield* removeLeftovers;
          if (state.mission.status === "running") yield* adopt;
        }).pipe(
          Effect.catchCause((cause) => Effect.logError("mission could not be restored", { cause })),
        ),
      );
      yield* Deferred.succeed(loaded, undefined);
      return yield* Effect.forever(
        Queue.take(wakeups).pipe(Effect.andThen(control.withPermits(1)(step))),
      );
    }),
  );

  /** The chat, and the repository it works in. */
  const chatOf = Effect.fn("Mission.chatOf")(function* (threadId: ThreadId) {
    const shell = yield* snapshots
      .getThreadShellById(threadId)
      .pipe(Effect.orElseSucceed(() => Option.none<OrchestrationThreadShell>()));
    if (Option.isNone(shell)) return yield* fail("This chat is not available.");
    const cwd =
      shell.value.worktreePath ??
      Option.getOrUndefined(
        Option.map(
          yield* snapshots
            .getProjectShellById(shell.value.projectId)
            .pipe(Effect.orElseSucceed(() => Option.none())),
          (project) => project.workspaceRoot,
        ),
      );
    if (cwd === undefined) return yield* fail("This chat has no workspace.");
    return { cwd, repoRoot: yield* asMissionError(git.repositoryOf(cwd)) };
  });

  /** For a command about the mission: the state, once it is known the chat may give one. */
  const own = Effect.fn("Mission.own")(function* (threadId: ThreadId) {
    const { repoRoot } = yield* chatOf(threadId);
    const state = yield* SubscriptionRef.get(ref);
    if (state === null || state.mission.repoRoot !== repoRoot)
      return yield* fail("There is no mission in this repository.");
    return state;
  });

  /** Serial with the scheduler, and finished once begun even if the caller goes away. */
  const command = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
    Deferred.await(loaded).pipe(
      Effect.andThen(control.withPermits(1)(Effect.uninterruptible(asMissionError(effect)))),
    );

  const deadlineIn = (hours: number | undefined) =>
    DateTime.now.pipe(
      Effect.map((now) =>
        DateTime.formatIso(DateTime.add(now, { hours: hours ?? MISSION_DEFAULT_HOURS })),
      ),
    );

  const planned = (plan: MissionTaskPlan, taskId: string): MissionTask => ({
    taskId,
    title: plan.title,
    role: plan.role,
    small: plan.size === "small",
    task: plan.task,
    writeScope: plan.writeScope,
    verify: plan.verify,
    doneWhen: plan.doneWhen,
    status: "waiting",
    attempts: 0,
    attemptsAllowed: MISSION_ATTEMPTS,
    restarts: 0,
  });
  const judgePlan = (plans: ReadonlyArray<MissionTaskPlan>, existing: number) => {
    if (plans.length === 0) return fail("Give at least one task.");
    if (existing + plans.length > MISSION_MAX_TASKS)
      return fail(`A mission holds at most ${MISSION_MAX_TASKS} tasks.`);
    const open = plans.find((plan) => plan.writeScope.length === 0);
    return open === undefined
      ? Effect.void
      : fail(`"${open.title}" names no files it may change, so nothing could run beside it.`);
  };

  const start: MissionService["Service"]["start"] = (input) =>
    command(
      Effect.gen(function* () {
        const previous = yield* SubscriptionRef.get(ref);
        if (
          previous !== null &&
          (previous.mission.status === "running" || previous.mission.status === "paused")
        ) {
          return yield* fail(
            `"${previous.mission.title}" is ${previous.mission.status}. One mission runs at a time: finish or cancel it first.`,
          );
        }
        if (!(yield* rootExists)) return yield* fail(`${root} is not reachable.`);
        if (input.checks.length === 0)
          return yield* fail("Give at least one check. Unchecked work is never merged.");
        yield* judgePlan(input.tasks, 0);
        const { cwd, repoRoot } = yield* chatOf(input.threadId);
        const base = yield* git.resolve(cwd, "HEAD");
        const missionId = yield* uuid;
        const branch = `mission/${missionId.slice(0, 8)}`;
        yield* git.createBranch({ repoRoot, branch, sha: base });
        const mission: Mission = {
          missionId,
          title: input.title,
          leadThreadId: input.threadId,
          repoRoot,
          branch,
          base,
          tip: base,
          baseChecked: false,
          checks: input.checks,
          status: "running",
          deadline: yield* deadlineIn(input.hours),
          replans: 0,
          verdicts: [],
          createdAt: yield* nowIso,
        };
        const tasks = input.tasks.map((plan, index) => planned(plan, `t${index + 1}`));
        yield* setAll({ mission, tasks });
        yield* announce(`Mission started: ${tasks.length} tasks`);
        yield* wake;
        return mission;
      }),
    );

  const status: MissionService["Service"]["status"] = Effect.fn("Mission.status")(
    function* (threadId) {
      yield* Deferred.await(loaded);
      const { repoRoot } = yield* chatOf(threadId);
      const state = yield* SubscriptionRef.get(ref);
      return state?.mission.repoRoot === repoRoot ? state : null;
    },
  );

  const stop: MissionService["Service"]["stop"] = (input) =>
    command(
      Effect.gen(function* () {
        const { mission } = yield* own(input.threadId);
        const cancel = input.cancel === true;
        // Also while paused: that finishes a stop that could not end every member.
        if (mission.status !== "running" && mission.status !== "paused")
          return yield* fail(`The mission is ${mission.status}.`);
        yield* halt(cancel ? "cancelled" : "paused", "Stopped on request.");
        return (yield* current).mission;
      }),
    );

  const resume: MissionService["Service"]["resume"] = (input) =>
    command(
      Effect.gen(function* () {
        const { mission } = yield* own(input.threadId);
        if (mission.status !== "paused") return yield* fail(`The mission is ${mission.status}.`);
        const deadline = yield* deadlineIn(input.hours);
        const resumed = yield* setMission(() => ({
          status: "running",
          reason: undefined,
          leadThreadId: input.threadId,
          deadline,
          verdicts: [],
        }));
        yield* adopt;
        return resumed;
      }),
    );

  const replan: MissionService["Service"]["replan"] = (input) =>
    command(
      Effect.gen(function* () {
        const { mission, tasks } = yield* own(input.threadId);
        if (mission.status === "cancelled") return yield* fail("The mission is cancelled.");
        if (mission.replans >= MISSION_REPLANS)
          return yield* fail(`A mission can be replanned ${MISSION_REPLANS} times.`);
        yield* judgePlan(input.tasks, tasks.length);
        const all = [...tasks];
        const replaced: MissionTask[] = [];
        for (const plan of input.tasks) {
          const taskId = `t${all.length + 1}`;
          const task = planned(plan, taskId);
          if (plan.replaces === undefined) {
            all.push(task);
            continue;
          }
          const position = all.findIndex((old) => old.taskId === plan.replaces);
          const old = all[position];
          if (
            old === undefined ||
            (old.status !== "failed" && old.status !== "needs_you" && old.status !== "waiting")
          )
            return yield* fail(`${plan.replaces} is not a task that can be replaced.`);
          all[position] = { ...old, status: "cancelled", replacedBy: taskId };
          replaced.push(old);
          // A new name does not make it a new problem: what was tried counts, and it gets one more.
          all.push({
            ...task,
            attempts: old.attempts,
            attemptsAllowed: Math.max(old.attemptsAllowed, old.attempts + 1),
          });
        }
        // Tasks in progress change on their own, so only what this decided is written over them.
        yield* writing.withPermits(1)(
          Effect.gen(function* () {
            const now = yield* current;
            const merged = {
              mission: {
                ...now.mission,
                replans: now.mission.replans + 1,
                status:
                  now.mission.status === "finished" ? ("running" as const) : now.mission.status,
              },
              tasks: all.map((task, index) =>
                index >= now.tasks.length || task.replacedBy !== undefined
                  ? task
                  : now.tasks[index]!,
              ),
            };
            yield* store.saveAll(merged);
            yield* SubscriptionRef.set(ref, merged);
          }),
        );
        yield* Effect.forEach(replaced, dropWorktree, { discard: true });
        yield* wake;
        return (yield* current).mission;
      }),
    );

  const openPullRequest: MissionService["Service"]["openPullRequest"] = (threadId) =>
    command(
      Effect.gen(function* () {
        const { mission, tasks } = yield* own(threadId);
        if (mission.status === "running") return yield* fail("The mission is still running.");
        if (!tasks.some((task) => task.status === "merged"))
          return yield* fail("No task was merged, so there is nothing to propose.");
        yield* acceptedTip();
        const cwd = checkPath(mission);
        yield* git.checkoutBranch({
          repoRoot: mission.repoRoot,
          path: cwd,
          branch: mission.branch,
        });
        const result = yield* gitManager.runStackedAction({
          actionId: yield* uuid,
          cwd,
          action: "create_pr",
          threadId,
        });
        const url = result.pr.url;
        if (url === undefined) return yield* fail("The pull request has no address.");
        yield* setMission(() => ({ pullRequestUrl: url }));
        return url;
      }),
    );

  return MissionService.of({
    start,
    status,
    stop,
    resume,
    replan,
    openPullRequest,
    changes: SubscriptionRef.changes(ref),
  });
});

export const layer = Layer.effect(MissionService, make);
