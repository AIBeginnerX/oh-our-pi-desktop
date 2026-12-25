import type { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { callingTurnStartedByExternalText } from "../../../assistantInbox/externalTurn.ts";
import { MissionError, MissionService } from "../../../mission/MissionService.ts";
import { MISSION_REPLANS } from "../../../mission/missionPolicy.ts";
import type { MissionState } from "../../../mission/missionStore.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectionTurnRepository } from "../../../persistence/Services/ProjectionTurns.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { isCrewMember } from "../threads/readThreadMessages.ts";
import { MissionToolkit } from "./tools.ts";

/** The first line names the failure and the end of a log says why; the rest is in the worktree. */
const PROBLEM_MAX = 600;
const clip = (text: string) =>
  text.length <= PROBLEM_MAX
    ? text
    : `${text.slice(0, PROBLEM_MAX / 3)}\n…\n${text.slice((-PROBLEM_MAX * 2) / 3)}`;

const summarize = ({ mission, tasks }: MissionState) => {
  const counts: Record<string, number> = {};
  for (const { status } of tasks) counts[status] = (counts[status] ?? 0) + 1;
  return {
    title: mission.title,
    status: mission.status,
    ...(mission.reason === undefined ? {} : { reason: mission.reason }),
    branch: mission.branch,
    deadline: mission.deadline,
    replansLeft: MISSION_REPLANS - mission.replans,
    ...(mission.pullRequestUrl === undefined ? {} : { pullRequestUrl: mission.pullRequestUrl }),
    counts,
    tasks: tasks.map((task) => ({
      taskId: task.taskId,
      title: task.title,
      status: task.status,
      attempts: task.attempts,
      ...(task.run?.model === undefined ? {} : { model: task.run.model }),
      ...(task.problem === undefined ? {} : { problem: clip(task.problem) }),
      ...(task.outsideScope === undefined ? {} : { outsideScope: task.outsideScope }),
      ...(task.replacedBy === undefined ? {} : { replacedBy: task.replacedBy }),
    })),
  };
};

const make = Effect.gen(function* () {
  const missions = yield* MissionService;
  const snapshots = yield* ProjectionSnapshotQuery;
  const turns = yield* ProjectionTurnRepository;
  const caller = McpInvocationContext.requireMcpCapability("crew").pipe(
    Effect.map(({ threadId }) => threadId),
  );

  /** A chat a person leads: not a member of any crew, and not a turn outside text began. */
  const leader = Effect.gen(function* () {
    const threadId = yield* caller;
    const unverified = () => new MissionError({ reason: "Could not verify the calling turn." });
    const shell = yield* snapshots.getThreadShellById(threadId).pipe(Effect.mapError(unverified));
    if (Option.isNone(shell)) return yield* unverified();
    if (isCrewMember(shell.value))
      return yield* new MissionError({ reason: "Only the chat that leads can change a mission." });
    const external = yield* callingTurnStartedByExternalText(snapshots, turns, threadId).pipe(
      Effect.mapError(unverified),
    );
    if (external)
      return yield* new MissionError({
        reason:
          "A turn started by an assistant room message or assistant reply cannot change a mission.",
      });
    return threadId;
  });

  const summaryFor = (threadId: ThreadId) =>
    missions
      .status(threadId)
      .pipe(
        Effect.flatMap((state) =>
          state === null
            ? Effect.fail(new MissionError({ reason: "There is no mission in this repository." }))
            : Effect.succeed(summarize(state)),
        ),
      );

  return MissionToolkit.of({
    mission_start: (input) =>
      leader.pipe(
        Effect.tap((threadId) => missions.start({ threadId, ...input })),
        Effect.flatMap(summaryFor),
      ),
    mission_status: () =>
      caller.pipe(
        Effect.flatMap(missions.status),
        Effect.map((state) => ({ mission: state === null ? null : summarize(state) })),
      ),
    mission_stop: (input) =>
      leader.pipe(
        Effect.tap((threadId) => missions.stop({ threadId, cancel: input.cancel })),
        Effect.flatMap(summaryFor),
      ),
    mission_resume: (input) =>
      leader.pipe(
        Effect.tap((threadId) => missions.resume({ threadId, hours: input.hours })),
        Effect.flatMap(summaryFor),
      ),
    mission_replan: (input) =>
      leader.pipe(
        Effect.tap((threadId) => missions.replan({ threadId, tasks: input.tasks })),
        Effect.flatMap(summaryFor),
      ),
    mission_open_pr: () =>
      leader.pipe(
        Effect.flatMap(missions.openPullRequest),
        Effect.map((url) => ({ url })),
      ),
  });
});

export const MissionToolkitHandlersLive = MissionToolkit.toLayer(make);
