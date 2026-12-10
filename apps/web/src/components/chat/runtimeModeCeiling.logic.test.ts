import {
  RuntimeModeCeilingError,
  type AuthEnvironmentScope,
  type RuntimeMode,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  RUNTIME_MODE_CEILING_ERROR_MESSAGE,
  TERMINAL_UNAVAILABLE_MESSAGE,
  SUGGEST_NEW_THREAD_MESSAGE,
  SUGGEST_ONLY_RESPONSE_MESSAGE,
  SUGGEST_ONLY_SEND_MESSAGE,
  VIEW_ONLY_MESSAGE,
  accessTierForSession,
  agentResponseDisabledReasonForTier,
  canOperateTerminals,
  composerDisabledReasonForTier,
  newThreadDisabledReasonForTier,
  runtimeModeCeilingCauseMessage,
  terminalUnavailableReason,
  ceilingSendBlockReason,
  isRuntimeModeSelectable,
  limitRuntimeMode,
  pairedDeviceAccessLabel,
  requestFailureMessage,
  runtimeModeCeilingErrorMessage,
  runtimeModeCeilingNote,
  tierCanOperate,
  tierMayRequestOperateOnlyData,
  turnStartDisabledReasonForTier,
} from "./runtimeModeCeiling.logic";

describe("runtime mode ceiling selection", () => {
  it("does not allow modes above the ceiling", () => {
    expect(isRuntimeModeSelectable("full-access", "auto")).toBe(false);
    expect(isRuntimeModeSelectable("auto", "auto")).toBe(true);
    expect(isRuntimeModeSelectable("approval-required", "auto")).toBe(true);
  });

  it("allows every mode without a ceiling", () => {
    const modes: RuntimeMode[] = ["approval-required", "auto-accept-edits", "auto", "full-access"];
    for (const mode of modes) {
      expect(isRuntimeModeSelectable(mode, null)).toBe(true);
      expect(isRuntimeModeSelectable(mode, undefined)).toBe(true);
      expect(limitRuntimeMode(mode, null)).toBe(mode);
    }
  });

  it("lowers a default above the ceiling and never raises one below it", () => {
    expect(limitRuntimeMode("full-access", "auto")).toBe("auto");
    expect(limitRuntimeMode("approval-required", "auto")).toBe("approval-required");
  });

  it("describes the ceiling only when there is one", () => {
    expect(runtimeModeCeilingNote(null)).toBeNull();
    expect(runtimeModeCeilingNote("auto")).toContain("limited to Auto");
  });
});

describe("existing thread above the ceiling", () => {
  it("blocks sending to a thread that runs above the ceiling", () => {
    expect(ceilingSendBlockReason("full-access", null, "auto")).toContain("Full access");
  });

  it("allows it once a lower mode is chosen, or without a ceiling or above-ceiling mode", () => {
    expect(ceilingSendBlockReason("full-access", "auto", "auto")).toBeNull();
    expect(ceilingSendBlockReason("full-access", null, null)).toBeNull();
    expect(ceilingSendBlockReason("auto", null, "auto")).toBeNull();
    expect(ceilingSendBlockReason(null, null, "auto")).toBeNull();
  });
});

describe("ceiling error copy", () => {
  it("maps the RPC error and the HTTP reason", () => {
    const rpc = new RuntimeModeCeilingError({ message: "server text", ceiling: "auto" });
    expect(runtimeModeCeilingErrorMessage(rpc)).toBe(RUNTIME_MODE_CEILING_ERROR_MESSAGE);
    expect(
      runtimeModeCeilingErrorMessage({
        _tag: "EnvironmentRequestInvalidError",
        reason: "runtime_mode_ceiling",
      }),
    ).toBe(RUNTIME_MODE_CEILING_ERROR_MESSAGE);
  });

  it("leaves other errors alone", () => {
    expect(runtimeModeCeilingErrorMessage(new Error("boom"))).toBeNull();
    expect(
      runtimeModeCeilingErrorMessage({
        _tag: "EnvironmentRequestInvalidError",
        reason: "invalid_scope",
      }),
    ).toBeNull();
    expect(requestFailureMessage(new Error("boom"), "fallback")).toBe("boom");
    expect(requestFailureMessage("nope", "fallback")).toBe("fallback");
    expect(
      requestFailureMessage(new RuntimeModeCeilingError({ message: "x", ceiling: "auto" }), "f"),
    ).toBe(RUNTIME_MODE_CEILING_ERROR_MESSAGE);
  });
});

describe("paired device access label", () => {
  it("is limited with a ceiling and full access without one", () => {
    expect(pairedDeviceAccessLabel({ runtimeModeCeiling: "auto" }).label).toBe("Limited");
    expect(pairedDeviceAccessLabel({}).label).toBe("Full access");
  });

  it("is view only without the operate scope, whatever the ceiling", () => {
    expect(pairedDeviceAccessLabel({ scopes: ["orchestration:read"] }).label).toBe("View only");
    expect(
      pairedDeviceAccessLabel({ scopes: ["orchestration:read"], runtimeModeCeiling: "auto" }).label,
    ).toBe("View only");
    expect(pairedDeviceAccessLabel({ scopes: [] }).label).toBe("View only");
  });

  it("is suggest with the propose scope and no operate scope", () => {
    const label = pairedDeviceAccessLabel({
      scopes: ["orchestration:read", "orchestration:propose"],
    });
    expect(label.label).toBe("Suggest");
    expect(label.tier).toBe("suggest");
  });

  it("agrees with the access tier", () => {
    const sessions: ReadonlyArray<{
      scopes: AuthEnvironmentScope[];
      runtimeModeCeiling?: RuntimeMode;
    }> = [
      { scopes: ["orchestration:read"] },
      { scopes: ["orchestration:read", "orchestration:propose"] },
      { scopes: ["orchestration:read", "orchestration:operate"] },
      { scopes: ["orchestration:read", "orchestration:operate", "terminal:operate"] },
      {
        scopes: ["orchestration:operate", "terminal:operate"],
        runtimeModeCeiling: "auto" as const,
      },
    ];
    for (const session of sessions) {
      expect(pairedDeviceAccessLabel(session).tier).toBe(
        accessTierForSession(session.scopes, session.runtimeModeCeiling ?? null),
      );
    }
  });
});

describe("access tier", () => {
  const read = "orchestration:read";
  const operate = "orchestration:operate";
  const terminal = "terminal:operate";

  it("is view without the operate scope, even with a terminal scope or an empty list", () => {
    expect(accessTierForSession([], null)).toBe("view");
    expect(accessTierForSession([read], null)).toBe("view");
    expect(accessTierForSession([read, terminal], null)).toBe("view");
    expect(accessTierForSession([read], "auto")).toBe("view");
  });

  it("is limited with a ceiling or without the terminal scope", () => {
    expect(accessTierForSession([read, operate, terminal], "auto")).toBe("limited");
    expect(accessTierForSession([read, operate], null)).toBe("limited");
    expect(accessTierForSession([read, operate], undefined)).toBe("limited");
  });

  it("is full with operate and terminal and no ceiling", () => {
    expect(accessTierForSession([read, operate, terminal], null)).toBe("full");
    expect(accessTierForSession([read, operate, terminal], undefined)).toBe("full");
  });

  it("does not claim view only while the session is unknown", () => {
    expect(accessTierForSession(null, null)).toBe("full");
    expect(accessTierForSession(undefined, undefined)).toBe("full");
    expect(accessTierForSession(null, "auto")).toBe("limited");
  });

  it("is suggest with the propose scope and no operate scope, whatever the ceiling", () => {
    const propose = "orchestration:propose";
    expect(accessTierForSession([read, propose], null)).toBe("suggest");
    expect(accessTierForSession([read, propose], "auto")).toBe("suggest");
    expect(accessTierForSession([propose], null)).toBe("suggest");
  });

  it("lets operate outrank propose", () => {
    expect(accessTierForSession([read, operate, "orchestration:propose"], null)).toBe("limited");
  });

  it("disables the composer only for view, and the agent's prompts for view and suggest", () => {
    expect(composerDisabledReasonForTier("view")).toBe(VIEW_ONLY_MESSAGE);
    expect(agentResponseDisabledReasonForTier("view")).toBe(VIEW_ONLY_MESSAGE);
    expect(agentResponseDisabledReasonForTier("suggest")).toBe(SUGGEST_ONLY_RESPONSE_MESSAGE);
    expect(composerDisabledReasonForTier("suggest")).toBeNull();
    for (const tier of ["limited", "full"] as const) {
      expect(composerDisabledReasonForTier(tier)).toBeNull();
      expect(agentResponseDisabledReasonForTier(tier)).toBeNull();
      expect(newThreadDisabledReasonForTier(tier)).toBeNull();
    }
  });

  it("keeps a turn from starting on view and suggest", () => {
    expect(turnStartDisabledReasonForTier("view")).toBe(VIEW_ONLY_MESSAGE);
    expect(turnStartDisabledReasonForTier("suggest")).toBe(SUGGEST_ONLY_SEND_MESSAGE);
    expect(turnStartDisabledReasonForTier("limited")).toBeNull();
    expect(turnStartDisabledReasonForTier("full")).toBeNull();
  });

  it("disables new threads for view and suggest", () => {
    expect(newThreadDisabledReasonForTier("view")).toBe(VIEW_ONLY_MESSAGE);
    expect(newThreadDisabledReasonForTier("suggest")).toBe(SUGGEST_NEW_THREAD_MESSAGE);
  });

  it("starts turns only on full and limited", () => {
    expect(tierCanOperate("full")).toBe(true);
    expect(tierCanOperate("limited")).toBe(true);
    expect(tierCanOperate("suggest")).toBe(false);
    expect(tierCanOperate("view")).toBe(false);
  });
});

describe("operate-only requests", () => {
  it("start only for a tier that is known to operate", () => {
    expect(tierMayRequestOperateOnlyData("full")).toBe(true);
    expect(tierMayRequestOperateOnlyData("limited")).toBe(true);
    expect(tierMayRequestOperateOnlyData("suggest")).toBe(false);
    expect(tierMayRequestOperateOnlyData("view")).toBe(false);
    // A tier still loading waits; the screen rules treat it as operating, a request does not.
    expect(tierMayRequestOperateOnlyData(null)).toBe(false);
    expect(tierMayRequestOperateOnlyData(undefined)).toBe(false);
  });
});

describe("terminal access", () => {
  it("is allowed with the scope and while the session is unknown", () => {
    expect(canOperateTerminals(["orchestration:read", "terminal:operate"])).toBe(true);
    expect(canOperateTerminals(null)).toBe(true);
    expect(canOperateTerminals(undefined)).toBe(true);
    expect(terminalUnavailableReason(["terminal:operate"])).toBeNull();
  });

  it("is refused without the scope, with a reason", () => {
    expect(canOperateTerminals(["orchestration:read", "orchestration:operate"])).toBe(false);
    expect(terminalUnavailableReason(["orchestration:read"])).toBe(TERMINAL_UNAVAILABLE_MESSAGE);
  });
});

describe("limited device refusals", () => {
  it("explains the assistant inbox ceiling code and ignores other codes", () => {
    expect(
      runtimeModeCeilingErrorMessage({
        _tag: "AssistantInboxRpcError",
        code: "runtime_mode_ceiling",
      }),
    ).toBe(RUNTIME_MODE_CEILING_ERROR_MESSAGE);
    expect(
      runtimeModeCeilingErrorMessage({ _tag: "AssistantInboxRpcError", code: "internal_error" }),
    ).toBeNull();
  });

  it("shows the workspace limit text but not a missing-scope error", () => {
    const limit = "This device may only work in a registered project or thread worktree.";
    expect(
      runtimeModeCeilingErrorMessage({
        _tag: "EnvironmentAuthorizationError",
        message: limit,
        requiredScope: "orchestration:operate",
      }),
    ).toBe(limit);
    expect(
      runtimeModeCeilingErrorMessage({
        _tag: "EnvironmentAuthorizationError",
        message: "The authenticated token is missing required scope: orchestration:operate.",
        requiredScope: "orchestration:operate",
      }),
    ).toBeNull();
    expect(
      runtimeModeCeilingErrorMessage({
        _tag: "EnvironmentAuthorizationError",
        message: "The authenticated token is missing required scope: terminal:operate.",
        requiredScope: "terminal:operate",
      }),
    ).toBe(TERMINAL_UNAVAILABLE_MESSAGE);
  });

  it("finds the message inside a cause", () => {
    const error = { _tag: "AssistantInboxRpcError", code: "runtime_mode_ceiling" };
    expect(runtimeModeCeilingCauseMessage({ reasons: [{ error }] })).toBe(
      RUNTIME_MODE_CEILING_ERROR_MESSAGE,
    );
    expect(runtimeModeCeilingCauseMessage({ reasons: [{ error: new Error("x") }, {}] })).toBeNull();
  });
});
