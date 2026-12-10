// @effect-diagnostics nodeBuiltinImport:off
/**
 * WorkspaceFileSystem - Effect service contract for workspace file mutations.
 *
 * Owns workspace-root-relative file read/write operations and their associated
 * safety checks and cache invalidation hooks. Reads also accept absolute host
 * paths so clients can show files an agent left outside the workspace; writes
 * never leave the root.
 *
 * @module WorkspaceFileSystem
 */
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import type {
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  type ReadOnlySessionFilePolicyContext,
  isDeniedWorkspaceRelativePath,
  isDeniedWorkspaceRoot,
  isInsideServerStateDirectory,
} from "./readOnlySessionFilePolicy.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

const PROJECT_READ_FILE_MAX_BYTES = 1024 * 1024;

export class WorkspaceFileSystemOperationError extends Schema.TaggedError<WorkspaceFileSystemOperationError>()(
  "WorkspaceFileSystemOperationError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
    operationPath: Schema.String,
    operation: Schema.Literals([
      "realpath-workspace-root",
      "realpath-target",
      "open",
      "stat",
      "read",
      "close",
      "make-directory",
      "write-file",
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Workspace file operation '${this.operation}' failed at '${this.operationPath}' for resolved path '${this.resolvedPath}' (requested as '${this.relativePath}' in '${this.workspaceRoot}').`;
  }
}

export class WorkspaceFilePathEscapeError extends Schema.TaggedError<WorkspaceFilePathEscapeError>()(
  "WorkspaceFilePathEscapeError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedWorkspaceRoot: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' resolves outside workspace root '${this.workspaceRoot}': ${this.resolvedPath}`;
  }
}

export class WorkspacePathNotFileError extends Schema.TaggedError<WorkspacePathNotFileError>()(
  "WorkspacePathNotFileError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace path '${this.relativePath}' in '${this.workspaceRoot}' is not a file: ${this.resolvedPath}`;
  }
}

export class WorkspaceBinaryFileError extends Schema.TaggedError<WorkspaceBinaryFileError>()(
  "WorkspaceBinaryFileError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' in '${this.workspaceRoot}' is binary and cannot be previewed as text.`;
  }
}

export const WorkspaceFileSystemError = Schema.Union([
  WorkspaceFileSystemOperationError,
  WorkspaceFilePathEscapeError,
  WorkspacePathNotFileError,
  WorkspaceBinaryFileError,
]);
export type WorkspaceFileSystemError = typeof WorkspaceFileSystemError.Type;

/** Service tag for workspace file operations. */
export class WorkspaceFileSystem extends Context.Service<
  WorkspaceFileSystem,
  {
    /**
     * Read a UTF-8 text file relative to the workspace root, or any host file by
     * absolute path when workspaceOnly is false or omitted.
     *
     * `readOnlySession` (only with `workspaceOnly`) is for a session without
     * `orchestration:operate`: git metadata, credential files, git-ignored files, and files of
     * a workspace that is not safe to show fail like a path outside the workspace, before the
     * file is opened.
     */
    readonly readFile: (
      input: ProjectReadFileInput,
      options?: {
        readonly workspaceOnly: boolean;
        readonly readOnlySession?: ReadOnlySessionFilePolicyContext;
      },
    ) => Effect.Effect<
      ProjectReadFileResult,
      WorkspaceFileSystemError | WorkspacePaths.WorkspacePathOutsideRootError
    >;
    /**
     * Write a file relative to the workspace root.
     *
     * Creates parent directories as needed and rejects paths that escape the
     * workspace root.
     */
    readonly writeFile: (
      input: ProjectWriteFileInput,
      options?: {
        /**
         * Also refuse a target inside git metadata: any `.git` path component (any letter
         * case), whether named directly or reached through a symlink, and a `HEAD` directly in
         * the workspace root (it would make the root a bare repository). A repository's hooks and
         * config run commands, so a caller limited by a runtime mode ceiling must not write them.
         */
        readonly denyGitMetadata: boolean;
      },
    ) => Effect.Effect<
      ProjectWriteFileResult,
      WorkspaceFileSystemError | WorkspacePaths.WorkspacePathOutsideRootError
    >;
  }
>()("t3/workspace/WorkspaceFileSystem") {}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;

  /**
   * Fails unless a real path stays strictly inside the real workspace root. Both
   * reads and writes re-check containment on real paths, since the lexical check
   * in WorkspacePaths cannot see where existing symlinks resolve.
   */
  const failIfOutsideRealRoot = Effect.fn("WorkspaceFileSystem.failIfOutsideRealRoot")(function* (
    input: { readonly workspaceRoot: string; readonly relativePath: string },
    realWorkspaceRoot: string,
    realPath: string,
  ) {
    const relativeRealPath = path.relative(realWorkspaceRoot, realPath);
    if (
      relativeRealPath.startsWith(`..${path.sep}`) ||
      relativeRealPath === ".." ||
      path.isAbsolute(relativeRealPath)
    ) {
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.workspaceRoot,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: realWorkspaceRoot,
        resolvedPath: realPath,
      });
    }
  });

  const resolveReadTarget = Effect.fn("WorkspaceFileSystem.resolveReadTarget")(function* (
    input: ProjectReadFileInput,
    workspaceOnly: boolean,
  ) {
    const requestedPath = input.relativePath.trim();
    const isAbsolute = path.isAbsolute(requestedPath);
    const target = isAbsolute
      ? { relativePath: requestedPath, absolutePath: requestedPath }
      : yield* workspacePaths.resolveRelativePathWithinRoot({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
        });

    const realWorkspaceRoot =
      !isAbsolute || workspaceOnly
        ? yield* Effect.tryPromise({
            try: () => NodeFSP.realpath(input.cwd),
            catch: (cause) =>
              new WorkspaceFileSystemOperationError({
                workspaceRoot: input.cwd,
                relativePath: input.relativePath,
                resolvedPath: target.absolutePath,
                operationPath: input.cwd,
                operation: "realpath-workspace-root",
                cause,
              }),
          })
        : undefined;
    const realTargetPath = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(target.absolutePath),
      catch: (cause) =>
        workspaceOnly && realWorkspaceRoot !== undefined
          ? new WorkspaceFilePathEscapeError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedWorkspaceRoot: realWorkspaceRoot,
              resolvedPath: target.absolutePath,
            })
          : new WorkspaceFileSystemOperationError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: target.absolutePath,
              operationPath: target.absolutePath,
              operation: "realpath-target",
              cause,
            }),
    });
    if (realWorkspaceRoot !== undefined) {
      yield* failIfOutsideRealRoot(
        { workspaceRoot: input.cwd, relativePath: input.relativePath },
        realWorkspaceRoot,
        realTargetPath,
      );
    }
    return { relativePath: target.relativePath, realTargetPath, realWorkspaceRoot };
  });

  /** Fails like an escape from the workspace, so a caller cannot tell "denied" from "absent". */
  const failIfUnreadableByReadOnlySession = Effect.fn(
    "WorkspaceFileSystem.failIfUnreadableByReadOnlySession",
  )(function* (
    input: ProjectReadFileInput,
    target: {
      readonly relativePath: string;
      readonly realTargetPath: string;
      readonly realWorkspaceRoot: string | undefined;
    },
    policy: ReadOnlySessionFilePolicyContext,
  ) {
    const realRoot = target.realWorkspaceRoot;
    const realRelativePath =
      realRoot === undefined ? undefined : path.relative(realRoot, target.realTargetPath);
    const readable =
      realRoot !== undefined &&
      realRelativePath !== undefined &&
      !isDeniedWorkspaceRoot(realRoot, policy) &&
      !isDeniedWorkspaceRelativePath(target.relativePath) &&
      !isDeniedWorkspaceRelativePath(target.realTargetPath) &&
      !isInsideServerStateDirectory(target.realTargetPath, policy) &&
      (yield* workspaceEntries.readablePathsForReadOnlySession({
        cwd: realRoot,
        paths: [realRelativePath],
        policy,
      })).has(realRelativePath);
    if (!readable) {
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: realRoot ?? input.cwd,
        resolvedPath: target.realTargetPath,
      });
    }
  });

  const readFile: WorkspaceFileSystem["Service"]["readFile"] = Effect.fn(
    "WorkspaceFileSystem.readFile",
  )(function* (input, options) {
    const target = yield* resolveReadTarget(input, options?.workspaceOnly ?? false);
    if (options?.workspaceOnly === true && options.readOnlySession !== undefined) {
      yield* failIfUnreadableByReadOnlySession(input, target, options.readOnlySession);
    }
    const realTargetPath = target.realTargetPath;

    return yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        // Non-blocking so a FIFO cannot hang the open; the stat below rejects
        // it. Regular files ignore the flag. Windows lacks it.
        try: () =>
          NodeFSP.open(
            realTargetPath,
            NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NONBLOCK ?? 0),
          ),
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
            operationPath: realTargetPath,
            operation: "open",
            cause,
          }),
      }),
      (handle) =>
        Effect.gen(function* () {
          const stat = yield* Effect.tryPromise({
            try: () => handle.stat(),
            catch: (cause) =>
              new WorkspaceFileSystemOperationError({
                workspaceRoot: input.cwd,
                relativePath: input.relativePath,
                resolvedPath: realTargetPath,
                operationPath: realTargetPath,
                operation: "stat",
                cause,
              }),
          });
          if (!stat.isFile()) {
            return yield* new WorkspacePathNotFileError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
            });
          }

          const bytesToRead = Math.min(stat.size, PROJECT_READ_FILE_MAX_BYTES);
          const buffer = Buffer.alloc(bytesToRead);
          const { bytesRead } = yield* Effect.tryPromise({
            try: () => handle.read(buffer, 0, bytesToRead, 0),
            catch: (cause) =>
              new WorkspaceFileSystemOperationError({
                workspaceRoot: input.cwd,
                relativePath: input.relativePath,
                resolvedPath: realTargetPath,
                operationPath: realTargetPath,
                operation: "read",
                cause,
              }),
          });
          const fileBytes = buffer.subarray(0, bytesRead);
          if (fileBytes.includes(0)) {
            return yield* new WorkspaceBinaryFileError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
            });
          }

          return {
            relativePath: target.relativePath,
            contents: new TextDecoder("utf-8").decode(fileBytes),
            byteLength: stat.size,
            truncated: stat.size > PROJECT_READ_FILE_MAX_BYTES,
          };
        }),
      (handle) =>
        Effect.tryPromise({
          try: () => handle.close(),
          catch: (cause) =>
            new WorkspaceFileSystemOperationError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
              operationPath: realTargetPath,
              operation: "close",
              cause,
            }),
        }),
    );
  });

  const writeFile: WorkspaceFileSystem["Service"]["writeFile"] = Effect.fn(
    "WorkspaceFileSystem.writeFile",
  )(function* (input, options) {
    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });

    const realWorkspaceRoot = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(input.cwd),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: input.cwd,
          operation: "realpath-workspace-root",
          cause,
        }),
    });
    // Missing components of the target are created fresh under its deepest
    // existing ancestor, but that ancestor may itself be a symlink resolving
    // outside the root, so containment must be re-checked on its real path.
    // lstat, not stat: a dangling symlink counts as existing, so its realpath
    // fails below instead of the write following it outside the root.
    let existingAncestor = target.absolutePath;
    for (;;) {
      const exists = yield* Effect.tryPromise(() => NodeFSP.lstat(existingAncestor)).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (exists) break;
      const parent = path.dirname(existingAncestor);
      if (parent === existingAncestor) break;
      existingAncestor = parent;
    }
    const realAncestorPath = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(existingAncestor),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: existingAncestor,
          operation: "realpath-target",
          cause,
        }),
    });
    yield* failIfOutsideRealRoot(
      { workspaceRoot: input.cwd, relativePath: input.relativePath },
      realWorkspaceRoot,
      realAncestorPath,
    );

    if (options?.denyGitMetadata === true) {
      // Judge both the requested path and where it really lands: a link inside the workspace can
      // point at `.git/hooks`, which stays inside the root and passes the containment check.
      const realTargetPath = path.join(
        realAncestorPath,
        path.relative(existingAncestor, target.absolutePath),
      );
      const touchesGitMetadata = [
        path.relative(input.cwd, target.absolutePath),
        path.relative(realWorkspaceRoot, realTargetPath),
      ].some((relative) => {
        const components = relative.split(/[\\/]/u);
        return (
          components.some((component) => component.toLowerCase() === ".git") ||
          // Git treats a folder as a bare repository once `HEAD` sits directly in it, and then
          // runs the commands its `config` names. A `HEAD` in a subfolder makes no repository.
          (components.length === 1 && components[0]?.toLowerCase() === "head")
        );
      });
      if (touchesGitMetadata) {
        return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
        });
      }
    }

    yield* fileSystem.makeDirectory(path.dirname(target.absolutePath), { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: target.absolutePath,
            operationPath: path.dirname(target.absolutePath),
            operation: "make-directory",
            cause,
          }),
      ),
    );
    yield* fileSystem.writeFileString(target.absolutePath, input.contents).pipe(
      Effect.mapError(
        (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: target.absolutePath,
            operationPath: target.absolutePath,
            operation: "write-file",
            cause,
          }),
      ),
    );
    yield* workspaceEntries.refresh(input.cwd);
    return { relativePath: target.relativePath };
  });

  return WorkspaceFileSystem.of({ readFile, writeFile });
});

export const layer = Layer.effect(WorkspaceFileSystem, make);
