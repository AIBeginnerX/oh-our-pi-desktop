/**
 * Files neither a mission task nor the nightly loop may change on its own: what judges their work,
 * what builds and publishes a release, and this list. It lives here, not beside the loop, because
 * the public source has no `scripts/loop*` and the server must build without them.
 *
 * @module protectedPaths
 */
export const PROTECTED_PATTERNS: ReadonlyArray<string> = [
  "evals/**",
  "apps/server/scripts/eval*.ts",
  "apps/server/scripts/loop*",
  "apps/server/src/mission/protectedPaths.ts",
  ".github/**",
  "AGENTS.md",
  "CLAUDE.md",
  ".agents/skills/oop-experiment/**",
  "**/package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "OOP_RELEASE.json",
  "UPSTREAM.json",
  "scripts/publish-*",
  "scripts/macos.mjs",
  "scripts/build-oop-*",
  "packaging/**",
  "infra/**",
  "tools/public-export/**",
  "**/.env*",
];

function matches(path: string, pattern: string): boolean {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    if (pattern.slice(i, i + 3) === "**/") {
      source += "(?:.*/)?";
      i += 2;
    } else if (pattern.slice(i) === "/**") {
      source += "/.*";
      break;
    } else if (pattern[i] === "*") source += "[^/]*";
    else source += pattern[i]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  // Case-insensitive: on the default macOS filesystem `Evals/x` writes into `evals/`.
  return new RegExp(`^${source}$`, "i").test(path);
}

export function protectedChanges(paths: ReadonlyArray<string>): string[] {
  return paths.filter(
    (path) =>
      path.startsWith("/") ||
      path.includes("..") ||
      PROTECTED_PATTERNS.some((pattern) => matches(path, pattern)),
  );
}
