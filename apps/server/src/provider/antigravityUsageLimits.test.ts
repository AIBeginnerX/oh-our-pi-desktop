import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { expect } from "vite-plus/test";

import { makeAntigravityUsageProbe } from "./antigravityUsageLimits.ts";

const writeSignIn = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const profileDirectory = yield* fs.makeTempDirectoryScoped();
  yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"));
  yield* fs.writeFileString(
    path.join(profileDirectory, "antigravity-acp", "acp_token.json"),
    '{"client_id":"id","client_secret":"secret","refresh_token":"refresh"}',
  );
  return profileDirectory;
});

/** Answers as Google does, and counts what was asked. */
const google = () => {
  const asked: string[] = [];
  const client = HttpClient.make((request) => {
    asked.push(request.url);
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        Response.json(
          request.url.endsWith("/token")
            ? { access_token: "access", expires_in: 3600 }
            : {
                groups: [
                  {
                    buckets: [{ bucketId: "gemini-5h", window: "5h", remainingFraction: 0.25 }],
                  },
                ],
              },
        ),
      ),
    );
  });
  return { asked, client };
};

it.layer(NodeServices.layer)("makeAntigravityUsageProbe", (it) => {
  it.effect("leaves the sign-in alone and sends nothing while the switch is off", () =>
    Effect.gen(function* () {
      const profileDirectory = yield* writeSignIn;
      const vendor = google();
      const usage = yield* makeAntigravityUsageProbe({
        profileDirectory,
        authMethod: "oauth-personal",
        enabled: false,
      }).pipe(Effect.provideService(HttpClient.HttpClient, vendor.client));

      const limits = yield* usage.probe;

      expect(limits.unavailable?.reason).toBe("unsupported");
      expect(limits.unavailable?.message).toContain("Show usage limits");
      expect(vendor.asked).toEqual([]);
    }),
  );

  it.effect("asks Google once for checks that come close together", () =>
    Effect.gen(function* () {
      const profileDirectory = yield* writeSignIn;
      const vendor = google();
      const usage = yield* makeAntigravityUsageProbe({
        profileDirectory,
        authMethod: "oauth-personal",
        enabled: true,
      }).pipe(Effect.provideService(HttpClient.HttpClient, vendor.client));

      const first = yield* usage.probe;
      const second = yield* usage.probe;

      expect(first.windows.map((window) => [window.id, window.usedPercent])).toEqual([
        ["gemini-5h", 75],
      ]);
      expect(second).toBe(first);
      expect(vendor.asked).toHaveLength(2);
    }),
  );
});
