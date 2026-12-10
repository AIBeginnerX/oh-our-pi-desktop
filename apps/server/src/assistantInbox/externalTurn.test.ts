import { describe, expect, it } from "vite-plus/test";

import { ASSISTANT_ROOM_MESSAGE_PREFIX } from "../assistantRoom/identity.ts";
import { startedByExternalText } from "./externalTurn.ts";
import { ASSISTANT_WAKE_MESSAGE_PREFIX } from "./wakeIdentity.ts";

describe("startedByExternalText", () => {
  it("flags room and wake turns", () => {
    expect(startedByExternalText(`${ASSISTANT_ROOM_MESSAGE_PREFIX}anchor:id`)).toBe(true);
    expect(startedByExternalText(`${ASSISTANT_WAKE_MESSAGE_PREFIX}exchange:1`)).toBe(true);
  });
  it("passes ordinary and unknown turns", () => {
    expect(startedByExternalText("a1b2c3")).toBe(false);
    expect(startedByExternalText(null)).toBe(false);
    expect(startedByExternalText(undefined)).toBe(false);
  });
});
