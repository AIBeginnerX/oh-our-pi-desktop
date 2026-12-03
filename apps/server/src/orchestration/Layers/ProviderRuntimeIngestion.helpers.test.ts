import type { ProviderRuntimeEvent, TurnTokenUsage } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  PROMPT_CACHE_REWRITE_SHARE_THRESHOLD,
  promptCacheWriteShare,
  runtimeEventToActivities,
} from "./ProviderRuntimeIngestion.helpers.ts";

const completeUsage = (
  fields: { readonly inputTokens: number } & Partial<
    Pick<TurnTokenUsage, "cacheCreationTokens" | "cachedInputTokens">
  >,
): TurnTokenUsage => ({
  usageScope: "main_agent",
  usageStatus: "complete",
  inputTokens: fields.inputTokens,
  outputTokens: 10,
  hasSubagents: false,
  ...(fields.cacheCreationTokens === undefined
    ? {}
    : { cacheCreationTokens: fields.cacheCreationTokens }),
  ...(fields.cachedInputTokens === undefined
    ? {}
    : { cachedInputTokens: fields.cachedInputTokens }),
});

describe("promptCacheWriteShare", () => {
  it("reports no share when the provider omitted the cache write count", () => {
    expect(promptCacheWriteShare(completeUsage({ inputTokens: 1_000 }))).toBeNull();
  });

  it("reports no share when the provider omitted the input total", () => {
    const usage = {
      usageScope: "main_agent",
      usageStatus: "partial",
      outputTokens: 10,
      hasSubagents: false,
      cacheCreationTokens: 40,
    } satisfies TurnTokenUsage;
    expect(promptCacheWriteShare(usage)).toBeNull();
  });

  it("reports no share when the turn reported no input tokens", () => {
    expect(
      promptCacheWriteShare(completeUsage({ inputTokens: 0, cacheCreationTokens: 0 })),
    ).toBeNull();
  });

  it("divides cache writes by the input total", () => {
    expect(
      promptCacheWriteShare(completeUsage({ inputTokens: 2_000, cacheCreationTokens: 500 })),
    ).toBe(0.25);
  });

  it("counts a cache read as input, so a cached turn stays below the rewrite threshold", () => {
    const share = promptCacheWriteShare(
      completeUsage({ inputTokens: 20_000, cacheCreationTokens: 100, cachedInputTokens: 19_900 }),
    );
    expect(share).toBeCloseTo(0.005);
    expect(share).not.toBeNull();
    expect(share! < PROMPT_CACHE_REWRITE_SHARE_THRESHOLD).toBe(true);
  });

  it("flags a share exactly at the rewrite threshold", () => {
    const usage = completeUsage({ inputTokens: 1_000, cacheCreationTokens: 50 });
    const share = promptCacheWriteShare(usage);
    expect(share).toBe(PROMPT_CACHE_REWRITE_SHARE_THRESHOLD);
    expect(share! >= PROMPT_CACHE_REWRITE_SHARE_THRESHOLD).toBe(true);
  });

  it("leaves a share just below the rewrite threshold unflagged", () => {
    const share = promptCacheWriteShare(
      completeUsage({ inputTokens: 1_000, cacheCreationTokens: 49 }),
    );
    expect(share).toBe(0.049);
    expect(share! >= PROMPT_CACHE_REWRITE_SHARE_THRESHOLD).toBe(false);
  });
});

describe("runtimeEventToActivities for a runtime error", () => {
  const errorEvent = (payload: Record<string, unknown>) =>
    ({
      eventId: "event-1",
      provider: "claudeAgent",
      createdAt: "2026-11-30T09:00:00.000Z",
      threadId: "thread-1",
      turnId: "turn-1",
      type: "runtime.error",
      payload: { message: "Claude usage limit reached.", class: "provider_error", ...payload },
    }) as unknown as ProviderRuntimeEvent;

  it("keeps the usage-limit marker and its reset on the activity", () => {
    const [activity] = runtimeEventToActivities(
      errorEvent({ code: "usage_limit", resetsAt: "2026-11-30T12:00:00.000Z" }),
    );
    expect(activity?.kind).toBe("runtime.error");
    expect(activity?.payload).toEqual({
      message: "Claude usage limit reached.",
      code: "usage_limit",
      resetsAt: "2026-11-30T12:00:00.000Z",
    });
  });

  it("adds neither field to an error that carries none", () => {
    const [activity] = runtimeEventToActivities(errorEvent({}));
    expect(activity?.payload).toEqual({ message: "Claude usage limit reached." });
  });
});
