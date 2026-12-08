import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { type AssistantInboxUpdate, type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import { useMemo, useState } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";

import { applyInboxUpdate, mergeOlderInboxPage, type InboxState } from "./assistantInbox.logic";

const status = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "assistant-inbox:status",
  tag: WS_METHODS.assistantInboxStatus,
});

const accounts = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "assistant-inbox:accounts",
  tag: WS_METHODS.assistantInboxAccountsList,
});

const live = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "assistant-inbox:live",
  tag: WS_METHODS.assistantInboxSubscribe,
  idleTtlMs: 0,
  transform: (stream) => stream.pipe(Stream.scan(null as InboxState | null, applyInboxUpdate)),
});

const history = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "assistant-inbox:history",
  tag: WS_METHODS.assistantInboxSubscribe,
  idleTtlMs: 0,
  transform: (stream) => stream.pipe(Stream.take(1)),
});

export const inboxCommandOptions = { reportFailure: false, reportDefect: false };

function command<Tag extends Parameters<typeof createEnvironmentRpcCommand>[1]["tag"]>(tag: Tag) {
  return createEnvironmentRpcCommand(connectionAtomRuntime, { label: tag, tag });
}

export const assistantInbox = {
  send: command(WS_METHODS.assistantInboxSend),
  answer: command(WS_METHODS.assistantInboxAnswer),
  cancel: command(WS_METHODS.assistantInboxCancel),
  add: command(WS_METHODS.assistantInboxAccountsAdd),
  remove: command(WS_METHODS.assistantInboxAccountsRemove),
  setDefault: command(WS_METHODS.assistantInboxAccountsSetDefault),
  loginStart: command(WS_METHODS.assistantInboxAccountsLoginStart),
  loginFinish: command(WS_METHODS.assistantInboxAccountsLoginFinish),
  logout: command(WS_METHODS.assistantInboxAccountsLogout),
};

export function useAssistantInboxEnabled(environmentId: EnvironmentId | null): boolean {
  const query = useEnvironmentQuery(environmentId ? status({ environmentId, input: {} }) : null);
  return query.isSuccess && query.data?.enabled === true;
}

export function useAssistantInboxAccounts(environmentId: EnvironmentId | null) {
  return useEnvironmentQuery(environmentId ? accounts({ environmentId, input: {} }) : null);
}

export function useAssistantInboxTimeline(environmentId: EnvironmentId, accountKey: string) {
  const query = useEnvironmentQuery(live({ environmentId, input: { accountKey } }));
  const snapshot = query.data?.snapshot;
  const [older, setOlder] = useState<{
    snapshot: AssistantInboxUpdate;
    page: AssistantInboxUpdate;
  }>();
  const [paging, setPaging] = useState<{ snapshot: AssistantInboxUpdate; beforeN: number }>();
  const pendingPage = paging?.snapshot === snapshot ? paging : undefined;
  const pageQuery = useEnvironmentQuery(
    pendingPage
      ? history({ environmentId, input: { accountKey, beforeN: pendingPage.beforeN } })
      : null,
  );
  const page = pageQuery.data;
  if (pendingPage && page) {
    // Apply a completed page to its originating snapshot before rendering.
    setOlder({
      snapshot: pendingPage.snapshot,
      page: older?.snapshot === pendingPage.snapshot ? mergeOlderInboxPage(older.page, page) : page,
    });
    setPaging(undefined);
  }

  const current = query.data;
  const data = useMemo(
    () =>
      current && older && older.snapshot === snapshot
        ? mergeOlderInboxPage(current, older.page)
        : current,
    [current, older, snapshot],
  );
  return {
    data,
    isPending: query.isPending,
    error: query.error,
    pageError: pageQuery.error,
    loadingOlder: !!pendingPage && !pageQuery.error,
    loadOlder: () => {
      if (!snapshot || data?.olderBefore === undefined) return;
      if (pendingPage && pageQuery.error) pageQuery.refresh();
      else setPaging({ snapshot, beforeN: data.olderBefore });
    },
  };
}
