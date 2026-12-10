// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as RcMap from "effect/RcMap";
import * as Schema from "effect/Schema";

import type {
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  ProjectEntry,
  ProjectListEntriesInput,
  ProjectListEntriesResult,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
} from "@t3tools/contracts";
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { isExplicitRelativePath, isWindowsAbsolutePath } from "@t3tools/shared/path";
import { normalizeSearchQuery } from "@t3tools/shared/searchRanking";

import { expandHomePathWith } from "../pathExpansion.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import {
  type ReadOnlySessionFilePolicyContext,
  isDeniedWorkspaceRelativePath,
  isDeniedWorkspaceRoot,
  isInsideServerStateDirectory,
} from "./readOnlySessionFilePolicy.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";
import * as WorkspaceSearchIndex from "./WorkspaceSearchIndex.ts";

export class WorkspaceEntriesWindowsPathUnsupportedError extends Schema.TaggedError<WorkspaceEntriesWindowsPathUnsupportedError>()(
  "WorkspaceEntriesWindowsPathUnsupportedError",
  {
    cwd: Schema.optional(Schema.String),
    partialPath: Schema.String,
    platform: Schema.String,
  },
) {
  override get message(): string {
    const cwd = this.cwd ? ` from '${this.cwd}'` : "";
    return `Windows-style workspace path '${this.partialPath}' is not supported on '${this.platform}'${cwd}.`;
  }
}

export class WorkspaceEntriesCurrentProjectRequiredError extends Schema.TaggedError<WorkspaceEntriesCurrentProjectRequiredError>()(
  "WorkspaceEntriesCurrentProjectRequiredError",
  {
    partialPath: Schema.String,
  },
) {
  override get message(): string {
    return `A current project is required to browse relative workspace path '${this.partialPath}'.`;
  }
}

export class WorkspaceEntriesReadDirectoryError extends Schema.TaggedError<WorkspaceEntriesReadDirectoryError>()(
  "WorkspaceEntriesReadDirectoryError",
  {
    cwd: Schema.optional(Schema.String),
    partialPath: Schema.String,
    parentPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const cwd = this.cwd ? ` from '${this.cwd}'` : "";
    return `Failed to read workspace directory '${this.parentPath}' while browsing '${this.partialPath}'${cwd}.`;
  }
}

export const WorkspaceEntriesBrowseError = Schema.Union([
  WorkspaceEntriesWindowsPathUnsupportedError,
  WorkspaceEntriesCurrentProjectRequiredError,
  WorkspaceEntriesReadDirectoryError,
]);
export type WorkspaceEntriesBrowseError = typeof WorkspaceEntriesBrowseError.Type;

export const WorkspaceEntriesError = Schema.Union([
  WorkspaceEntriesReadDirectoryError,
  WorkspacePaths.WorkspaceRootNotExistsError,
  WorkspacePaths.WorkspaceRootCreateFailedError,
  WorkspacePaths.WorkspaceRootStatFailedError,
  WorkspacePaths.WorkspaceRootNotDirectoryError,
  WorkspaceSearchIndex.WorkspaceSearchIndexCreateFailed,
  WorkspaceSearchIndex.WorkspaceSearchIndexScanTimedOut,
  WorkspaceSearchIndex.WorkspaceSearchIndexSearchFailed,
]);
export type WorkspaceEntriesError = typeof WorkspaceEntriesError.Type;

/**
 * Passed for a session without `orchestration:operate`. Results leave out git metadata,
 * credential files, git-ignored files, and everything when the workspace is not safe to show.
 */
export interface ReadOnlySessionOptions {
  readonly readOnlySession?: ReadOnlySessionFilePolicyContext;
}

export class WorkspaceEntries extends Context.Service<
  WorkspaceEntries,
  {
    readonly browse: (
      input: FilesystemBrowseInput,
    ) => Effect.Effect<FilesystemBrowseResult, WorkspaceEntriesBrowseError>;
    readonly list: (
      input: ProjectListEntriesInput,
      options?: ReadOnlySessionOptions,
    ) => Effect.Effect<ProjectListEntriesResult, WorkspaceEntriesError>;
    readonly search: (
      input: ProjectSearchEntriesInput,
      options?: ReadOnlySessionOptions,
    ) => Effect.Effect<ProjectSearchEntriesResult, WorkspaceEntriesError>;
    readonly searchContents: (
      input: ProjectSearchContentsInput,
      options?: ReadOnlySessionOptions,
    ) => Effect.Effect<ProjectSearchContentsResult, WorkspaceEntriesError>;
    /**
     * The subset of `paths` (relative to `cwd`) a session without `orchestration:operate` may
     * read. Fails closed: when the workspace is unsafe to show, git cannot answer (including a
     * folder that is not a repository), or a path is ignored, it is not in the result.
     */
    readonly readablePathsForReadOnlySession: (input: {
      readonly cwd: string;
      readonly paths: ReadonlyArray<string>;
      readonly policy: ReadOnlySessionFilePolicyContext;
    }) => Effect.Effect<ReadonlySet<string>>;
    readonly refresh: (cwd: string) => Effect.Effect<void>;
  }
>()("t3/workspace/WorkspaceEntries") {}

/**
 * The subset of `paths` (relative to `realRoot`) where any element, the last included, is a
 * symbolic link or cannot be inspected, or where a directory below the root has its own `.git`
 * (a submodule or nested repository: git answers for it with another repository's rules, or not
 * at all). Each directory is listed once, however many paths it holds.
 */
const pathsThroughSymbolicLinks = async (
  realRoot: string,
  paths: ReadonlyArray<string>,
): Promise<ReadonlySet<string>> => {
  const directories = new Map<string, Promise<ReadonlyMap<string, boolean> | null>>();
  const entriesOf = (directory: string) => {
    let entries = directories.get(directory);
    if (entries === undefined) {
      entries = NodeFSP.readdir(NodePath.join(realRoot, directory), { withFileTypes: true }).then(
        (dirents) => new Map(dirents.map((dirent) => [dirent.name, dirent.isSymbolicLink()])),
        () => null,
      );
      directories.set(directory, entries);
    }
    return entries;
  };
  const linked = new Set<string>();
  for (const candidate of paths) {
    let directory = "";
    for (const component of candidate.split(/[\\/]+/u).filter((part) => part.length > 0)) {
      const entries = await entriesOf(directory);
      const isLink = entries?.get(component);
      if (isLink !== false || (directory !== "" && entries?.has(".git") === true)) {
        linked.add(candidate);
        break;
      }
      directory = directory === "" ? component : `${directory}/${component}`;
    }
  }
  return linked;
};

/** How many ranked path matches a read-only session filters before cutting to its `limit`. */
const READ_ONLY_SEARCH_POOL = 2_000;

const resolveBrowseTarget = Effect.fn("WorkspaceEntries.resolveBrowseTarget")(function* (
  input: FilesystemBrowseInput,
  path: Path.Path,
): Effect.fn.Return<string, WorkspaceEntriesBrowseError> {
  const platform = yield* HostProcessPlatform;
  if (platform !== "win32" && isWindowsAbsolutePath(input.partialPath)) {
    return yield* new WorkspaceEntriesWindowsPathUnsupportedError({
      cwd: input.cwd,
      partialPath: input.partialPath,
      platform,
    });
  }

  if (!isExplicitRelativePath(input.partialPath)) {
    return path.resolve(expandHomePathWith(input.partialPath, path));
  }

  if (!input.cwd) {
    return yield* new WorkspaceEntriesCurrentProjectRequiredError({
      partialPath: input.partialPath,
    });
  }
  return path.resolve(expandHomePathWith(input.cwd, path), input.partialPath);
});

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const workspaceSearchIndexes = yield* WorkspaceSearchIndex.WorkspaceSearchIndexMap;
  const vcsProcess = yield* VcsProcess.VcsProcess;

  const normalizeWorkspaceRoot = Effect.fn("WorkspaceEntries.normalizeWorkspaceRoot")(function* (
    cwd: string,
  ): Effect.fn.Return<string, WorkspaceEntriesError> {
    return yield* workspacePaths.normalizeWorkspaceRoot(cwd);
  });

  /**
   * Which of `paths` git ignores, asked in batches over stdin so a long list cannot exceed the
   * argument limit. `undefined` when git could not answer (not installed, not a repository).
   */
  const checkIgnored = Effect.fn("WorkspaceEntries.checkIgnored")(function* (
    cwd: string,
    paths: ReadonlyArray<string>,
    operation: string,
  ) {
    const ignored = new Set<string>();
    for (let offset = 0; offset < paths.length; offset += 1000) {
      const chunk = paths.slice(offset, offset + 1000);
      const result = yield* vcsProcess
        .run({
          operation: `WorkspaceEntries.${operation}`,
          command: "git",
          args: ["-c", "core.fsmonitor=false", "check-ignore", "-z", "--stdin"],
          cwd,
          stdin: `${chunk.join("\0")}\0`,
          allowNonZeroExit: true,
          timeoutMs: 10_000,
          maxOutputBytes: 16 * 1024 * 1024,
        })
        .pipe(Effect.orElseSucceed(() => undefined));
      if (!result || (result.exitCode !== 0 && result.exitCode !== 1)) return undefined;
      for (const ignoredPath of result.stdout.split("\0")) ignored.add(ignoredPath);
    }
    return ignored;
  });

  const refresh: WorkspaceEntries["Service"]["refresh"] = Effect.fn("WorkspaceEntries.refresh")(
    function* (cwd) {
      const normalizedCwd = yield* normalizeWorkspaceRoot(cwd).pipe(
        Effect.orElseSucceed(() => cwd),
      );
      for (const variant of WorkspaceSearchIndex.WORKSPACE_SEARCH_INDEX_VARIANTS) {
        const indexKey = WorkspaceSearchIndex.workspaceSearchIndexKey(normalizedCwd, variant);
        if (!(yield* RcMap.has(workspaceSearchIndexes.rcMap, indexKey))) {
          continue;
        }
        const recoverRefreshFailure = (
          cause:
            | WorkspaceSearchIndex.WorkspaceSearchIndexCreateFailed
            | WorkspaceSearchIndex.WorkspaceSearchIndexScanTimedOut
            | WorkspaceSearchIndex.WorkspaceSearchIndexRefreshFailed,
        ) =>
          Effect.gen(function* () {
            yield* Effect.logWarning("Failed to refresh workspace search index", {
              cwd,
              variant,
              cause,
            });
            yield* workspaceSearchIndexes.invalidate(indexKey);
          });
        yield* Effect.gen(function* () {
          const searchIndex = yield* WorkspaceSearchIndex.WorkspaceSearchIndex;
          yield* searchIndex.refresh();
        }).pipe(
          Effect.provide(workspaceSearchIndexes.get(indexKey)),
          Effect.catchTags({
            WorkspaceSearchIndexCreateFailed: recoverRefreshFailure,
            WorkspaceSearchIndexScanTimedOut: recoverRefreshFailure,
            WorkspaceSearchIndexRefreshFailed: recoverRefreshFailure,
          }),
        );
      }
    },
  );

  const browse: WorkspaceEntries["Service"]["browse"] = Effect.fn("WorkspaceEntries.browse")(
    function* (input) {
      const resolvedInputPath = yield* resolveBrowseTarget(input, path);
      const endsWithSeparator = /[\\/]$/.test(input.partialPath) || input.partialPath === "~";
      const parentPath = endsWithSeparator ? resolvedInputPath : path.dirname(resolvedInputPath);
      const prefix = endsWithSeparator ? "" : path.basename(resolvedInputPath);

      const dirents = yield* Effect.tryPromise({
        try: () => NodeFSP.readdir(parentPath, { withFileTypes: true }),
        catch: (cause) =>
          new WorkspaceEntriesReadDirectoryError({
            cwd: input.cwd,
            partialPath: input.partialPath,
            parentPath,
            cause,
          }),
      }).pipe(
        Effect.catchIf(
          (error) => {
            const code = (error.cause as NodeJS.ErrnoException | undefined)?.code;
            return code === "EACCES" || code === "EPERM";
          },
          () => Effect.succeed([]),
        ),
      );

      const showHidden = endsWithSeparator || prefix.startsWith(".");
      const lowerPrefix = prefix.toLowerCase();
      const entries: Array<{ readonly name: string; readonly fullPath: string }> = [];
      for (const dirent of dirents) {
        if (
          dirent.isDirectory() &&
          dirent.name.toLowerCase().startsWith(lowerPrefix) &&
          (showHidden || !dirent.name.startsWith("."))
        ) {
          entries.push({
            name: dirent.name,
            fullPath: path.join(parentPath, dirent.name),
          });
        }
      }

      return {
        parentPath,
        entries: entries.toSorted((left, right) => left.name.localeCompare(right.name)),
      };
    },
  );

  const readablePathsForReadOnlySession: WorkspaceEntries["Service"]["readablePathsForReadOnlySession"] =
    Effect.fn("WorkspaceEntries.readablePathsForReadOnlySession")(function* (input) {
      const none: ReadonlySet<string> = new Set();
      const realRoot = yield* Effect.tryPromise({
        try: () => NodeFSP.realpath(input.cwd),
        catch: () => undefined,
      }).pipe(Effect.orElseSucceed(() => undefined));
      if (realRoot === undefined || isDeniedWorkspaceRoot(realRoot, input.policy)) return none;
      const permitted = input.paths.filter(
        (candidate) =>
          !isDeniedWorkspaceRelativePath(path.join(realRoot, candidate)) &&
          !isInsideServerStateDirectory(path.join(realRoot, candidate), input.policy),
      );
      // `git check-ignore` ends the whole batch with a fatal error on a path beyond a symbolic
      // link, which would blank the answer for every other path. Such a path is refused here
      // (it is not readable by this session anyway), so the batch only holds paths git can judge.
      const linked = yield* Effect.promise(() => pathsThroughSymbolicLinks(realRoot, permitted));
      const candidates = permitted.filter((candidate) => !linked.has(candidate));
      const ignored = yield* checkIgnored(realRoot, candidates, "readablePathsForReadOnlySession");
      if (ignored === undefined) return none;
      return new Set(candidates.filter((candidate) => !ignored.has(candidate)));
    });

  const filterEntriesForReadOnlySession = Effect.fn("WorkspaceEntries.filterEntries")(function* <
    A extends { readonly path: string },
  >(cwd: string, entries: ReadonlyArray<A>, options: ReadOnlySessionOptions | undefined) {
    if (options?.readOnlySession === undefined) return entries;
    const readable = yield* readablePathsForReadOnlySession({
      cwd,
      paths: entries.map((entry) => entry.path),
      policy: options.readOnlySession,
    });
    return entries.filter((entry) => readable.has(entry.path));
  });

  const search: WorkspaceEntries["Service"]["search"] = Effect.fn("WorkspaceEntries.search")(
    function* (input, options) {
      const normalizedCwd = yield* normalizeWorkspaceRoot(input.cwd);
      const normalizedQuery = normalizeSearchQuery(input.query, {
        trimLeadingPattern: /^[@./]+/,
      });
      const result = yield* Effect.gen(function* () {
        const searchIndex = yield* WorkspaceSearchIndex.WorkspaceSearchIndex;
        // A read-only session draws from a larger pool, then filters and cuts to `limit`, so a
        // refused path neither takes a slot nor flips `truncated`.
        return yield* searchIndex.search(
          normalizedQuery,
          options?.readOnlySession === undefined
            ? input.limit
            : Math.max(input.limit, READ_ONLY_SEARCH_POOL),
          input.kind,
          input.imageOnly,
        );
      }).pipe(
        Effect.provide(
          workspaceSearchIndexes.get(
            WorkspaceSearchIndex.workspaceSearchIndexKey(normalizedCwd, "paths"),
          ),
        ),
      );
      if (options?.readOnlySession === undefined) return result;
      const readable = yield* filterEntriesForReadOnlySession(
        normalizedCwd,
        result.entries,
        options,
      );
      return {
        entries: readable.slice(0, input.limit),
        truncated: result.truncated || readable.length > input.limit,
      };
    },
  );

  const searchContents: WorkspaceEntries["Service"]["searchContents"] = Effect.fn(
    "WorkspaceEntries.searchContents",
  )(function* (input, options) {
    const normalizedCwd = yield* normalizeWorkspaceRoot(input.cwd);
    const readOnlySession = options?.readOnlySession;
    // A read-only session must not learn from the result whether a refused file matched, so the
    // filter runs inside the search, before matches count against `limit` or the cursor moves.
    const readablePaths =
      readOnlySession === undefined
        ? undefined
        : (paths: ReadonlyArray<string>) =>
            readablePathsForReadOnlySession({
              cwd: normalizedCwd,
              paths,
              policy: readOnlySession,
            });
    return yield* Effect.gen(function* () {
      const searchIndex = yield* WorkspaceSearchIndex.WorkspaceSearchIndex;
      return yield* searchIndex.searchContents(input, readablePaths);
    }).pipe(
      Effect.provide(
        workspaceSearchIndexes.get(
          WorkspaceSearchIndex.workspaceSearchIndexKey(normalizedCwd, "content"),
        ),
      ),
    );
  });

  const list: WorkspaceEntries["Service"]["list"] = Effect.fn("WorkspaceEntries.list")(
    function* (input, options) {
      const normalizedCwd = yield* normalizeWorkspaceRoot(input.cwd);
      if (input.directoryPath !== undefined) {
        const directoryPath = input.directoryPath;
        const toError = (cause: unknown) =>
          new WorkspaceEntriesReadDirectoryError({
            cwd: normalizedCwd,
            partialPath: directoryPath,
            parentPath: path.resolve(normalizedCwd, directoryPath),
            cause,
          });
        const target =
          directoryPath === ""
            ? { absolutePath: normalizedCwd, relativePath: "" }
            : yield* workspacePaths
                .resolveRelativePathWithinRoot({
                  workspaceRoot: normalizedCwd,
                  relativePath: directoryPath,
                })
                .pipe(Effect.mapError(toError));
        const allEntries = yield* Effect.tryPromise({
          try: async () => {
            const root = await NodeFSP.realpath(normalizedCwd);
            const directory = await NodeFSP.realpath(target.absolutePath);
            const relative = path.relative(root, directory);
            if (
              relative === ".." ||
              relative.startsWith(`..${path.sep}`) ||
              path.isAbsolute(relative) ||
              relative.split(path.sep).includes(".git") ||
              target.relativePath.split("/").includes(".git")
            ) {
              throw new Error("Directory must be inside the workspace and outside .git.");
            }
            const children = await NodeFSP.readdir(directory, { withFileTypes: true });
            return children.flatMap((child): ProjectEntry[] => {
              if (child.name === ".git" || (!child.isDirectory() && !child.isFile())) return [];
              return [
                {
                  path: target.relativePath ? `${target.relativePath}/${child.name}` : child.name,
                  kind: child.isDirectory() ? "directory" : "file",
                },
              ];
            });
          },
          catch: toError,
        });
        const entries = yield* filterEntriesForReadOnlySession(normalizedCwd, allEntries, options);
        // Use stdin so large directories cannot exceed the command-line argument limit.
        // Ignore classification is optional in non-git workspaces or when git is unavailable.
        const ignored = new Set<string>();
        for (let offset = 0; offset < entries.length; offset += 1000) {
          const chunk = entries.slice(offset, offset + 1000);
          const result = yield* vcsProcess
            .run({
              operation: "WorkspaceEntries.list",
              command: "git",
              args: ["-c", "core.fsmonitor=false", "check-ignore", "-z", "--stdin"],
              cwd: normalizedCwd,
              stdin: `${chunk.map((entry) => entry.path).join("\0")}\0`,
              allowNonZeroExit: true,
              timeoutMs: 10_000,
              maxOutputBytes: 16 * 1024 * 1024,
            })
            .pipe(Effect.orElseSucceed(() => undefined));
          if (!result || (result.exitCode !== 0 && result.exitCode !== 1)) break;
          for (const ignoredPath of result.stdout.split("\0")) ignored.add(ignoredPath);
        }
        return {
          entries: entries.map((entry) =>
            ignored.has(entry.path) ? { ...entry, ignored: true } : entry,
          ),
          truncated: false,
        };
      }
      const result = yield* Effect.gen(function* () {
        const searchIndex = yield* WorkspaceSearchIndex.WorkspaceSearchIndex;
        return yield* searchIndex.list();
      }).pipe(
        Effect.provide(
          workspaceSearchIndexes.get(
            WorkspaceSearchIndex.workspaceSearchIndexKey(normalizedCwd, "paths"),
          ),
        ),
      );
      return {
        ...result,
        entries: yield* filterEntriesForReadOnlySession(normalizedCwd, result.entries, options),
      };
    },
  );

  return WorkspaceEntries.of({
    browse,
    list,
    refresh,
    search,
    searchContents,
    readablePathsForReadOnlySession,
  });
});

export const layer = Layer.effect(WorkspaceEntries, make).pipe(
  Layer.provide(WorkspaceSearchIndex.WorkspaceSearchIndexMap.layer),
  Layer.provide(VcsProcess.layer),
);
