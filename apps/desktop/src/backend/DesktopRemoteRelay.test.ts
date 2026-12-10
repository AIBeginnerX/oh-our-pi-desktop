// @effect-diagnostics globalTimers:off - The test waits for a forked startup load in real time.
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

const startRemoteRelayTunnel = vi.hoisted(() => vi.fn(() => ({ stop: vi.fn() })));
vi.mock("./remoteRelayTunnel.ts", () => ({ startRemoteRelayTunnel }));

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopRemoteRelay from "./DesktopRemoteRelay.ts";
import * as DesktopServerExposure from "./DesktopServerExposure.ts";

const serverExposureLayer = Layer.succeed(DesktopServerExposure.DesktopServerExposure, {
  getState: Effect.die("unexpected getState"),
  backendConfig: Effect.die("unexpected backendConfig"),
  configureFromSettings: () => Effect.die("unexpected configureFromSettings"),
  setMode: () => Effect.die("unexpected setMode"),
  setTailscaleServeEnabled: () => Effect.die("unexpected setTailscaleServeEnabled"),
  getAdvertisedEndpoints: Effect.succeed([]),
} satisfies DesktopServerExposure.DesktopServerExposure["Service"]);

const RELAY_URL = "https://oop-relay.example.workers.dev";

const withHarness = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    DesktopAppSettings.DesktopAppSettings | DesktopRemoteRelay.DesktopRemoteRelay
  >,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-desktop-remote-relay-test-",
    });
    const environmentLayer = DesktopEnvironment.layer({
      dirname: "/repo/apps/desktop/src",
      homeDirectory: baseDir,
      platform: "darwin",
      processArch: "x64",
      appVersion: "1.2.3",
      appPath: "/repo",
      isPackaged: true,
      resourcesPath: "/missing/resources",
      runningUnderArm64Translation: false,
    }).pipe(
      Layer.provide(
        Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: baseDir })),
      ),
    );
    return yield* effect.pipe(
      Effect.provide(
        DesktopRemoteRelay.layer.pipe(
          Layer.provideMerge(DesktopAppSettings.layer),
          Layer.provideMerge(serverExposureLayer),
          Layer.provideMerge(NodeFileSystem.layer),
          Layer.provideMerge(environmentLayer),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

describe("DesktopRemoteRelay tunnel start condition", () => {
  it.effect.each([
    ["local-only", 0],
    ["tunnel-only", 1],
    ["network-accessible", 1],
  ] as const)("%s starts the relay tunnel %i time(s)", ([mode, expectedStarts]) =>
    withHarness(
      Effect.gen(function* () {
        // The layer forks a startup settings load; let it finish so it cannot
        // overwrite the mode set below.
        yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
        startRemoteRelayTunnel.mockClear();
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        const relay = yield* DesktopRemoteRelay.DesktopRemoteRelay;
        yield* settings.load;
        yield* settings.setServerExposureMode(mode);

        yield* relay.setUrl(RELAY_URL);

        assert.equal(startRemoteRelayTunnel.mock.calls.length, expectedStarts);
      }),
    ),
  );
});
