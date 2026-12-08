import * as NodeOS from "node:os";

import { ClaudeSettings, type ProviderInstanceEnvironment } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { expandHomePath } from "../../pathExpansion.ts";
import { makeProviderProcessEnvironment } from "../ProviderInstanceEnvironment.ts";

const quotePath = Schema.encodeSync(Schema.fromJsonString(Schema.String));
const decodeUnknownClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

/**
 * Resolve the Claude config directory the CLI would use: the instance's
 * `homePath` (exported as `CLAUDE_CONFIG_DIR`), then an inherited
 * `CLAUDE_CONFIG_DIR`, then Claude's default `~/.claude`.
 */
export const resolveClaudeHomePath = Effect.fn("resolveClaudeHomePath")(function* (
  config: Pick<ClaudeSettings, "homePath">,
  environment?: NodeJS.ProcessEnv,
): Effect.fn.Return<string, never, Path.Path> {
  const path = yield* Path.Path;
  const homePath = config.homePath.trim();
  if (homePath.length > 0) {
    return path.resolve(expandHomePath(homePath));
  }
  // Inherited env vars are not shell-expanded, so a literal `~` stays literal.
  const inherited = environment?.CLAUDE_CONFIG_DIR?.trim() ?? "";
  if (inherited.length > 0) {
    return path.resolve(inherited);
  }
  return path.resolve(path.join(NodeOS.homedir(), ".claude"));
});

/**
 * Every listed Claude instance's config dir, resolved the way that instance launches Claude:
 * its own variables can set `CLAUDE_CONFIG_DIR` as well as its `homePath`. An entry whose
 * config does not decode is skipped.
 */
export const resolveClaudeConfigDirs = Effect.fn("resolveClaudeConfigDirs")(function* (
  instances: ReadonlyArray<{
    readonly config?: unknown;
    readonly environment?: ProviderInstanceEnvironment | undefined;
  }>,
  baseEnv: NodeJS.ProcessEnv,
): Effect.fn.Return<ReadonlyArray<string>, never, Path.Path> {
  const dirs = yield* Effect.forEach(instances, (entry) =>
    Effect.try(() => decodeUnknownClaudeSettings(entry.config ?? {})).pipe(
      Effect.flatMap((config) =>
        resolveClaudeHomePath(config, makeProviderProcessEnvironment(entry.environment, baseEnv)),
      ),
      Effect.option,
    ),
  );
  return dirs.flatMap((dir) => (Option.isSome(dir) ? [dir.value] : []));
});

export const makeClaudeEnvironment = Effect.fn("makeClaudeEnvironment")(function* (
  config: Pick<ClaudeSettings, "homePath">,
  baseEnv?: NodeJS.ProcessEnv,
): Effect.fn.Return<NodeJS.ProcessEnv, never, Path.Path> {
  const resolvedBaseEnv = baseEnv ?? process.env;
  const homePath = config.homePath.trim();
  if (homePath.length === 0) return resolvedBaseEnv;
  const resolvedHomePath = yield* resolveClaudeHomePath(config);
  return {
    ...resolvedBaseEnv,
    // Isolate this instance's config via CLAUDE_CONFIG_DIR rather than HOME.
    // Overriding HOME also relocates the macOS login keychain lookup
    // ($HOME/Library/Keychains), so the spawned CLI can't find its stored
    // OAuth credentials and reports "Not logged in". CLAUDE_CONFIG_DIR points
    // Claude Code at its config dir directly while leaving HOME (and the
    // keychain) intact.
    CLAUDE_CONFIG_DIR: resolvedHomePath,
  };
});

/** Claude accounts can share session context by migrating their transcripts. */
export const makeClaudeContinuationGroupKey = () => Effect.succeed("claude:shared");

export const makeClaudeCapabilitiesCacheKey = Effect.fn("makeClaudeCapabilitiesCacheKey")(
  function* (
    config: Pick<ClaudeSettings, "binaryPath" | "homePath">,
    cwd?: string,
    environment?: NodeJS.ProcessEnv,
  ): Effect.fn.Return<string, never, Path.Path> {
    const resolvedHomePath = yield* resolveClaudeHomePath(config, environment);
    return `${config.binaryPath}\0${resolvedHomePath}\0${cwd ?? ""}`;
  },
);

/**
 * Describe the spawned CLI's environment separately from the login command so
 * paths remain literal on every shell, including relative inherited values.
 */
export const claudeSignedOutMessage = (input: {
  readonly configDir: string | undefined;
  readonly cwd: string;
}): string => {
  const configuration =
    input.configDir !== undefined
      ? ` from ${quotePath(input.cwd)}, with CLAUDE_CONFIG_DIR set to ${quotePath(input.configDir)}`
      : "";
  return `Claude could not authenticate. For subscription login, run \`claude auth login\` on this environment's machine${configuration}, then start a new thread. For API-key authentication, check this instance's configured credentials.`;
};
