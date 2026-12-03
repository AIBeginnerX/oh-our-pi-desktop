import type { EnvironmentId, ServerProvider, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { TimerResetIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useT } from "~/i18n";
import { useUiLanguage } from "~/state/menuLanguage";
import { cn } from "~/lib/utils";
import { useThreadDetail, useThreadShell } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  buildLimitResumeFacts,
  describeLimitResume,
  formatLimitResumeTime,
  limitResumeMessage,
  offersLimitResume,
  showsLimitResumeControl,
  supportsLimitResume,
  type LimitResumeView,
} from "~/threadLimitResume";

import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";

/**
 * The open thread's automatic-continue setting and what it will do. `supported` is false for a
 * provider whose limit failures carry no marker, or while the provider is unknown. The chip
 * still allows turning off a stored setting. The view is read when the thread's facts change; the
 * server's own events (the continue turn, the expiry note) are what move it past a deadline.
 */
function useThreadLimitResume(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  providers: ReadonlyArray<ServerProvider>,
) {
  const threadRef = useMemo(
    () => scopeThreadRef(environmentId, threadId),
    [environmentId, threadId],
  );
  const shell = useThreadShell(threadRef);
  const detail = useThreadDetail(threadRef);
  const enabled = useEnvironmentSettings(environmentId, (value) =>
    value.limitResumeThreads.includes(threadId),
  );
  const t = useT();
  const updateSettings = useAtomCommand(
    serverEnvironment.updateSettings,
    "thread limit resume update",
  );
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const provider = providers.find((entry) => entry.instanceId === shell?.modelSelection.instanceId);
  const supported = shell !== null && supportsLimitResume(provider?.driver);

  const view = useMemo((): LimitResumeView => {
    if (!supported || shell === null || detail === null) return { kind: "idle" };
    return describeLimitResume(
      buildLimitResumeFacts(threadId, shell, detail, provider),
      Date.now(),
    );
  }, [supported, shell, detail, provider, threadId]);

  // No optimistic state: the switch moves when the server confirms, and stays locked until then
  // so a double tap cannot send two opposite requests.
  const setEnabled = async (next: boolean) => {
    if (savingRef.current || (next && !supported)) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const result = await updateSettings({
        environmentId,
        input: { patch: { limitResumeThread: { threadId, enabled: next } } },
      });
      if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "warning",
          title: t("Could not save the auto-continue setting."),
        });
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  return { supported, enabled, saving, view, setEnabled };
}

/** The state in words, or null when there is nothing to say. */
function useViewText(view: LimitResumeView, enabled: boolean): string | null {
  const t = useT();
  const language = useUiLanguage();
  const message = limitResumeMessage(view, enabled);
  if (message === null) return null;
  return t(
    message.text,
    message.at === undefined
      ? undefined
      : { time: formatLimitResumeTime(message.at, Date.now(), language) },
  );
}

/**
 * Quiet entry in the composer strip: an icon alone while the feature is off, the state in words
 * while it is on. The popup holds the switch, so it works the same with a finger as with a mouse.
 */
export function LimitResumeChip(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providers: ReadonlyArray<ServerProvider>;
}) {
  const t = useT();
  const { supported, enabled, saving, view, setEnabled } = useThreadLimitResume(
    props.environmentId,
    props.threadId,
    props.providers,
  );
  const text = useViewText(view, enabled);
  if (!showsLimitResumeControl(supported, enabled)) return null;

  const needsAttention = view.kind === "unknown-reset" || view.kind === "expired";
  return (
    <Popover>
      <PopoverTrigger
        render={
          <ComposerControl
            aria-label={enabled ? t("Auto-continue on") : t("Auto-continue after a usage limit")}
            className="shrink-0"
          />
        }
      >
        <ComposerControlIcon icon={TimerResetIcon} />
        {enabled ? (
          <span className={cn("text-xs text-foreground", needsAttention && "text-warning")}>
            {text ?? t("Auto-continue on")}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-72">
        <div className="flex flex-col gap-3">
          <div>
            <PopoverTitle>{t("Auto-continue")}</PopoverTitle>
            <div className="text-xs text-muted-foreground">
              {supported
                ? t(
                    "When a usage limit stops this chat, OOP sends “continue” once the limit resets. Off unless you turn it on here.",
                  )
                : t("Auto-continue does not apply to this provider.")}
            </div>
          </div>
          <label className="flex items-center justify-between gap-3 text-sm">
            <span>{t("Continue automatically when the limit resets")}</span>
            <Switch
              size="sm"
              checked={enabled}
              disabled={saving}
              onCheckedChange={(next) => void setEnabled(next)}
            />
          </label>
          {text !== null ? <div className="text-xs text-muted-foreground">{text}</div> : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/**
 * The way in at the moment of failure: shown while the thread's latest turn ended on a usage
 * limit that a continue could still answer, whether or not the switch is on.
 */
export function LimitResumeBanner(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providers: ReadonlyArray<ServerProvider>;
}) {
  const t = useT();
  const { supported, enabled, saving, view, setEnabled } = useThreadLimitResume(
    props.environmentId,
    props.threadId,
    props.providers,
  );
  const text = useViewText(view, enabled);
  if (!supported || !offersLimitResume(view)) return null;

  return (
    <div className="pointer-events-auto mx-auto w-fit max-w-[min(48rem,calc(100%-2rem))] pt-2">
      <Alert variant="info" surface="glass" controlAlignment="first-line">
        <TimerResetIcon />
        <AlertDescription>
          <div className="space-y-0.5">
            <p>{t("Continue automatically when the limit resets")}</p>
            {text !== null ? <p className="text-muted-foreground">{text}</p> : null}
          </div>
        </AlertDescription>
        <AlertAction>
          <Switch
            size="sm"
            checked={enabled}
            disabled={saving}
            onCheckedChange={(next) => void setEnabled(next)}
            aria-label={t("Continue automatically when the limit resets")}
          />
        </AlertAction>
      </Alert>
    </div>
  );
}
