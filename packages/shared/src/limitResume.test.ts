import { describe, expect, it } from "vite-plus/test";

import {
  LIMIT_RESUME_ACTIVITY,
  LIMIT_RESUME_GRACE_MS,
  LIMIT_RESUME_MAX_LATE_MS,
  LIMIT_RESUME_SPREAD_MS,
  decideLimitResume,
  latestFullWindowReset,
  limitResumeOffsetMs,
  type LimitResumeFacts,
} from "./limitResume.ts";

const RESET = "2026-11-30T12:00:00.000Z";
const RESET_MS = Date.parse(RESET);
const STOPPED = "2026-11-30T09:00:00.000Z";
const THREAD = "thread-1";
const TURN = "turn-1";
const OFFSET = limitResumeOffsetMs(THREAD);
const FIRE_AT = RESET_MS + LIMIT_RESUME_GRACE_MS + OFFSET;

const limitError = (payload: Record<string, unknown> = { resetsAt: RESET }) => ({
  kind: "runtime.error",
  turnId: TURN,
  payload: { message: "limit", code: "usage_limit", ...payload },
});

const facts = (overrides: Partial<LimitResumeFacts> = {}): LimitResumeFacts => ({
  threadId: THREAD,
  enabled: true,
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
    requestedAt: "2026-11-30T08:59:00.000Z",
    completedAt: STOPPED,
  },
  activities: [limitError()],
  messages: [{ id: "m1", role: "user", createdAt: "2026-11-30T08:59:00.000Z" }],
  windows: [],
  ...overrides,
});

describe("limitResumeOffsetMs", () => {
  it("is stable per thread and stays inside the spread", () => {
    expect(limitResumeOffsetMs("thread-1")).toBe(limitResumeOffsetMs("thread-1"));
    for (let index = 0; index < 200; index++) {
      const offset = limitResumeOffsetMs(`thread-${index}`);
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(LIMIT_RESUME_SPREAD_MS);
    }
    expect(
      new Set(Array.from({ length: 50 }, (_, i) => limitResumeOffsetMs(`t-${i}`))).size,
    ).toBeGreaterThan(40);
  });
});

describe("latestFullWindowReset", () => {
  it("takes the latest reset among the full windows", () => {
    expect(
      latestFullWindowReset(
        [
          { usedPercent: 100, resetsAt: "2026-11-30T12:00:00.000Z" },
          { usedPercent: 100, resetsAt: "2026-11-30T20:00:00.000Z" },
          { usedPercent: 40, resetsAt: "2026-12-05T00:00:00.000Z" },
          { usedPercent: 100, resetsAt: "2026-11-30T01:00:00.000Z" },
          { usedPercent: 100 },
        ],
        "claude-sonnet-5",
      ),
    ).toBe(Date.parse("2026-11-30T20:00:00.000Z"));
  });
  it("ignores a full window that limits another model family", () => {
    const windows = [
      { usedPercent: 100, resetsAt: "2026-12-02T00:00:00.000Z", modelFamilies: ["Opus"] },
      { usedPercent: 100, resetsAt: "2026-12-03T00:00:00.000Z", modelFamilies: ["Sonnet"] },
    ];
    expect(latestFullWindowReset(windows, "claude-sonnet-5")).toBe(
      Date.parse("2026-12-03T00:00:00.000Z"),
    );
    expect(latestFullWindowReset(windows, "gpt-5")).toBeNull();
  });
});

describe("decideLimitResume", () => {
  it("is off for a thread that has not opted in", () => {
    expect(decideLimitResume(facts({ enabled: false }), FIRE_AT)).toEqual({ kind: "off" });
  });

  it("finds nothing to resume when the latest turn did not end on a limit", () => {
    expect(decideLimitResume(facts({ latestTurn: null }), FIRE_AT)).toEqual({
      kind: "not-limited",
    });
    for (const state of ["completed", "interrupted", "running"]) {
      expect(
        decideLimitResume(facts({ latestTurn: { ...facts().latestTurn!, state } }), FIRE_AT),
      ).toEqual({ kind: "not-limited" });
    }
    // The text alone is not a marker, and another turn's limit does not count.
    expect(
      decideLimitResume(
        facts({
          activities: [
            {
              kind: "runtime.error",
              turnId: TURN,
              payload: { message: "Claude usage limit reached." },
            },
            { ...limitError(), turnId: "turn-0" },
          ],
        }),
        FIRE_AT,
      ),
    ).toEqual({ kind: "not-limited" });
  });

  it("never arms a limit that names no reset", () => {
    for (const payload of [{}, { resetsAt: "soon" }]) {
      expect(decideLimitResume(facts({ activities: [limitError(payload)] }), FIRE_AT)).toEqual({
        kind: "unknown-reset",
        turnId: TURN,
      });
    }
  });

  it("arms at the reset plus the grace and the thread's offset, then fires", () => {
    expect(decideLimitResume(facts(), RESET_MS - 1)).toEqual({
      kind: "armed",
      turnId: TURN,
      at: FIRE_AT,
      resetsAt: RESET,
    });
    expect(decideLimitResume(facts(), FIRE_AT - 1).kind).toBe("armed");
    expect(decideLimitResume(facts(), FIRE_AT)).toEqual({
      kind: "fire",
      turnId: TURN,
      resetsAt: RESET,
    });
  });

  it("waits for the later of two full windows", () => {
    const later = "2026-11-30T20:00:00.000Z";
    const windows = [
      { usedPercent: 100, resetsAt: RESET },
      { usedPercent: 100, resetsAt: later },
    ];
    const armed = decideLimitResume(facts({ windows }), FIRE_AT);
    expect(armed).toMatchObject({
      kind: "armed",
      at: Date.parse(later) + LIMIT_RESUME_GRACE_MS + OFFSET,
    });
    expect(
      decideLimitResume(facts({ windows }), Date.parse(later) + LIMIT_RESUME_GRACE_MS + OFFSET)
        .kind,
    ).toBe("fire");
  });

  it("expires instead of firing more than a day after the reset", () => {
    const late = RESET_MS + LIMIT_RESUME_MAX_LATE_MS + 1;
    expect(decideLimitResume(facts(), late)).toEqual({
      kind: "expired",
      turnId: TURN,
      resetsAt: RESET,
    });
    expect(decideLimitResume(facts(), RESET_MS + LIMIT_RESUME_MAX_LATE_MS).kind).toBe("fire");
    // A window that would hold the resume past the cap expires it rather than wasting the one send.
    expect(
      decideLimitResume(
        facts({ windows: [{ usedPercent: 100, resetsAt: "2026-12-05T00:00:00.000Z" }] }),
        RESET_MS,
      ).kind,
    ).toBe("expired");
  });

  it("is done once the turn was resumed or expired, however long it stays the latest turn", () => {
    for (const kind of Object.values(LIMIT_RESUME_ACTIVITY)) {
      expect(
        decideLimitResume(
          facts({
            activities: [
              limitError(),
              { kind, turnId: TURN, payload: { turnId: TURN, messageId: "own" } },
            ],
            messages: [
              ...facts().messages,
              { id: "own", role: "user", createdAt: "2026-11-30T12:01:00.000Z" },
            ],
          }),
          FIRE_AT,
        ),
      ).toEqual({ kind: "done" });
    }
  });

  describe("a resume recorded whose message never landed", () => {
    const recorded = {
      kind: LIMIT_RESUME_ACTIVITY.resumed,
      turnId: TURN,
      payload: { turnId: TURN, resetsAt: RESET, messageId: "own" },
    };
    const unsent = (overrides: Partial<LimitResumeFacts> = {}) =>
      facts({ activities: [limitError(), recorded], ...overrides });

    it("fires again with the recorded message id, with no wait", () => {
      expect(decideLimitResume(unsent(), RESET_MS)).toEqual({
        kind: "fire",
        turnId: TURN,
        resetsAt: RESET,
        messageId: "own",
      });
    });

    it("stays blocked while something else owns the thread or the user replied", () => {
      expect(decideLimitResume(unsent({ archived: true }), FIRE_AT)).toEqual({
        kind: "blocked",
        reason: "archived",
      });
      expect(decideLimitResume(unsent({ sessionStatus: "running" }), FIRE_AT)).toEqual({
        kind: "blocked",
        reason: "busy",
      });
      expect(
        decideLimitResume(
          unsent({
            messages: [
              ...facts().messages,
              { id: "m2", role: "user", createdAt: "2026-11-30T09:30:00.000Z" },
            ],
          }),
          FIRE_AT,
        ),
      ).toEqual({ kind: "blocked", reason: "user-replied" });
    });

    it("expires past the deadline, and an expired record ends it", () => {
      expect(decideLimitResume(unsent(), RESET_MS + LIMIT_RESUME_MAX_LATE_MS + 1).kind).toBe(
        "expired",
      );
      expect(
        decideLimitResume(
          unsent({
            activities: [
              limitError(),
              recorded,
              { kind: LIMIT_RESUME_ACTIVITY.expired, turnId: TURN, payload: { turnId: TURN } },
            ],
          }),
          RESET_MS + 2 * LIMIT_RESUME_MAX_LATE_MS,
        ),
      ).toEqual({ kind: "done" });
    });
  });

  it.each([
    ["archived", { archived: true }],
    ["crew-member", { crewMember: true }],
    ["busy", { sessionStatus: "running" }],
    ["busy", { sessionStatus: "starting" }],
    ["pending-request", { pendingRequest: true }],
    ["provider-changed", { modelInstanceId: "codex" }],
    [
      "user-replied",
      {
        messages: [
          ...facts().messages,
          { id: "m2", role: "user", createdAt: "2026-11-30T09:30:00.000Z" },
        ],
      },
    ],
  ] as const)("is blocked (%s)", (reason, overrides) => {
    expect(decideLimitResume(facts(overrides), FIRE_AT)).toEqual({ kind: "blocked", reason });
  });

  it("allows one automatic resume per user message, even when the resume hit the limit again", () => {
    const second = {
      latestTurn: {
        turnId: "turn-2",
        state: "error",
        requestedAt: "2026-11-30T12:05:00.000Z",
        completedAt: "2026-11-30T12:06:00.000Z",
      },
      activities: [
        limitError(),
        {
          kind: LIMIT_RESUME_ACTIVITY.resumed,
          turnId: TURN,
          payload: { turnId: TURN, messageId: "own" },
        },
        { ...limitError({ resetsAt: "2026-11-30T17:00:00.000Z" }), turnId: "turn-2" },
      ],
      messages: [
        { id: "m1", role: "user", createdAt: "2026-11-30T08:59:00.000Z" },
        { id: "own", role: "user", createdAt: "2026-11-30T12:05:00.000Z" },
      ],
    };
    expect(decideLimitResume(facts(second), Date.parse("2026-11-30T18:00:00.000Z"))).toEqual({
      kind: "done",
    });
    // A new message from the user earns its own resume again.
    expect(
      decideLimitResume(
        facts({
          ...second,
          latestTurn: {
            ...second.latestTurn,
            requestedAt: "2026-11-30T12:59:00.000Z",
            completedAt: "2026-11-30T13:00:00.000Z",
          },
          messages: [
            ...second.messages,
            { id: "m3", role: "user", createdAt: "2026-11-30T12:59:00.000Z" },
          ],
        }),
        Date.parse("2026-11-30T12:30:00.000Z"),
      ).kind,
    ).toBe("armed");
  });
});
