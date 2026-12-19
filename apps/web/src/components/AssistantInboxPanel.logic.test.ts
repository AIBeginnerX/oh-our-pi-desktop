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
  otherAccountActivity,
  pickInboxAccount,
  classifyInboxSendResult,
  reopenRefreshDelay,
  restoreFailedInboxSend,
  shouldFollowInboxBottom,
  splitReplyLinks,
  watchesOtherAccounts,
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

describe("reply links", () => {
  const links = (text: string) =>
    splitReplyLinks(text)
      .filter((part) => part.href !== undefined)
      .map((part) => part.href);

  it("links a web address and leaves the surrounding text alone", () => {
    expect(splitReplyLinks("see https://example.com/a?b=1#c now")).toEqual([
      { text: "see " },
      { text: "https://example.com/a?b=1#c", href: "https://example.com/a?b=1#c" },
      { text: " now" },
    ]);
    expect(splitReplyLinks("no address here")).toEqual([{ text: "no address here" }]);
    expect(splitReplyLinks("")).toEqual([]);
    expect(links("a http://one.example/x\nb HTTPS://two.example")).toEqual([
      "http://one.example/x",
      "HTTPS://two.example",
    ]);
  });

  it("shows exactly the address it opens and never drops a character", () => {
    for (const text of [
      "[은행](https://evil.example/login) 에서 확인",
      "**https://example.com** 그리고 (https://example.com/a).",
      "https://example.com/path을 보세요. https://bank.example@evil.example/",
      "줄1 https://a.example\n줄2 <https://b.example/x>, 끝",
    ]) {
      const parts = splitReplyLinks(text);
      expect(parts.map((part) => part.text).join("")).toBe(text);
      for (const part of parts) if (part.href !== undefined) expect(part.href).toBe(part.text);
    }
  });

  it("stops the address before punctuation and text that only follows it", () => {
    expect(links("끝. https://example.com.")).toEqual(["https://example.com"]);
    expect(links("(https://example.com/a)")).toEqual(["https://example.com/a"]);
    expect(links("https://en.wikipedia.org/wiki/A_(b)")).toEqual([
      "https://en.wikipedia.org/wiki/A_(b)",
    ]);
    expect(links("**https://example.com**")).toEqual(["https://example.com"]);
    expect(links("[은행](https://evil.example/login)")).toEqual(["https://evil.example/login"]);
    expect(links("https://example.com/path을 보세요")).toEqual(["https://example.com/path"]);
    expect(links('<https://example.com/a>, "https://example.com/b"')).toEqual([
      "https://example.com/a",
      "https://example.com/b",
    ]);
  });

  it("leaves addresses that are not plain web addresses as text", () => {
    for (const text of [
      "https://bank.example@evil.example/",
      "https://user:pw@example.com/",
      "javascript:alert(1)",
      "ftp://files.example/a",
      "file:///etc/passwd",
      "www.example.com",
      "http://",
      "https://.",
      "https://한글.example/a",
      `https://example.com/${"a".repeat(2100)}`,
      `https://example.com/${")".repeat(3000)}`,
    ]) {
      expect(links(text)).toEqual([]);
    }
  });

  it("does not link a host that runs on into text the reader could take for the host", () => {
    for (const text of [
      "https://bank.co\u200Bm/login",
      "https://bank.c\u043E\u043C",
      "https://bank.co\uFF4D",
      "https://bank.co.\u043C",
      "https://bank.co\u{1D426}",
      "https://bank.co\uFEFFm",
      "https://bank.co\u200Am",
      "https://bank.co\u00A0m",
      "https://bank.co\u3164m",
      "https://bank.co\u302Am",
      "https://bank.co?\u200Bm",
      "https://micros\u3007ft.com",
    ]) {
      expect(links(text)).toEqual([]);
    }
    expect(links("https://example.com을 보세요")).toEqual(["https://example.com"]);
    expect(links("https://example.com。次")).toEqual(["https://example.com"]);
    expect(links("https://example.com/a\u200Bb")).toEqual(["https://example.com/a"]);
  });

  it("links an address only when the host it shows is the host it opens", () => {
    for (const text of [
      "https://exa%6dple.com/",
      "http://0x7f.0.0.1/",
      "http://2130706433/",
      "https://example.com%2Fa.evil.example/",
    ]) {
      expect(links(text)).toEqual([]);
    }
    for (const text of [
      "https://EXAMPLE.com/a",
      "https://example.com:8443/a",
      "http://localhost:3000",
      "http://192.168.0.10/x",
      "https://xn--9t4b11yi5a.example/",
      "https://example.com?q=1",
    ]) {
      expect(links(text)).toEqual([text]);
    }
  });
});

describe("other accounts in progress", () => {
  const account = (
    accountKey: string,
    status?: "waiting" | "needs_input" | "replied",
    overrides: { label?: string; loggedIn?: boolean } = {},
  ) => ({
    accountKey,
    label: overrides.label ?? accountKey,
    loggedIn: overrides.loggedIn ?? true,
    ...(status ? { exchange: { exchangeId: `x-${accountKey}`, threadId: "t", status } } : {}),
  });

  it("lists the accounts other than the open one that have an errand, input first", () => {
    const accounts = [
      account("open", "needs_input"),
      account("idle"),
      account("waiting", "waiting"),
      account("asks", "needs_input"),
      account("replied", "replied"),
    ];
    expect(otherAccountActivity(accounts, "open")).toEqual([
      { accountKey: "asks", label: "asks", status: "needs_input", needsInput: true },
      { accountKey: "waiting", label: "waiting", status: "waiting", needsInput: false },
      { accountKey: "replied", label: "replied", status: "replied", needsInput: false },
    ]);
    expect(otherAccountActivity([account("open", "needs_input")], "open")).toEqual([]);
    expect(otherAccountActivity([], undefined)).toEqual([]);
  });

  it("tells same-named accounts apart", () => {
    const accounts = [
      account("connector:one", undefined, { label: "피클" }),
      account("connector:two", "waiting", { label: "피클" }),
    ];
    expect(otherAccountActivity(accounts, "connector:one")).toEqual([
      {
        accountKey: "connector:two",
        label: "피클 (connector:two)",
        status: "waiting",
        needsInput: false,
      },
    ]);
  });

  it("watches other accounts only while one of them has an errand", () => {
    expect(watchesOtherAccounts([account("open", "waiting")], "open")).toBe(false);
    expect(watchesOtherAccounts([account("open"), account("other")], "open")).toBe(false);
    expect(watchesOtherAccounts([account("open"), account("other", "waiting")], "open")).toBe(true);
    expect(
      watchesOtherAccounts(
        [account("open"), account("out", undefined, { loggedIn: false })],
        "open",
      ),
    ).toBe(false);
    expect(
      watchesOtherAccounts(
        [account("open"), account("out", "waiting", { loggedIn: false })],
        "open",
      ),
    ).toBe(true);
  });

  it("asks again on reopen once the result it was handed has had time to go stale", () => {
    const now = 1_000_000;
    const held = (age: number) => ({ dataUpdatedAt: now - age, error: null, isPending: false });
    const first = { dataUpdatedAt: null, error: null, isPending: true };
    expect(reopenRefreshDelay(first, now)).toBeNull();
    expect(reopenRefreshDelay({ ...first, isPending: false }, now)).toBeNull();
    expect(reopenRefreshDelay(held(60_000), now)).toBe(0);
    expect(reopenRefreshDelay(held(5_000), now)).toBe(0);
    // A page reload restores the panel just after its own first read lands.
    expect(reopenRefreshDelay(held(4_999), now)).toBe(1);
    expect(reopenRefreshDelay(held(300), now)).toBe(4_700);
    expect(reopenRefreshDelay(held(0), now)).toBe(5_000);
    const failed = { dataUpdatedAt: null, error: "failed", isPending: false };
    expect(reopenRefreshDelay(failed, now)).toBe(0);
    expect(reopenRefreshDelay({ ...held(60_000), isPending: true }, now)).toBeNull();
    expect(reopenRefreshDelay({ ...failed, isPending: true }, now)).toBeNull();
  });
});
