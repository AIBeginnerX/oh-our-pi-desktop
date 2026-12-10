import { ThreadId } from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AssistantInbox } from "../assistantInbox/AssistantInbox.ts";
import { THREAD_MESSAGE_BUSY_DETAIL } from "../orchestration/decider.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectionTurnRepository } from "../persistence/Services/ProjectionTurns.ts";
import { ProviderInstanceRegistry } from "../provider/Services/ProviderInstanceRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import { checkRoomTarget } from "./AssistantRoom.ts";
import { makeRoomRepository, type DeliveryRow, type RootRow } from "./RoomRepository.ts";

export const make = Effect.gen(function* () {
  const repo = yield* makeRoomRepository;
  const inbox = yield* AssistantInbox;
  const engine = yield* OrchestrationEngineService;
  const snapshots = yield* ProjectionSnapshotQuery;
  const turns = yield* ProjectionTurnRepository;
  const instances = yield* ProviderInstanceRegistry;
  const scope = yield* Scope.Scope;
  const reviewSkip = Effect.fnUntraced(function* (delivery: DeliveryRow) {
    if (delivery.target_kind !== "thread") return "assistant-ineligible";
    const shell = yield* snapshots.getThreadShellById(ThreadId.make(delivery.target_key));
    if (Option.isNone(shell) || shell.value.archivedAt !== null) return "target-unavailable";
    const thread = shell.value;
    if (thread.runtimeMode !== "approval-required") return "runtime-mode-ineligible";
    const instance = yield* instances.getInstance(
      thread.session?.providerInstanceId ?? thread.modelSelection.instanceId,
    );
    return instance?.driverKind === "codex" ? undefined : "provider-ineligible";
  });
  const reconcile = Effect.fnUntraced(function* (root: RootRow, delivery: DeliveryRow) {
    if (
      delivery.status !== "pending" &&
      delivery.status !== "reserved" &&
      delivery.status !== "sent"
    )
      return;
    if (delivery.target_kind === "assistant") {
      if (delivery.phase !== "initial")
        return yield* repo.stopDelivery(delivery.id, "assistant-ineligible");
      const anchor = yield* snapshots.getThreadShellById(root.anchor_thread_id);
      if (
        Option.isNone(anchor) ||
        anchor.value.projectId !== root.project_id ||
        anchor.value.archivedAt !== null
      )
        return yield* repo.finishAssistant(delivery.id, { reason: "target-unavailable" });
      if (delivery.status === "pending" && !(yield* repo.reserve(delivery)))
        return yield* repo.stopIfOverBudget(delivery);
      if (delivery.status !== "sent") {
        const result = yield* inbox
          .sendRoom({
            id: delivery.id,
            accountKey: delivery.target_key,
            threadId: root.anchor_thread_id,
            text: delivery.payload,
            canSend: repo.canSend(delivery),
          })
          .pipe(
            Effect.catchTag("AssistantInboxError", (error) =>
              error.code === "exchange_closed"
                ? Effect.void
                : repo
                    .stopDelivery(
                      delivery.id,
                      error.code === "account_busy"
                        ? "busy"
                        : error.code === "login_required" || error.code === "relogin_required"
                          ? "login-required"
                          : error.code === "account_not_found"
                            ? "target-unavailable"
                            : "dispatch-rejected",
                    )
                    .pipe(Effect.as(undefined)),
            ),
          );
        if (!result) return;
        yield* repo.markSent(delivery.id);
      }
      yield* inbox.settleRoom(delivery.id, delivery.target_key, (outcome) =>
        repo.finishAssistant(delivery.id, outcome),
      );
      return;
    }
    const threadId = ThreadId.make(delivery.target_key);
    if (delivery.status !== "pending") {
      const sequence = yield* repo.accepted(delivery);
      const receipt = yield* repo.receipt(delivery);
      if (sequence !== undefined || receipt === "accepted" || delivery.status === "sent") {
        yield* repo.markSent(delivery.id);
        if (sequence !== undefined) {
          const reason = yield* repo.blocker(delivery, sequence);
          if (reason) yield* repo.stopDelivery(delivery.id, reason);
        }
        return;
      }
      if (receipt !== undefined) return yield* repo.stopDelivery(delivery.id, "dispatch-rejected");
    }

    const [anchor, shell, detail] = yield* Effect.all([
      snapshots.getThreadShellById(root.anchor_thread_id),
      snapshots.getThreadShellById(threadId),
      snapshots.getThreadDetailSnapshot(threadId, { turnLimit: 1 }),
    ]);
    if (
      Option.isNone(anchor) ||
      anchor.value.projectId !== root.project_id ||
      Option.isNone(shell) ||
      shell.value.projectId !== root.project_id ||
      shell.value.archivedAt !== null ||
      Option.isNone(detail) ||
      detail.value.thread.archivedAt !== null ||
      detail.value.thread.deletedAt !== null ||
      detail.value.thread.projectId !== root.project_id
    )
      return yield* repo.stopDelivery(delivery.id, "target-unavailable");

    if (delivery.phase === "review") {
      const skip = yield* reviewSkip(delivery);
      if (skip) return yield* repo.stopDelivery(delivery.id, skip);
    }
    const thread = detail.value.thread;
    const readiness = yield* checkRoomTarget(thread, shell.value).pipe(
      Effect.provideService(ProjectionTurnRepository, turns),
    );
    if (readiness !== "ready") return yield* repo.stopDelivery(delivery.id, readiness);
    if (delivery.status === "pending" && !(yield* repo.reserve(delivery)))
      return yield* repo.stopIfOverBudget(delivery);
    if (!(yield* repo.canSend(delivery))) return;

    const result = yield* engine
      .dispatch({
        type: "thread.turn.start",
        commandId: delivery.command_id,
        threadId,
        message: {
          messageId: delivery.message_id,
          role: "user",
          text: delivery.payload,
          attachments: [],
        },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        createdAt: DateTime.formatIso(yield* DateTime.now),
      })
      .pipe(Effect.result);
    if (result._tag === "Success" || (yield* repo.accepted(delivery)) !== undefined)
      yield* repo.markSent(delivery.id);
    else if (
      result.failure._tag === "OrchestrationCommandInvariantError" ||
      result.failure._tag === "OrchestrationCommandPreviouslyRejectedError"
    )
      yield* repo.stopDelivery(
        delivery.id,
        result.failure.detail.endsWith(THREAD_MESSAGE_BUSY_DETAIL) ? "busy" : "dispatch-rejected",
      );
    // An ambiguous write keeps the original reservation and IDs for reconciliation.
  });

  let timer: { at: number; fiber: Fiber.Fiber<void> } | undefined;
  const run = Effect.gen(function* () {
    const roots = yield* repo.active;
    if (!roots.length) return;
    const now = yield* Clock.currentTimeMillis;
    if (roots.some((root) => root.expires_at <= now)) yield* repo.expire(now);
    for (const root of roots) {
      if (root.expires_at <= now) continue;
      for (const delivery of yield* repo.deliveries(root.id)) yield* reconcile(root, delivery);
      const rows = yield* repo.deliveries(root.id);
      if (rows.some((row) => row.status !== "answered" && row.status !== "stopped")) continue;
      const skipped = new Map<string, string>();
      if (root.phase === "initial" && root.auto_review) {
        for (const row of rows) {
          const reason = yield* reviewSkip(row);
          if (reason) skipped.set(row.id, reason);
        }
      }
      if (yield* repo.advance(root.id, skipped)) yield* sweep;
    }
  });
  const worker = yield* makeDrainableWorker(() =>
    run.pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          // A failed read keeps the current timer instead of dropping the expiry.
          const active = yield* repo.active.pipe(Effect.option);
          if (Option.isNone(active)) return;
          const [next] = active.value;
          if (timer?.at === next?.expires_at) return;
          if (timer) yield* Fiber.interrupt(timer.fiber);
          timer = undefined;
          if (next) {
            const now = yield* Clock.currentTimeMillis;
            const fiber = yield* Effect.sleep(Math.max(0, next.expires_at - now)).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  timer = undefined;
                }),
              ),
              Effect.andThen(Effect.suspend(() => sweep)),
              Effect.interruptible,
              Effect.forkIn(scope),
            );
            timer = { at: next.expires_at, fiber };
          }
        }),
      ),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        () => Effect.logWarning("Assistant room reconciliation failed"),
      ),
    ),
  );
  const sweep: Effect.Effect<void> = worker.enqueue(undefined);
  const start = Effect.fnUntraced(function* () {
    const events = yield* engine.subscribeDomainEvents;
    const changes = yield* inbox.subscribeChanges;
    yield* forkParked(
      Stream.runForEach(changes, (exchange) => (exchange.room_delivery_id ? sweep : Effect.void)),
    );
    yield* forkParked(
      Stream.runForEach(events, (event) =>
        event.type === "thread.turn-start-requested" ||
        event.type === "thread.turn-interrupt-requested" ||
        event.type === "thread.session-stop-requested" ||
        event.type === "thread.archived" ||
        event.type === "thread.deleted" ||
        event.type === "thread.session-set" ||
        (event.type === "thread.activity-appended" &&
          [
            "approval.requested",
            "user-input.requested",
            "provider.turn.start.failed",
            "runtime.error",
          ].includes(event.payload.activity.kind))
          ? sweep
          : Effect.void,
      ),
    );
    yield* forkParked(sweep);
  });
  return { start, sweep, drain: worker.drain, complete: repo.complete };
});

export class RoomReactor extends Context.Service<RoomReactor, Effect.Success<typeof make>>()(
  "t3/assistantRoom/RoomReactor",
) {}
export const layer = Layer.effect(RoomReactor, make);
