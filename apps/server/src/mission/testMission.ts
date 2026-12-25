/**
 * A mission scheduler on a real git repository and a real SQLite file, with a scripted crew. Used by
 * the scheduler tests and by the kill test, which runs it in a process of its own.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerConfig from "../config.ts";
import * as CrewService from "../crew/CrewService.ts";
import * as GitManager from "../git/GitManager.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { makeSqlitePersistenceLive } from "../persistence/Layers/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import type { MissionState } from "./missionStore.ts";
import * as MissionService from "./MissionService.ts";

export const LEAD = ThreadId.make("lead-1");

type Outcome = CrewService.MissionTaskOutcome;
type Ended = Extract<Outcome, { readonly kind: "ended" }>;
export const ended = (status: Ended["status"], extra: Partial<Ended> = {}): Ended => ({
  kind: "ended",
  status,
  result: null,
  model: "test model",
  restarted: false,
  ...extra,
});

/** What a member does with a task: write files into its worktree, then say how it went. */
export type Member = (
  input: CrewService.MissionTaskInput,
  write: (file: string, text: string) => Effect.Effect<void>,
) => Effect.Effect<Ended>;

/** The member most tests want: it makes the one file its write scope names, and is done. */
export const writesItsFile: Member = (input, write) =>
  write(input.writeScope[0]!, `${input.title}\n`).pipe(Effect.as(ended("completed")));

/**
 * The crew as the scheduler sees it. `running` outlives a scheduler, as the crew's own record does;
 * `forget` is what a restart does to a member.
 */
export const makeFakeCrew = (member: Member) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const scope = yield* Effect.scope;
    const running = new Map<string, Deferred.Deferred<Outcome>>();
    const started: CrewService.MissionTaskInput[] = [];
    const stopped: string[] = [];
    /** Set, the crew refuses to start anything for lack of quota. */
    const quota = { left: true };
    const state = { member };
    const layer = Layer.mock(CrewService.CrewService)({
      startMissionTask: (input) =>
        Effect.gen(function* () {
          if (!quota.left) return { kind: "no-headroom", reason: "No subscription left." } as const;
          const outcome = yield* Deferred.make<Outcome>();
          running.set(input.taskId, outcome);
          started.push(input);
          const write = (file: string, text: string) =>
            Effect.gen(function* () {
              const target = path.join(input.worktree.path, file);
              yield* fs.makeDirectory(path.dirname(target), { recursive: true });
              yield* fs.writeFileString(target, text);
            }).pipe(Effect.orDie);
          yield* state.member(input, write).pipe(
            Effect.flatMap((result) => Deferred.succeed(outcome, result)),
            Effect.forkIn(scope),
          );
          return { kind: "started", model: "test model" } as const;
        }),
      missionTaskOutcome: (taskId) => {
        const outcome = running.get(taskId);
        return outcome === undefined
          ? Effect.succeed({ kind: "unknown" } as const)
          : Deferred.await(outcome);
      },
      stopMissionTasks: (taskIds) =>
        Effect.forEach(
          taskIds,
          (taskId) => {
            stopped.push(taskId);
            const outcome = running.get(taskId);
            return outcome === undefined
              ? Effect.void
              : Deferred.succeed(outcome, ended("interrupted"));
          },
          { discard: true },
        ).pipe(Effect.as([])),
    });
    return { layer, running, started, stopped, quota, state };
  });

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({ operation: "testMission", cwd, args });
    return result.stdout.trim();
  });

/** A repository with one commit, next to an empty directory for the server's state. */
export const makeRepo = Effect.fn("testMission.makeRepo")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repo = path.join(root, "repo");
  yield* fs.makeDirectory(repo, { recursive: true });
  yield* git(repo, ["init", "-b", "main"]);
  yield* git(repo, ["config", "user.name", "Test"]);
  yield* git(repo, ["config", "user.email", "test@test.com"]);
  yield* fs.writeFileString(path.join(repo, "a.txt"), "one\n");
  yield* git(repo, ["add", "."]);
  yield* git(repo, ["commit", "-m", "initial"]);
});

const databaseOf = (root: string) => `${root}/base/mission-test.sqlite`;

const platform = (root: string) =>
  Layer.mergeAll(GitVcsDriver.layer, ProcessRunner.layer).pipe(
    Layer.provideMerge(ServerConfig.layerTest(root, `${root}/base`)),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(NodeServices.layer),
  );

export type FakeCrew = Effect.Success<ReturnType<typeof makeFakeCrew>>;

/** Starts a scheduler on what `root` holds; `close` is an orderly shutdown of it. */
export const startScheduler = Effect.fn("testMission.startScheduler")(function* (
  root: string,
  crew: FakeCrew,
) {
  const activities: string[] = [];
  const pullRequests: Array<{ readonly cwd: string; readonly branch: string }> = [];
  const services = Layer.mergeAll(
    crew.layer,
    Layer.mock(ProjectionSnapshotQuery)({
      getProjectShellById: () => Effect.succeed(Option.none()),
      getThreadShellById: (threadId) =>
        Effect.succeed(
          Option.some({
            id: threadId,
            projectId: ProjectId.make("project-1"),
            title: "Lead",
            modelSelection: { instanceId: ProviderInstanceId.make("p"), model: "m" },
            worktreePath: `${root}/repo`,
          } as never),
        ),
    }),
    Layer.mock(OrchestrationEngineService)({
      subscribeDomainEvents: Effect.succeed(Stream.empty),
      dispatch: (command) =>
        Effect.sync(() => {
          if (command.type === "thread.activity.append") activities.push(command.activity.summary);
          return { sequence: 1 };
        }),
    }),
    Layer.effect(
      GitManager.GitManager,
      Effect.gen(function* () {
        const driver = yield* GitVcsDriver.GitVcsDriver;
        return {
          runStackedAction: (input: { readonly cwd: string }) =>
            driver
              .execute({
                operation: "testMission.pr",
                cwd: input.cwd,
                args: ["symbolic-ref", "--short", "HEAD"],
              })
              .pipe(
                Effect.map((result) => {
                  pullRequests.push({ cwd: input.cwd, branch: result.stdout.trim() });
                  return { pr: { status: "created", url: "https://example.test/pr/1" } };
                }),
              ),
        } as never;
      }),
    ),
  );
  const scope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
  const context = yield* Layer.buildWithScope(
    MissionService.layer.pipe(
      Layer.provide(services),
      Layer.provide(makeSqlitePersistenceLive(databaseOf(root))),
      Layer.provideMerge(platform(root)),
    ),
    scope,
  );
  const mission = Context.get(context, MissionService.MissionService);
  /** Resolves at the first state the condition holds for, the present one included. */
  const until = (condition: (state: MissionState) => boolean) =>
    mission.changes.pipe(
      Stream.filter((state): state is MissionState => state !== null && condition(state)),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  return {
    mission,
    until,
    activities,
    pullRequests,
    /** Runs SQL on the scheduler's own database, from a connection of its own. */
    sql: (statement: string) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql.unsafe(statement);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databaseOf(root) }))),
    git: (args: ReadonlyArray<string>) =>
      git(`${root}/repo`, args).pipe(Effect.provideContext(context)),
    close: Scope.close(scope, Exit.void),
  };
});
export type Scheduler = Effect.Success<ReturnType<typeof startScheduler>>;

/** Where missions work; the feature is on while this exists. */
export const workRootOf = (root: string) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return path.join(config.stateDir, MissionService.MISSIONS_DIR);
  }).pipe(Effect.provide(platform(root)));

/** Makes the repository and turns missions on. */
export const prepare = Effect.fn("testMission.prepare")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* makeRepo(root).pipe(Effect.provide(platform(root)));
  yield* fs.makeDirectory(yield* workRootOf(root), { recursive: true });
});

export const taskInput = (
  file: string,
  extra: Partial<MissionService.MissionTaskPlan> = {},
): MissionService.MissionTaskPlan => ({
  title: `Make ${file}`,
  task: `Write ${file}.`,
  role: "worker",
  writeScope: [file],
  ...extra,
});
