import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { AssistantInbox } from "../../../assistantInbox/AssistantInbox.ts";
import { InboxError } from "../../../assistantInbox/Connector.ts";
import { startedByExternalText } from "../../../assistantInbox/externalTurn.ts";
import { ASSISTANT_WAKE_MESSAGE_PREFIX } from "../../../assistantInbox/wakeIdentity.ts";
import { isThreadRunning } from "../../../orchestration/decider.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectionTurnRepository } from "../../../persistence/Services/ProjectionTurns.ts";
import { T3_CODE_TOOL_TIMEOUT_MS } from "../../../provider/Layers/ClaudeAdapter.ts";
import { requireMcpCapability } from "../../McpInvocationContext.ts";
import { isCrewMember } from "../threads/readThreadMessages.ts";
import { AssistantInboxToolkit, AssistantInboxToolRejected } from "./tools.ts";

const reject = (message: string) => new AssistantInboxToolRejected({ message });
const isInboxError = Schema.is(InboxError);
const operationFailed = (error: unknown) => {
  if (!isInboxError(error) || !/^[a-z][a-z0-9_]{0,39}$/.test(error.code)) {
    return reject("Assistant inbox operation failed.");
  }
  const message = `Assistant inbox operation failed: ${error.code}.`;
  if (error.code === "account_busy") {
    return reject(
      message +
        " Another errand on this account is still open. Check or cancel it first. Use assistant_accounts to find your open errand.",
    );
  }
  return reject(message);
};
const caller = requireMcpCapability("threads");
const maxWaitSeconds = Math.min(45, Math.floor((T3_CODE_TOOL_TIMEOUT_MS - 1) / 1000));

export const AssistantInboxToolkitHandlersLive = AssistantInboxToolkit.toLayer(
  Effect.gen(function* () {
    const inbox = yield* AssistantInbox;
    const snapshots = yield* ProjectionSnapshotQuery;
    const turns = yield* ProjectionTurnRepository;

    return AssistantInboxToolkit.of({
      assistant_accounts: () =>
        Effect.gen(function* () {
          const { threadId } = yield* caller;
          const accounts = yield* inbox.listAccounts().pipe(Effect.mapError(operationFailed));
          const exchanges = yield* inbox.repository.loadActiveExchanges.pipe(
            Effect.mapError(operationFailed),
          );
          const owned = new Map(
            exchanges
              .filter((exchange) => exchange.thread_id === threadId)
              .map((exchange) => [exchange.account_key, exchange]),
          );
          return {
            accounts: accounts.map(
              ({ accountKey, label, connectorLabel, loggedIn, isDefault, autoWake }) => {
                const current = owned.get(accountKey);
                return {
                  accountKey,
                  label,
                  connectorLabel,
                  loggedIn,
                  isDefault,
                  autoWake,
                  ...(current
                    ? { exchange: { exchangeId: current.id, status: current.status } }
                    : {}),
                };
              },
            ),
          };
        }),
      assistant_send: (input) =>
        Effect.gen(function* () {
          const { threadId } = yield* caller;
          const shell = yield* snapshots
            .getThreadShellById(threadId)
            .pipe(Effect.mapError(operationFailed));
          if (Option.isNone(shell) || shell.value.archivedAt !== null)
            return yield* reject("The calling thread is unavailable.");
          const thread = shell.value;
          if (isCrewMember(thread))
            return yield* reject("Crew member and task threads cannot delegate errands.");
          const turnId = thread.session?.activeTurnId ?? thread.latestTurn?.turnId;
          if (turnId == null || !isThreadRunning(thread))
            return yield* reject("This tool requires an active calling turn.");
          const origin = yield* turns
            .getByTurnId({ threadId, turnId })
            .pipe(Effect.mapError(operationFailed));
          if (Option.isNone(origin) || origin.value.pendingMessageId == null)
            return yield* reject("Could not verify the calling turn.");
          if (startedByExternalText(origin.value.pendingMessageId))
            return yield* reject(
              "A turn started by an assistant room message or assistant reply cannot delegate a new errand.",
            );
          return yield* inbox
            .send({
              threadId,
              text: input.text,
              ...(input.account === undefined ? {} : { account: input.account }),
            })
            .pipe(Effect.mapError(operationFailed));
        }),
      assistant_check: (input) =>
        Effect.gen(function* () {
          const { threadId } = yield* caller;
          // A person approved (or the server chose to wake for) one reply of one exchange. That
          // turn reads up to it and never waits for newer text; a turn that cannot be identified,
          // or one that is not a wake-up, reads as before.
          const shell = yield* snapshots
            .getThreadShellById(threadId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          const turnId = Option.isSome(shell)
            ? (shell.value.session?.activeTurnId ?? shell.value.latestTurn?.turnId)
            : undefined;
          const origin =
            turnId == null
              ? Option.none()
              : yield* turns
                  .getByTurnId({ threadId, turnId })
                  .pipe(Effect.orElseSucceed(() => Option.none()));
          const wakeMessageId = Option.isSome(origin) ? origin.value.pendingMessageId : null;
          let replyCap: number | undefined;
          if (wakeMessageId?.startsWith(ASSISTANT_WAKE_MESSAGE_PREFIX)) {
            const exchange = yield* inbox.repository
              .load(input.exchangeId)
              .pipe(Effect.mapError(operationFailed));
            if (
              exchange === undefined ||
              exchange.thread_id !== threadId ||
              exchange.wake_message_id !== wakeMessageId
            ) {
              return yield* reject(
                "This turn was started for one assistant reply. It can only check that errand.",
              );
            }
            replyCap = exchange.wake_reply_n;
          }
          return yield* inbox
            .check({
              exchangeId: input.exchangeId,
              ...(input.afterN === undefined ? {} : { afterN: input.afterN }),
              threadId,
              waitSeconds:
                replyCap === undefined
                  ? Math.min(maxWaitSeconds, Math.max(0, input.waitSeconds ?? 0))
                  : 0,
              ...(replyCap === undefined ? {} : { replyCap }),
            })
            .pipe(Effect.mapError(operationFailed));
        }),
      assistant_cancel: (input) =>
        Effect.gen(function* () {
          const { threadId } = yield* caller;
          return yield* inbox.cancel({ ...input, threadId }).pipe(Effect.mapError(operationFailed));
        }),
    });
  }),
);
