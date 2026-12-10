import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { expandHomePathWith } from "../pathExpansion.ts";
import type { ReadOnlySessionFilePolicyContext } from "./readOnlySessionFilePolicy.ts";

/**
 * The policy context a session without `orchestration:operate` reads workspace files under:
 * the real home directory and the server's own state directories. Used both when such a
 * session is handed a file or asset URL and when that URL is served.
 */
export const loadReadOnlySessionPolicy = Effect.fn("loadReadOnlySessionPolicy")(function* (
  config: Pick<ServerConfig.ServerDerivedPaths, "stateDir" | "providerStatusCacheDir"> & {
    readonly baseDir: string;
  },
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const realPathOr = (candidate: string) =>
    fileSystem.realPath(candidate).pipe(Effect.orElseSucceed(() => candidate));
  return {
    homeDir: yield* realPathOr(expandHomePathWith("~", path)),
    // Every state directory under the base directory, not only the one this run uses: a dev run
    // keeps its state in `dev` beside the operating `userdata`. `worktrees` stays readable.
    stateDirs: yield* Effect.forEach(
      [
        config.stateDir,
        config.providerStatusCacheDir,
        path.join(config.baseDir, "userdata"),
        path.join(config.baseDir, "dev"),
        path.join(config.baseDir, "caches"),
      ],
      realPathOr,
    ),
  } satisfies ReadOnlySessionFilePolicyContext;
});
