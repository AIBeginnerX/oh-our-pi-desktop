import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationProposeScope,
  AuthTerminalOperateScope,
  capRuntimeMode,
  exceedsRuntimeModeCeiling,
  type RuntimeMode,
  type AuthClientSession,
} from "@t3tools/contracts";

import { runtimeModeConfig } from "./runtimeModeConfig";

/**
 * A device paired without full access carries a runtime mode ceiling (`auto`). `null` or
 * `undefined` means no ceiling: this computer's own app and devices paired with full access.
 */
export type RuntimeModeCeiling = RuntimeMode | null | undefined;

export const RUNTIME_MODE_CEILING_ERROR_MESSAGE =
  "This device has limited permissions, so it can't do this. Pair it again with full access, or do it on the computer itself.";

export const TERMINAL_UNAVAILABLE_MESSAGE =
  "This device was paired without terminal access, so it can't open terminals.";

/**
 * Whether the session may operate terminals. An unknown session (`null`, not loaded yet) counts
 * as allowed: the server decides, and the toggle should not flicker off while it loads.
 */
export function canOperateTerminals(scopes: ReadonlyArray<string> | null | undefined): boolean {
  return !scopes || scopes.includes(AuthTerminalOperateScope);
}

/** One line for a disabled terminal entry point, or null when terminals are allowed. */
export function terminalUnavailableReason(
  scopes: ReadonlyArray<string> | null | undefined,
): string | null {
  return canOperateTerminals(scopes) ? null : TERMINAL_UNAVAILABLE_MESSAGE;
}

/**
 * How much a session may do: `full` runs threads and terminals without a mode ceiling, `limited`
 * runs threads under a ceiling or without terminals, `suggest` reads and proposes messages that a
 * session that can operate must approve, `view` only reads. Unknown scopes (the session is not
 * loaded yet, `null`) count as able to operate, like `canOperateTerminals`: the server decides,
 * and the screen should not flicker to read-only while it loads.
 */
export type AccessTier = "full" | "limited" | "suggest" | "view";

export function accessTierForSession(
  scopes: ReadonlyArray<string> | null | undefined,
  runtimeModeCeiling: RuntimeModeCeiling,
): AccessTier {
  if (scopes && !scopes.includes(AuthOrchestrationOperateScope)) {
    return scopes.includes(AuthOrchestrationProposeScope) ? "suggest" : "view";
  }
  return runtimeModeCeiling || !canOperateTerminals(scopes) ? "limited" : "full";
}

export const VIEW_ONLY_MESSAGE = "This device is connected as view-only.";
export const SUGGEST_ONLY_RESPONSE_MESSAGE =
  "This device can only suggest messages. Answer the agent on the computer itself.";
export const SUGGEST_ONLY_SEND_MESSAGE =
  "This device can only suggest messages. Use Send suggestion; it runs once it is approved on the computer.";
export const SUGGEST_NEW_THREAD_MESSAGE =
  "This device can only suggest messages in existing threads, not start new ones.";

/** Whether the tier runs threads itself (a message starts a turn), or only reads or suggests. */
export function tierCanOperate(tier: AccessTier): boolean {
  return tier === "full" || tier === "limited";
}

/**
 * Whether a request the server answers only to an operating session (assistant inbox, device
 * state) may start. Unlike the screen rules, which show everything while a tier loads, a tier that
 * is not known yet (`null`) waits: a refused subscription must not be sent and then retried.
 */
export function tierMayRequestOperateOnlyData(tier: AccessTier | null | undefined): boolean {
  return tier != null && tierCanOperate(tier);
}

/**
 * Why the composer cannot take a message on this tier, or null. A `suggest` device types too, but
 * into the suggestion composer, so it is not disabled here.
 */
export function composerDisabledReasonForTier(tier: AccessTier): string | null {
  return tier === "view" ? VIEW_ONLY_MESSAGE : null;
}

/** Why a message cannot start a turn from this device on this tier, or null. */
export function turnStartDisabledReasonForTier(tier: AccessTier): string | null {
  return tier === "view"
    ? VIEW_ONLY_MESSAGE
    : tier === "suggest"
      ? SUGGEST_ONLY_SEND_MESSAGE
      : null;
}

/** Why the agent's approval and question prompts cannot be answered on this tier, or null. */
export function agentResponseDisabledReasonForTier(tier: AccessTier): string | null {
  return tier === "view"
    ? VIEW_ONLY_MESSAGE
    : tier === "suggest"
      ? SUGGEST_ONLY_RESPONSE_MESSAGE
      : null;
}

/** Why a new thread cannot be started on this tier, or null. */
export function newThreadDisabledReasonForTier(tier: AccessTier): string | null {
  return tier === "view"
    ? VIEW_ONLY_MESSAGE
    : tier === "suggest"
      ? SUGGEST_NEW_THREAD_MESSAGE
      : null;
}

export function isRuntimeModeSelectable(mode: RuntimeMode, ceiling: RuntimeModeCeiling): boolean {
  return !ceiling || !exceedsRuntimeModeCeiling(mode, ceiling);
}

/** The mode a new thread or a composer choice is sent at: lowered to the ceiling, never raised. */
export function limitRuntimeMode(mode: RuntimeMode, ceiling: RuntimeModeCeiling): RuntimeMode {
  return ceiling ? capRuntimeMode(mode, ceiling) : mode;
}

/** One line under the mode selector, or null when the session has no ceiling. */
export function runtimeModeCeilingNote(ceiling: RuntimeModeCeiling): string | null {
  return ceiling
    ? `This device is limited to ${runtimeModeConfig[ceiling].label}. Pair it again with full access to go higher.`
    : null;
}

/**
 * Why a thread that already runs above the ceiling cannot take a message from this device, or
 * null. The server refuses the turn; saying so before sending keeps the draft in place.
 */
export function ceilingSendBlockReason(
  threadRuntimeMode: RuntimeMode | null,
  composerRuntimeMode: RuntimeMode | null,
  ceiling: RuntimeModeCeiling,
): string | null {
  if (!ceiling || threadRuntimeMode === null || composerRuntimeMode !== null) return null;
  return exceedsRuntimeModeCeiling(threadRuntimeMode, ceiling)
    ? `This thread runs in ${runtimeModeConfig[threadRuntimeMode].label}, which this device can't drive. Pick a lower mode to continue, or use the computer itself.`
    : null;
}

const errorTag = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "_tag" in error && typeof error._tag === "string"
    ? error._tag
    : undefined;

/**
 * The refusals a limited device gets for work outside its registered workspaces
 * (`EnvironmentAuthorizationError`, `requiredScope` `orchestration:operate`, which the session
 * does hold). Their server text is already plain, so it is shown as is. A missing scope reads
 * "The authenticated token is missing ..." and is not matched here.
 */
const DEVICE_LIMIT_MESSAGE_PREFIX = "This device may ";

/**
 * Friendly copy when the server refused a request because the device was paired with limits
 * (RPC `RuntimeModeCeilingError`, assistant inbox code `runtime_mode_ceiling`, HTTP reason
 * `runtime_mode_ceiling`, a workspace limit, or a missing terminal scope), else null.
 */
export function runtimeModeCeilingErrorMessage(error: unknown): string | null {
  const tag = errorTag(error);
  if (tag === "RuntimeModeCeilingError") return RUNTIME_MODE_CEILING_ERROR_MESSAGE;
  if (
    tag === "EnvironmentRequestInvalidError" &&
    (error as { readonly reason?: unknown }).reason === "runtime_mode_ceiling"
  ) {
    return RUNTIME_MODE_CEILING_ERROR_MESSAGE;
  }
  if (
    tag === "AssistantInboxRpcError" &&
    (error as { readonly code?: unknown }).code === "runtime_mode_ceiling"
  ) {
    return RUNTIME_MODE_CEILING_ERROR_MESSAGE;
  }
  if (tag === "EnvironmentAuthorizationError") {
    const { message, requiredScope } = error as {
      readonly message?: unknown;
      readonly requiredScope?: unknown;
    };
    if (requiredScope === AuthTerminalOperateScope) return TERMINAL_UNAVAILABLE_MESSAGE;
    if (typeof message === "string" && message.startsWith(DEVICE_LIMIT_MESSAGE_PREFIX)) {
      return message;
    }
  }
  return null;
}

/** The first limited-device message among a failure's causes, or null. */
export function runtimeModeCeilingCauseMessage(cause: {
  readonly reasons: ReadonlyArray<unknown>;
}): string | null {
  for (const reason of cause.reasons) {
    const error = (reason as { readonly error?: unknown }).error;
    const message = error === undefined ? null : runtimeModeCeilingErrorMessage(error);
    if (message !== null) return message;
  }
  return null;
}

/** Message for a failed request: the ceiling copy when it applies, else the error's own text. */
export function requestFailureMessage(error: unknown, fallback: string): string {
  return (
    runtimeModeCeilingErrorMessage(error) ?? (error instanceof Error ? error.message : fallback)
  );
}

/**
 * The paired-device row label: no operate scope means view only, or suggest when it may propose;
 * a ceiling means limited; none means full access. `scopes` absent means unknown, which is never
 * view only.
 */
export function pairedDeviceAccessLabel(
  session: Pick<AuthClientSession, "runtimeModeCeiling"> &
    Partial<Pick<AuthClientSession, "scopes">>,
): {
  readonly label: "View only" | "Suggest" | "Limited" | "Full access";
  readonly detail: string;
  readonly tier: AccessTier;
} {
  const tier = accessTierForSession(session.scopes, session.runtimeModeCeiling);
  if (tier === "view") return { label: "View only", detail: "Can read, cannot run threads", tier };
  if (tier === "suggest") {
    return {
      label: "Suggest",
      detail: "Can read and suggest messages, which need approval on the computer",
      tier,
    };
  }
  if (tier === "limited") {
    return {
      label: "Limited",
      detail: session.runtimeModeCeiling
        ? `Up to ${runtimeModeConfig[session.runtimeModeCeiling].label}, no terminal`
        : "No terminal",
      tier,
    };
  }
  return { label: "Full access", detail: "Any mode", tier };
}
