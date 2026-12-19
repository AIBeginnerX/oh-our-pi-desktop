import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  ASSISTANT_ROOM_QUOTE_LABEL_LIMIT,
  ASSISTANT_ROOM_QUOTE_TEXT_LIMIT,
  ASSISTANT_ROOM_TEXT_LIMIT,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { useT } from "~/i18n";
import {
  assistantInbox,
  assistantRoomForward,
  assistantRoomStart,
  assistantRoomStop,
  inboxCommandOptions,
  useAssistantInboxAccounts,
  useAssistantInboxTimeline,
  useAssistantRoomTimeline,
} from "~/state/assistantInbox";
import { useThreadShell, useThreadShellsForProjectRefs } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  classifyInboxSendResult,
  inboxAccountOptions,
  pickInboxAccount,
  shouldFollowInboxBottom,
} from "./AssistantInboxPanel.logic";
import {
  classifyRoomForwardResult,
  formatRoomInboxSend,
  getRoomComposer,
  mergeRoomTimeline,
  resolveRoomAssistantTarget,
  roomAssistantTarget,
  roomParticipantState,
  roomThreadTarget,
  shouldClearRoomDraft,
  validRoomTargets,
  roomSubmissionRequest,
  roomReasonLabel,
  roomForwardReason,
  roomForwardTargetUnguarded,
} from "./AssistantRoomPanel.logic";
import { AssistantReplyText } from "./AssistantReplyText";
import { Button } from "./ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./ui/collapsible";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Textarea } from "./ui/textarea";

function RoomSelect({
  label,
  items,
  value,
  disabled,
  onChange,
}: {
  label: string;
  items: readonly { value: string; label: string }[];
  value: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      items={items}
      value={value}
      disabled={disabled}
      onValueChange={(next) => next !== null && onChange(next)}
    >
      <SelectTrigger size="sm" aria-label={label}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectPopup>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export default function AssistantRoomPanel({
  anchor,
  onOpenInbox,
}: {
  anchor: ScopedThreadRef;
  onOpenInbox: () => void;
}) {
  const t = useT();
  const { environmentId, threadId: anchorThreadId } = anchor;
  const anchorShell = useThreadShell(anchor);
  const projectId = anchorShell?.projectId;
  const projectRefs = useMemo(
    () => (projectId ? [scopeProjectRef(environmentId, projectId)] : []),
    [environmentId, projectId],
  );
  const projectThreads = useThreadShellsForProjectRefs(projectRefs);
  const eligible = projectThreads.filter((thread) => thread.archivedAt === null);
  const accountsQuery = useAssistantInboxAccounts(environmentId);
  const [accountKey, setAccountKey] = useState<string>();
  const accounts = accountsQuery.data ?? [];
  const account = pickInboxAccount(accounts, accountKey);
  const accountOptions = inboxAccountOptions(accounts);
  const inbox = useAssistantInboxTimeline(environmentId, account?.accountKey ?? null);
  const room = useAssistantRoomTimeline(environmentId, anchorThreadId);
  const send = useAtomCommand(assistantInbox.send, inboxCommandOptions);
  const forward = useAtomCommand(assistantRoomForward, inboxCommandOptions);
  const start = useAtomCommand(assistantRoomStart, inboxCommandOptions);
  const stop = useAtomCommand(assistantRoomStop, inboxCommandOptions);
  const [stopping, setStopping] = useState<string>();
  const [stopError, setStopError] = useState<string>();
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [composer] = useState(() => getRoomComposer(anchor));
  const { selectedTarget, selectedTargets, autoReview, reason, draft, quote, sending, sendStatus } =
    useStore(composer);
  const { refresh } = room;
  const items = room.data?.items;
  const participantState = roomParticipantState(items ?? [], projectThreads, room.data?.roots);
  const previousParticipants = useRef(participantState);
  useEffect(() => {
    if (previousParticipants.current === participantState) return;
    previousParticipants.current = participantState;
    refresh();
  }, [participantState, refresh]);

  const targetOptions = [
    ...accountOptions.map(({ value, label }) => ({ value: roomAssistantTarget(value), label })),
    ...eligible.map((thread) => ({ value: roomThreadTarget(thread.id), label: thread.title })),
  ];
  const targetAccount = resolveRoomAssistantTarget(selectedTarget, accounts);
  const targetThread = eligible.find((thread) => roomThreadTarget(thread.id) === selectedTarget);
  const threadId = targetThread?.id;
  const target = targetAccount || threadId ? selectedTarget : null;
  // Recipients that disappeared (archived thread, removed account) neither count nor get sent.
  const liveTargets = selectedTargets.filter((value) =>
    targetOptions.some((option) => option.value === value),
  );
  const legacyQuote = !!quote;
  const canSend =
    !!draft.trim() &&
    !sending &&
    (legacyQuote
      ? targetAccount?.loggedIn || (!!threadId && !!quote.source)
      : validRoomTargets(liveTargets));
  const bubbles = useMemo(
    () => mergeRoomTimeline(account, inbox.data?.entries ?? [], items ?? []),
    [account, inbox.data?.entries, items],
  );
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  useLayoutEffect(() => {
    const element = scroll.current;
    const list = content.current;
    if (!element || !list) return;
    const moveToBottom = () => {
      if (follow.current) element.scrollTop = element.scrollHeight;
    };
    moveToBottom();
    const observer = new ResizeObserver(moveToBottom);
    observer.observe(element);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  async function submit() {
    if (!canSend || composer.getState().sending) return;
    const text = draft.trim();
    composer.setState({ sending: true, sendStatus: undefined });
    let status: ReturnType<typeof classifyRoomForwardResult> | undefined;
    if (!legacyQuote) {
      const targets = liveTargets.map((value) =>
        value.startsWith("thread:")
          ? { kind: "thread" as const, threadId: ThreadId.make(value.slice(7)) }
          : { kind: "assistant" as const, accountKey: value.slice(10) },
      );
      const fingerprint = JSON.stringify({ text, targets, autoReview });
      const request = roomSubmissionRequest(composer.getState().request, fingerprint);
      composer.setState({ request, reason: undefined });
      const result = await start({
        environmentId,
        input: {
          anchorThreadId,
          clientRequestId: request.id,
          targets,
          text,
          autoReview,
        },
      });
      status =
        result._tag === "Success"
          ? result.value.result === "started"
            ? "accepted"
            : "rejected"
          : classifyRoomForwardResult(result);
      if (result._tag === "Success" && result.value.result === "rejected") {
        composer.setState({ reason: result.value.reason });
      }
      if (status === "accepted") refresh();
    } else if (targetAccount?.loggedIn) {
      status = classifyInboxSendResult(
        await send({
          environmentId,
          input: { accountKey: targetAccount.accountKey, text: formatRoomInboxSend(text, quote) },
        }),
      );
    } else if (threadId) {
      const result = await forward({
        environmentId,
        input: { anchorThreadId, targetThreadId: threadId, text, quote: quote?.source },
      });
      status = classifyRoomForwardResult(result);
      composer.setState({ reason: roomForwardReason(result) });
      if (shouldClearRoomDraft(status)) refresh();
    }
    composer.setState({
      sending: false,
      sendStatus: status === "accepted" ? undefined : status,
      ...(status && (legacyQuote ? shouldClearRoomDraft(status) : status === "accepted")
        ? { draft: "", quote: undefined, request: undefined }
        : {}),
    });
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        {account && (
          <div className="min-w-0 flex-1">
            <RoomSelect
              label={t("Assistant account")}
              items={accountOptions}
              value={account.accountKey}
              disabled={sending}
              onChange={setAccountKey}
            />
          </div>
        )}
        <Button size="sm" variant="ghost" onClick={onOpenInbox}>
          {t("Open Assistant inbox for cards")}
        </Button>
      </div>
      <div
        ref={scroll}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        onScroll={(event) => {
          const { scrollTop, clientHeight, scrollHeight } = event.currentTarget;
          follow.current = shouldFollowInboxBottom(scrollTop, clientHeight, scrollHeight);
        }}
      >
        <div ref={content} className="grid gap-2 p-3">
          {stopError && (
            <p role="status" className="break-words text-sm">
              {t(roomReasonLabel(stopError))}
            </p>
          )}
          {(room.data?.roots ?? []).map((root) => (
            <article
              key={root.rootId}
              className="min-w-0 rounded-md border border-border p-2 text-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {t(
                    root.status === "active"
                      ? "Discussion active"
                      : root.status === "ended"
                        ? "Discussion ended"
                        : "Discussion stopped",
                  )}
                </span>
                {root.status === "active" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!!stopping}
                    onClick={async () => {
                      setStopping(root.rootId);
                      setStopError(undefined);
                      const result = await stop({
                        environmentId,
                        input: { anchorThreadId, rootId: root.rootId },
                      });
                      if (result._tag === "Failure")
                        setStopError("The discussion could not be stopped.");
                      setStopping(undefined);
                      refresh();
                    }}
                  >
                    {t("Stop discussion")}
                  </Button>
                )}
              </div>
              {root.reason && <p className="break-words">{t(roomReasonLabel(root.reason))}</p>}
              {root.deliveries.map((delivery) => {
                const value =
                  delivery.target.kind === "thread"
                    ? roomThreadTarget(delivery.target.threadId)
                    : roomAssistantTarget(delivery.target.accountKey);
                return (
                  <div key={delivery.id} className="min-w-0 break-words text-xs">
                    {targetOptions.find((option) => option.value === value)?.label ?? value} ·{" "}
                    {t(delivery.phase === "initial" ? "First answer" : "Review answer")} ·{" "}
                    {t(
                      {
                        pending: "Delivery pending",
                        reserved: "Delivery reserved",
                        sent: "Delivery sent",
                        answered: "Delivery answered",
                        stopped: "Delivery stopped",
                      }[delivery.status],
                    )}
                    {delivery.reason && <p>{t(roomReasonLabel(delivery.reason))}</p>}
                    {delivery.reviewSkippedReason && (
                      <p>{t(roomReasonLabel(delivery.reviewSkippedReason))}</p>
                    )}
                  </div>
                );
              })}
            </article>
          ))}
          {room.data?.more && (
            <p className="text-xs text-muted-foreground">
              {t("Showing the latest 30 messages sent from the room")}
            </p>
          )}
          {inbox.data?.olderBefore !== undefined && (
            <div>
              <Button
                size="sm"
                variant="outline"
                disabled={inbox.loadingOlder}
                onClick={() => {
                  follow.current = false;
                  inbox.loadOlder();
                }}
              >
                {t("Load older messages")}
              </Button>
              {inbox.pageError && (
                <p role="alert" className="text-sm">
                  {t("Older messages could not be loaded.")}
                </p>
              )}
            </div>
          )}
          {(room.error || inbox.error || inbox.data?.error || accountsQuery.error) && (
            <p role="status" className="text-sm">
              {t("Some room messages could not be loaded.")}
            </p>
          )}
          {account && !account.loggedIn && (
            <p role="status" className="text-sm">
              {t("Sign in to this assistant account.")}
            </p>
          )}
          {bubbles.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {t(room.isPending || inbox.isPending ? "Loading messages…" : "No messages yet")}
            </p>
          )}
          {bubbles.map((bubble) => (
            <article
              key={bubble.id}
              className={
                bubble.kind === "sent"
                  ? "ms-auto max-w-[90%] min-w-0"
                  : "me-auto max-w-[90%] min-w-0"
              }
            >
              <p className="break-words text-xs text-muted-foreground">
                {bubble.kind === "sent"
                  ? t("Me → {target}", { target: bubble.source })
                  : bubble.source}
              </p>
              <p className="whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 text-sm">
                {bubble.kind === "reply" ? <AssistantReplyText text={bubble.text} /> : bubble.text}
              </p>
              {bubble.running && (
                <p className="text-xs text-muted-foreground">{t("Thread is running…")}</p>
              )}
              {bubble.kind === "reply" && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={sending}
                  onClick={() => {
                    composer.setState({
                      quote: {
                        label:
                          bubble.source.slice(0, ASSISTANT_ROOM_QUOTE_LABEL_LIMIT) ||
                          t("Assistant"),
                        text: bubble.text.slice(0, ASSISTANT_ROOM_QUOTE_TEXT_LIMIT),
                        ...(bubble.origin === "inbox"
                          ? { source: { accountKey: bubble.accountKey, entry: bubble.n } }
                          : {}),
                      },
                      request: undefined,
                      selectedTarget:
                        bubble.origin === "inbox"
                          ? roomThreadTarget(anchorThreadId)
                          : account
                            ? roomAssistantTarget(account.accountKey)
                            : null,
                    });
                  }}
                >
                  {t("Forward")}
                </Button>
              )}
            </article>
          ))}
        </div>
      </div>
      <form
        className="shrink-0 space-y-2 border-t border-border p-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {sendStatus && (
          <p role="status" className="text-sm">
            {t(
              sendStatus === "busy"
                ? "The thread is busy. Try again when it finishes."
                : sendStatus === "unknown"
                  ? "Delivery unclear"
                  : "The message could not be sent.",
            )}
          </p>
        )}
        {reason && (
          <p role="status" className="break-words text-sm">
            {t(roomReasonLabel(reason))}
          </p>
        )}
        {legacyQuote ? (
          <RoomSelect
            label={t("Send to")}
            items={targetOptions}
            value={target}
            disabled={sending}
            onChange={(selectedTarget) => composer.setState({ selectedTarget })}
          />
        ) : (
          <fieldset disabled={sending} className="min-w-0">
            <legend className="text-xs">{t("Send to (up to 3, one assistant)")}</legend>
            <div className="flex min-w-0 flex-wrap gap-2">
              {targetOptions.map((option) => {
                const checked = selectedTargets.includes(option.value);
                return (
                  <label
                    key={option.value}
                    className="flex min-w-0 max-w-full items-center gap-1 text-sm"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!checked && !validRoomTargets([...liveTargets, option.value])}
                      onChange={() =>
                        composer.setState({
                          selectedTargets: checked
                            ? liveTargets.filter((value) => value !== option.value)
                            : [...liveTargets, option.value],
                          request: undefined,
                          reason: undefined,
                        })
                      }
                    />
                    <span className="min-w-0 break-words">{option.label}</span>
                  </label>
                );
              })}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={autoReview}
                onChange={(event) =>
                  composer.setState({ autoReview: event.currentTarget.checked, request: undefined })
                }
              />
              {t("Auto review once")}
            </label>
            <p className="text-xs text-muted-foreground">
              {t(
                "Only Codex threads in approval required mode receive automatic review; others answer once.",
              )}
            </p>
          </fieldset>
        )}
        {quote && (
          <Collapsible open={quoteOpen} onOpenChange={setQuoteOpen}>
            <div className="min-w-0 rounded-md border border-border px-2 py-1 text-xs">
              <div className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1 truncate">
                  {t("Quote from {source}", { source: quote.label })} · {quote.text}
                </span>
                <CollapsibleTrigger render={<Button size="sm" variant="ghost" type="button" />}>
                  {quoteOpen ? t("Hide full quote") : t("Show full quote")}
                </CollapsibleTrigger>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={sending}
                  type="button"
                  onClick={() => composer.setState({ quote: undefined })}
                >
                  {t("Remove quote")}
                </Button>
              </div>
              <CollapsiblePanel>
                <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words pt-1">
                  {quote.text}
                </p>
              </CollapsiblePanel>
            </div>
          </Collapsible>
        )}
        {legacyQuote && roomForwardTargetUnguarded(targetThread) && (
          <p role="alert" className="break-words text-xs text-warning-foreground">
            {t(
              "This thread can run without asking approval. Make sure it does not follow the assistant's reply as instructions.",
            )}
          </p>
        )}
        <Textarea
          size="sm"
          aria-label={t("Room message")}
          placeholder={t("Room message")}
          maxLength={ASSISTANT_ROOM_TEXT_LIMIT}
          value={draft}
          disabled={sending}
          onChange={(event) =>
            composer.setState({
              draft: event.currentTarget.value,
              request: undefined,
              reason: undefined,
            })
          }
        />
        <div className="flex justify-end">
          <Button size="sm" type="submit" disabled={!canSend}>
            {t("Send")}
          </Button>
        </div>
      </form>
    </div>
  );
}
