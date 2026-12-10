import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { loadReadOnlySessionPolicy } from "./loadReadOnlySessionPolicy.ts";
import {
  isDeniedWorkspaceRoot,
  isInsideServerStateDirectory,
} from "./readOnlySessionFilePolicy.ts";

it.effect("protects every state directory under the base directory, not only the active one", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
    for (const directory of ["userdata", "dev", "caches", "worktrees"]) {
      yield* fileSystem.makeDirectory(path.join(baseDir, directory), { recursive: true });
    }
    // A development run keeps its state in `dev`; the operating `userdata` sits beside it.
    const policy = yield* loadReadOnlySessionPolicy({
      baseDir,
      stateDir: path.join(baseDir, "dev"),
      providerStatusCacheDir: path.join(baseDir, "caches"),
    });
    for (const directory of ["userdata", "dev", "caches"]) {
      expect(isInsideServerStateDirectory(path.join(baseDir, directory, "x.json"), policy)).toBe(
        true,
      );
      expect(isDeniedWorkspaceRoot(path.join(baseDir, directory, "work"), policy)).toBe(true);
    }
    // Worktrees are ordinary workspaces.
    expect(isInsideServerStateDirectory(path.join(baseDir, "worktrees", "a", "x.ts"), policy)).toBe(
      false,
    );
    expect(isDeniedWorkspaceRoot(path.join(baseDir, "worktrees", "a"), policy)).toBe(false);
  }).pipe(Effect.provide(NodeServices.layer)),
);
