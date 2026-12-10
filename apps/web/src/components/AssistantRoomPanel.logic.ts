import { randomUUID } from "~/lib/utils";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  AssistantInboxEntry,
  AssistantRoomForwardResult,
  AssistantRoomStartInput,
  AssistantRoomItem,
  AssistantRoomQuoteReference,
  RuntimeMode,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import { createStore, type StoreApi } from "zustand/vanilla";

import { classifyInboxSendFailure } from "./AssistantInboxPanel.logic";

export function classifyRoomForwardResult(
  result:
    | { readonly _tag: "Success"; readonly value: AssistantRoomForwardResult }
    | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown> },
) {
  return result._tag === "Success" ? result.value.result : classifyInboxSendFailure(result.cause);
}

/** Why the server refused a forward, when it said, so the panel can show it. */
export function roomForwardReason(
  result:
    | { readonly _tag: "Success"; readonly value: AssistantRoomForwardResult }
    | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown> },
) {
  return result._tag === "Success" && result.value.result === "rejected"
    ? result.value.reason
    : undefined;
}

/** Whether a thread would act on a forwarded reply without asking approval for each tool. */
export function roomForwardTargetUnguarded(
  thread: { readonly runtimeMode: RuntimeMode } | undefined,
) {
  return thread !== undefined && thread.runtimeMode !== "approval-required";
}

export function shouldClearRoomDraft(status: ReturnType<typeof classifyRoomForwardResult>) {
  return status === "accepted" || status === "unknown";
}

export const roomAssistantTarget = (accountKey: string) => `assistant:${accountKey}`;

export function resolveRoomAssistantTarget<A extends { accountKey: string }>(
  target: string | null,
  accounts: readonly A[],
): A | null {
  return accounts.find((account) => roomAssistantTarget(account.accountKey) === target) ?? null;
}

export const roomThreadTarget = (threadId: ThreadId) => `thread:${threadId}`;

type RoomQuote = {
  label: string;
  text: string;
  source?: AssistantRoomQuoteReference;
};

type RoomComposer = {
  draft: string;
  quote: RoomQuote | undefined;
  selectedTarget: string | null;
  selectedTargets: string[];
  autoReview: boolean;
  request?: { fingerprint: string; id: string } | undefined;
  reason?: string | undefined;
  sending: boolean;
  sendStatus: Exclude<ReturnType<typeof classifyRoomForwardResult>, "accepted"> | undefined;
};

const roomComposers = new Map<string, StoreApi<RoomComposer>>();

export function getRoomComposer(anchor: ScopedThreadRef) {
  const key = scopedThreadKey(anchor);
  const saved = roomComposers.get(key);
  if (saved) return saved;
  const composer = createStore<RoomComposer>(() => ({
    draft: "",
    quote: undefined,
    selectedTarget: roomThreadTarget(anchor.threadId),
    selectedTargets: [roomThreadTarget(anchor.threadId)],
    autoReview: false,
    sending: false,
    sendStatus: undefined,
  }));
  // A panel that remounts during a send shares the pending draft and its result.
  composer.subscribe(({ draft, quote }) => {
    if (draft || quote) roomComposers.set(key, composer);
    else if (roomComposers.get(key) === composer) roomComposers.delete(key);
  });
  return composer;
}

type RoomBubble = {
  id: string;
  time: number;
  source: string;
  text: string;
  kind: "sent" | "reply" | "progress";
  running?: boolean;
} & ({ origin: "inbox"; accountKey: string; n: number } | { origin: "thread" });

export function mergeRoomTimeline(
  account: { accountKey: string; label: string } | undefined,
  entries: readonly AssistantInboxEntry[],
  items: readonly AssistantRoomItem[],
): RoomBubble[] {
  const bubbles: RoomBubble[] = [];
  let time = Number.NEGATIVE_INFINITY;
  for (const entry of entries) {
    if (entry.observedAt !== undefined) time = entry.observedAt * 1000;
    if (
      !account ||
      !entry.text ||
      (entry.kind !== "sent" && entry.kind !== "reply" && entry.kind !== "progress")
    )
      continue;
    bubbles.push({
      id: `inbox:${account.accountKey}:${entry.n}`,
      time,
      source: account.label,
      text: entry.text,
      kind: entry.kind,
      origin: "inbox",
      accountKey: account.accountKey,
      n: entry.n,
    });
  }
  for (const item of items) {
    bubbles.push({
      id: `${item.messageId}:sent`,
      time: Date.parse(item.createdAt),
      source: item.threadTitle,
      text: item.text,
      kind: "sent",
      origin: "thread",
      running: item.running && !item.reply,
    });
    if (item.reply) {
      bubbles.push({
        id: `${item.messageId}:reply`,
        time: Date.parse(item.reply.createdAt),
        source: item.threadTitle,
        text: item.reply.text,
        kind: "reply",
        origin: "thread",
        running: item.running,
      });
    }
  }
  return bubbles.sort((left, right) => (left.time === right.time ? 0 : left.time - right.time));
}

export function roomParticipantState(
  items: readonly AssistantRoomItem[],
  threads: readonly {
    id: ThreadId;
    latestUserMessageAt: string | null;
    latestTurn: { turnId: string; state: string } | null;
    session: { status: string; activeTurnId: string | null } | null;
  }[],
  roots: readonly {
    status: string;
    deliveries: readonly { target: AssistantRoomStartInput["targets"][number] }[];
  }[] = [],
) {
  const participants = new Set(items.map((item) => item.threadId));
  for (const root of roots) {
    if (root.status !== "active") continue;
    for (const { target } of root.deliveries) {
      if (target.kind === "thread") participants.add(target.threadId);
    }
  }
  return JSON.stringify(
    threads
      .toSorted((left, right) => left.id.localeCompare(right.id))
      .map((thread) => {
        const { id, latestUserMessageAt, latestTurn, session } = thread;
        // A forward can arrive in a thread that is not yet in the room timeline.
        if (!participants.has(id)) return [id, latestUserMessageAt];
        return [
          id,
          latestUserMessageAt,
          latestTurn?.turnId,
          latestTurn?.state,
          session?.status,
          session?.activeTurnId,
        ];
      }),
  );
}

export function formatRoomInboxSend(text: string, quote: RoomQuote | undefined) {
  const body = quote ? `${text}\n\n[${quote.label}]\n${quote.text}` : text;
  // panelSend validates the UTF-8 size. Streaming decode drops a partial final character.
  const bytes = new Uint8Array(32_768);
  const { written } = new TextEncoder().encodeInto(body, bytes);
  return new TextDecoder().decode(bytes.subarray(0, written));
}

export function validRoomTargets(targets: readonly string[]) {
  return (
    targets.length >= 1 &&
    targets.length <= 3 &&
    new Set(targets).size === targets.length &&
    targets.filter((target) => target.startsWith("assistant:")).length <= 1
  );
}

export function roomSubmissionRequest(
  previous: { fingerprint: string; id: string } | undefined,
  fingerprint: string,
  makeId = randomUUID,
) {
  return previous?.fingerprint === fingerprint ? previous : { fingerprint, id: makeId() };
}

const roomReasons: Record<string, string> = {
  busy: "Target is busy",
  "target-unavailable": "Target unavailable",
  "runtime-mode-ineligible": "Approval required mode only",
  "provider-ineligible": "Codex threads only",
  "assistant-ineligible": "Assistant cannot review",
  "not-yet-supported": "Not yet supported",
  "too-many-assistants": "Choose at most one assistant",
  "login-required": "Sign in to the assistant account",
  "assistant-needs-input": "Assistant requested input",
  mixed: "Another message shared the assistant exchange",
  "generation-changed": "The assistant account session changed",
  "ledger-gap": "The assistant message history has a gap",
  "send-unknown": "Assistant delivery could not be confirmed",
  interrupted: "Interrupted",
  "provider-failed": "Provider failed",
  "ambiguous-turn": "Turn could not be identified",
  "approval.requested": "Approval requested",
  "user-input.requested": "Input requested",
  "turn-replaced": "Another message took over the thread",
  "unverified-start": "Turn could not be identified",
  "no-final-answer": "No final answer",
  "dispatch-rejected": "Target did not accept the message",
  "human-stop": "Stopped by you",
  expired: "Expired",
  "budget-exhausted": "Review budget reached",
  "initial-stopped": "First answer stopped",
  "no-other-answers": "No other answers to review",
  "invalid-reference": "Message contains an invalid reference",
  "anchor-unavailable": "This thread is unavailable",
  conflict: "This request was already sent with different content",
  "duplicate-target": "Each recipient can be chosen once",
  "quote-unavailable": "The quoted message is unavailable",
  "quote-provider-syntax":
    "The quoted reply contains text an agent could read as a command (a $skill or an @file), so it was not forwarded.",
  "runtime-mode-ceiling":
    "This device has limited permissions, so it can't do this. Pair it again with full access, or do it on the computer itself.",
};
export function roomReasonLabel(reason: string) {
  return roomReasons[reason] ?? reason;
}
