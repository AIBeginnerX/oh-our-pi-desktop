// @effect-diagnostics globalDate:off
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  nextScheduledPromptAt,
  scheduledPromptOccurrence,
  scheduledPromptOnceAt,
} from "./scheduledPrompts.ts";

describe("daily scheduled prompt time", () => {
  // The DST cases below prove nothing in a zone without DST, so the zone is fixed.
  const zone = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = "America/New_York";
  });
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("uses the configured minute and advances a full local date at the exact time", () => {
    const target = new Date(2026, 11, 31, 9, 45).getTime();
    expect(nextScheduledPromptAt(target - 1, { hour: 9, minute: 45 })).toBe(target);
    const next = nextScheduledPromptAt(target, { hour: 9, minute: 45 });
    if (next === undefined) throw new Error("a daily entry always has a next run");
    expect(next).toBe(new Date(2027, 0, 1, 9, 45).getTime());
    expect(scheduledPromptOccurrence(next)).toBe("2027-01-01T09:45");
  });

  it("keeps the local wall time across spring and autumn DST boundaries", () => {
    // In New York these are 23 and 25 hour days, respectively.
    for (const [month, day, hours] of [
      [2, 7, 23],
      [9, 31, 25],
    ] as const) {
      const before = new Date(2026, month, day, 12, 30).getTime();
      const after = nextScheduledPromptAt(before, { hour: 12, minute: 30 });
      if (after === undefined) throw new Error("a daily entry always has a next run");
      expect(after - before).toBe(hours * 60 * 60 * 1000);
      expect(scheduledPromptOccurrence(after).slice(-5)).toBe("12:30");
    }
  });

  it("uses the first repeated time and shifts forward through a missing local time", () => {
    for (const [month, day, hour] of [
      [2, 8, 2],
      [10, 1, 1],
    ] as const) {
      const before = new Date(2026, month, day, 0).getTime();
      const target = new Date(2026, month, day, hour, 30).getTime();
      expect(nextScheduledPromptAt(before, { hour, minute: 30 })).toBe(target);
      expect(nextScheduledPromptAt(target, { hour, minute: 30 })).toBe(
        new Date(2026, month, day + 1, hour, 30).getTime(),
      );
    }
  });

  it("picks the next chosen weekday, across a week boundary", () => {
    const weekdays = { hour: 9, minute: 0, days: [1, 2, 3, 4, 5] };
    // Friday 2026-11-20 at 10:00 is after the run time, so the next one is Monday.
    const friday = new Date(2026, 10, 20, 10, 0).getTime();
    expect(nextScheduledPromptAt(friday, weekdays)).toBe(new Date(2026, 10, 23, 9, 0).getTime());
    // Friday before the run time still runs that day.
    const early = new Date(2026, 10, 20, 8, 0).getTime();
    expect(nextScheduledPromptAt(early, weekdays)).toBe(new Date(2026, 10, 20, 9, 0).getTime());
    // A single day wraps a full week when its time has passed.
    const sunday = new Date(2026, 10, 22, 9, 0).getTime();
    expect(nextScheduledPromptAt(sunday, { hour: 9, minute: 0, days: [0] })).toBe(
      new Date(2026, 10, 29, 9, 0).getTime(),
    );
  });

  it("treats an empty, unsorted or duplicated day list without failing", () => {
    const now = new Date(2026, 10, 20, 10, 0).getTime();
    const daily = nextScheduledPromptAt(now, { hour: 9, minute: 0 });
    expect(nextScheduledPromptAt(now, { hour: 9, minute: 0, days: [] })).toBe(daily);
    expect(nextScheduledPromptAt(now, { hour: 9, minute: 0, days: [3, 1, 3, 1] })).toBe(
      new Date(2026, 10, 23, 9, 0).getTime(),
    );
  });

  it("runs a dated entry once and then never again", () => {
    const once = { hour: 14, minute: 30, date: "2026-12-05" };
    const at = new Date(2026, 11, 5, 14, 30).getTime();
    expect(nextScheduledPromptAt(at - 1, once)).toBe(at);
    expect(nextScheduledPromptAt(at, once)).toBeUndefined();
    // The date wins over a weekday list.
    expect(nextScheduledPromptAt(at - 1, { ...once, days: [0] })).toBe(at);
  });

  it("gives an impossible date no run", () => {
    const entry = { hour: 9, minute: 0, date: "2026-02-31" };
    expect(scheduledPromptOnceAt(entry)).toBeUndefined();
    expect(nextScheduledPromptAt(0, entry)).toBeUndefined();
  });
});
