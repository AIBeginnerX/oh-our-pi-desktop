import { assert, it } from "@effect/vitest";
import { PROTECTED_PATTERNS, protectedChanges } from "./protectedPaths.ts";

it("blocks every protected pattern, traversal and absolute paths", () => {
  const paths = PROTECTED_PATTERNS.map((p) =>
    p.replace("**/", "deep/nested/").replace("/**", "/deep/file").replace("*", "sample"),
  );
  paths.push(
    "package.json",
    ".env",
    "a/b/.env.local",
    "../src/a.ts",
    "/src/a.ts",
    "scripts/publish-site.mjs",
  );
  assert.deepEqual(protectedChanges(paths), paths);
  assert.deepEqual(
    protectedChanges([
      "src/eval.ts",
      "apps/server/scripts/nested/evalFoo.ts",
      "apps/web/src/package.json.ts",
      "env",
      "src/a.ts",
    ]),
    [],
  );
});

it("matches protected paths regardless of case", () => {
  assert.deepEqual(protectedChanges(["Evals/tasks/x.json", "AGENTS.MD", "src/a.ts"]), [
    "Evals/tasks/x.json",
    "AGENTS.MD",
  ]);
});
