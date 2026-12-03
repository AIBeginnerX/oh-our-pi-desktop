import type { ServerProvider, ThreadId } from "@t3tools/contracts";
import type {
  EnvironmentThread,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { isCrewThreadTitle } from "@t3tools/shared/crew";
import {
  LIMIT_RESUME_ACTIVITY,
  decideLimitResume,
  type LimitResumeFacts,
} from "@t3tools/shared/limitResume";

/** Only these providers' usage-limit failures carry the marker the server resumes from. */
const LIMIT_RESUME_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);

export function supportsLimitResume(driver: string | undefined): boolean {
  return driver !== undefined && LIMIT_RESUME_DRIVERS.has(driver);
}

export function showsLimitResumeControl(supported: boolean, enabled: boolean): boolean {
  return supported || enabled;
}

/** What the open thread's automatic continue is doing, for the chip and the banner action. */
export type LimitResumeView =
  | { readonly kind: "idle" }
  | { readonly kind: "armed"; readonly at: number }
  | { readonly kind: "unknown-reset" }
  /** The reset has passed; the server sends the continue within about a minute. */
  | { readonly kind: "continuing" }
  | { readonly kind: "expired" };

type LimitResumeShell = Pick<
  EnvironmentThreadShell,
  | "archivedAt"
  | "title"
  | "session"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "modelSelection"
  | "latestTurn"
>;

/**
 * The decision input, built the way the server builds it. `enabled` is always true: the view
 * reads the thread's limit state whether or not the user has switched the feature on, so the
 * banner can offer it at the moment of failure.
 */
export function buildLimitResumeFacts(
  threadId: ThreadId,
  shell: LimitResumeShell,
  detail: Pick<EnvironmentThread, "activities" | "messages">,
  provider: Pick<ServerProvider, "usageLimits"> | undefined,
): LimitResumeFacts {
  return {
    threadId,
    enabled: true,
    archived: shell.archivedAt !== null,
    crewMember: isCrewThreadTitle(shell.title),
    sessionStatus: shell.session?.status ?? null,
    pendingRequest: shell.hasPendingApprovals || shell.hasPendingUserInput,
    modelInstanceId: shell.modelSelection.instanceId,
    model: shell.modelSelection.model,
    sessionInstanceId: shell.session?.providerInstanceId ?? null,
    latestTurn: shell.latestTurn,
    activities: detail.activities,
    messages: detail.messages,
    windows: provider?.usageLimits?.windows ?? [],
  };
}

export function describeLimitResume(facts: LimitResumeFacts, nowMs: number): LimitResumeView {
  // Read as if on: the limit state is what the banner offers the switch for.
  const decision = decideLimitResume({ ...facts, enabled: true }, nowMs);
  switch (decision.kind) {
    case "armed":
      return { kind: "armed", at: decision.at };
    case "unknown-reset":
      return { kind: "unknown-reset" };
    case "fire":
      return { kind: "continuing" };
    case "expired":
      return { kind: "expired" };
    case "done": {
      // The server records an expiry once, after which the decision reads as handled.
      const turnId = facts.latestTurn?.turnId;
      const expired = facts.activities.some(
        (activity) =>
          activity.kind === LIMIT_RESUME_ACTIVITY.expired &&
          turnId !== undefined &&
          activity.turnId === turnId,
      );
      return expired ? { kind: "expired" } : { kind: "idle" };
    }
    default:
      return { kind: "idle" };
  }
}

/** A switch is worth offering while a continue is still possible for the failed turn. */
export function offersLimitResume(view: LimitResumeView): boolean {
  return view.kind === "armed" || view.kind === "unknown-reset" || view.kind === "continuing";
}

/** Clock time in `locale` (the UI language), with the weekday when it is not today. */
export function formatLimitResumeTime(at: number, nowMs: number, locale: string): string {
  const date = new Date(at);
  const sameDay = date.toDateString() === new Date(nowMs).toDateString();
  return date.toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
    ...(sameDay ? {} : { weekday: "short" as const }),
  });
}

/**
 * The English message key for the state, and the time it names. While the switch is off nothing
 * will be sent, so the text only reports the limit; the armed time includes the server's grace
 * and spread, hence "around".
 */
export function limitResumeMessage(
  view: LimitResumeView,
  enabled: boolean,
): { readonly text: string; readonly at?: number } | null {
  switch (view.kind) {
    case "armed":
      return enabled
        ? { text: "Continues at {time}", at: view.at }
        : { text: "The limit resets around {time}", at: view.at };
    case "continuing":
      return { text: enabled ? "Continuing now" : "The limit has reset" };
    case "unknown-reset":
      return { text: "Limit reset time unknown" };
    case "expired":
      return enabled ? { text: "Not continued: the limit reset too long ago" } : null;
    case "idle":
      return null;
  }
}
