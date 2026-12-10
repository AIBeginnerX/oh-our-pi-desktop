import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  type AssistantInboxUpdate,
  type EnvironmentId,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import { useMemo, useState } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";
import { useEnvironmentMayRequestOperateOnlyData } from "./session";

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

const roomTimeline = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "assistant-room:timeline",
  tag: WS_METHODS.assistantRoomTimeline,
});

export const assistantRoomStart = command(WS_METHODS.assistantRoomStart);
export const assistantRoomStop = command(WS_METHODS.assistantRoomStop);

export const assistantRoomForward = command(WS_METHODS.assistantRoomForward);

// The inbox and the room timeline hold conversations with an outside assistant service, and the
// server answers them only to an operating session. A device that cannot operate never starts
// these requests, so none of them is sent and refused.
export function useAssistantRoomTimeline(environmentId: EnvironmentId, anchorThreadId: ThreadId) {
  const mayRead = useEnvironmentMayRequestOperateOnlyData(environmentId);
  return useEnvironmentQuery(
    mayRead ? roomTimeline({ environmentId, input: { anchorThreadId } }) : null,
  );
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
  const mayRead = useEnvironmentMayRequestOperateOnlyData(environmentId);
  const query = useEnvironmentQuery(
    environmentId && mayRead ? status({ environmentId, input: {} }) : null,
  );
  return query.isSuccess && query.data?.enabled === true;
}

export function useAssistantInboxAccounts(environmentId: EnvironmentId | null) {
  const mayRead = useEnvironmentMayRequestOperateOnlyData(environmentId);
  return useEnvironmentQuery(
    environmentId && mayRead ? accounts({ environmentId, input: {} }) : null,
  );
}

export function useAssistantInboxTimeline(environmentId: EnvironmentId, accountKey: string | null) {
  const mayRead = useEnvironmentMayRequestOperateOnlyData(environmentId);
  const query = useEnvironmentQuery(
    accountKey === null || !mayRead ? null : live({ environmentId, input: { accountKey } }),
  );
  const snapshot = query.data?.snapshot;
  const [older, setOlder] = useState<{
    accountKey: string | null;
    snapshot: AssistantInboxUpdate;
    page: AssistantInboxUpdate;
  }>();
  const [paging, setPaging] = useState<{
    accountKey: string | null;
    snapshot: AssistantInboxUpdate;
    beforeN: number;
  }>();
  const pendingPage =
    paging?.accountKey === accountKey && paging.snapshot === snapshot ? paging : undefined;
  const pageQuery = useEnvironmentQuery(
    pendingPage && accountKey !== null && mayRead
      ? history({ environmentId, input: { accountKey, beforeN: pendingPage.beforeN } })
      : null,
  );
  const page = pageQuery.data;
  if (pendingPage && page) {
    // Apply a completed page to its originating snapshot before rendering.
    setOlder({
      accountKey,
      snapshot: pendingPage.snapshot,
      page:
        older?.accountKey === accountKey && older.snapshot === pendingPage.snapshot
          ? mergeOlderInboxPage(older.page, page)
          : page,
    });
    setPaging(undefined);
  }

  const current = query.data;
  const data = useMemo(
    () =>
      current && older?.accountKey === accountKey && older.snapshot === snapshot
        ? mergeOlderInboxPage(current, older.page)
        : current,
    [accountKey, current, older, snapshot],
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
      else setPaging({ accountKey, snapshot, beforeN: data.olderBefore });
    },
  };
}
