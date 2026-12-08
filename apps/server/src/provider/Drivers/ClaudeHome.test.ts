import * as NodeOS from "node:os";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceEnvironment } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  claudeSignedOutMessage,
  makeClaudeCapabilitiesCacheKey,
  makeClaudeContinuationGroupKey,
  makeClaudeEnvironment,
  resolveClaudeConfigDirs,
  resolveClaudeHomePath,
} from "./ClaudeHome.ts";

const decodeEnvironment = Schema.decodeUnknownSync(ProviderInstanceEnvironment);

it.layer(NodeServices.layer)("ClaudeHome", (it) => {
  describe("Claude home resolution", () => {
    it.effect("finds each account's dir from its homePath or its own CLAUDE_CONFIG_DIR", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const dirs = yield* resolveClaudeConfigDirs(
          [
            { config: {} },
            { config: { homePath: "/accounts/a" } },
            {
              config: {},
              environment: decodeEnvironment([{ name: "CLAUDE_CONFIG_DIR", value: "/accounts/b" }]),
            },
            { config: { homePath: 42 } },
          ],
          { CLAUDE_CONFIG_DIR: "/accounts/default" },
        );
        expect(dirs).toEqual([
          path.resolve("/accounts/default"),
          path.resolve("/accounts/a"),
          path.resolve("/accounts/b"),
        ]);
      }),
    );

    it.effect("treats empty, ~/.claude, and the expanded default as the same Claude home", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const resolved = path.resolve(path.join(NodeOS.homedir(), ".claude"));

        expect(yield* resolveClaudeHomePath({ homePath: "" })).toBe(resolved);
        expect(yield* resolveClaudeHomePath({ homePath: "~/.claude" })).toBe(resolved);
        expect(yield* resolveClaudeHomePath({ homePath: resolved })).toBe(resolved);
        expect(yield* makeClaudeEnvironment({ homePath: "" })).toBe(process.env);

        const key = "claude:shared";
        expect(yield* makeClaudeContinuationGroupKey()).toBe(key);
        expect(yield* makeClaudeContinuationGroupKey()).toBe(key);
        expect(yield* makeClaudeContinuationGroupKey()).toBe(key);
      }),
    );

    it.effect(
      "resolves configured Claude HOME and keeps continuation shared and separates the cache",
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const homePath = "~/.claude-work";
          const resolved = path.resolve(NodeOS.homedir(), ".claude-work");

          expect(yield* resolveClaudeHomePath({ homePath })).toBe(resolved);
          expect((yield* makeClaudeEnvironment({ homePath })).CLAUDE_CONFIG_DIR).toBe(resolved);
          expect(yield* makeClaudeContinuationGroupKey()).toBe("claude:shared");
          expect(yield* makeClaudeCapabilitiesCacheKey({ binaryPath: "claude", homePath })).toBe(
            `claude\0${resolved}\0`,
          );
        }),
    );

    it.effect("uses inherited CLAUDE_CONFIG_DIR when homePath is empty", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const inherited = path.resolve("/tmp/claude-inherited");
        const environment = { CLAUDE_CONFIG_DIR: inherited };

        expect(yield* resolveClaudeHomePath({ homePath: "" }, environment)).toBe(inherited);
        expect(yield* makeClaudeContinuationGroupKey()).toBe("claude:shared");

        const explicit = path.resolve(NodeOS.homedir(), ".claude-work");
        expect(yield* resolveClaudeHomePath({ homePath: "~/.claude-work" }, environment)).toBe(
          explicit,
        );
      }),
    );

    it("points the signed-out hint at the configured Claude home", () => {
      expect(claudeSignedOutMessage({ configDir: undefined, cwd: "/synthetic" })).toContain(
        "run `claude auth login`",
      );
      const configDir = "/synthetic/Claude work's $literal";
      const message = claudeSignedOutMessage({ configDir, cwd: "/synthetic/project" });
      expect(message).toContain(`CLAUDE_CONFIG_DIR set to "${configDir}"`);
      expect(message).not.toContain("CLAUDE_CONFIG_DIR=");
      expect(message).toContain("then start a new thread");
    });

    it.effect("separates capability probes by cwd", () =>
      Effect.gen(function* () {
        const config = { binaryPath: "claude", homePath: "" };
        const first = yield* makeClaudeCapabilitiesCacheKey(config, "/repo-a");
        const second = yield* makeClaudeCapabilitiesCacheKey(config, "/repo-b");
        expect(first).not.toBe(second);
      }),
    );
  });
});
