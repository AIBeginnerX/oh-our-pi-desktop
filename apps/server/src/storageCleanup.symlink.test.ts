import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveCleanupCandidate } from "./storageCleanup.ts";

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const parent = yield* fs.makeTempDirectoryScoped();
  const alias = path.join(parent, "alias");
  yield* fs.symlink(parent, alias);
  const root = path.join(alias, "worktrees");
  yield* fs.makeDirectory(root);
  const realRoot = yield* fs.realPath(root);
  return { fs, path, parent, root, realRoot };
});

describe("storage cleanup containment", () => {
  it.effect("recognizes the worktree and missing descendants through its parent's alias", () =>
    Effect.gen(function* () {
      const { fs, path, root, realRoot } = yield* fixture;
      const checkout = path.join(root, "feature");
      yield* fs.makeDirectory(checkout);
      assert.strictEqual(
        yield* resolveCleanupCandidate(root, realRoot, checkout),
        path.join(realRoot, "feature"),
      );
      const missing = path.join(checkout, "missing", "nested");
      assert.strictEqual(
        yield* resolveCleanupCandidate(realRoot, realRoot, missing),
        path.join(realRoot, "feature", "missing", "nested"),
      );
      assert.isNull(yield* resolveCleanupCandidate(root, realRoot, root));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a linked directory outside the root and its missing descendants", () =>
    Effect.gen(function* () {
      const { fs, path, parent, root, realRoot } = yield* fixture;
      const outside = path.join(parent, "worktrees-backup");
      yield* fs.makeDirectory(outside);
      const escape = path.join(root, "feature");
      yield* fs.symlink(outside, escape);
      assert.isNull(yield* resolveCleanupCandidate(root, realRoot, escape));
      assert.isNull(yield* resolveCleanupCandidate(root, realRoot, path.join(escape, "missing")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
