import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { makeMissionGit } from "./missionGit.ts";

const TestLayer = Layer.mergeAll(GitVcsDriver.layer, ProcessRunner.layer).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mission-git-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(NodeServices.layer),
);

const BRANCH = "mission/test";

/** A repository with one commit, a mission branch on it, and helpers that act like crew members. */
const makeRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const mission = yield* makeMissionGit;
  // Real paths: macOS hands out temp directories behind a symlink.
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "t3-mission-repo-" }),
  );
  const work = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "t3-mission-work-" }),
  );
  const run = (args: ReadonlyArray<string>, cwd = root) =>
    git
      .execute({ operation: "missionGit.test", cwd, args })
      .pipe(Effect.map((result) => result.stdout.trim()));
  yield* run(["init", "-b", "main"]);
  yield* run(["config", "user.name", "Test"]);
  yield* run(["config", "user.email", "test@test.com"]);
  yield* fs.writeFileString(path.join(root, "a.txt"), "one\ntwo\nthree\n");
  yield* run(["add", "."]);
  yield* run(["commit", "-m", "initial"]);
  const start = yield* run(["rev-parse", "HEAD"]);
  yield* mission.createBranch({ repoRoot: root, branch: BRANCH, sha: start });

  const verifyPath = path.join(work, "verify");
  const tip = () => run(["rev-parse", BRANCH]);
  /** A member's worktree from `base` with `files` written into it. */
  const member = (name: string, base: string, files: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      const worktree = path.join(work, name);
      yield* run(["worktree", "add", "--detach", worktree, base]);
      for (const [file, text] of Object.entries(files))
        yield* fs.writeFileString(path.join(worktree, file), text);
      return worktree;
    });
  /** Everything between a finished member and the mission branch. */
  const integrate = (worktree: string, base: string, checks: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const commit = yield* mission.commitTask({ worktree, base, message: "task" });
      if (commit === null) return { kind: "unchanged" } as const;
      const from = yield* tip();
      const combined = yield* mission.combine({
        repoRoot: root,
        tip: from,
        base,
        commit,
        message: "task",
      });
      if (combined.kind === "conflict") return combined;
      const checked = yield* mission.check({
        repoRoot: root,
        path: verifyPath,
        from,
        sha: combined.sha,
        commands: checks,
      });
      if (checked.kind === "failed") return checked;
      yield* mission.advance({ repoRoot: root, branch: BRANCH, from, to: combined.sha });
      return { kind: "landed", sha: combined.sha } as const;
    });
  return { fs, path, git: run, mission, root, work, start, tip, member, integrate, verifyPath };
});

describe("missionGit", () => {
  it.layer(TestLayer)((it) => {
    it.effect("a later task sees a new file an earlier task made", () =>
      Effect.gen(function* () {
        const repo = yield* makeRepo;
        const first = yield* repo.member("first", repo.start, { "new.txt": "made by first\n" });
        const landed = yield* repo.integrate(first, repo.start, ["test -f new.txt"]);
        assert.strictEqual(landed.kind, "landed");

        const second = yield* repo.member("second", yield* repo.tip(), {});
        assert.strictEqual(
          yield* repo.fs.readFileString(repo.path.join(second, "new.txt")),
          "made by first\n",
        );
      }),
    );

    it.effect("a failed check leaves the branch where it was", () =>
      Effect.gen(function* () {
        const repo = yield* makeRepo;
        const task = yield* repo.member("task", repo.start, { "a.txt": "broken\n" });
        const result = yield* repo.integrate(task, repo.start, [
          "true",
          "echo no good >&2; exit 3",
          "touch ran-after-failure",
        ]);
        assert.strictEqual(result.kind, "failed");
        if (result.kind !== "failed") return;
        assert.include(result.detail, "Exit code 3");
        assert.include(result.detail, "no good");
        assert.strictEqual(yield* repo.tip(), repo.start);
        assert.isFalse(yield* repo.fs.exists(repo.path.join(repo.verifyPath, "ran-after-failure")));
      }),
    );

    it.effect("checks run on the combined result, not on the task alone", () =>
      Effect.gen(function* () {
        const repo = yield* makeRepo;
        // Each task alone passes; only both together leave two files.
        const check = ["test $(ls part-* | wc -l) -lt 2"];
        const one = yield* repo.member("one", repo.start, { "part-1": "" });
        const two = yield* repo.member("two", repo.start, { "part-2": "" });
        const first = yield* repo.integrate(one, repo.start, check);
        assert.strictEqual(first.kind, "landed");
        const tip = yield* repo.tip();
        const second = yield* repo.integrate(two, repo.start, check);
        assert.strictEqual(second.kind, "failed");
        assert.strictEqual(yield* repo.tip(), tip);
      }),
    );

    it.effect("a conflict names its files and leaves the branch where it was", () =>
      Effect.gen(function* () {
        const repo = yield* makeRepo;
        const one = yield* repo.member("one", repo.start, { "a.txt": "ONE\ntwo\nthree\n" });
        const two = yield* repo.member("two", repo.start, { "a.txt": "uno\ntwo\nthree\n" });
        yield* repo.integrate(one, repo.start, []);
        const tip = yield* repo.tip();
        const result = yield* repo.integrate(two, repo.start, []);
        assert.deepStrictEqual(result, { kind: "conflict", files: ["a.txt"] });
        assert.strictEqual(yield* repo.tip(), tip);
      }),
    );

    it.effect("work a member committed itself is taken, and no work is no commit", () =>
      Effect.gen(function* () {
        const repo = yield* makeRepo;
        const task = yield* repo.member("task", repo.start, { "own.txt": "committed\n" });
        yield* repo.git(["add", "-A"], task);
        yield* repo.git(["commit", "-m", "mine"], task);
        yield* repo.fs.writeFileString(repo.path.join(task, "later.txt"), "not committed\n");
        const landed = yield* repo.integrate(task, repo.start, []);
        assert.strictEqual(landed.kind, "landed");
        assert.deepStrictEqual((yield* repo.git(["ls-tree", "--name-only", BRANCH])).split("\n"), [
          "a.txt",
          "later.txt",
          "own.txt",
        ]);
        // One task is one commit on the branch, however many the member made.
        assert.strictEqual(
          yield* repo.git(["rev-list", "--count", `${repo.start}..${BRANCH}`]),
          "1",
        );

        const idle = yield* repo.member("idle", repo.start, {});
        assert.deepStrictEqual(yield* repo.integrate(idle, repo.start, []), { kind: "unchanged" });
      }),
    );

    it.effect("the branch does not move when it is not where the caller believes", () =>
      Effect.gen(function* () {
        const repo = yield* makeRepo;
        const one = yield* repo.member("one", repo.start, { "one.txt": "" });
        const landed = yield* repo.integrate(one, repo.start, []);
        assert.strictEqual(landed.kind, "landed");
        const tip = yield* repo.tip();
        const result = yield* Effect.exit(
          repo.mission.advance({
            repoRoot: repo.root,
            branch: BRANCH,
            from: repo.start,
            to: repo.start,
          }),
        );
        assert.strictEqual(result._tag, "Failure");
        assert.strictEqual(yield* repo.tip(), tip);
      }),
    );

    it.effect("after a restart a candidate is told apart by whether the branch holds it", () =>
      Effect.gen(function* () {
        const repo = yield* makeRepo;
        const one = yield* repo.member("one", repo.start, { "one.txt": "" });
        const commit = yield* repo.mission.commitTask({
          worktree: one,
          base: repo.start,
          message: "one",
        });
        const candidate = yield* repo.mission.combine({
          repoRoot: repo.root,
          tip: repo.start,
          base: repo.start,
          commit: commit!,
          message: "one",
        });
        assert.strictEqual(candidate.kind, "candidate");
        if (candidate.kind !== "candidate") return;
        const held = () =>
          repo.mission.contains({ repoRoot: repo.root, branch: BRANCH, sha: candidate.sha });
        assert.isFalse(yield* held());
        yield* repo.mission.advance({
          repoRoot: repo.root,
          branch: BRANCH,
          from: repo.start,
          to: candidate.sha,
        });
        assert.isTrue(yield* held());
      }),
    );

    it.effect(
      "{files} names the changed files that still exist, and no files skips the check",
      () =>
        Effect.gen(function* () {
          const repo = yield* makeRepo;
          const task = yield* repo.member("task", repo.start, { "it's new.txt": "x\n" });
          yield* repo.fs.remove(repo.path.join(task, "a.txt"));
          const landed = yield* repo.integrate(task, repo.start, [
            `test "$(printf '%s|' {files})" = "it's new.txt|"`,
          ]);
          assert.strictEqual(landed.kind, "landed");

          const removal = yield* repo.member("removal", yield* repo.tip(), {});
          yield* repo.fs.remove(repo.path.join(removal, "it's new.txt"));
          const skipped = yield* repo.integrate(removal, yield* repo.tip(), ["false {files}"]);
          assert.strictEqual(skipped.kind, "landed");
        }),
    );

    it.effect("the check worktree keeps ignored files and drops what a failed check left", () =>
      Effect.gen(function* () {
        const repo = yield* makeRepo;
        const setup = yield* repo.member("setup", repo.start, { ".gitignore": "deps\n" });
        yield* repo.integrate(setup, repo.start, ["echo installed > deps"]);
        const tip = yield* repo.tip();
        const bad = yield* repo.member("bad", tip, { "bad.txt": "" });
        yield* repo.integrate(bad, tip, ["touch leftover; echo changed > a.txt; false"]);
        const good = yield* repo.member("good", tip, { "good.txt": "" });
        const landed = yield* repo.integrate(good, tip, [
          "test -f deps && test ! -e leftover && test ! -e bad.txt && grep -q one a.txt",
        ]);
        assert.strictEqual(landed.kind, "landed");
      }),
    );
  });
});
