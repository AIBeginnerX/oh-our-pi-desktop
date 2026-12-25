import {
  CommandId,
  MessageId,
  ThreadId,
  type OrchestrationEvent,
  type RuntimeMode,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { isCrewMember } from "../mcp/toolkits/threads/readThreadMessages.ts";
import {
  hasQueuedTurnStartForThread,
  isThreadRunning,
  openRequests,
  THREAD_MESSAGE_BUSY_DETAIL,
} from "../orchestration/decider.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { OrchestrationCommandReceiptRepository } from "../persistence/Services/OrchestrationCommandReceipts.ts";
import { ProjectionTurnRepository } from "../persistence/Services/ProjectionTurns.ts";
import { ThreadProposals } from "../persistence/ThreadProposals.ts";
import { enforcesRuntimeMode } from "../provider/runtimeModeEnforcement.ts";
import { ProviderInstanceRegistry } from "../provider/Services/ProviderInstanceRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import { AssistantInbox } from "./AssistantInbox.ts";
import { isActive, type Exchange } from "./Repository.ts";
import {
  approvedWakeCommandId,
  ASSISTANT_WAKE_COMMAND_PREFIX,
  ASSISTANT_WAKE_MESSAGE_PREFIX,
  wakePrompt,
} from "./wakeIdentity.ts";

const wakeCommandId = (messageId: string) =>
  CommandId.make(ASSISTANT_WAKE_COMMAND_PREFIX + messageId);

export const AUTO_WAKE_RUNTIME_MODE: RuntimeMode = "approval-required";

const idleActivity = new Set([
  "approval.resolved",
  "user-input.resolved",
  "provider.approval.respond.failed",
  "provider.user-input.respond.failed",
  "runtime.error",
]);

export const make = Effect.gen(function* () {
  const inbox = yield* AssistantInbox;
  const engine = yield* OrchestrationEngineService;
  const snapshots = yield* ProjectionSnapshotQuery;
  const turns = yield* ProjectionTurnRepository;
  const receipts = yield* OrchestrationCommandReceiptRepository;
  const proposals = yield* ThreadProposals;
  const instances = yield* ProviderInstanceRegistry;
  const repo = inbox.repository;
  const blocked = new Set<string>();

  const offerCard = Effect.fnUntraced(function* (exchange: Exchange) {
    const open = yield* proposals.openAssistant(exchange.id);
    const accountLabel = Option.isSome(open)
      ? open.value.submittedByLabel
      : yield* inbox.accountLabel(exchange.account_key);
    yield* proposals.offerAssistant({
      threadId: ThreadId.make(exchange.thread_id),
      exchangeId: exchange.id,
      accountKey: exchange.account_key,
      replyN: exchange.last_reply_n,
      accountLabel,
    });
  });

  const review = Effect.fnUntraced(function* (exchange: Exchange, idleSignal: boolean) {
    if (exchange.room_delivery_id) return;
    const threadId = ThreadId.make(exchange.thread_id);
    const shell = yield* snapshots.getThreadShellById(threadId);
    const lifecycle = yield* repo.wakeLifecycle(exchange);
    if (
      Option.isNone(shell) ||
      shell.value.archivedAt !== null ||
      lifecycle.has("thread.archived") ||
      lifecycle.has("thread.deleted")
    ) {
      blocked.delete(exchange.id);
      yield* repo.markOrphaned(exchange.id);
      yield* proposals.withdrawAssistant(exchange.id);
      return;
    }

    const unread = exchange.last_reply_n > Math.max(exchange.delivered_n, exchange.woken_n);
    const barred =
      isCrewMember(shell.value) ||
      lifecycle.has("thread.session-stop-requested") ||
      lifecycle.has("thread.turn-interrupt-requested");
    // A thread card exists only for a final reply nobody has read or settled yet.
    const cardable = exchange.status === "replied" && unread && !barred;
    if (!cardable) yield* proposals.withdrawAssistant(exchange.id);
    if ((exchange.status !== "replied" && exchange.status !== "needs_input") || !unread || barred)
      return;
    const instance = yield* instances.getInstance(shell.value.modelSelection.instanceId);
    // An unknown instance cannot be shown to enforce the mode, so it is not woken either.
    const automatic =
      inbox.autoWakeEnabled(exchange.account_key) &&
      shell.value.runtimeMode === AUTO_WAKE_RUNTIME_MODE &&
      instance !== undefined &&
      enforcesRuntimeMode(instance.driverKind);
    if (!automatic && !cardable) return;

    let { wake_message_id: messageId, wake_reply_n: replyN, woken_n: wokenN } = exchange;
    if (messageId !== null && replyN > wokenN) {
      const commandId = wakeCommandId(messageId);
      // The accepted turn-start event outlives prunable command receipts.
      const receipt = yield* receipts.getByCommandId({ commandId });
      if (
        (Option.isSome(receipt) &&
          receipt.value.aggregateKind === "thread" &&
          receipt.value.aggregateId === threadId &&
          receipt.value.status === "accepted") ||
        (yield* repo.wakeWasAccepted(threadId, commandId)) ||
        (yield* repo.wakeWasAccepted(threadId, approvedWakeCommandId(messageId)))
      ) {
        yield* repo.markWoken(exchange.id, messageId);
        wokenN = replyN;
        if (exchange.last_reply_n <= wokenN) return;
      } else if (Option.isSome(receipt)) {
        if (
          receipt.value.aggregateKind !== "thread" ||
          receipt.value.aggregateId !== threadId ||
          !receipt.value.error?.endsWith(THREAD_MESSAGE_BUSY_DETAIL)
        )
          return;
        yield* repo.clearBusyWakeAttempt(exchange.id, messageId);
        messageId = null;
      }
    }

    if (idleSignal) blocked.delete(exchange.id);
    // Reply text is external. Only a thread that asks for approval per tool may be woken by it,
    // and only when the account allows it. Otherwise the reply stays in the inbox, and the thread
    // gets a card: a person who approves it starts the same wake-up. No attempt is recorded here.
    if (!automatic) {
      // An earlier attempt still unsettled (an ambiguous dispatch) is settled first.
      if (exchange.error === null && (messageId === null || replyN <= wokenN)) {
        yield* offerCard(exchange);
      }
      return;
    }
    // The automatic wake-up replaces any card, and runs only after the card is withdrawn, so a
    // reply is never both approved on a card and woken on its own.
    yield* proposals.withdrawAssistant(exchange.id);
    if (
      blocked.has(exchange.id) ||
      shell.value.hasPendingApprovals ||
      shell.value.hasPendingUserInput ||
      isThreadRunning(shell.value)
    )
      return;

    const detail = yield* snapshots.getThreadDetailSnapshot(threadId, { turnLimit: 1 });
    const pending = yield* turns.getPendingTurnStartByThreadId({ threadId });
    if (
      Option.isNone(detail) ||
      detail.value.thread.deletedAt !== null ||
      detail.value.thread.archivedAt !== null
    ) {
      yield* repo.markOrphaned(exchange.id);
      yield* proposals.withdrawAssistant(exchange.id);
      return;
    }
    const thread = detail.value.thread;
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    if (
      isThreadRunning(thread) ||
      openRequests(thread).size > 0 ||
      Option.isSome(pending) ||
      hasQueuedTurnStartForThread(thread, createdAt)
    )
      return;

    if (messageId === null || replyN <= wokenN) {
      const attempt = exchange.wake_attempt + 1;
      messageId = ASSISTANT_WAKE_MESSAGE_PREFIX + exchange.id + ":" + attempt;
      replyN = exchange.last_reply_n;
      if (!(yield* repo.recordWakeAttempt(exchange.id, attempt, messageId, replyN))) return;
    }
    const commandId = wakeCommandId(messageId);
    const result = yield* engine
      .dispatch({
        type: "thread.turn.start",
        commandId,
        threadId,
        message: {
          messageId: MessageId.make(messageId),
          role: "user",
          text: wakePrompt(exchange.id),
          attachments: [],
        },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        createdAt,
      })
      .pipe(Effect.result);
    if (result._tag === "Success" || (yield* repo.wakeWasAccepted(threadId, commandId))) {
      yield* repo.markWoken(exchange.id, messageId);
    } else if (
      (result.failure._tag === "OrchestrationCommandInvariantError" &&
        result.failure.detail === THREAD_MESSAGE_BUSY_DETAIL) ||
      (result.failure._tag === "OrchestrationCommandPreviouslyRejectedError" &&
        result.failure.detail.endsWith(THREAD_MESSAGE_BUSY_DETAIL))
    ) {
      blocked.add(exchange.id);
      yield* repo.clearBusyWakeAttempt(exchange.id, messageId);
    }
    // An ambiguous failure keeps the same persisted ID for the next reconciliation.
  });

  const warn = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        () => Effect.logWarning("Assistant inbox wake reconciliation failed"),
      ),
    );
  const worker = yield* makeDrainableWorker(
    ({ threadId, idleSignal }: { threadId?: string; idleSignal: boolean }) =>
      warn(
        Effect.gen(function* () {
          const exchanges = yield* repo.loadActiveExchanges;
          for (const exchange of exchanges) {
            if (threadId === undefined || exchange.thread_id === threadId)
              yield* warn(review(exchange, idleSignal));
          }
        }),
      ),
  );

  const processEvent = (event: OrchestrationEvent) => {
    switch (event.type) {
      case "thread.session-set":
        if (
          event.payload.session.status === "running" ||
          event.payload.session.status === "starting"
        )
          return Effect.void;
        break;
      case "thread.activity-appended":
        if (!idleActivity.has(event.payload.activity.kind)) return Effect.void;
        break;
      case "thread.turn-diff-completed":
      case "thread.session-stop-requested":
      case "thread.turn-interrupt-requested":
      case "thread.archived":
      case "thread.deleted":
      case "thread.unarchived":
        break;
      default:
        return Effect.void;
    }
    return worker.enqueue({ threadId: event.payload.threadId, idleSignal: true });
  };
  const processChange = (exchange: Exchange) => {
    if (exchange.room_delivery_id) return Effect.void;
    if (
      exchange.status === "done" ||
      exchange.status === "failed" ||
      exchange.status === "orphaned" ||
      exchange.status === "cancelled"
    ) {
      return Effect.sync(() => {
        blocked.delete(exchange.id);
      }).pipe(Effect.andThen(warn(proposals.withdrawAssistant(exchange.id))));
    }
    return worker.enqueue({ threadId: exchange.thread_id, idleSignal: false });
  };
  /**
   * A card whose exchange ended while the server was down has nothing left to approve: the review
   * above only visits active exchanges.
   */
  const reconcileCards = warn(
    Effect.gen(function* () {
      for (const card of yield* proposals.listOpenAssistant) {
        if (card.status !== "pending" || card.exchangeId === null) continue;
        const exchange = yield* repo.load(card.exchangeId);
        if (exchange === undefined || !isActive(exchange.status)) {
          yield* proposals.withdrawAssistant(card.exchangeId);
        }
      }
    }),
  );
  const sweep = worker.enqueue({ idleSignal: true });
  const start = Effect.fn("AssistantInboxWakeReactor.start")(function* () {
    if (!inbox.enabled) return;
    const domainEvents = yield* engine.subscribeDomainEvents;
    const changes = yield* inbox.subscribeChanges;
    yield* forkParked(Stream.runForEach(domainEvents, processEvent));
    yield* forkParked(Stream.runForEach(changes, processChange));
    yield* reconcileCards;
    yield* forkParked(sweep);
  });
  return { start, drain: worker.drain, sweep, reconcileCards, processEvent, processChange };
});

export class AssistantInboxWakeReactor extends Context.Service<
  AssistantInboxWakeReactor,
  Effect.Success<typeof make>
>()("t3/assistantInbox/WakeReactor/AssistantInboxWakeReactor") {}

export const layer = Layer.effect(AssistantInboxWakeReactor, make);
