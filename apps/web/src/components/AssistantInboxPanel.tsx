import { Link } from "@tanstack/react-router";
import {
  type AssistantInboxAccount,
  type AssistantInboxCard,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { useLayoutEffect, useRef, useState } from "react";

import { runtimeModeCeilingCauseMessage } from "./chat/runtimeModeCeiling.logic";
import { useT } from "~/i18n";
import {
  assistantInbox,
  inboxCommandOptions,
  useAssistantInboxAccounts,
  useAssistantInboxTimeline,
} from "~/state/assistantInbox";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  inboxAccountOptions,
  otherAccountActivity,
  pickInboxAccount,
  classifyInboxSendResult,
  restoreFailedInboxSend,
  shouldFollowInboxBottom,
  watchesOtherAccounts,
} from "./AssistantInboxPanel.logic";
import { AssistantReplyText } from "./AssistantReplyText";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Textarea } from "./ui/textarea";
import { useAccountListRefresh } from "./useAccountListRefresh";

// Unsent main messages per environment and account, kept only while the page is open.
// Card answers and login codes never go here.
const messageDrafts = new Map<string, string>();

const exchangeLabels = {
  sending: "Sending",
  waiting: "Waiting",
  send_unknown: "Delivery unclear",
  needs_input: "Needs input",
  replied: "Replied",
  mixed: "Also sent from the app",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
  orphaned: "Disconnected",
} as const;

const cancellable = new Set([
  "sending",
  "waiting",
  "send_unknown",
  "needs_input",
  "replied",
  "mixed",
]);

function AccountSettingsLink({ environmentId }: { environmentId: EnvironmentId }) {
  const t = useT();
  return (
    <Link
      className="underline underline-offset-2"
      to="/settings/integrations"
      search={{ machine: environmentId }}
      hash="assistant-inbox"
    >
      {t("Assistant inbox settings")}
    </Link>
  );
}

function InboxCard({
  card,
  environmentId,
  accountKey,
}: {
  card: AssistantInboxCard;
  environmentId: EnvironmentId;
  accountKey: string;
}) {
  const t = useT();
  const answer = useAtomCommand(assistantInbox.answer, inboxCommandOptions);
  const [status, setStatus] = useState<"idle" | "pending" | "accepted" | "rejected" | "unknown">(
    "idle",
  );
  const [limitMessage, setLimitMessage] = useState<string | null>(null);
  const busy = status === "pending" || status === "accepted" || status === "unknown";
  const secret = /otp|verification|code|password|pin/i.test(card.kind);
  const choices = card.kind === "choice" && card.options.length > 0;
  const acceptsText = card.kind === "text" || secret;
  const field = useRef<HTMLInputElement>(null);

  async function submit(response: { choice: number } | { text: Redacted.Redacted<string> }) {
    setStatus("pending");
    const result = await answer({
      environmentId,
      input: { accountKey, cardN: card.n, ...response },
    });
    setStatus(result._tag === "Success" ? result.value.result : "rejected");
    setLimitMessage(
      result._tag === "Success" ? null : runtimeModeCeilingCauseMessage(result.cause),
    );
  }

  return (
    <article className="grid gap-2 rounded-lg border border-border p-3 text-sm">
      {card.text && <p className="whitespace-pre-wrap break-words">{card.text}</p>}
      {choices && (
        <div className="flex flex-wrap gap-2">
          {card.options.map((option, index) => (
            <div className="min-w-0" key={`${option}:${index + 1}`}>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void submit({ choice: index + 1 })}
              >
                <span className="whitespace-normal break-all text-start">
                  {index + 1}. {option}
                </span>
              </Button>
            </div>
          ))}
        </div>
      )}
      {acceptsText && (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const input = field.current;
            if (busy || !input || !input.value.trim()) return;
            const text = Redacted.make(input.value);
            input.value = "";
            void submit({ text });
          }}
        >
          <div className="min-w-0 flex-1">
            <Input
              ref={field}
              type={secret ? "password" : "text"}
              autoComplete="off"
              aria-label={t("Card answer")}
              required
              disabled={busy}
            />
          </div>
          <Button type="submit" size="sm" disabled={busy}>
            {t("Answer")}
          </Button>
        </form>
      )}
      {!choices && !acceptsText && (
        <p className="text-muted-foreground">{t("This card requires another way to answer.")}</p>
      )}
      {status === "rejected" && (
        <p role="alert">{limitMessage ? t(limitMessage) : t("The answer could not be sent.")}</p>
      )}
      {status === "unknown" && <p role="status">{t("Delivery unclear")}</p>}
      {status === "accepted" && <p role="status">{t("Answer sent")}</p>}
    </article>
  );
}

function InboxTimeline({
  account,
  environmentId,
}: {
  account: typeof AssistantInboxAccount.Type;
  environmentId: EnvironmentId;
}) {
  const t = useT();
  const { accountKey } = account;
  const timeline = useAssistantInboxTimeline(environmentId, accountKey);
  const send = useAtomCommand(assistantInbox.send, inboxCommandOptions);
  const cancel = useAtomCommand(assistantInbox.cancel, inboxCommandOptions);
  const draftKey = JSON.stringify([environmentId, accountKey]);
  const [draft, setDraftState] = useState(() => messageDrafts.get(draftKey) ?? "");
  const setDraft = (text: string) => {
    if (text) messageDrafts.set(draftKey, text);
    else messageDrafts.delete(draftKey);
    setDraftState(text);
  };
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [sendStatus, setSendStatus] = useState<"rejected" | "unknown" | null>(null);
  const [sendLimitMessage, setSendLimitMessage] = useState<string | null>(null);
  const [cancelFailed, setCancelFailed] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const entries = timeline.data?.entries;
  const cards = timeline.data?.cards;
  const exchange = timeline.data ? timeline.data.exchange : account.exchange;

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
    if (sending || !draft.trim()) return;
    const text = draft;
    setDraft("");
    setSending(true);
    setSendStatus(null);
    const result = await send({ environmentId, input: { accountKey, text } });
    const status = classifyInboxSendResult(result);
    setSendLimitMessage(
      result._tag === "Success" ? null : runtimeModeCeilingCauseMessage(result.cause),
    );
    // Read the map, not state: the user may have switched accounts while this send ran.
    setDraft(restoreFailedInboxSend(messageDrafts.get(draftKey) ?? "", text, status));
    if (status !== "accepted") setSendStatus(status);
    setSending(false);
  }

  return (
    <>
      {exchange && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <Badge variant="secondary">{t(exchangeLabels[exchange.status])}</Badge>
          {cancellable.has(exchange.status) && (
            <Button
              size="sm"
              variant="outline"
              disabled={cancelling}
              onClick={async () => {
                setCancelFailed(false);
                setCancelling(true);
                const result = await cancel({
                  environmentId,
                  input: { exchangeId: exchange.exchangeId },
                });
                setCancelFailed(result._tag !== "Success");
                setCancelling(false);
              }}
            >
              {t("Cancel")}
            </Button>
          )}
          {cancelFailed && (
            <p role="alert" className="text-xs">
              {t("The exchange could not be cancelled.")}
            </p>
          )}
        </div>
      )}
      {!account.loggedIn || account.error || timeline.data?.error || timeline.error ? (
        <div role="status" className="shrink-0 border-b border-border px-3 py-2 text-sm">
          <p>
            {t(
              !account.loggedIn
                ? "Sign in to this assistant account."
                : "The assistant account needs attention.",
            )}
          </p>
          <AccountSettingsLink environmentId={environmentId} />
        </div>
      ) : null}
      <div
        ref={scroll}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        onScroll={(event) => {
          const { scrollTop, clientHeight, scrollHeight } = event.currentTarget;
          follow.current = shouldFollowInboxBottom(scrollTop, clientHeight, scrollHeight);
        }}
      >
        <div ref={content} className="grid gap-2 p-3">
          {timeline.data?.olderBefore !== undefined && (
            <div>
              <Button
                size="sm"
                variant="outline"
                disabled={timeline.loadingOlder}
                onClick={() => {
                  follow.current = false;
                  timeline.loadOlder();
                }}
              >
                {t("Load older messages")}
              </Button>
              {timeline.pageError && (
                <p role="alert" className="text-sm">
                  {t("Older messages could not be loaded.")}
                </p>
              )}
            </div>
          )}
          {timeline.isPending && !timeline.data && (
            <p role="status" className="text-sm">
              {t("Loading messages…")}
            </p>
          )}
          {timeline.data && !entries?.length && !cards?.length && (
            <p className="text-sm text-muted-foreground">{t("No messages yet")}</p>
          )}
          {entries?.map((entry) => {
            if (!entry.text) return null;
            if (entry.kind === "progress") {
              return (
                <p
                  key={entry.n}
                  className="whitespace-pre-wrap break-words text-xs text-muted-foreground"
                >
                  {entry.text}
                </p>
              );
            }
            // Cards render below; results and phases only drive the status line.
            if (entry.kind !== "sent" && entry.kind !== "reply") return null;
            const own = entry.kind === "sent";
            return (
              <div key={entry.n} className={own ? "ms-auto max-w-[90%]" : "me-auto max-w-[90%]"}>
                <p className="text-xs text-muted-foreground">{t(own ? "Me" : "Assistant")}</p>
                <p className="whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 text-sm">
                  {entry.kind === "reply" ? <AssistantReplyText text={entry.text} /> : entry.text}
                </p>
              </div>
            );
          })}
          {cards?.map((card) => (
            <InboxCard
              key={card.n}
              card={card}
              environmentId={environmentId}
              accountKey={accountKey}
            />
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
              sendStatus === "unknown"
                ? "Delivery unclear"
                : (sendLimitMessage ?? "The message could not be sent."),
            )}
          </p>
        )}
        <Textarea
          size="sm"
          aria-label={t("Message the assistant")}
          placeholder={t("Message the assistant")}
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
        />
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={sending || !account.loggedIn || !draft.trim()}>
            {t("Send")}
          </Button>
        </div>
      </form>
    </>
  );
}

export default function AssistantInboxPanel({ environmentId }: { environmentId: EnvironmentId }) {
  const t = useT();
  const query = useAssistantInboxAccounts(environmentId);
  const [selectedKey, setSelectedKey] = useState<string>();
  const accounts = [...(query.data ?? [])].sort(
    (a, b) => Number(b.isDefault) - Number(a.isDefault),
  );
  const account = pickInboxAccount(accounts, selectedKey);
  const accountOptions = inboxAccountOptions(accounts);
  const otherActivity = otherAccountActivity(accounts, account?.accountKey);
  const watching = watchesOtherAccounts(accounts, account?.accountKey);
  useAccountListRefresh(query, watching);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      {account ? (
        <>
          <div className="shrink-0 border-b border-border px-3 py-2">
            <Select
              items={accountOptions}
              value={account.accountKey}
              onValueChange={(value) => setSelectedKey(value ?? undefined)}
            >
              <SelectTrigger size="sm" aria-label={t("Assistant account")}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {accountOptions.map((entry) => (
                  <SelectItem key={entry.value} value={entry.value}>
                    {entry.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {otherActivity.length > 0 && (
              <div
                role="group"
                aria-label={t("Other accounts in progress")}
                className="mt-2 flex flex-wrap gap-1"
              >
                {otherActivity.map((item) => (
                  <Button
                    key={item.accountKey}
                    size="xs"
                    variant={item.needsInput ? "warning-outline" : "outline"}
                    onClick={() => setSelectedKey(item.accountKey)}
                  >
                    {item.label} · {t(exchangeLabels[item.status])}
                  </Button>
                ))}
              </div>
            )}
          </div>
          <InboxTimeline
            key={JSON.stringify([environmentId, account.accountKey])}
            environmentId={environmentId}
            account={account}
          />
        </>
      ) : (
        <div className="space-y-2 p-3 text-sm">
          <p role="status">
            {t(
              query.error
                ? "Assistant accounts could not be loaded."
                : query.isSuccess
                  ? "No assistant accounts yet."
                  : "Loading assistant accounts…",
            )}
          </p>
          <AccountSettingsLink environmentId={environmentId} />
        </div>
      )}
    </div>
  );
}
