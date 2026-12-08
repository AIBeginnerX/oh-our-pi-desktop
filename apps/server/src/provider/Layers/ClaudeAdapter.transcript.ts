// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { isUuid } from "./ClaudeAdapter.results.ts";

// Mirror the Claude SDK's project directory naming, including its long-path hash.
export function claudeProjectSlug(cwd: string): string {
  const slug = cwd.replace(/[^a-zA-Z0-9]/g, "-");
  if (slug.length <= 200) return slug;
  let hash = 0;
  for (let index = 0; index < cwd.length; index++) {
    hash = ((hash << 5) - hash + cwd.charCodeAt(index)) | 0;
  }
  return `${slug.slice(0, 200)}-${Math.abs(hash).toString(36)}`;
}

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function requireDirectory(path: string): Promise<void> {
  if (!(await NodeFSP.lstat(path)).isDirectory()) {
    throw new Error("Claude transcript directories must be regular directories.");
  }
}

async function hasTranscript(path: string): Promise<boolean> {
  try {
    if (!(await NodeFSP.lstat(path)).isFile()) {
      throw new Error("Claude transcript must be a regular file.");
    }
    return true;
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return false;
    throw error;
  }
}

async function findSourceTranscript(
  sourceDir: string,
  slug: string,
  filename: string,
): Promise<string | null> {
  try {
    const sourceProjects = NodePath.join(await NodeFSP.realpath(sourceDir), "projects");
    const sourceProject = NodePath.join(sourceProjects, slug);
    await requireDirectory(sourceProjects);
    await requireDirectory(sourceProject);
    const source = NodePath.join(sourceProject, filename);
    return (await hasTranscript(source)) ? source : null;
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return null;
    throw error;
  }
}

/**
 * Bring a Claude session transcript into this account's config dir before resuming it.
 * `sourceIsLatest`: the resume cursor recorded `sourceDirs[0]` as the account that wrote the
 * session last, so that copy must exist and replaces an older one left here by an earlier
 * switch. Otherwise (a cursor from before dirs were recorded) the first of `sourceDirs` that
 * holds the session only fills in a missing transcript, and finding none leaves the resume to
 * Claude as before.
 */
export async function migrateClaudeTranscript(input: {
  readonly sourceDirs: ReadonlyArray<string>;
  readonly targetDir: string;
  readonly cwd: string;
  readonly sessionId: string;
  readonly sourceIsLatest: boolean;
}): Promise<void> {
  const { sourceDirs, targetDir, cwd, sessionId } = input;
  if (sourceDirs.some((dir) => !NodePath.isAbsolute(dir)) || !isUuid(sessionId)) {
    throw new Error("Invalid Claude transcript location.");
  }

  const slug = claudeProjectSlug(await NodeFSP.realpath(cwd));
  await NodeFSP.mkdir(targetDir, { recursive: true });
  const targetProjects = NodePath.join(await NodeFSP.realpath(targetDir), "projects");
  const targetProject = NodePath.join(targetProjects, slug);
  for (const directory of [targetProjects, targetProject]) {
    await NodeFSP.mkdir(directory, { recursive: true });
    await requireDirectory(directory);
  }

  const filename = `${sessionId}.jsonl`;
  const target = NodePath.join(targetProject, filename);
  const targetExists = await hasTranscript(target);
  if (targetExists && !input.sourceIsLatest) return;

  let source: string | null = null;
  for (const dir of sourceDirs) {
    source = await findSourceTranscript(dir, slug, filename);
    if (source !== null) break;
  }
  if (source === null) {
    // Resuming an older copy here would silently drop the turns the other account ran.
    if (input.sourceIsLatest) {
      throw new Error(
        "The conversation's latest transcript is missing from the Claude account that last ran it.",
      );
    }
    return;
  }

  if (!targetExists) {
    try {
      await NodeFSP.copyFile(source, target, NodeFS.constants.COPYFILE_EXCL);
      return;
    } catch (error) {
      if (!hasErrorCode(error, "EEXIST") || !(await hasTranscript(target))) throw error;
    }
  }
  // Replace through a sibling file so a failed copy never leaves a truncated transcript.
  const temporary = NodePath.join(targetProject, `.${filename}.${process.pid}.tmp`);
  try {
    await NodeFSP.copyFile(source, temporary);
    await NodeFSP.rename(temporary, target);
  } finally {
    await NodeFSP.rm(temporary, { force: true });
  }
}
