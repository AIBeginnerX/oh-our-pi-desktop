import {
  AssistantInboxRpcError,
  type AssistantInboxEntry,
  type AssistantInboxUpdate,
} from "@t3tools/contracts";
import * as AsyncResult from "effect/unstable/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import { describe, expect, it } from "vite-plus/test";

import { applyInboxUpdate, mergeOlderInboxPage } from "~/state/assistantInbox.logic";
import {
  inboxAccountOptions,
  pickInboxAccount,
  classifyInboxSendResult,
  restoreFailedInboxSend,
  shouldFollowInboxBottom,
} from "./AssistantInboxPanel.logic";

function entry(n: number, text?: string): AssistantInboxEntry {
  return { n, kind: "reply", ...(text ? { text } : {}) };
}

function update(overrides: Partial<AssistantInboxUpdate> = {}): AssistantInboxUpdate {
  return {
    type: "snapshot",
    entries: [entry(4), entry(5)],
    cards: [{ n: 5, kind: "choice", options: ["Continue"], multiple: false }],
    exchange: null,
    more: true,
    nextAfter: 5,
    olderBefore: 4,
    ...overrides,
  };
}

describe("assistant inbox timeline", () => {
  it("applies ordered deltas, deduplicates entries, and replaces the open cards", () => {
    const delta = update({
      type: "delta",
      entries: [entry(5, "updated"), entry(6)],
      cards: [],
      nextAfter: 6,
    });
    expect(applyInboxUpdate(null, delta)).toBeNull();
    const snapshot = applyInboxUpdate(null, update());
    const merged = applyInboxUpdate(snapshot, delta);
    expect(merged?.entries).toEqual([entry(4), entry(5, "updated"), entry(6)]);
    expect(merged?.cards).toEqual([]);
    expect(applyInboxUpdate(merged, { ...delta, nextAfter: 5 })).toBe(merged);
  });

  it("resets on a new snapshot even when its sequence restarts", () => {
    const reset = update({ entries: [entry(1)], nextAfter: 1 });
    expect(applyInboxUpdate(applyInboxUpdate(null, update()), reset)?.entries).toEqual([entry(1)]);
  });

  it("preserves the pagination cursor when applying a delta", () => {
    const delta: AssistantInboxUpdate = {
      type: "delta",
      entries: [entry(6)],
      cards: [],
      exchange: null,
      more: false,
      nextAfter: 6,
    };
    expect(applyInboxUpdate(applyInboxUpdate(null, update()), delta)?.olderBefore).toBe(4);
  });

  it("clears a recovered account error without discarding the history cursor", () => {
    const current = applyInboxUpdate(null, update({ error: "unavailable" }));
    const delta: AssistantInboxUpdate = {
      type: "delta",
      entries: [],
      cards: [],
      exchange: null,
      more: false,
      nextAfter: 5,
    };
    const recovered = applyInboxUpdate(current, delta);
    expect(recovered?.error).toBeUndefined();
    expect(recovered?.olderBefore).toBe(4);
  });

  it("prepends an older page without overwriting live entries, cards, or exchange", () => {
    const live = update({
      entries: [entry(4, "live"), entry(5)],
      exchange: { exchangeId: "exchange", threadId: "thread", status: "waiting" },
    });
    const older: AssistantInboxUpdate = {
      type: "snapshot",
      entries: [entry(1), entry(4, "older")],
      nextAfter: 4,
      cards: [],
      exchange: null,
      more: false,
    };
    const merged = mergeOlderInboxPage(live, older);
    expect(merged.entries).toEqual([entry(1), entry(4, "live"), entry(5)]);
    expect(merged.cards).toBe(live.cards);
    expect(merged.exchange).toBe(live.exchange);
    expect(merged.nextAfter).toBe(live.nextAfter);
    expect(merged.olderBefore).toBeUndefined();
  });
});

describe("assistant inbox interaction", () => {
  it("follows only at the bottom, including fractional rounding and short timelines", () => {
    expect(shouldFollowInboxBottom(99.5, 200, 300)).toBe(true);
    expect(shouldFollowInboxBottom(0, 200, 150)).toBe(true);
    expect(shouldFollowInboxBottom(50, 200, 300)).toBe(false);
  });

  it("restores rejected sends without losing text typed during the request", () => {
    expect(restoreFailedInboxSend("", "original", "rejected")).toBe("original");
    expect(restoreFailedInboxSend("new draft", "original", "rejected")).toBe("original\nnew draft");
    expect(restoreFailedInboxSend("new draft", "original", "accepted")).toBe("new draft");
    expect(restoreFailedInboxSend("new draft", "original", "unknown")).toBe("new draft");
  });
});

describe("send delivery classification", () => {
  it("restores drafts only for server-declared failures", () => {
    for (const code of ["account_busy", "login_required"]) {
      const result = AsyncResult.failure(Cause.fail(new AssistantInboxRpcError({ code })));
      expect(classifyInboxSendResult(result)).toBe("rejected");
      expect(restoreFailedInboxSend("", "order", classifyInboxSendResult(result))).toBe("order");
    }
  });
  it("keeps transport failures and defects uncertain without restoring the order", () => {
    for (const cause of [
      Cause.fail(new Error("disconnected")),
      Cause.die("timeout"),
      Cause.interrupt(),
    ]) {
      const status = classifyInboxSendResult(AsyncResult.failure(cause));
      expect(status).toBe("unknown");
      expect(restoreFailedInboxSend("new draft", "order", status)).toBe("new draft");
    }
  });
  it("preserves server delivery results", () => {
    for (const result of ["accepted", "rejected", "unknown"] as const) {
      expect(classifyInboxSendResult(AsyncResult.success({ result }))).toBe(result);
    }
  });
});

describe("initial account selection", () => {
  it("prefers logged-in default, logged-in, default, then first and preserves selection", () => {
    const first = { accountKey: "first", loggedIn: false, isDefault: false };
    const fallback = { accountKey: "default", loggedIn: false, isDefault: true };
    const ready = { accountKey: "ready", loggedIn: true, isDefault: false };
    const preferred = { accountKey: "preferred", loggedIn: true, isDefault: true };
    expect(pickInboxAccount([first, fallback, ready, preferred])).toBe(preferred);
    expect(pickInboxAccount([first, fallback, ready])).toBe(ready);
    expect(pickInboxAccount([first, fallback])).toBe(fallback);
    expect(pickInboxAccount([first])).toBe(first);
    expect(pickInboxAccount([])).toBeUndefined();
    expect(pickInboxAccount([fallback, ready], "default")).toBe(fallback);
    expect(pickInboxAccount([fallback, ready], "removed")).toBe(ready);
  });
});

describe("account labels", () => {
  it("adds account keys only to colliding labels", () => {
    expect(
      inboxAccountOptions([
        { accountKey: "connector:one", label: "피클" },
        { accountKey: "connector:two", label: "피클" },
        { accountKey: "connector:three", label: "Other" },
      ]),
    ).toEqual([
      { value: "connector:one", label: "피클 (connector:one)" },
      { value: "connector:two", label: "피클 (connector:two)" },
      { value: "connector:three", label: "Other" },
    ]);
    expect(inboxAccountOptions([])).toEqual([]);
  });
});
