// @effect-diagnostics nodeBuiltinImport:off - the test kills a real server process.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { prepare } from "./testMission.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

/** Kills the server between the branch moving and that being saved. */
const HOOK = (root: string) => `#!/bin/sh
if [ "$1" = committed ] && [ -f ${root}/armed ] && grep -q refs/heads/mission/; then
  rm ${root}/armed
  kill -9 "$(cat ${root}/pid)"
fi
exit 0
`;

/** Every state a task passes through, early and late, and the gap no state shows. */
const KILLS = [
  "running:3",
  "checking:4",
  "merging:3",
  "advanced",
  "merged:5",
  "running:6",
  "advanced",
  "checking:5",
  "merging:6",
];

it.live(
  "loses and repeats nothing when the server is killed at every stage of fifty tasks",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-kill-" }));
      const repo = `${root}/repo`;
      yield* prepare(root);
      const hook = `${repo}/.git/hooks/reference-transaction`;
      yield* fs.makeDirectory(NodePath.dirname(hook), { recursive: true });
      yield* fs.writeFileString(hook, HOOK(root), { mode: 0o755 });

      const live = (...killAt: ReadonlyArray<string>) =>
        Effect.promise(() =>
          execFile(
            process.execPath,
            [NodePath.join(import.meta.dirname, "missionKill.fixture.ts"), root, ...killAt],
            { timeout: 60_000 },
          ).then(
            ({ stdout }) => ({ signal: null, stdout, stderr: "" }),
            (error: { signal: string | null; stdout: string; stderr: string }) => error,
          ),
        );
      for (const killAt of KILLS) {
        const { signal, stdout, stderr } = yield* live(killAt);
        assert.strictEqual(signal, "SIGKILL", `${killAt}: ${stdout}${stderr}`);
      }
      const { signal, stdout, stderr } = yield* live();
      assert.isNull(signal, `${stdout}${stderr}`);
      assert.deepStrictEqual(
        stdout.split(","),
        Array.from({ length: 50 }, () => "merged"),
      );

      const git = (...args: ReadonlyArray<string>) =>
        Effect.promise(() => execFile("git", ["-C", repo, ...args])).pipe(
          Effect.map((result) => result.stdout.trim().split("\n")),
        );
      const [branch] = yield* git("for-each-ref", "--format=%(refname)", "refs/heads/mission/");
      const names = Array.from({ length: 50 }, (_, index) => `file-${index + 1}.txt`);
      assert.sameMembers(
        yield* git("log", "--format=%s", `main..${branch}`),
        names.map((name) => `Make ${name}`),
      );
      assert.sameMembers(yield* git("ls-tree", "--name-only", branch!), ["a.txt", ...names]);
      // Only the chat's checkout and the one for checks are left.
      assert.strictEqual((yield* git("worktree", "list")).length, 2);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  120_000,
);
