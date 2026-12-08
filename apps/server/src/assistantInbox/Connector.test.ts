// @effect-diagnostics nodeBuiltinImport:off - real process fixtures use temporary host files.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { type Connector, negotiate, processRunner, readRegistry } from "./Connector.ts";

const script = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { v, id, command, account, text } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const frame = (data) => JSON.stringify({ v, id, ok: true, ...data }) + "\\n";
if (account === "hang") {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
  writeFileSync("group.txt", String(process.pid) + " " + String(child.pid));
  setInterval(() => {}, 1000);
} else if (account === "oversized") {
  process.stdout.write("x".repeat(1024 * 1024 + 1));
} else if (account === "multiple") {
  process.stdout.write(frame({}) + frame({}));
} else if (account === "truncated") {
  process.stdout.write(frame({}).trimEnd());
} else if (account === "wrong_id") {
  process.stdout.write(frame({ id: "wrong" }));
} else if (account === "exit") {
  process.stdout.write(frame({}));
  process.exitCode = 2;
} else if (account === "domain") {
  process.stdout.write(frame({ ok: false, error: "login_required", retryable: false }));
} else if (command === "describe") {
  process.stdout.write(frame({ protocol: 1 }));
} else {
  process.stdout.write(frame({ text, cwd: process.cwd(), env: Object.keys(process.env) }));
}
`;

it.live.skipIf(HostProcessPlatform.defaultValue() === "win32")(
  "validates the registry, frames real UTF-8 RPC and kills a timed-out process group",
  () =>
    Effect.gen(function* () {
      const cwd = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(process.cwd(), ".assistant-inbox-test-")),
      );
      const kill = vi.spyOn(process, "kill");
      vi.stubEnv("OOP_SESSION_CREDENTIAL", "fake-parent-value");
      try {
        const scriptPath = NodePath.join(cwd, "fake.mjs");
        yield* Effect.promise(() => NodeFSP.writeFile(scriptPath, script));
        const connector: Connector = {
          id: "fake",
          label: "Fake",
          cwd,
          command: [process.execPath, scriptPath],
          autoWake: false,
        };
        const registry = NodePath.join(cwd, "connectors.json");
        expect(yield* Effect.promise(() => readRegistry(registry))).toEqual([]);
        const registryText = (command: readonly string[]) =>
          `{"connectors":{"fake":{"label":"Fake","command":[${command.map((arg) => `"${arg}"`).join(",")}],"autoWake":false}}}`;
        yield* Effect.promise(() =>
          NodeFSP.writeFile(registry, registryText(connector.command), { mode: 0o600 }),
        );
        expect(yield* Effect.promise(() => readRegistry(registry))).toEqual([connector]);
        yield* Effect.promise(() => NodeFSP.chmod(registry, 0o620));
        yield* Effect.promise(() => expect(readRegistry(registry)).rejects.toThrow("Unsafe"));
        yield* Effect.promise(() => NodeFSP.chmod(registry, 0o600));
        yield* Effect.promise(() =>
          NodeFSP.writeFile(registry, registryText([process.execPath, "relative.mjs"])),
        );
        yield* Effect.promise(() => expect(readRegistry(registry)).rejects.toThrow("Invalid"));

        const raw = processRunner(1_500);
        const run = negotiate(raw);
        const result = yield* run(connector, { command: "send", account: "normal", text: "한글" });
        expect(result).toMatchObject({ ok: true, text: "한글", cwd });
        expect(result).not.toMatchObject({
          env: expect.arrayContaining(["OOP_SESSION_CREDENTIAL"]),
        });
        for (const [account, code, execution] of [
          ["multiple", "connector_framing", true],
          ["wrong_id", "connector_framing", true],
          ["truncated", "connector_framing", true],
          ["oversized", "connector_output_too_large", true],
          ["exit", "connector_exit", true],
          ["domain", "login_required", false],
          ["hang", "connector_timeout", true],
        ] as const) {
          const result = yield* Effect.result(run(connector, { command: "poll", account }));
          expect(result).toMatchObject({ _tag: "Failure", failure: { code, execution } });
        }
        const [leader, child] = (yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(cwd, "group.txt"), "utf8"),
        ))
          .split(" ")
          .map(Number);
        expect(leader).toBeGreaterThan(0);
        expect(child).toBeGreaterThan(0);
        expect(kill).toHaveBeenCalledWith(-leader!, "SIGKILL");
      } finally {
        vi.unstubAllEnvs();
        kill.mockRestore();
        yield* Effect.promise(() => NodeFSP.rm(cwd, { recursive: true, force: true }));
      }
    }),
);

it.effect("negotiates once and disables only the connector with an unsupported protocol", () =>
  Effect.gen(function* () {
    const first: Connector = {
      id: "first",
      label: "First",
      cwd: "/",
      command: ["/unused"],
      autoWake: false,
    };
    const calls: string[] = [];
    const run = negotiate((connector, { command }) =>
      Effect.sync(() => {
        calls.push(`${connector.id}:${command}`);
        return { protocol: connector.id === "first" ? 2 : 1 };
      }),
    );
    const second = { ...first, id: "second" };
    for (let i = 0; i < 2; i++) {
      expect(yield* Effect.result(run(first, { command: "accounts" }))).toMatchObject({
        _tag: "Failure",
        failure: { code: "unsupported_version" },
      });
      yield* run(second, { command: "accounts" });
    }
    expect(calls).toEqual([
      "first:describe",
      "second:describe",
      "second:accounts",
      "second:accounts",
    ]);
  }),
);
