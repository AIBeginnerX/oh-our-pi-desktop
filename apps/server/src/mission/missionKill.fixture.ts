/**
 * One life of a server with a mission, for missionKill.test.ts: starts or goes on with the mission
 * under `root` and kills itself, without any cleanup, at the moment `killAt` names.
 *
 *   node missionKill.fixture.ts <root> <status>:<n>   the n-th time a task gets that status
 *   node missionKill.fixture.ts <root> advanced       right after git moved the branch
 *   node missionKill.fixture.ts <root>                lives until the mission is over
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";

import { LEAD, makeFakeCrew, startScheduler, taskInput, writesItsFile } from "./testMission.ts";

const [root, killAt] = process.argv.slice(2) as [string, string | undefined];
const [killStatus, killCount] = killAt?.split(":") ?? [];

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  // The repository's hook reads this once it saw the branch move; see the test.
  yield* fs.writeFileString(`${root}/pid`, String(process.pid));
  if (killAt === "advanced") yield* fs.writeFileString(`${root}/armed`, "");
  const crew = yield* makeFakeCrew(writesItsFile);
  const { mission, until } = yield* startScheduler(root, crew);
  const seen = new Map<string, string>();
  let count = 0;
  yield* mission.changes.pipe(
    Stream.runForEach((state) =>
      Effect.sync(() => {
        for (const task of state?.tasks ?? []) {
          if (seen.get(task.taskId) === task.status) continue;
          const isNew = seen.has(task.taskId) || state!.mission.verdicts.length === 0;
          seen.set(task.taskId, task.status);
          if (isNew && task.status === killStatus && ++count === Number(killCount))
            process.kill(process.pid, "SIGKILL");
        }
      }),
    ),
    Effect.forkScoped,
  );
  if ((yield* mission.status(LEAD)) === null) {
    yield* mission.start({
      threadId: LEAD,
      title: "Fifty files",
      tasks: Array.from({ length: 50 }, (_, index) => {
        const file = `file-${index + 1}.txt`;
        return taskInput(file, { verify: `test -f ${file}` });
      }),
      checks: ["test -f a.txt"],
    });
  }
  const { tasks } = yield* until((state) => state.mission.status !== "running");
  process.stdout.write(tasks.map(({ status }) => status).join());
});

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)));
