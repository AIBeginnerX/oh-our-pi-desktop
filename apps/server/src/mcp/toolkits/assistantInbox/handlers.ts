import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { AssistantInbox } from "../../../assistantInbox/AssistantInbox.ts";
import { ASSISTANT_WAKE_MESSAGE_PREFIX } from "../../../assistantInbox/wakeIdentity.ts";
import { isThreadRunning } from "../../../orchestration/decider.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectionTurnRepository } from "../../../persistence/Services/ProjectionTurns.ts";
import { T3_CODE_TOOL_TIMEOUT_MS } from "../../../provider/Layers/ClaudeAdapter.ts";
import { requireMcpCapability } from "../../McpInvocationContext.ts";
import { isCrewMember } from "../threads/readThreadMessages.ts";
import { AssistantInboxToolkit, AssistantInboxToolRejected } from "./tools.ts";

const reject = (message: string) => new AssistantInboxToolRejected({ message });
const unavailable = () => reject("Assistant inbox operation failed.");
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
          const accounts = yield* inbox.listAccounts().pipe(Effect.mapError(unavailable));
          const exchanges = yield* inbox.repository.loadActiveExchanges.pipe(
            Effect.mapError(unavailable),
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
            .pipe(Effect.mapError(unavailable));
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
            .pipe(Effect.mapError(unavailable));
          if (Option.isNone(origin) || origin.value.pendingMessageId == null)
            return yield* reject("Could not verify the calling turn.");
          if (origin.value.pendingMessageId.startsWith(ASSISTANT_WAKE_MESSAGE_PREFIX))
            return yield* reject("An assistant wake-up turn cannot delegate a new errand.");
          return yield* inbox
            .send({
              threadId,
              text: input.text,
              ...(input.account === undefined ? {} : { account: input.account }),
            })
            .pipe(Effect.mapError(unavailable));
        }),
      assistant_check: (input) =>
        Effect.gen(function* () {
          const { threadId } = yield* caller;
          return yield* inbox
            .check({
              exchangeId: input.exchangeId,
              ...(input.afterN === undefined ? {} : { afterN: input.afterN }),
              threadId,
              waitSeconds: Math.min(maxWaitSeconds, Math.max(0, input.waitSeconds ?? 0)),
            })
            .pipe(Effect.mapError(unavailable));
        }),
      assistant_answer: (input) =>
        Effect.gen(function* () {
          const { threadId } = yield* caller;
          return yield* inbox.answer({ ...input, threadId }).pipe(Effect.mapError(unavailable));
        }),
      assistant_cancel: (input) =>
        Effect.gen(function* () {
          const { threadId } = yield* caller;
          return yield* inbox.cancel({ ...input, threadId }).pipe(Effect.mapError(unavailable));
        }),
    });
  }),
);
