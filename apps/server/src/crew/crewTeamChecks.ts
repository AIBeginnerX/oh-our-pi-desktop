/**
 * The repository's review checks: plain-language Markdown files in `.agents/checks` that the
 * auditor judges a change against, in addition to its built-in criteria. The server reads them
 * when an audit starts, so the bounds hold and the user can be told which ones were applied.
 *
 * @module crewTeamChecks
 */
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { TeamCheckSkipReason, TeamChecksRead } from "./crewLogic.ts";

export const TEAM_CHECKS_DIR = ".agents/checks";
export const TEAM_CHECKS_MAX_FILES = 16;
/** Only this many check-file names are looked at; the rest are counted in one skipped entry. */
export const TEAM_CHECKS_MAX_CANDIDATES = TEAM_CHECKS_MAX_FILES * 2;
export const TEAM_CHECK_MAX_CHARS = 4_000;
export const TEAM_CHECKS_MAX_TOTAL_CHARS = 16_000;

/** A file that is a check: Markdown, not the folder's README, not switched off with a `_` or `.` prefix. */
const isCheckFileName = (name: string) =>
  /\.md$/i.test(name) &&
  name.length > 3 &&
  !/^readme\.md$/i.test(name) &&
  !name.startsWith("_") &&
  !name.startsWith(".");

/** A name that cannot be quoted safely in the prompt. */
const hasUnsafeName = (name: string) => /[\p{Cc}"]/u.test(name);

/**
 * Reads the checks of a workspace with the file system and path services of the caller, so the
 * services a caller needs do not reach every call. The reader gives the checks of the workspace
 * at `cwd` in file-name order, or null when the folder is missing or holds no check file. A file
 * is applied whole or skipped with a reason, never cut. A file whose real path leaves the
 * workspace (a symlink to elsewhere) is skipped as unreadable. Nothing in it fails.
 */
export const makeTeamChecksReader = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const insideRoot = (root: string, target: string) => {
    const relative = path.relative(root, target);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  };

  const orNull = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.orElseSucceed(() => null));

  return (cwd: string, changedFiles: ReadonlyArray<string>): Effect.Effect<TeamChecksRead | null> =>
    Effect.gen(function* () {
      const dir = path.join(cwd, TEAM_CHECKS_DIR);
      const entries = yield* orNull(fs.readDirectory(dir));
      if (entries === null) return null;
      const root = yield* orNull(fs.realPath(cwd));

      // What each candidate file really is; a directory with a check's name is not a check.
      const candidates: Array<{
        name: string;
        real: string | null;
        size: bigint;
        isFile: boolean;
      }> = [];
      const names = entries
        .filter(isCheckFileName)
        .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      // Directories do not count toward the cap; the names left after it are counted unstatted, so they may include some.
      let unlooked = 0;
      for (const [index, entry] of names.entries()) {
        if (candidates.length >= TEAM_CHECKS_MAX_CANDIDATES) {
          unlooked = names.length - index;
          break;
        }
        const file = path.join(dir, entry);
        const info = yield* orNull(fs.stat(file));
        if (info?.type === "Directory") continue;
        const real = yield* orNull(fs.realPath(file));
        const target = real === null ? null : yield* orNull(fs.stat(real));
        candidates.push({
          name: entry.slice(0, -3),
          real,
          size: target === null ? 0n : ByteSize.toBigInt(target.size),
          isFile: target?.type === "File",
        });
      }
      if (candidates.length === 0) return null;

      const applied: Array<{ name: string; text: string }> = [];
      const skipped: Array<{ name: string; reason: TeamCheckSkipReason }> = [];
      let total = 0;
      for (const { name, real, size, isFile } of candidates) {
        const skip = (reason: TeamCheckSkipReason) => skipped.push({ name, reason });
        if (hasUnsafeName(name) || root === null || real === null || !isFile) {
          skip("unreadable");
        } else if (!insideRoot(root, real)) {
          skip("unreadable");
        } else if (applied.length >= TEAM_CHECKS_MAX_FILES) {
          skip("over-limit");
        } else if (size > BigInt(TEAM_CHECK_MAX_CHARS * 4)) {
          // A UTF-8 character is at most four bytes, so a bigger file is too large without reading it.
          skip("too-large");
        } else {
          const text = yield* orNull(fs.readFileString(real));
          if (text === null) {
            skip("unreadable");
          } else if (text.trim() === "") {
            skip("empty");
          } else if (text.length > TEAM_CHECK_MAX_CHARS) {
            skip("too-large");
          } else if (total + text.length > TEAM_CHECKS_MAX_TOTAL_CHARS) {
            skip("over-limit");
          } else {
            total += text.length;
            applied.push({ name, text });
          }
        }
      }
      if (unlooked > 0) skipped.push({ name: `${unlooked} more files`, reason: "over-limit" });
      return {
        applied,
        skipped,
        editedByChange: changedFiles.some((changed) =>
          changed.replaceAll("\\", "/").startsWith(`${TEAM_CHECKS_DIR}/`),
        ),
      };
    });
});
