import { describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  AuthCreatePairingCredentialInput,
  AuthSessionState,
  ReceivedAuthEnvironmentScopes,
} from "./auth.ts";

describe("ReceivedAuthEnvironmentScopes", () => {
  it("drops scopes this build does not know and keeps the rest in order", () => {
    const decode = Schema.decodeUnknownSync(ReceivedAuthEnvironmentScopes);
    expect(decode(["orchestration:read", "orchestration:future", "terminal:operate"])).toEqual([
      "orchestration:read",
      "terminal:operate",
    ]);
    expect(decode(["orchestration:future"])).toEqual([]);
  });

  it("encodes the scopes it holds unchanged", () => {
    const encode = Schema.encodeSync(ReceivedAuthEnvironmentScopes);
    expect(encode(["orchestration:read", "relay:read"])).toEqual([
      "orchestration:read",
      "relay:read",
    ]);
  });

  it("lets a session state response carry a scope from a newer server", () => {
    const decoded = Schema.decodeUnknownSync(AuthSessionState)({
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["bearer-access-token"],
        sessionCookieName: "t3_session",
      },
      scopes: ["orchestration:read", "orchestration:future"],
    });
    expect(decoded.scopes).toEqual(["orchestration:read"]);
  });

  it("keeps request payloads strict", () => {
    const decodeInput = Schema.decodeUnknownOption(AuthCreatePairingCredentialInput);
    expect(Option.isNone(decodeInput({ scopes: ["orchestration:future"] }))).toBe(true);
    expect(Option.isSome(decodeInput({ scopes: ["orchestration:read"] }))).toBe(true);
  });
});
