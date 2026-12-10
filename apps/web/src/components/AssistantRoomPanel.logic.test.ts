import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  MessageId,
  ThreadId,
  type AssistantRoomItem,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { describe, expect, it } from "vite-plus/test";
import { pickInboxAccount } from "./AssistantInboxPanel.logic";
import {
  classifyRoomForwardResult,
  formatRoomInboxSend,
  getRoomComposer,
  mergeRoomTimeline,
  resolveRoomAssistantTarget,
  roomAssistantTarget,
  roomParticipantState,
  shouldClearRoomDraft,
  validRoomTargets,
  roomSubmissionRequest,
  roomReasonLabel,
  roomForwardReason,
  roomForwardTargetUnguarded,
} from "./AssistantRoomPanel.logic";

const threadId = ThreadId.make("coding");
const date = (seconds: number) => new Date(seconds * 1000).toISOString();
const item: AssistantRoomItem = {
  threadId,
  threadTitle: "Coding",
  messageId: MessageId.make("room:anchor:1"),
  text: "task",
  createdAt: date(2),
  reply: { text: "done", createdAt: date(5) },
  running: false,
};

describe("assistant room timeline", () => {
  it("merges timed sends and replies while preserving adjacent untimed inbox entries", () => {
    const bubbles = mergeRoomTimeline(
      { accountKey: "one", label: "Pickle" },
      [
        { n: 1, kind: "reply", text: "before timestamps" },
        { n: 2, kind: "sent", text: "hello", observedAt: 1 },
        { n: 3, kind: "progress", text: "working" },
        { n: 4, kind: "card", text: "answer here", observedAt: 3 },
        { n: 5, kind: "reply", text: "completed" },
      ],
      [item],
    );
    expect(bubbles.map(({ text, kind, source }) => [text, kind, source])).toEqual([
      ["before timestamps", "reply", "Pickle"],
      ["hello", "sent", "Pickle"],
      ["working", "progress", "Pickle"],
      ["task", "sent", "Coding"],
      ["completed", "reply", "Pickle"],
      ["done", "reply", "Coding"],
    ]);
  });

  it("retains the ledger reference and gives equal sequence numbers distinct ids across accounts", () => {
    const entries = [{ n: 1, kind: "reply", text: "hello" }] as const;
    const first = mergeRoomTimeline({ accountKey: "one", label: "Pickle" }, entries, []);
    const second = mergeRoomTimeline({ accountKey: "two", label: "Pickle" }, entries, []);
    expect(first[0]).toMatchObject({ origin: "inbox", accountKey: "one", n: 1 });
    expect(second[0]).toMatchObject({ origin: "inbox", accountKey: "two", n: 1 });
    expect(first[0]?.id).not.toBe(second[0]?.id);
  });

  it("tracks participant turns and all project sends while ignoring updatedAt", () => {
    const running = {
      id: threadId,
      updatedAt: date(2),
      latestUserMessageAt: date(2),
      latestTurn: { turnId: "turn", state: "running" },
      session: { status: "running", activeTurnId: "turn" },
    };
    const other = { ...running, id: ThreadId.make("other"), latestUserMessageAt: null };
    const otherStreaming = { ...other, updatedAt: date(3) };
    const streaming = { ...running, updatedAt: date(3) };
    const idle = { ...running, latestTurn: null, session: null };
    const completed = { ...streaming, latestTurn: { turnId: "turn", state: "completed" } };
    const key = roomParticipantState([item], [running, other]);
    const otherSend = { ...other, latestUserMessageAt: date(3) };
    expect(roomParticipantState([item], [running, otherSend])).not.toBe(key);
    expect(roomParticipantState([item], [running, otherStreaming])).toBe(key);
    expect(roomParticipantState([item], [streaming, other])).toBe(key);
    expect(roomParticipantState([item], [idle, other])).not.toBe(key);
    expect(roomParticipantState([item], [completed, other])).not.toBe(key);
  });

  it("formats quotes and caps the inbox send without cutting a Unicode character", () => {
    expect(formatRoomInboxSend("draft", { label: "Thread", text: "reply" })).toBe(
      "draft\n\n[Thread]\nreply",
    );
    const result = formatRoomInboxSend("draft", { label: "Thread", text: "😀".repeat(9000) });
    expect(new TextEncoder().encode(result).length).toBeLessThanOrEqual(32_768);
    expect(result).not.toContain("\uFFFD");
    expect(result.startsWith("draft\n\n[Thread]\n😀")).toBe(true);
  });
});

it("keeps the recipient independent of the viewed account and clears a missing recipient", () => {
  const first = { accountKey: "one", loggedIn: true, isDefault: true };
  const second = { accountKey: "two", loggedIn: false, isDefault: false };
  const accounts = [first, second];
  expect(pickInboxAccount(accounts, "one")).toBe(first);
  const target = roomAssistantTarget(first.accountKey);
  expect(pickInboxAccount(accounts, "two")).toBe(second);
  expect(resolveRoomAssistantTarget(target, accounts)).toBe(first);
  expect(resolveRoomAssistantTarget(target, [second])).toBeNull();
});

it("keeps drafts on definite forward rejections and clears them on uncertain delivery", () => {
  const rejection = new EnvironmentAuthorizationError({
    message: "Missing Operate scope",
    requiredScope: AuthOrchestrationOperateScope,
  });
  const rejected = classifyRoomForwardResult({ _tag: "Failure", cause: Cause.fail(rejection) });
  expect(rejected).toBe("rejected");
  expect(shouldClearRoomDraft(rejected)).toBe(false);

  const disconnected = classifyRoomForwardResult({
    _tag: "Failure",
    cause: Cause.fail(new Error("disconnected")),
  });
  expect(disconnected).toBe("unknown");
  expect(shouldClearRoomDraft(disconnected)).toBe(true);
  expect(shouldClearRoomDraft("accepted")).toBe(true);
  expect(shouldClearRoomDraft("busy")).toBe(false);
});

it("restores a pending draft only for its own environment and anchor", () => {
  const environmentId = EnvironmentId.make("first");
  const anchor = { environmentId, threadId };
  const composer = getRoomComposer(anchor);
  const quote = { label: "Coding", text: "reply" };
  composer.setState({
    draft: "draft",
    quote,
    selectedTarget: "assistant:one",
    sending: true,
  });
  expect(getRoomComposer(anchor).getState()).toMatchObject({
    draft: "draft",
    quote,
    selectedTarget: "assistant:one",
    sending: true,
  });
  expect(
    getRoomComposer({ ...anchor, environmentId: EnvironmentId.make("second") }).getState().draft,
  ).toBe("");
  expect(getRoomComposer({ ...anchor, threadId: ThreadId.make("other") }).getState().draft).toBe(
    "",
  );

  // A reopened panel observes the pending send clearing the draft.
  const reopened = getRoomComposer(anchor);
  composer.setState({ draft: "", quote: undefined, sending: false });
  expect(reopened.getState().draft).toBe("");
  expect(getRoomComposer(anchor).getState().selectedTarget).toBe("thread:coding");
});

it("limits discussion recipients to three with one assistant", () => {
  expect(validRoomTargets([])).toBe(false);
  expect(validRoomTargets(["thread:a", "thread:b", "assistant:c"])).toBe(true);
  expect(validRoomTargets(["thread:a", "thread:b", "thread:c", "thread:d"])).toBe(false);
  expect(validRoomTargets(["assistant:a", "assistant:b"])).toBe(false);
  expect(validRoomTargets(["thread:a", "thread:a"])).toBe(false);
});
it("reuses a submission id for retries and creates one for a changed draft", () => {
  const first = roomSubmissionRequest(undefined, "draft", () => "first");
  expect(roomSubmissionRequest(first, "draft", () => "retry")).toBe(first);
  expect(roomSubmissionRequest(first, "edited", () => "second").id).toBe("second");
  expect(roomSubmissionRequest(undefined, "draft", () => "new").id).toBe("new");
});
it("maps known reasons and preserves unknown server codes", () => {
  expect(roomReasonLabel("busy")).toBe("Target is busy");
  expect(roomReasonLabel("runtime-mode-ceiling")).toContain("limited permissions");
  expect(roomReasonLabel("not-yet-supported")).toBe("Not yet supported");
  expect(roomReasonLabel("future-code")).toBe("future-code");
});
it("tracks turn state for active root targets before messages reach the timeline", () => {
  const running = {
    id: threadId,
    latestUserMessageAt: null,
    latestTurn: { turnId: "one", state: "running" },
    session: null,
  };
  const completed = { ...running, latestTurn: { turnId: "one", state: "completed" } };
  const roots = [
    { status: "active", deliveries: [{ target: { kind: "thread" as const, threadId } }] },
  ];
  expect(roomParticipantState([], [running], roots)).not.toBe(
    roomParticipantState([], [completed], roots),
  );
  expect(roomParticipantState([], [running], [{ ...roots[0]!, status: "ended" }])).toBe(
    roomParticipantState([], [completed]),
  );
});

describe("assistant room forward safety", () => {
  it("warns only when the target thread can act without per-tool approval", () => {
    expect(roomForwardTargetUnguarded({ runtimeMode: "approval-required" })).toBe(false);
    for (const runtimeMode of ["auto-accept-edits", "auto", "full-access"] as const) {
      expect(roomForwardTargetUnguarded({ runtimeMode })).toBe(true);
    }
    expect(roomForwardTargetUnguarded(undefined)).toBe(false);
  });

  it("reads the reason of a rejected forward and ignores everything else", () => {
    const rejected = { result: "rejected", reason: "quote-provider-syntax" } as const;
    expect(roomForwardReason({ _tag: "Success", value: rejected })).toBe("quote-provider-syntax");
    expect(roomForwardReason({ _tag: "Success", value: { result: "rejected" } })).toBeUndefined();
    expect(roomForwardReason({ _tag: "Success", value: { result: "accepted" } })).toBeUndefined();
    expect(roomForwardReason({ _tag: "Failure", cause: Cause.fail("x") })).toBeUndefined();
  });

  it("explains a refused quote in plain words", () => {
    expect(roomReasonLabel("quote-provider-syntax")).not.toBe("quote-provider-syntax");
  });
});
