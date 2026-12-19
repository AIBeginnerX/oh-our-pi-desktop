import { AssistantInboxRpcError, EnvironmentAuthorizationError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

type SendStatus = "accepted" | "rejected" | "unknown";
const isInboxRefusal = Schema.is(AssistantInboxRpcError);
const isAuthorizationRefusal = Schema.is(EnvironmentAuthorizationError);

export function classifyInboxSendResult(
  result:
    | { readonly _tag: "Success"; readonly value: { readonly result: SendStatus } }
    | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown> },
): SendStatus {
  return result._tag === "Success" ? result.value.result : classifyInboxSendFailure(result.cause);
}

export function classifyInboxSendFailure(cause: Cause.Cause<unknown>) {
  // Only a server-declared rejection proves it is safe to restore the draft.
  return cause.reasons.length > 0 &&
    cause.reasons.every(
      (reason) =>
        Cause.isFailReason(reason) &&
        (isInboxRefusal(reason.error) || isAuthorizationRefusal(reason.error)),
    )
    ? "rejected"
    : "unknown";
}

export function shouldFollowInboxBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
) {
  return scrollHeight - clientHeight - scrollTop <= 4;
}

export function restoreFailedInboxSend(
  draft: string,
  sent: string,
  result: "accepted" | "rejected" | "unknown",
) {
  if (result !== "rejected") return draft;
  return draft ? `${sent}\n${draft}` : sent;
}

export function pickInboxAccount<
  A extends { accountKey: string; loggedIn: boolean; isDefault: boolean },
>(accounts: readonly A[], selectedKey?: string) {
  return (
    accounts.find((account) => account.accountKey === selectedKey) ??
    accounts.find((account) => account.loggedIn && account.isDefault) ??
    accounts.find((account) => account.loggedIn) ??
    accounts.find((account) => account.isDefault) ??
    accounts[0]
  );
}

export function inboxAccountOptions(accounts: readonly { accountKey: string; label: string }[]) {
  const counts = new Map<string, number>();
  for (const account of accounts) counts.set(account.label, (counts.get(account.label) ?? 0) + 1);
  return accounts.map((account) => ({
    value: account.accountKey,
    label:
      (counts.get(account.label) ?? 0) > 1
        ? `${account.label} (${account.accountKey})`
        : account.label,
  }));
}

const MAX_REPLY_LINK_LENGTH = 2000;
const TRAILING_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?", "*", "_", "~"]);
const CLOSING_TO_OPENING: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function isReplyLink(address: string) {
  // The host as written, without its port. An encoded or numeric host parses to a
  // different one than the reader sees, so it stays text.
  const shownHost = /^https?:\/\/([^/?#\\]*?)(?::\d*)?(?:[/?#\\]|$)/i.exec(address)?.[1];
  if (!shownHost) return false;
  try {
    const url = new URL(address);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username === "" &&
      url.password === "" &&
      url.hostname !== "." &&
      url.hostname === shownHost.toLowerCase()
    );
  } catch {
    return false;
  }
}

function trimReplyLinkEnd(candidate: string) {
  const counts = new Map<string, number>();
  for (const char of candidate) {
    if ("()[]{}".includes(char)) counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  let end = candidate.length;
  while (end > 0) {
    const last = candidate[end - 1]!;
    const opening = CLOSING_TO_OPENING[last];
    if (opening !== undefined) {
      const closes = counts.get(last) ?? 0;
      if (closes <= (counts.get(opening) ?? 0)) break;
      counts.set(last, closes - 1);
    } else if (!TRAILING_PUNCTUATION.has(last)) {
      break;
    }
    end -= 1;
  }
  return candidate.slice(0, end);
}

const HAS_PATH = /^https?:\/\/[^/?#\\]*[/?#\\]/i;
// What may follow an address that stops inside its host: an end of the address the reader
// can see, or script that cannot be mistaken for more of a host name. Invisible characters,
// combining marks, and the few CJK signs that pass for Latin letters are left out.
const MAY_FOLLOW_HOST =
  /^(?![\p{Default_Ignorable_Code_Point}\p{M}\u3007\u3021-\u3029])[\t\n\r "'<>`\u3000-\u3002\u3008-\u3011\u3014-\u301b\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/**
 * Splits an assistant reply into text and plain web-address links. The reply is
 * untrusted outside text, so nothing is read as markdown: a link's `href` is
 * exactly the characters shown, and the parts always join back to the original.
 */
export function splitReplyLinks(text: string) {
  const parts: { text: string; href?: string }[] = [];
  const push = (piece: string, href?: string) => {
    if (piece === "") return;
    const previous = parts.at(-1);
    if (href === undefined && previous && previous.href === undefined) previous.text += piece;
    else parts.push(href === undefined ? { text: piece } : { text: piece, href });
  };
  const candidates = /https?:\/\/[\x21\x23-\x26\x28-\x3b\x3d\x3f-\x5f\x61-\x7e]*/gi;
  let cursor = 0;
  for (const match of text.matchAll(candidates)) {
    if (match[0].length > MAX_REPLY_LINK_LENGTH) continue;
    // An invisible or look-alike character cuts the candidate short. Inside the host that
    // would link "bank.co" while the reader sees "bank.com", so such an address stays text.
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 2);
    const address = trimReplyLinkEnd(match[0]);
    if (after !== "" && !HAS_PATH.test(address) && !MAY_FOLLOW_HOST.test(after)) continue;
    if (!isReplyLink(address)) continue;
    push(text.slice(cursor, match.index));
    push(address, address);
    cursor = match.index + address.length;
  }
  push(text.slice(cursor));
  return parts;
}

type AccountWithActivity<S> = {
  accountKey: string;
  label: string;
  exchange?: { status: S } | undefined;
};

export function otherAccountActivity<S extends string>(
  accounts: readonly AccountWithActivity<S>[],
  selectedKey: string | undefined,
) {
  const labels = inboxAccountOptions(accounts);
  const items = accounts.flatMap((account, index) =>
    account.accountKey !== selectedKey && account.exchange
      ? [
          {
            accountKey: account.accountKey,
            label: labels[index]!.label,
            status: account.exchange.status,
            needsInput: account.exchange.status === "needs_input",
          },
        ]
      : [],
  );
  return [...items.filter((item) => item.needsInput), ...items.filter((item) => !item.needsInput)];
}

export function watchesOtherAccounts(
  accounts: readonly { accountKey: string; exchange?: unknown }[],
  selectedKey: string | undefined,
) {
  return accounts.some(
    (account) => account.accountKey !== selectedKey && account.exchange !== undefined,
  );
}

// A list that landed this recently may be the panel's own first read, so it is not asked for
// again until it is this old.
const JUST_READ_MS = 5_000;

// How long a panel that just opened waits before it asks again, or null when it does not ask.
// A panel that opens onto a list read earlier, or onto an earlier failure, is not told when
// that result goes out of date. One still being read is about to be current.
export function reopenRefreshDelay(
  query: { dataUpdatedAt: number | null; error: string | null; isPending: boolean },
  now: number,
) {
  if (query.isPending) return null;
  if (query.dataUpdatedAt !== null) return Math.max(0, JUST_READ_MS - (now - query.dataUpdatedAt));
  return query.error !== null ? 0 : null;
}
