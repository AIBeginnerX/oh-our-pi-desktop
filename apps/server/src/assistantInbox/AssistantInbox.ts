import * as NodeCrypto from "node:crypto";
import {
  ASSISTANT_ROOM_QUOTE_LABEL_LIMIT,
  ASSISTANT_ROOM_QUOTE_TEXT_LIMIT,
  type AssistantInboxAnswerInput,
  type AssistantInboxCard,
  type AssistantInboxEntry,
  type AssistantInboxLoginFinishInput,
  type AssistantInboxLoginStartInput,
  type AssistantInboxSubscribeInput,
  type AssistantInboxUpdate,
  type AssistantRoomQuoteReference,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { SqlError } from "effect/unstable/sql/SqlError";

import {
  type Connector,
  type InboxError,
  type Request,
  type Runner,
  inboxError,
  negotiate,
  processRunner,
  readRegistry,
} from "./Connector.ts";
import {
  applyLedger,
  Head,
  isReply,
  LedgerEntry,
  openCardNumbers,
  Page,
  SendResult,
  Sequence,
} from "./Ledger.ts";
import { type Exchange, isActive, makeRepository } from "./Repository.ts";

const AccountId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,31}$/));
const Account = Schema.Struct({
  // eslint-disable-next-line no-control-regex -- Account keys exclude control characters.
  id: Schema.String.check(Schema.isPattern(/^[^:\u0000-\u001f\u007f]+$/)),
  label: Schema.String,
  generation: Sequence,
  loggedIn: Schema.Boolean,
});
const AccountList = Schema.Struct({
  accounts: Schema.Array(Account),
  defaultAccount: Schema.NullOr(Schema.String),
});
const AccountStatus = Schema.Struct({
  head: Sequence,
  loggedIn: Schema.Boolean,
  pending: Schema.NullOr(Schema.Literals(["phone", "kakao"])),
});
const LoginStart = Schema.Union([
  Schema.Struct({ pending: Schema.Literal(true) }),
  Schema.Struct({ url: Schema.String }),
]);
const View = Schema.Struct({ head: Sequence, cards: Schema.Array(LedgerEntry) });

const blockingErrors = new Set([
  "login_required",
  "relogin_required",
  "forbidden",
  "unsupported_version",
  "account_not_found",
]);
const pageSize = 64;
const replayPages = 8;
const maxOpenCards = 8;
const responseBytes = 256 * 1024;
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isAccountId = Schema.is(AccountId);
const isSequence = Schema.is(Sequence);
const jsonSize = (value: unknown) => Buffer.byteLength(encodeJson(value)) + 1;

const panelPageSize = 120;
const panelCardBytes = responseBytes / 4;

const panelExchange = (exchange: Exchange) => ({
  exchangeId: exchange.id,
  threadId: exchange.thread_id,
  status: exchange.status,
});

const panelCard = (row: LedgerEntry): AssistantInboxCard => ({
  n: row.n,
  kind: row.card_kind ?? "unknown",
  ...(row.text === undefined ? {} : { text: row.text }),
  options: row.options ?? [],
  multiple: row.multiple ?? false,
});

interface Panel {
  subscribers: number;
  view?: typeof View.Type;
  error?: string;
  revision: number;
}

interface Access {
  readonly threadId: string;
  readonly exchangeId: string;
}

interface CheckResult {
  readonly status: Exchange["status"];
  readonly replies: ReadonlyArray<LedgerEntry>;
  readonly cards: ReadonlyArray<LedgerEntry>;
  readonly more: boolean;
  readonly accountError?: string;
  readonly nextAfter?: number;
}

function splitKey(key: string) {
  const colon = key.indexOf(":");
  return { connectorId: key.slice(0, colon), account: key.slice(colon + 1) };
}

const settledMixed = (exchange: Exchange) =>
  exchange.status === "mixed" &&
  exchange.quiet === 1 &&
  exchange.has_reply === 1 &&
  openCardNumbers(exchange).length === 0;

export type RoomExchangeOutcome =
  | { reason: string }
  | { text: string; generation: number; replyN: number };

const roomReason = (error: string | null) => {
  switch (error) {
    case "assistant_needs_input":
      return "assistant-needs-input";
    case "connector_generation_changed":
      return "generation-changed";
    case "connector_ledger_gap":
      return "ledger-gap";
    case "login_required":
    case "relogin_required":
      return "login-required";
    case "send_interrupted":
      return "send-unknown";
    case "room_send_failed":
      return "dispatch-rejected";
    default:
      return undefined;
  }
};

export const make = Effect.fnUntraced(function* (
  connectors: ReadonlyArray<Connector>,
  rawRunner: Runner,
) {
  const repo = yield* makeRepository;
  const scope = yield* Effect.scope;
  const events = yield* PubSub.sliding<Exchange>(256);
  yield* Scope.addFinalizer(scope, PubSub.shutdown(events));
  const global = yield* Semaphore.make(4);
  const run = negotiate((connector, request) => global.withPermit(rawRunner(connector, request)));
  const byId = new Map(connectors.map((connector) => [connector.id, connector]));
  const locks = new Map<string, { semaphore: Semaphore.Semaphore; users: number }>();
  const paused = new Map<string, string>();
  const workers = new Map<string, object>();
  const panels = new Map<string, Panel>();
  const panelTicks = yield* PubSub.sliding<string>(256);
  yield* Scope.addFinalizer(scope, PubSub.shutdown(panelTicks));

  const serial = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        let lock = locks.get(key);
        if (!lock) {
          lock = { semaphore: Semaphore.makeUnsafe(1), users: 0 };
          locks.set(key, lock);
        }
        lock.users++;
        return lock;
      }),
      (lock) => lock.semaphore.withPermit(effect),
      (lock) =>
        Effect.sync(() => {
          if (--lock.users === 0) locks.delete(key);
        }),
    );

  const call = <A>(connector: Connector, request: Request, schema: Schema.Decoder<A>) =>
    run(connector, request).pipe(
      Effect.flatMap((value) => Schema.decodeUnknownEffect(schema)(value)),
      Effect.mapError((error) =>
        error._tag === "SchemaError" ? inboxError("connector_payload", true, true) : error,
      ),
    );

  const read = Effect.fnUntraced(function* (
    connector: Connector,
    account: string,
    after: number,
    limit = pageSize,
  ) {
    const page = yield* call(connector, { command: "read", account, after, limit }, Page);
    if (
      page.entries.length > limit ||
      page.entries.some((row, index) => row.n !== after + index + 1 || row.n > page.head) ||
      (page.entries.at(-1)?.n ?? after) < page.head !== page.more ||
      (page.more && page.entries.length === 0)
    ) {
      return yield* inboxError("connector_ledger_gap", true, true);
    }
    return page;
  });

  const publish = (exchange: Exchange | undefined) =>
    exchange ? PubSub.publish(events, exchange).pipe(Effect.asVoid) : Effect.void;

  const setError = Effect.fnUntraced(function* (exchange: Exchange, code: string) {
    if (exchange.room_delivery_id && roomReason(exchange.error)) return;
    if (exchange.error !== code) yield* publish(yield* repo.update({ ...exchange, error: code }));
  });

  const poll = Effect.fnUntraced(function* (exchange: Exchange, knownHead?: number) {
    if (
      exchange.room_delivery_id &&
      (exchange.status === "send_unknown" ||
        exchange.status === "mixed" ||
        exchange.status === "needs_input" ||
        roomReason(exchange.error))
    )
      return;
    if (exchange.status === "send_unknown" && exchange.base_n === null) {
      yield* repo.update({
        ...exchange,
        status: "failed",
        error: "send_interrupted",
      });
      return;
    }
    const { connectorId, account } = splitKey(exchange.account_key);
    const connector = byId.get(connectorId);
    if (!connector) return yield* inboxError("connector_unavailable");
    if (exchange.room_delivery_id) {
      const listing = yield* call(connector, { command: "accounts", account }, AccountList);
      const current = listing.accounts.find(({ id }) => id === account);
      if (current && current.generation !== exchange.generation)
        return yield* inboxError("connector_generation_changed");
      if (!current?.loggedIn) return yield* inboxError("login_required");
    }
    const head = knownHead ?? (yield* call(connector, { command: "poll", account }, Head)).head;
    const cursor = yield* repo.cursor(exchange.account_key);
    let consumed = Math.max(cursor?.consumed_n ?? 0, exchange.base_n ?? 0);
    if (consumed > head) return yield* inboxError("connector_ledger_gap", true, true);

    const own = yield* repo.ownSends(exchange.id);
    let current = exchange;
    while (consumed < head && isActive(current.status)) {
      const page = yield* read(connector, account, consumed);
      const entries = page.entries.filter((row) => row.n <= head);
      const last = entries.at(-1);
      if (!last) return yield* inboxError("connector_ledger_gap", true, true);
      current = applyLedger(current, entries, own);
      consumed = last.n;
      if (current.room_delivery_id && (current.status === "mixed" || roomReason(current.error)))
        break;
    }
    if (current.sent_n === null) {
      // Only settle after reading through the head. A later page could contain the send.
      if (current.status === "send_unknown")
        current = { ...current, status: "failed", error: current.error ?? "send_interrupted" };
      else if (settledMixed(current)) current = { ...current, status: "done", error: null };
    }
    if (
      !current.room_delivery_id &&
      current.status === "replied" &&
      current.delivered_n >= current.last_reply_n
    ) {
      current = { ...current, status: "done" };
    }
    if (consumed > (cursor?.consumed_n ?? 0)) {
      yield* repo.transaction(
        Effect.gen(function* () {
          const saved = yield* repo.update(current);
          if (saved) yield* repo.advance(exchange.account_key, exchange.generation, consumed);
        }),
      );
    } else if (current !== exchange) {
      yield* repo.update(current);
    }
  });

  const refresh = Effect.fnUntraced(function* (exchange: Exchange, knownHead?: number) {
    const result = yield* Effect.result(poll(exchange, knownHead));
    const current = yield* repo.load(exchange.id);
    if (!current || !isActive(current.status)) {
      if (current?.status !== exchange.status) yield* publish(current);
      return { stop: true, retry: false };
    }
    if (result._tag === "Failure") {
      const error = result.failure;
      if (error._tag !== "AssistantInboxError") return yield* error;
      if (current.room_delivery_id && roomReason(error.code)) {
        yield* setError(current, error.code);
        return { stop: true, retry: false };
      }
      const stop =
        (!error.retryable && blockingErrors.has(error.code)) ||
        error.code === "connector_unavailable";
      if (stop) paused.set(exchange.account_key, error.code);
      yield* setError(current, error.code);
      return { stop, retry: true };
    }
    if (current.room_delivery_id && roomReason(current.error)) {
      if (current.error !== exchange.error) yield* publish(current);
      return { stop: true, retry: false };
    }
    if (current.error) yield* publish(yield* repo.update({ ...current, error: null }));
    else if (current.status !== exchange.status || current.last_reply_n !== exchange.last_reply_n)
      yield* publish(current);
    return { stop: false, retry: false };
  });

  const target = (key: string) => {
    const { connectorId, account } = splitKey(key);
    const connector = byId.get(connectorId);
    return connector && isAccountId(account) ? { connector, account } : undefined;
  };

  const viewPanel = Effect.fnUntraced(function* (key: string, panel: Panel) {
    const selection = target(key);
    if (!selection) return yield* inboxError("account_not_found");
    const { connector, account } = selection;
    const result = yield* Effect.result(
      call(connector, { command: "view", account, limit: 1 }, View),
    );
    if (result._tag === "Success") {
      panel.view = result.success;
      delete panel.error;
      return false;
    }
    const { code, retryable } = result.failure;
    panel.error = code;
    if (!retryable && blockingErrors.has(code)) paused.set(key, code);
    return true;
  });

  const activate = Effect.fnUntraced(function* (key: string) {
    if (workers.has(key) || paused.has(key)) return;
    const worker = {};
    workers.set(key, worker);
    const loop = Effect.gen(function* () {
      let delay = 4000;
      for (;;) {
        yield* Effect.sleep(delay);
        const result = yield* serial(
          key,
          Effect.gen(function* () {
            const current = yield* repo.loadActive(key);
            const panel = panels.get(key);
            if (paused.has(key) || (!panel && !current)) {
              workers.delete(key);
              return { stop: true, retry: false };
            }
            const viewFailed = panel ? yield* viewPanel(key, panel) : false;
            let retry = viewFailed;
            if (current) {
              if (viewFailed) yield* setError(current, panel!.error!);
              else retry = (yield* refresh(current, panel?.view?.head)).retry;
            }
            if (panel) yield* PubSub.publish(panelTicks, key);
            const stop = paused.has(key);
            if (stop) workers.delete(key);
            return { stop, retry };
          }),
        ).pipe(
          Effect.catch(() =>
            Effect.logWarning("Assistant inbox poll tick failed").pipe(
              Effect.as({ stop: false, retry: true }),
            ),
          ),
        );
        if (result.stop) return;
        delay = result.retry ? Math.min(delay * 2, 60_000) : 4000;
      }
    });
    yield* loop.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (workers.get(key) === worker) workers.delete(key);
        }),
      ),
      Effect.interruptible,
      Effect.forkIn(scope),
    );
  });

  const listAccounts = Effect.fn("AssistantInbox.listAccounts")(function* () {
    const lists = yield* Effect.forEach(
      connectors,
      (connector) =>
        call(connector, { command: "accounts" }, AccountList).pipe(
          Effect.map(({ accounts, defaultAccount }) =>
            accounts.map((account) => ({
              ...account,
              accountKey: `${connector.id}:${account.id}`,
              connectorId: connector.id,
              connectorLabel: connector.label,
              autoWake: connector.autoWake,
              isDefault: defaultAccount === account.id,
            })),
          ),
          Effect.catchIf(
            (error) => error.code === "unsupported_version",
            () => Effect.succeed([]),
          ),
        ),
      { concurrency: 4 },
    );
    return lists.flat();
  });

  const sendToAccount = Effect.fnUntraced(function* (
    input: { threadId: string; text: string },
    accountKey: string,
    connector: Connector,
    account: string,
    room?: { id: string; canSend: Effect.Effect<boolean, SqlError> },
  ) {
    if (!input.text.trim() || Buffer.byteLength(input.text) > 32_768)
      return yield* inboxError("invalid_text");

    return yield* serial(
      accountKey,
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          if (room) {
            const saved = yield* repo.load(room.id);
            if (saved) return { exchangeId: saved.id, status: saved.status };
            if (!(yield* room.canSend)) return yield* inboxError("exchange_closed");
          }
          const existing = yield* repo.loadActive(accountKey);
          if (existing) {
            const wasPaused = paused.delete(accountKey);
            if (wasPaused) yield* activate(accountKey);
            return yield* inboxError("account_busy");
          }
          paused.delete(accountKey);
          const listing = yield* call(connector, { command: "accounts", account }, AccountList);
          const currentAccount = listing.accounts.find(({ id }) => id === account);
          if (!currentAccount?.loggedIn) return yield* inboxError("login_required");
          const { generation } = currentAccount;
          const reserve = repo.reserve({
            id: room?.id ?? NodeCrypto.randomUUID(),
            threadId: input.threadId,
            accountKey,
            generation,
            ...(room ? { roomDeliveryId: room.id } : {}),
          });
          const exchange = yield* room
            ? repo.transaction(
                Effect.gen(function* () {
                  if (!(yield* room.canSend)) return yield* inboxError("exchange_closed");
                  return yield* reserve;
                }),
              )
            : reserve;
          if (!exchange) return yield* inboxError("account_busy");
          yield* publish(exchange);
          const prepare = Effect.gen(function* () {
            const { head } = yield* call(connector, { command: "poll", account }, Head);
            const cursor = yield* repo.cursor(accountKey);
            let after = cursor?.generation === generation ? cursor.consumed_n : 0;
            if (after > head) return yield* inboxError("connector_ledger_gap", true, true);
            while (after < head) {
              const page = yield* read(connector, account, after);
              const last = page.entries.at(-1);
              if (!last) return yield* inboxError("connector_ledger_gap", true, true);
              after = Math.min(last.n, head);
            }
            const prepared = yield* repo.transaction(
              Effect.gen(function* () {
                const saved = yield* repo.update({ ...exchange, base_n: head });
                if (saved) yield* repo.advance(accountKey, generation, head);
                return saved;
              }),
            );
            if (!prepared) return yield* inboxError("exchange_closed");
            return prepared;
          });
          const primed = yield* Effect.result(
            restore(prepare).pipe(
              Effect.onInterrupt(() =>
                repo
                  .update({
                    ...exchange,
                    status: room ? "send_unknown" : "failed",
                    error: "send_interrupted",
                  })
                  .pipe(Effect.flatMap(publish), Effect.ignore),
              ),
            ),
          );
          if (primed._tag === "Failure") {
            const error = primed.failure;
            if (error._tag !== "AssistantInboxError") return yield* error;
            const saved = yield* repo.update({
              ...exchange,
              status: room ? "waiting" : "failed",
              error: room && !roomReason(error.code) ? "room_send_failed" : error.code,
            });
            yield* publish(saved);
            if (!saved) return yield* inboxError("exchange_closed");
            return { exchangeId: exchange.id, status: saved.status };
          }
          const prepared = primed.success;
          if (room && !(yield* room.canSend)) {
            return yield* inboxError("exchange_closed");
          }
          const sent = yield* Effect.result(
            restore(
              call(connector, { command: "send", account, text: input.text }, SendResult),
            ).pipe(
              Effect.onInterrupt(() =>
                repo
                  .update({ ...prepared, status: "send_unknown", error: "send_interrupted" })
                  .pipe(
                    Effect.tap((saved) => (saved ? activate(saved.account_key) : Effect.void)),
                    Effect.flatMap(publish),
                    Effect.ignore,
                  ),
              ),
            ),
          );
          const outcome = sent._tag === "Success" ? sent.success : undefined;
          const status =
            outcome?.result === "accepted" && outcome.sentN != null
              ? "waiting"
              : outcome?.result === "rejected" ||
                  (sent._tag === "Failure" && !sent.failure.execution)
                ? "failed"
                : "send_unknown";
          const saved = yield* repo.transaction(
            Effect.gen(function* () {
              const updated = yield* repo.update({
                ...prepared,
                status: room && status === "failed" ? "waiting" : status,
                sent_n: outcome?.sentN ?? null,
                error:
                  room && status === "failed"
                    ? sent._tag === "Failure" && roomReason(sent.failure.code)
                      ? sent.failure.code
                      : "room_send_failed"
                    : sent._tag === "Failure"
                      ? sent.failure.code
                      : status === "failed"
                        ? "send_rejected"
                        : null,
              });
              if (updated && outcome?.sentN != null)
                yield* repo.recordOwnSend(updated, outcome.sentN);
              return updated;
            }),
          );
          if (!saved) return yield* inboxError("exchange_closed");
          yield* publish(saved);
          if (isActive(saved.status)) yield* activate(saved.account_key);
          return { exchangeId: saved.id, status: saved.status };
        }),
      ),
    );
  });

  const send = Effect.fn("AssistantInbox.send")(function* (input: {
    readonly threadId: string;
    readonly account?: string;
    readonly text: string;
  }) {
    if (!input.text.trim() || Buffer.byteLength(input.text) > 32_768)
      return yield* inboxError("invalid_text");
    const accounts = yield* listAccounts();
    const defaults = accounts.filter((account) => account.isDefault);
    const selected =
      input.account !== undefined
        ? accounts.find((account) => account.accountKey === input.account)
        : accounts.length === 1
          ? accounts[0]
          : defaults.length === 1
            ? defaults[0]
            : undefined;
    if (!selected)
      return yield* inboxError(
        input.account !== undefined ? "account_not_found" : "account_required",
      );
    return yield* sendToAccount(
      input,
      selected.accountKey,
      byId.get(selected.connectorId)!,
      selected.id,
    );
  });

  const sendRoom = Effect.fnUntraced(function* (input: {
    threadId: string;
    accountKey: string;
    text: string;
    id: string;
    canSend: Effect.Effect<boolean, SqlError>;
  }) {
    const existing = yield* repo.load(input.id);
    if (existing) return { exchangeId: existing.id, status: existing.status };
    const selection = target(input.accountKey);
    if (!selection) return yield* inboxError("account_not_found");
    return yield* sendToAccount(
      input,
      input.accountKey,
      selection.connector,
      selection.account,
      input,
    );
  });

  const settleRoom = Effect.fnUntraced(function* (
    id: string,
    accountKey: string,
    finish: (outcome: RoomExchangeOutcome) => Effect.Effect<void, SqlError>,
  ) {
    yield* serial(
      accountKey,
      Effect.gen(function* () {
        let exchange = yield* repo.load(id);
        if (!exchange || exchange.room_delivery_id !== id || exchange.account_key !== accountKey)
          return yield* finish({ reason: "send-unknown" });
        const settle = (outcome: RoomExchangeOutcome) =>
          finish(outcome).pipe(Effect.andThen(repo.load(id)), Effect.flatMap(publish));
        if (exchange.status === "send_unknown" || exchange.status === "sending")
          return yield* settle({ reason: "send-unknown" });
        const error = roomReason(exchange.error);
        if (error) return yield* settle({ reason: error });
        if (exchange.status === "mixed") return yield* settle({ reason: "mixed" });
        if (exchange.status === "needs_input")
          return yield* settle({ reason: "assistant-needs-input" });
        if (!isActive(exchange.status))
          return yield* settle({
            reason: exchange.status === "cancelled" ? "generation-changed" : "dispatch-rejected",
          });
        if (exchange.status !== "replied" || exchange.error) return;

        // Recheck the head under the account lock before consuming a quiet reply.
        yield* refresh(exchange);
        exchange = yield* repo.load(id);
        if (
          !exchange ||
          !isActive(exchange.status) ||
          exchange.error ||
          exchange.status !== "replied" ||
          exchange.quiet !== 1 ||
          openCardNumbers(exchange).length !== 0
        )
          return;
        const { sent_n: sentN, generation, last_reply_n: through } = exchange;
        if (sentN === null) return yield* settle({ reason: "send-unknown" });
        if (exchange.base_n === null || sentN <= exchange.base_n)
          return yield* settle({ reason: "ledger-gap" });
        const own = yield* repo.ownSends(id);
        if (own.size !== 1 || !own.has(sentN)) return yield* settle({ reason: "mixed" });
        const selection = target(accountKey);
        if (!selection) return yield* settle({ reason: "target-unavailable" });
        const consumed = (yield* repo.cursor(accountKey))?.consumed_n ?? 0;
        let observedHead = consumed;
        let after = sentN;
        let replyN = sentN;
        const pieces: string[] = [];
        while (after < through) {
          const result = yield* Effect.result(read(selection.connector, selection.account, after));
          if (result._tag === "Failure") {
            const reason = roomReason(result.failure.code);
            if (reason) yield* settle({ reason });
            else yield* setError(exchange, result.failure.code);
            return;
          }
          observedHead = Math.max(observedHead, result.success.head);
          const entries = result.success.entries.filter((row) => row.n <= through);
          if (!entries.length) return yield* settle({ reason: "ledger-gap" });
          for (const row of entries) {
            if (row.generation !== generation)
              return yield* settle({ reason: "generation-changed" });
            if (row.kind === "sent") return yield* settle({ reason: "mixed" });
            if (row.kind === "reply") {
              replyN = row.n;
              if (row.text !== undefined) pieces.push(row.text);
            }
            after = row.n;
          }
        }
        if (observedHead > consumed) {
          yield* refresh(exchange, observedHead);
          const current = yield* repo.load(id);
          if (
            !current ||
            current.status !== "replied" ||
            current.error ||
            current.last_reply_n !== through ||
            current.quiet !== 1 ||
            openCardNumbers(current).length !== 0
          )
            return;
        }
        const text = pieces.join("\n\n");
        if (!text.trim()) return yield* settle({ reason: "no-final-answer" });
        yield* settle({ text, generation, replyN });
      }),
    );
  });

  const authorized = Effect.fnUntraced(function* ({ exchangeId, threadId }: Access) {
    const exchange = yield* repo.load(exchangeId);
    if (!exchange || exchange.room_delivery_id || exchange.thread_id !== threadId)
      return yield* inboxError("exchange_not_found");
    return exchange;
  });

  const access = <A, E, R>(input: Access, use: (exchange: Exchange) => Effect.Effect<A, E, R>) =>
    authorized(input).pipe(
      Effect.flatMap(({ account_key }) =>
        serial(account_key, authorized(input).pipe(Effect.flatMap(use))),
      ),
    );

  const readCard = Effect.fnUntraced(function* (
    connector: Connector,
    account: string,
    generation: number,
    cardN: number,
  ) {
    const { entries } = yield* read(connector, account, cardN - 1, 1);
    const card = entries[0];
    if (!card || card.generation !== generation || card.kind !== "card")
      return yield* inboxError("card_not_found");
    return card;
  });

  const replay = Effect.fnUntraced(function* (
    exchange: Exchange,
    requestedAfter: number,
    replyCap?: number,
  ) {
    // Replies after the cap exist but are not this call's to read.
    const limit = Math.min(exchange.last_reply_n, replyCap ?? exchange.last_reply_n);
    const { connectorId, account } = splitKey(exchange.account_key);
    const connector = byId.get(connectorId);
    if (!connector) return yield* inboxError("connector_unavailable");
    const replies: LedgerEntry[] = [];
    const cards: LedgerEntry[] = [];
    const start = Math.max(exchange.base_n ?? 0, requestedAfter);
    let after = start;
    let cardBytes = responseBytes;
    let replyBytes = responseBytes;
    const open = openCardNumbers(exchange);
    const visibleCards = open.filter((cardN) => cardN <= limit);
    for (const cardN of visibleCards.slice(0, maxOpenCards)) {
      const card = {
        ...(yield* readCard(connector, account, exchange.generation, cardN)),
        state: "open",
      };
      cardBytes -= jsonSize(card);
      if (cardBytes < 0) break;
      cards.push(card);
    }
    pages: for (let i = 0; after < limit && i < replayPages; i++) {
      const page = yield* read(connector, account, after);
      for (const row of page.entries) {
        if (row.n > limit) break pages;
        if (row.generation === exchange.generation && isReply(row)) {
          const size = jsonSize(row);
          if (size > responseBytes && replies.length === 0) {
            return yield* inboxError("connector_reply_too_large");
          }
          if (size > replyBytes) break pages;
          replyBytes -= size;
          replies.push(row);
        }
        after = row.n;
      }
      if (!page.more) break;
    }
    const nextAfter = after < limit ? after : undefined;
    return {
      start,
      through: Math.min(after, limit),
      replies,
      cards,
      more:
        nextAfter !== undefined ||
        cards.length < visibleCards.length ||
        limit < exchange.last_reply_n,
      ...(nextAfter !== undefined ? { nextAfter } : {}),
    };
  });

  const check = Effect.fn("AssistantInbox.check")(function* (
    input: Access & {
      readonly waitSeconds?: number;
      readonly afterN?: number;
      /** A wake turn's bound: replies and cards past this number stay unread. */
      readonly replyCap?: number;
    },
  ) {
    const seconds = input.waitSeconds ?? 0;
    const after = input.afterN ?? 0;
    if (!isSequence(after)) return yield* inboxError("invalid_cursor");
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 45)
      return yield* inboxError("invalid_wait");
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(events);
        const initial = yield* access(
          input,
          Effect.fnUntraced(function* (exchange) {
            if (isActive(exchange.status) && paused.delete(exchange.account_key)) {
              yield* refresh(exchange);
              const refreshed = yield* authorized(input);
              if (isActive(refreshed.status)) yield* activate(refreshed.account_key);
              return refreshed;
            }
            return exchange;
          }),
        );
        if (
          seconds > 0 &&
          input.afterN === undefined &&
          isActive(initial.status) &&
          !initial.error &&
          initial.status !== "replied" &&
          initial.status !== "needs_input" &&
          !settledMixed(initial)
        ) {
          yield* PubSub.take(subscription).pipe(
            Effect.repeat({ until: (event) => event.id === initial.id }),
            Effect.timeoutOption(seconds * 1000),
          );
        }
        return yield* access(
          input,
          Effect.fnUntraced(function* (exchange) {
            const result = yield* Effect.result(replay(exchange, after, input.replyCap));
            if (result._tag === "Failure") {
              return {
                status: exchange.status,
                replies: [],
                cards: [],
                more: exchange.last_reply_n > 0,
                accountError: exchange.error ?? result.failure.code,
              } satisfies CheckResult;
            }
            const { start, through, ...page } = result.success;
            if (
              isActive(exchange.status) &&
              start <= Math.max(exchange.base_n ?? 0, exchange.delivered_n)
            ) {
              const delivered_n = Math.max(exchange.delivered_n, through);
              const status =
                (exchange.status === "replied" || settledMixed(exchange)) &&
                delivered_n >= exchange.last_reply_n
                  ? "done"
                  : exchange.status;
              if (status !== exchange.status || delivered_n !== exchange.delivered_n) {
                yield* publish(yield* repo.update({ ...exchange, delivered_n, status }));
              }
            }
            return {
              status: exchange.status,
              ...page,
              ...(exchange.error ? { accountError: exchange.error } : {}),
            } satisfies CheckResult;
          }),
        );
      }),
    );
  });

  const cancelExchange = Effect.fnUntraced(function* (exchange: Exchange) {
    const cancelled = yield* repo.update({ ...exchange, status: "cancelled" });
    if (cancelled) {
      paused.delete(cancelled.account_key);
      yield* publish(cancelled);
    }
    return cancelled ?? exchange;
  });

  const cancel = Effect.fn("AssistantInbox.cancel")(function* (input: Access) {
    return yield* access(
      input,
      Effect.fnUntraced(function* (exchange) {
        const cancelled = yield* cancelExchange(exchange);
        return {
          status: cancelled.status,
          message: "The assistant may already be working.",
        };
      }),
    );
  });

  const withAccount = <A, E, R>(
    key: string,
    use: (connector: Connector, account: string) => Effect.Effect<A, E, R>,
  ) =>
    serial(
      key,
      Effect.suspend<A, E | InboxError, R>(() => {
        const selection = target(key);
        return selection
          ? use(selection.connector, selection.account)
          : Effect.fail(inboxError("account_not_found"));
      }),
    );

  const readQuote = ({ accountKey, entry }: AssistantRoomQuoteReference) =>
    withAccount(accountKey, (connector, account) =>
      Effect.gen(function* () {
        const { accounts } = yield* call(connector, { command: "accounts", account }, AccountList);
        const selected = accounts.find(({ id }) => id === account);
        if (!selected?.loggedIn) return undefined;

        const { entries } = yield* read(connector, account, entry - 1, 1);
        const row = entries[0];
        if (
          !row ||
          (row.kind !== "reply" && row.kind !== "progress") ||
          row.answerTo != null ||
          !row.text?.trim()
        ) {
          return undefined;
        }
        return {
          label: selected.label.slice(0, ASSISTANT_ROOM_QUOTE_LABEL_LIMIT),
          text: row.text.slice(0, ASSISTANT_ROOM_QUOTE_TEXT_LIMIT),
        };
      }),
    );

  const panelAccounts = Effect.fnUntraced(function* () {
    const accounts = yield* listAccounts();
    return yield* Effect.forEach(
      accounts,
      (item) =>
        withAccount(item.accountKey, (connector, account) =>
          Effect.gen(function* () {
            const result = yield* Effect.result(
              call(connector, { command: "status", account }, AccountStatus),
            );
            const exchange = yield* repo.loadActive(item.accountKey);
            const status = result._tag === "Success" ? result.success : undefined;
            const error =
              paused.get(item.accountKey) ??
              panels.get(item.accountKey)?.error ??
              exchange?.error ??
              (result._tag === "Failure" ? result.failure.code : undefined);
            return {
              accountKey: item.accountKey,
              label: item.label,
              connectorLabel: item.connectorLabel,
              loggedIn: status?.loggedIn ?? item.loggedIn,
              isDefault: item.isDefault,
              autoWake: item.autoWake,
              ...(status?.pending ? { pendingLogin: status.pending } : {}),
              ...(error ? { error } : {}),
              ...(exchange ? { exchange: panelExchange(exchange) } : {}),
            };
          }),
        ),
      { concurrency: 4 },
    );
  });

  const panelEntries = Effect.fnUntraced(function* (
    connector: Connector,
    account: string,
    start: number,
    end: number,
    tail: boolean,
  ) {
    const entries: Array<{ entry: AssistantInboxEntry; bytes: number }> = [];
    let after = start;
    let remaining = responseBytes - panelCardBytes - 2048;
    pages: while (after < end && after - start < panelPageSize) {
      const page = yield* read(
        connector,
        account,
        after,
        Math.min(end - after, panelPageSize - (after - start)),
      );
      if (page.entries.length === 0) break;
      for (const { n, kind, state, text, cardN, answerTo, observedAt } of page.entries) {
        let entry = {
          n,
          kind,
          state,
          text: answerTo == null ? text : undefined,
          cardN,
          observedAt,
        };
        let bytes = jsonSize(entry);
        if (bytes > responseBytes - panelCardBytes - 2048) {
          // Keep the ledger position usable even when a connector supplies a very large body.
          entry = { ...entry, text: undefined, state: undefined };
          bytes = jsonSize(entry);
        }
        if (!tail && remaining < bytes) break pages;
        while (remaining < bytes && entries.length > 0) remaining += entries.shift()!.bytes;
        remaining -= bytes;
        entries.push({ entry, bytes });
        after = n;
      }
    }
    return { entries: entries.map(({ entry }) => entry), nextAfter: after };
  });

  const subscribe = (input: AssistantInboxSubscribeInput) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { accountKey: key, afterN, beforeN } = input;
        if (afterN !== undefined && beforeN !== undefined)
          return yield* inboxError("invalid_cursor");
        const changes = yield* PubSub.subscribe(panelTicks);
        let panel: Panel;
        let previous: AssistantInboxUpdate;
        let revision: number;
        const makeUpdate = (initial: boolean) =>
          withAccount(key, (connector, account) =>
            Effect.gen(function* () {
              const exchange = yield* repo.loadActive(key);
              const head = panel.view?.head ?? (initial ? 0 : previous.nextAfter);
              const reset = !initial && (head < previous.nextAfter || revision !== panel.revision);
              const snapshot = initial || reset;
              revision = panel.revision;
              const end = initial && beforeN !== undefined ? Math.min(head, beforeN - 1) : head;
              const tail = snapshot && (afterN === undefined || reset);
              const start = tail
                ? Math.max(0, end - panelPageSize)
                : Math.min(end, snapshot ? (afterN ?? 0) : previous.nextAfter);
              const page = yield* panelEntries(connector, account, start, end, tail);
              const oldest = page.entries[0]?.n ?? start + 1;
              const cards: AssistantInboxCard[] = [];
              let bytes = panelCardBytes;
              for (const row of panel.view?.cards ?? []) {
                const card = panelCard(row);
                bytes -= jsonSize(card);
                if (bytes < 0 || cards.length >= panelPageSize) break;
                cards.push(card);
              }
              const error = panel.error ?? exchange?.error;
              return {
                type: snapshot ? "snapshot" : "delta",
                ...page,
                cards,
                exchange: exchange ? panelExchange(exchange) : null,
                ...(error ? { error } : {}),
                more: page.nextAfter < end || (snapshot && oldest > 1),
                ...(snapshot && oldest > 1 ? { olderBefore: oldest } : {}),
              } satisfies AssistantInboxUpdate;
            }),
          );

        if (beforeN === undefined) {
          panel = yield* Effect.acquireRelease(
            Effect.sync(() => {
              const existing = panels.get(key) ?? { subscribers: 0, revision: 0 };
              existing.subscribers++;
              panels.set(key, existing);
              return existing;
            }),
            (registered) =>
              Effect.sync(() => {
                if (--registered.subscribers === 0) panels.delete(key);
              }),
          );
        } else {
          panel = { subscribers: 0, revision: 0 };
        }
        yield* withAccount(key, (connector, account) =>
          Effect.gen(function* () {
            if (beforeN !== undefined) {
              const { head } = yield* call(
                connector,
                { command: "status", account },
                AccountStatus,
              );
              panel.view = { head, cards: [] };
              return;
            }
            if (!panel.view) yield* viewPanel(key, panel);
            yield* activate(key);
          }),
        );
        previous = yield* makeUpdate(true);
        const initial = Stream.succeed(previous);
        if (beforeN !== undefined) return initial;
        return initial.pipe(
          Stream.concat(
            Stream.fromSubscription(changes).pipe(
              Stream.filter((changedKey) => changedKey === key),
              Stream.mapEffect(() =>
                makeUpdate(false).pipe(
                  Effect.map((next) => {
                    const changed =
                      next.type === "snapshot" ||
                      next.entries.length > 0 ||
                      next.error !== previous.error ||
                      encodeJson(next.exchange) !== encodeJson(previous.exchange) ||
                      encodeJson(next.cards) !== encodeJson(previous.cards);
                    previous = next;
                    return changed ? Result.succeed(next) : Result.failVoid;
                  }),
                ),
              ),
              Stream.filterMap((next) => next),
            ),
          ),
        );
      }),
    );

  const panelSend = Effect.fnUntraced(function* (input: { accountKey: string; text: string }) {
    if (!input.text.trim() || Buffer.byteLength(input.text) > 32_768)
      return yield* inboxError("invalid_text");
    return yield* withAccount(input.accountKey, (connector, account) =>
      Effect.gen(function* () {
        const exchange = yield* repo.loadActive(input.accountKey);
        if (exchange?.room_delivery_id) return yield* inboxError("account_room_busy");
        const result = yield* unknownAfterRun(
          call(connector, { command: "send", account, text: input.text }, SendResult),
        );
        if (exchange && result.sentN != null) yield* repo.recordOwnSend(exchange, result.sentN);
        return result;
      }).pipe(Effect.uninterruptible),
    );
  });

  // Once the connector ran, a failure cannot prove the message stayed unsent, so clients must not offer a resend.
  const unknownAfterRun = <A>(effect: Effect.Effect<A, InboxError>) =>
    effect.pipe(
      Effect.catchIf(
        (error) => error.execution,
        () => Effect.succeed({ result: "unknown" as const, sentN: null }),
      ),
    );

  // Keep connector errors and defects from secret-bearing commands out of subsequent effects.
  const sensitive = <A>(effect: Effect.Effect<A, InboxError>, code: string) =>
    effect.pipe(Effect.catchCause(() => Effect.fail(inboxError(code))));

  const panelAnswer = (input: AssistantInboxAnswerInput) =>
    withAccount(input.accountKey, (connector, account) =>
      Effect.gen(function* () {
        const exchange = yield* repo.loadActive(input.accountKey);
        if (exchange?.room_delivery_id) return yield* inboxError("account_room_busy");
        const response =
          input.text !== undefined
            ? { text: Redacted.value(input.text) }
            : { choice: input.choice };
        if ("text" in response && Buffer.byteLength(response.text ?? "") > 32_768)
          return yield* inboxError("invalid_text");
        const result = yield* sensitive(
          unknownAfterRun(
            call(
              connector,
              { command: "answer", account, cardN: input.cardN, ...response },
              SendResult,
            ),
          ),
          "answer_failed",
        );
        if (exchange && result.sentN != null) yield* repo.recordOwnSend(exchange, result.sentN);
        return result;
      }).pipe(Effect.uninterruptible),
    );

  const panelCancel = Effect.fnUntraced(function* (id: string) {
    const exchange = yield* repo.load(id);
    if (!exchange) return yield* inboxError("exchange_not_found");
    return yield* serial(
      exchange.account_key,
      Effect.gen(function* () {
        const current = yield* repo.load(id);
        if (!current) return yield* inboxError("exchange_not_found");
        if (current.room_delivery_id) return yield* inboxError("account_room_busy");
        const cancelled = yield* cancelExchange(current);
        if (panels.has(current.account_key)) yield* activate(current.account_key);
        return panelExchange(cancelled);
      }),
    );
  });

  const resumeAccount = Effect.fnUntraced(function* (key: string, reset = false) {
    paused.delete(key);
    const panel = panels.get(key);
    if (panel) {
      delete panel.error;
      if (reset) {
        delete panel.view;
        panel.revision++;
      }
      yield* activate(key);
    }
  });

  const accountAdd = Effect.fnUntraced(function* ({
    id,
    label,
    connectorId,
  }: {
    id: string;
    label?: string | undefined;
    connectorId?: string | undefined;
  }) {
    if (!isAccountId(id)) return yield* inboxError("invalid_account");
    if (label !== undefined && (!label.trim() || label.length > 256))
      return yield* inboxError("invalid_label");
    const connector =
      connectorId === undefined
        ? connectors.length === 1
          ? connectors[0]
          : undefined
        : byId.get(connectorId);
    if (!connector) return yield* inboxError("connector_required");
    const accountKey = `${connector.id}:${id}`;
    return yield* serial(
      accountKey,
      Effect.gen(function* () {
        yield* call(
          connector,
          { command: "account-add", account: id, ...(label === undefined ? {} : { label }) },
          Schema.Struct({ account: Account }),
        );
        yield* resumeAccount(accountKey);
        return { accountKey };
      }),
    );
  });

  const accountSetDefault = (key: string) =>
    withAccount(key, (connector, account) =>
      call(
        connector,
        { command: "account-default", account },
        Schema.Struct({ defaultAccount: Schema.String }),
      ).pipe(Effect.asVoid),
    );

  const cancelActive = Effect.fnUntraced(function* (key: string) {
    const exchange = yield* repo.loadActive(key);
    if (exchange?.room_delivery_id) yield* setError(exchange, "connector_generation_changed");
    else if (exchange) yield* cancelExchange(exchange);
  });

  const disconnect = (key: string, purge?: boolean) =>
    withAccount(key, (connector, account) =>
      Effect.gen(function* () {
        yield* cancelActive(key);
        if (purge === undefined) {
          yield* sensitive(
            call(
              connector,
              { command: "logout", account },
              Schema.Struct({ loggedIn: Schema.Literal(false) }),
            ),
            "logout_failed",
          );
        } else {
          if (purge) yield* repo.resetLedger(key);
          yield* call(
            connector,
            { command: "account-remove", account, purge },
            Schema.Struct({ removed: Schema.String, purged: Schema.Literal(purge) }),
          );
        }
        yield* resumeAccount(key, purge === true);
      }).pipe(Effect.uninterruptible),
    );

  const accountLoginStart = (input: AssistantInboxLoginStartInput) =>
    withAccount(input.accountKey, (connector, account) =>
      Effect.gen(function* () {
        const phone = input.phone === undefined ? undefined : Redacted.value(input.phone);
        if (phone !== undefined && Buffer.byteLength(phone) > 256)
          return yield* inboxError("invalid_phone");
        const result = yield* sensitive(
          call(
            connector,
            {
              command: "login-start",
              account,
              method: input.method,
              ...(phone === undefined ? {} : { phone }),
            },
            LoginStart,
          ),
          "login_start_failed",
        );
        if ("pending" in result) return result;
        const url = URL.parse(result.url);
        if (!url || url.protocol !== "https:" || url.username || url.password)
          return yield* inboxError("invalid_login_url");
        return { url: Redacted.make(result.url) };
      }),
    );

  const accountLoginFinish = (input: AssistantInboxLoginFinishInput) =>
    withAccount(input.accountKey, (connector, account) =>
      Effect.gen(function* () {
        const code = Redacted.value(input.code);
        if (!code || Buffer.byteLength(code) > 8192) return yield* inboxError("invalid_login_code");
        yield* sensitive(
          call(
            connector,
            { command: "login-finish", account, method: input.method, code },
            Schema.Struct({ loggedIn: Schema.Literal(true), generation: Sequence }),
          ),
          "login_finish_failed",
        );
        yield* cancelActive(input.accountKey);
        yield* resumeAccount(input.accountKey);
      }).pipe(Effect.uninterruptible),
    );

  const wakeRepository = {
    load: repo.load,
    loadActiveExchanges: repo.loadActiveExchanges,
    recordWakeAttempt: repo.recordWakeAttempt,
    markWoken: repo.markWoken,
    settleWake: repo.settleWake,
    clearBusyWakeAttempt: repo.clearBusyWakeAttempt,
    wakeWasAccepted: repo.wakeWasAccepted,
    wakeLifecycle: repo.wakeLifecycle,
    markDone: (id: string) => repo.finish(id, "done").pipe(Effect.tap(publish)),
    markOrphaned: (id: string) => repo.finish(id, "orphaned").pipe(Effect.tap(publish)),
  };

  if (connectors.length > 0) {
    yield* repo.recoverSending();
    for (const exchange of yield* repo.loadActiveExchanges) yield* activate(exchange.account_key);
  }
  return {
    enabled: connectors.length > 0,
    subscribe,
    panelAccounts,
    readQuote,
    panelSend,
    panelAnswer,
    panelCancel,
    accountAdd,
    accountRemove: ({ accountKey, purge }: { accountKey: string; purge: boolean }) =>
      disconnect(accountKey, purge),
    accountSetDefault,
    accountLoginStart,
    accountLoginFinish,
    accountLogout: (accountKey: string) => disconnect(accountKey),
    autoWakeEnabled: (accountKey: string) =>
      byId.get(splitKey(accountKey).connectorId)?.autoWake === true,
    /** The account's display label, for a thread card; the account id when it cannot be read. */
    accountLabel: (accountKey: string) =>
      listAccounts().pipe(
        Effect.map(
          (accounts) =>
            accounts.find((account) => account.accountKey === accountKey)?.label ??
            splitKey(accountKey).account,
        ),
        Effect.orElseSucceed(() => splitKey(accountKey).account),
      ),
    subscribeChanges: PubSub.subscribe(events).pipe(Effect.map(Stream.fromSubscription)),
    listAccounts,
    send,
    sendRoom,
    settleRoom,
    check,
    cancel,
    changes: Stream.fromPubSub(events),
    repository: wakeRepository,
  };
});

export class AssistantInbox extends Context.Service<
  AssistantInbox,
  Effect.Success<ReturnType<typeof make>>
>()("t3/assistantInbox/AssistantInbox") {}

export const layer = Layer.effect(
  AssistantInbox,
  Effect.gen(function* () {
    const connectors = yield* Effect.tryPromise({
      try: () => readRegistry(),
      catch: () => inboxError("invalid_connector_registry"),
    }).pipe(
      Effect.catch(() =>
        Effect.logWarning(
          "Assistant inbox disabled because the connector registry is invalid",
        ).pipe(Effect.as([])),
      ),
    );
    return yield* make(connectors, processRunner()).pipe(Effect.orDie);
  }),
);
