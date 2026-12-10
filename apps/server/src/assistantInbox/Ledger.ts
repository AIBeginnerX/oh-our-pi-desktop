import * as Schema from "effect/Schema";
import type { Exchange } from "./Repository.ts";

export const Sequence = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
export const Numbered = Sequence.check(Schema.isGreaterThan(0));

export const LedgerEntry = Schema.Struct({
  n: Numbered,
  generation: Sequence,
  observedAt: Schema.optional(Schema.Number),
  kind: Schema.Literals([
    "sent",
    "send_result",
    "reply",
    "progress",
    "card",
    "card_state",
    "phase",
    "remote_seen",
  ]),
  state: Schema.optional(Schema.NullOr(Schema.String)),
  text: Schema.optional(Schema.String),
  card_kind: Schema.optional(Schema.NullOr(Schema.String)),
  options: Schema.optional(Schema.Array(Schema.String)),
  multiple: Schema.optional(Schema.Boolean),
  cardN: Schema.optional(Schema.NullOr(Numbered)),
  answerTo: Schema.optional(Schema.NullOr(Numbered)),
  sentN: Schema.optional(Numbered),
  result: Schema.optional(Schema.Literals(["accepted", "rejected", "unknown"])),
  confirmed: Schema.optional(Schema.Boolean),
});

export type LedgerEntry = typeof LedgerEntry.Type;
export const Page = Schema.Struct({
  head: Sequence,
  entries: Schema.Array(LedgerEntry),
  more: Schema.Boolean,
});
export type Page = typeof Page.Type;
export const Head = Schema.Struct({ head: Sequence });
export const SendResult = Schema.Struct({
  result: Schema.Literals(["accepted", "rejected", "unknown"]),
  sentN: Schema.optional(Schema.NullOr(Numbered)),
});

export const isReply = ({ kind }: LedgerEntry) =>
  kind === "reply" || kind === "progress" || kind === "card" || kind === "card_state";

export const isOpen = (state: LedgerEntry["state"]) =>
  state == null || state === "pending" || state === "open";

export const openCardNumbers = (exchange: Exchange): ReadonlyArray<number> =>
  JSON.parse(exchange.open_cards);

export function applyLedger(
  exchange: Exchange,
  entries: ReadonlyArray<LedgerEntry>,
  own: Set<number>,
): Exchange {
  if (exchange.base_n === null) return exchange;
  let { status, has_reply, quiet, last_reply_n } = exchange;
  const open = new Set(openCardNumbers(exchange));
  for (const row of entries) {
    if (row.n <= exchange.base_n) continue;
    if (row.generation !== exchange.generation) {
      if (exchange.room_delivery_id) return { ...exchange, error: "connector_generation_changed" };
      continue;
    }
    if (exchange.room_delivery_id) {
      if (row.n === exchange.sent_n && row.kind !== "sent")
        return { ...exchange, error: "connector_ledger_gap" };
      if (row.kind === "sent" && row.n !== exchange.sent_n) return { ...exchange, status: "mixed" };
      if (row.n <= (exchange.sent_n ?? exchange.base_n)) continue;
      if (row.kind === "reply") quiet = 0;
    }
    if (row.kind === "sent" && !own.has(row.n)) {
      status = "mixed";
      if (exchange.sent_n === null) quiet = 0;
    }
    if (row.kind === "send_result" && row.sentN === exchange.sent_n && status === "send_unknown") {
      if (row.result === "accepted" && row.confirmed === true) status = "waiting";
      if (row.result === "rejected")
        return { ...exchange, status: "failed", error: "send_rejected" };
    }
    if (isReply(row)) last_reply_n = row.n;
    if (row.kind === "reply") has_reply = 1;
    if (row.kind === "card" || row.kind === "card_state") {
      const cardN = row.kind === "card" ? row.n : row.cardN;
      if (cardN != null && cardN > exchange.base_n) {
        if (isOpen(row.state)) {
          open.add(cardN);
          if (exchange.room_delivery_id)
            return {
              ...exchange,
              status: "needs_input",
              error: "assistant_needs_input",
              last_reply_n,
              open_cards: JSON.stringify([...open]),
            };
        } else open.delete(cardN);
      }
    }
    if (row.kind === "phase") {
      if (row.state === "working") quiet = 0;
      if (row.state === "quiet" && row.n > (exchange.sent_n ?? exchange.base_n) && has_reply) {
        quiet = 1;
      }
    }
  }
  if (status === "waiting" || status === "needs_input" || status === "replied") {
    status = open.size > 0 ? "needs_input" : quiet ? "replied" : "waiting";
  }
  return {
    ...exchange,
    status,
    has_reply,
    quiet,
    last_reply_n,
    open_cards: JSON.stringify([...open]),
  };
}
