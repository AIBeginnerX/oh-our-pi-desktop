import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ScheduledPrompts, ScheduledPromptOperation } from "./scheduledPrompts.ts";

const decode = Schema.decodeUnknownSync(ScheduledPrompts);

const stored = {
  id: "daily",
  projectId: "project",
  title: "Review",
  prompt: "Review open issues.",
  enabled: true,
  hour: 9,
  minute: 15,
};

describe("scheduled prompt storage", () => {
  it("decodes an entry saved before days, date and mode existed, unchanged", () => {
    expect(decode([stored])).toEqual([stored]);
  });

  it("keeps the new fields", () => {
    const [entry] = decode([{ ...stored, days: [1, 5], runtimeMode: "approval-required" }]);
    expect(entry).toMatchObject({ days: [1, 5], runtimeMode: "approval-required" });
  });

  it("accepts harmless oddities instead of dropping the settings file", () => {
    // Unsorted and repeated days, an empty list, a date in the past and a date together with
    // days are read by the scheduler, which normalizes them.
    expect(() =>
      decode([
        { ...stored, id: "a", days: [5, 1, 1] },
        { ...stored, id: "b", days: [] },
        { ...stored, id: "c", date: "2001-01-01" },
        { ...stored, id: "d", date: "2030-01-01", days: [2] },
      ]),
    ).not.toThrow();
  });

  it("still rejects values that cannot mean anything", () => {
    expect(() => decode([{ ...stored, days: [7] }])).toThrow();
    expect(() => decode([{ ...stored, date: "tomorrow" }])).toThrow();
    expect(() => decode([{ ...stored, runtimeMode: "root" }])).toThrow();
  });
});

it("decodes explicit optional field removal and rejects removal of required fields", () => {
  const decodeOperation = Schema.decodeUnknownSync(ScheduledPromptOperation);
  const update = {
    type: "update",
    id: stored.id,
    changes: { days: [1] },
    unset: ["date", "runtimeMode"],
  };
  expect(decodeOperation(update)).toEqual(update);
  expect(() => decodeOperation({ ...update, unset: ["enabled"] })).toThrow();
});
