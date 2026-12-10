import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { HostProcessArchitecture, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import { SshPasswordPrompt } from "./auth.ts";
import { SshCommandError } from "./errors.ts";
import {
  buildRemoteLaunchScript,
  buildRemotePairingScript,
  buildRemoteStopScript,
  buildRemoteT3RunnerScript,
  SshInvalidArchiveVersionError,
  SshMissingRunnerError,
  describeReadinessCause,
  issueRemotePairingToken,
  launchOrReuseRemoteServer,
  REMOTE_PICK_PORT_SCRIPT,
  SshEnvironmentManager,
  waitForHttpReady,
} from "./tunnel.ts";

const TEST_NODE_ENGINE_RANGE = "^22.16 || ^23.11 || >=24.10";

const makeSuccessfulProcess = (stdout: string) => {
  const stdoutStream = Stream.make(new TextEncoder().encode(stdout));
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(123),
    stdout: stdoutStream,
    stderr: Stream.empty,
    all: stdoutStream,
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
};

const makeDelayedSuccessfulProcess = (stdout: string, delayMs: number) => {
  const process = makeSuccessfulProcess(stdout);
  return {
    ...process,
    exitCode: Effect.sleep(Duration.millis(delayMs)).pipe(
      Effect.as(ChildProcessSpawner.ExitCode(0)),
    ),
  };
};

const makeRunningProcess = (onKill: () => void) => {
  let finish: ((exitCode: ChildProcessSpawner.ExitCode) => void) | null = null;
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(123),
    stdout: Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    exitCode: Effect.callback<ChildProcessSpawner.ExitCode>((resume) => {
      finish = (exitCode) => resume(Effect.succeed(exitCode));
      return Effect.sync(() => {
        finish = null;
      });
    }),
    isRunning: Effect.succeed(true),
    kill: () =>
      Effect.sync(() => {
        onKill();
        finish?.(ChildProcessSpawner.ExitCode(143));
      }),
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
};

const testHttpClient = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 200 }))),
);

const hangingHttpClient = HttpClient.make(() => Effect.never);

const testNetService = NetService.NetService.of({
  canListenOnHost: () => Effect.succeed(true),
  isPortAvailableOnLoopback: () => Effect.succeed(true),
  hasListenerOnHost: () => Effect.succeed(false),
  reserveLoopbackPort: () => Effect.succeed(41_773),
  findAvailablePort: (preferred) => Effect.succeed(preferred),
});

function commandArgs(command: ChildProcess.Command): ReadonlyArray<string> {
  return command._tag === "StandardCommand" ? command.args : [];
}

const ARCHIVE = { archiveVersion: "1.2.3-preview.20260911.4" } as const;
const NODE_SCRIPT = {
  nodeScriptPath: "/Users/julius/Development/Work/codething-mvp/apps/server/dist/bin.mjs",
} as const;

describe("ssh tunnel scripts", () => {
  it("installs and runs the release archive without Node, npm, or npx", () => {
    const script = buildRemoteT3RunnerScript(ARCHIVE);

    assert.include(script, "T3_ARCHIVE_VERSION='1.2.3-preview.20260911.4'");
    assert.include(script, "T3_NODE_SCRIPT_PATH=''");
    assert.include(
      script,
      "T3_RELEASE_BASE_URL='https://github.com/pingdotgg/t3code/releases/download'",
    );
    assert.include(script, 'T3_RUNTIME_DIR="$HOME/.t3/runtime/versions/$T3_ARCHIVE_VERSION"');
    assert.include(script, 'T3_ARCHIVE="t3-$T3_ARCHIVE_VERSION-$T3_PLATFORM-$T3_ARCH.tar.gz"');
    assert.include(script, "SHA256SUMS");
    assert.include(script, 'exec "$T3_RUNTIME_DIR/t3" "$@"');
    assert.notInclude(script, "npx");
    assert.notInclude(script, "npm exec");
    assert.notInclude(script, "t3@latest");
    assert.notInclude(script, 'exec t3 "$@"');
    // Concurrent launches serialize on a per-version mkdir lock and recheck
    // the completion marker after acquiring it.
    assert.include(
      script,
      'T3_LOCK="$HOME/.t3/runtime/versions/.$T3_ARCHIVE_VERSION.install.lock"',
    );
    // mkdir is the exclusive create; the pid follows atomically. A dead owner
    // is reclaimed at once, a never-published owner after a short grace.
    assert.include(script, 'while ! mkdir "$T3_LOCK" 2>/dev/null; do');
    assert.include(script, 'mv "$T3_LOCK/pid.tmp" "$T3_LOCK/pid"');
    assert.include(script, 'if ! kill -0 "$T3_LOCK_OWNER" 2>/dev/null; then');
    assert.include(script, 'if [ "$T3_LOCK_UNOWNED" -ge 5 ]; then');
    assert.include(script, 'if [ "$T3_LOCK_WAITED" -ge 360 ]; then');
    assert.include(script, '"$T3_STAGING/SHA256SUMS" 30');
    assert.include(script, '"$T3_STAGING/$T3_ARCHIVE" 240');
    assert.notInclude(script, "T3_LOCK_CANDIDATE");
    assert.notInclude(script, "-mmin");
    assert.equal(script.split("if ! t3_runtime_ready; then").length - 1, 2);
    assert.isBelow(
      script.indexOf('"$T3_STAGING/t3" --version'),
      script.indexOf('> "$T3_STAGING/.install-complete"'),
    );
    // Node discovery is defined for the dev path but only ever invoked inside
    // the node-script branch, which the archive path skips entirely.
    assert.equal(script.split("ensure_remote_node_path || true").length - 1, 1);
    assert.isBelow(
      script.indexOf("ensure_remote_node_path || true"),
      script.indexOf('exec node "$T3_NODE_SCRIPT_PATH" "$@"'),
    );
    assert.isBelow(
      script.indexOf('exec node "$T3_NODE_SCRIPT_PATH" "$@"'),
      script.indexOf("T3_ARCHIVE_VERSION="),
    );

    const launch = buildRemoteLaunchScript({
      ...ARCHIVE,
      releaseBaseUrl: "https://mirror.example/t3/",
    });
    assert.include(launch, "T3_ARCHIVE_MODE=1");
    assert.include(launch, "T3_RELEASE_BASE_URL='https://mirror.example/t3'");
    assert.include(launch, '"$RUNNER_FILE" __ssh-helper pick-port "$PORT_FILE"');
    assert.include(launch, '"$RUNNER_FILE" __ssh-helper wait-ready "$REMOTE_PORT"');
    assert.include(launch, '"$RUNNER_FILE" __ssh-helper runtime-port "$DEFAULT_RUNTIME_FILE"');
    assert.include(buildRemoteLaunchScript(NODE_SCRIPT), "T3_ARCHIVE_MODE=0");
  });

  it("rejects archive versions that are not a single exact version segment", () => {
    for (const archiveVersion of [
      "../other",
      "1.2.3/evil",
      "1.2.3\\evil",
      "1.2.3-preview.1 x",
      "1.2.3-preview.1\nrm -rf /",
      "v1.2.3",
    ]) {
      assert.throws(
        () => buildRemoteT3RunnerScript({ archiveVersion }),
        SshInvalidArchiveVersionError,
        undefined,
        archiveVersion,
      );
    }
    assert.include(
      buildRemoteT3RunnerScript(ARCHIVE),
      "T3_ARCHIVE_VERSION='1.2.3-preview.20260911.4'",
    );
  });

  it("refuses to build a runner with neither an archive version nor a node script", () => {
    for (const input of [undefined, {}, { archiveVersion: "  " }, { nodeScriptPath: null }]) {
      assert.throws(() => buildRemoteT3RunnerScript(input), SshMissingRunnerError);
    }
    assert.throws(() => buildRemoteLaunchScript(), SshMissingRunnerError);
  });

  it("does not hard-code a remote node engine range", () => {
    const script = buildRemoteT3RunnerScript(NODE_SCRIPT);

    assert.include(script, "T3_NODE_ENGINE_RANGE=''");
    assert.notInclude(script, TEST_NODE_ENGINE_RANGE);
  });

  it("builds the remote t3 runner with a node script override", () => {
    const script = buildRemoteT3RunnerScript({
      ...NODE_SCRIPT,
      nodeEngineRange: TEST_NODE_ENGINE_RANGE,
    });

    assert.include(
      script,
      "T3_NODE_SCRIPT_PATH='/Users/julius/Development/Work/codething-mvp/apps/server/dist/bin.mjs'",
    );
    assert.include(script, 'exec node "$T3_NODE_SCRIPT_PATH" "$@"');
    assert.include(script, "T3_ARCHIVE_VERSION=''");
    assert.include(script, 'prepend_path_if_dir "$HOME/.local/bin"');
    assert.include(script, `T3_NODE_ENGINE_RANGE='${TEST_NODE_ENGINE_RANGE}'`);
    assert.include(script, "remote_node_satisfies_engine()");
    assert.include(script, "function satisfiesSemverRange");
    assert.include(script, "satisfiesSemverRange(rawVersion, range)");
    assert.include(script, 'prepend_path_if_dir "/home/linuxbrew/.linuxbrew/bin"');
    assert.include(script, 'prepend_path_if_dir "$VOLTA_HOME/bin"');
    assert.include(script, 'prepend_path_if_dir "$HOME/.asdf/shims"');
    assert.include(script, 'prepend_path_if_dir "$HOME/.local/share/mise/shims"');
    assert.include(script, 'eval "$(fnm env --shell bash)"');
    assert.include(script, "fnm use --silent-if-unchanged");
    assert.include(script, "fnm use default");
    assert.include(script, 'prepend_path_if_dir "$HOME/.nodenv/shims"');
    assert.include(script, 'NVM_DIR="$HOME/.nvm"');
    assert.include(script, "nvm use --silent default");
    assert.include(script, 'for T3_NODE_BIN in "$NVM_DIR"/versions/node/*/bin');
    assert.notInclude(script, "ensure $NVM_DIR/nvm.sh is available");
    assert.notInclude(script, "npx");
  });

  it("uses the remote t3 runner for launch and pairing scripts", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const launch = buildRemoteLaunchScript(ARCHIVE);
    const devLaunch = buildRemoteLaunchScript({
      ...NODE_SCRIPT,
      nodeEngineRange: TEST_NODE_ENGINE_RANGE,
    });

    assert.include(
      launch,
      '[ -n "$REMOTE_PID" ] && [ -n "$REMOTE_PORT" ] && kill -0 "$REMOTE_PID" 2>/dev/null',
    );
    assert.include(launch, "RUNNER_CHANGED=1");
    assert.include(launch, "ensure_remote_node_path()");
    assert.include(launch, "if ! ensure_remote_node_path; then");
    assert.include(devLaunch, `T3_NODE_ENGINE_RANGE='${TEST_NODE_ENGINE_RANGE}'`);
    assert.include(devLaunch, "does not satisfy required range ");
    assert.include(launch, 'kill "$REMOTE_PID" 2>/dev/null || true');
    assert.include(launch, "wait_ready");
    assert.include(launch, '"$RUNNER_FILE" serve --host 127.0.0.1');
    assert.include(launch, '--base-dir "$DEFAULT_SERVER_HOME"');
    assert.notInclude(launch, "server-home");
    assert.include(launch, "Remote T3 server did not become ready");
    assert.include(launch, 'wait_ready "60000"');
    assert.include(launch, 'if [ -s "$LOG_FILE" ]; then');
    assert.include(launch, "It wrote nothing to %s");
    assert.include(launch, "T3_ARCHIVE_VERSION='1.2.3-preview.20260911.4'");
    assert.include(
      buildRemotePairingScript(target, ARCHIVE),
      '"$RUNNER_FILE" auth pairing create --base-dir "$PAIRING_BASE_DIR" --json',
    );
    assert.include(
      buildRemotePairingScript(target, ARCHIVE),
      'PAIRING_BASE_DIR="$DEFAULT_SERVER_HOME"',
    );
    assert.notInclude(buildRemotePairingScript(target, ARCHIVE), "server-home");
    assert.include(
      buildRemotePairingScript(target, ARCHIVE),
      "T3_ARCHIVE_VERSION='1.2.3-preview.20260911.4'",
    );
    assert.include(
      buildRemoteStopScript(target),
      'if [ "$REMOTE_MANAGED" != "external" ] && [ -n "$REMOTE_PID" ]',
    );
    assert.include(buildRemoteStopScript(target), 'kill "$REMOTE_PID" 2>/dev/null || true');
    assert.include(buildRemoteStopScript(target), 'rm -f "$PID_FILE" "$PORT_FILE" "$MANAGED_FILE"');
    assert.include(
      launch,
      'DEFAULT_RUNTIME_FILE="$DEFAULT_SERVER_HOME/userdata/server-runtime.json"',
    );
    assert.include(launch, "resolve_default_runtime_port()");
    assert.include(launch, 'DEFAULT_RUNTIME_INFO="$(resolve_default_runtime_port');
    assert.include(launch, "if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(port))");
    assert.include(launch, 'PID_TO_STOP="${REMOTE_PID:-$DEFAULT_RUNTIME_PID}"');
    assert.include(launch, 'REMOTE_PORT="$DEFAULT_REMOTE_PORT"');
    assert.include(launch, 'rm -f "$PID_FILE"');
    assert.include(launch, "printf 'external\\n' >\"$MANAGED_FILE\"");
    assert.include(launch, 'if [ -z "$REMOTE_PORT" ]; then');
    assert.isBelow(
      launch.indexOf('if [ "$REMOTE_MANAGED" = "managed" ]'),
      launch.indexOf("printf 'external\\n' >\"$MANAGED_FILE\""),
    );
    assert.isBelow(
      launch.indexOf('DEFAULT_RUNTIME_INFO="$(resolve_default_runtime_port'),
      launch.indexOf('elif [ -n "$REMOTE_PID" ]'),
    );
  });

  it.effect("accepts launch JSON after remote shell startup noise", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const spawnedCommands: Array<ReadonlyArray<string>> = [];
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.sync(() => {
        spawnedCommands.push(commandArgs(command));
        return makeSuccessfulProcess('loaded nvm default\n{"remotePort":3774}\n');
      }),
    );
    const spawnerLayer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const processLayer = Layer.merge(NodeServices.layer, spawnerLayer);

    return Effect.gen(function* () {
      const result = yield* launchOrReuseRemoteServer(target, undefined, ARCHIVE);
      assert.equal(result.remotePort, 3774);
      assert.deepEqual(spawnedCommands[0]?.slice(-5, -1), ["sh", "-l", "-s", "--"]);
    }).pipe(Effect.provide(processLayer));
  });

  it.effect("allows cold remote launches to exceed the default SSH command timeout", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(makeDelayedSuccessfulProcess('{"remotePort":3774}\n', 75_000)),
    );
    const spawnerLayer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const processLayer = Layer.mergeAll(NodeServices.layer, spawnerLayer, TestClock.layer());

    return Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        launchOrReuseRemoteServer(target, undefined, NODE_SCRIPT),
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust(Duration.seconds(75));

      const result = yield* Fiber.join(fiber);
      assert.equal(result.remotePort, 3774);
    }).pipe(Effect.provide(processLayer));
  });

  it.effect("gives cold archive launches a larger budget than node-script launches", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(makeDelayedSuccessfulProcess('{"remotePort":3774}\n', 800_000)),
    );
    const spawnerLayer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const processLayer = Layer.mergeAll(NodeServices.layer, spawnerLayer, TestClock.layer());

    return Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(launchOrReuseRemoteServer(target, undefined, ARCHIVE));
      yield* Effect.yieldNow;
      yield* TestClock.adjust(Duration.seconds(800));

      const result = yield* Fiber.join(fiber);
      assert.equal(result.remotePort, 3774);
    }).pipe(Effect.provide(processLayer));
  });

  it("allows the remote port picker to run without a state file path", () => {
    assert.include(REMOTE_PICK_PORT_SCRIPT, 'const filePath = process.argv[2] ?? "";');
  });

  it.effect("bounds each HTTP readiness probe so retries cannot hang on one request", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Effect.result(
          waitForHttpReady({
            baseUrl: "http://127.0.0.1:41773/",
            timeoutMs: 1_000,
            intervalMs: 100,
            probeTimeoutMs: 250,
          }),
        ),
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust(Duration.millis(1_000));

      const result = yield* Fiber.join(fiber);

      assert.isTrue(Result.isFailure(result));
      if (Result.isFailure(result)) {
        assert.include(result.failure.message, "Timed out waiting 1000ms");
      }
    }).pipe(
      Effect.provide(
        Layer.merge(TestClock.layer(), Layer.succeed(HttpClient.HttpClient, hangingHttpClient)),
      ),
    ),
  );

  it("preserves primitive readiness reason values in diagnostic output", () => {
    assert.deepEqual(
      describeReadinessCause({
        _tag: "HttpClientError",
        message: "Backend readiness probe failed.",
        reason: "authentication failed",
        cause: "upstream closed",
      }),
      {
        _tag: "HttpClientError",
        message: "Backend readiness probe failed.",
        reason: "authentication failed",
        cause: "upstream closed",
      },
    );
  });

  it.effect("accepts pretty-printed pairing JSON from the remote CLI", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        makeSuccessfulProcess(`{
  "id": "88941235-6ed5-4184-a2ff-5339e2075958",
  "credential": "LCL4R2TPHDKQ",
  "scopes": ["orchestration:read"],
  "expiresAt": "2026-04-29T01:01:20.994Z"
}

`),
      ),
    );
    const spawnerLayer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const processLayer = Layer.merge(NodeServices.layer, spawnerLayer);
    return Effect.gen(function* () {
      const result = yield* issueRemotePairingToken(target, undefined, ARCHIVE);
      assert.equal(result.credential, "LCL4R2TPHDKQ");
    }).pipe(Effect.provide(processLayer));
  });

  it.effect("accepts pretty-printed pairing JSON after remote shell startup noise", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        makeSuccessfulProcess(`loaded nvm default
{
  "id": "88941235-6ed5-4184-a2ff-5339e2075958",
  "credential": "LCL4R2TPHDKQ",
  "scopes": ["orchestration:read"],
  "expiresAt": "2026-04-29T01:01:20.994Z"
}

`),
      ),
    );
    const spawnerLayer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const processLayer = Layer.merge(NodeServices.layer, spawnerLayer);
    return Effect.gen(function* () {
      const result = yield* issueRemotePairingToken(target, undefined, ARCHIVE);
      assert.equal(result.credential, "LCL4R2TPHDKQ");
    }).pipe(Effect.provide(processLayer));
  });

  it("adds --full-access to the remote pairing command only when asked", () => {
    const target = { alias: "devbox", hostname: "devbox.example.com", username: null, port: null };
    assert.include(
      buildRemotePairingScript(target, ARCHIVE, { fullAccess: true }),
      "--json --full-access",
    );
    assert.notInclude(
      buildRemotePairingScript(target, ARCHIVE, { fullAccess: false }),
      "--full-access",
    );
    assert.notInclude(buildRemotePairingScript(target, ARCHIVE), "--full-access");
  });

  const pairingRetryRun = (failure: string | null, fullAccess: boolean) => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const scripts: Array<string> = [];
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        const stream = command._tag === "StandardCommand" ? command.options.stdin : undefined;
        const body =
          stream !== undefined && typeof stream === "object" && "stream" in stream
            ? yield* Stream.runCollect(stream.stream as Stream.Stream<Uint8Array>)
            : [];
        scripts.push(new TextDecoder().decode(Buffer.concat(Array.from(body))));
        if (failure !== null && scripts.length === 1) {
          return {
            ...makeSuccessfulProcess(""),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(2)),
            stderr: Stream.make(new TextEncoder().encode(failure)),
          };
        }
        return makeSuccessfulProcess('{"credential":"CRED","scopes":[]}\n');
      }),
    );
    const processLayer = Layer.merge(
      NodeServices.layer,
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    return Effect.gen(function* () {
      const result = yield* issueRemotePairingToken(target, undefined, ARCHIVE, {
        fullAccess,
      }).pipe(Effect.result);
      return { result, scripts };
    }).pipe(Effect.provide(processLayer));
  };

  it.effect("passes --full-access to the remote command when fullAccess is true", () =>
    Effect.gen(function* () {
      const { result, scripts } = yield* pairingRetryRun(null, true);
      assert.strictEqual(result._tag, "Success");
      assert.strictEqual(scripts.length, 1);
      assert.include(scripts[0]!, "--json --full-access");
    }),
  );

  it.effect("omits --full-access when fullAccess is false", () =>
    Effect.gen(function* () {
      const { scripts } = yield* pairingRetryRun(null, false);
      assert.strictEqual(scripts.length, 1);
      assert.notInclude(scripts[0]!, "--full-access");
    }),
  );

  it.effect("retries once without the flag when the remote does not know --full-access", () =>
    Effect.gen(function* () {
      const { result, scripts } = yield* pairingRetryRun(
        "Unrecognized flag: --full-access\n",
        true,
      );
      assert.strictEqual(result._tag, "Success");
      assert.strictEqual(scripts.length, 2);
      assert.include(scripts[0]!, "--full-access");
      assert.notInclude(scripts[1]!, "--full-access");
    }),
  );

  it.effect("does not retry other failures", () =>
    Effect.gen(function* () {
      const { result, scripts } = yield* pairingRetryRun("Permission denied (publickey).\n", true);
      assert.strictEqual(result._tag, "Failure");
      assert.strictEqual(scripts.length, 1);
    }),
  );

  it.effect.each(["trust", "decline"] as const)(
    "asks before trusting an unknown host key and the user chooses to %s",
    (choice) => {
      const requests: Array<{ kind?: string; prompt: string }> = [];
      const hostKeyAnswers: Array<string> = [];
      let trusted = false;
      const failed = (stderr: string) => ({
        ...makeSuccessfulProcess(""),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(255)),
        stderr: Stream.make(new TextEncoder().encode(stderr)),
      });
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.sync(() => {
          const args = commandArgs(command);
          const answer =
            command._tag === "StandardCommand"
              ? command.options.env?.T3_SSH_HOSTKEY_ANSWER
              : undefined;
          if (answer !== undefined) {
            hostKeyAnswers.push(answer);
            trusted = true;
            return failed("Permission denied (publickey).\n");
          }
          if (!trusted) {
            return failed(
              args.includes("-v")
                ? "debug1: Server host key: ssh-ed25519 SHA256:abc\nHost key verification failed.\n"
                : "Host key verification failed.\n",
            );
          }
          if (args.includes("-N")) {
            return makeRunningProcess(() => {});
          }
          if (args.includes("sh") && args.includes("--")) {
            return makeSuccessfulProcess('{"remotePort":3773}\n');
          }
          return makeSuccessfulProcess("\n");
        }),
      );
      const prompt = SshPasswordPrompt.of({
        isAvailable: true,
        request: (request) =>
          Effect.sync(() => {
            requests.push(request);
            return choice === "trust" ? "trust" : null;
          }),
      });
      const layer = Layer.mergeAll(
        NodeServices.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, testHttpClient),
        Layer.succeed(NetService.NetService, testNetService),
        Layer.succeed(SshPasswordPrompt, prompt),
        SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );
      const target = {
        alias: "devbox",
        hostname: "devbox.tail0000ab.ts.net",
        username: "kcc",
        port: null,
      } as const;

      return Effect.gen(function* () {
        const manager = yield* SshEnvironmentManager;
        const result = yield* Effect.result(manager.ensureEnvironment(target));

        assert.equal(requests.length, 1);
        assert.equal(requests[0]?.kind, "host-key");
        assert.include(requests[0]?.prompt, "SHA256:abc");
        if (choice === "trust") {
          assert.isTrue(Result.isSuccess(result));
          assert.deepEqual(hostKeyAnswers, ["SHA256:abc"]);
        } else {
          assert.isTrue(Result.isFailure(result));
          assert.deepEqual(hostKeyAnswers, []);
        }
      }).pipe(Effect.provide(layer), Effect.scoped);
    },
  );

  it.effect.each(["successful stop", "failed stop"] as const)(
    "closes the tunnel scope and starts fresh after a %s",
    (mode) => {
      const spawnedCommands: Array<ReadonlyArray<string>> = [];
      let tunnelKillCount = 0;
      let stopCommandCount = 0;
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.sync(() => {
          const args = commandArgs(command);
          spawnedCommands.push(args);
          if (args.includes("-N")) {
            return makeRunningProcess(() => {
              tunnelKillCount += 1;
            });
          }
          if (args.includes("sh") && args.includes("--")) {
            return makeSuccessfulProcess('{"remotePort":3773}\n');
          }
          if (args.includes("sh")) {
            stopCommandCount += 1;
            if (mode === "failed stop" && stopCommandCount === 1) {
              return {
                ...makeSuccessfulProcess(""),
                exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
                stderr: Stream.make(
                  new TextEncoder().encode("Remote T3 server did not stop within 2 seconds.\n"),
                ),
              };
            }
            return makeSuccessfulProcess('{"stopped":true}\n');
          }
          return makeSuccessfulProcess("\n");
        }),
      );
      const layer = Layer.mergeAll(
        NodeServices.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, testHttpClient),
        Layer.succeed(NetService.NetService, testNetService),
        SshPasswordPrompt.disabledLayer,
        SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );
      const target = {
        alias: "devbox",
        hostname: "devbox.example.com",
        username: "julius",
        port: 2222,
      } as const;

      return Effect.gen(function* () {
        const manager = yield* SshEnvironmentManager;

        const first = yield* manager.ensureEnvironment(target);
        assert.equal(first.httpBaseUrl, "http://127.0.0.1:41773/");
        const firstTunnelArgs = spawnedCommands.find((args) => args.includes("-N"));
        assert.isDefined(firstTunnelArgs);
        assert.include(firstTunnelArgs, "ControlMaster=no");
        assert.include(firstTunnelArgs, "ControlPath=none");
        assert.include(firstTunnelArgs, "ControlPersist=no");

        const disconnected = yield* Effect.result(manager.disconnectEnvironment(target));
        if (mode === "failed stop") {
          assert.isTrue(Result.isFailure(disconnected));
          if (Result.isFailure(disconnected)) {
            assert.instanceOf(disconnected.failure, SshCommandError);
            assert.equal(
              disconnected.failure.message,
              "Remote T3 server did not stop within 2 seconds.",
            );
          }
        } else {
          assert.isTrue(Result.isSuccess(disconnected));
        }
        assert.equal(tunnelKillCount, 1);
        assert.equal(stopCommandCount, 1);

        if (mode === "failed stop") {
          yield* manager.disconnectEnvironment(target);
          assert.equal(tunnelKillCount, 1);
          assert.equal(stopCommandCount, 2);
        }

        yield* manager.ensureEnvironment(target);

        assert.equal(spawnedCommands.filter((args) => args.includes("-N")).length, 2);
        assert.equal(tunnelKillCount, 1);
      }).pipe(
        Effect.provide(layer),
        Effect.scoped,
        Effect.andThen(
          Effect.sync(() => {
            assert.equal(tunnelKillCount, 2);
            assert.equal(stopCommandCount, mode === "failed stop" ? 3 : 2);
          }),
        ),
      );
    },
  );

  it.effect.each(["local tunnel", "remote server"] as const)(
    "waits for %s shutdown before reconnecting the same target",
    (stalledStep) =>
      Effect.gen(function* () {
        const shutdownStarted = yield* Deferred.make<void>();
        const finishShutdown = yield* Deferred.make<void>();
        const reconnectsStarted = yield* Deferred.make<void>();
        const pauseShutdown = Deferred.succeed(shutdownStarted, undefined).pipe(
          Effect.andThen(Deferred.await(finishShutdown)),
        );
        let resolutions = 0;
        let launches = 0;
        let tunnels = 0;
        let stops = 0;
        let remoteRunning = false;
        const target = { alias: "devbox", hostname: "devbox", username: null, port: null };
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            const args = commandArgs(command);
            const isTarget = args.includes(target.alias);
            if (args.includes("-G")) {
              if (isTarget && ++resolutions === 4) {
                yield* Deferred.succeed(reconnectsStarted, undefined);
              }
              return makeSuccessfulProcess("");
            }
            if (args.includes("-N")) {
              const tunnel = makeRunningProcess(() => undefined);
              if (isTarget && ++tunnels === 1 && stalledStep === "local tunnel") {
                return {
                  ...tunnel,
                  kill: (options?: ChildProcess.KillOptions) =>
                    pauseShutdown.pipe(Effect.andThen(tunnel.kill(options))),
                };
              }
              return tunnel;
            }
            if (args.includes("--")) {
              if (isTarget) {
                launches += 1;
                remoteRunning = true;
              }
              return makeSuccessfulProcess('{"remotePort":3773}\n');
            }
            const stop = makeSuccessfulProcess('{"stopped":true}\n');
            if (!isTarget) return stop;
            const pause = ++stops === 1 && stalledStep === "remote server";
            return {
              ...stop,
              exitCode: (pause ? pauseShutdown : Effect.void).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    remoteRunning = false;
                    return ChildProcessSpawner.ExitCode(0);
                  }),
                ),
              ),
            };
          }),
        );
        const layer = Layer.mergeAll(
          NodeServices.layer,
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Layer.succeed(HttpClient.HttpClient, testHttpClient),
          Layer.succeed(NetService.NetService, testNetService),
          SshPasswordPrompt.disabledLayer,
          SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
        );
        yield* Effect.gen(function* () {
          const manager = yield* SshEnvironmentManager;
          yield* manager.ensureEnvironment(target);
          const disconnect = yield* Effect.forkChild(manager.disconnectEnvironment(target));
          yield* Deferred.await(shutdownStarted);
          const firstReconnect = yield* Effect.forkChild(manager.ensureEnvironment(target));
          const secondReconnect = yield* Effect.forkChild(manager.ensureEnvironment(target));
          yield* Deferred.await(reconnectsStarted);

          yield* manager.ensureEnvironment({
            alias: "other",
            hostname: "other",
            username: null,
            port: null,
          });
          yield* TestClock.adjust(Duration.zero);
          const launchesBeforeShutdown = launches;
          yield* Deferred.succeed(finishShutdown, undefined);
          yield* Fiber.join(disconnect);
          const first = yield* Fiber.join(firstReconnect);
          const second = yield* Fiber.join(secondReconnect);

          assert.equal(launchesBeforeShutdown, 1);
          assert.equal(launches, 2);
          assert.equal(tunnels, 2);
          assert.isTrue(remoteRunning);
          assert.equal(first.httpBaseUrl, second.httpBaseUrl);
        }).pipe(
          Effect.ensuring(Deferred.succeed(finishShutdown, undefined)),
          Effect.provide(layer),
          Effect.scoped,
        );
      }),
  );
});

// The archive runner is generated shell; string assertions cannot prove the
// lock excludes concurrent installers. Run the real script against a tiny
// fake archive served from a file:// mirror.
describe("archive runner script", () => {
  const hostPlatform = HostProcessPlatform.defaultValue();
  const hostArch = HostProcessArchitecture.defaultValue();
  const windowsHost = hostPlatform === "win32";
  const archiveVersion = "1.2.3-preview.20260911.4";

  const runRunner = (home: string, runner: string) =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(
        ChildProcess.make("sh", [runner, "--version"], {
          env: { PATH: process.env.PATH ?? "", HOME: home },
          extendEnv: false,
        }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          child.stdout.pipe(
            Stream.decodeText(),
            Stream.runFold(
              () => "",
              (acc, chunk) => acc + chunk,
            ),
          ),
          child.stderr.pipe(
            Stream.decodeText(),
            Stream.runFold(
              () => "",
              (acc, chunk) => acc + chunk,
            ),
          ),
          child.exitCode.pipe(Effect.map(Number)),
        ],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr, exitCode };
    });

  // A fake "executable" that answers --version, packed the way the release
  // workflow packs the real archive: one top-level directory named after the
  // stem, checksummed in SHA256SUMS.
  const makeMirror = Effect.fn("makeMirror")(function* (root: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const platform = hostPlatform === "darwin" ? "darwin" : "linux";
    const arch = hostArch === "arm64" ? "arm64" : "x64";
    const stem = `t3-${archiveVersion}-${platform}-${arch}`;
    const stage = `${root}/stage/${stem}`;
    const release = `${root}/mirror/v${archiveVersion}`;
    const script = [
      "set -eu",
      `mkdir -p '${stage}' '${release}'`,
      `printf '#!/bin/sh\\necho t3 v${archiveVersion}\\n' > '${stage}/t3'`,
      `chmod +x '${stage}/t3'`,
      `tar -czf '${release}/${stem}.tar.gz' -C '${root}/stage' '${stem}'`,
      `cd '${release}' && (sha256sum '${stem}.tar.gz' 2>/dev/null || shasum -a 256 '${stem}.tar.gz') > SHA256SUMS`,
    ].join("\n");
    const child = yield* spawner.spawn(ChildProcess.make("sh", ["-c", script]));
    assert.equal(Number(yield* child.exitCode), 0);
    return `file://${root}/mirror`;
  });

  it.effect.skipIf(windowsHost)(
    "installs once when several launches race, and reclaims stale locks",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-archive-runner-" });
        const releaseBaseUrl = yield* makeMirror(root);
        const runner = `${root}/run-t3.sh`;
        yield* fs.writeFileString(
          runner,
          buildRemoteT3RunnerScript({ archiveVersion, releaseBaseUrl }),
        );
        const home = `${root}/home`;
        yield* fs.makeDirectory(home, { recursive: true });

        const results = yield* Effect.all(
          [runRunner(home, runner), runRunner(home, runner), runRunner(home, runner)],
          { concurrency: "unbounded" },
        );
        for (const result of results) {
          assert.equal(result.exitCode, 0, result.stderr);
          assert.include(result.stdout, `t3 v${archiveVersion}`);
        }
        const versionsDir = `${home}/.t3/runtime/versions`;
        assert.deepEqual(yield* fs.readDirectory(versionsDir), [archiveVersion]);
        assert.equal(
          (yield* fs.readFileString(`${versionsDir}/${archiveVersion}/.install-complete`)).trim(),
          archiveVersion,
        );

        // A lock left by a crashed installer (dead pid) must not block the
        // next launch, and neither must one that never published a pid.
        const lock = `${versionsDir}/.${archiveVersion}.install.lock`;
        yield* fs.remove(`${versionsDir}/${archiveVersion}`, { recursive: true });
        yield* fs.makeDirectory(lock);
        yield* fs.writeFileString(`${lock}/pid`, "999999\n");
        const afterDead = yield* runRunner(home, runner);
        assert.equal(afterDead.exitCode, 0, afterDead.stderr);

        yield* fs.remove(`${versionsDir}/${archiveVersion}`, { recursive: true });
        yield* fs.makeDirectory(lock);
        const afterUnowned = yield* runRunner(home, runner);
        assert.equal(afterUnowned.exitCode, 0, afterUnowned.stderr);
        assert.isFalse(yield* fs.exists(lock));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );
});

// The launch script decides between the OOP background service, a hand-started
// server and a new managed one. Run the real script against a fake HOME whose
// `t3`, `systemctl` and `launchctl` are small shell stubs.
describe("launch script with an OOP background service", () => {
  const windowsHost = HostProcessPlatform.defaultValue() === "win32";
  const darwinHost = HostProcessPlatform.defaultValue() === "darwin";
  const SERVICE_PORT = 3773;
  const UPGRADED_PORT = 3999;

  const fakeT3 = (version: string) => `#!/bin/sh
BASE="$HOME/.t3"
field() { sed -n "s/.*\\"$2\\":[ ]*\\"*\\([^,\\"}]*\\).*/\\1/p" "$1"; }
case "$1" in
  --version) echo "t3 v${version}" ;;
  __ssh-helper)
    case "$2" in
      runtime-port)
        [ -f "$3" ] || exit 1
        pid="$(field "$3" pid)"; port="$(field "$3" port)"
        kill -0 "$pid" 2>/dev/null || exit 1
        printf '%s %s' "$pid" "$port" ;;
      wait-ready) exit 0 ;;
      pick-port) printf 39001 ;;
    esac ;;
  serve) echo "serve" >>"$FAKE_LOG" ;;
  service)
    echo "$*" >>"$FAKE_LOG"
    [ "\${FAKE_INSTALL_FAIL:-0}" = "1" ] && exit 1
    printf '{"protocol":3,"activeVersion":"${version}"}' >"$BASE/runtime/service-state.json"
    printf '{"pid":%s,"port":${UPGRADED_PORT},"origin":"http://127.0.0.1:${UPGRADED_PORT}"}' "$PPID" >"$BASE/userdata/server-runtime.json" ;;
esac
`;
  const fakeServiceManager = `#!/bin/sh
[ "\${FAKE_SERVICE_ACTIVE:-1}" = "1" ] && { echo active; exit 0; }
echo inactive
exit 3
`;

  const setup = Effect.fn("setupServiceHost")(function* (input: {
    readonly clientVersion: string;
    readonly serviceVersion: string | null;
    readonly runtimeFile?: boolean;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launch-" });
    const home = `${root}/home`;
    const base = `${home}/.t3`;
    const bin = `${root}/bin`;
    const unitDir = darwinHost ? `${home}/Library/LaunchAgents` : `${home}/.config/systemd/user`;
    const unit = darwinHost
      ? `${unitDir}/com.t3tools.t3code.service.plist`
      : `${unitDir}/t3code.service`;
    const runtimeDir = `${base}/runtime/versions/${input.clientVersion}`;
    yield* fs.makeDirectory(`${base}/userdata`, { recursive: true });
    yield* fs.makeDirectory(runtimeDir, { recursive: true });
    yield* fs.makeDirectory(unitDir, { recursive: true });
    yield* fs.makeDirectory(bin, { recursive: true });
    yield* fs.writeFileString(`${runtimeDir}/t3`, fakeT3(input.clientVersion), { mode: 0o755 });
    yield* fs.writeFileString(`${runtimeDir}/.install-complete`, `${input.clientVersion}\n`);
    for (const name of ["systemctl", "launchctl"]) {
      yield* fs.writeFileString(`${bin}/${name}`, fakeServiceManager, { mode: 0o755 });
    }
    if (input.serviceVersion !== null) {
      yield* fs.writeFileString(
        `${base}/runtime/service-state.json`,
        `{"protocol":3,"activeVersion":"${input.serviceVersion}"}`,
      );
      yield* fs.writeFileString(
        unit,
        `ExecStart=${base}/runtime/versions/x/t3 __service-launcher\n`,
      );
    }
    const writeRuntime = (port: number) =>
      fs.writeFileString(
        `${base}/userdata/server-runtime.json`,
        `{"pid":${process.pid},"port":${port},"origin":"http://127.0.0.1:${port}"}`,
      );
    if (input.runtimeFile !== false) yield* writeRuntime(SERVICE_PORT);
    return { fs, root, home, base, bin, writeRuntime, clientVersion: input.clientVersion };
  });
  type Host = Effect.Success<ReturnType<typeof setup>>;

  const launch = Effect.fn("runServiceLaunch")(function* (
    host: Host,
    env: Record<string, string> = {},
    expectedExitCode = 0,
  ) {
    const script = `${host.root}/launch.sh`;
    yield* host.fs.writeFileString(
      script,
      buildRemoteLaunchScript({ archiveVersion: host.clientVersion, archiveDownloads: false }),
    );
    const log = `${host.root}/fake.log`;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make("sh", [script, "target"], {
        env: {
          PATH: `${host.bin}:${process.env.PATH ?? ""}`,
          HOME: host.home,
          FAKE_LOG: log,
          ...env,
        },
        extendEnv: false,
      }),
    );
    const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
      stream.pipe(
        Stream.decodeText(),
        Stream.runFold(
          () => "",
          (acc, chunk) => acc + chunk,
        ),
      );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [collect(child.stdout), collect(child.stderr), child.exitCode.pipe(Effect.map(Number))],
      { concurrency: "unbounded" },
    );
    assert.equal(exitCode, expectedExitCode, stderr);
    const calls = (yield* host.fs.exists(log)) ? (yield* host.fs.readFileString(log)).trim() : "";
    const summary = stdout.trim().split("\n").at(-1) ?? "";
    const result = {
      remotePort: Number(/"remotePort":(\d+)/u.exec(summary)?.[1]),
      serverKind: /"serverKind":"(\w+)"/u.exec(summary)?.[1],
    };
    return { result, calls, stderr };
  });

  it.effect.skipIf(windowsHost)("fails closed when an active service has no runtime", () =>
    Effect.gen(function* () {
      const host = yield* setup({
        clientVersion: "0.0.144",
        serviceVersion: "0.0.144",
        runtimeFile: false,
      });
      yield* host.fs.writeFileString(`${host.bin}/sleep`, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const { calls, stderr } = yield* launch(host, {}, 1);
      assert.equal(calls, "");
      assert.include(
        stderr,
        darwinHost ? "launchctl kickstart -k" : "systemctl --user restart t3code.service",
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  const activeVersion = (host: Host) =>
    host.fs
      .readFileString(`${host.base}/runtime/service-state.json`)
      .pipe(Effect.map((text) => /"activeVersion":"([^"]+)"/u.exec(text)?.[1]));

  it.effect.skipIf(windowsHost)(
    "switches an older service to the launching client's version",
    () =>
      Effect.gen(function* () {
        const host = yield* setup({ clientVersion: "0.0.144", serviceVersion: "0.0.101" });
        const { result, calls } = yield* launch(host);
        assert.equal(calls, `service install --base-dir ${host.base}`);
        assert.equal(yield* activeVersion(host), "0.0.144");
        assert.deepEqual(result, { remotePort: UPGRADED_PORT, serverKind: "external" });
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    30_000,
  );

  it.effect.skipIf(windowsHost)(
    "leaves a same-version or newer service alone",
    () =>
      Effect.gen(function* () {
        for (const serviceVersion of ["0.0.144", "0.0.150", "0.1.0"]) {
          const host = yield* setup({ clientVersion: "0.0.144", serviceVersion });
          const { result, calls } = yield* launch(host);
          assert.equal(calls, "", serviceVersion);
          assert.equal(yield* activeVersion(host), serviceVersion);
          assert.deepEqual(result, { remotePort: SERVICE_PORT, serverKind: "external" });
        }
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    30_000,
  );

  it.effect.skipIf(windowsHost)(
    "leaves a server that is not the service untouched",
    () =>
      Effect.gen(function* () {
        // No service installed for this home: a hand-started `t3 serve`.
        const handStarted = yield* setup({ clientVersion: "0.0.144", serviceVersion: null });
        const first = yield* launch(handStarted);
        assert.equal(first.calls, "");
        assert.deepEqual(first.result, { remotePort: SERVICE_PORT, serverKind: "external" });

        // Service files exist but the service is not running.
        const stopped = yield* setup({ clientVersion: "0.0.144", serviceVersion: "0.0.101" });
        const second = yield* launch(stopped, { FAKE_SERVICE_ACTIVE: "0" });
        assert.equal(second.calls, "");
        assert.equal(yield* activeVersion(stopped), "0.0.101");
        assert.deepEqual(second.result, { remotePort: SERVICE_PORT, serverKind: "external" });
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    30_000,
  );

  it.effect.skipIf(windowsHost)(
    "keeps using the old service when switching it fails",
    () =>
      Effect.gen(function* () {
        const host = yield* setup({ clientVersion: "0.0.144", serviceVersion: "0.0.101" });
        const { result, calls } = yield* launch(host, { FAKE_INSTALL_FAIL: "1" });
        assert.equal(calls, `service install --base-dir ${host.base}`);
        assert.deepEqual(result, { remotePort: SERVICE_PORT, serverKind: "external" });
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    30_000,
  );

  it.live.skipIf(windowsHost)(
    "waits for a restarting service instead of starting a managed server",
    () =>
      Effect.gen(function* () {
        const host = yield* setup({
          clientVersion: "0.0.144",
          serviceVersion: "0.0.144",
          runtimeFile: false,
        });
        // The service's runtime file reappears a moment after the launch starts.
        const restart = yield* Effect.sleep(Duration.millis(1500)).pipe(
          Effect.andThen(host.writeRuntime(SERVICE_PORT)),
          Effect.forkScoped,
        );
        const { result, calls } = yield* launch(host);
        yield* Fiber.join(restart);
        assert.notInclude(calls, "serve");
        assert.deepEqual(result, { remotePort: SERVICE_PORT, serverKind: "external" });
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    30_000,
  );

  it.effect.skipIf(windowsHost)(
    "reuses its own managed server instead of stopping it",
    () =>
      Effect.gen(function* () {
        const host = yield* setup({
          clientVersion: "0.0.144",
          serviceVersion: null,
          runtimeFile: false,
        });
        const first = yield* launch(host);
        assert.equal(first.result.serverKind, "managed");
        // That managed server is still running and, like every server, wrote the runtime file.
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const server = yield* spawner.spawn(ChildProcess.make("sleep", ["30"]));
        const pid = Number(server.pid);
        const port = first.result.remotePort;
        yield* host.fs.writeFileString(`${host.base}/ssh-launch/target/pid`, `${pid}\n`);
        yield* host.fs.writeFileString(
          `${host.base}/userdata/server-runtime.json`,
          `{"pid":${pid},"port":${port},"origin":"http://127.0.0.1:${port}"}`,
        );
        const second = yield* launch(host);
        assert.deepEqual(second.result, { remotePort: port, serverKind: "managed" });
        // Not stopped, and no replacement started: a new server would have rewritten the pid file.
        assert.doesNotThrow(() => process.kill(pid, 0));
        assert.equal(
          (yield* host.fs.readFileString(`${host.base}/ssh-launch/target/pid`)).trim(),
          String(pid),
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    30_000,
  );

  it.effect.skipIf(windowsHost)(
    "reclaims a launch lock left by a dead launch",
    () =>
      Effect.gen(function* () {
        const host = yield* setup({ clientVersion: "0.0.144", serviceVersion: null });
        const lock = `${host.base}/ssh-launch/target/launch.lock`;
        yield* host.fs.makeDirectory(lock, { recursive: true });
        yield* host.fs.writeFileString(`${lock}/pid`, "999999\n");
        const { result } = yield* launch(host);
        assert.equal(result.remotePort, SERVICE_PORT);
        assert.isFalse(yield* host.fs.exists(lock));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    30_000,
  );
});
