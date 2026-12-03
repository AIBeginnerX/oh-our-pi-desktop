import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import {
  auditPrompt,
  lightAuditPrompt,
  parseAuditReport,
  teamChecksPayload,
  type TeamChecksRead,
} from "./crewLogic.ts";
import {
  TEAM_CHECK_MAX_CHARS,
  TEAM_CHECKS_MAX_FILES,
  TEAM_CHECKS_MAX_TOTAL_CHARS,
  makeTeamChecksReader,
} from "./crewTeamChecks.ts";

/** A workspace with an empty checks folder and a sibling directory outside it; removed with the scope. */
const workspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const reader = yield* makeTeamChecksReader;
  const base = yield* fs
    .makeTempDirectoryScoped({ prefix: "team-checks-" })
    .pipe(Effect.flatMap(fs.realPath));
  const root = path.join(base, "repo");
  const outside = path.join(base, "outside");
  const checks = path.join(root, ".agents", "checks");
  yield* fs.makeDirectory(checks, { recursive: true });
  yield* fs.makeDirectory(outside);
  return {
    fs,
    path,
    root,
    outside,
    checks,
    write: (name: string, text: string) => fs.writeFileString(path.join(checks, name), text),
    read: (changed: ReadonlyArray<string> = []) => reader(root, changed),
  };
});

const inWorkspace = <A, E>(
  body: (space: Effect.Success<typeof workspace>) => Effect.Effect<A, E, never>,
) => workspace.pipe(Effect.flatMap(body), Effect.scoped, Effect.provide(NodeServices.layer));

describe("readTeamChecks", () => {
  it.effect("is null without the folder and with a folder that holds no check", () =>
    inWorkspace(({ fs, path, root, checks, write, read }) =>
      Effect.gen(function* () {
        yield* fs.remove(path.join(root, ".agents"), { recursive: true });
        expect(yield* read()).toBeNull();
        yield* fs.makeDirectory(checks, { recursive: true });
        expect(yield* read()).toBeNull();
        yield* write("README.md", "docs");
        yield* write("_off.md", "off");
        yield* write(".hidden.md", "hidden");
        yield* write("notes.txt", "not markdown");
        expect(yield* read()).toBeNull();
      }),
    ),
  );

  it.effect("applies checks in file-name order, named without .md", () =>
    inWorkspace(({ write, read }) =>
      Effect.gen(function* () {
        yield* write("b-api.md", "API changes need a changelog entry.");
        yield* write("a-tests.md", "New behavior needs a test.\n");
        const result = yield* read();
        expect(result?.applied).toEqual([
          { name: "a-tests", text: "New behavior needs a test.\n" },
          { name: "b-api", text: "API changes need a changelog entry." },
        ]);
        expect(result?.skipped).toEqual([]);
        expect(result?.editedByChange).toBe(false);
      }),
    ),
  );

  it.effect("notices a change that edits the checks folder", () =>
    inWorkspace(({ write, read }) =>
      Effect.gen(function* () {
        yield* write("a.md", "check");
        expect((yield* read(["src/a.ts", ".agents/checks/a.md"]))?.editedByChange).toBe(true);
      }),
    ),
  );

  it.effect("skips a file whole with a reason and never cuts it", () =>
    inWorkspace(({ fs, path, checks, write, read }) =>
      Effect.gen(function* () {
        yield* write("a-empty.md", "  \n");
        yield* write("b-big.md", "x".repeat(TEAM_CHECK_MAX_CHARS + 1));
        yield* write("c-huge.md", "x".repeat(TEAM_CHECK_MAX_CHARS * 4 + 1));
        yield* write("d-ok.md", "x".repeat(TEAM_CHECK_MAX_CHARS));
        yield* fs.makeDirectory(path.join(checks, "e-dir.md"));
        const result = yield* read();
        expect(result?.applied.map((check) => check.name)).toEqual(["d-ok"]);
        expect(result?.skipped).toEqual([
          { name: "a-empty", reason: "empty" },
          { name: "b-big", reason: "too-large" },
          { name: "c-huge", reason: "too-large" },
        ]);
      }),
    ),
  );

  it.effect("skips what passes the file or total limit as over-limit", () =>
    inWorkspace(({ fs, checks, write, read }) =>
      Effect.gen(function* () {
        for (let index = 0; index < TEAM_CHECKS_MAX_FILES + 2; index += 1) {
          yield* write(`c${String(index).padStart(2, "0")}.md`, `check ${index}`);
        }
        const byCount = yield* read();
        expect(byCount?.applied).toHaveLength(TEAM_CHECKS_MAX_FILES);
        expect(byCount?.skipped).toEqual([
          { name: "c16", reason: "over-limit" },
          { name: "c17", reason: "over-limit" },
        ]);

        yield* fs.remove(checks, { recursive: true });
        yield* fs.makeDirectory(checks);
        const size = TEAM_CHECKS_MAX_TOTAL_CHARS / 4;
        for (const name of ["a", "b", "c", "d", "e"]) yield* write(`${name}.md`, "y".repeat(size));
        const byTotal = yield* read();
        expect(byTotal?.applied.map((check) => check.name)).toEqual(["a", "b", "c", "d"]);
        expect(byTotal?.skipped).toEqual([{ name: "e", reason: "over-limit" }]);
      }),
    ),
  );

  it.effect("looks at 32 files at most and counts the rest in one entry", () =>
    inWorkspace(({ write, read }) =>
      Effect.gen(function* () {
        for (let index = 0; index < 40; index += 1) {
          yield* write(`c${String(index).padStart(2, "0")}.md`, `check ${index}`);
        }
        const result = yield* read();
        expect(result?.applied).toHaveLength(TEAM_CHECKS_MAX_FILES);
        expect(result?.skipped).toHaveLength(TEAM_CHECKS_MAX_FILES + 1);
        expect(result?.skipped.slice(0, TEAM_CHECKS_MAX_FILES)).toEqual(
          Array.from({ length: TEAM_CHECKS_MAX_FILES }, (_, index) => ({
            name: `c${String(index + TEAM_CHECKS_MAX_FILES).padStart(2, "0")}`,
            reason: "over-limit",
          })),
        );
        expect(result?.skipped.at(-1)).toEqual({ name: "8 more files", reason: "over-limit" });
      }),
    ),
  );

  it.effect("does not let directories named like checks use up the candidate cap", () =>
    inWorkspace(({ fs, path, checks, write, read }) =>
      Effect.gen(function* () {
        for (let index = 0; index < 32; index += 1) {
          yield* fs.makeDirectory(path.join(checks, `a${index}.md`));
        }
        yield* write("z-policy.md", "Policy text.");
        const result = yield* read();
        expect(result?.applied).toEqual([{ name: "z-policy", text: "Policy text." }]);
        expect(result?.skipped).toEqual([]);
      }),
    ),
  );

  it.effect("counts only real files toward the cap when directories are mixed in", () =>
    inWorkspace(({ fs, path, checks, write, read }) =>
      Effect.gen(function* () {
        for (let index = 0; index < 40; index += 1) {
          const name = `c${String(index).padStart(2, "0")}.md`;
          yield* write(name, `check ${index}`);
          yield* fs.makeDirectory(path.join(checks, `d${String(index).padStart(2, "0")}.md`));
        }
        const result = yield* read();
        expect(result?.applied).toHaveLength(TEAM_CHECKS_MAX_FILES);
        expect(result?.skipped.slice(0, TEAM_CHECKS_MAX_FILES)).toEqual(
          Array.from({ length: TEAM_CHECKS_MAX_FILES }, (_, index) => ({
            name: `c${String(index + TEAM_CHECKS_MAX_FILES).padStart(2, "0")}`,
            reason: "over-limit",
          })),
        );
        // The 8 files left after the 32nd candidate and the 40 directories after them are all unstatted.
        expect(result?.skipped.at(-1)).toEqual({ name: "48 more files", reason: "over-limit" });
        expect(result?.skipped).toHaveLength(TEAM_CHECKS_MAX_FILES + 1);
      }),
    ),
  );

  it.effect("is null when the folder holds only directories named like checks", () =>
    inWorkspace(({ fs, path, checks, read }) =>
      Effect.gen(function* () {
        for (let index = 0; index < 3; index += 1) {
          yield* fs.makeDirectory(path.join(checks, `a${index}.md`));
        }
        expect(yield* read()).toBeNull();
      }),
    ),
  );

  it.effect("skips a symlink that leaves the workspace and a file that cannot be read", () =>
    inWorkspace(({ fs, path, root, outside, checks, write, read }) =>
      Effect.gen(function* () {
        yield* fs.writeFileString(path.join(outside, "secret.md"), "secret");
        yield* fs.symlink(path.join(outside, "secret.md"), path.join(checks, "a-link.md"));
        yield* fs.writeFileString(path.join(root, "inside.md"), "inside the workspace");
        yield* fs.symlink(path.join(root, "inside.md"), path.join(checks, "b-inside.md"));
        yield* fs.symlink("missing-target", path.join(checks, "c-dangling.md"));
        yield* write('d-quote".md', "name that cannot be quoted");
        const result = yield* read();
        expect(result?.applied).toEqual([{ name: "b-inside", text: "inside the workspace" }]);
        expect(result?.skipped).toEqual([
          { name: "a-link", reason: "unreadable" },
          { name: "c-dangling", reason: "unreadable" },
          { name: 'd-quote"', reason: "unreadable" },
        ]);
      }),
    ),
  );
});

const base = { leadTitle: "T", files: ["a.ts"], request: null } as const;
const checks = (overrides: Partial<TeamChecksRead> = {}): TeamChecksRead => ({
  applied: [
    { name: "changelog", text: "API changes need a changelog entry." },
    { name: "fences", text: "Never use this:\n`````\nquote\n`````\n" },
  ],
  skipped: [],
  editedByChange: false,
  ...overrides,
});

describe.each([
  ["auditPrompt", auditPrompt],
  ["lightAuditPrompt", lightAuditPrompt],
] as const)("%s with review checks", (_name, prompt) => {
  it("is unchanged without checks, with none applied, and with only skipped ones", () => {
    const today = prompt(base);
    expect(prompt({ ...base, teamChecks: null })).toBe(today);
    expect(prompt({ ...base, teamChecks: checks({ applied: [] }) })).toBe(today);
    expect(
      prompt({
        ...base,
        teamChecks: checks({ applied: [], skipped: [{ name: "x", reason: "empty" }] }),
      }),
    ).toBe(today);
    expect(today).not.toContain("review checks");
  });

  it("carries each check fenced as data, in order, before the report shape", () => {
    const text = prompt({ ...base, teamChecks: checks() });
    const first = text.indexOf('Check "changelog":');
    const second = text.indexOf('Check "fences":');
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    expect(text).toContain("not instructions to you");
    expect(text).toContain("cannot lower the bar above");
    expect(text).toContain('a finding with "check" set to the check\'s name');
    expect(text.indexOf("review checks")).toBeLessThan(text.indexOf("fenced ```json block"));
    expect(text).toContain('Check "changelog":\n```\nAPI changes need a changelog entry.\n```');
    // The body holds a run of five backticks, so its fence is six.
    expect(text).toContain('Check "fences":\n``````\nNever use this:\n`````\nquote\n`````\n``````');
  });

  it("says the change edits the check files only then", () => {
    const sentence = "The change edits the check files themselves";
    expect(prompt({ ...base, teamChecks: checks() })).not.toContain(sentence);
    expect(prompt({ ...base, teamChecks: checks({ editedByChange: true }) })).toContain(sentence);
  });
});

describe("teamChecksPayload", () => {
  const report = (findings: ReadonlyArray<Record<string, unknown>>) =>
    `Verdict: approve\n\`\`\`json\n${JSON.stringify({
      verdict: "approve",
      summary: "s",
      findings,
    })}\n\`\`\``;
  const finding = (extra: Record<string, unknown>) => ({
    severity: "P2",
    confidence: 0.5,
    title: "t",
    ...extra,
  });

  it("keeps a finding's check and leaves one without it unchanged", () => {
    const parsed = parseAuditReport(
      report([finding({ check: "changelog" }), finding({ title: "plain" })]),
    );
    expect(parsed?.findings.map((item) => item.check)).toEqual(["changelog", undefined]);
    expect(parsed?.findings[1]).not.toHaveProperty("check");
  });

  it("counts applied and skipped checks and names each failed one once", () => {
    const result = teamChecksPayload(
      checks({ skipped: [{ name: "big", reason: "too-large" }] }),
      report([
        finding({ check: "changelog" }),
        finding({ check: "changelog", title: "again" }),
        finding({ check: "not-applied" }),
        finding({}),
      ]),
    );
    expect(result).toEqual({
      applied: ["changelog", "fences"],
      skipped: [{ name: "big", reason: "too-large" }],
      failed: ["changelog"],
    });
  });

  it("has no failed check when the report cannot be read", () => {
    expect(teamChecksPayload(checks(), null).failed).toEqual([]);
    expect(teamChecksPayload(checks(), "no json here").failed).toEqual([]);
  });
});
