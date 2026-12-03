import { LIMIT_RESUME_ACTIVITY, type LimitResumeFacts } from "@t3tools/shared/limitResume";
import { describe, expect, it } from "vite-plus/test";

import {
  describeLimitResume,
  formatLimitResumeTime,
  limitResumeMessage,
  offersLimitResume,
  showsLimitResumeControl,
  supportsLimitResume,
} from "./threadLimitResume";

const RESET = "2026-11-30T12:00:00.000Z";
const RESET_MS = Date.parse(RESET);
const TURN = "turn-1";

const facts = (overrides: Partial<LimitResumeFacts> = {}): LimitResumeFacts => ({
  threadId: "thread-1",
  enabled: false,
  archived: false,
  crewMember: false,
  sessionStatus: "error",
  pendingRequest: false,
  modelInstanceId: "claudeAgent",
  model: "claude-sonnet-5",
  sessionInstanceId: "claudeAgent",
  latestTurn: {
    turnId: TURN,
    state: "error",
    requestedAt: "2026-11-30T09:00:00.000Z",
    completedAt: "2026-11-30T09:01:00.000Z",
  },
  activities: [
    {
      kind: "runtime.error",
      turnId: TURN,
      payload: { message: "limit", code: "usage_limit", resetsAt: RESET },
    },
  ],
  messages: [{ id: "m1", role: "user", createdAt: "2026-11-30T09:00:00.000Z" }],
  windows: [],
  ...overrides,
});

describe("describeLimitResume", () => {
  it("reads a limited thread even while the switch is off, so it can be offered", () => {
    const view = describeLimitResume(facts(), RESET_MS - 3_600_000);
    expect(view.kind).toBe("armed");
    expect(offersLimitResume(view)).toBe(true);
  });

  it("offers nothing when the turn did not end on a limit", () => {
    const view = describeLimitResume(facts({ activities: [] }), RESET_MS);
    expect(view).toEqual({ kind: "idle" });
    expect(offersLimitResume(view)).toBe(false);
  });

  it("says the reset is unknown when the limit names none", () => {
    const view = describeLimitResume(
      facts({
        activities: [{ kind: "runtime.error", turnId: TURN, payload: { code: "usage_limit" } }],
      }),
      RESET_MS,
    );
    expect(view).toEqual({ kind: "unknown-reset" });
  });

  it("keeps reporting an expiry the server already recorded", () => {
    const limit = facts().activities;
    const view = describeLimitResume(
      facts({
        activities: [
          ...limit,
          { kind: LIMIT_RESUME_ACTIVITY.expired, turnId: TURN, payload: { turnId: TURN } },
        ],
      }),
      RESET_MS + 30 * 3_600_000,
    );
    expect(view).toEqual({ kind: "expired" });
  });

  it("is idle once the turn was resumed", () => {
    const limit = facts().activities;
    const view = describeLimitResume(
      facts({
        activities: [
          ...limit,
          { kind: LIMIT_RESUME_ACTIVITY.resumed, turnId: TURN, payload: { turnId: TURN } },
        ],
      }),
      RESET_MS + 3_600_000,
    );
    expect(view).toEqual({ kind: "idle" });
  });
});

describe("supportsLimitResume", () => {
  it("is limited to the providers that carry the marker", () => {
    expect(supportsLimitResume("claudeAgent")).toBe(true);
    expect(supportsLimitResume("codex")).toBe(true);
    expect(supportsLimitResume("cursor")).toBe(false);
    expect(supportsLimitResume(undefined)).toBe(false);
  });
});

describe("showsLimitResumeControl", () => {
  it.each(["cursor", undefined])("keeps a way to turn off auto-continue for %s", (driver) => {
    const supported = supportsLimitResume(driver);
    expect(showsLimitResumeControl(supported, true)).toBe(true);
    expect(showsLimitResumeControl(supported, false)).toBe(false);
  });

  it("offers the control before auto-continue is enabled for a supported provider", () => {
    expect(showsLimitResumeControl(supportsLimitResume("codex"), false)).toBe(true);
  });
});

describe("limitResumeMessage", () => {
  it("promises a continue only while the switch is on", () => {
    expect(limitResumeMessage({ kind: "armed", at: 5 }, true)).toEqual({
      text: "Continues at {time}",
      at: 5,
    });
    expect(limitResumeMessage({ kind: "armed", at: 5 }, false)).toEqual({
      text: "The limit resets around {time}",
      at: 5,
    });
    expect(limitResumeMessage({ kind: "continuing" }, true)).toEqual({ text: "Continuing now" });
    expect(limitResumeMessage({ kind: "continuing" }, false)).toEqual({
      text: "The limit has reset",
    });
  });

  it("keeps the unknown reset, and says nothing of an expiry that was never asked for", () => {
    expect(limitResumeMessage({ kind: "unknown-reset" }, false)).toEqual({
      text: "Limit reset time unknown",
    });
    expect(limitResumeMessage({ kind: "expired" }, true)?.text).toBe(
      "Not continued: the limit reset too long ago",
    );
    expect(limitResumeMessage({ kind: "expired" }, false)).toBeNull();
    expect(limitResumeMessage({ kind: "idle" }, true)).toBeNull();
  });
});

describe("formatLimitResumeTime", () => {
  it("formats in the given language, not the browser's", () => {
    const at = new Date(2026, 10, 30, 15, 5).getTime();
    expect(formatLimitResumeTime(at, at, "en")).toMatch(/3:05\sPM/);
    expect(formatLimitResumeTime(at, at, "ko")).toMatch(/오후\s3:05/);
  });
});
