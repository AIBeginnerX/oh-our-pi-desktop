import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ForgejoCli from "./ForgejoCli.ts";
import * as ForgejoSourceControlProvider from "./ForgejoSourceControlProvider.ts";

const provider = (repository: string, paths: Array<string>) =>
  ForgejoSourceControlProvider.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ForgejoCli.ForgejoCli)({
          resolveRepository: () => Effect.succeed({ repository } as never),
          api: (input) => {
            paths.push(input.path);
            return Effect.succeed({
              stdout: JSON.stringify({
                full_name: "acme/web",
                clone_url: "https://forge.test/acme/web.git",
                ssh_url: "git@forge.test:acme/web.git",
              }),
            } as never);
          },
        }),
        Layer.mock(FileSystem.FileSystem)({} as never),
        Layer.mock(VcsProcess.VcsProcess)({}),
      ),
    ),
  );

it.effect("refuses repository paths with dot elements before calling the API", () =>
  Effect.gen(function* () {
    const paths: Array<string> = [];
    // `flip` only takes a typed failure: a thrown error would be a defect and fail the test.
    const error = yield* Effect.gen(function* () {
      const forgejo = yield* provider("acme/../admin", paths);
      return yield* forgejo.getRepositoryCloneUrls({ cwd: "/w", repository: "acme/../admin" });
    }).pipe(Effect.flip);
    assert.strictEqual(error._tag, "SourceControlProviderError");
    assert.deepStrictEqual(paths, []);
  }),
);

it.effect("keeps requesting an ordinary owner/name path", () =>
  Effect.gen(function* () {
    const paths: Array<string> = [];
    const forgejo = yield* provider("acme/web", paths);
    yield* forgejo.getRepositoryCloneUrls({ cwd: "/w", repository: "acme/web" });
    assert.deepStrictEqual(paths, ["repos/acme/web"]);
  }),
);
