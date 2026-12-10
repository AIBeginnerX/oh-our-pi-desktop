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
