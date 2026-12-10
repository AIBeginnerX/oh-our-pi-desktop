// @effect-diagnostics nodeBuiltinImport:off - FileSystem cannot create a FIFO.
import * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import type { ReadOnlySessionFilePolicyContext } from "./readOnlySessionFilePolicy.ts";
import * as WorkspaceFileSystem from "./WorkspaceFileSystem.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";

const ProjectLayer = WorkspaceFileSystem.layer.pipe(
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
);

const TestLayer = Layer.empty.pipe(
  Layer.provideMerge(ProjectLayer),
  Layer.provideMerge(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
  Layer.provide(
    ServerConfig.ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-workspace-files-test-",
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3code-workspace-files-",
  });
});

const writeTextFile = Effect.fn("writeTextFile")(function* (
  cwd: string,
  relativePath: string,
  contents = "",
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const absolutePath = path.join(cwd, relativePath);
  yield* fileSystem
    .makeDirectory(path.dirname(absolutePath), { recursive: true })
    .pipe(Effect.orDie);
  yield* fileSystem.writeFileString(absolutePath, contents).pipe(Effect.orDie);
});

it.layer(TestLayer, { excludeTestServices: true })("WorkspaceFileSystemLive", (it) => {
  describe("readFile", () => {
    it.effect("reads UTF-8 files relative to the workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "src/index.ts", "export const answer = 42;\n");

        const result = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: "src/index.ts",
        });

        expect(result).toEqual({
          relativePath: "src/index.ts",
          contents: "export const answer = 42;\n",
          byteLength: 26,
          truncated: false,
        });
      }),
    );

    it.effect("reads host files outside the workspace root by absolute path", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        yield* writeTextFile(outsideDir, "cleanup-report.md", "# Report\n");
        const absolutePath = path.join(outsideDir, "cleanup-report.md");

        const result = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: absolutePath,
        });

        expect(result).toEqual({
          relativePath: absolutePath,
          contents: "# Report\n",
          byteLength: 9,
          truncated: false,
        });
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "confines restricted absolute reads to the real workspace root",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          const insidePath = path.join(cwd, "inside.txt");
          const outsidePath = path.join(outsideDir, "outside.txt");
          const linkedPath = path.join(cwd, "linked.txt");
          yield* writeTextFile(cwd, "inside.txt", "inside");
          yield* writeTextFile(outsideDir, "outside.txt", "outside");
          yield* fileSystem.symlink(outsidePath, linkedPath);

          const options = { workspaceOnly: true };
          const inside = yield* workspaceFileSystem.readFile(
            { cwd, relativePath: insidePath },
            options,
          );
          expect(inside.contents).toBe("inside");
          for (const relativePath of [outsidePath, linkedPath]) {
            const error = yield* workspaceFileSystem
              .readFile({ cwd, relativePath }, options)
              .pipe(Effect.flip);
            expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
            const outside = yield* workspaceFileSystem.readFile({ cwd, relativePath });
            expect(outside.contents).toBe("outside");
          }
        }),
    );

    describe("for a session without orchestration:operate", () => {
      const initGitRepository = Effect.fn("initGitRepository")(function* (
        cwd: string,
        files: ReadonlyArray<string> = [],
      ) {
        NodeChildProcess.execFileSync("git", ["init", "--quiet"], { cwd });
        if (files.length > 0) {
          NodeChildProcess.execFileSync("git", ["add", "--", ...files], { cwd });
        }
      });
      const makePolicy = Effect.fn("makePolicy")(function* () {
        return {
          homeDir: yield* makeTempDir,
          stateDirs: [yield* makeTempDir],
        };
      });
      const readAsReadOnly = (
        cwd: string,
        relativePath: string,
        policy: ReadOnlySessionFilePolicyContext,
      ) =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          return yield* workspaceFileSystem.readFile(
            { cwd, relativePath },
            { workspaceOnly: true, readOnlySession: policy },
          );
        });

      it.effect(
        "reads tracked and unignored files but refuses git metadata, secrets and ignored files",
        () =>
          Effect.gen(function* () {
            const cwd = yield* makeTempDir;
            const policy = yield* makePolicy();
            yield* writeTextFile(cwd, "src/index.ts", "tracked");
            yield* writeTextFile(cwd, "notes.md", "untracked");
            yield* writeTextFile(cwd, ".gitignore", "ignored.txt\n");
            yield* writeTextFile(cwd, "ignored.txt", "ignored");
            yield* writeTextFile(cwd, ".env", "TOKEN=SECRET-SENTINEL");
            yield* writeTextFile(cwd, "keys/server.pem", "SECRET-SENTINEL");
            yield* initGitRepository(cwd, ["src/index.ts"]);

            expect((yield* readAsReadOnly(cwd, "src/index.ts", policy)).contents).toBe("tracked");
            expect((yield* readAsReadOnly(cwd, "notes.md", policy)).contents).toBe("untracked");
            for (const relativePath of [
              ".git/config",
              ".GIT/HEAD",
              ".env",
              "keys/server.pem",
              "ignored.txt",
            ]) {
              const error = yield* readAsReadOnly(cwd, relativePath, policy).pipe(Effect.flip);
              expect(error._tag).toBe("WorkspaceFilePathEscapeError");
            }
          }),
      );

      it.effect("still reads the same files for a session that may operate", () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(cwd, ".gitignore", "ignored.txt\n");
          yield* writeTextFile(cwd, "ignored.txt", "ignored");
          yield* writeTextFile(cwd, ".env", "TOKEN=1");
          yield* initGitRepository(cwd);

          for (const relativePath of ["ignored.txt", ".env", ".git/config"]) {
            const result = yield* workspaceFileSystem.readFile(
              { cwd, relativePath },
              { workspaceOnly: true },
            );
            expect(result.byteLength).toBeGreaterThan(0);
          }
        }),
      );

      it.effect("refuses every file of a folder that is not a git repository", () =>
        Effect.gen(function* () {
          const cwd = yield* makeTempDir;
          const policy = yield* makePolicy();
          yield* writeTextFile(cwd, "plain.txt", "plain");

          const error = yield* readAsReadOnly(cwd, "plain.txt", policy).pipe(Effect.flip);
          expect(error._tag).toBe("WorkspaceFilePathEscapeError");
        }),
      );

      it.effect("refuses a workspace that is the home directory", () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const cwd = yield* makeTempDir;
          const stateDir = yield* makeTempDir;
          yield* writeTextFile(cwd, "a.txt", "a");
          yield* initGitRepository(cwd, ["a.txt"]);
          const homeDir = yield* fileSystem.realPath(cwd);

          const error = yield* readAsReadOnly(cwd, "a.txt", {
            homeDir,
            stateDirs: [stateDir],
          }).pipe(Effect.flip);
          expect(error._tag).toBe("WorkspaceFilePathEscapeError");
        }),
      );

      it.effect("refuses a file inside the server's state directory", () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const homeDir = yield* makeTempDir;
          yield* writeTextFile(cwd, "state/settings.json", "{}");
          yield* initGitRepository(cwd);
          const stateDir = path.join(yield* fileSystem.realPath(cwd), "state");

          const error = yield* readAsReadOnly(cwd, "state/settings.json", {
            homeDir,
            stateDirs: [stateDir],
          }).pipe(Effect.flip);
          expect(error._tag).toBe("WorkspaceFilePathEscapeError");
        }),
      );

      it.effect.skipIf(!symlinksSupported)("refuses a link that points into .git", () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const policy = yield* makePolicy();
          yield* initGitRepository(cwd);
          yield* fileSystem.symlink(
            path.join(cwd, ".git", "config"),
            path.join(cwd, "innocent.txt"),
          );

          const error = yield* readAsReadOnly(cwd, "innocent.txt", policy).pipe(Effect.flip);
          expect(error._tag).toBe("WorkspaceFilePathEscapeError");
        }),
      );
    });

    it.effect("does not disclose whether an outside file exists", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outside = yield* makeTempDir;
        const input = { cwd, relativePath: path.join(outside, "outside.txt") };
        const read = () =>
          workspaceFileSystem.readFile(input, { workspaceOnly: true }).pipe(Effect.flip);
        const missing = yield* read();
        yield* writeTextFile(outside, "outside.txt", "outside");
        const existing = yield* read();
        expect(missing._tag).toBe(existing._tag);
        expect(existing._tag).toBe("WorkspaceFilePathEscapeError");
      }),
    );

    // Needs mkfifo; Windows has no FIFOs to reject.
    it.effect.skipIf(HostProcessPlatform.defaultValue() === "win32")(
      "rejects a FIFO without blocking on open",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          const fifoPath = path.join(outsideDir, "pipe");
          yield* Effect.promise(
            () =>
              new Promise<void>((resolve, reject) =>
                NodeChildProcess.execFile("mkfifo", [fifoPath], (error) =>
                  error ? reject(error) : resolve(),
                ),
              ),
          );

          const error = yield* workspaceFileSystem
            .readFile({ cwd, relativePath: fifoPath })
            .pipe(Effect.flip);

          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspacePathNotFileError);
        }),
    );

    it.effect("rejects reads outside the workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;

        const error = yield* workspaceFileSystem
          .readFile({ cwd, relativePath: "../escape.md" })
          .pipe(Effect.flip);

        expect(error.message).toContain(
          "Workspace file path must be relative to the project root: ../escape.md",
        );
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "rejects symlinks that resolve outside the workspace root",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          yield* writeTextFile(outsideDir, "secret.txt", "outside\n");
          yield* fileSystem.symlink(
            path.join(outsideDir, "secret.txt"),
            path.join(cwd, "linked-secret.txt"),
          );

          const error = yield* workspaceFileSystem
            .readFile({ cwd, relativePath: "linked-secret.txt" })
            .pipe(Effect.flip);
          const resolvedWorkspaceRoot = yield* fileSystem.realPath(cwd);
          const resolvedPath = yield* fileSystem.realPath(path.join(outsideDir, "secret.txt"));

          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
          expect(error).toMatchObject({
            workspaceRoot: cwd,
            relativePath: "linked-secret.txt",
            resolvedWorkspaceRoot,
            resolvedPath,
          });
          expect("cause" in error).toBe(false);
        }),
    );

    it.effect("rejects directories without manufacturing an I/O cause", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* fileSystem.makeDirectory(path.join(cwd, "src"));

        const error = yield* workspaceFileSystem
          .readFile({ cwd, relativePath: "src" })
          .pipe(Effect.flip);
        const resolvedPath = yield* fileSystem.realPath(path.join(cwd, "src"));

        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspacePathNotFileError);
        expect(error).toMatchObject({
          workspaceRoot: cwd,
          relativePath: "src",
          resolvedPath,
        });
        expect("cause" in error).toBe(false);
      }),
    );

    it.effect("rejects binary files without leaking their contents into the error", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const absolutePath = path.join(cwd, "asset.bin");
        yield* fileSystem.writeFile(absolutePath, Uint8Array.from([0x61, 0, 0x62]));

        const error = yield* workspaceFileSystem
          .readFile({ cwd, relativePath: "asset.bin" })
          .pipe(Effect.flip);
        const resolvedPath = yield* fileSystem.realPath(absolutePath);

        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceBinaryFileError);
        expect(error).toMatchObject({
          workspaceRoot: cwd,
          relativePath: "asset.bin",
          resolvedPath,
        });
        expect("cause" in error).toBe(false);
        expect("contents" in error).toBe(false);
      }),
    );

    it.effect("preserves the real cause and path for I/O failures", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const resolvedPath = path.join(cwd, "missing.txt");

        const error = yield* workspaceFileSystem
          .readFile({ cwd, relativePath: "missing.txt" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileSystemOperationError);
        expect(error).toMatchObject({
          workspaceRoot: cwd,
          relativePath: "missing.txt",
          resolvedPath,
          operationPath: resolvedPath,
          operation: "realpath-target",
        });
        expect(error.cause).toBeInstanceOf(Error);
        expect((error.cause as NodeJS.ErrnoException).code).toBe("ENOENT");
      }),
    );
  });

  describe("writeFile", () => {
    it.effect("writes files relative to the workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const result = yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "plans/effect-rpc.md",
          contents: "# Plan\n",
        });
        const saved = yield* fileSystem
          .readFileString(path.join(cwd, "plans/effect-rpc.md"))
          .pipe(Effect.orDie);

        expect(result).toEqual({ relativePath: "plans/effect-rpc.md" });
        expect(saved).toBe("# Plan\n");
      }),
    );

    it.effect("rejects writes by absolute path", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        const absolutePath = path.join(outsideDir, "cleanup-report.md");

        const error = yield* workspaceFileSystem
          .writeFile({ cwd, relativePath: absolutePath, contents: "# Edited\n" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
      }),
    );

    it.effect("invalidates workspace entry search cache after writes", () =>
      Effect.gen(function* () {
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "src/existing.ts", "export {};\n");

        const beforeWrite = yield* workspaceEntries.list({ cwd });
        expect(beforeWrite.entries.some((entry) => entry.path === "plans/effect-rpc.md")).toBe(
          false,
        );

        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "plans/effect-rpc.md",
          contents: "# Plan\n",
        });

        const afterWrite = yield* workspaceEntries.list({ cwd });
        expect(afterWrite.entries).toEqual(
          expect.arrayContaining([expect.objectContaining({ path: "plans/effect-rpc.md" })]),
        );
        expect(afterWrite.truncated).toBe(false);
      }),
    );

    it.effect("rejects writes outside the workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const path = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;

        const error = yield* workspaceFileSystem
          .writeFile({
            cwd,
            relativePath: "../escape.md",
            contents: "# nope\n",
          })
          .pipe(Effect.flip);

        expect(error.message).toContain(
          "Workspace file path must be relative to the project root: ../escape.md",
        );

        const escapedPath = path.resolve(cwd, "..", "escape.md");
        const escapedStat = yield* fileSystem
          .stat(escapedPath)
          .pipe(Effect.orElseSucceed(() => null));
        expect(escapedStat).toBeNull();
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "rejects writes through a symlinked directory that resolves outside the workspace root",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          yield* fileSystem.symlink(outsideDir, path.join(cwd, "outside-link"));

          const error = yield* workspaceFileSystem
            .writeFile({ cwd, relativePath: "outside-link/report.md", contents: "# Escaped\n" })
            .pipe(Effect.flip);
          const resolvedWorkspaceRoot = yield* fileSystem.realPath(cwd);
          const resolvedPath = yield* fileSystem.realPath(outsideDir);

          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
          expect(error).toMatchObject({
            workspaceRoot: cwd,
            relativePath: "outside-link/report.md",
            resolvedWorkspaceRoot,
            resolvedPath,
          });
          expect("cause" in error).toBe(false);

          const escapedStat = yield* fileSystem
            .stat(path.join(outsideDir, "report.md"))
            .pipe(Effect.orElseSucceed(() => null));
          expect(escapedStat).toBeNull();
        }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "rejects writes through a symlinked file that resolves outside the workspace root",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          yield* writeTextFile(outsideDir, "existing-note.md", "# Existing\n");
          yield* fileSystem.symlink(
            path.join(outsideDir, "existing-note.md"),
            path.join(cwd, "linked-note.md"),
          );

          const error = yield* workspaceFileSystem
            .writeFile({ cwd, relativePath: "linked-note.md", contents: "# Overwritten\n" })
            .pipe(Effect.flip);
          const resolvedWorkspaceRoot = yield* fileSystem.realPath(cwd);
          const resolvedPath = yield* fileSystem.realPath(
            path.join(outsideDir, "existing-note.md"),
          );

          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
          expect(error).toMatchObject({
            workspaceRoot: cwd,
            relativePath: "linked-note.md",
            resolvedWorkspaceRoot,
            resolvedPath,
          });
          expect("cause" in error).toBe(false);

          const saved = yield* fileSystem.readFileString(path.join(outsideDir, "existing-note.md"));
          expect(saved).toBe("# Existing\n");
        }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "rejects writes through a dangling symlink that points outside the workspace root",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          const outsideFile = path.join(outsideDir, "missing.md");
          yield* fileSystem.symlink(outsideFile, path.join(cwd, "dangling.md"));

          yield* workspaceFileSystem
            .writeFile({ cwd, relativePath: "dangling.md", contents: "# Escaped\n" })
            .pipe(Effect.flip);

          expect(yield* fileSystem.exists(outsideFile)).toBe(false);
        }),
    );

    describe("with denyGitMetadata", () => {
      const denied = { denyGitMetadata: true };

      it.effect("refuses git metadata in any letter case and in nested repositories", () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          yield* fileSystem.makeDirectory(path.join(cwd, ".git", "hooks"), { recursive: true });

          for (const relativePath of [
            ".git/hooks/pre-commit",
            ".git/config",
            ".GIT/hooks/pre-commit",
            ".Git/config",
            "vendor/dep/.git/hooks/post-checkout",
            ".git",
          ]) {
            const error = yield* workspaceFileSystem
              .writeFile({ cwd, relativePath, contents: "#!/bin/sh\n" }, denied)
              .pipe(Effect.flip);
            expect(error._tag).toBe("WorkspacePathOutsideRootError");
          }
          expect(yield* fileSystem.exists(path.join(cwd, ".git", "hooks", "pre-commit"))).toBe(
            false,
          );
          expect(yield* fileSystem.exists(path.join(cwd, "vendor"))).toBe(false);
        }),
      );

      it.effect("refuses a root HEAD, which would make the workspace a bare repository", () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;

          for (const relativePath of ["HEAD", "head", "Head", "./HEAD"]) {
            const error = yield* workspaceFileSystem
              .writeFile({ cwd, relativePath, contents: "ref: refs/heads/main\n" }, denied)
              .pipe(Effect.flip);
            expect(error._tag).toBe("WorkspacePathOutsideRootError");
          }
          expect(yield* fileSystem.exists(path.join(cwd, "HEAD"))).toBe(false);

          yield* workspaceFileSystem.writeFile(
            { cwd, relativePath: "docs/HEAD", contents: "ok\n" },
            denied,
          );
          expect(yield* fileSystem.readFileString(path.join(cwd, "docs", "HEAD"))).toBe("ok\n");
          yield* workspaceFileSystem.writeFile({ cwd, relativePath: "HEAD", contents: "ok\n" });
          expect(yield* fileSystem.readFileString(path.join(cwd, "HEAD"))).toBe("ok\n");
        }),
      );

      it.effect("writes ordinary files, including ones that merely mention git", () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;

          for (const relativePath of [
            "package.json",
            ".husky/pre-commit",
            ".github/workflows/ci.yml",
            ".gitignore",
            "docs/.gitkeep",
          ]) {
            yield* workspaceFileSystem.writeFile({ cwd, relativePath, contents: "ok\n" }, denied);
            expect(yield* fileSystem.readFileString(path.join(cwd, relativePath))).toBe("ok\n");
          }
        }),
      );

      it.effect.skipIf(!symlinksSupported)(
        "refuses a symlink inside the workspace that points into git metadata",
        () =>
          Effect.gen(function* () {
            const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const cwd = yield* makeTempDir;
            yield* fileSystem.makeDirectory(path.join(cwd, ".git", "hooks"), { recursive: true });
            yield* fileSystem.symlink(path.join(cwd, ".git", "hooks"), path.join(cwd, "hooks"));
            yield* fileSystem.writeFileString(path.join(cwd, ".git", "config"), "[core]\n");
            yield* fileSystem.symlink(path.join(cwd, ".git", "config"), path.join(cwd, "cfg"));

            for (const relativePath of ["hooks/pre-commit", "cfg"]) {
              const error = yield* workspaceFileSystem
                .writeFile({ cwd, relativePath, contents: "evil" }, denied)
                .pipe(Effect.flip);
              expect(error._tag).toBe("WorkspacePathOutsideRootError");
            }
            expect(yield* fileSystem.exists(path.join(cwd, ".git", "hooks", "pre-commit"))).toBe(
              false,
            );
            expect(yield* fileSystem.readFileString(path.join(cwd, ".git", "config"))).toBe(
              "[core]\n",
            );
          }),
      );

      it.effect.skipIf(!symlinksSupported)(
        "still refuses a symlink that leaves the workspace",
        () =>
          Effect.gen(function* () {
            const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const cwd = yield* makeTempDir;
            const outsideDir = yield* makeTempDir;
            yield* fileSystem.symlink(outsideDir, path.join(cwd, "outside-link"));

            const error = yield* workspaceFileSystem
              .writeFile({ cwd, relativePath: "outside-link/note.md", contents: "x" }, denied)
              .pipe(Effect.flip);
            expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
            expect(yield* fileSystem.exists(path.join(outsideDir, "note.md"))).toBe(false);
          }),
      );

      it.effect("leaves a write without the option exactly as it was", () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;

          yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath: ".git/hooks/pre-commit",
            contents: "owner\n",
          });
          expect(
            yield* fileSystem.readFileString(path.join(cwd, ".git", "hooks", "pre-commit")),
          ).toBe("owner\n");
        }),
      );
    });

    it.effect("writes into a new nested subdirectory of the workspace", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;

        const result = yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "docs/notes/deep/note.md",
          contents: "# Deep note\n",
        });
        const saved = yield* fileSystem
          .readFileString(path.join(cwd, "docs/notes/deep/note.md"))
          .pipe(Effect.orDie);

        expect(result).toEqual({ relativePath: "docs/notes/deep/note.md" });
        expect(saved).toBe("# Deep note\n");
      }),
    );
  });
});
