import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type {
  VcsDriverCapabilities,
  VcsError,
  VcsInitInput,
  VcsListRemotesResult,
  VcsListWorkspaceFilesResult,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewResult,
  VcsRepositoryIdentity,
} from "@t3tools/contracts";
import { CheckpointRef } from "@t3tools/contracts";
import * as VcsProcess from "./VcsProcess.ts";

export interface VcsCaptureCheckpointInput {
  readonly cwd: string;
  readonly checkpointRef: CheckpointRef;
}

export interface VcsHasCheckpointRefInput {
  readonly cwd: string;
  readonly checkpointRef: CheckpointRef;
}

export interface VcsDiffCheckpointsInput {
  readonly cwd: string;
  readonly fromCheckpointRef: CheckpointRef;
  readonly toCheckpointRef: CheckpointRef;
  readonly fallbackFromToHead?: boolean;
  readonly ignoreWhitespace: boolean;
  /** `paths` lists every path either side touches, NUL-separated and without rename pairing. */
  readonly format?: "patch" | "numstat" | "paths";
  /** Repository-relative paths left out of a patch, as the review diff leaves out unreadable files. */
  readonly excludePaths?: ReadonlyArray<string>;
}

export interface VcsDeleteCheckpointRefsInput {
  readonly cwd: string;
  readonly checkpointRefs: ReadonlyArray<CheckpointRef>;
}

export interface VcsDeleteCheckpointRefsUnderPrefixInput {
  readonly cwd: string;
  /** Ref namespace without a trailing slash; only refs strictly below it are deleted. */
  readonly prefix: string;
}

/**
 * One observation of a workspace's Git tree, taken without touching the
 * user's index or refs. `complete` carries the written tree plus the resolved
 * repository paths it was measured under; `unsupported` names why no tree
 * could be observed.
 */
export type VcsTreeObservation =
  | {
      readonly kind: "complete";
      readonly treeOid: string;
      readonly topLevel: string;
      readonly commonDir: string;
    }
  | {
      readonly kind: "unsupported";
      readonly reason: "not-git" | "sparse" | "gitlink" | "staging-failed";
    };

export interface VcsCheckpointOps {
  readonly captureCheckpoint: (input: VcsCaptureCheckpointInput) => Effect.Effect<void, VcsError>;
  readonly hasCheckpointRef: (input: VcsHasCheckpointRefInput) => Effect.Effect<boolean, VcsError>;
  readonly diffCheckpoints: (input: VcsDiffCheckpointsInput) => Effect.Effect<string, VcsError>;
  readonly deleteCheckpointRefs: (
    input: VcsDeleteCheckpointRefsInput,
  ) => Effect.Effect<void, VcsError>;
  readonly deleteCheckpointRefsUnderPrefix: (
    input: VcsDeleteCheckpointRefsUnderPrefixInput,
  ) => Effect.Effect<void, VcsError>;
  /**
   * Writes the current worktree tree through a private index and reports its
   * oid. Optional so non-Git drivers and light fakes can decline the op.
   */
  readonly observeTree?: (input: {
    readonly cwd: string;
  }) => Effect.Effect<VcsTreeObservation, VcsError>;
}

export class VcsDriver extends Context.Service<
  VcsDriver,
  {
    readonly capabilities: VcsDriverCapabilities;
    readonly execute: (
      input: Omit<VcsProcess.VcsProcessInput, "command">,
    ) => Effect.Effect<VcsProcess.VcsProcessOutput, VcsError>;
    readonly checkpoints?: VcsCheckpointOps;
    readonly detectRepository: (
      cwd: string,
    ) => Effect.Effect<VcsRepositoryIdentity | null, VcsError>;
    readonly isInsideWorkTree: (cwd: string) => Effect.Effect<boolean, VcsError>;
    readonly listWorkspaceFiles: (
      cwd: string,
    ) => Effect.Effect<VcsListWorkspaceFilesResult, VcsError>;
    readonly listRemotes: (cwd: string) => Effect.Effect<VcsListRemotesResult, VcsError>;
    readonly filterIgnoredPaths: (
      cwd: string,
      relativePaths: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<string>, VcsError>;
    readonly initRepository: (input: VcsInitInput) => Effect.Effect<void, VcsError>;
    readonly getDiffPreview?: (
      input: ReviewDiffPreviewInput,
    ) => Effect.Effect<ReviewDiffPreviewResult, VcsError>;
  }
>()("t3/vcs/VcsDriver") {}
