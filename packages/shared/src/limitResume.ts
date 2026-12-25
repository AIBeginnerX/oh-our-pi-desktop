import {
  USAGE_LIMIT_ERROR_CODE,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";

/**
 * A thread listed in `limitResumeThreads` continues by itself, once, after the usage limit that
 * failed its latest turn has reset. The decision is a pure function of persisted facts, so the
 * server, the web, and the terminal read the same answer and a restart can neither lose nor
 * repeat a resume: the only record the server writes is the activity naming the turn it resumed
 * and the message it sends. A record whose message never landed is sent again, as that message.
 */

/** Activity kinds the server appends for a limited turn; payloads carry `turnId`. */
export const LIMIT_RESUME_ACTIVITY = {
  /** Appended before the continue turn is sent. Payload: `turnId`, `messageId`, `resetsAt`. */
  resumed: "usage-limit.resumed",
  /** The reset passed too long ago to continue. Payload: `turnId`, `resetsAt`. */
  expired: "usage-limit.expired",
  switched: "usage-limit.switched",
} as const;

/** The only text sent. */
export const LIMIT_RESUME_PROMPT = "continue";

/** Waited after the reset, so a provider that frees quota a moment late is not hit again. */
export const LIMIT_RESUME_GRACE_MS = 30_000;

/** Threads spread over this long after the grace, so one account's threads do not resume at once. */
export const LIMIT_RESUME_SPREAD_MS = 60_000;

/** A reset older than this is not resumed; the user has likely moved on. */
export const LIMIT_RESUME_MAX_LATE_MS = 24 * 60 * 60 * 1000;

/** Stable per-thread delay in `[0, LIMIT_RESUME_SPREAD_MS)` (FNV-1a over the thread id). */
export function limitResumeOffsetMs(threadId: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < threadId.length; index++) {
    hash = Math.imul(hash ^ threadId.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash % LIMIT_RESUME_SPREAD_MS;
}

export const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

export function windowAppliesToModel(
  window: Pick<ServerProviderUsageWindow, "modelFamilies">,
  modelWords: ReadonlySet<string>,
): boolean {
  return (
    window.modelFamilies === undefined ||
    window.modelFamilies.some((family) => modelWords.has(wordsOf(family)[0] ?? ""))
  );
}

/**
 * The latest reset, in epoch milliseconds, among the full windows that name one; null when none.
 * A reset already behind the clock still counts: only the latest matters, and the resume waits
 * its grace after that one, so a window that just reset must not shorten the wait. A window that names model families counts only when one names `model`, the way
 * the Crew reads them: a limit on another family holds nothing back here.
 */
export function latestFullWindowReset(
  windows: ReadonlyArray<
    Pick<ServerProviderUsageWindow, "usedPercent" | "resetsAt" | "modelFamilies">
  >,
  model: string,
): number | null {
  const words = new Set(wordsOf(model));
  let latest: number | null = null;
  for (const window of windows) {
    if (window.usedPercent < 100 || window.resetsAt === undefined) continue;
    const resetsAt = Date.parse(window.resetsAt);
    if (!Number.isFinite(resetsAt)) continue;
    if (!windowAppliesToModel(window, words)) continue;
    if (latest === null || resetsAt > latest) latest = resetsAt;
  }
  return latest;
}

/** What the decision reads. The server builds it from the thread shell and detail. */
export interface LimitResumeFacts {
  readonly threadId: string;
  /** The thread is listed in `limitResumeThreads`. */
  readonly enabled: boolean;
  readonly archived: boolean;
  /** A crew member thread; the Crew moves its task to another model itself. */
  readonly crewMember: boolean;
  readonly sessionStatus: string | null;
  /** An approval or a user-input request waits for the user. */
  readonly pendingRequest: boolean;
  /** The provider instance the thread would run its next turn on. */
  readonly modelInstanceId: string;
  readonly model: string;
  /** The provider instance of the session that ran the latest turn, when there is one. */
  readonly sessionInstanceId: string | null;
  readonly latestTurn: {
    readonly turnId: string;
    readonly state: string;
    readonly requestedAt: string;
    readonly completedAt: string | null;
  } | null;
  /** At least the `runtime.error` and `usage-limit.*` activities. */
  readonly activities: ReadonlyArray<{
    readonly kind: string;
    readonly turnId: string | null;
    readonly payload: unknown;
  }>;
  readonly messages: ReadonlyArray<{
    readonly id: string;
    readonly role: string;
    readonly createdAt: string;
  }>;
  /** The usage windows of the provider instance the thread runs on. */
  readonly windows: ReadonlyArray<
    Pick<ServerProviderUsageWindow, "usedPercent" | "resetsAt" | "modelFamilies">
  >;
}

export type LimitResumeBlock =
  | "archived"
  | "crew-member"
  | "busy"
  | "pending-request"
  | "provider-changed"
  | "user-replied";

export type LimitResumeDecision =
  /** The thread is not opted in. */
  | { readonly kind: "off" }
  /** The latest turn did not end on a usage limit. */
  | { readonly kind: "not-limited" }
  /** The limit stopped the turn but names no reset, so nothing is scheduled. */
  | { readonly kind: "unknown-reset"; readonly turnId: string }
  /** Waiting; `at` is when the continue is sent, in epoch milliseconds. */
  | {
      readonly kind: "armed";
      readonly turnId: string;
      readonly at: number;
      readonly resetsAt: string;
    }
  /**
   * Send the continue now. `messageId` is set only for a re-send: the resume was recorded for this
   * turn but its message never landed (the server stopped in between), so send that same message.
   */
  | {
      readonly kind: "fire";
      readonly turnId: string;
      readonly resetsAt: string;
      readonly messageId?: string;
    }
  /** Too late to continue; the server records it once. */
  | { readonly kind: "expired"; readonly turnId: string; readonly resetsAt: string }
  /** Resumed or expired already, or the user message already had its one resume. */
  | { readonly kind: "done" }
  /** Something else owns the thread now; nothing is sent. */
  | { readonly kind: "blocked"; readonly reason: LimitResumeBlock };

function read(payload: unknown, key: string): unknown {
  return typeof payload === "object" && payload !== null && key in payload
    ? Reflect.get(payload, key)
    : undefined;
}

/** The reset the latest turn's usage-limit error named, and whether it ended on one at all. */
function limitOfTurn(
  facts: LimitResumeFacts,
  turnId: string,
): { readonly resetsAt: string | null } | null {
  let found: { readonly resetsAt: string | null } | null = null;
  for (const activity of facts.activities) {
    if (activity.kind !== "runtime.error" || activity.turnId !== turnId) continue;
    if (read(activity.payload, "code") !== USAGE_LIMIT_ERROR_CODE) continue;
    const resetsAt = read(activity.payload, "resetsAt");
    found = {
      resetsAt:
        typeof resetsAt === "string" && Number.isFinite(Date.parse(resetsAt)) ? resetsAt : null,
    };
  }
  return found;
}

/**
 * What to do about `facts`' latest turn at `now` (epoch milliseconds). At most one resume per
 * user message: a message that already got its automatic continue never gets another, even when
 * that one hit the limit again.
 */
export function decideLimitResume(facts: LimitResumeFacts, now: number): LimitResumeDecision {
  if (!facts.enabled) return { kind: "off" };
  const turn = facts.latestTurn;
  if (turn === null || turn.state !== "error") return { kind: "not-limited" };
  const limit = limitOfTurn(facts, turn.turnId);
  if (limit === null) return { kind: "not-limited" };

  const ownMessageIds = new Set<string>();
  const knownMessageIds = new Set(facts.messages.map((message) => message.id));
  // The continue recorded for this turn whose message never landed, when there is one.
  let unsentMessageId: string | null = null;
  for (const activity of facts.activities) {
    if (
      activity.kind !== LIMIT_RESUME_ACTIVITY.resumed &&
      activity.kind !== LIMIT_RESUME_ACTIVITY.expired &&
      activity.kind !== LIMIT_RESUME_ACTIVITY.switched
    ) {
      continue;
    }
    const messageId = read(activity.payload, "messageId");
    if (activity.turnId === turn.turnId || read(activity.payload, "turnId") === turn.turnId) {
      if (
        activity.kind === LIMIT_RESUME_ACTIVITY.resumed &&
        typeof messageId === "string" &&
        !knownMessageIds.has(messageId)
      ) {
        unsentMessageId = messageId;
        continue;
      }
      return { kind: "done" };
    }
    if (activity.kind === LIMIT_RESUME_ACTIVITY.resumed && typeof messageId === "string") {
      ownMessageIds.add(messageId);
    }
  }

  if (facts.archived) return { kind: "blocked", reason: "archived" };
  if (facts.crewMember) return { kind: "blocked", reason: "crew-member" };
  if (facts.sessionStatus === "running" || facts.sessionStatus === "starting") {
    return { kind: "blocked", reason: "busy" };
  }
  if (facts.pendingRequest) return { kind: "blocked", reason: "pending-request" };
  if (facts.sessionInstanceId !== null && facts.sessionInstanceId !== facts.modelInstanceId) {
    return { kind: "blocked", reason: "provider-changed" };
  }
  const stoppedAt = Date.parse(turn.completedAt ?? turn.requestedAt);
  const userMessages = facts.messages
    .filter((message) => message.role === "user")
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  if (userMessages.some((message) => Date.parse(message.createdAt) > stoppedAt)) {
    return { kind: "blocked", reason: "user-replied" };
  }

  // Resumes since the last message the user wrote.
  let sent = 0;
  for (const message of userMessages) sent = ownMessageIds.has(message.id) ? sent + 1 : 0;
  if (sent >= 1) return { kind: "done" };

  if (limit.resetsAt === null) return { kind: "unknown-reset", turnId: turn.turnId };
  const resetsAtMs = Date.parse(limit.resetsAt);
  const deadline = resetsAtMs + LIMIT_RESUME_MAX_LATE_MS;
  if (unsentMessageId !== null) {
    // The wait already passed when this was recorded; only the deadline can still say no.
    return now > deadline
      ? { kind: "expired", turnId: turn.turnId, resetsAt: limit.resetsAt }
      : {
          kind: "fire",
          turnId: turn.turnId,
          resetsAt: limit.resetsAt,
          messageId: unsentMessageId,
        };
  }
  // A window still full after the named reset (the weekly one behind the five-hour one) holds the
  // resume back until it resets too.
  const reset = Math.max(resetsAtMs, latestFullWindowReset(facts.windows, facts.model) ?? 0);
  const at = reset + LIMIT_RESUME_GRACE_MS + limitResumeOffsetMs(facts.threadId);
  if (now > deadline || at > deadline) {
    return { kind: "expired", turnId: turn.turnId, resetsAt: limit.resetsAt };
  }
  return now >= at
    ? { kind: "fire", turnId: turn.turnId, resetsAt: limit.resetsAt }
    : { kind: "armed", turnId: turn.turnId, at, resetsAt: limit.resetsAt };
}

/** Try an alternate Claude subscription before waiting for the current account's reset. */
export function decideAccountSwitch<
  Provider extends Pick<
    ServerProvider,
    "instanceId" | "driver" | "enabled" | "status" | "auth" | "usageLimits"
  >,
>(
  facts: LimitResumeFacts,
  enabled: boolean,
  driver: string,
  providers: ReadonlyArray<Provider>,
  now: number,
): Provider | null {
  if (!enabled || driver !== "claudeAgent") return null;
  // Waiting on this account is limitResume's call; switching only asks whether this account is
  // still limited now and whether the turn stopped recently, so a long weekly window that rules
  // out waiting does not rule out switching, and the grace after a reset is not a limit.
  const eligibility = decideLimitResume({ ...facts, enabled: true }, now);
  if (
    eligibility.kind !== "armed" &&
    eligibility.kind !== "unknown-reset" &&
    eligibility.kind !== "expired"
  )
    return null;
  const turn = facts.latestTurn;
  if (turn === null) return null;
  if (now - Date.parse(turn.completedAt ?? turn.requestedAt) > LIMIT_RESUME_MAX_LATE_MS) {
    return null;
  }
  if (eligibility.kind !== "unknown-reset") {
    const heldUntil = Math.max(
      Date.parse(eligibility.resetsAt),
      latestFullWindowReset(facts.windows, facts.model) ?? 0,
    );
    if (now >= heldUntil) return null;
  }

  // If the automatic turn also hits a limit, keep the new account and allow the usual reset wait.
  const lastUserMessage = facts.messages.findLast((message) => message.role === "user");
  if (
    lastUserMessage &&
    facts.activities.some(
      (activity) =>
        activity.kind === LIMIT_RESUME_ACTIVITY.switched &&
        read(activity.payload, "messageId") === lastUserMessage.id,
    )
  )
    return null;

  return pickAccountSwitchTarget(providers, {
    currentInstanceId: facts.modelInstanceId,
    driver,
    model: facts.model,
  });
}

/** Prefer a ready account with known quota for the model, then one with unknown usage. */
export function pickAccountSwitchTarget<
  Provider extends Pick<
    ServerProvider,
    "instanceId" | "driver" | "enabled" | "status" | "auth" | "usageLimits"
  >,
>(
  providers: ReadonlyArray<Provider>,
  {
    currentInstanceId,
    driver,
    model,
  }: {
    readonly currentInstanceId: string;
    readonly driver: string;
    readonly model: string;
  },
): Provider | null {
  const modelWords = new Set(wordsOf(model));
  let unknownUsage: Provider | null = null;
  for (const provider of providers) {
    if (
      provider.instanceId === currentInstanceId ||
      provider.driver !== driver ||
      !provider.enabled ||
      provider.status !== "ready" ||
      provider.auth.status !== "authenticated"
    )
      continue;

    const limits = provider.usageLimits;
    const windows =
      limits?.windows.filter((window) => windowAppliesToModel(window, modelWords)) ?? [];
    if (windows.some((window) => window.usedPercent >= 100)) continue;
    if (!limits?.unavailable && windows.length > 0) return provider;
    unknownUsage ??= provider;
  }
  return unknownUsage;
}
