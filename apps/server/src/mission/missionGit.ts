/**
 * The git side of a mission: a finished task becomes one commit on top of the mission branch, and
 * the branch moves only to a commit whose checks passed.
 *
 * Nothing here touches a working tree a person uses. Combining happens in the object store
 * (`merge-tree`, `commit-tree`), checks run in one worktree that is kept for them, and the branch
 * moves by `update-ref` with the value it is expected to have.
 *
 * @module missionGit
 */
import { GitCommandError } from "@t3tools/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeCrewTodoChecks } from "../crew/crewTodoChecks.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

const GIT_TIMEOUT_MS = 5 * 60_000;
/** A mission check may be a whole test suite, so it gets longer than a crew checklist item. */
const CHECK_TIMEOUT: Duration.Input = "20 minutes";
/** Stands for the changed files that still exist, shell-quoted; see `check`. */
const CHANGED_FILES_TOKEN = "{files}";

const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
const nulSeparated = (text: string) => text.split("\0").filter((part) => part !== "");

type MissionCombineResult =
  | { readonly kind: "candidate"; readonly sha: string }
  | { readonly kind: "conflict"; readonly files: ReadonlyArray<string> };

type MissionCheckResult =
  | { readonly kind: "passed" }
  | { readonly kind: "failed"; readonly command: string; readonly detail: string };

export const makeMissionGit = Effect.gen(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { runCommand } = yield* makeCrewTodoChecks;

  const execute = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    allowNonZeroExit = false,
  ) =>
    git.execute({
      operation: `MissionGit.${operation}`,
      cwd,
      args,
      timeoutMs: GIT_TIMEOUT_MS,
      allowNonZeroExit,
    });
  const output = (operation: string, cwd: string, args: ReadonlyArray<string>) =>
    execute(operation, cwd, args).pipe(Effect.map((result) => result.stdout.trim()));

  const branchRef = (branch: string) => `refs/heads/${branch}`;
  const NO_REF = "0".repeat(40);

  const resolve = (repoRoot: string, ref: string) =>
    output("resolve", repoRoot, ["rev-parse", "--verify", `${ref}^{commit}`]);

  /** The repository's own directory, which outlives any worktree `cwd` may be in. */
  const repositoryOf = (cwd: string) =>
    output("repositoryOf", cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).pipe(
      Effect.map((commonDir) => path.dirname(commonDir)),
    );

  const branchTip = (input: { readonly repoRoot: string; readonly branch: string }) =>
    resolve(input.repoRoot, branchRef(input.branch));

  /** Makes the mission branch; fails when a branch of that name exists. */
  const createBranch = (input: {
    readonly repoRoot: string;
    readonly branch: string;
    readonly sha: string;
  }) =>
    execute("createBranch", input.repoRoot, [
      "update-ref",
      branchRef(input.branch),
      input.sha,
      NO_REF,
    ]).pipe(Effect.asVoid);

  /** Moves the mission branch; fails when it is not where the caller believes it is. */
  const advance = (input: {
    readonly repoRoot: string;
    readonly branch: string;
    readonly from: string;
    readonly to: string;
  }) =>
    execute("advance", input.repoRoot, [
      "update-ref",
      branchRef(input.branch),
      input.to,
      input.from,
    ]).pipe(Effect.asVoid);

  /** Whether the mission branch already holds this commit; what a restart asks about a candidate. */
  const contains = (input: {
    readonly repoRoot: string;
    readonly branch: string;
    readonly sha: string;
  }) =>
    execute(
      "contains",
      input.repoRoot,
      ["merge-base", "--is-ancestor", input.sha, branchRef(input.branch)],
      true,
    ).pipe(Effect.map((result) => result.exitCode === 0));

  /**
   * Everything a member changed since `base`, new files included, as one commit on `base`. It is
   * read from the files, so commits the member made itself are covered too. Null when nothing
   * changed.
   */
  const commitTask = Effect.fn("MissionGit.commitTask")(function* (input: {
    readonly worktree: string;
    readonly base: string;
    readonly message: string;
  }) {
    yield* execute("stage", input.worktree, ["add", "-A"]);
    const tree = yield* output("writeTree", input.worktree, ["write-tree"]);
    if (tree === (yield* output("baseTree", input.worktree, ["rev-parse", `${input.base}^{tree}`])))
      return null;
    return yield* output("commitTask", input.worktree, [
      "commit-tree",
      tree,
      "-p",
      input.base,
      "-m",
      input.message,
    ]);
  });

  /** Puts a task's changes on top of `tip` as one commit, without moving any branch. */
  const combine = Effect.fn("MissionGit.combine")(function* (input: {
    readonly repoRoot: string;
    readonly tip: string;
    readonly base: string;
    readonly commit: string;
    readonly message: string;
  }) {
    const merged = yield* execute(
      "mergeTree",
      input.repoRoot,
      [
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        "-z",
        `--merge-base=${input.base}`,
        input.tip,
        input.commit,
      ],
      true,
    );
    const [tree, ...files] = nulSeparated(merged.stdout);
    if (merged.exitCode === 1)
      return { kind: "conflict", files: [...new Set(files)] } satisfies MissionCombineResult;
    if (merged.exitCode !== 0 || tree === undefined) {
      return yield* new GitCommandError({
        operation: "MissionGit.mergeTree",
        command: "git merge-tree",
        cwd: input.repoRoot,
        exitCode: merged.exitCode,
        detail: merged.stderr.trim() || "git merge-tree failed",
      });
    }
    const sha = yield* output("commitCandidate", input.repoRoot, [
      "commit-tree",
      tree,
      "-p",
      input.tip,
      "-m",
      input.message,
    ]);
    return { kind: "candidate", sha } satisfies MissionCombineResult;
  });

  /** Every path that differs between two commits; a rename counts as both of its names. */
  const changedFiles = (input: {
    readonly repoRoot: string;
    readonly from: string;
    readonly to: string;
    /** Leaves out paths `to` no longer has. */
    readonly existing?: boolean;
  }) =>
    execute("changedFiles", input.repoRoot, [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      ...(input.existing === true ? ["--diff-filter=d"] : []),
      input.from,
      input.to,
    ]).pipe(Effect.map((result) => nulSeparated(result.stdout)));

  /** A detached worktree on `sha`, for one member to work in. */
  const addWorktree = (input: {
    readonly repoRoot: string;
    readonly path: string;
    readonly sha: string;
  }) =>
    git
      .createWorktree({ cwd: input.repoRoot, refName: input.sha, path: input.path })
      .pipe(Effect.asVoid);

  /**
   * Removes a worktree. Best effort: a leftover directory only wastes disk. Never `worktree prune`:
   * that also forgets worktrees of the person's own whose disk is away.
   */
  const removeWorktree = (input: { readonly repoRoot: string; readonly path: string }) =>
    Effect.gen(function* () {
      const args = ["worktree", "remove", "--force", input.path];
      const { exitCode } = yield* execute("removeWorktree", input.repoRoot, args, true);
      if (exitCode !== 0 && (yield* fs.exists(input.path)))
        yield* Effect.logWarning("mission worktree is left over", { path: input.path });
    }).pipe(
      Effect.catch((error) => Effect.logWarning("mission worktree cleanup failed", { error })),
    );

  /** Puts the check worktree on `sha`. Ignored files stay, so installed dependencies survive. */
  const checkout = Effect.fn("MissionGit.checkout")(function* (input: {
    readonly repoRoot: string;
    readonly path: string;
    readonly sha: string;
  }) {
    if (yield* fs.exists(path.join(input.path, ".git"))) {
      yield* execute("checkout", input.path, ["checkout", "--force", "--detach", input.sha]);
      yield* execute("clean", input.path, ["clean", "-fd"]);
      return;
    }
    // Git may still know the path from before the directory was lost.
    yield* removeWorktree(input);
    yield* addWorktree(input);
  });

  /** Puts the check worktree on the mission branch itself, which is what a push reads. */
  const checkoutBranch = Effect.fn("MissionGit.checkoutBranch")(function* (input: {
    readonly repoRoot: string;
    readonly path: string;
    readonly branch: string;
  }) {
    yield* checkout({ ...input, sha: branchRef(input.branch) });
    yield* execute("checkoutBranch", input.path, ["checkout", input.branch]);
  });

  /**
   * Runs the commands on `sha` in the check worktree, in order, up to the first that fails. A
   * command with `{files}` gets the files changed since `from`; with none left to name, it is
   * skipped, since most tools read "no files" as "everything". Tracked files are put back before
   * each command, so one that rewrites them (a formatter, an install that touches the lockfile)
   * cannot make a later one pass on something other than `sha`.
   */
  const check = Effect.fn("MissionGit.check")(function* (input: {
    readonly repoRoot: string;
    readonly path: string;
    readonly from: string;
    readonly sha: string;
    readonly commands: ReadonlyArray<string>;
  }) {
    yield* checkout(input);
    const files = yield* changedFiles({
      repoRoot: input.repoRoot,
      from: input.from,
      to: input.sha,
      existing: true,
    });
    for (const command of input.commands) {
      if (command.includes(CHANGED_FILES_TOKEN) && files.length === 0) continue;
      yield* execute("restore", input.path, ["checkout", "--force", "--detach", input.sha]);
      const result = yield* runCommand({
        cwd: input.path,
        command: command.replaceAll(CHANGED_FILES_TOKEN, () => files.map(quote).join(" ")),
        timeout: CHECK_TIMEOUT,
      });
      if (result.kind === "passed") continue;
      return {
        kind: "failed",
        command,
        detail:
          result.kind === "error"
            ? result.message
            : result.kind === "timeout"
              ? `Timed out.\n${result.tail}`
              : `Exit code ${result.exitCode}.\n${result.tail}`,
      } satisfies MissionCheckResult;
    }
    return { kind: "passed" } satisfies MissionCheckResult;
  });

  return {
    repositoryOf,
    resolve,
    branchTip,
    createBranch,
    advance,
    contains,
    commitTask,
    combine,
    changedFiles,
    addWorktree,
    checkoutBranch,
    check,
    removeWorktree,
  };
});
