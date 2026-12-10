import { ThreadProposalErrorReason, type ThreadId, type ThreadProposal } from "@t3tools/contracts";
import { PROPOSAL_TEXT_MAX_LENGTH, validateProposalText } from "@t3tools/shared/proposalText";
import { describe, expect, it } from "vite-plus/test";

import { MESSAGES } from "../../i18n";
import {
  SUGGEST_NEW_THREAD_MESSAGE,
  SUGGEST_ONLY_RESPONSE_MESSAGE,
  SUGGEST_ONLY_SEND_MESSAGE,
  pairedDeviceAccessLabel,
} from "./runtimeModeCeiling.logic";
import {
  canSubscribeToProposals,
  checkProposalDraft,
  mixedAlphabetWords,
  newProposalAlerts,
  ownProposalsForThread,
  proposalAlertCopy,
  isAssistantProposal,
  proposalBusyNote,
  proposalCardCopy,
  proposalErrorMessage,
  proposalFailureMessage,
  proposalResolveInput,
  proposalTextRejectionMessage,
  threadHasWaitingProposal,
  waitingProposalsForThread,
} from "./threadProposals.logic";

const THREAD = "thread-1" as ThreadId;

function proposal(id: string, overrides: Partial<ThreadProposal> = {}): ThreadProposal {
  return {
    proposalId: id,
    threadId: THREAD,
    text: `text ${id}`,
    submittedByLabel: "Living room iPad",
    submittedByPairedAt: "2026-12-01T00:00:00.000Z",
    submittedAt: `2026-12-09T10:00:0${id.length}.000Z`,
    status: "pending",
    resolvedAt: null,
    mine: false,
    ...overrides,
  } as ThreadProposal;
}

describe("proposal draft check", () => {
  it("lets a plain message through, in any language", () => {
    expect(checkProposalDraft("Please rename the helper.")).toEqual({
      canSend: true,
      message: null,
    });
    expect(checkProposalDraft("테스트를 먼저 돌려 주세요 (GPT-5 기준)")).toEqual({
      canSend: true,
      message: null,
    });
  });

  it("is not sendable but shows no error while empty", () => {
    expect(checkProposalDraft("")).toEqual({ canSend: false, message: null });
    expect(checkProposalDraft("  \n ")).toEqual({ canSend: false, message: null });
  });

  it("explains each kind of refusal the server's function reports", () => {
    const samples: ReadonlyArray<readonly [string, RegExp]> = [
      ["hi​there", /invisible/],
      ["emoji ❤️", /variation selector/],
      ["/compact", /start with/],
      ["first line\n!rm", /start with/],
      ["$skill", /start with/],
      ["please use $build now", /skill mention/],
      ["a\n\n\nb", /blank line/],
      ["a" + " ".repeat(9) + "b", /run of spaces/],
      ["a b", /special space/],
      ["a\u0007b", /control character/],
      ["x".repeat(PROPOSAL_TEXT_MAX_LENGTH + 1), /4,000 characters/],
    ];
    for (const [text, expected] of samples) {
      const check = checkProposalDraft(text);
      expect(check.canSend, text).toBe(false);
      expect(check.message, text).toMatch(expected);
    }
  });

  it("agrees with the server's validation about what can be sent", () => {
    for (const text of ["ok", "/no", "a​b", "", "한글 text 123 .,!?"]) {
      expect(checkProposalDraft(text).canSend).toBe(validateProposalText(text).ok);
    }
  });
});

describe("proposal error messages", () => {
  it("covers every reason with a message that is in the translation catalog", () => {
    const reasons = [
      "invalid_text",
      "thread_unavailable",
      "pending_limit",
      "rate_limit",
      "not_found",
      "not_yours",
      "already_resolved",
      "thread_mismatch",
      "thread_busy",
      "mode_changed",
      "ceiling",
      "dispatch_failed",
      "submitter_revoked",
      "assistant_unavailable",
      "reply_changed",
      "unavailable",
    ] as const satisfies ReadonlyArray<ThreadProposalErrorReason>;
    // No reason the contract declares is left without a message.
    expect([...reasons].toSorted()).toEqual([...ThreadProposalErrorReason.literals].toSorted());
    for (const reason of reasons) {
      const message = proposalErrorMessage({ reason, message: "server text" });
      expect(message, reason).not.toBe("server text");
      expect(MESSAGES[message], `${reason}: ${message}`).toBeDefined();
    }
  });

  it("names the rule for invalid text when the server says which", () => {
    expect(
      proposalErrorMessage({
        reason: "invalid_text",
        message: "x",
        detail: "command-prefix" as never,
      }),
    ).toBe(proposalTextRejectionMessage("command-prefix"));
    expect(
      proposalErrorMessage({
        reason: "invalid_text",
        message: "x",
        detail: "something new" as never,
      }),
    ).toBe("The server does not accept this text.");
  });

  it("tells a busy thread apart from a changed mode", () => {
    expect(proposalErrorMessage({ reason: "thread_busy", message: "x" })).toMatch(
      /agent is working/,
    );
    expect(proposalErrorMessage({ reason: "mode_changed", message: "x" })).toMatch(/mode changed/);
  });

  it("reads the refusal out of a failure cause, else falls back", () => {
    const refusal = { _tag: "ThreadProposalError", reason: "rate_limit", message: "x" };
    expect(proposalFailureMessage({ reasons: [{ error: refusal }] }, "fallback")).toBe(
      proposalErrorMessage({ reason: "rate_limit", message: "x" }),
    );
    expect(proposalFailureMessage({ reasons: [{ error: new Error("boom") }] }, "fallback")).toBe(
      "fallback",
    );
    expect(proposalFailureMessage({ reasons: [] }, "fallback")).toBe("fallback");
  });

  it("has a catalog entry for every text rejection message", () => {
    for (const reason of [
      "empty",
      "too-long",
      "control-character",
      "format-character",
      "private-use-character",
      "unpaired-surrogate",
      "variation-selector",
      "line-separator",
      "unusual-space",
      "invisible-character",
      "combining-stack",
      "command-prefix",
      "unassigned-character",
      "default-ignorable-character",
      "excess-newlines",
      "excess-whitespace",
      "skill-mention",
      "file-mention",
      "context-reference",
    ] as const) {
      const message = proposalTextRejectionMessage(reason);
      expect(MESSAGES[message], message).toBeDefined();
    }
  });
});

describe("mixed alphabet words", () => {
  it("reports a word that mixes Latin and Cyrillic letters", () => {
    // The second "а" and "е" are Cyrillic.
    expect(mixedAlphabetWords("Please open the pаypal pagе now")).toEqual(["pаypal", "pagе"]);
  });

  it("reports Latin mixed with Greek in one word", () => {
    expect(mixedAlphabetWords("run the οpen script")).toEqual(["οpen"]);
  });

  it("does not report an ordinary sentence", () => {
    const sentences = [
      "Please rename getUser to fetchUser (see src/user.ts:42).",
      "한글과 English, 숫자 123, 문장부호!? 가 섞인 평범한 문장입니다.",
      "GPT-5로 iPhone에서 PR #12를 다시 열어 주세요.",
      "日本語とEnglishと한국어 mixed",
      "Привет, как дела? Всё хорошо.",
      "Ελληνικά και English σε διαφορετικές λέξεις",
      "é café naïve",
    ];
    for (const sentence of sentences) {
      expect(mixedAlphabetWords(sentence), sentence).toEqual([]);
    }
  });

  it("lists a repeated word once and caps the list", () => {
    const word = "pаy";
    expect(mixedAlphabetWords(`${word} ${word}`)).toEqual([word]);
    const many = Array.from({ length: 9 }, (_, index) => `aа${index}`).join(" ");
    expect(mixedAlphabetWords(many)).toHaveLength(5);
  });
});

describe("proposal lists", () => {
  const proposals = [
    proposal("b", { submittedAt: "2026-12-09T10:00:02.000Z" }),
    proposal("a", { submittedAt: "2026-12-09T10:00:01.000Z" }),
    proposal("c", { status: "accepting", submittedAt: "2026-12-09T10:00:03.000Z" }),
    proposal("d", { status: "accepted", resolvedAt: "2026-12-09T10:05:00.000Z" }),
    proposal("e", { threadId: "thread-2" as ThreadId }),
  ];

  it("shows the owner a thread's waiting proposals, oldest first, without decided ones", () => {
    expect(waitingProposalsForThread(proposals, THREAD).map((entry) => entry.proposalId)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(waitingProposalsForThread(null, THREAD)).toEqual([]);
  });

  it("shows a device only its own proposals for the thread", () => {
    const own = [
      proposal("mine-1", { mine: true, submittedAt: "2026-12-09T10:00:01.000Z" }),
      proposal("theirs", { mine: false }),
      proposal("mine-gone", { mine: true, status: "withdrawn" }),
      proposal("mine-done", {
        mine: true,
        status: "rejected",
        resolvedAt: "2026-12-09T10:02:00.000Z",
        submittedAt: "2026-12-09T09:00:00.000Z",
      }),
      proposal("mine-other", { mine: true, threadId: "thread-2" as ThreadId }),
    ];
    expect(ownProposalsForThread(own, THREAD, new Set()).map((entry) => entry.proposalId)).toEqual([
      "mine-done",
      "mine-1",
    ]);
    expect(
      ownProposalsForThread(own, THREAD, new Set(["mine-done"])).map((entry) => entry.proposalId),
    ).toEqual(["mine-1"]);
  });

  it("keeps only the newest decided proposals of a device", () => {
    const decided = Array.from({ length: 6 }, (_, index) =>
      proposal(`done-${"x".repeat(index)}`, {
        mine: true,
        status: "accepted",
        submittedAt: `2026-12-09T10:00:0${index}.000Z`,
      }),
    );
    expect(ownProposalsForThread(decided, THREAD, new Set())).toHaveLength(3);
  });

  it("marks a thread for the sidebar only for a session that can approve", () => {
    expect(threadHasWaitingProposal(proposals, THREAD, "full")).toBe(true);
    expect(threadHasWaitingProposal(proposals, THREAD, "limited")).toBe(true);
    expect(threadHasWaitingProposal(proposals, THREAD, "suggest")).toBe(false);
    expect(threadHasWaitingProposal(proposals, THREAD, "view")).toBe(false);
    expect(threadHasWaitingProposal([proposals[3]!], THREAD, "full")).toBe(false);
    expect(threadHasWaitingProposal(null, THREAD, "full")).toBe(false);
  });
});

describe("approving", () => {
  it("sends the modes the card was shown with", () => {
    expect(
      proposalResolveInput(
        proposal("a"),
        { runtimeMode: "full-access", interactionMode: "plan" },
        "accept",
      ),
    ).toEqual({
      threadId: THREAD,
      proposalId: "a",
      decision: "accept",
      expectedRuntimeMode: "full-access",
      expectedInteractionMode: "plan",
    });
    expect(
      proposalResolveInput(
        proposal("a"),
        { runtimeMode: "auto", interactionMode: "default" },
        "reject",
      ).decision,
    ).toBe("reject");
  });

  it("sends the reply number an assistant card showed, and none for a device suggestion", () => {
    const thread = { runtimeMode: "approval-required", interactionMode: "default" } as const;
    const assistantCard = {
      ...proposal("a"),
      source: "assistant" as const,
      assistant: { accountKey: "k", exchangeId: "e", replyN: 7 },
    };
    expect(proposalResolveInput(assistantCard, thread, "accept").expectedReplyN).toBe(7);
    expect(proposalResolveInput(proposal("a"), thread, "accept")).not.toHaveProperty(
      "expectedReplyN",
    );
  });

  it("notes when the agent is not idle", () => {
    expect(
      proposalBusyNote({ isWorking: false, pendingApprovalCount: 0, pendingUserInputCount: 0 }),
    ).toBeNull();
    for (const busy of [
      { isWorking: true, pendingApprovalCount: 0, pendingUserInputCount: 0 },
      { isWorking: false, pendingApprovalCount: 1, pendingUserInputCount: 0 },
      { isWorking: false, pendingApprovalCount: 0, pendingUserInputCount: 2 },
    ]) {
      const note = proposalBusyNote(busy);
      expect(note).not.toBeNull();
      expect(MESSAGES[note!]).toBeDefined();
    }
  });
});

describe("proposal alerts", () => {
  it("does not alert for proposals already waiting when the list first loads", () => {
    const first = newProposalAlerts(null, [proposal("a")], "full");
    expect(first.alerts).toEqual([]);
    expect([...(first.seen ?? [])]).toEqual(["a"]);
  });

  it("alerts once for each new waiting proposal", () => {
    const first = newProposalAlerts(null, [proposal("a")], "full");
    const second = newProposalAlerts(first.seen, [proposal("a"), proposal("bb")], "full");
    expect(second.alerts.map((entry) => entry.proposalId)).toEqual(["bb"]);
    const third = newProposalAlerts(second.seen, [proposal("a"), proposal("bb")], "full");
    expect(third.alerts).toEqual([]);
  });

  it("waits for the list to load and ignores decided proposals", () => {
    const waiting = newProposalAlerts(null, null, "full");
    expect(waiting).toEqual({ alerts: [], seen: null });
    const loaded = newProposalAlerts(waiting.seen, [], "full");
    const decided = newProposalAlerts(loaded.seen, [proposal("a", { status: "accepted" })], "full");
    expect(decided.alerts).toEqual([]);
  });

  it("gives a session that cannot approve no alerts", () => {
    expect(newProposalAlerts(new Set(), [proposal("a")], "suggest")).toEqual({
      alerts: [],
      seen: null,
    });
    expect(newProposalAlerts(new Set(), [proposal("a")], "view").alerts).toEqual([]);
  });

  it("never puts the proposal's text in the alert", () => {
    const secret = "SECRET-INSTRUCTION-TEXT";
    const copy = proposalAlertCopy(proposal("a", { text: secret }));
    expect(JSON.stringify(copy)).not.toContain(secret);
    expect(copy.values.device).toBe("Living room iPad");
    expect(MESSAGES[copy.title]).toBeDefined();
    expect(MESSAGES[copy.description]).toBeDefined();
  });
});

describe("proposal subscription", () => {
  it("opens for a session that can read, and waits while the session is unknown", () => {
    expect(canSubscribeToProposals(["orchestration:read", "orchestration:propose"])).toBe(true);
    expect(canSubscribeToProposals(["orchestration:operate"])).toBe(false);
    expect(canSubscribeToProposals(null)).toBe(false);
    expect(canSubscribeToProposals(undefined)).toBe(false);
  });
});

describe("suggest tier wording", () => {
  it("is translated everywhere it is shown", () => {
    const label = pairedDeviceAccessLabel({
      scopes: ["orchestration:read", "orchestration:propose"],
    });
    for (const message of [
      SUGGEST_NEW_THREAD_MESSAGE,
      SUGGEST_ONLY_RESPONSE_MESSAGE,
      SUGGEST_ONLY_SEND_MESSAGE,
      label.label,
      label.detail,
    ]) {
      expect(MESSAGES[message], message).toBeDefined();
    }
  });
});

describe("assistant reply cards", () => {
  const device = proposal("d1");
  const assistant = proposal("a1", {
    source: "assistant",
    text: "",
    submittedByLabel: "Home assistant",
    assistant: { accountKey: "connector:account", exchangeId: "exchange-1", replyN: 4 },
  });

  it("tells the two sources apart, treating a missing source as a device", () => {
    expect(isAssistantProposal(assistant)).toBe(true);
    expect(isAssistantProposal(device)).toBe(false);
    expect(isAssistantProposal(proposal("old", { source: "device" }))).toBe(false);
  });

  it("shows no text and no copy-to-composer on an assistant card, and points to the inbox", () => {
    const copy = proposalCardCopy(assistant);
    expect(copy).toMatchObject({
      showsText: false,
      allowsEditAndSend: false,
      pointsToInbox: true,
      values: { account: "Home assistant" },
    });
    expect(copy.title).toContain("{account}");
    expect(copy.description).toMatch(/this thread's permissions/);
  });

  it("keeps a device card as it was", () => {
    expect(proposalCardCopy(device)).toMatchObject({
      title: "Suggestion from another device",
      approveLabel: "Approve suggestion",
      showsText: true,
      allowsEditAndSend: true,
      pointsToInbox: false,
    });
  });

  it("has a catalog entry for every word either card shows", () => {
    for (const card of [device, assistant]) {
      const copy = proposalCardCopy(card);
      for (const message of [copy.title, copy.description, copy.approveLabel]) {
        expect(MESSAGES[message], message).toBeDefined();
      }
    }
    for (const message of [
      "Assistant reply: {account}",
      proposalCardCopy(assistant).description,
      "Approve reply",
      "Waiting since {sentAt}.",
      "View in inbox",
      "Assistant reply waiting",
    ]) {
      expect(MESSAGES[message], message).toBeDefined();
    }
  });

  it("counts for the sidebar and alerts only for a session that can approve, without its text", () => {
    expect(threadHasWaitingProposal([assistant], THREAD, "full")).toBe(true);
    expect(threadHasWaitingProposal([assistant], THREAD, "view")).toBe(false);
    expect(newProposalAlerts(new Set(), [assistant], "full").alerts).toEqual([assistant]);
    const copy = proposalAlertCopy(assistant);
    expect(copy.title).toBe("Assistant reply waiting");
    expect(copy.values.device).toBe("Home assistant");
    expect(JSON.stringify(copy)).not.toContain("exchange-1");
  });

  it("is never one of this device's own suggestions", () => {
    expect(ownProposalsForThread([assistant], THREAD, new Set())).toEqual([]);
  });
});
