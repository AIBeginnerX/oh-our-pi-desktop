import { expect, it } from "vite-plus/test";
import { claudeUsageLimitReset } from "./ClaudeAdapter.results.ts";

it("keeps the reset unknown when one rejected window has no reset time", () => {
  const rejectedRateLimitTypes = new Map<string, number | undefined>([
    ["five_hour", 1_800_000_000],
    ["seven_day", undefined],
  ]);
  expect(claudeUsageLimitReset({ rejectedRateLimitTypes })).toEqual({});
});
